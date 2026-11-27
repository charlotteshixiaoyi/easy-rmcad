import test from 'node:test';
import assert from 'node:assert/strict';
import { harness } from './row-harness.mjs';

const event = h => h.training.events.find(e => e.id === h.el('event-select').value);
async function editVenue(h, venueName) {
    await h.click('[data-event-tool="edit"]');
    await h.submit('event-form', { venueName });
}

test('event venue owns map visibility and mapless fullscreen preserves call records', async () => {
    const h = await harness();
    assert.equal(h.el('venue-select'), null);
    assert.equal(h.el('venue-tab').hidden, false);
    h.run("setView('venue')");
    const calls = JSON.stringify(event(h).calls);
    await editVenue(h, 'Community center');
    assert.equal(h.el('venue-tab').hidden, true);
    assert.equal(h.el('venue-panel').hidden, true);
    assert.equal(h.run('selectedVenue'), '');
    assert.equal(h.run('activeView'), 'dispatch');
    assert.equal(JSON.stringify(event(h).calls), calls);
    h.run("setView('venue', true)");
    assert.equal(h.run('activeView'), 'dispatch');
    await h.el('dispatch-mode-toggle').fire('click').done;
    assert.equal(h.run('dispatchModeActive'), true);
    assert.equal(h.el('dispatch-panel').hidden, false);
    assert.equal(h.el('venue-panel').hidden, true);
    assert.equal(h.el('call-dock').parentElement.className, 'workspace-shell');
    assert.equal(JSON.stringify(event(h).calls), calls);
    await h.el('dispatch-mode-toggle').fire('click').done;
    await editVenue(h, 'Bill Graham');
    assert.equal(h.el('venue-tab').hidden, false);
    assert.equal(h.run('selectedVenue'), 'bill-graham');
    h.run("setView('venue')");
    assert.equal(h.el('venue-content').hidden, false);
    assert.equal(JSON.stringify(event(h).calls), calls);
});

test('new events derive their board venue from event details and can enable Bill Graham posts later', async () => {
    const h = await harness();
    await h.click('#new-event');
    assert.equal(h.el('event-form').querySelector('[name="venueName"]').getAttribute('list'), 'event-venue-options');
    await h.submit('event-form', { name: 'Venue check', date: '2026-11-27', venueName: 'Other hall' });
    assert.equal(event(h).board.venue, '');
    assert.equal(h.el('venue-tab').hidden, true);
    await editVenue(h, 'Bill Graham Civic Auditorium');
    assert.equal(h.el('venue-tab').hidden, false);
    assert.equal(h.document.querySelectorAll('.post-name-select').length, 8);
    await editVenue(h, 'Bill Graham Memorial Hall');
    assert.equal(h.el('venue-tab').hidden, true);
});

test('saved event metadata overrides an obsolete board venue on reload', async () => {
    const h = await harness();
    const saved = h.training;
    saved.events[0].venueName = 'Community center';
    saved.events[0].board.venue = 'bill-graham';
    const storage = [...h.data].map(([key, value]) => [key, key === 'ems-dispatch-training-workspace-v1' ? JSON.stringify(saved) : value]);
    const reloaded = await harness(undefined, { storage });
    assert.equal(reloaded.el('venue-tab').hidden, true);
    assert.equal(reloaded.el('venue-panel').hidden, true);
    assert.equal(reloaded.run('selectedVenue'), '');
    assert.equal(reloaded.run('activeView'), 'dispatch');
    assert.deepEqual(event(reloaded).calls, saved.events[0].calls);
});
