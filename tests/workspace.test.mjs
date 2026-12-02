import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { harness } from './row-harness.mjs';
const C = createRequire(import.meta.url)('../dispatch-core.js');
const row = (h, id) => h.document.querySelector('tr.dispatch-call-row[data-call-id="' + id + '"]');
const field = (h, id, path) => row(h,id).querySelector('[data-call-field="' + path + '"]');
async function change(input, value) { input.value = value; await input.fire('change').done; }
const last = h => h.training.events.at(-1).calls.at(-1);

test('incoming call adds an editable blank row immediately, with no dialog or required details', async () => {
 const h = await harness();
 assert.equal(h.document.querySelectorAll('tr.dispatch-call-row').filter(n=>!n.hidden).length,2);
 await h.click('#new-call'); const call=last(h);
 assert.equal(call.location,''); assert.equal(call.patient.chiefComplaint,''); assert.equal(call.patient.age,'');
 assert.equal(call.stage,'pending'); assert.ok(!h.el('workspace-dialog').open);
 assert.equal(h.document.activeElement,field(h,call.id,'location'));
 assert.equal(field(h,call.id,'location').required,undefined);
});
test('assign, on-scene, transport, arrival and clear happen on the same persistent row', async () => {
 const h=await harness(); await h.click('#new-call'); const id=last(h).id; const originalRow=row(h,id);
 const unit=originalRow.querySelector('[data-unit-select]'); await change(unit,'t_training_2');
 assert.equal(last(h).stage,'dispatched'); assert.equal(h.training.events[0].board.teams[1].status,'dispatched');
 assert.equal(row(h,id),originalRow); assert.equal(originalRow.hidden,false);
 for (const stage of ['onscene','transporting','arrived']) {
  const response=row(h,id).querySelector('[data-row-response]'); assert.equal(response.dataset.nextStage,stage); await response.fire('click').done;
  assert.ok(!h.el('workspace-dialog').open); assert.equal(row(h,id),originalRow);
 }
 assert.equal(h.training.events[0].board.teams[1].status,'atclinic');
 await row(h,id).querySelector('[data-row-response]').fire('click').done;
 assert.equal(h.training.events[0].board.teams[1].status,'roaming'); assert.equal(last(h).stage,'arrived');
 await row(h,id).querySelector('[data-row-close]').fire('click').done;
 assert.equal(last(h).stage,'closed'); assert.ok(!h.el('workspace-dialog').open);
});
test('notes save inline without replacing the active input or blocking assignment', async () => {
 const h=await harness(); await h.click('#new-call'); const id=last(h).id;
 const location=field(h,id,'location'), unit=row(h,id).querySelector('[data-unit-select]');
 location.focus(); await change(location,'Near the main doors');
 assert.equal(h.document.activeElement,location); assert.equal(field(h,id,'location'),location); assert.equal(row(h,id).querySelector('[data-unit-select]'),unit);
 await change(unit,'t_training_3'); await change(field(h,id,'patient.age'),'26'); await change(field(h,id,'patient.sex'),'Female'); await change(field(h,id,'patient.chiefComplaint'),'Dizzy');
 assert.deepEqual(last(h).patient,{age:26,sex:'Female',chiefComplaint:'Dizzy'}); assert.ok(!h.el('workspace-dialog').open);
});
test('closing does not require an invented outcome and details can be added from the closed list', async () => {
 const h=await harness(); await h.click('#new-call'); const id=last(h).id;
 await row(h,id).querySelector('[data-row-close]').fire('click').done;
 assert.equal(last(h).resolution,''); await h.click('[data-call-filter="closed"]');
 await change(field(h,id,'patient.chiefComplaint'),'Late radio update');
 assert.equal(last(h).stage,'closed'); assert.equal(last(h).patient.chiefComplaint,'Late radio update');
});
test('Resources and More expand distinct interfaces below the same call', async () => {
 const h=await harness(); await h.click('#new-call'); const id=last(h).id;
 await row(h,id).querySelector('[data-row-resources]').fire('click').done;
 const panel=h.document.querySelector('tr.call-resource-row[data-call-id="'+id+'"]'); assert.equal(panel.hidden,false);
 const extra=h.document.querySelector('tr.call-extra-row[data-call-id="'+id+'"]'); assert.equal(extra.hidden,true);
 await change(panel.querySelector('[data-resource-team]'),'t_training_2'); panel.querySelector('[data-resource-needed]').value='AED'; await panel.querySelector('form').fire('submit').done;
 assert.equal(last(h).resourceTasks[0].resource,'AED'); assert.ok(!h.el('workspace-dialog').open);
 await row(h,id).querySelector('[data-row-more]').fire('click').done; await extra.querySelector('[data-row-tool="history"]').fire('click').done;
 assert.equal(extra.querySelector('.row-history'),null); assert.ok(h.el('workspace-dialog').open); assert.ok(h.document.querySelector('.call-history-popup'));
});
test('a map unit can create and dispatch an unknown call in one recorded action', async () => {
 const h=await harness(); const before=h.training.events[0].calls.length;
 h.run("cycleTeamStatus('t_training_2','venue')");
 assert.equal(h.training.events[0].calls.length,before+1); assert.equal(last(h).stage,'dispatched');
 assert.equal(last(h).assignments[0].teamId,'t_training_2'); assert.equal(last(h).patient.chiefComplaint,'');
});
test('new events still close and reopen without affecting the previous event', async () => {
 const h=await harness(); await h.click('#new-event'); await h.submit('event-form',{name:'Empty shift',date:'2026-12-01',venueName:'Test venue'});
 await h.click('[data-event-tool="status"]'); assert.equal(h.training.events[1].status,'closed');
 await h.click('[data-event-tool="status"]'); assert.equal(h.training.events[1].status,'open');
 await h.click('[data-event-tool="export"]'); const backup=JSON.parse(await h.blob.text()); assert.equal(backup.events[0].name,'Empty shift');
});

test('shared mode journals a rapid create, assignment and stage change in account-scoped storage',async()=>{
 let event=C.createEvent({name:'Shared test',date:'2026-11-26'},{teams:[{id:'t1',name:'ONE',status:'roaming',location:'unassigned',statusSince:Date.now(),mealBreak:null}],locations:[],notes:''},{id:'shared_event',now:Date.now()});
 const audit=[], requests=[]; let releaseFirst; const firstGate=new Promise(resolve=>{releaseFirst=resolve;}); let actionCount=0;
 const fetcher=async(url,options={})=>{
  let body;
  if(url.endsWith('/session'))body={mode:'shared',authenticated:false};
  else if(url.endsWith('/login'))body={user:{username:'test-dispatcher',role:'dispatcher'},csrf:'test-csrf'};
  else if(url.endsWith('/events'))body={events:[event]};
  else if(url.endsWith('/shared_event'))body={event,audit};
  else if(url.endsWith('/actions')){
   const input=JSON.parse(options.body); requests.push(input); if(++actionCount===1)await firstGate;
   assert.equal(input.revision,event.revision); const r=C.applyOperation(event,input.operation,{now:Date.now(),actor:'test-dispatcher',role:'dispatcher',newId:randomUUID()});event=r.event;audit.push({id:audit.length+1,...r.audit});body={event,audit};
  } else if(url.endsWith('/audit'))body={audit}; else throw Error('Unexpected request '+url);
  const snapshot=structuredClone(body);return {ok:true,status:200,json:async()=>snapshot};
 };
 const h=await harness(fetcher); await h.submit('login-form',{username:'test-dispatcher',password:'synthetic-test-password'});
 const create=h.el('new-call').fire('click');
 let newRow=h.document.querySelector('tr.dispatch-call-row'); assert.ok(newRow); const id=newRow.dataset.callId;
 assert.equal(h.el('new-call').disabled,false);
 const assign=newRow.querySelector('[data-unit-select]'); assign.value='t1'; const assigned=assign.fire('change');
 const response=newRow.querySelector('[data-row-response]'); assert.equal(response.dataset.nextStage,'onscene'); const progressed=response.fire('click');
 assert.equal(newRow.querySelector('[data-row-response]').dataset.nextStage,'transporting');
 releaseFirst(); await Promise.all([create.done,assigned.done,progressed.done]);
 for(let n=0;n<100 && event.calls[0]?.stage!=='onscene';n++) await new Promise(resolve=>setImmediate(resolve));
 assert.equal(event.calls[0].id,id); assert.equal(event.calls[0].stage,'onscene'); assert.equal(event.calls.length,1); assert.deepEqual(requests.map(r=>r.operation.type),['call.create','call.assign','call.progress']);
 await change(field(h,id,'patient.chiefComplaint'),'SHARED_ONLY_SYNTHETIC_DETAIL');
 for(let n=0;n<100 && event.calls[0]?.patient.chiefComplaint!=='SHARED_ONLY_SYNTHETIC_DETAIL';n++) await new Promise(resolve=>setImmediate(resolve));
 assert.equal(event.calls[0].patient.chiefComplaint,'SHARED_ONLY_SYNTHETIC_DETAIL');
 assert.equal([...h.data.values()].some(v=>v.includes('SHARED_ONLY_SYNTHETIC_DETAIL')),false);
 assert.ok(JSON.stringify(await h.offlineStore.list('test-dispatcher')).includes('SHARED_ONLY_SYNTHETIC_DETAIL'));
 assert.equal((await h.offlineStore.list('other-user')).length,0);
});


test('a response button cannot advance two stages if the row updates between pointerdown and click',async()=>{
 const h=await harness();await h.click('#new-call');const id=last(h).id;
 await change(row(h,id).querySelector('[data-unit-select]'),'t_training_2');
 const response=row(h,id).querySelector('[data-row-response]');await response.fire('pointerdown').done;
 h.run("updateStatus('t_training_2','onscene')");
 assert.equal(response.dataset.nextStage,'transporting');await response.fire('click').done;
 assert.equal(last(h).stage,'onscene');assert.equal(last(h).timestamps.transporting,null);
});
test('the same call rows remain available in full-screen dispatch and on return',async()=>{
 const h=await harness();await h.click('#new-call');const id=last(h).id;const first=row(h,id);
 h.run('setDispatchMode(true)');assert.equal(h.el('call-dock').parentElement.id,'venue-content');assert.equal(row(h,id),first);
 h.run('setDispatchMode(false)');assert.ok(h.el('call-dock').parentElement.classList.contains('workspace-shell'));assert.equal(row(h,id),first);
});


test('blank location Enter moves to initial dispatch and supporting units are added through Resources',async()=>{
 const h=await harness();await h.click('#new-call');const id=last(h).id;
 await field(h,id,'location').fire('keydown',{key:'Enter'}).done;
 assert.equal(h.document.activeElement,row(h,id).querySelector('[data-unit-select]'));
 await change(row(h,id).querySelector('[data-unit-select]'),'t_training_2');
 assert.equal(row(h,id).querySelector('[data-unit-select]').hidden,true);
 await row(h,id).querySelector('[data-row-resources]').fire('click').done;
 const panel=h.document.querySelector('tr.call-resource-row[data-call-id="'+id+'"]');
 await change(panel.querySelector('[data-resource-team]'),'t_training_3');await change(panel.querySelector('[data-resource-needed]'),'Additional unit');await panel.querySelector('form').fire('submit').done;
 assert.equal(last(h).assignments.filter(a=>a.releasedAt===null).length,1);assert.equal(last(h).resourceTasks.length,1);
 assert.equal(h.training.events[0].board.teams[1].status,'dispatched');assert.equal(h.training.events[0].board.teams[2].status,'resource');
});
test('correction and reopen exception forms close after saving and return to the call row',async()=>{
 const h=await harness();await h.click('#new-call');const id=last(h).id;
 await change(row(h,id).querySelector('[data-unit-select]'),'t_training_2');await row(h,id).querySelector('[data-row-response]').fire('click').done;
 await row(h,id).querySelector('[data-row-more]').fire('click').done;
 let extra=h.document.querySelector('tr.call-extra-row[data-call-id="'+id+'"]');await extra.querySelector('[data-row-tool="correct"]').fire('click').done;
 await h.submit('call-action-form',{stage:'dispatched',reason:'Radio correction'});assert.ok(!h.el('workspace-dialog').open);
 assert.equal(h.training.events[0].board.teams[1].status,'dispatched');
 await row(h,id).querySelector('[data-row-close]').fire('click').done;await h.click('[data-call-filter="closed"]');
 await row(h,id).querySelector('[data-row-close]').fire('click').done;await h.submit('call-action-form',{reason:'New information'});
 assert.ok(!h.el('workspace-dialog').open);assert.equal(last(h).stage,'pending');assert.equal(row(h,id).hidden,false);
});
