import test from 'node:test';
import assert from 'node:assert/strict';
import { harness } from './row-harness.mjs';

test('call cards retain labeled fields, table semantics, and the same saved record', async () => {
    const h = await harness();
    await h.click('#new-call');
    const call = h.training.events[0].calls.at(-1);
    const row = h.document.querySelector(`tr.dispatch-call-row[data-call-id="${call.id}"]`);
    const headings = h.el('call-dock').querySelectorAll('thead th').map(node => node.textContent);
    assert.equal(row.getAttribute('role'), 'row');
    assert.deepEqual(row.querySelectorAll('th,td').map(cell => cell.dataset.label), headings);
    for (const field of row.querySelectorAll('input,select,textarea')) {
        assert.ok(field.getAttribute('aria-label'), 'Every editable call field needs an accessible name');
    }

    const location = row.querySelector('[data-call-field="location"]');
    location.value = 'North entrance';
    await location.fire('change').done;
    await h.click('[data-call-filter="closed"]');
    assert.equal(row.hidden, true);
    await h.click('[data-call-filter="open"]');
    assert.equal(row.hidden, false);
    assert.equal(row.querySelector('[data-call-field="location"]'), location);
    assert.equal(location.value, 'North entrance');
    assert.equal(h.training.events[0].calls.at(-1).location, 'North entrance');
});
