import test from 'node:test';
import assert from 'node:assert/strict';
import { createApplication } from '../server/app.mjs';
import { harness } from './row-harness.mjs';

const firstPassword = 'Synthetic-setup-password-123';
const chosenPassword = 'Synthetic-new-password-456';
async function waitFor(fn) {
    const limit = Date.now() + 10000;
    while (!fn()) { assert.ok(Date.now() < limit, 'UI did not become ready'); await new Promise(resolve => setTimeout(resolve, 10)); }
}

test('manager UI creates accounts, changes access, resets passwords and assigns events against the real backend', async t => {
    const app = await createApplication({ secureCookies: false });
    await app.store.bootstrap('manager', firstPassword);
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve)); t.after(() => app.close());
    const base = `http://127.0.0.1:${app.server.address().port}`;
    let cookie = '';
    const fetcher = async (url, options = {}) => {
        const response = await fetch(new URL(url, base + '/'), { ...options, headers: { ...options.headers, ...(cookie ? { Cookie: cookie } : {}) } });
        const next = response.headers.get('set-cookie'); if (next) cookie = next.split(';')[0];
        return response;
    };
    const h = await harness(fetcher); await waitFor(() => h.el('login-form'));
    await h.submit('login-form', { username: 'manager', password: firstPassword });
    assert.ok(h.el('password-form')); assert.equal(h.document.querySelector('[data-close-dialog]'), null);
    await h.submit('password-form', { currentPassword: firstPassword, password: chosenPassword, confirmation: 'different' });
    assert.match(h.el('dialog-error').textContent, /do not match/);
    await h.submit('password-form', { currentPassword: firstPassword, password: chosenPassword, confirmation: chosenPassword });
    assert.equal(h.el('manage-users-action').hidden, false);
    await h.click('[data-event-tool="users"]');
    await h.submit('new-user-form', { username: 'new-dispatcher', role: 'dispatcher' });
    assert.equal(h.el('workspace-dialog').dataset.view, 'temporary-password');
    const temporary = h.document.querySelectorAll('.stack-form input')[1].value;
    assert.ok(temporary.length >= 12);
    assert.ok(![...h.data.values()].some(v => v.includes(temporary)));
    await h.click('[data-users-back]');
    const account = app.store.get('SELECT * FROM users WHERE username = ?', 'new-dispatcher');
    const accountForm = h.document.querySelector(`[data-account-id="${account.id}"]`);
    accountForm.querySelector('[name="role"]').value = 'viewer';
    await accountForm.fire('submit').done;
    assert.equal(app.store.user(account.id).role, 'viewer');
    await h.click(`[data-reset-user="${account.id}"]`);
    assert.equal(h.el('workspace-dialog').dataset.view, 'temporary-password');
    await h.click('[data-users-back]');
    await h.click('[data-close-dialog]');
    await h.click('#new-event');
    await h.submit('event-form', { name: 'Manager UI event', date: '2026-12-01', venueName: 'Test venue' });
    await h.click('[data-event-tool="access"]');
    const access = h.document.querySelector(`[name="userIds"][value="${account.id}"]`); assert.ok(access); access.checked = true;
    await h.submit('access-form');
    const id = app.store.all('SELECT id FROM events')[0].id;
    assert.equal(app.store.all('SELECT user_id FROM event_access WHERE event_id = ?', id)[0].user_id, account.id);
    assert.equal(h.el('workspace-dialog').open, false);
    await h.click('[data-event-tool="logout"]');
    assert.ok(h.el('login-form')); assert.equal(h.el('manage-users-action').hidden, true);
});

test('dispatcher and viewer interfaces hide manager controls', async () => {
    for (const role of ['dispatcher', 'viewer']) {
        const h = await harness(async url => ({ ok: true, status: 200, json: async () => url.endsWith('/session') ? { mode: 'shared', authenticated: true, user: { id: 'test-account', username: role, role }, csrf: 'synthetic' } : { events: [] } }));
        await waitFor(() => h.el('connection-state').textContent === role);
        assert.equal(h.el('manage-users-action').hidden, true);
        assert.equal(h.el('event-access-action').hidden, true);
        assert.equal(h.el('new-event').disabled, true);
        assert.equal(h.el('change-password-action').hidden, false);
    }
});
