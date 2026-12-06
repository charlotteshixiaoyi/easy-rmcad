// Functional UI checks in the existing in-memory DOM, not a browser layout test.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { makeDocument, Element } from './dom-fixture.mjs';
const root = new URL('../', import.meta.url);
const source = name => fs.readFileSync(new URL(name, root), 'utf8');
const require = createRequire(import.meta.url);
const Core = require('../dispatch-core.js');
const Notes = require('../note-crdt.js');
const Fields = require('../shared-fields.js');
const YJS = require('yjs');
const Storage = require('../offline-store.js');
const originalQueryAll = Element.prototype.querySelectorAll;
Element.prototype.querySelectorAll = function (selector) {
    if (selector.endsWith(':checked')) return originalQueryAll.call(this, selector.slice(0, -8)).filter(x => x.checked);
    return originalQueryAll.call(this, selector);
};
Element.prototype.hasAttribute = function (name) { return this.getAttribute(name) !== null; };
Object.defineProperty(Element.prototype, 'firstChild', { get() { return this.children[0] || null; } });
Object.defineProperty(Element.prototype, 'checked', { get() { return this._checked ?? this.hasAttribute('checked'); }, set(v) { this._checked = !!v; } });
Element.prototype.append = function (...nodes) {
    for (const node of nodes) { if (node.parentElement) node.parentElement.children = node.parentElement.children.filter(n => n !== node); node.parentElement = this; this.children.push(node); }
};
Element.prototype.prepend = function (...nodes) { for (const node of nodes.reverse()) { if (node.parentElement) node.parentElement.children = node.parentElement.children.filter(n => n !== node); node.parentElement = this; this.children.unshift(node); } };
Element.prototype.after = function (node) { const parent = this.parentElement; if (node.parentElement) node.parentElement.children = node.parentElement.children.filter(n => n !== node); node.parentElement = parent; parent.children.splice(parent.children.indexOf(this) + 1, 0, node); };
Element.prototype.showModal = function () { this.open = true; };
Element.prototype.close = function () { this.open = false; };
Element.prototype.addEventListener = function (type, fn, capture = false) { (this.listeners[type] ||= []).push({ fn, capture: !!capture }); };
Element.prototype.fire = function (type, init = {}) {
    const pending = [], event = { type, target: this, currentTarget: this, detail: 1, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; }, stopImmediatePropagation() { this.stopped = true; this.immediate = true; }, ...init };
    const chain = []; for (let n = this; n; n = n.parentElement) chain.push(n);
    const invoke = (n, capture) => { event.currentTarget = n; for (const item of n.listeners?.[type] || []) if (item.capture === capture) { const p = item.fn(event); if (p?.then) pending.push(p); if (event.immediate) break; } };
    for (const n of [...chain].reverse()) { invoke(n, true); if (event.stopped) break; }
    if (!event.stopped) for (const n of chain) { invoke(n, false); if (event.stopped) break; }
    event.done = Promise.all(pending).then(async () => { const doc = this.ownerDocument; if (doc?.autoWheelchairPrompts && !doc.finishingWheelchairPrompt) await doc.autoWheelchairPrompts(); }); return event;
};
Element.prototype.getBBox = function () {
    const points = (this.getAttribute('points') || '').match(/-?\d+(?:\.\d+)?/g)?.map(Number);
    if (points?.length) { const xs = points.filter((_, i) => i % 2 === 0), ys = points.filter((_, i) => i % 2); return { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) }; }
    return { x: Number(this.getAttribute('x') || 0), y: Number(this.getAttribute('y') || 0), width: this.textContent.length * 7, height: 16 };
};
class FormFields {
    constructor(form) {
        this.values = [];
        for (const el of form.querySelectorAll('input,select,textarea')) {
            const name = el.getAttribute('name');
            if (!name || el.disabled || (['checkbox','radio'].includes(el.getAttribute('type')) && !el.checked)) continue;
            this.values.push([name, el.getAttribute('type') === 'checkbox' ? el.getAttribute('value') || 'on' : el.value]);
        }
    }
    [Symbol.iterator]() { return this.values[Symbol.iterator](); }
    get(name) { return this.values.find(([key]) => key === name)?.[1] ?? null; }
    getAll(name) { return this.values.filter(([key]) => key === name).map(([, value]) => value); }
}
export async function harness(fetcher, options = {}) {
    const document = makeDocument(source('index.html'));
    Object.getPrototypeOf(document.body.classList).toggle = function (name, force) { const value = force ?? !this.contains(name); this[value ? 'add' : 'remove'](name); return value; };
    document.documentElement = document.querySelector('html'); document.readyState = 'complete'; document.createElementNS = (_ns, tag) => document.createElement(tag);
    if (!options.manualWheelchairs) document.autoWheelchairPrompts = async () => {
        const modal = document.getElementById('wheelchair-dialog'), dropdown = document.getElementById('dispatch-action-dropdown');
        const popup = modal?.open ? modal : dropdown && !dropdown.hidden ? dropdown : null;
        if (!popup) return;
        const form = popup.querySelector('#wc-transport-form, #wc-resource-form, #wc-clear-form');
        if (!form) return;
        document.finishingWheelchairPrompt = true;
        try {
            if (form.id === 'wc-transport-form') {
                const radios = form.querySelectorAll('[name="mode"]');
                const selected = radios.find(radio => radio.checked)?.value || 'walking';
                for (const radio of radios) radio.checked = radio.value === selected;
            }
            if (form.id === 'wc-clear-form') for (const radio of form.querySelectorAll('[name="disposition"]')) radio.checked = radio.value === 'patient';
            await form.fire('submit').done;
        } finally { document.finishingWheelchairPrompt = false; }
    };
    const data = new Map(options.storage || []), timers = new Map(), intervals = []; let timerId = 0, lastBlob;
    class TestURL extends URL { static createObjectURL(blob) { lastBlob = blob; return 'blob:test'; } static revokeObjectURL() {} }
    const NativeDate = Date;
    const RuntimeDate = options.clock ? class extends NativeDate { constructor(...args) { super(...(args.length ? args : [options.clock.now])); } static now() { return options.clock.now; } } : NativeDate;
    const context = vm.createContext({ document, navigator: {}, DispatchNotes: Notes, DispatchFields:Fields, YJS, DispatchStorage: Storage, dispatchOfflineStore: options.offlineStore || new Storage.MemoryStore(), location: { protocol: fetcher ? 'https:' : 'file:', href: 'file:///training.html' }, localStorage: { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)) }, crypto: { randomUUID }, CSS: { escape: s => s }, Intl, Date: RuntimeDate, Set, Map, JSON, Math, Object, Number, String, Array, Blob, URL: TestURL, FormData: FormFields, AbortController, AbortSignal, fetch: fetcher, innerWidth: 1440, innerHeight: 1000, scrollY: 0, scrollX: 0, getComputedStyle: () => ({}), requestAnimationFrame: () => 1, cancelAnimationFrame() {}, setInterval: fn => { intervals.push(fn); return intervals.length; }, setTimeout: (fn, ms) => { timers.set(++timerId, { fn, ms }); return timerId; }, clearTimeout: id => timers.delete(id), confirm: () => true, addEventListener() {}, print() {}, console });
    context.window = context;
    const run = code => vm.runInContext(code, context);
    for (const name of ['appearance.js', 'board.js', 'wheelchair-model.js', 'wheelchair-dispatch.js', 'dispatch-core.js', 'sync-engine.js', 'live-board.js', 'workspace.js']) run(source(name));
    for (let i = 0; i < 160; i++) await Promise.resolve();
    const el = id => document.getElementById(id);
    // Board-focused tests enter a show through the same menu action as a user.
    // Menu tests opt out so they can assert the initial landing screen.
    const enterShow = async () => {
        if (options.showMenu || el('show-menu').hidden) return;
        const preferred = el('event-select').value;
        const button = document.querySelector(`#show-list [data-open-show="${preferred}"]`) || document.querySelector('#show-list [data-open-show]');
        if (button && !button.disabled) await button.fire('click').done;
        for (let i = 0; i < 120; i++) await Promise.resolve();
    };
    const readyLimit = Date.now() + 10000;
    while (el('show-menu').hidden && !(el('workspace-dialog').open && ['login', 'password'].includes(el('workspace-dialog').dataset.view)) && Date.now() < readyLimit) await new Promise(resolve => setTimeout(resolve, 5));
    await enterShow();
    const click = async selector => { const node = document.querySelector(selector); assert.ok(node, 'Missing control ' + selector); await node.fire('click').done; for (let i = 0; i < 120; i++) await Promise.resolve(); };
    const closeCall = async id => {
        await click(`tr.dispatch-call-row[data-call-id="${id}"] [data-row-close]`);
        if (el('workspace-dialog').open && el('workspace-dialog').dataset.view === 'close-review') await click('[data-confirm-close]');
    };
    const submit = async (id, values = {}) => {
        const form = el(id); assert.ok(form, 'Missing form ' + id);
        for (const [name, value] of Object.entries(values)) {
            const field = form.querySelector(`[name="${name}"]`); assert.ok(field, 'Missing field ' + name);
            if (id === 'event-form' && name === 'venueName') {
                const custom = !field.querySelectorAll('option').some(option => option.value === value);
                field.value = custom ? '__custom__' : value; await field.fire('change').done;
                if (custom) form.querySelector('[name="customVenueName"]').value = value;
            } else field.value = value;
        }
        await form.fire('submit').done;
        for (let i = 0; i < 120; i++) await Promise.resolve();
        if (['login-form', 'password-form'].includes(id)) await enterShow();
    };
    return { document, data, el, run, click, closeCall, submit, offlineStore: context.dispatchOfflineStore, tick: async () => { await Promise.all(intervals.map(fn => fn())); }, get blob() { return lastBlob; }, get training() { return JSON.parse(data.get('ems-dispatch-training-workspace-v1')); } };
}
