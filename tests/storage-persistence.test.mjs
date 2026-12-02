import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { Store } from '../server/store.mjs';
const run = promisify(execFile);

test('server restarts and live database backups retain event records and retry receipts', async t => {
    const directory = await mkdtemp(new URL('../.test-storage-', import.meta.url).pathname);
    t.after(() => rm(directory, { recursive: true, force: true }));
    const database = directory + '/dispatch.sqlite', backup = directory + '/backup.sqlite';
    let store = new Store(database);
    const manager = await store.bootstrap('storage-manager', 'Synthetic-backup-password-123');
    store.run('UPDATE users SET must_change_password = 0 WHERE id = ?', manager.id);
    const snapshot = store.createEvent(manager.id, { requestId: randomUUID(), meta: { name: 'Persistent event', date: '2026-12-01' }, board: { teams: [], locations: [], notes: '' } });
    const input = { requestId: randomUUID(), revision: 0, occurredAt: Date.now() - 1000, operation: { type: 'call.create', callId: 'persistent_call', data: { location: 'North door' } } };
    store.action(manager.id, snapshot.event.id, input);
    await run(process.execPath, [new URL('../scripts/backup-database.mjs', import.meta.url).pathname, backup], { env: { ...process.env, DB_PATH: database } });
    await assert.rejects(run(process.execPath, [new URL('../scripts/backup-database.mjs', import.meta.url).pathname, backup], { env: { ...process.env, DB_PATH: database } }), /already exists/);
    store.close(); store = new Store(database);
    try {
        const retried = store.action(manager.id, snapshot.event.id, input);
        assert.equal(retried.event.calls.length, 1); assert.equal(retried.audit.length, 2);
        assert.equal(retried.event.calls[0].createdAt, input.occurredAt);
        assert.equal(retried.audit[1].occurredAt, input.occurredAt);
        assert.ok(retried.audit[1].at >= input.occurredAt);
    } finally { store.close(); }
    const restored = new Store(backup);
    try {
        assert.equal(restored.snapshot(snapshot.event.id, manager.id).event.calls[0].location, 'North door');
        assert.equal(restored.action(manager.id, snapshot.event.id, input).event.calls.length, 1);
        assert.equal(restored.user(manager.id).role, 'supervisor');
    } finally { restored.close(); }
});
