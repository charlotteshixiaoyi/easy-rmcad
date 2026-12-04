const { test } = require('node:test');
const assert = require('node:assert/strict');
const W = require('../wheelchair-model.js');

test('starting locations and total reflect physical inventory', () => {
    assert.deepEqual(W.counts(W.create(2, 3)), { clinic: 2, table: 3, busy: 0, total: 5 });
});
test('Resources followed by transport reuses the same chair and transfers its team badge', () => {
    const state = W.create(2, 2);
    const first = W.attach(state, { callId: 'call-1', teamId: 'support', source: 'table', taskId: 'task-1' });
    const second = W.transport(state, { callId: 'call-1', teamId: 'primary' });
    assert.equal(first, second);
    assert.equal(second.teamId, 'primary');
    assert.deepEqual(W.counts(state), { clinic: 2, table: 1, busy: 1, total: 4 });
});
test('clinic arrival stays occupied and only the transporting team releases the chair', () => {
    const state = W.create(2, 2);
    W.transport(state, { callId: 'call-1', teamId: 'primary', source: 'table' });
    W.arrive(state, 'call-1', 'support');
    assert.equal(W.forCall(state, 'call-1').location, 'transport');
    W.arrive(state, 'call-1', 'primary');
    assert.equal(W.forCall(state, 'call-1').location, 'clinic');
    assert.equal(W.counts(state).clinic, 2);
    assert.equal(W.clearTeam(state, 'call-1', 'support'), false);
    assert.equal(W.clearTeam(state, 'call-1', 'primary'), true);
    assert.deepEqual(W.counts(state), { clinic: 3, table: 1, busy: 0, total: 4 });
});
test('clearing early never teleports a chair into clinic', () => {
    const state = W.create(1, 1);
    W.transport(state, { callId: 'call-1', teamId: 'primary', source: 'table' });
    assert.equal(W.clearTeam(state, 'call-1', 'primary'), false);
    assert.deepEqual(W.counts(state), { clinic: 1, table: 0, busy: 1, total: 2 });
});
test('returning a cancelled wheelchair to table restores availability once', () => {
    const state = W.create(1, 1);
    const chair = W.attach(state, { callId: 'call-1', teamId: 'team', source: 'table' });
    W.returnChair(state, chair.id, 'table');
    assert.deepEqual(W.counts(state), { clinic: 1, table: 1, busy: 0, total: 2 });
    assert.throws(() => W.returnChair(state, chair.id, 'table'), /already been returned/);
});
test('empty-chair moves change location and preserve the total', () => {
    const state = W.create(3, 0);
    W.move(state, 'clinic', 'table');
    assert.deepEqual(W.counts(state), { clinic: 2, table: 1, busy: 0, total: 3 });
    W.move(state, 'table', 'clinic');
    assert.equal(W.counts(state).clinic, 3);
});
test('clinic discharge uses a chair without a dispatch team and returns it', () => {
    const state = W.create(1, 2);
    const chair = W.attach(state, { callId: null, teamId: null, source: 'clinic', purpose: 'discharge' });
    assert.equal(chair.location, 'discharge');
    assert.equal(chair.teamId, null);
    assert.deepEqual(W.counts(state), { clinic: 0, table: 2, busy: 1, total: 3 });
    W.returnChair(state, chair.id, 'clinic');
    assert.equal(W.counts(state).clinic, 1);
});
test('exhausted inventory rejects allocation without a negative count or duplicate chair', () => {
    const state = W.create(0, 1);
    W.attach(state, { callId: 'call-1', teamId: 'a', source: 'table' });
    const before = W.copy(state);
    assert.throws(() => W.attach(state, { callId: 'call-2', teamId: 'b', source: 'table' }), /No wheelchair/);
    assert.deepEqual(state, before);
});
