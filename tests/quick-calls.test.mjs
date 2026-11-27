import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const C = createRequire(import.meta.url)('../dispatch-core.js');
const now = Date.now();
const initial = () => C.createEvent({ name: 'Radio test', date: '2026-11-26' }, { teams: [{ id: 't1', name: 'ONE', status: 'roaming', location: 'unassigned', statusSince: now, mealBreak: null }, { id: 't2', name: 'TWO', status: 'roaming', location: 'unassigned', statusSince: now, mealBreak: null }], locations: [], notes: '' }, { id: 'event1', now });
const apply = (event, type, data = {}, callId) => C.applyOperation(event, { type, data, callId }, { now: Math.max(Date.now(), event.updatedAt + 1), actor: 'test', role: 'dispatcher', newId: 'newcall1' });
test('a radio call can be logged and dispatched with every clinical and location field unknown', () => {
    const { event } = apply(initial(), 'call.create', { teamId: 't1' }, 'stable_call_id');
    const call = event.calls[0];
    assert.equal(call.id, 'stable_call_id'); assert.equal(call.location, ''); assert.equal(call.reporter, 'Unknown');
    assert.deepEqual(call.patient, { age: '', sex: 'Unknown', chiefComplaint: '' });
    assert.equal(call.stage, 'dispatched'); assert.equal(event.board.teams[0].status, 'dispatched');
    assert.equal(call.timestamps.created, call.timestamps.dispatched);
});
test('field patches preserve unrelated information and reject stale field values', () => {
    let event = apply(initial(), 'call.create').event;
    event = apply(event, 'call.patch', { fields: [{ path: 'patient.age', expected: '', value: 40 }] }, event.calls[0].id).event;
    const result = apply(event, 'call.patch', { fields: [{ path: 'location', expected: '', value: 'Near the stage' }] }, event.calls[0].id);
    assert.equal(result.event.calls[0].patient.age, 40);
    assert.equal(result.audit.details.changes[0].before, '');
    assert.throws(() => apply(result.event, 'call.patch', { fields: [{ path: 'location', expected: '', value: 'A stale update' }] }, event.calls[0].id), /updated elsewhere/);
});
test('adding a team preserves the current assignment and accepts every roster team', () => {
    let event = apply(initial(), 'call.create', { teamId: 't1' }).event;
    const id = event.calls[0].id;
    event.board.teams[1].status = 'offduty';
    event = apply(event, 'call.reassign', { fromTeamId: 't1', teamId: 't2' }, id).event;
    assert.equal(event.board.teams[0].status, 'dispatched'); assert.equal(event.board.teams[1].status, 'dispatched');
    assert.deepEqual(C.assigned(event.calls[0]).map(a=>a.teamId), ['t1','t2']);
    assert.throws(() => apply(event, 'call.assign', { teamId: 't2' }, id), /already responds/);
});
test('units can clear promptly and documentation can be completed after closing without reopening the response', () => {
    let event = apply(initial(), 'call.create', { teamId: 't1' }).event; const id = event.calls[0].id;
    event = apply(event, 'call.close', {}, id).event;
    assert.equal(event.calls[0].resolution, ''); assert.equal(event.board.teams[0].status, 'roaming');
    const closedAt = event.calls[0].timestamps.closed;
    event = apply(event, 'call.patch', { fields: [{ path: 'patient.chiefComplaint', expected: '', value: 'Ankle pain' }, { path: 'resolution', expected: '', value: 'Discharged (Self)' }] }, id).event;
    assert.equal(event.calls[0].stage, 'closed'); assert.equal(event.calls[0].timestamps.closed, closedAt);
    assert.equal(event.calls[0].patient.chiefComplaint, 'Ankle pain');
});
