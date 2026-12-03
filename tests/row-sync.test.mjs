import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { harness } from './row-harness.mjs';
const C = createRequire(import.meta.url)('../dispatch-core.js');
const settle = async () => { for(let n=0;n<500;n++) await Promise.resolve(); };
const until = async check => { for(let n=0;n<100;n++){if(check()) return; await new Promise(resolve=>setImmediate(resolve));} assert.ok(check(), 'Sync did not settle'); };
const reply = (data,status=200) => ({ ok: status >= 200 && status < 300, status, json: async()=>structuredClone(data) });
async function setup(intercept, seed=false) {
 let event=C.createEvent({name:'Shared radio test',date:'2026-11-26'},{teams:[{id:'t1',name:'ONE',status:'roaming',location:'unassigned',statusSince:Date.now(),mealBreak:null}],locations:[],notes:''},{id:'shared_event',now:Date.now()});
 let audit=[];const requests=[],saved=new Map();
 const apply=(operation,actor='tester')=>{const result=C.applyOperation(event,operation,{now:Math.max(Date.now(),event.updatedAt+1),actor,role:'dispatcher',newId:randomUUID()});event=result.event;audit.push({id:audit.length+1,...result.audit});};
 if(seed)apply({type:'call.create',callId:'existing_call',data:{}});
 const state=()=>({event,audit});
 const fetcher=async(url,options={})=>{
  if(url.endsWith('/session'))return reply({mode:'shared',authenticated:true,user:{username:'tester',role:'dispatcher'},csrf:'synthetic-csrf'});
  if(url.endsWith('/events'))return reply({events:[event]});
  if(url.endsWith('/shared_event'))return reply(state());
  if(url.endsWith('/audit'))return reply({audit});
  if(url.endsWith('/actions')){
   const body=JSON.parse(options.body);requests.push(body);
   if(saved.has(body.requestId))return reply(state());
   const special=await intercept?.({body,requests,apply,state,commit:()=>{apply(body.operation);saved.set(body.requestId,true);}});
   if(special)return special;
   if(body.revision!==event.revision)return reply({error:'Event changed',...state()},409);
   apply(body.operation);saved.set(body.requestId,true);return reply(state());
  }
  throw Error('Unexpected request '+url);
 };
 const h=await harness(fetcher);await settle();return {h,requests,state,apply};
}
test('an acknowledged-late call save can be retried without creating a duplicate',async()=>{
 let lost=true;
 const {h,requests,state}=await setup(({commit})=>{if(lost){lost=false;commit();throw Error('Synthetic connection loss after commit');}});
 const creation=h.el('new-call').fire('click');await settle();
 assert.equal(state().event.calls.length,1);assert.ok(h.el('retry-save'));assert.equal(h.el('new-call').disabled,false);
 await h.el('retry-save').fire('click').done;await creation.done;
 assert.equal(state().event.calls.length,1);assert.equal(requests.length,2);
 assert.deepEqual(requests[0],requests[1]);assert.equal(h.el('new-call').disabled,false);
});
test('another call arriving at the same time does not force the dispatcher to recreate their row',async()=>{
 let conflict=true;
 const {h,requests,state}=await setup(({apply,state})=>{
  if(conflict){conflict=false;apply({type:'call.create',callId:'outside_call',data:{}},'other dispatcher');return reply({error:'Event changed',...state()},409);}
 });
 const creation=h.el('new-call').fire('click');const initialRow=h.document.querySelector('tr.dispatch-call-row');assert.ok(initialRow);
 await creation.done; await until(()=>state().event.calls.some(c=>c.id!=='outside_call'));
 const own=state().event.calls.find(c=>c.id!=='outside_call');
 assert.equal(own.id,initialRow.dataset.callId);assert.equal(own.number,2);assert.equal(state().event.calls.length,2);
 assert.equal(h.document.querySelector('tr.dispatch-call-row[data-call-id="'+own.id+'"]'),initialRow);
 assert.equal(requests[0].requestId,requests[1].requestId);
});
test('a concurrent edit to the same field is shown and the local draft stays available until reviewed',async()=>{
 let conflict=true;
 const {h,state}=await setup(({apply,state})=>{
  if(conflict){conflict=false;apply({type:'call.patch',callId:'existing_call',data:{fields:[{path:'location',expected:'',value:'Other dispatcher location'}]}},'other dispatcher');return reply({error:'Event changed',...state()},409);}
 },true);
 const input=h.document.querySelector('tr.dispatch-call-row textarea[data-call-field="location"]');input.focus();await input.fire('focusin').done;
 input.value='My unsaved location';await input.fire('change').done; await until(()=>!h.document.querySelector('.call-row-alert').hidden);
 assert.equal(state().event.calls[0].location,'Other dispatcher location');assert.equal(input.value,'My unsaved location');
 assert.equal(h.document.querySelector('.call-row-alert').hidden,false);
 await h.click('[data-event-tool="conflicts"]');
 assert.match(h.el('workspace-dialog').textContent,/Other dispatcher location/);
 assert.match(h.el('workspace-dialog').textContent,/My unsaved location/);
 await h.click('[data-keep-change="true"]');
 await until(()=>state().event.calls[0].location==='My unsaved location');
});
test('searching a choice preserves the original value for concurrent-edit checks',async()=>{
 const {h,state,apply,requests}=await setup(undefined,true);
 const row=h.document.querySelector('tr.dispatch-call-row'),input=row.querySelector('[data-search-choice="nature"]');
 input.focus();await input.fire('focus').done;input.value='chest';await input.fire('input').done;
 apply({type:'call.patch',callId:'existing_call',data:{fields:[{path:'nature',expected:'Unknown Medical',value:'Seizure'}]}},'other dispatcher');
 await h.tick();await until(()=>row.querySelector('[data-call-field="nature"]').value==='Seizure');
 assert.equal(input.value,'chest');await input.fire('keydown',{key:'Enter'}).done;
 assert.equal(state().event.calls[0].nature,'Seizure');assert.equal(requests.length,0);
 assert.equal(h.el('workspace-toast').hidden,false);assert.match(h.el('workspace-toast').textContent,/Review both versions/);assert.ok(h.document.querySelector('[data-event-tool="conflicts"]'));
 assert.equal(input.value,'Seizure');await h.click('[data-event-tool="conflicts"]');assert.match(h.el('workspace-dialog').textContent,/Chest Pain/);assert.match(h.el('workspace-dialog').textContent,/Seizure/);
});
