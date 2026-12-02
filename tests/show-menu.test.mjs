import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { harness } from './row-harness.mjs';
import { createApplication } from '../server/app.mjs';
const require = createRequire(import.meta.url), C = require('../dispatch-core.js');
const { MemoryStore } = require('../offline-store.js');
const venues = ['Bill Graham Civic Auditorium', 'Fox Theater', 'Greek Theatre', 'Shoreline', 'Civic Center Plaza'];
const makeShow = (name, venueName, id, date = '2026-12-01') => C.createEvent({ name, venueName, date }, { teams: [], locations: [], notes: '' }, { id, now: Date.now() });
const examples = () => [makeShow('Friday show', venues[0], 'show_bgc', '2026-12-04'), makeShow('Greek evening', venues[2], 'show_greek', '2026-12-05'), makeShow('Studio show', 'Warehouse Studio', 'show_custom', '2026-12-06')];
const reply = data => ({ ok: true, status: 200, json: async () => structuredClone(data) });
function mockApi(role, shows = examples()) {
    const user = { id: 'menu-' + role, username: role, role }, requests = [];
    const fetcher = async (url, options = {}) => {
        if (url.endsWith('/session')) return reply({ mode: 'shared', authenticated: true, user, csrf: 'synthetic-csrf' });
        if (url.endsWith('/events')) return reply({ events: shows });
        if (url.endsWith('/logout')) return reply({ ok: true });
        const show = shows.find(event => url.endsWith('/events/' + event.id));
        if (show) return reply({ event: show, audit: [] });
        requests.push([url, options]); throw Error('Unexpected request ' + url);
    };
    return { fetcher, user, requests };
}
async function chooseVenue(h, name) {
    const select = h.el('show-venue-filter'), option = select.querySelectorAll('option').find(node => node.textContent === name);
    assert.ok(option, 'Missing venue ' + name); select.value = option.value; await select.fire('change').done;
}
const rows = h => h.el('show-list').querySelectorAll('tr');

test('every role lands on the show menu before opening dispatch', async () => {
    for (const role of ['supervisor', 'dispatcher', 'viewer']) {
        const { fetcher, requests } = mockApi(role), h = await harness(fetcher, { showMenu: true });
        assert.equal(h.el('show-menu').hidden, false); assert.equal(h.document.querySelector('.workspace-shell').hidden, true);
        assert.equal(h.document.querySelector('.event-strip').hidden, true); assert.equal(h.el('new-call').disabled, true);
        assert.equal(h.document.querySelector('.brand h1').textContent, 'Shows');
        assert.deepEqual(h.document.querySelector('.show-list-table thead').querySelectorAll('th').map(node => node.textContent), ['Show name', 'Venue', 'Date', 'Dispatch']);
        assert.equal(rows(h).length, 3); assert.match(h.el('show-list').textContent, /Warehouse Studio/); assert.match(h.el('show-list').textContent, /Dec 6, 2026/);
        assert.equal(h.el('signout-action').textContent, 'Log out'); assert.ok(h.el('signout-action').closest('.masthead')); assert.equal(h.el('signout-action').hidden, false);
        assert.equal(h.el('new-show').hidden, role !== 'supervisor'); assert.equal(h.el('top-manage-users').hidden, role !== 'supervisor');
        assert.ok(!h.el('show-menu').textContent.includes('Hospital'));
        await h.document.fire('keydown', { altKey: true, key: 'n' }).done;
        for (let i = 0; i < 100; i++) await Promise.resolve();
        assert.equal(requests.length, 0);
        await h.click('[data-open-show="show_greek"]');
        assert.equal(h.el('show-menu').hidden, true); assert.equal(h.document.querySelector('.workspace-shell').hidden, false);
        assert.equal(h.el('event-select').value, 'show_greek'); assert.equal(h.el('new-call').disabled, role === 'viewer');
        await h.click('#shows-home');
        assert.equal(h.el('show-menu').hidden, false); assert.equal(h.document.querySelector('.workspace-shell').hidden, true);
    }
});

test('venue filtering includes standard and custom venues and handles an empty result', async () => {
    const { fetcher } = mockApi('dispatcher'), h = await harness(fetcher, { showMenu: true });
    const options = h.el('show-venue-filter').querySelectorAll('option').map(node => node.textContent);
    for (const venue of venues) assert.ok(options.includes(venue));
    assert.ok(options.includes('Warehouse Studio'));
    await chooseVenue(h, 'Greek Theatre'); assert.equal(rows(h).length, 1); assert.match(h.el('show-list').textContent, /Greek evening/); assert.ok(!h.el('show-list').textContent.includes('Friday show'));
    await chooseVenue(h, 'Warehouse Studio'); assert.equal(rows(h).length, 1); assert.match(h.el('show-list').textContent, /Studio show/);
    await chooseVenue(h, 'Shoreline'); assert.equal(rows(h).length, 0); assert.equal(h.el('show-menu-empty').hidden, false); assert.equal(h.el('show-menu-empty').textContent, 'No shows match this venue.');
    await chooseVenue(h, 'All venues'); assert.equal(rows(h).length, 3);
});

test('show creation offers all default venues and preserves a typed custom venue', async () => {
    const h = await harness(undefined, { showMenu: true });
    for (const [index, venueName] of [...venues, 'Warehouse Studio'].entries()) {
        if (h.el('show-menu').hidden) await h.click('#shows-home');
        await h.click('#new-show');
        const form = h.el('event-form'), select = form.querySelector('select[name="venueName"]');
        assert.ok(select);
        for (const venue of venues) assert.ok(select.querySelectorAll('option').some(option => option.value === venue));
        assert.ok(select.querySelector('[value="__custom__"]'));
        assert.equal(form.querySelector('[data-custom-venue-field]').hidden, true);
        await h.submit('event-form', { name: 'Venue test ' + index, date: '2026-12-08', venueName });
        assert.equal(h.training.events.at(-1).venueName, venueName);
        await h.click('#shows-home');
        assert.ok(rows(h).some(row => row.textContent.includes('Venue test ' + index) && row.textContent.includes(venueName)));
    }
    const reloaded = await harness(undefined, { showMenu: true, storage: [...h.data] });
    assert.equal(reloaded.el('show-menu').hidden, false);
    await chooseVenue(reloaded, 'Warehouse Studio'); assert.equal(rows(reloaded).length, 1);
});

test('custom venues can be entered, changed back to a preset, and edited later', async () => {
    const h = await harness(undefined, { showMenu: true });
    await h.click('#new-show');
    let form = h.el('event-form'), select = form.querySelector('[name="venueName"]'), custom = form.querySelector('[name="customVenueName"]');
    select.value = '__custom__'; await select.fire('change').done;
    assert.equal(form.querySelector('[data-custom-venue-field]').hidden, false);
    assert.equal(custom.disabled, false); assert.equal(custom.required, true);
    await h.submit('event-form', { name: 'Custom hall show', customVenueName: '  ' });
    assert.match(h.el('dialog-error').textContent, /Enter a custom venue name/);
    select.value = 'Fox Theater'; await select.fire('change').done;
    assert.equal(form.querySelector('[data-custom-venue-field]').hidden, true);
    assert.equal(custom.disabled, true); assert.equal(custom.required, false);
    select.value = '__custom__'; await select.fire('change').done;
    await h.submit('event-form', { customVenueName: '  Warehouse Studio  ' });
    assert.equal(h.training.events.at(-1).venueName, 'Warehouse Studio');
    await h.click('[data-event-tool="edit"]');
    form = h.el('event-form'); select = form.querySelector('[name="venueName"]');
    assert.equal(select.value, 'Warehouse Studio');
    await h.submit('event-form', { name: 'Updated show name' });
    assert.equal(h.training.events.at(-1).name, 'Updated show name');
    assert.equal(h.training.events.at(-1).venueName, 'Warehouse Studio');
});

test('empty show menus keep manager creation and top logout available', async () => {
    for (const role of ['supervisor', 'viewer']) {
        const { fetcher } = mockApi(role, []), h = await harness(fetcher, { showMenu: true });
        assert.equal(h.el('show-menu').hidden, false); assert.equal(rows(h).length, 0);
        assert.equal(h.el('new-show').hidden, role !== 'supervisor'); assert.equal(h.el('signout-action').hidden, false);
        assert.match(h.el('show-menu-empty').textContent, role === 'supervisor' ? /Create a show/ : /Shows created by a manager/);
        await h.click('#signout-action'); assert.ok(h.el('login-form')); assert.equal(h.el('show-menu').hidden, true);
    }
});

test('an offline reload lands on the saved show menu and opens the chosen show', async () => {
    const store = new MemoryStore(), shows = examples(), user = { id: 'cached-account', username: 'cached-manager', role: 'supervisor' };
    await store.meta('last-profile', user.id); await store.meta('profile:' + user.id, { user, locked: false, lastEventId: shows[0].id });
    for (const event of shows) { const key = user.id + ':' + event.id; await store.mutate(key, () => ({ key, userId: user.id, confirmed: event, audit: [], queue: [], drafts: {} })); }
    const h = await harness(async () => { throw Error('Synthetic offline network'); }, { showMenu: true, offlineStore: store });
    assert.equal(h.el('show-menu').hidden, false); assert.equal(rows(h).length, 3); assert.equal(h.document.querySelector('.workspace-shell').hidden, true);
    await chooseVenue(h, 'Warehouse Studio'); await h.click('[data-open-show="show_custom"]');
    assert.equal(h.el('event-select').value, 'show_custom'); assert.equal(h.el('show-menu').hidden, true); assert.equal(h.el('new-call').disabled, false);
    await h.click('#shows-home'); assert.equal(h.el('show-menu').hidden, false); assert.equal(rows(h).length, 1);
});

test('show names and custom venues are rendered as text', async () => {
    const unsafe = makeShow('<img src=x onerror=alert(1)>', '<script>alert(1)</script>', 'show_escape');
    const { fetcher } = mockApi('dispatcher', [unsafe]), h = await harness(fetcher, { showMenu: true });
    assert.equal(h.el('show-list').querySelector('img'), null); assert.equal(h.el('show-list').querySelector('script'), null);
    assert.ok(h.el('show-list').textContent.includes(unsafe.name)); assert.ok(h.el('show-list').textContent.includes(unsafe.venueName));
});

test('dispatchers and viewers see every show and newly created shows refresh automatically', async t => {
    const app = await createApplication({ secureCookies: false }); t.after(() => app.close());
    const manager = await app.store.bootstrap('menu-manager', 'Synthetic-menu-password-123');
    app.store.run('UPDATE users SET must_change_password = 0 WHERE id = ?', manager.id);
    const create = name => app.store.createEvent(manager.id, { requestId: randomUUID(), meta: { name, venueName: 'Fox Theater', date: '2026-12-01' }, board: { teams: [], locations: [], notes: '' } }).event;
    const first = create('First show'), second = create('Second show');
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${app.server.address().port}`, accounts = [];
    for (const role of ['dispatcher', 'viewer']) {
        const account = await app.store.createUser(manager.id, { username: 'menu-' + role, role }); accounts.push(account);
    }
    for (const account of accounts) {
        let cookie = '';
        const fetcher = async (url, options = {}) => { const response = await fetch(new URL(url, base + '/'), { ...options, headers: { ...options.headers, ...(cookie ? { Cookie: cookie } : {}) } }); const next = response.headers.get('set-cookie'); if (next) cookie = next.split(';')[0]; return response; };
        const h = await harness(fetcher, { showMenu: true });
        await h.submit('login-form', { username: account.user.username, password: account.temporaryPassword });
        assert.ok(h.el('password-form')); assert.equal(h.el('show-menu').hidden, true);
        await h.submit('password-form', { currentPassword: account.temporaryPassword, password: 'Synthetic-selected-password-456', confirmation: 'Synthetic-selected-password-456' });
        assert.equal(h.el('show-menu').hidden, false);
        for (const show of [first, second]) assert.ok(rows(h).some(row => row.textContent.includes(show.name)));
        const added = create('New show for ' + account.user.role);
        assert.ok(!rows(h).some(row => row.textContent.includes(added.name)));
        await h.tick();
        assert.ok(rows(h).some(row => row.textContent.includes(added.name)));
        for (const show of [first, second, added]) {
            await h.click(`[data-open-show="${show.id}"]`);
            assert.equal(h.el('event-select').value, show.id);
            assert.equal(h.el('new-call').disabled, account.user.role === 'viewer');
            await h.click('#shows-home');
        }
        await h.click('#signout-action'); assert.ok(h.el('login-form')); assert.equal(h.el('show-menu').hidden, true);
    }
});
