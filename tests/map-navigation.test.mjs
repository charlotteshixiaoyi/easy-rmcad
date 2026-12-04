import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeDocument } from './dom-fixture.mjs';

const root = new URL('../', import.meta.url);
const source = fs.readFileSync(new URL('board.js', root), 'utf8');
const html = fs.readFileSync(new URL('index.html', root), 'utf8');

function setup() {
    const document = makeDocument(html), data = new Map(), windowEvents = new Map();
    const context = vm.createContext({
        document, Date, Intl, Set, Map, JSON, Math, Object, Number, String, Array, Blob, URL,
        window: { innerWidth: 1280, innerHeight: 900, addEventListener: (type, fn) => {
            const listeners = windowEvents.get(type) || [];
            listeners.push(fn); windowEvents.set(type, listeners);
        }, scrollBy() {} },
        localStorage: { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) },
        navigator: {}, location: { protocol: 'file:' }, getComputedStyle: () => ({ overflowY: 'visible' }),
        requestAnimationFrame: () => 1, cancelAnimationFrame() {}, setInterval() {}, setTimeout() {}, confirm: () => true
    });
    const run = code => vm.runInContext(code, context);
    run(source);
    run(`replaceBoard(readBoard({venue:'bill-graham',locations:[],teams:[
        {id:'t1',name:'ALPHA',status:'roaming',location:'venue-1-polk'}
    ]})); setView('venue');`);
    const el = id => document.getElementById(id);
    const canvas = el('venue-canvas');
    let captured = null;
    canvas.setPointerCapture = id => { captured = id; };
    canvas.hasPointerCapture = id => captured === id;
    canvas.releasePointerCapture = id => { assert.equal(captured, id); captured = null; };
    const svg = () => canvas.querySelector('svg');
    const matrix = () => svg().querySelector('.venue-map-world').getAttribute('transform')
        .slice(7, -1).split(/\s+/).map(Number);
    const point = (x, y) => {
        const [a, b, c, d, e, f] = matrix();
        return { x: a * x + c * y + e, y: b * x + d * y + f };
    };
    const zoom = percent => { el('venue-zoom').value = percent; el('venue-zoom').fire('input'); };
    const down = (target = canvas, init = {}) => target.fire('pointerdown', { button: 0, pointerId: 1, isPrimary: true, clientX: 100, clientY: 100, ...init });
    const move = (x, y, init = {}) => document.fire('pointermove', { pointerId: 1, clientX: x, clientY: y, ...init });
    const up = (init = {}) => document.fire('pointerup', { pointerId: 1, clientX: 130, clientY: 120, ...init });
    return { document, run, el, canvas, svg, matrix, point, zoom, down, move, up,
        captured: () => captured, blur: () => windowEvents.get('blur').forEach(fn => fn()) };
}

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} should equal ${expected}`);

test('the horizontal slider updates zoom on every input without replacing the map or changing assignments', () => {
    const h = setup(), svg = h.svg(), before = h.run('serializeBoard()');
    assert.equal(h.el('venue-zoom').getAttribute('type'), 'range');
    for (const percent of [50, 101, 175, 299, 300, 160, 50]) {
        h.zoom(percent);
        near(h.point(110, 0).x - h.point(10, 0).x, percent);
        assert.equal(h.el('venue-zoom-value').textContent, `${percent}%`);
        assert.equal(h.el('venue-zoom').getAttribute('aria-valuetext'), `${percent}%`);
        assert.equal(h.svg(), svg);
    }
    assert.equal(h.run('serializeBoard()'), before);
});

test('pan follows the pointer in screen pixels at minimum, normal, and maximum zoom', () => {
    for (const percent of [50, 100, 300]) {
        const h = setup();
        // A fitted SVG can have margins and a different scale from its canvas.
        h.svg().getScreenCTM = () => ({ inverse: () => ({ a: 2, b: 0, c: 0, d: 2 }) });
        h.zoom(percent);
        const before = h.point(300, 200), svg = h.svg();
        h.down(); h.move(130, 80);
        const after = h.point(300, 200);
        near((after.x - before.x) * .5, 30);
        near((after.y - before.y) * .5, -20);
        assert.equal(h.captured(), 1);
        assert.equal(h.canvas.classList.contains('is-panning'), true);
        assert.equal(h.svg(), svg);
        h.up();
        assert.equal(h.captured(), null);
        assert.equal(h.canvas.classList.contains('is-panning'), false);
        const stopped = h.matrix(); h.move(200, 150);
        assert.deepEqual(h.matrix(), stopped);
    }
});

test('touch panning works across fitted SVG margins and preserves the focus when zoom changes', () => {
    const h = setup();
    h.svg().getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 200 });
    h.zoom(150);
    h.down(h.canvas, { pointerType: 'touch' }); h.move(145, 130, { pointerType: 'touch' }); h.up();
    const [x, y, width, height] = h.svg().getAttribute('viewBox').split(/\s+/).map(Number);
    const center = { x: x + width / 2, y: y + height / 2 };
    const [a, , , , e, f] = h.matrix();
    const focus = { x: (center.x - e) / a, y: (center.y - f) / a };
    for (const percent of [50, 300, 100]) {
        h.zoom(percent);
        near(h.point(focus.x, focus.y).x, center.x);
        near(h.point(focus.x, focus.y).y, center.y);
    }
});

test('a map click with minor movement still places the selected unit and does not capture the pointer', () => {
    const h = setup();
    h.run("selectVenueTeam('t1')");
    const target = h.document.querySelector('[data-venue-post="venue-2-larkin"] polygon');
    h.down(target); h.move(102, 102); h.up();
    assert.equal(h.captured(), null);
    target.click();
    assert.equal(h.run('teams[0].location'), 'venue-2-larkin');
});

test('dragging over a destination cannot place the selected unit or change dispatch data', () => {
    const h = setup();
    h.run("selectVenueTeam('t1')");
    const before = h.run('serializeBoard()');
    const target = h.document.querySelector('[data-venue-post="venue-2-larkin"] polygon');
    h.down(target); h.move(130, 120); h.up(); target.click();
    assert.equal(h.run('serializeBoard()'), before);
    assert.equal(h.run('selectedVenueTeam'), 't1');
});

test('unit markers still drag to a new post at a changed zoom and pan', () => {
    const h = setup();
    h.zoom(220); h.down(); h.move(140, 130); h.up();
    h.run('suppressVenueClickUntil = 0');
    h.down(h.document.querySelector('[data-map-team="t1"]'));
    const camera = h.matrix();
    h.document.hitTarget = h.document.querySelector('[data-venue-post="venue-2-larkin"] polygon');
    h.move(180, 160); h.up();
    assert.equal(h.run('teams[0].location'), 'venue-2-larkin');
    assert.deepEqual(h.matrix(), camera);
    assert.equal(h.canvas.classList.contains('is-panning'), false);
});

test('transferring implicit touch capture from a floor to the canvas does not stop the pan', () => {
    const h = setup();
    const floor = h.document.querySelector('[data-venue-post="venue-2-larkin"] polygon');
    h.down(floor, { pointerType: 'touch' }); h.move(130, 120, { pointerType: 'touch' });
    const first = h.matrix();
    floor.fire('lostpointercapture', { pointerId: 1, pointerType: 'touch' });
    assert.equal(h.captured(), 1);
    assert.equal(h.canvas.classList.contains('is-panning'), true);
    h.move(160, 140, { pointerType: 'touch' });
    assert.notDeepEqual(h.matrix(), first);
    h.up();
    assert.equal(h.captured(), null);
});

test('secondary pointers and non-primary buttons cannot start or interrupt a map pan', () => {
    const h = setup(), initial = h.matrix();
    h.down(h.canvas, { button: 2 }); h.move(130, 120); h.up();
    h.down(h.canvas, { isPrimary: false }); h.move(130, 120); h.up();
    assert.deepEqual(h.matrix(), initial);
    h.down(); h.move(130, 120);
    const moved = h.matrix();
    h.down(h.canvas, { pointerId: 2, isPrimary: false });
    h.move(250, 200, { pointerId: 2 }); h.up({ pointerId: 2 });
    assert.deepEqual(h.matrix(), moved);
    assert.equal(h.captured(), 1);
    h.up();
});

test('cancel, lost capture, Escape, blur, and leaving the map stop panning cleanly', () => {
    for (const stop of [
        h => h.document.fire('pointercancel', { pointerId: 1 }),
        h => h.canvas.fire('lostpointercapture', { pointerId: 1 }),
        h => h.document.fire('keydown', { key: 'Escape' }),
        h => h.blur(),
        h => h.run("setView('dispatch')")
    ]) {
        const h = setup(); h.down(); h.move(130, 120); stop(h);
        const camera = h.matrix(); h.move(200, 160);
        assert.deepEqual(h.matrix(), camera);
        assert.equal(h.captured(), null);
        assert.equal(h.canvas.classList.contains('is-panning'), false);
    }
});

test('redraws retain the camera and Reset restores the fitted view and slider', () => {
    const h = setup(), before = h.run('serializeBoard()');
    h.zoom(240); h.down(); h.move(130, 120); h.up();
    const camera = h.matrix();
    h.run('renderVenue(); updateTimers()');
    assert.deepEqual(h.matrix(), camera);
    h.document.querySelector('[data-venue-level="2"]').click();
    assert.equal(h.el('venue-zoom').value, '240');
    h.el('venue-reset').click();
    assert.deepEqual(h.matrix(), [1, 0, 0, 1, 0, 0]);
    assert.equal(h.el('venue-zoom').value, '100');
    assert.equal(h.el('venue-zoom-value').textContent, '100%');
    assert.equal(h.run('serializeBoard()'), before);
});
