import test from 'node:test';
import assert from 'node:assert/strict';
import { harness } from './row-harness.mjs';
import C from '../dispatch-core.js';

const event = h => h.training.events.at(-1);
const change = async (field, value) => { field.value = value; await field.fire('change').done; };

test('Units help explains posting locations, attachment and clinic arrival without changing records', async () => {
    const h = await harness();
    const before = h.data.get('ems-dispatch-training-workspace-v1');
    const help = h.el('units-location-help'), dropdown = h.el('dispatch-action-dropdown');
    assert.equal(help.parentElement.querySelector('h2').textContent, 'Units');
    await h.click('#units-location-help');
    assert.equal(dropdown.hidden, false); assert.equal(dropdown.dataset.kind, 'locations');
    assert.equal(help.getAttribute('aria-expanded'), 'true');
    assert.match(dropdown.textContent, /assigned post, not the call location/);
    assert.match(dropdown.textContent, /still see the original post/);
    assert.match(dropdown.textContent, /keep their own posts/);
    assert.match(dropdown.textContent, /clinic arrival moves the whole response group/);
    assert.match(dropdown.textContent, /clear from clinic, you can give it a new post/);
    assert.match(dropdown.textContent, /Clearing or detaching/);
    assert.match(dropdown.textContent, /Move to or drag the team/);
    await h.click('#units-location-help'); assert.equal(dropdown.hidden, true);
    await h.click('#dispatch-mode-toggle'); await h.click('#units-location-help');
    await h.document.fire('keydown', { key: 'Escape' }).done;
    assert.equal(dropdown.hidden, true); assert.equal(h.document.activeElement, help);
    assert.equal(h.run('dispatchModeActive'), true);
    await h.click('#units-location-help'); await h.click('#open-show-setup');
    assert.equal(dropdown.hidden, true); assert.equal(h.el('show-setup').open, true);
    assert.equal(h.data.get('ems-dispatch-training-workspace-v1'), before);
});

test('Out of service removes a cleared unit from both views, preserves its call history, and survives reload', async () => {
    const h = await harness(), current = () => event(h), id = current().calls[0].id;
    for (let n = 0; n < 3; n++) await h.click(`[data-call-id="${id}"] [data-row-response]`);
    const history = structuredClone(current().calls);
    assert.ok(history[0].assignments[0].releasedAt);
    await h.click('#t_training_1');
    const button = h.el('unit-out-of-service');
    assert.equal(button.parentElement, h.el('venue-meal-action').parentElement);
    assert.equal(button.disabled, false);
    await h.click('#unit-out-of-service');
    assert.equal(current().board.teams.some(t => t.id === 't_training_1'), false);
    assert.deepEqual(current().calls, history);
    assert.equal(h.el('t_training_1'), null);
    assert.equal(h.document.querySelector('[data-map-team="t_training_1"]'), null);
    assert.equal(h.document.querySelector('[data-move-team="t_training_1"]'), null);
    assert.equal(h.el('venue-selection').hidden, true);
    assert.doesNotThrow(() => C.validateBackup({schemaVersion:1,events:[current()]}));
    const reloaded = await harness(undefined, {storage:[...h.data]});
    assert.equal(event(reloaded).board.teams.some(t => t.id === 't_training_1'), false);
    assert.deepEqual(event(reloaded).calls, history);
});

test('Out of service keeps units with active calls or resource tasks on the board', async () => {
    const h = await harness();
    for (const id of ['t_training_1', 't_training_3']) {
        await h.click('#' + id);
        const before = h.data.get('ems-dispatch-training-workspace-v1');
        assert.equal(h.el('unit-out-of-service').disabled, true);
        assert.match(h.el('unit-out-of-service').title, /Clear this unit/);
        await h.click('#unit-out-of-service');
        assert.equal(h.data.get('ems-dispatch-training-workspace-v1'), before);
        assert.ok(event(h).board.teams.some(t => t.id === id));
    }
});

test('viewers cannot take a unit out of service', async () => {
    const now = Date.now(), snapshot = C.createEvent({name:'Read only units',date:'2026-12-06'}, {
        teams:[{id:'t_readonly_unit',name:'VIEW-1',status:'roaming',zone:'field-zone',location:'unassigned',statusSince:now,mealBreak:null}],locations:[],notes:''
    }, {id:'readonly_units_event',now});
    let writes = 0;
    const h = await harness(async (url, options = {}) => {
        if (options.method && options.method !== 'GET') writes++;
        const data = url.endsWith('/session') ? {mode:'shared',authenticated:true,user:{id:'viewer-account',username:'viewer',role:'viewer'},csrf:'synthetic'}
            : url.endsWith('/events') ? {events:[snapshot]} : {event:snapshot,audit:[]};
        return {ok:true,status:200,json:async()=>structuredClone(data)};
    });
    await h.click('#t_readonly_unit');
    assert.equal(h.el('unit-out-of-service').disabled, true);
    await h.click('#unit-out-of-service');
    assert.equal(writes, 0);
    assert.ok(h.el('t_readonly_unit'));
});

test('board cards, map markers, the unit list and roster all select without creating or progressing a call', async () => {
    const h = await harness();
    const before = h.data.get('ems-dispatch-training-workspace-v1');
    const inspector = h.el('venue-inspector');
    const rows = [...h.el('call-list').querySelectorAll('.dispatch-call-row')];
    await h.click('#dispatch-tab');
    for (const id of ['t_training_1', 't_training_2', 't_training_3']) {
        await h.click('#' + id);
        assert.equal(h.el('venue-selected-name').textContent, event(h).board.teams.find(t => t.id === id).name);
        assert.equal(h.el(id).getAttribute('aria-pressed'), 'true');
        assert.equal(h.data.get('ems-dispatch-training-workspace-v1'), before);
    }
    await h.click('#venue-tab');
    await h.click('[data-map-team="t_training_2"]');
    await h.click('[data-move-team="t_training_1"]');
    await h.click('[data-select-unit="t_training_3"]');
    assert.equal(h.el('venue-inspector'), inspector);
    assert.equal(h.el('venue-selected-name').textContent, 'TRAIN-3');
    assert.equal(h.data.get('ems-dispatch-training-workspace-v1'), before);
    assert.deepEqual(h.el('call-list').querySelectorAll('.dispatch-call-row'), rows);
    assert.match(h.el('unit-call-links').textContent, /View call #2/);
    await h.click('#venue-deselect');
    assert.equal(h.el('venue-selection').hidden, true);
    assert.equal(h.el('unit-selection-empty').hidden, false);
    assert.equal(h.data.get('ems-dispatch-training-workspace-v1'), before);
});

test('unit controls support moving, breaks and explicit dispatch at a custom venue', async () => {
    const h = await harness();
    await h.click('[data-event-tool="edit"]');
    await h.submit('event-form', { venueName: 'Community park' });
    h.el('newLocationInput').value = 'East gate';
    await h.el('location-form').fire('submit').done;
    const post = event(h).board.locations.at(-1);
    await h.click('#t_training_2');
    await change(h.el('venue-selected-destination'), post.id);
    assert.equal(event(h).board.teams[1].location, post.id);
    assert.equal(h.el('venue-selected-post').textContent, 'East gate');
    await h.click('#venue-meal-action');
    assert.ok(event(h).board.teams[1].mealBreak);
    assert.equal(h.el('unit-call-action').disabled, true);
    await h.click('#venue-meal-action');
    assert.ok(event(h).board.teams[1].mealBreak.returnedAt);
    assert.equal(h.el('unit-call-action').disabled, false);
    const count = event(h).calls.length;
    await h.click('#unit-call-action');
    assert.equal(event(h).calls.length, count + 1);
    assert.equal(event(h).calls.at(-1).assignments[0].teamId, 't_training_2');
    assert.equal(h.el('unit-call-action').hidden, true);
    assert.match(h.el('unit-call-links').textContent, /View call #3/);
});

test('fullscreen keeps the same view, selection, call rows and navigation through view switches', async () => {
    const h = await harness();
    await h.click('#dispatch-tab');
    await h.click('#t_training_2');
    const before = h.data.get('ems-dispatch-training-workspace-v1');
    const parent = h.el('call-dock').parentElement;
    const row = h.el('call-list').querySelector('.dispatch-call-row');
    await h.click('#dispatch-mode-toggle');
    assert.equal(h.run('activeView'), 'dispatch');
    assert.equal(h.run('dispatchModeActive'), true);
    await h.click('#venue-tab');
    assert.equal(h.run('dispatchModeActive'), true);
    assert.equal(h.run('activeView'), 'venue');
    assert.equal(h.el('venue-tab').getAttribute('aria-selected'), 'true');
    assert.equal(h.run('selectedVenueTeam'), 't_training_2');
    assert.equal(h.el('call-dock').parentElement, parent);
    assert.equal(h.el('call-list').querySelector('.dispatch-call-row'), row);
    await h.click('#dispatch-tab');
    assert.equal(h.run('dispatchModeActive'), true);
    await h.click('#dispatch-mode-toggle');
    assert.equal(h.run('activeView'), 'dispatch');
    assert.equal(h.data.get('ems-dispatch-training-workspace-v1'), before);
});

test('setup has three entry tasks while Admin tools keeps existing management and post editing', async () => {
    const h = await harness(undefined, { manualWheelchairs: true });
    assert.equal(h.el('event-menu').querySelector('summary').textContent, 'Admin tools');
    const setup = h.document.querySelector('.board-setup-menu');
    assert.equal(h.document.querySelector('.masthead').contains(setup), true);
    for (const id of ['team-form', 'location-form', 'setup-wheelchair-form']) assert.equal(setup.contains(h.el(id)), true, id);
    for (const id of ['event-edit-action', 'team-details', 'edit-posts-toggle']) assert.equal(h.el('event-menu').contains(h.el(id)), true, id);
    await h.click('#open-show-setup');
    assert.equal(setup.open, true);
    assert.equal(h.el('open-show-setup').getAttribute('aria-expanded'), 'true');
    await h.click('#open-show-setup');
    assert.equal(setup.open, false);
    h.el('event-menu').open = true;
    await h.click('#edit-posts-toggle');
    assert.equal(h.el('event-menu').open, false);
    assert.equal(h.run('activeView'), 'dispatch');
    assert.equal(h.el('finish-posts').hidden, false);
    await h.click('#finish-posts');
    assert.equal(h.el('edit-posts-toggle').getAttribute('aria-pressed'), 'false');
    assert.equal(h.el('finish-posts').hidden, true);
    await h.click('#wheelchair-summary');
    assert.equal(h.el('wheelchair-dialog').dataset.view, 'manager');
    assert.match(h.el('wheelchair-summary').textContent, /Wheelchairs.*Clinic.*Table service.*In use.*Manage/);
});

test('quick setup adds a unit and post and saves wheelchair counts in place', async () => {
    const h = await harness();
    await h.click('#new-event');
    await h.submit('event-form', { name: 'Setup test', date: '2026-12-06', venueName: 'Community park' });
    await h.click('#open-show-setup');
    h.el('newTeamInput').value = 'UNIT-4';
    await h.el('team-form').fire('submit').done;
    assert.equal(event(h).board.teams.at(-1).name, 'UNIT-4');
    h.el('newLocationInput').value = 'East gate';
    await h.el('location-form').fire('submit').done;
    assert.equal(event(h).board.locations.at(-1).name, 'East gate');
    await h.submit('setup-wheelchair-form', { clinic: '2', table: '1' });
    assert.equal(event(h).wheelchairInventory.chairs.length, 3);
    assert.equal(h.el('setup-chair-note').textContent, 'Wheelchair counts saved.');
    assert.ok(!h.el('wheelchair-dialog').open);
    const field = h.el('setup-wheelchair-form').querySelector('[name="clinic"]');
    field.value = '5'; await field.fire('input').done;
    await h.tick();
    assert.equal(field.value, '5');
    assert.equal(event(h).wheelchairInventory.chairs.length, 3);
});

test('resource-only units use yellow consistently and return to green when their task is complete', async () => {
    const h = await harness();
    await h.click('#t_training_3');
    for (const node of [h.el('t_training_3'), h.el('status-t_training_3'), h.document.querySelector('[data-move-team="t_training_3"]'), h.document.querySelector('[data-map-team="t_training_3"]'), h.el('venue-selected-name'), h.el('venue-selected-status')]) assert.equal(node.dataset.teamColor, 'yellow');
    assert.equal(h.el('unit-call-action').hidden, true);
    assert.equal(h.document.querySelector('.venue-legend [data-status="resource"]').textContent, 'Resource task');
    const call = event(h).calls[1];
    await h.click(`[data-call-id="${call.id}"] [data-row-resources]`);
    await h.click(`[data-call-id="${call.id}"] [data-task-complete]`);
    assert.equal(h.el('t_training_3').dataset.teamColor, 'green');
    assert.equal(h.el('venue-selected-status').dataset.teamColor, 'green');
    assert.equal(h.el('unit-call-action').hidden, false);
});

test('map options retain pit orientation and additional floor controls without changing call records', async () => {
    const h = await harness();
    const calls = event(h).calls;
    const options = h.el('venue-additional-locations');
    assert.equal(options.querySelector('summary').textContent, 'Map options');
    assert.equal(options.contains(h.el('map-pit-side')), true);
    for (const id of ['venue-show-outside', 'venue-show-basement', 'venue-show-third']) assert.equal(options.contains(h.el(id)), true);
    await change(h.el('map-pit-side'), 'stage-right');
    h.el('venue-show-third').checked = true;
    await h.el('venue-show-third').fire('change').done;
    assert.equal(event(h).board.pitSide, 'stage-right');
    assert.ok(event(h).board.additionalVenueLocations.includes('3'));
    assert.deepEqual(event(h).calls, calls);
    options.open = true;
    await options.fire('keydown', { key: 'Escape' }).done;
    assert.equal(options.open, false);
    assert.equal(h.document.activeElement, options.querySelector('summary'));
});
