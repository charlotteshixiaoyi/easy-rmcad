import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
const require=createRequire(import.meta.url),C=require('../dispatch-core.js'),F=require('../shared-fields.js');
const {Engine}=require('../sync-engine.js'),{MemoryStore}=require('../offline-store.js');
const now=Date.now(),user={id:'live_test_user',username:'Alex',role:'dispatcher'};
function apply(event,operation,actor='Alex'){return C.applyOperation(event,operation,{now:event.updatedAt+1,actor,role:'dispatcher',newId:randomUUID()}).event;}
function seed(){let event=C.createEvent({name:'Shared fields',date:'2026-12-03'},{teams:[],locations:[],notes:''},{id:'live_fields_event',now});return apply(event,{type:'call.create',callId:'live_fields_call',data:{location:'Gate',patient:{age:21,sex:'Female',chiefComplaint:'Initial note'},emsRequested:true,ems:{destination:'Hospital',agency:'County',unitIdentifier:'Engine 1'}}});}
function change(call,path,value,replace=false){const doc=F.open(call,path);try{F.edit(doc,path,value,{replace});return {type:'call.collaborate',callId:call.id,data:{fields:[{path,update:F.snapshot(doc)}]}};}finally{doc.destroy();}}

test('every free-text call and EMS field converges when two offline edits arrive in either order',()=>{
    for(const path of Object.keys(F.limits)){
        const original=seed(),call=original.calls[0],base=F.get(call,path);
        const a=change(call,path,'A '+base),b=change(call,path,base+' B');
        const ab=apply(apply(original,a),b,'Sam'),ba=apply(apply(original,b,'Sam'),a);
        assert.equal(F.get(ab.calls[0],path),F.get(ba.calls[0],path),path);assert.match(F.get(ab.calls[0],path),/A /);assert.match(F.get(ab.calls[0],path),/ B/);
        const doc=F.open(ab.calls[0],path);assert.equal(F.value(doc,path),F.get(ab.calls[0],path));doc.destroy();
    }
});
test('reporter, nature, sex and age converge to one valid value rather than concatenating entries',()=>{
    for(const [path,a,b] of [['reporter','Security','Self'],['nature','Seizure','Chest Pain'],['patient.sex','Male','Intersex'],['patient.age',23,24]]){
        const original=seed(),call=original.calls[0],first=change(call,path,a),second=change(call,path,b);
        const ab=apply(apply(original,first),second),ba=apply(apply(original,second),first);
        assert.equal(F.get(ab.calls[0],path),F.get(ba.calls[0],path));assert.ok([a,b].includes(F.get(ab.calls[0],path)));
    }
});
test('concurrent predefined outcomes choose one outcome; custom outcome text still supports shared typing',()=>{
    const original=seed(),call=original.calls[0],a=change(call,'resolution','Discharged (Self)',true),b=change(call,'resolution','Transferred to EMS',true);
    const ab=apply(apply(original,a),b),ba=apply(apply(original,b),a);assert.equal(ab.calls[0].resolution,ba.calls[0].resolution);assert.ok(['Discharged (Self)','Transferred to EMS'].includes(ab.calls[0].resolution));
});
test('whitespace survives typing and unrelated edits; older patch and Close controls update the shared document too',()=>{
    let event=seed();event=apply(event,change(event.calls[0],'patient.chiefComplaint','Line one\nLine two '));
    event=apply(event,{type:'call.patch',callId:event.calls[0].id,data:{fields:[{path:'patient.age',expected:21,value:22}]}});
    assert.equal(event.calls[0].patient.chiefComplaint,'Line one\nLine two ');
    event=apply(event,{type:'call.patch',callId:event.calls[0].id,data:{fields:[{path:'patient.chiefComplaint',expected:'Line one\nLine two ',value:'Revised legacy text'}]}});
    let doc=F.open(event.calls[0],'patient.chiefComplaint');assert.equal(F.value(doc,'patient.chiefComplaint'),'Revised legacy text');doc.destroy();
    event=apply(event,{type:'call.close',callId:event.calls[0].id,data:{resolution:'Discharged (Self)'}});doc=F.open(event.calls[0],'resolution');assert.equal(F.value(doc,'resolution'),'Discharged (Self)');doc.destroy();
    const backup=C.validateBackup({schemaVersion:1,events:[event],audit:{}});assert.equal(C.normalizeEvent(backup.events[0]).calls[0].patient.chiefComplaint,'Revised legacy text');
});
test('shared edits retain server validation, EMS activation and account restrictions',()=>{
    const original=seed(),call=original.calls[0];
    assert.throws(()=>apply(original,change(call,'patient.age',999)),/130/);
    assert.throws(()=>apply(original,change(call,'patient.sex','invalid')),/sex/);
    assert.throws(()=>C.applyOperation(original,change(call,'location','Other'),{now:now+20,actor:'viewer',role:'viewer'}),/view-only/);
    assert.throws(()=>apply(original,{type:'call.collaborate',callId:call.id,data:{fields:[{path:'patient.chiefComplaint',update:'not base64'}]}}),/Invalid/);
    const a=change(call,'patient.chiefComplaint','a'.repeat(400)),b=change(call,'patient.chiefComplaint','b'.repeat(400));assert.throws(()=>apply(apply(original,a),b),/500/);
    const noEMS=apply(C.createEvent({name:'No EMS',date:'2026-12-03'},{teams:[],locations:[],notes:''},{id:'no_ems_event',now}),{type:'call.create',callId:'no_ems_call',data:{}});
    assert.throws(()=>apply(noEMS,change(noEMS.calls[0],'ems.agency','County')),/Activate EMS/);
});
test('relative cursors follow shared insertions',()=>{
    const original=seed(),call=original.calls[0],doc=F.open(call,'patient.chiefComplaint'),position=F.position(doc,'patient.chiefComplaint',5);
    const event=apply(original,change(call,'patient.chiefComplaint','New '+call.patient.chiefComplaint));F.accept(doc,event.calls[0],'patient.chiefComplaint');assert.equal(F.resolvePosition(doc,'patient.chiefComplaint',position),9);doc.destroy();
});
test('unsent keystrokes coalesce durably; sent requests keep their exact body after a lost acknowledgement',async()=>{
    let event=seed(),audit=[],drop=true;const requests=[],store=new MemoryStore();
    const engine=new Engine({store,user,eventId:event.id,api:async(path,request)=>{const body=JSON.parse(request.body);requests.push(body);if(requests.length===1){const result=C.applyOperation(event,body.operation,{now:event.updatedAt+1,actor:user.username,role:user.role});event=result.event;audit.push({...result.audit,requestId:body.requestId});if(drop){drop=false;throw Error('Synthetic lost acknowledgement');}}return {event,audit};}});
    await engine.open({event,audit});const doc=F.open(event.calls[0],'patient.chiefComplaint');
    for(const value of ['One','One two','One two three']){F.edit(doc,'patient.chiefComplaint',value);await engine.enqueue({type:'call.collaborate',callId:event.calls[0].id,data:{fields:[{path:'patient.chiefComplaint',update:F.snapshot(doc)}]}});}
    assert.equal(engine.state.queue.length,1);assert.equal(engine.state.confirmed.calls[0].patient.chiefComplaint,'Initial note');
    await engine.sync();assert.equal(engine.state.queue.length,1);await engine.sync();assert.deepEqual(requests[0],requests[1]);assert.equal(event.calls[0].patient.chiefComplaint,'One two three');assert.equal(engine.state.queue.length,0);doc.destroy();
});
test('stream deltas acknowledge receipts and reject gaps for a full refresh',async()=>{
    const event=seed(),engine=new Engine({store:new MemoryStore(),user,eventId:event.id,api:async()=>{throw Error('Not connected')}});await engine.open({event,audit:[]});
    const next=apply(event,change(event.calls[0],'location','New gate'));
    assert.equal(await engine.acceptDelta({id:event.id,baseRevision:event.revision,revision:next.revision,calls:next.calls,meta:{updatedAt:next.updatedAt},audit:[]}),true);assert.equal(engine.state.confirmed.calls[0].location,'New gate');
    assert.equal(await engine.acceptDelta({id:event.id,baseRevision:next.revision+1,revision:next.revision+2,calls:[],meta:{},audit:[]}),false);assert.equal(engine.state.confirmed.revision,next.revision);
});

test('legacy field operations replay to the same shared state and retain subsequent shared typing',()=>{
    const original=seed(),editId=randomUUID(),operation={type:'call.patch',callId:original.calls[0].id,editId,data:{fields:[{path:'patient.chiefComplaint',expected:'Initial note',value:'Legacy edit'}]}};
    const first=apply(original,operation),second=apply(original,operation);assert.deepEqual(first.calls[0].sharedFields,second.calls[0].sharedFields);
    const followup=change(first.calls[0],'patient.chiefComplaint','Legacy edit continued');assert.equal(apply(second,followup).calls[0].patient.chiefComplaint,'Legacy edit continued');
});
test('upgrading an unsent draft preserves it and permits further shared typing before upload',async()=>{
    let event=seed(),audit=[];const storage=new MemoryStore(),key=user.id+':'+event.id,fieldKey=event.calls[0].id+':patient.chiefComplaint';
    await storage.mutate(key,()=>({key,userId:user.id,confirmed:event,audit,queue:[],drafts:{[fieldKey]:{expected:'Initial note',value:'Unsent legacy note',dirty:true}}}));
    const engine=new Engine({store:storage,user,eventId:event.id,collaborativeFields:true,api:async(path,request)=>{const body=JSON.parse(request.body),result=C.applyOperation(event,body.operation,{now:event.updatedAt+1,actor:user.username,role:user.role,newId:body.requestId,operationId:body.requestId});event=result.event;audit.push({...result.audit,requestId:body.requestId});return {event,audit};}});
    await engine.open();assert.equal(engine.state.drafts[fieldKey],undefined);const {project}=require('../sync-engine.js');
    const one=project(engine.state,user).event,two=project(engine.state,user).event;assert.deepEqual(one.calls[0].sharedFields,two.calls[0].sharedFields);
    assert.equal(one.calls[0].patient.chiefComplaint,'Unsent legacy note');await engine.enqueue(change(one.calls[0],'patient.chiefComplaint','Unsent legacy note continued'));await engine.sync();
    assert.equal(event.calls[0].patient.chiefComplaint,'Unsent legacy note continued');assert.equal(engine.state.queue.length,0);
});
test('an over-limit merge stays durable for review and a shortened edit can recover it',async()=>{
    const original=seed(),a=change(original.calls[0],'patient.chiefComplaint','a'.repeat(400)),b=change(original.calls[0],'patient.chiefComplaint','b'.repeat(400)),remote=apply(original,a);
    const engine=new Engine({store:new MemoryStore(),user,eventId:original.id,api:async()=>{throw Error('Synthetic offline')}});await engine.open({event:remote,audit:[]});await engine.enqueue(b);
    assert.equal(engine.state.queue[0].status,'conflict');assert.equal(engine.state.queue[0].operation.data.fields[0].update,b.data.fields[0].update);
    const doc=F.open(remote.calls[0],'patient.chiefComplaint');F.accept(doc,apply(original,b).calls[0],'patient.chiefComplaint');F.edit(doc,'patient.chiefComplaint','Short combined note');
    await engine.enqueue({type:'call.collaborate',callId:remote.calls[0].id,data:{fields:[{path:'patient.chiefComplaint',update:F.snapshot(doc)}]}});
    assert.equal(engine.state.queue.length,1);assert.equal(engine.state.queue[0].status,'pending');await engine.sync();doc.destroy();
});
