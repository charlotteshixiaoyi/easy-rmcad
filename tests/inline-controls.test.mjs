import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { harness } from './row-harness.mjs';

const event = h => h.training.events[0];
const choose = (form, name, value) => { for (const input of form.querySelectorAll(`[name="${name}"]`)) input.checked = input.value === value; };
async function mode(h, value) {
    const form = h.el('wc-transport-form'); choose(form, 'mode', value);
    await form.querySelector(`[name="mode"][value="${value}"]`).fire('change').done;
}
const response = (h, id) => h.click(`[data-call-id="${id}"] [data-row-response]`);

test('Add post stays available in Map and fullscreen, and adds selected venue posts without changing views', async () => {
    const h = await harness();
    await h.click('#venue-tab'); await h.click('#open-show-setup');
    assert.equal(h.el('show-setup').contains(h.el('location-form')), true);
    assert.equal(h.el('location-form').hidden, false);
    h.el('newVenuePostSelect').value = 'venue-4-polk';
    await h.el('location-form').fire('submit').done;
    assert.ok(event(h).board.venueBoardPosts.includes('venue-4-polk'));
    assert.equal(h.run('activeView'), 'venue');
    await h.click('#dispatch-mode-toggle');
    h.el('newVenuePostSelect').value = 'venue-4-larkin';
    await h.el('location-form').fire('submit').done;
    assert.ok(event(h).board.venueBoardPosts.includes('venue-4-larkin'));
    assert.equal(h.run('dispatchModeActive'), true);
    await h.click('#dispatch-tab');
    h.el('newVenuePostSelect').value = 'venue-4-grove';
    await h.el('location-form').fire('submit').done;
    assert.ok(event(h).board.venueBoardPosts.includes('venue-4-grove'));
    assert.equal(h.run('activeView'), 'dispatch');
    assert.equal(h.run('dispatchModeActive'), true);
    const css = fs.readFileSync(new URL('../board.css', import.meta.url), 'utf8');
    assert.doesNotMatch(css, /\.is-venue-view[^{}]*#location-form\s*\{[^}]*display:\s*none/);
});

test('the plus dropdown uses colored unit choices and minus detaches and frees only the selected team', async () => {
    const h = await harness(undefined, { manualWheelchairs: true }), id = event(h).calls[0].id;
    const original = structuredClone(event(h).calls[0].assignments[0]);
    await h.click(`[data-call-id="${id}"] [data-row-attach]`);
    const dropdown = h.el('dispatch-action-dropdown');
    assert.equal(dropdown.hidden, false); assert.equal(dropdown.dataset.kind, 'attach');
    assert.equal(dropdown.closest('dialog'), null); assert.ok(!h.el('workspace-dialog').open);
    const available = dropdown.querySelector('[data-attach-team="t_training_2"]'), resource = dropdown.querySelector('[data-attach-team="t_training_3"]');
    assert.equal(available.dataset.teamColor, 'green'); assert.equal(available.disabled, false);
    assert.equal(resource.dataset.teamColor, 'yellow'); assert.equal(resource.disabled, true); assert.match(resource.textContent, /🟡/);
    await available.fire('click').done;
    assert.equal(dropdown.hidden, true);
    const minus = h.document.querySelector(`[data-call-id="${id}"] [data-row-detach][data-team-id="t_training_2"]`);
    assert.ok(minus); assert.match(minus.getAttribute('aria-label'), /Detach and free/);
    await minus.fire('click').done;
    assert.equal(event(h).board.teams[1].status, 'roaming');
    assert.ok(event(h).calls[0].assignments.find(a => a.teamId === 't_training_2').releasedAt);
    assert.deepEqual(event(h).calls[0].assignments[0], original);
    assert.equal(h.document.querySelector(`[data-call-id="${id}"] [data-row-detach][data-team-id="t_training_2"]`), null);
    assert.ok(!h.el('workspace-dialog').open); assert.ok(!h.el('wheelchair-dialog').open);
});

test('dropdown keyboard search skips unavailable teams and Escape closes it without exiting fullscreen', async () => {
    const h = await harness(undefined, { manualWheelchairs: true }), id = event(h).calls[0].id;
    await h.click('#dispatch-mode-toggle');
    const open = () => h.click(`[data-call-id="${id}"] [data-row-attach]`);
    await open();
    await h.document.fire('keydown', { key: 'Escape' }).done;
    assert.equal(h.el('dispatch-action-dropdown').hidden, true); assert.equal(h.run('dispatchModeActive'), true);
    await open();
    const search = h.el('dispatch-action-dropdown').querySelector('[data-attach-search]');
    search.value = 'TRAIN-3'; await search.fire('input').done;
    await search.fire('keydown', { key: 'ArrowDown' }).done; assert.equal(h.document.activeElement, search);
    search.value = 'TRAIN-2'; await search.fire('input').done; await search.fire('keydown', { key: 'ArrowDown' }).done;
    assert.equal(h.document.activeElement.dataset.attachTeam, 't_training_2');
    await h.document.activeElement.fire('click').done;
    assert.equal(event(h).calls[0].assignments.filter(a => a.releasedAt === null).length, 2);
    assert.equal(h.run('dispatchModeActive'), true);
});

test('transport choices open inline, Cancel leaves records unchanged, and transport and resource colors differ', async () => {
    const h = await harness(undefined, { manualWheelchairs: true }), id = event(h).calls[0].id;
    const before = h.data.get('ems-dispatch-training-workspace-v1');
    await response(h, id);
    const dropdown = h.el('dispatch-action-dropdown');
    assert.equal(dropdown.dataset.kind, 'transport'); assert.equal(dropdown.hidden, false); assert.ok(!h.el('wheelchair-dialog').open);
    await mode(h, 'wheelchair'); await h.click('#dispatch-action-dropdown [data-close-dropdown]');
    assert.equal(h.data.get('ems-dispatch-training-workspace-v1'), before);
    await response(h, id); await mode(h, 'walking'); await h.el('wc-transport-form').fire('submit').done;
    assert.equal(event(h).calls[0].assignments[0].stage, 'transporting'); assert.equal(dropdown.hidden, true);
    const other = event(h).calls[1].id, row = h.document.querySelector(`[data-call-id="${other}"].dispatch-call-row`);
    const transport = row.querySelector('[data-unit-select] option[value="t_training_1"]'), resource = row.querySelector('[data-unit-select] option[value="t_training_3"]');
    assert.equal(transport.dataset.teamColor, 'amber'); assert.match(transport.textContent, /🟠/);
    assert.equal(resource.dataset.teamColor, 'yellow'); assert.match(resource.textContent, /🟡/);
});

test('inline wheelchair transport and early clearing preserve inventory and free the unit', async () => {
    const h = await harness(undefined, { manualWheelchairs: true }), id = event(h).calls[0].id;
    await response(h, id); await mode(h, 'wheelchair'); choose(h.el('wc-transport-form'), 'source', 'table');
    await h.el('wc-transport-form').fire('submit').done;
    assert.equal(event(h).wheelchairInventory.chairs.filter(c => c.status === 'in-use').length, 2);
    h.run("selectVenueTeam('t_training_1')"); h.el('venue-selected-status').value = 'roaming'; await h.el('venue-selected-status').fire('change').done;
    assert.equal(h.el('dispatch-action-dropdown').dataset.kind, 'clear'); assert.ok(!h.el('wheelchair-dialog').open);
    choose(h.el('wc-clear-form'), 'disposition', 'table'); await h.el('wc-clear-form').fire('submit').done;
    assert.equal(event(h).board.teams[0].status, 'roaming');
    assert.equal(event(h).wheelchairInventory.chairs.filter(c => c.status === 'in-use').length, 1);
    assert.equal(event(h).wheelchairInventory.chairs.length, 4);
});
