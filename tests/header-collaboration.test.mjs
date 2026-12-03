import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import {harness} from './row-harness.mjs';
const C=createRequire(import.meta.url)('../dispatch-core.js');
const settle=async()=>{for(let i=0;i<350;i++)await Promise.resolve()};
const until=async check=>{for(let i=0;i<100;i++){if(check())return;await new Promise(resolve=>setImmediate(resolve))}assert.ok(check(),'Update did not settle')};
const reply=(body,status=200)=>({ok:status>=200&&status<300,status,json:async()=>structuredClone(body)});
async function sharedFixture({beforeAction}={}){
    const clock={now:Date.now()};
    let event=C.createEvent({name:'Shared header test',date:'2026-12-03',venueName:'Other venue'},{teams:[{id:'t1',name:'ONE',status:'roaming',location:'unassigned',zone:'field-zone',statusSince:clock.now,mealBreak:null}],locations:[{id:'loc_gate',name:'Gate A'}],notes:''},{id:'shared_event',now:clock.now});
    const audit=[],requests=[];
    const apply=(operation,actor='Alex')=>{const result=C.applyOperation(event,operation,{now:Math.max(clock.now,event.updatedAt+1),actor,role:'dispatcher',newId:randomUUID()});event=result.event;audit.push({id:randomUUID(),...result.audit});return result.audit};
    apply({type:'call.create',callId:'collab_call',data:{reporter:'Security',location:'Original gate',nature:'General Illness',patient:{age:24,sex:'Female',chiefComplaint:'Initial note'}}});
    const fetcher=async(url,options={})=>{
        if(url.endsWith('/session'))return reply({mode:'shared',authenticated:true,user:{id:'test_account',username:'tester',role:'dispatcher'},csrf:'test'});
        if(url.endsWith('/events'))return reply({events:[event]});
        if(url.endsWith('/shared_event'))return reply({event,audit});
        if(url.endsWith('/audit'))return reply({audit});
        if(url.endsWith('/actions')){const body=JSON.parse(options.body);requests.push(body);if(beforeAction)await beforeAction(body);if(body.revision!==event.revision)return reply({error:'Event changed',event,audit},409);apply(body.operation,'tester');return reply({event,audit});}
        throw Error('Unexpected request '+url);
    };
    const h=await harness(fetcher,{clock});await settle();
    const row=h.document.querySelector('tr.dispatch-call-row[data-call-id="collab_call"]');
    return {h,row,clock,apply,requests,get event(){return event},refresh:async()=>{await h.tick();await settle()}};
}

test('the compact header holds show context and status; administrative controls retain their original nodes',async()=>{
    const h=await harness(),header=h.document.querySelector('.masthead');
    assert.equal(header.querySelector('h1').textContent,h.training.events[0].name);
    for(const id of ['pacific-time','connection-state','shows-home','event-menu'])assert.ok(header.contains(h.el(id)));
    for(const id of ['event-year','new-event','team-form','location-form','edit-posts-toggle'])assert.ok(h.el('event-menu').contains(h.el(id)),id);
    assert.equal(h.document.querySelector('.event-strip').hidden,true);
    assert.equal(h.el('workspace-banner').hidden,true);assert.equal(h.el('connection-state').textContent,'Training');
    h.el('newTeamInput').value='NEW-4';await h.el('team-form').fire('submit').done;
    assert.ok(h.training.events[0].board.teams.some(team=>team.name==='NEW-4'));
});

test('opening a shared event does not flash historical edits or add a routine banner',async()=>{
    const {h}=await sharedFixture();
    assert.equal(h.document.querySelectorAll('.shared-edit-mark').length,0);
    assert.equal(h.el('shared-change-status').hidden,true);
    assert.equal(h.el('workspace-banner').hidden,true);assert.equal(h.el('connection-state').textContent,'Synced');
});

test('a confirmed remote field edit shows its author and preserves the input node',async()=>{
    const f=await sharedFixture(),input=f.row.querySelector('[data-call-field="location"]');
    f.apply({type:'call.patch',callId:'collab_call',data:{fields:[{path:'location',expected:'Original gate',value:'East stairs'}]}});
    await f.refresh();
    assert.equal(input.value,'East stairs');assert.equal(f.row.querySelector('[data-call-field="location"]'),input);
    assert.equal(input.parentElement.dataset.sharedEditor,'Alex');assert.match(input.parentElement.title,/Alex updated location/);
    assert.ok(input.getAttribute('aria-describedby'));assert.match(f.h.el('shared-change-status').textContent,/Alex updated call #1/);
});

test('local saves do not get remote-editor labels',async()=>{
    const f=await sharedFixture(),input=f.row.querySelector('[data-call-field="location"]');
    input.value='My gate';await input.fire('change').done;await until(()=>f.event.calls[0].location==='My gate');await settle();
    assert.equal(f.h.document.querySelectorAll('.shared-edit-mark').length,0);assert.equal(f.h.el('shared-change-status').hidden,true);
});

test('repeated polling does not replay highlights and expiry does not create records',async()=>{
    const f=await sharedFixture();
    f.apply({type:'call.patch',callId:'collab_call',data:{fields:[{path:'location',expected:'Original gate',value:'East stairs'}]}});await f.refresh();
    const target=f.row.querySelector('[data-call-field="location"]').parentElement,id=target.querySelector('.shared-editor-badge').id,revision=f.event.revision;
    f.clock.now+=5000;await f.refresh();assert.equal(target.querySelector('.shared-editor-badge').id,id);
    f.clock.now+=6000;await f.refresh();assert.equal(target.dataset.sharedEditor,undefined);assert.equal(f.h.el('shared-change-status').hidden,true);
    assert.equal(f.event.revision,revision);assert.equal(f.requests.length,0);
});

test('remote edits do not overwrite or label local typing, and stale saves still receive the existing conflict message',async()=>{
    const f=await sharedFixture(),input=f.row.querySelector('[data-call-field="location"]');
    input.focus();await input.fire('focusin').done;input.value='My unsaved gate';await input.fire('input').done;
    f.apply({type:'call.patch',callId:'collab_call',data:{fields:[{path:'location',expected:'Original gate',value:'Other dispatcher gate'}]}},'Sam');await f.refresh();
    assert.equal(input.value,'My unsaved gate');assert.equal(input.parentElement.dataset.sharedEditor,undefined);assert.match(f.h.el('shared-change-status').textContent,/Sam/);
    await input.fire('change').done;assert.equal(f.event.calls[0].location,'Other dispatcher gate');assert.match(f.h.el('workspace-toast').textContent,/updated elsewhere/);
});

test('an open searchable dropdown keeps its query when a remote value arrives',async()=>{
    const f=await sharedFixture(),input=f.row.querySelector('[data-search-choice="nature"]');
    input.focus();await input.fire('focus').done;input.value='ches';await input.fire('input').done;
    f.apply({type:'call.patch',callId:'collab_call',data:{fields:[{path:'nature',expected:'General Illness',value:'Seizure'}]}});await f.refresh();
    assert.equal(input.value,'ches');assert.equal(input.parentElement.dataset.sharedEditor,undefined);
    await input.fire('keydown',{key:'Escape'}).done;assert.equal(input.value,'Seizure');
});

test('blurring a conflicted field to review it does not resubmit the rejected text after choosing the synced record',async()=>{
    let release;const gate=new Promise(resolve=>release=resolve);
    const f=await sharedFixture({beforeAction:()=>gate}),input=f.row.querySelector('[data-call-field="location"]');
    input.focus();await input.fire('focusin').done;input.value='My local entrance';await input.fire('input').done;await input.fire('change').done;
    await until(()=>f.requests.length===1);
    f.apply({type:'call.patch',callId:'collab_call',data:{fields:[{path:'location',expected:'Original gate',value:'Synced entrance'}]}},'Sam');release();
    await until(()=>f.h.document.querySelector('[data-event-tool="conflicts"]'));await settle();
    const button=f.h.document.querySelector('[data-event-tool="conflicts"]');button.focus();await input.fire('focusout').done;await button.fire('click').done;
    await f.h.document.querySelector('[data-keep-change="false"]').fire('click').done;await settle();
    assert.equal(f.requests.length,1);assert.equal(f.event.calls[0].location,'Synced entrance');assert.equal(input.value,'Synced entrance');
    assert.match(f.h.el('workspace-dialog').textContent,/All conflicts have been reviewed/);
});

test('remote unit posting changes include precise audit attribution and highlight the unit controls',async()=>{
    const f=await sharedFixture();
    const entry=f.apply({type:'board.patch',data:{fields:[{path:['teams','t1','location'],expected:'unassigned',value:'loc_gate'}]}});await f.refresh();
    assert.deepEqual(entry.details.boardFields,[{path:['teams','t1','location'],before:'unassigned',after:'loc_gate'}]);
    assert.equal(f.h.el('location-t1').value,'loc_gate');assert.equal(f.h.el('location-t1').parentElement.dataset.sharedEditor,'Alex');
    assert.equal(f.h.el('t1').dataset.sharedEditor,'Alex');assert.match(f.h.el('shared-change-status').textContent,/Alex updated unit ONE/);
});

test('remote dispatch changes highlight the response and the affected unit; its own next action is not echoed',async()=>{
    const f=await sharedFixture();
    f.apply({type:'call.assign',callId:'collab_call',data:{teamId:'t1'}});await f.refresh();
    assert.equal(f.row.querySelector('.response-cell').dataset.sharedEditor,'Alex');assert.equal(f.h.el('status-t1').parentElement.dataset.sharedEditor,'Alex');
    await f.row.querySelector('[data-row-response]').fire('click').done;await until(()=>f.event.calls[0].stage==='onscene');await settle();
    assert.equal(f.row.querySelector('.response-cell').dataset.sharedEditor,undefined);
});
