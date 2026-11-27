import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { makeDocument } from './dom-fixture.mjs';

const root = new URL('../', import.meta.url);
const html = fs.readFileSync(new URL('index.html', root), 'utf8');
const source = fs.readFileSync(new URL('appearance.js', root), 'utf8');
const key = 'charlotte-dispatch-appearance-v1';
const boardKey = 'charlotte-dispatch-board-v1';

function openBoard({ saved, blocked = false, ready = 'loading' } = {}) {
    const document = makeDocument(html);
    document.documentElement = document.querySelector('html');
    document.readyState = ready;
    const stored = new Map([[boardKey, '{"teams":[{"id":"keep"}],"notes":"Keep shift"}']]);
    if (saved !== undefined) stored.set(key, saved);
    const listeners = {};
    const context = vm.createContext({
        document,
        window: { addEventListener(type, callback) { listeners[type] = callback; } },
        localStorage: {
            getItem(name) { if (blocked) throw new Error('Storage blocked'); return stored.get(name) ?? null; },
            setItem(name, value) { if (blocked) throw new Error('Storage blocked'); stored.set(name, value); }
        }
    });
    vm.runInContext(source, context);
    const prePaintMode = document.documentElement.dataset.theme;
    if (ready === 'loading') document.fire('DOMContentLoaded');
    return { document, stored, listeners, prePaintMode };
}

let passed = 0;
function test(name, run) { run(); console.log('PASS', name); passed++; }
const mode = board => board.document.documentElement.dataset.theme;
const choose = (board, value) => board.document.querySelector(`[data-theme-choice="${value}"]`).click();
const pressed = (board, value) => board.document.querySelectorAll(`[data-theme-choice="${value}"]`).map(button => button.getAttribute('aria-pressed'));

test('new boards open in Night mode before content loads', () => {
    const board = openBoard();
    assert.equal(board.prePaintMode, 'night');
    assert.equal(mode(board), 'night');
    assert.equal(board.document.documentElement.style.colorScheme, 'dark');
});

test('changing either control group synchronizes both groups and preserves shift data', () => {
    const board = openBoard();
    const before = board.stored.get(boardKey);
    choose(board, 'light');
    assert.equal(mode(board), 'light');
    assert.deepEqual(pressed(board, 'light'), ['true', 'true']);
    assert.deepEqual(pressed(board, 'night'), ['false', 'false']);
    board.document.querySelectorAll('[data-theme-choice="night"]')[1].click();
    assert.equal(mode(board), 'night');
    assert.deepEqual(pressed(board, 'night'), ['true', 'true']);
    assert.equal(board.stored.get(boardKey), before);
    assert.equal(board.stored.get(key), 'night');
});

test('saved Light preference is restored before content loads', () => {
    const board = openBoard({ saved: 'light' });
    assert.equal(board.prePaintMode, 'light');
    assert.equal(board.document.documentElement.style.colorScheme, 'light');
    assert.deepEqual(pressed(board, 'light'), ['true', 'true']);
    assert.equal(board.document.querySelector('meta[name="theme-color"]').getAttribute('content'), '#f7f9fc');
});

test('unknown saved values fall back to Night mode', () => {
    assert.equal(mode(openBoard({ saved: 'corrupted preference' })), 'night');
});

test('Light and Night controls work when browser storage is blocked', () => {
    const board = openBoard({ blocked: true });
    choose(board, 'light');
    assert.equal(mode(board), 'light');
    choose(board, 'night');
    assert.equal(mode(board), 'night');
});

test('other tabs can update or clear appearance without altering shift data', () => {
    const board = openBoard();
    const before = board.stored.get(boardKey);
    board.listeners.storage({ key, newValue: 'light' });
    assert.equal(mode(board), 'light');
    board.listeners.storage({ key, newValue: 'invalid' });
    assert.equal(mode(board), 'light');
    board.listeners.storage({ key, newValue: null });
    assert.equal(mode(board), 'night');
    assert.equal(board.stored.get(boardKey), before);
});

test('controls also initialize when the document is already loaded', () => {
    const board = openBoard({ ready: 'complete' });
    choose(board, 'light');
    assert.equal(mode(board), 'light');
    assert.equal(board.stored.get(key), 'light');
});

console.log(`${passed} appearance checks passed`);
