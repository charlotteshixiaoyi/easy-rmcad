import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { IDBFactory } from 'fake-indexeddb';
import { Store, publicUser } from '../server/store.mjs';
const require = createRequire(import.meta.url);
const C = require('../dispatch-core.js'), Notes = require('../note-crdt.js');
const { Engine, boardChanges } = require('../sync-engine.js');
const { IndexedStore } = require('../offline-store.js');

test('offline storage and synchronization preserve records across real IndexedDB transactions', async t => {
    const server = new Store(':memory:'); t.after(() => server.close());
    const account = await server.bootstrap('offline-manager', 'Synthetic-initial-password-123');
    server.run('UPDATE users SET must_change_password = 0 WHERE id = ?', account.id);
    const user = publicUser(server.user(account.id));
    function event(notes = '') {
        return server.createEvent(user.id, { requestId: randomUUID(), meta: { name: 'Offline test', date: '2026-12-01' }, board: { notes, teams: ['t1', 't2'].map(id => ({ id, name: id.toUpperCase(), status: 'roaming', statusSince: Date.now(), location: 'unassigned', mealBreak: null })), locations: [] } });
    }
    async function device(snapshot, options = {}) {
        const factory = options.factory || new IDBFactory(), storage = new IndexedStore(factory, 'test-offline');
        const transport = options.transport || { online: false, validSession: true, drop: false, requests: [] };
        const api = async (path, request) => {
            const body = JSON.parse(request.body); transport.requests.push(structuredClone(body));
            if (!transport.online) throw Error('Synthetic offline network');
            if (!transport.validSession) throw Object.assign(Error('Sign in'), { status: 401 });
            const result = path === 'events' ? server.createEvent(user.id, body) : server.action(user.id, snapshot.event.id, body);
            if (transport.drop) { transport.drop = false; throw Error('Synthetic response lost after commit'); }
            return structuredClone(result);
        };
        const engine = new Engine({ store: storage, user, eventId: snapshot.event.id, api });
        await engine.open(options.restore ? undefined : snapshot);
        return { engine, storage, factory, transport, close: () => storage.close() };
    }
    async function seedCall(snapshot) { return server.action(user.id, snapshot.event.id, { requestId: randomUUID(), revision: snapshot.event.revision, operation: { type: 'call.create', callId: randomUUID(), data: {} } }); }
    const patch = (callId, path, value, expected = '') => ({ type: 'call.patch', callId, data: { fields: [{ path, expected, value }] } });

    await t.test('offline edits survive database close, reload and reconnection', async () => {
        const snapshot = event(), first = await device(snapshot);
        await first.engine.enqueue({ type: 'call.create', callId: 'offline_call_1', data: { location: 'North door' } }); await first.engine.sync();
        await first.engine.enqueue(patch('offline_call_1', 'patient.chiefComplaint', 'Dizzy')); await first.engine.sync();
        await first.engine.draft('offline_call_1:location', { expected: 'North door', value: 'North door, upstairs', dirty: true });
        const persisted = await first.storage.read(first.engine.key); assert.equal(persisted.queue.length, 2); assert.ok(persisted.queue[0].body);
        await first.close();
        const next = await device(snapshot, { factory: first.factory, transport: first.transport, restore: true });
        assert.equal(next.engine.state.drafts['offline_call_1:location'].value, 'North door, upstairs');
        let view; next.engine.onChange = value => { view = value; }; next.engine.emit();
        assert.equal(view.event.calls[0].patient.chiefComplaint, 'Dizzy');
        next.transport.online = true; await next.engine.sync();
        assert.equal(next.engine.state.queue.length, 0); assert.equal(server.snapshot(snapshot.event.id, user.id).event.calls[0].patient.chiefComplaint, 'Dizzy');
        assert.equal(server.snapshot(snapshot.event.id, user.id).event.calls.length, 1); await next.close();
    });
    await t.test('a lost acknowledgement is retried with the same body after reload', async () => {
        const snapshot = event(), first = await device(snapshot);
        first.transport.online = true; first.transport.drop = true;
        await first.engine.enqueue({ type: 'call.create', callId: 'lost_reply_call', data: {} }); await first.engine.sync();
        assert.equal(server.snapshot(snapshot.event.id, user.id).event.calls.length, 1); assert.equal(first.engine.state.queue.length, 1);
        const original = first.transport.requests[0]; await first.close();
        const next = await device(snapshot, { factory: first.factory, transport: first.transport, restore: true }); await next.engine.sync();
        assert.deepEqual(next.transport.requests[1], original); assert.equal(next.engine.state.queue.length, 0);
        assert.equal(server.snapshot(snapshot.event.id, user.id).event.calls.length, 1); await next.close();
    });
    await t.test('separate fields merge and official call numbers stay unique', async () => {
        const snapshot = await seedCall(event()), a = await device(snapshot), b = await device(snapshot), callId = snapshot.event.calls[0].id;
        await a.engine.enqueue(patch(callId, 'location', 'North door')); await b.engine.enqueue(patch(callId, 'patient.age', 28));
        await a.engine.enqueue({ type: 'call.create', data: {} }); await b.engine.enqueue({ type: 'call.create', data: {} });
        await Promise.all([a.engine.sync(), b.engine.sync()]); a.transport.online = b.transport.online = true;
        await a.engine.sync(); await b.engine.sync();
        const result = server.snapshot(snapshot.event.id, user.id).event;
        assert.equal(result.calls[0].location, 'North door'); assert.equal(result.calls[0].patient.age, 28);
        assert.equal(new Set(result.calls.map(call => call.number)).size, 3);
        await a.close(); await b.close();
    });
    await t.test('same-field conflicts persist while unrelated calls sync, and can be reviewed', async () => {
        const snapshot = await seedCall(event()), a = await device(snapshot), b = await device(snapshot), callId = snapshot.event.calls[0].id;
        await a.engine.enqueue(patch(callId, 'location', 'North door')); await b.engine.enqueue(patch(callId, 'location', 'South door'));
        await b.engine.enqueue({ type: 'call.create', callId: 'unrelated_call', data: {} });
        await Promise.all([a.engine.sync(), b.engine.sync()]); a.transport.online = b.transport.online = true;
        await a.engine.sync(); await b.engine.sync();
        assert.equal(b.engine.state.queue.length, 1); assert.equal(b.engine.state.queue[0].status, 'conflict');
        assert.equal(server.snapshot(snapshot.event.id, user.id).event.calls.length, 2);
        assert.equal(b.engine.state.queue[0].operation.data.fields[0].value, 'South door');
        const requestId = b.engine.state.queue[0].requestId;
        await b.engine.resolve(requestId, true); await b.engine.sync();
        assert.equal(server.snapshot(snapshot.event.id, user.id).event.calls[0].location, 'South door'); assert.equal(b.engine.state.queue.length, 0);
        assert.notEqual(b.transport.requests.at(-1).requestId, requestId); await a.close(); await b.close();
    });
    await t.test('Yjs preserves concurrent shared-note additions in either order', async () => {
        const snapshot = event('Shift ready.'), a = await device(snapshot), b = await device(snapshot);
        await a.engine.enqueue({ type: 'notes.update', data: { update: Notes.edit(snapshot.event.board, 'Shift ready.\nUnit A checked in.') } });
        await b.engine.enqueue({ type: 'notes.update', data: { update: Notes.edit(snapshot.event.board, 'Shift ready.\nUnit B checked in.') } });
        await Promise.all([a.engine.sync(), b.engine.sync()]); a.transport.online = b.transport.online = true;
        await b.engine.sync(); await a.engine.sync();
        const merged = server.snapshot(snapshot.event.id, user.id);
        assert.match(merged.event.board.notes, /Unit A checked in/); assert.match(merged.event.board.notes, /Unit B checked in/);
        await a.engine.accept(merged); await b.engine.accept(merged);
        assert.equal(a.engine.state.confirmed.board.notes, b.engine.state.confirmed.board.notes); await a.close(); await b.close();
    });
    await t.test('unit changes merge separately and conflicting units do not stop other units', async () => {
        const snapshot = event(), a = await device(snapshot), b = await device(snapshot);
        const first = structuredClone(snapshot.event.board); first.teams[0].location = 'North door';
        const second = structuredClone(snapshot.event.board); second.teams[0].location = 'South door';
        const other = structuredClone(second); other.teams[1].location = 'Main floor';
        await a.engine.enqueue({ type: 'board.patch', data: { fields: boardChanges(snapshot.event.board, first) } });
        await b.engine.enqueue({ type: 'board.patch', data: { fields: boardChanges(snapshot.event.board, second) } });
        await b.engine.enqueue({ type: 'board.patch', data: { fields: boardChanges(second, other) } });
        await Promise.all([a.engine.sync(), b.engine.sync()]); a.transport.online = b.transport.online = true;
        await a.engine.sync(); await b.engine.sync();
        const result = server.snapshot(snapshot.event.id, user.id).event.board;
        assert.equal(result.teams[0].location, 'North door'); assert.equal(result.teams[1].location, 'Main floor');
        assert.equal(b.engine.state.queue.filter(entry => entry.status === 'conflict').length, 1); await a.close(); await b.close();
    });
    await t.test('session expiry pauses uploads and preserves further local edits', async () => {
        const snapshot = event(), device1 = await device(snapshot); device1.transport.online = true; device1.transport.validSession = false;
        await device1.engine.enqueue({ type: 'call.create', callId: 'expired_session_call', data: {} }); await device1.engine.sync();
        assert.equal(device1.engine.state.authRequired, true);
        await device1.engine.enqueue(patch('expired_session_call', 'location', 'Side entrance')); await device1.engine.sync();
        assert.equal(device1.engine.state.queue.length, 2); device1.transport.validSession = true; await device1.engine.sync();
        assert.equal(device1.engine.state.queue.length, 0); assert.equal(server.snapshot(snapshot.event.id, user.id).event.calls[0].location, 'Side entrance'); await device1.close();
    });
    await t.test('two tabs append atomically without losing or duplicating an action', async () => {
        const snapshot = event(), a = await device(snapshot), b = await device(snapshot, { factory: a.factory });
        await Promise.all([a.engine.enqueue({ type: 'call.create', callId: 'tab_one_call', data: {} }), b.engine.enqueue({ type: 'call.create', callId: 'tab_two_call', data: {} })]);
        await Promise.all([a.engine.sync(), b.engine.sync()]); assert.equal((await a.storage.read(a.engine.key)).queue.length, 2);
        a.transport.online = b.transport.online = true; await Promise.all([a.engine.sync(), b.engine.sync()]);
        assert.equal(server.snapshot(snapshot.event.id, user.id).event.calls.length, 2); assert.equal((await a.storage.read(a.engine.key)).queue.length, 0);
        await a.close(); await b.close();
    });
    await t.test('a new event and its calls can be created offline', async () => {
        const meta = { name: 'Offline event', date: '2026-12-01' }, board = { teams: [], locations: [], notes: '' };
        const local = C.createEvent(meta, board, { id: randomUUID(), now: Date.now() }), d = await device({ event: local, audit: [] });
        await d.engine.create(local, meta, board); await d.engine.enqueue({ type: 'call.create', callId: 'offline_event_call', data: {} }); await d.engine.sync();
        d.transport.online = true; await d.engine.sync();
        assert.equal(server.snapshot(local.id, user.id).event.calls[0].id, 'offline_event_call'); assert.equal(d.engine.state.queue.length, 0); await d.close();
    });
    await t.test('a storage failure prevents uploading an unjournaled change', async () => {
        const snapshot = event(), d = await device(snapshot); d.transport.online = true;
        const original = d.storage.mutate.bind(d.storage); d.storage.mutate = async () => { throw Error('Synthetic quota exceeded'); };
        await assert.rejects(d.engine.enqueue({ type: 'call.create', data: {} }), /quota exceeded/);
        assert.equal(d.transport.requests.length, 0); d.storage.mutate = original; await d.close();
    });
    await t.test('cached records are scoped to the signed-in account', async () => {
        const snapshot = event(), d = await device(snapshot);
        assert.equal((await d.storage.list('different-account')).length, 0);
        const other = new Engine({ store: d.storage, user: { ...user, id: 'different-account' }, eventId: snapshot.event.id, api: async () => {} });
        await assert.rejects(other.open(), /Download this event/); await d.close();
    });
});
