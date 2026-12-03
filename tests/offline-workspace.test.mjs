import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { IDBFactory } from 'fake-indexeddb';
import { createApplication } from '../server/app.mjs';
import { harness } from './row-harness.mjs';
const { IndexedStore } = createRequire(import.meta.url)('../offline-store.js');
const { project } = createRequire(import.meta.url)('../sync-engine.js');
async function until(check) {
    const deadline = Date.now() + 10000;
    while (!(await check())) { assert.ok(Date.now() < deadline, 'Workspace did not reach the expected state'); await new Promise(resolve => setTimeout(resolve, 10)); }
}

test('the complete workspace survives offline reload, reconnect and expired login against the real server', async t => {
    const app = await createApplication({ secureCookies: false });
    const manager = await app.store.bootstrap('offline-manager', 'Synthetic-initial-password-123');
    const password = 'Synthetic-chosen-password-456';
    await app.store.changePassword(manager.id, 'Synthetic-initial-password-123', password);
    const snapshot = app.store.createEvent(manager.id, { requestId: randomUUID(), meta: { name: 'Offline workspace', date: '2026-12-01' }, board: { teams: [], locations: [], notes: '' } });
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve)); t.after(() => app.close());
    const base = `http://127.0.0.1:${app.server.address().port}`, factory = new IDBFactory();
    let online = true, cookie = '';
    const fetcher = async (url, options = {}) => {
        if (!online) throw Error('Synthetic offline network');
        const response = await fetch(new URL(url, base + '/'), { ...options, headers: { ...options.headers, ...(cookie ? { Cookie: cookie } : {}) } });
        const next = response.headers.get('set-cookie'); if (next) cookie = next.split(';')[0]; return response;
    };
    const local = () => new IndexedStore(factory, 'offline-ui');
    const first = await harness(fetcher, { offlineStore: local() }); await until(() => first.el('login-form'));
    await first.submit('login-form', { username: 'offline-manager', password });
    await until(() => !first.el('new-call').disabled);
    online = false;
    await first.click('#new-call');
    const row = first.document.querySelector('tr.dispatch-call-row'), id = row.dataset.callId;
    const input = row.querySelector('[data-call-field="patient.chiefComplaint"]'); input.focus(); input.value = 'Offline draft retained';
    await input.fire('input').done;
    const key = manager.id + ':' + snapshot.event.id;
    await until(async () => {const state=await first.offlineStore.read(key);return state&&state.queue.some(entry=>entry.operation.type==='call.collaborate')&&project(state,manager).event.calls.find(call=>call.id===id)?.patient.chiefComplaint==='Offline draft retained';});
    await until(() => first.el('connection-state').textContent.includes('Offline'));
    assert.equal(first.el('new-call').disabled, false);
    const second = await harness(fetcher, { offlineStore: local() });
    await until(() => !second.el('new-call').disabled && second.document.querySelector('tr.dispatch-call-row'));
    const restored = second.document.querySelector('[data-call-field="patient.chiefComplaint"]');
    assert.equal(restored.value, 'Offline draft retained');
    assert.equal(app.store.snapshot(snapshot.event.id, manager.id).event.calls.length, 0);
    online = true; await second.tick();
    await until(() => app.store.snapshot(snapshot.event.id, manager.id).event.calls.length === 1);
    await restored.fire('change').done;
    await until(() => app.store.snapshot(snapshot.event.id, manager.id).event.calls[0].patient.chiefComplaint === 'Offline draft retained');
    await until(async () => (await second.offlineStore.read(key)).queue.length === 0);
    app.store.run('DELETE FROM sessions WHERE user_id = ?', manager.id);
    await second.tick();
    assert.equal(second.el('new-call').disabled, false);
    assert.match(second.el('connection-state').textContent, /Sign in to sync/);
    await second.click('#new-call');
    assert.equal((await second.offlineStore.read(key)).queue.length, 1);
    await second.click('[data-event-tool="signin"]');
    await second.submit('login-form', { username: 'offline-manager', password });
    await until(() => app.store.snapshot(snapshot.event.id, manager.id).event.calls.length === 2);
    await until(() => second.document.querySelectorAll('tr.dispatch-call-row').length === 2);
    online = false;
    await second.click('[data-event-tool="logout"]');
    assert.equal((await second.offlineStore.meta('profile:' + manager.id)).locked, true);
    online = true;
    const signedOut = await harness(fetcher, { offlineStore: local() }); await until(() => signedOut.el('login-form'));
    assert.equal(signedOut.document.querySelector('tr.dispatch-call-row'), null);
    await first.offlineStore.close(); await second.offlineStore.close(); await signedOut.offlineStore.close();
});
