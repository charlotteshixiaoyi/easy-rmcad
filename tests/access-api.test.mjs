import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createApplication } from '../server/app.mjs';
import { Store } from '../server/store.mjs';

const firstPassword = 'Synthetic-first-password-123';
const chosenPassword = 'Synthetic-chosen-password-456';
export async function fixture() {
    const app = await createApplication({ secureCookies: false });
    await app.store.bootstrap('manager', firstPassword);
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${app.server.address().port}`;
    function client() {
        let cookie = '', csrf = '';
        return {
            get cookie() { return cookie; },
            async request(path, { method = 'GET', body, headers = {}, noCsrf = false } = {}) {
                const response = await fetch(base + '/api/' + path, { method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...(!noCsrf && csrf ? { 'X-CSRF-Token': csrf } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
                const setCookie = response.headers.get('set-cookie'); if (setCookie) cookie = setCookie.split(';')[0];
                const data = await response.json(); if (data.csrf) csrf = data.csrf;
                return { status: response.status, data, headers: response.headers };
            },
            async signIn(name, password, change = false) {
                const login = await this.request('login', { method: 'POST', body: { username: name, password } });
                assert.equal(login.status, 200);
                if (change) assert.equal((await this.request('account/password', { method: 'POST', body: { currentPassword: password, password: chosenPassword } })).status, 200);
                return login;
            }
        };
    }
    const manager = client(); await manager.signIn('manager', firstPassword, true);
    return { app, base, client, manager };
}

test('account roles control access across all shows through the real HTTP API', async t => {
    const f = await fixture(); t.after(() => f.app.close());
    const { manager, app, client } = f;
    let dispatcher, viewer, dispatcherId, viewerId, eventId;
    const request = (c, path, method, body) => c.request(path, { method, body });
    await t.test('authentication, CSRF, origin checks and bootstrap protection', async () => {
        const guest = client();
        assert.equal((await guest.request('users')).status, 401);
        assert.equal((await request(guest, 'login', 'POST', { username: 'manager', password: 'wrong' })).status, 401);
        assert.equal((await manager.request('users', { method: 'POST', body: { username: 'test', role: 'viewer' }, noCsrf: true })).status, 403);
        assert.equal((await manager.request('users', { method: 'POST', body: { username: 'test', role: 'viewer' }, headers: { Origin: 'https://unrelated.example' } })).status, 403);
        assert.equal((await manager.request('users', { method: 'POST', body: { username: 'test', role: 'viewer' }, headers: { 'X-CSRF-Token': 'é'.repeat(64) } })).status, 403);
        assert.ok((await manager.request('session')).data.authenticated);
        await assert.rejects(app.store.bootstrap('other', firstPassword), /already configured/);
    });
    await t.test('managers create users; temporary passwords cannot open events', async () => {
        for (const role of ['dispatcher', 'viewer']) {
            const result = await request(manager, 'users', 'POST', { username: role, role });
            assert.equal(result.status, 201); assert.equal(result.data.user.role, role);
            assert.equal(result.data.user.mustChangePassword, true); assert.ok(result.data.temporaryPassword.length >= 12);
            assert.ok(!JSON.stringify(result.data).includes('password_hash'));
            const account = client(), login = await account.signIn(role, result.data.temporaryPassword);
            assert.match(login.headers.get('set-cookie'), /HttpOnly/); assert.match(login.headers.get('set-cookie'), /SameSite=Strict/);
            assert.equal((await account.request('events')).status, 403);
            assert.equal((await request(account, 'account/password', 'POST', { currentPassword: 'wrong', password: chosenPassword })).status, 400);
            assert.equal((await request(account, 'account/password', 'POST', { currentPassword: result.data.temporaryPassword, password: chosenPassword })).status, 200);
            if (role === 'dispatcher') { dispatcher = account; dispatcherId = result.data.user.id; }
            else { viewer = account; viewerId = result.data.user.id; }
        }
        assert.equal((await request(manager, 'users', 'POST', { username: 'DISPATCHER', role: 'viewer' })).status, 409);
        assert.equal((await request(manager, 'users', 'POST', { username: 'bad user', role: 'viewer' })).status, 400);
        assert.equal((await request(manager, 'users', 'POST', { username: 'badrole', role: 'admin' })).status, 400);
    });
    await t.test('all accounts see all shows without individual grants, including legacy shows', async () => {
        const created = await request(manager, 'events', 'POST', { requestId: randomUUID(), meta: { name: 'Access test', date: '2026-12-01' }, board: { teams: [], locations: [], notes: '' } });
        assert.equal(created.status, 200); eventId = created.data.event.id;
        const second = await request(manager, 'events', 'POST', { requestId: randomUUID(), meta: { name: 'Second show', date: '2026-12-02' }, board: { teams: [], locations: [], notes: '' } });
        assert.equal(second.status, 200);
        // An old per-show grant must not limit other accounts or shows after updating.
        app.store.run('INSERT INTO event_access VALUES(?,?)', eventId, dispatcherId);
        for (const account of [manager, dispatcher, viewer]) {
            assert.deepEqual(new Set((await account.request('events')).data.events.map(e => e.id)), new Set([eventId, second.data.event.id]));
            for (const id of [eventId, second.data.event.id]) {
                assert.equal((await account.request(`events/${id}`)).status, 200);
                assert.equal((await account.request(`events/${id}/export`)).status, 200);
                assert.equal((await account.request(`events/${id}/audit`)).status, 200);
            }
        }
        assert.equal((await request(dispatcher, 'users', 'POST', { username: 'escalate', role: 'supervisor' })).status, 403);
        assert.equal((await request(manager, `events/${eventId}/access`, 'PUT', { userIds: [] })).status, 410);
        assert.equal((await manager.request(`events/${eventId}/access`)).status, 410);
        assert.equal((await viewer.request('events')).data.events.length, 2);
    });
    await t.test('viewers cannot write, dispatchers cannot administer, and retries do not duplicate calls', async () => {
        const body = { requestId: randomUUID(), revision: 0, operation: { type: 'call.create', callId: randomUUID(), data: {} } };
        assert.equal((await request(viewer, `events/${eventId}/actions`, 'POST', body)).status, 403);
        assert.equal((await dispatcher.request('users')).status, 403);
        assert.equal((await dispatcher.request('access-audit')).status, 403);
        assert.equal((await request(dispatcher, 'events', 'POST', {})).status, 403);
        assert.equal((await dispatcher.request(`events/${eventId}/access`)).status, 403);
        assert.equal((await request(dispatcher, `events/${eventId}/access`, 'PUT', { userIds: [dispatcherId] })).status, 403);
        const created = await request(dispatcher, `events/${eventId}/actions`, 'POST', body);
        assert.equal(created.status, 200); assert.equal(created.data.event.calls.length, 1);
        const repeated = await request(dispatcher, `events/${eventId}/actions`, 'POST', body);
        assert.equal(repeated.status, 200); assert.equal(repeated.data.event.calls.length, 1); assert.equal(repeated.data.audit.length, 2);
        assert.equal((await request(dispatcher, `events/${eventId}/actions`, 'POST', { ...body, operation: { ...body.operation, callId: randomUUID() } })).status, 409);
        assert.equal((await request(dispatcher, `events/${eventId}/actions`, 'POST', { ...body, requestId: randomUUID() })).status, 409);
        assert.equal((await request(dispatcher, `events/${eventId}/actions`, 'POST', { requestId: randomUUID(), revision: 1, operation: { type: 'event.edit', data: { name: 'Spoof', date: '2026-12-01' } } })).status, 403);
        const second = (await dispatcher.request('events')).data.events.find(e => e.id !== eventId);
        const secondBody = { requestId: randomUUID(), revision: 0, operation: { type: 'call.create', callId: randomUUID(), data: {} } };
        assert.equal((await request(dispatcher, `events/${second.id}/actions`, 'POST', secondBody)).status, 200);
        assert.equal((await request(viewer, `events/${second.id}/actions`, 'POST', { ...secondBody, requestId: randomUUID(), revision: 1 })).status, 403);
    });
    await t.test('disabling and changing roles revoke existing sessions', async () => {
        assert.equal((await request(manager, `users/${dispatcherId}`, 'PATCH', { active: false })).status, 200);
        assert.equal((await dispatcher.request('session')).data.authenticated, false);
        assert.equal((await dispatcher.request('events')).status, 401);
        assert.equal((await dispatcher.request(`events/${eventId}`)).status, 401);
        assert.equal((await request(dispatcher, `events/${eventId}/actions`, 'POST', {})).status, 401);
        assert.equal((await request(dispatcher, 'login', 'POST', { username: 'dispatcher', password: chosenPassword })).status, 401);
        await request(manager, `users/${dispatcherId}`, 'PATCH', { active: true });
        await dispatcher.signIn('dispatcher', chosenPassword);
        await request(manager, `users/${dispatcherId}`, 'PATCH', { role: 'viewer' });
        assert.equal((await dispatcher.request('events')).status, 401);
        await dispatcher.signIn('dispatcher', chosenPassword);
        assert.equal((await dispatcher.request(`events/${eventId}`)).status, 200);
        assert.equal((await request(dispatcher, `events/${eventId}/actions`, 'POST', { requestId: randomUUID(), revision: 1, operation: { type: 'call.create', data: {} } })).status, 403);
    });
    await t.test('password resets invalidate sessions and audit records contain no credentials', async () => {
        const reset = await request(manager, `users/${viewerId}/password-reset`, 'POST', {});
        assert.equal(reset.status, 200); assert.equal((await viewer.request('events')).status, 401);
        assert.equal((await request(viewer, 'login', 'POST', { username: 'viewer', password: chosenPassword })).status, 401);
        await viewer.signIn('viewer', reset.data.temporaryPassword);
        assert.equal((await viewer.request('events')).status, 403);
        const history = (await manager.request('access-audit')).data.audit;
        for (const action of ['user.create', 'user.update', 'user.password-reset', 'user.password-change']) assert.ok(history.some(e => e.action === action), action);
        for (const secret of [firstPassword, chosenPassword, reset.data.temporaryPassword, 'password_hash']) assert.ok(!JSON.stringify(history).includes(secret));
    });
    await t.test('the final manager cannot lose their own access', async () => {
        const self = (await manager.request('session')).data.user.id;
        assert.equal((await request(manager, `users/${self}`, 'PATCH', { active: false })).status, 409);
        assert.equal((await request(manager, `users/${self}`, 'PATCH', { role: 'viewer' })).status, 409);
        assert.equal((await manager.request('users')).status, 200);
    });
});

test('accounts and access history survive reopening the database', async t => {
    const directory = await mkdtemp(new URL('../.test-access-', import.meta.url).pathname);
    t.after(() => rm(directory, { recursive: true, force: true }));
    const path = `${directory}/workspace.sqlite`;
    let store = new Store(path);
    const user = await store.bootstrap('persistent-manager', firstPassword);
    store.run('UPDATE users SET must_change_password = 0 WHERE id = ?', user.id);
    const first = store.createEvent(user.id, { requestId: randomUUID(), meta: { name: 'Existing show', date: '2026-12-01' }, board: { teams: [], locations: [], notes: '' } }).event;
    const dispatcher = (await store.createUser(user.id, { username: 'persistent-dispatcher', role: 'dispatcher' })).user;
    const viewer = (await store.createUser(user.id, { username: 'persistent-viewer', role: 'viewer' })).user;
    store.run('UPDATE users SET must_change_password = 0');
    store.run('INSERT INTO event_access VALUES(?,?)', first.id, dispatcher.id);
    store.close();
    store = new Store(path);
    try {
        assert.equal(store.user(user.id).username, 'persistent-manager');
        assert.equal(store.all('SELECT * FROM access_audit').length, 3);
        assert.equal(store.all('SELECT * FROM event_access').length, 1);
        const added = store.createEvent(user.id, { requestId: randomUUID(), meta: { name: 'New show after restart', date: '2026-12-02' }, board: { teams: [], locations: [], notes: '' } }).event;
        for (const account of [dispatcher, viewer]) {
            assert.deepEqual(new Set(store.events(account.id).map(e => e.id)), new Set([first.id, added.id]));
            assert.equal(store.event(first.id, account.id).name, first.name);
            assert.equal(store.event(added.id, account.id).name, added.name);
        }
    }
    finally { store.close(); }
});
