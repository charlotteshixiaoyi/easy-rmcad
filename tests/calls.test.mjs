import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const Core = createRequire(import.meta.url)('../dispatch-core.js');
const baseTime = 1800000000000;
const fixtureBoard = () => ({ teams: ['1', '2'].map((n, i) => ({ id: `t${n}`, name: `TEAM-${n}`, status: 'roaming', location: 'venue-1-polk', zone: 'field-zone', statusSince: baseTime - 1000, mealBreak: null })), locations: [], notes: '', venue: 'bill-graham', venueBoardPosts: ['venue-1-polk'], pitSide: 'stage-left', additionalVenueLocations: [] });
const fields = () => ({ reporter: 'Security', nature: 'Injury', location: '1st floor Polk', postId: 'venue-1-polk', patient: { age: 30, sex: 'Unknown', chiefComplaint: 'Training example only' }, emsRequested: false, resources: [] });
function fixture() {
    let now = baseTime;
    let event = Core.createEvent({ name: 'Training test', date: '2026-11-26', venueName: 'Test venue' }, fixtureBoard(), { id: 'event1', now });
    const log = [];
    const apply = (type, data = {}, callId = type === 'call.create' ? undefined : event.calls[0]?.id, role = 'dispatcher') => {
        const result = Core.applyOperation(event, { type, callId, data }, { now: ++now, actor: 'tester', role, newId: 'call' + now });
        event = result.event; log.push(result.audit); return result;
    };
    return { apply, log, get event() { return event; } };
}
test('a pending call needs no available team and keeps exactly the three patient fields', () => {
    const f = fixture(); f.apply('call.create', { ...fields(), patient: { ...fields().patient, name: 'discarded', address: 'discarded' } });
    assert.equal(f.event.calls[0].stage, 'pending');
    assert.deepEqual(Object.keys(f.event.calls[0].patient), ['age', 'sex', 'chiefComplaint']);
    assert.equal(f.event.calls[0].number, 1);
    f.apply('call.create', fields()); assert.equal(f.event.calls[1].number, 2);
});
test('assignment, on-scene, transport, arrival and closure update the same team and call', () => {
    const f = fixture(); f.apply('call.create', fields());
    f.apply('call.assign', { teamId: 't1' }); assert.equal(f.event.board.teams[0].status, 'dispatched');
    f.apply('call.progress', { stage: 'onscene' }); assert.equal(f.event.board.teams[0].status, 'onscene');
    f.apply('call.progress', { stage: 'transporting', treatmentLocation: 'Main Medical' });
    f.apply('call.progress', { stage: 'arrived', treatmentLocation: 'Main Medical' });
    assert.equal(f.event.board.teams[0].zone, 'field-zone');
    f.apply('call.close', { resolution: 'Treated and released' });
    assert.equal(f.event.board.teams[0].status, 'roaming');
    assert.equal(Core.assigned(f.event.calls[0]).length, 0);
    assert.equal(f.event.calls[0].stage, 'closed');
    const times = f.event.calls[0].timestamps;
    assert.ok(times.created < times.dispatched && times.dispatched < times.onscene && times.onscene < times.transporting && times.transporting < times.arrived && times.arrived < times.closed);
});
test('assigning and arrival on scene both preserve the unit map position', () => {
    const f = fixture(); f.apply('call.create', { ...fields(), postId: 'venue-2-larkin' });
    f.apply('call.assign', { teamId: 't1' }); assert.equal(f.event.board.teams[0].location, 'venue-1-polk');
    f.apply('call.progress', { stage: 'onscene' }); assert.equal(f.event.board.teams[0].location, 'venue-1-polk');
});
test('a unit can be attached to two open calls without releasing either', () => {
    const f = fixture(); f.apply('call.create', fields()); const first = f.event.calls[0].id;
    f.apply('call.assign', { teamId: 't1' }, first);
    f.apply('call.create', fields());
    f.apply('call.assign', { teamId: 't1' }, f.event.calls[1].id);
    assert.equal(Core.assigned(f.event.calls[0]).length, 1); assert.equal(Core.assigned(f.event.calls[1]).length, 1);
});
test('multiple units can respond and releasing one keeps the call open', () => {
    const f = fixture(); f.apply('call.create', fields()); f.apply('call.assign', { teamId: 't1' }); f.apply('call.assign', { teamId: 't2' });
    f.apply('call.release', { teamId: 't1', availableOnScene: true });
    assert.equal(f.event.board.teams[0].status, 'availableonscene');
    assert.equal(Core.assigned(f.event.calls[0]).length, 1);
    assert.equal(f.event.calls[0].stage, 'dispatched');
});
test('an additional team starts dispatched and has independent response milestones', () => {
    const f = fixture(); f.apply('call.create', fields()); f.apply('call.assign', { teamId: 't1' });
    f.apply('call.progress', { stage: 'onscene' }); f.apply('call.assign', { teamId: 't2' });
    assert.equal(f.event.board.teams[1].status, 'dispatched');
    assert.throws(() => f.apply('call.progress', { stage: 'transporting' }), /Choose the responding unit/);
    f.apply('call.progress', { stage: 'transporting', teamId: 't1' });
    assert.equal(f.event.board.teams[0].status, 'transporting'); assert.equal(f.event.board.teams[1].status, 'dispatched');
    f.apply('call.progress', { stage: 'onscene', teamId: 't2' });
    assert.equal(f.event.board.teams[1].status, 'onscene');
    assert.equal(f.event.calls[0].stage, 'transporting');
    assert.ok(f.event.calls[0].assignments[1].timestamps.onscene > f.event.calls[0].timestamps.onscene);
});
test('stage corrections and reopening retain the previous history', () => {
    const f = fixture(); f.apply('call.create', fields()); f.apply('call.assign', { teamId: 't1' }); f.apply('call.progress', { stage: 'onscene' });
    const firstArrival = f.event.calls[0].timestamps.onscene;
    assert.throws(() => f.apply('call.progress', { stage: 'dispatched' }), /Correct response status/);
    assert.throws(() => f.apply('call.correctStage', { stage: 'dispatched', reason: '' }), /required/);
    f.apply('call.correctStage', { stage: 'dispatched', reason: 'Training correction' });
    assert.equal(f.event.calls[0].timestamps.onscene, firstArrival);
    f.apply('call.cancel', { resolution: 'Unable to locate' });
    assert.equal(f.event.board.teams[0].status, 'roaming');
    f.apply('call.reopen', { reason: 'Caller returned' });
    assert.equal(f.event.calls[0].stage, 'pending'); assert.equal(f.event.calls[0].assignments.length, 1);
    assert.ok(f.log.some(x => x.type === 'call.correctStage') && f.log.some(x => x.type === 'call.cancel'));
});
test('EMS and resource requests have their own timestamp and outstanding list', () => {
    const f = fixture(); f.apply('call.create', fields()); f.apply('call.ems');
    assert.ok(f.event.calls[0].timestamps.emsRequested);
    assert.throws(() => f.apply('call.ems'), /already/);
    f.apply('call.resources', { resources: ['AED', 'Doctor', 'AED'] });
    assert.deepEqual(f.event.calls[0].resources, ['AED', 'Doctor']);
    f.apply('call.resources', { resources: [] }); assert.equal(f.event.calls[0].resources.length, 0);
});
test('editing the three patient fields retains the previous values in the audit record', () => {
    const f = fixture(); f.apply('call.create', fields());
    const result = f.apply('call.edit', { ...fields(), patient: { age: 32, sex: 'Female', chiefComplaint: 'Corrected training complaint' } });
    assert.equal(result.audit.details.before.patient.age, 30);
    assert.equal(result.audit.details.after.patient.age, 32);
    assert.equal(f.event.calls[0].patient.chiefComplaint, 'Corrected training complaint');
});
test('closed events and viewer accounts cannot be edited', () => {
    const f = fixture(); assert.throws(() => f.apply('call.create', fields(), undefined, 'viewer'), /view-only/);
    assert.throws(() => f.apply('event.close'), /supervisor/);
    f.apply('event.close', {}, undefined, 'supervisor');
    assert.throws(() => f.apply('call.create', fields()), /closed/);
    f.apply('event.reopen', {}, undefined, 'supervisor'); f.apply('call.create', fields());
    assert.throws(() => f.apply('event.close', {}, undefined, 'supervisor'), /all open calls/);
});
test('assigned units cannot disappear through an old board backup or Undo', () => {
    const f = fixture(); f.apply('call.create', fields()); f.apply('call.assign', { teamId: 't1' });
    const next = structuredClone(f.event.board); next.teams.shift();
    assert.throws(() => f.apply('board.replace', next), /before removing/);
    const old = fixtureBoard(); assert.throws(() => f.apply('board.replace', old), /active work/);
});
test('invalid values and workflow skips are rejected while every roster team remains assignable', () => {
    const f = fixture(); assert.throws(() => f.apply('call.create', { ...fields(), patient: { ...fields().patient, age: 140 } }), /Age/);
    assert.throws(() => f.apply('call.create', { ...fields(), patient: { ...fields().patient, chiefComplaint: 'x'.repeat(501) } }), /500/);
    f.apply('call.create', fields());
    assert.throws(() => f.apply('call.progress', { stage: 'onscene' }), /Assign a unit/);
    const b = structuredClone(f.event.board); b.teams[0].mealBreak = { startedAt: baseTime, returnedAt: null }; f.apply('board.replace', b);
    f.apply('call.assign', { teamId: 't1' });
    assert.equal(Core.assigned(f.event.calls[0])[0].teamId, 't1');
    f.apply('call.release', { teamId: 't1' });
    f.apply('call.assign', { teamId: 't2' });
    assert.throws(() => f.apply('call.progress', { stage: 'arrived' }), /Start transport/);
    assert.throws(() => f.apply('call.progress', { stage: 'transporting' }), /arrival on scene/);
});
test('workspace backups validate links and never reuse an existing call number', () => {
    const f = fixture(); f.apply('call.create', fields()); f.apply('call.assign', { teamId: 't1' });
    const backup = { schemaVersion: 1, events: [f.event] };
    assert.deepEqual(Core.validateBackup(backup), backup);
    const broken = structuredClone(backup); broken.events[0].board.teams = [];
    assert.throws(() => Core.validateBackup(broken), /assignment/);
    const numbers = structuredClone(backup); numbers.events[0].nextCallNumber = 1;
    assert.throws(() => Core.validateBackup(numbers), /next call number/);
});
