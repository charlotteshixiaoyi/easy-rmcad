(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory(require('./dispatch-core.js'));
    else root.DispatchSync = factory(root.DispatchCore);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (C) {
    'use strict';
    const copy = C.clone, id = () => globalThis.crypto.randomUUID();
    const at = (object, path) => path.split('.').reduce((value, key) => value?.[key], object);
    const groups = operation => operation.callId ? ['call:' + operation.callId] : operation.type === 'notes.update' ? ['notes'] : operation.type === 'board.patch' ? operation.data.fields.map(field => field.path.slice(0, 2).join(':')) : [operation.type];
    function signature(event, operation) {
        if (operation.type === 'notes.update' || operation.type === 'board.patch') return null;
        if (operation.type === 'call.create') return event.status;
        const call = event.calls.find(c => c.id === operation.callId);
        if (!call) return null;
        if (operation.type === 'call.patch') return JSON.stringify(operation.data.fields.map(f => [f.path, at(call, f.path)]));
        if (operation.type === 'call.assign') return JSON.stringify([C.active(call), !!C.assigned(call).find(a => a.teamId === operation.data.teamId)]);
        if (operation.type === 'call.resource.add') return C.active(call);
        if (operation.type === 'call.resource.complete') return JSON.stringify([C.active(call), call.resourceTasks.find(t => t.id === operation.data.taskId)?.completedAt]);
        if (['call.progress', 'call.correctStage', 'call.release'].includes(operation.type)) {
            const assignment = C.assigned(call).find(a => a.teamId === operation.data?.teamId) || C.assigned(call)[0];
            return JSON.stringify([C.active(call), assignment?.teamId, assignment?.stage, assignment?.releasedAt]);
        }
        return JSON.stringify([call.stage, call.timestamps.emsRequested, call.resources]);
    }
    function isFieldConflict(event, operation, options) {
        if (operation.type !== 'call.patch' || !Array.isArray(operation.data?.fields)) return false;
        const call = event.calls.find(item => item.id === operation.callId);
        if (!call) return false;
        const checked = copy(operation); let stale = false;
        for (const field of checked.data.fields) {
            if (!field || typeof field.path !== 'string' || !Object.hasOwn(field, 'expected')) return false;
            const actual = at(call, field.path);
            if (JSON.stringify(actual) !== JSON.stringify(field.expected)) stale = true;
            field.expected = copy(actual);
        }
        if (!stale) return false;
        // Check the proposed value and permissions without applying the stale edit.
        C.applyOperation(event, checked, options);
        return true;
    }
    const fieldConflictMessage = 'Another dispatcher updated this field. Review both versions.';
    const draftValue = (path, draft) => path === 'patient.age' ? String(draft.value ?? '').trim() === '' ? '' : Number(draft.value) : String(draft.value ?? '').trim();
    function recoverFieldConflicts(state, user) {
        const drafts = Object.entries(state.drafts || {}).filter(([,draft]) => draft?.error && Object.hasOwn(draft, 'value'));
        if (!drafts.length) return;
        const event = project(state, user).event;
        for (const [key, draft] of drafts) {
            const split = key.indexOf(':'); if (split < 1) continue;
            const callId = key.slice(0, split), path = key.slice(split + 1), call = event.calls.find(item => item.id === callId);
            if (!call) continue;
            const value = draftValue(path, draft);
            if (JSON.stringify(value) === JSON.stringify(at(call, path))) { delete state.drafts[key]; continue; }
            const existing = state.queue.find(entry => entry.operation.type === 'call.patch' && entry.operation.callId === callId && entry.operation.data.fields.some(field => field.path === path && JSON.stringify(field.value) === JSON.stringify(value)));
            if (existing) { delete state.drafts[key]; continue; }
            const operation = { type: 'call.patch', callId, data: { fields: [{ path, expected: copy(draft.expected), value }] } };
            const now = Math.max(Date.now(), event.updatedAt + 1), options = { now, actor: user.username, role: user.role, newId: callId };
            try { if (!isFieldConflict(event, operation, options)) continue; } catch { continue; }
            state.queue.push({ requestId: id(), operation, signature: signature(event, operation), at: now, newId: callId, status: 'conflict', body: null, error: fieldConflictMessage });
            delete state.drafts[key];
        }
    }
    function project(state, user) {
        let event = copy(state.confirmed), audit = copy(state.audit || []); const blocked = new Set();
        for (const entry of state.queue) {
            const keys = groups(entry.operation);
            if (entry.status === 'conflict') { keys.forEach(key => blocked.add(key)); continue; }
            if (keys.some(key => blocked.has(key)) || entry.operation.type === 'event.create') continue;
            try {
                const result = C.applyOperation(event, copy(entry.operation), { now: Math.max(entry.at, event.updatedAt + 1), actor: user.username, role: user.role, newId: entry.operation.callId || entry.newId });
                event = result.event; audit.push({ id: entry.requestId, ...result.audit, pending: true });
            } catch (error) {
                // A sent request may already have committed. Retry its receipt before judging it.
                if (!entry.body) { entry.status = 'conflict'; entry.error = error.message; }
                keys.forEach(key => blocked.add(key));
            }
        }
        return { event, audit, queue: copy(state.queue) };
    }
    function boardChanges(before, after) {
        const fields = [];
        for (const collection of ['teams', 'locations']) {
            for (const itemId of new Set([...before[collection], ...after[collection]].map(item => item.id))) {
                const old = before[collection].find(item => item.id === itemId), next = after[collection].find(item => item.id === itemId);
                if (!old || !next) fields.push({ path: [collection, itemId], expected: old || null, value: next || null });
                else for (const key of Object.keys(next)) if (key !== 'id' && JSON.stringify(old[key] ?? null) !== JSON.stringify(next[key] ?? null)) fields.push({ path: [collection, itemId, key], expected: old[key] ?? null, value: next[key] ?? null });
            }
        }
        for (const key of ['venue', 'venueBoardPosts', 'pitSide', 'additionalVenueLocations']) if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) fields.push({ path: [key], expected: before[key], value: after[key] });
        return fields;
    }
    class Engine {
        constructor({ store, user, eventId, api, onChange = () => {}, onError = () => {} }) {
            Object.assign(this, { store, user, eventId, api, onChange, onError });
            this.userId = user.id || user.username; this.key = this.userId + ':' + eventId; this.status = 'local'; this.serial = Promise.resolve();
        }
        async open(snapshot) {
            this.state = await this.store.mutate(this.key, previous => {
                if (!previous && !snapshot) throw Error('Download this event while connected before opening it offline.');
                const state = previous || { key: this.key, userId: this.userId, confirmed: snapshot.event, audit: snapshot.audit || [], queue: [], drafts: {} };
                if (snapshot && snapshot.event.revision >= state.confirmed.revision && !state.isNew) { state.confirmed = copy(snapshot.event); state.audit = copy(snapshot.audit || []); }
                recoverFieldConflicts(state, this.user);
                project(state, this.user); return state;
            });
            this.emit(); return this;
        }
        emit() { if (this.state) this.onChange({ ...project(this.state, this.user), status: this.status, authRequired: this.state.authRequired, accessDenied: this.state.accessDenied, drafts: copy(this.state.drafts || {}) }); }
        change(fn) {
            const job = this.serial.catch(() => {}).then(async () => { this.state = await this.store.mutate(this.key, state => { fn(state); project(state, this.user); return state; }); this.emit(); return this.state; });
            this.serial = job; return job;
        }
        enqueue(operation) {
            const requestId = id();
            operation = copy(operation);
            if (operation.type === 'call.create' && !operation.callId) operation.callId = id();
            if (operation.type === 'call.resource.add' && !operation.taskId) operation.taskId = id();
            return this.change(state => {
                if (state.accessDenied) throw Error('Event access changed. Your pending changes are preserved.');
                const view = project(state, this.user).event, now = Math.max(Date.now(), view.updatedAt + 1);
                const options = { now, actor: this.user.username, role: this.user.role, newId: operation.callId || requestId };
                let conflict = false;
                try { C.applyOperation(view, copy(operation), options); }
                catch (error) { if (!isFieldConflict(view, operation, options)) throw error; conflict = true; }
                state.queue.push({ requestId, operation: copy(operation), signature: signature(view, operation), at: now, newId: operation.callId || requestId, status: conflict ? 'conflict' : 'pending', body: null, ...(conflict ? { error: fieldConflictMessage } : {}) });
            }).then(() => { void this.sync(); return true; });
        }
        async create(event, meta, board) {
            await this.change(state => { state.isNew = true; state.confirmed = copy(event); state.queue.unshift({ requestId: id(), operation: { type: 'event.create', data: { meta: copy(meta), board: copy(board) } }, at: Date.now(), status: 'pending', body: null }); });
            void this.sync();
        }
        async accept(snapshot) {
            await this.change(state => {
                if (snapshot.event.revision >= state.confirmed.revision) {
                    state.confirmed = copy(snapshot.event); state.audit = copy(snapshot.audit || []);
                    const acknowledged = new Set(state.audit.map(entry => entry.requestId).filter(Boolean));
                    state.queue = state.queue.filter(entry => !acknowledged.has(entry.requestId));
                    if (!state.queue.some(entry => entry.operation.type === 'event.create')) state.isNew = false;
                }
                recoverFieldConflicts(state, this.user);
            });
        }
        async reload() { await this.serial.catch(() => {}); const state = await this.store.read(this.key); if (state) { this.state = state; this.emit(); } }
        async draft(key, value) { await this.change(state => { state.drafts ||= {}; if (value == null) delete state.drafts[key]; else state.drafts[key] = value; }); }
        async resolve(requestId, keep) {
            await this.change(state => {
                const entry = state.queue.find(e => e.requestId === requestId); if (!entry) return;
                state.queue = state.queue.filter(e => e !== entry);
                if (entry.operation.type === 'call.patch') for (const field of entry.operation.data.fields) {
                    const key = entry.operation.callId + ':' + field.path, draft = state.drafts?.[key];
                    if (draft && JSON.stringify(draftValue(field.path, draft)) === JSON.stringify(field.value)) delete state.drafts[key];
                }
                if (keep) {
                    const operation = copy(entry.operation), call = state.confirmed.calls.find(c => c.id === operation.callId);
                    if (operation.type === 'call.patch') for (const field of operation.data.fields) field.expected = at(call, field.path) ?? '';
                    if (operation.type === 'board.patch') for (const field of operation.data.fields) { let target = state.confirmed.board; for (const key of field.path) target = Array.isArray(target) ? target.find(item => item.id === key) : target?.[key]; field.expected = target ?? null; }
                    C.applyOperation(state.confirmed, copy(operation), { now: Date.now(), actor: this.user.username, role: this.user.role, newId: operation.callId || id() });
                    state.queue.unshift({ ...entry, requestId: id(), operation, body: null, status: 'pending', error: null, signature: signature(state.confirmed, operation) });
                }
            });
            void this.sync();
        }
        sync() {
            if (this.flight) return this.flight;
            this.flight = this.run().catch(error => { this.onError(error); }).finally(() => { this.flight = null; });
            return this.flight;
        }
        async run() {
            await this.reload(); if (this.state.accessDenied) return;
            const blocked = new Set(); let attempts = 0;
            while (attempts++ < 100) {
                await this.reload(); blocked.clear();
                const entry = this.state.queue.find(item => { const keys = groups(item.operation); if (item.status === 'conflict') { keys.forEach(key => blocked.add(key)); return false; } return !keys.some(key => blocked.has(key)); });
                if (!entry) { this.status = this.state.queue.some(item => item.status === 'conflict') ? 'review' : 'synced'; this.emit(); return; }
                // Persist the exact request before sending, so a lost response can be retried after reload.
                await this.change(state => { const own = state.queue.find(item => item.requestId === entry.requestId); if (own && !own.body) own.body = own.operation.type === 'event.create' ? { requestId: own.requestId, id: this.eventId, occurredAt: own.at, ...own.operation.data } : { requestId: own.requestId, revision: state.confirmed.revision, operation: copy(own.operation), occurredAt: own.at }; });
                const own = this.state.queue.find(item => item.requestId === entry.requestId); if (!own) continue;
                this.status = 'syncing'; this.emit();
                try {
                    const result = await this.api(own.operation.type === 'event.create' ? 'events' : `events/${encodeURIComponent(this.eventId)}/actions`, { method: 'POST', body: JSON.stringify(own.body) });
                    await this.change(state => { if (result.event.revision >= state.confirmed.revision) { state.confirmed = copy(result.event); state.audit = copy(result.audit || []); } state.queue = state.queue.filter(item => item.requestId !== own.requestId); state.isNew = false; state.authRequired = false; });
                } catch (error) {
                    if (error.status === 409 && error.data?.event) {
                        await this.change(state => {
                            state.confirmed = copy(error.data.event); state.audit = copy(error.data.audit || []);
                            const pending = state.queue.find(item => item.requestId === own.requestId); if (!pending) return;
                            const safe = ['notes.update', 'board.patch'].includes(pending.operation.type) || signature(state.confirmed, pending.operation) === pending.signature;
                            if (safe) { pending.body = null; } else { pending.status = 'conflict'; pending.error = 'Another dispatcher changed this record. Review both versions.'; }
                        });
                        continue;
                    }
                    if (!error.status || error.status >= 500 || error.status === 429) { this.status = 'offline'; this.emit(); return; }
                    if (error.status === 401) { this.status = 'sign-in'; await this.change(state => { state.authRequired = true; }); return; }
                    if (error.status === 403 || error.status === 404) { this.status = 'access-changed'; await this.change(state => { state.accessDenied = true; }); return; }
                    await this.change(state => { const pending = state.queue.find(item => item.requestId === own.requestId); if (pending) { pending.status = 'conflict'; pending.error = error.message; } });
                }
            }
            this.status = 'waiting'; this.emit();
        }
    }
    return { Engine, project, signature, boardChanges, isFieldConflict };
});
