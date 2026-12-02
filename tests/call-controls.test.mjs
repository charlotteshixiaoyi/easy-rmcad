import test from 'node:test';
import assert from 'node:assert/strict';
import { harness } from './row-harness.mjs';
const event = h => h.training.events[0];
const currentCall = h => event(h).calls.at(-1);
const rowFor = (h, id) => h.document.querySelector(`tr.dispatch-call-row[data-call-id="${id}"]`);
const change = async (input, value) => { input.value = value; await input.fire('change').done; };
async function setup() { const h = await harness(); await h.click('#new-call'); return { h, id: currentCall(h).id, row: rowFor(h, currentCall(h).id) }; }
const missing = h => h.el('workspace-dialog').querySelectorAll('[data-missing-field]').map(item => item.dataset.missingField);
const preferenceKey = 'ems-dispatch-call-column-widths-v1';

test('Close lists blank and unknown details without changing the call; Keep editing preserves it', async () => {
    const { h, id, row } = await setup(), before = h.data.get('ems-dispatch-training-workspace-v1');
    await row.querySelector('[data-row-close]').fire('click').done;
    assert.equal(h.el('workspace-dialog').getAttribute('role'), 'alertdialog');
    assert.deepEqual(missing(h), ['reporter','location','unit','patient.age','patient.sex','patient.chiefComplaint','nature','resolution']);
    assert.equal(currentCall(h).stage, 'pending'); assert.equal(h.data.get('ems-dispatch-training-workspace-v1'), before);
    await h.click('[data-close-review-back]');
    assert.equal(h.el('workspace-dialog').open, false); assert.equal(currentCall(h).stage, 'pending'); assert.equal(rowFor(h,id),row);
    assert.equal(h.data.get('ems-dispatch-training-workspace-v1'), before);
});

test('Close anyway closes an incomplete call once without inventing documentation', async () => {
    const { h, id, row } = await setup(); await change(row.querySelector('[data-unit-select]'), 't_training_2');
    await row.querySelector('[data-row-close]').fire('click').done;
    assert.equal(currentCall(h).stage, 'dispatched'); assert.equal(event(h).board.teams[1].status, 'dispatched');
    await h.click('[data-confirm-close]');
    assert.equal(currentCall(h).stage, 'closed'); assert.equal(currentCall(h).resolution, ''); assert.equal(currentCall(h).patient.age, '');
    assert.equal(event(h).board.teams[1].status, 'roaming');
    assert.equal(h.training.audit[event(h).id].filter(item => item.callId===id && item.type==='call.close').length,1);
});

test('a fully documented call closes directly and age zero counts as recorded', async () => {
    const { h, row } = await setup();
    for (const [path, value] of Object.entries({ reporter:'Security', location:'North gate', nature:'General Illness', 'patient.age':'0', 'patient.sex':'Female', 'patient.chiefComplaint':'Assessment documented', resolution:'Discharged (Self)' })) await change(row.querySelector(`[data-call-field="${path}"]`),value);
    await change(row.querySelector('[data-unit-select]'),'t_training_2');
    await row.querySelector('[data-row-close]').fire('click').done;
    assert.equal(currentCall(h).stage,'closed'); assert.notEqual(h.el('workspace-dialog').open,true);
});

test('EMS documentation is checked only after 911 activation', async () => {
    const { h, id, row } = await setup();
    await row.querySelector('[data-row-ems]').fire('click').done;
    await row.querySelector('[data-row-close]').fire('click').done;
    assert.deepEqual(missing(h).filter(key=>key.startsWith('ems.')),['ems.destination','ems.agency','ems.unitIdentifier']);
    await h.click('[data-close-review-back]');
    const panel=h.document.querySelector(`.call-ems-row[data-call-id="${id}"]`);
    for (const [key,value] of Object.entries({destination:'City Medical',agency:'Fire',unitIdentifier:'Engine 12'})) await change(panel.querySelector(`[data-call-field="ems.${key}"]`),value);
    await row.querySelector('[data-row-close]').fire('click').done;
    assert.equal(missing(h).some(key=>key.startsWith('ems.')),false);
});

test('Clear unit stays immediate even when call documentation is incomplete', async () => {
    const { h, row } = await setup(); await change(row.querySelector('[data-unit-select]'),'t_training_2');
    for(let step=0;step<4;step++) await row.querySelector('[data-row-response]').fire('click').done;
    assert.equal(row.querySelector('.row-stage').textContent,'In clinic care'); assert.equal(event(h).board.teams[1].status,'roaming');
    assert.notEqual(h.el('workspace-dialog').open,true); assert.equal(currentCall(h).timestamps.closed,null);
});

test('Close saves pending field edits before deciding which documentation is missing', async () => {
    const { h, row } = await setup(), notes=row.querySelector('[data-call-field="patient.chiefComplaint"]');
    notes.focus(); await notes.fire('focusin').done; notes.value='Newest radio update'; await notes.fire('input').done;
    await row.querySelector('[data-row-close]').fire('click').done;
    assert.equal(currentCall(h).patient.chiefComplaint,'Newest radio update'); assert.equal(missing(h).includes('patient.chiefComplaint'),false);
});

test('column widths start with CSS defaults, persist independently of call records, and reset', async () => {
    const { h, id, row } = await setup(), columns=h.el('call-dock').querySelectorAll('colgroup col');
    assert.ok(columns.every(column=>column.style.width==='')); assert.equal(h.el('reset-call-columns').hidden,true);
    const before=h.data.get('ems-dispatch-training-workspace-v1'),unitHandle=h.document.querySelector('[data-column-index="3"]');
    await unitHandle.fire('keydown',{key:'ArrowRight'}).done;
    const saved=JSON.parse(h.data.get(preferenceKey)); assert.equal(saved.length,11); assert.equal(columns[3].style.width,saved[3]+'px');
    assert.equal(h.data.get('ems-dispatch-training-workspace-v1'),before); assert.equal(rowFor(h,id),row);
    const restored=await harness(undefined,{storage:[...h.data]});
    assert.equal(restored.el('call-dock').querySelectorAll('colgroup col')[3].style.width,saved[3]+'px');
    await restored.click('#reset-call-columns');
    assert.ok(restored.el('call-dock').querySelectorAll('colgroup col').every(column=>column.style.width===''));
    assert.equal(JSON.parse(restored.data.get(preferenceKey)),null);
});

test('a cancelled column drag restores defaults; a completed drag saves its width', async () => {
    const { h } = await setup(), handle=h.document.querySelector('[data-column-index="3"]'),column=h.el('call-dock').querySelectorAll('colgroup col')[3];
    await handle.fire('pointerdown',{button:0,pointerId:7,clientX:100}).done;
    await handle.fire('pointermove',{pointerId:7,clientX:165}).done; assert.equal(column.style.width,'165px');
    await handle.fire('keydown',{key:'Escape'}).done; assert.equal(column.style.width,'');
    assert.equal(h.document.body.classList.contains('is-resizing-call-columns'),false);
    await handle.fire('pointerdown',{button:0,pointerId:8,clientX:100}).done;
    await handle.fire('pointermove',{pointerId:8,clientX:150}).done;
    await handle.fire('pointerup',{pointerId:8}).done;
    assert.equal(JSON.parse(h.data.get(preferenceKey))[3],150);
    await handle.fire('dblclick').done; assert.equal(column.style.width,'');
});
