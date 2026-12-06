import test from 'node:test';
import assert from 'node:assert/strict';
import { harness } from './row-harness.mjs';
const event=h=>h.training.events.at(-1);
const choose=(form,name,value)=>{for(const input of form.querySelectorAll(`[name="${name}"]`))input.checked=input.value===value;};

test('a new show starts with red wheelchair setup and keeps stock isolated from other shows',async()=>{
    const h=await harness(undefined,{manualWheelchairs:true});
    const original=h.training.events[0].wheelchairInventory;
    await h.click('#new-event');await h.submit('event-form',{name:'Wheelchair setup test',date:'2026-12-04',venueName:'Bill Graham Civic Auditorium'});
    assert.match(h.el('wheelchair-summary').textContent,/Wheelchairs.*Not set up.*Set up/);assert.ok(h.el('wheelchair-summary').classList.contains('wc-needs-setup'));
    await h.click('#wheelchair-summary');assert.equal(h.el('wheelchair-dialog').dataset.view,'setup');
    await h.submit('wc-setup-form',{clinic:'2',table:'1'});
    assert.equal(h.el('wheelchair-summary').classList.contains('wc-needs-setup'),false);
    assert.equal(event(h).wheelchairInventory.chairs.length,3);assert.deepEqual(h.training.events[0].wheelchairInventory,original);
    const reloaded=await harness(undefined,{manualWheelchairs:true,storage:[...h.data]});assert.equal(event(reloaded).wheelchairInventory.chairs.length,3);
});
test('real dispatch controls attach, arrive, and clear a chair without changing team names',async()=>{
    const h=await harness(undefined,{manualWheelchairs:true}),first=h.training.events[0].calls[0],id=first.id;
    const names=h.training.events[0].board.teams.map(t=>t.name);
    await h.click(`[data-call-id="${id}"] [data-row-response]`);assert.equal(h.el('dispatch-action-dropdown').dataset.kind,'transport');assert.ok(!h.el('wheelchair-dialog').open);
    choose(h.el('wc-transport-form'),'mode','wheelchair');choose(h.el('wc-transport-form'),'source','table');await h.el('wc-transport-form').fire('submit').done;
    assert.equal(h.training.events[0].wheelchairInventory.chairs.filter(c=>c.status==='in-use').length,2);
    assert.ok(h.document.querySelector('[data-map-team="t_training_1"] .wc-map-badge'));
    await h.click(`[data-call-id="${id}"] [data-row-response]`);
    assert.equal(h.training.events[0].wheelchairInventory.chairs.filter(c=>c.status==='available'&&c.location==='clinic').length,2);
    await h.click(`[data-call-id="${id}"] [data-row-response]`);
    assert.equal(h.training.events[0].wheelchairInventory.chairs.filter(c=>c.status==='available'&&c.location==='clinic').length,3);
    assert.deepEqual(h.training.events[0].board.teams.map(t=>t.name),names);
});
test('cancelling a call frees its chair and returning it preserves a compact panel and map counts',async()=>{
    const h=await harness(undefined,{manualWheelchairs:true}),id=h.training.events[0].calls[1].id;
    await h.click(`[data-call-id="${id}"] [data-row-more]`);await h.click(`[data-call-id="${id}"] [data-row-tool="cancel"]`);await h.submit('call-action-form',{resolution:'Cancelled by reporting party'});
    assert.equal(h.training.events[0].wheelchairInventory.chairs.filter(c=>c.status==='needs-return').length,1);
    await h.click('#wheelchair-summary');assert.equal(h.el('wheelchair-dialog').querySelectorAll('details').length,1);assert.equal(h.el('wc-setup-form'),null);
    await h.click('[data-wc-return-view]');await h.click('[data-wc-return][data-place="table"]');
    assert.equal(h.training.events[0].wheelchairInventory.chairs.filter(c=>c.status==='available'&&c.location==='table').length,2);
    assert.equal(h.document.querySelector('.wc-location-badge[data-wc-stock-place="table"] .wc-stock-value').textContent,'2');
});
test('cancelling setup from a transport prompt does not resume that transport later',async()=>{
    const initial=await harness(undefined,{manualWheelchairs:true}),data=new Map(initial.data);
    const training=initial.training;training.events[0].wheelchairInventory={revision:0,requests:[],chairs:[],history:[]};
    data.set('ems-dispatch-training-workspace-v1',JSON.stringify(training));
    const h=await harness(undefined,{manualWheelchairs:true,storage:[...data]}),call=h.training.events[0].calls[0];
    await h.click(`[data-call-id="${call.id}"] [data-row-response]`);
    choose(h.el('wc-transport-form'),'mode','wheelchair');await h.el('wc-transport-form').querySelector('[name="mode"][value="wheelchair"]').fire('change').done;
    await h.click('#dispatch-action-dropdown [data-wc-resume-setup]');
    assert.equal(h.el('show-setup').open,true);
    assert.equal(h.el('open-show-setup').getAttribute('aria-expanded'),'true');
    assert.equal(h.document.activeElement,h.el('setup-wheelchair-form').querySelector('[name="clinic"]'));
    h.el('show-setup').open=false;
    await h.click('#wheelchair-summary');await h.submit('wc-setup-form',{clinic:'1',table:'1'});
    assert.equal(h.el('wheelchair-dialog').dataset.view,'manager');assert.equal(h.training.events[0].calls[0].stage,'onscene');
});

test('wheelchair setup from the transport dropdown stays open, saves stock, and makes it available for transport',async()=>{
    const initial=await harness(undefined,{manualWheelchairs:true}),data=new Map(initial.data),training=initial.training;
    training.events[0].wheelchairInventory={revision:0,requests:[],chairs:[],history:[]};
    data.set('ems-dispatch-training-workspace-v1',JSON.stringify(training));
    const h=await harness(undefined,{manualWheelchairs:true,storage:[...data]}),id=h.training.events[0].calls[0].id;
    await h.click(`[data-call-id="${id}"] [data-row-response]`);
    choose(h.el('wc-transport-form'),'mode','wheelchair');
    await h.el('wc-transport-form').querySelector('[name="mode"][value="wheelchair"]').fire('change').done;
    await h.click('#dispatch-action-dropdown [data-wc-resume-setup]');
    assert.equal(h.el('show-setup').open,true);assert.equal(h.el('dispatch-action-dropdown').hidden,true);
    assert.ok(!h.el('wheelchair-dialog').open);
    assert.equal(h.el('setup-wheelchair-form').querySelector('[name="clinic"]').disabled,false);
    await h.submit('setup-wheelchair-form',{clinic:'1',table:'1'});
    assert.equal(h.el('show-setup').open,true);
    assert.equal(h.training.events[0].wheelchairInventory.chairs.length,2);
    assert.equal(h.training.events[0].calls[0].stage,'onscene');
    await h.click(`[data-call-id="${id}"] [data-row-response]`);
    choose(h.el('wc-transport-form'),'mode','wheelchair');choose(h.el('wc-transport-form'),'source','table');
    await h.el('wc-transport-form').fire('submit').done;
    assert.equal(h.training.events[0].calls[0].stage,'transporting');
    assert.equal(h.training.events[0].wheelchairInventory.chairs.filter(c=>c.status==='in-use').length,1);
});
