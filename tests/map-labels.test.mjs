import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { makeDocument } from './dom-fixture.mjs';

const root = new URL('../', import.meta.url);
const source = fs.readFileSync(new URL('board.js', root), 'utf8');
const html = fs.readFileSync(new URL('index.html', root), 'utf8');
const document = makeDocument(html);
const data = new Map();
let now = Date.parse('2026-11-27T03:04:05Z');
class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
}
const context = vm.createContext({
    document, Date: Clock, Intl, Set, Map, JSON, Math, Object, Number, String, Array, Blob, URL,
    window: { innerWidth: 1280, innerHeight: 900, addEventListener() {}, scrollBy() {} },
    localStorage: { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) },
    navigator: {}, location: { protocol: 'file:' },
    getComputedStyle: () => ({ overflowY: 'visible' }),
    requestAnimationFrame: () => 1, cancelAnimationFrame() {}, setInterval() {}, setTimeout() {}, confirm: () => true
});
const run = code => vm.runInContext(code, context);
run(source);
const map = () => document.getElementById('venue-canvas').querySelector('svg');
const state = () => run('serializeBoard()');

// Independently check visible text extents, including its outline. The real
// browser uses getBBox; this fixture deliberately exercises the fallback path.
function textBox(text) {
    let size = 12;
    if (text.classList.contains('venue-marker-name')) size = 14;
    else if (text.classList.contains('venue-floor-name')) size = 18;
    else if (text.classList.contains('venue-stage-label')) size = 10;
    else if (text.classList.contains('venue-medical-label')) size = 12;
    else if (text.classList.contains('venue-side-label')) size = 12;
    const textWidth = [...text.textContent].reduce((sum, char) => sum + size * (/[MW@]/.test(char) ? .95 : /[il .:]/.test(char) ? .35 : .68), 0);
    const width = Number(text.getAttribute('textLength')) || textWidth;
    const x = Number(text.getAttribute('x'));
    const y = Number(text.getAttribute('y'));
    const left = x - (text.getAttribute('text-anchor') === 'middle' ? width / 2 : 0);
    return { left: left - 1.5, right: left + width + 1.5, top: y - size - 1.5, bottom: y + 2 + 1.5, text: text.textContent };
}
const overlap = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

function readableMap() {
    const svg = map();
    const [left, top, width, height] = svg.getAttribute('viewBox').split(' ').map(Number);
    const labels = svg.querySelectorAll('text').map(textBox);
    for (let i = 0; i < labels.length; i++) {
        const a = labels[i];
        assert.ok(a.left >= left && a.right <= left + width && a.top >= top && a.bottom <= top + height,
            `label must fit the viewport: ${a.text}`);
        for (let j = 0; j < i; j++) assert.ok(!overlap(a, labels[j]),
            `text collision: ${a.text} / ${labels[j].text}`);
        for (const ball of svg.querySelectorAll('.venue-unit-ball')) {
            const x = Number(ball.getAttribute('cx'));
            const y = Number(ball.getAttribute('cy'));
            const dx = x - Math.max(a.left, Math.min(x, a.right));
            const dy = y - Math.max(a.top, Math.min(y, a.bottom));
            assert.ok(Math.hypot(dx, dy) >= 14, `text covers a unit or its selection ring: ${a.text}`);
        }
    }
}
function show(teams, { angle = 18, floor = 'all', extra = [] } = {}) {
    run(`replaceBoard(readBoard(${JSON.stringify({ teams, locations: [], venue: 'bill-graham', additionalVenueLocations: extra })}));venueAngle=${angle};venueFloor=${JSON.stringify(floor)};setView('venue');renderVenue()`);
}
const team = (id, location, meal = false, name = id) => ({
    id: id.startsWith('t') ? id : `t${id}`, name, status: location === 'clinic-zone' ? 'atclinic' : 'roaming', location,
    ...(meal ? { mealBreak: { startedAt: now - 60000, returnedAt: null } } : {})
});
let passed = 0;
function test(name, action) { action(); console.log('PASS', name); passed++; }

test('Grove meal clock, roaming unit and Pit labels stay separate in the reported layout', () => {
    const teams = [team('t342', 'venue-1-grove', true, '342'), team('t343', 'venue-1-roaming', false, '343'), team('t345', 'venue-1-pit', false, '345')];
    for (const floor of ['all', '1']) for (const angle of [-30, 0, 18, 42]) {
        show(teams, { floor, angle });
        readableMap();
        assert.equal(map().querySelectorAll('.venue-marker-name').length, 3);
        assert.equal(map().querySelectorAll('.venue-meal-countdown').length, 1);
    }
});

test('crowded neighboring posts keep all names, timers and venue labels readable while rotating', () => {
    const groups = [['venue-1-grove', 6], ['venue-1-roaming', 5], ['venue-1-pit', 4], ['venue-1-table-service', 3], ['venue-2-grove', 4], ['venue-2-roaming', 6], ['venue-2-larkin', 4], ['clinic-zone', 4]];
    const teams = groups.flatMap(([post, count], group) => Array.from({ length: count }, (_, i) => team(`t${group}_${i}`, post, i % 2 === 0, `UNIT-${group}-${i}`)));
    for (const angle of [-30, 0, 18, 42]) {
        show(teams, { angle });
        const before = state();
        readableMap();
        run('arrangeVenueLabels(document.getElementById("venue-canvas").querySelector("svg"))');
        readableMap();
        assert.equal(state(), before, 'annotation layout must preserve dispatch data');
        assert.equal(map().querySelectorAll('.venue-marker-name').length, teams.length);
    }
});

test('long, wide and Unicode call signs remain visible without covering neighboring text', () => {
    const teams = [
        team('wide', 'venue-1-grove', true, 'WWWWWWWWWWWWWWWWWWWW'),
        team('long', 'venue-1-table-service', false, 'MEDICAL-RESPONSE-TEAM-ALPHA'),
        team('unicode', 'venue-1-roaming', true, '救護隊 １２３'),
        team('next', 'venue-1-pit', false, 'MMMMMMMMMMMMMM')
    ];
    for (const angle of [-30, 18, 42]) {
        show(teams, { floor: '1', angle });
        readableMap();
        for (const item of teams) assert.ok(map().querySelector(`[data-map-team="${item.id}"]`).getAttribute('aria-label').includes(item.name));
    }
});

test('overdue clock growth repositions text in place without replacing a selected or dragged marker', () => {
    show([team('meal', 'venue-1-grove', true, '342'), team('roam', 'venue-1-roaming', false, '343')], { floor: '1' });
    const marker = map().querySelector('[data-map-team="tmeal"]');
    const timer = marker.querySelector('.venue-meal-countdown');
    const before = state();
    const deadline = Number(timer.dataset.deadline);
    for (const elapsed of [1000, 601000, 6001000, 60001000]) {
        now = deadline + elapsed;
        run(`updateMealBreakTimers(${now})`);
        assert.equal(map().querySelector('[data-map-team="tmeal"]'), marker);
        assert.equal(marker.querySelector('.venue-meal-countdown'), timer);
        assert.ok(timer.textContent.startsWith('+'));
        readableMap();
        assert.equal(state(), before);
    }
});

test('a heavily populated basement and Outside of Venue keep every call sign and clock', () => {
    const teams = [
        ...Array.from({ length: 80 }, (_, i) => team(`b${i}`, 'venue-b-basement', i % 3 === 0, `BASE-${i}`)),
        ...Array.from({ length: 12 }, (_, i) => team(`o${i}`, 'venue-outside', i % 2 === 0, `OUT-${i}`))
    ];
    show(teams, { angle: 42, extra: ['b', 'outside'] });
    readableMap();
    assert.equal(map().querySelectorAll('.venue-marker-name').length, teams.length);
    assert.equal(map().querySelectorAll('.venue-meal-countdown').length, teams.filter(item => item.mealBreak).length);
});

test('rendered text measurements guide placement when the SVG provides glyph bounds', () => {
    show([team('measured', 'venue-1-grove', true, '342'), team('nearby', 'venue-1-roaming', false, '343'), team('fixed', 'venue-1-pit', false, '345')], { floor: '1' });
    let measurements = 0;
    for (const text of map().querySelectorAll('text')) text.getBBox = () => {
        measurements++;
        const box = textBox(text);
        return { x: box.left + 1.5, y: box.top + 1.5, width: box.right - box.left - 3, height: box.bottom - box.top - 3 };
    };
    run('arrangeVenueLabels(document.getElementById("venue-canvas").querySelector("svg"))');
    readableMap();
    assert.ok(measurements >= map().querySelectorAll('text').length);
});

function verifyCallouts() {
    let connected = 0;
    for (const marker of map().querySelectorAll('.venue-map-unit')) {
        const line = marker.querySelector('.venue-label-leader');
        const moved = line && line.getAttribute('display') === 'inline';
        const box = marker.querySelector('.venue-label-callout');
        assert.equal(Boolean(box), Boolean(moved), 'boxes appear only with an active connector');
        if (!moved) continue;
        connected++;
        const x = Number(box.getAttribute('x')), y = Number(box.getAttribute('y'));
        const right = x + Number(box.getAttribute('width')), bottom = y + Number(box.getAttribute('height'));
        for (const text of marker.querySelectorAll('.venue-marker-name, .venue-meal-countdown')) {
            const bounds = textBox(text);
            assert.ok(bounds.left >= x - .01 && bounds.right <= right + .01 && bounds.top >= y - .01 && bounds.bottom <= bottom + .01, `callout must enclose ${text.textContent}`);
            assert.ok(marker.children.indexOf(box) < marker.children.indexOf(text), 'the box paints behind the text');
        }
        const points = line.getAttribute('d').match(/-?\d+(?:\.\d+)?/g).map(Number);
        const [endX, endY] = points.slice(-2);
        assert.ok(endX >= x - .01 && endX <= right + .01 && endY >= y - .01 && endY <= bottom + .01);
        assert.ok(Math.min(Math.abs(endX - x), Math.abs(endX - right), Math.abs(endY - y), Math.abs(endY - bottom)) < .02, 'connector must terminate on the box edge');
    }
    return connected;
}

test('displaced labels box their call sign and clock together without changing compact geometry', () => {
    const teams = [team('t34', 'venue-1-larkin', false, '34'), team('t342', 'venue-1-table-service', true, '342'), team('t343', 'venue-1-roaming', false, '343'), team('t345', 'venue-1-pit', false, '345')];
    for (const angle of [-30, 0, 18, 42]) {
        show(teams, { angle, floor: '1' });
        readableMap();
        assert.ok(verifyCallouts() > 0);
        const view = map().getAttribute('viewBox').split(' ').map(Number);
        assert.equal(view[2], 840);
        assert.equal(view[3], 240, 'the sparse single-floor map keeps its previous dimensions');
    }
});

test('labels that fit above their dot remain unboxed and use the same call-sign size', () => {
    show([team('alone', 'venue-1-larkin', false, '34')], { floor: '1', angle: 0 });
    const marker = map().querySelector('.venue-map-unit');
    assert.equal(Boolean(marker.querySelector('.venue-label-callout')), false, 'an ordinary label stays unboxed');
    assert.equal(Boolean(marker.querySelector('.venue-label-leader')), false, 'an ordinary label has no connector');
    assert.equal(marker.querySelector('.venue-marker-name').getAttribute('textLength'), null);
    readableMap();
});

test('a displaced callout selects its own unit without changing records, and its status control updates only that unit', () => {
    show([team('t342', 'venue-1-grove', true, '342'), team('t343', 'venue-1-roaming', false, '343'), team('t345', 'venue-1-pit', false, '345')], { floor: '1' });
    const box = map().querySelector('.venue-label-callout');
    assert.ok(box);
    const id = box.closest('.venue-map-unit').dataset.mapTeam;
    const before = JSON.parse(state());
    run('suppressVenueClickUntil=0');
    box.click();
    assert.deepEqual(JSON.parse(state()), before);
    assert.equal(run('selectedVenueTeam'), id);
    const status = document.getElementById('venue-selected-status');
    status.value = 'onscene'; status.fire('change');
    const after = JSON.parse(state());
    assert.equal(after.teams.find(unit => unit.id === id).status, 'onscene');
    for (const unit of before.teams.filter(unit => unit.id !== id)) assert.deepEqual(after.teams.find(other => other.id === unit.id), unit);
});

console.log(`${passed} map-label and callout checks passed.`);


