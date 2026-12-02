import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { harness } from './row-harness.mjs';
const C = createRequire(import.meta.url)('../dispatch-core.js');
const expectedNatures = ['Abdominal Pain', 'Allergic Reaction', 'Altered Mental Status', 'Anxiety / Panic', 'Assault', 'Behavioral / Mental Health Crisis', 'Bleeding / Wound', 'Breathing Difficulty', 'Burns', 'Cardiac Arrest, Suspected', 'Chest Pain', 'Choking', 'Diabetic Problem', 'Dizziness / Weakness', 'ETOH / Drug Intox', 'Eye Problem / Injury', 'Fall', 'General Illness', 'Gunshot / Stab Wound', 'Headache', 'Heat Illness / Dehydration', 'Injury / Trauma, Other', 'Lift / Mobility Assist', 'Nausea / Vomiting', 'Overdose / Poisoning, Suspected', 'Pregnancy / Childbirth', 'Seizure', 'Smoke / Chemical Exposure', 'Stroke, Suspected', 'Syncope', 'Unresponsive', 'Unknown Medical', 'Other, Specify'];
const options = h => h.document.querySelector('.call-choice-popup').querySelectorAll('[role="option"]');
const record = h => h.training.events[0].calls.at(-1);
async function setup() {
    const h = await harness(); await h.click('#new-call');
    const row = h.document.querySelector(`.dispatch-call-row[data-call-id="${record(h).id}"]`);
    return { h, row };
}
async function search(input, text) { input.focus(); await input.fire('focus').done; input.value = text; await input.fire('input').done; }

test('all 33 supplied nature labels are ordered exactly and round-trip through saved records', () => {
    assert.deepEqual(C.NATURES, expectedNatures);
    const now = Date.now();
    let event = C.createEvent({ name: 'Search choices', date: '2026-12-02' }, { teams: [], locations: [], notes: '' }, { id: 'search-event', now });
    for (const [index, nature] of expectedNatures.entries()) event = C.applyOperation(event, { type: 'call.create', data: { nature } }, { now: now + index, actor: 'test', role: 'dispatcher', newId: 'call-' + index }).event;
    const backup = { schemaVersion: 1, events: [event] };
    assert.deepEqual(C.validateBackup(backup).events[0].calls.map(call => call.nature), expectedNatures);
});

test('nature search matches words in any order and Enter saves the selected label', async () => {
    const { h, row } = await setup(), input = row.querySelector('[data-search-choice="nature"]');
    input.focus(); await input.fire('focus').done;
    assert.deepEqual(options(h).map(option => option.textContent), expectedNatures);
    await search(input, 'suspected stroke');
    assert.deepEqual(options(h).map(option => option.textContent), ['Stroke, Suspected']);
    assert.ok(input.getAttribute('aria-activedescendant'));
    await input.fire('keydown', { key: 'Enter' }).done;
    assert.equal(record(h).nature, 'Stroke, Suspected');
    assert.equal(input.value, 'Stroke, Suspected');
    assert.equal(input.getAttribute('aria-expanded'), 'false');
    assert.equal(input.getAttribute('aria-activedescendant'), null);
});

test('Escape, Tab, and unmatched search text preserve the saved field', async () => {
    const { h, row } = await setup(), input = row.querySelector('[data-search-choice="nature"]');
    const before = h.data.get('ems-dispatch-training-workspace-v1');
    await search(input, 'not a nature'); assert.equal(options(h).length, 0);
    await input.fire('keydown', { key: 'Enter' }).done;
    assert.equal(record(h).nature, 'Unknown Medical');
    await input.fire('keydown', { key: 'Escape' }).done; assert.equal(input.value, 'Unknown Medical');
    await search(input, 'chest'); await input.fire('keydown', { key: 'Tab' }).done;
    assert.equal(input.value, 'Unknown Medical');
    assert.equal(h.data.get('ems-dispatch-training-workspace-v1'), before);
});

test('reporter and resolution support keyboard selection and exclude Main Medical as an outcome', async () => {
    const { h, row } = await setup(), reporter = row.querySelector('[data-search-choice="reporter"]'), resolution = row.querySelector('[data-search-choice="resolution"]');
    await search(reporter, 'law'); await reporter.fire('keydown', { key: 'Enter' }).done;
    assert.equal(record(h).reporter, 'Law Enforcement');
    await search(resolution, 'main medical'); assert.equal(options(h).length, 0);
    assert.ok(!row.querySelector('[data-outcome-select]').querySelectorAll('option').some(option => option.value === 'Transported to Main Medical'));
    await search(resolution, 'ems'); await resolution.fire('keydown', { key: 'Enter' }).done;
    assert.equal(record(h).resolution, 'Transferred to EMS'); assert.equal(record(h).stage, 'pending');
    await search(resolution, 'other'); await resolution.fire('keydown', { key: 'Enter' }).done;
    const custom = row.querySelector('[data-call-field="resolution"]'); custom.value = 'Observation completed'; await custom.fire('change').done;
    assert.equal(record(h).resolution, 'Observation completed');
});

test('older nature and outcome labels survive reload and unrelated edits without becoming new choices', async () => {
    const { h } = await setup(), saved = h.training, oldCall = saved.events[0].calls.at(-1);
    oldCall.nature = 'Chest Pain / SOB'; oldCall.resolution = 'Transported to Main Medical';
    const storage = [...h.data].map(([key, value]) => [key, key === 'ems-dispatch-training-workspace-v1' ? JSON.stringify(saved) : value]);
    const restored = await harness(undefined, { storage });
    const row = restored.document.querySelector(`.dispatch-call-row[data-call-id="${oldCall.id}"]`), input = row.querySelector('[data-search-choice="nature"]');
    assert.equal(input.value, 'Chest Pain / SOB');
    await search(input, ''); assert.deepEqual(options(restored).map(option => option.textContent), expectedNatures);
    await input.fire('keydown', { key: 'Escape' }).done;
    const location = row.querySelector('[data-call-field="location"]'); location.value = 'West gate'; await location.fire('change').done;
    assert.equal(record(restored).nature, 'Chest Pain / SOB'); assert.equal(record(restored).resolution, 'Transported to Main Medical');
});
