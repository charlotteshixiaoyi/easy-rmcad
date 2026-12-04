const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, webcrypto } = require('node:crypto');
const W = require('../wheelchair-model.js');
const C = require('../dispatch-core.js');
function fixture(configure = true) {
    let event = C.createEvent({name:'Test show',date:'2026-12-04',venueName:'Bill Graham Civic Auditorium'}, {teams:['a','b','c'].map(id=>({id:'t_'+id,name:id.toUpperCase(),status:'roaming',location:'venue-1-polk',statusSince:Date.now()-60000,mealBreak:null})),locations:[],notes:''}, {id:'show_1',now:Date.now()-60000});
    const op = (type, data = {}, callId, extra = {}) => {
        const result = C.applyOperation(event,{type,data,callId,...extra},{now:event.updatedAt+100,actor:'Tester',role:'supervisor',newId:randomUUID()}); event=result.event; return result;
    };
    if(configure)op('wheelchair.setup',{clinic:2,table:2});
    const call = (id='call_101',teamId='t_a') => {op('call.create',{location:'Grove',reporter:'Security',nature:'General Illness',patient:{age:'',sex:'Unknown',chiefComplaint:'Sample'},teamId},id);op('call.progress',{stage:'onscene',teamId},id);return id;};
    return {op,call,get event(){return event},get inventory(){return event.wheelchairInventory},counts:()=>W.counts(event.wheelchairInventory)};
}
test('new shows have zero chairs and independent inventory',()=>{
    const a=fixture(false),b=fixture(false);assert.equal(a.counts().total,0);
    a.op('wheelchair.setup',{clinic:1,table:2});assert.equal(a.counts().total,3);assert.equal(b.counts().total,0);
});
test('cancelling frees every attached chair, preserves physical return tracking, and permits either return location',()=>{
    for(const location of ['clinic','table']){
        const f=fixture(),id=f.call(); f.op('wheelchair.attach',{callId:id,teamId:'t_a',source:'table'});
        f.op('call.cancel',{resolution:'Cancelled by reporting party'},id);
        assert.equal(f.counts().busy,0);assert.equal(W.exceptions(f.inventory).pending,1);assert.equal(f.counts().clinic,2);assert.equal(f.counts().table,1);
        const c=f.inventory.chairs.find(c=>c.status==='needs-return');assert.equal(c.callId,null);
        f.op('wheelchair.return',{chairId:c.id,location,expectedVersion:c.version});
        assert.equal(W.exceptions(f.inventory).pending,0);assert.equal(f.counts().clinic+f.counts().table,4);
    }
});
test('closing releases chairs and reopening never silently reclaims one',()=>{
    const f=fixture(),id=f.call();f.op('wheelchair.attach',{callId:id,teamId:'t_a',source:'table'});
    f.op('call.close',{resolution:'Discharged (Self)'},id);assert.equal(W.exceptions(f.inventory).pending,1);
    f.op('call.reopen',{reason:'Review'},id);assert.equal(W.allForCall(f.inventory,id).length,0);
});
test('a resource delivery and transport reuse the same chair',()=>{
    const f=fixture(),id=f.call();f.op('call.resource.add',{resource:'Wheelchair',teamId:'t_b'},id,{taskId:'resource_1'});
    assert.equal(W.forCall(f.inventory,id).teamId,'t_b');
    f.op('call.progress',{stage:'transporting',teamId:'t_a',transportMode:'wheelchair'},id);
    assert.equal(W.forCall(f.inventory,id).teamId,'t_a');assert.equal(f.counts().busy,1);assert.equal(f.counts().table,1);
});
test('completing a wheelchair delivery preserves the occupied chair and hands it to the responding team',()=>{
    const f=fixture(),id=f.call();f.op('call.resource.add',{resource:'Wheelchair',teamId:'t_b'},id,{taskId:'resource_1'});
    f.op('call.resource.complete',{taskId:'resource_1'},id);
    assert.equal(f.counts().busy,1);assert.equal(W.forCall(f.inventory,id).teamId,'t_a');
});
test('arrival keeps chairs occupied and clearing the transporting team returns them at clinic',()=>{
    const f=fixture(),id=f.call();f.op('call.progress',{stage:'transporting',teamId:'t_a',transportMode:'wheelchair',wheelchairSource:'table'},id);
    f.op('call.progress',{stage:'arrived',teamId:'t_a'},id);assert.equal(f.counts().busy,1);assert.equal(f.counts().clinic,2);
    f.op('call.release',{teamId:'t_a'},id);assert.deepEqual(f.counts(),{clinic:3,table:1,busy:0,total:4});
});
test('early clearing can keep the chair with the patient, defer its return, or confirm either location',()=>{
    for(const disposition of ['patient','later','clinic','table']){
        const f=fixture(),id=f.call();f.op('wheelchair.attach',{callId:id,teamId:'t_a',source:'table'});
        f.op('call.release',{teamId:'t_a',wheelchairDisposition:disposition},id);
        if(disposition==='patient'){assert.equal(f.counts().busy,1);assert.equal(W.forCall(f.inventory,id).teamId,null);}
        if(disposition==='later'){assert.equal(f.counts().busy,0);assert.equal(W.exceptions(f.inventory).pending,1);}
        if(['clinic','table'].includes(disposition))assert.equal(f.counts().busy,0);
    }
});
test('handoff moves the team icon ownership and does not change inventory totals',()=>{
    const f=fixture(),id=f.call();f.op('wheelchair.attach',{callId:id,teamId:'t_a',source:'table'});
    const c=W.forCall(f.inventory,id),before=f.counts();f.op('wheelchair.handoff',{chairId:c.id,teamId:'t_b',expectedVersion:c.version});
    assert.equal(W.forCall(f.inventory,id).teamId,'t_b');assert.deepEqual(f.counts(),before);
});
test('returning at clinic on unit clear also finishes an outstanding wheelchair delivery',()=>{
    const f=fixture(),id=f.call();f.op('call.resource.add',{teamId:'t_b',resource:'Wheelchair'},id,{taskId:'chair_delivery'});
    f.op('call.progress',{stage:'transporting',teamId:'t_a',transportMode:'wheelchair'},id);
    f.op('call.progress',{stage:'arrived',teamId:'t_a'},id);f.op('call.release',{teamId:'t_a'},id);
    assert.equal(f.counts().busy,0);assert.equal(f.counts().clinic,3);
    assert.ok(f.event.calls.find(c=>c.id===id).resourceTasks.find(t=>t.id==='chair_delivery').completedAt);
    assert.equal(f.event.board.teams.find(t=>t.id==='t_b').status,'roaming');
});
test('additional chairs are explicit and all chairs carried by the transporting team arrive and clear',()=>{
    const f=fixture(),id=f.call();f.op('wheelchair.attach',{callId:id,teamId:'t_a',source:'table'});
    f.op('wheelchair.attach',{callId:id,teamId:'t_a',source:'table'});assert.equal(f.counts().busy,1);
    f.op('wheelchair.attach',{callId:id,teamId:'t_a',source:'table',additional:true});assert.equal(f.counts().busy,2);
    f.op('call.progress',{stage:'transporting',teamId:'t_a',transportMode:'wheelchair'},id);
    assert.equal(W.allForCall(f.inventory,id).filter(c=>c.location==='transport').length,2);
    f.op('call.progress',{stage:'arrived',teamId:'t_a'},id);f.op('call.release',{teamId:'t_a'},id);
    assert.deepEqual(f.counts(),{clinic:4,table:0,busy:0,total:4});
});
test('switching to walking or gurney releases the chair without losing its return location task',()=>{
    for(const mode of ['walking','gurney']){
        const f=fixture(),id=f.call();f.op('call.progress',{stage:'transporting',teamId:'t_a',transportMode:'wheelchair',wheelchairSource:'table'},id);
        f.op('wheelchair.transportMode',{callId:id,teamId:'t_a',transportMode:mode});
        assert.equal(f.counts().busy,0);assert.equal(W.exceptions(f.inventory).pending,1);assert.equal(f.event.calls[0].assignments[0].stage,'transporting');
    }
});
test('unavailable chairs are excluded until their physical restoration is confirmed',()=>{
    const f=fixture(),c=f.inventory.chairs[0];f.op('wheelchair.unavailable',{chairId:c.id,reason:'Broken',expectedVersion:c.version});
    assert.equal(f.counts().clinic,1);assert.equal(W.exceptions(f.inventory).unavailable,1);
    const unavailable=f.inventory.chairs.find(c=>c.status==='unavailable');f.op('wheelchair.restore',{chairId:unavailable.id,location:'table',expectedVersion:unavailable.version});
    assert.deepEqual(f.counts(),{clinic:1,table:3,busy:0,total:4});
});
test('duplicate requests and stale return buttons cannot allocate or return a chair twice',()=>{
    const f=fixture(),id=f.call(),extra={wheelchairRequestId:'same_request'};
    f.op('wheelchair.attach',{callId:id,teamId:'t_a',source:'table',additional:true},undefined,extra);
    f.op('wheelchair.attach',{callId:id,teamId:'t_a',source:'table',additional:true},undefined,extra);assert.equal(f.counts().busy,1);
    const c=W.forCall(f.inventory,id);f.op('wheelchair.return',{chairId:c.id,location:'table',expectedVersion:c.version});
    assert.throws(()=>f.op('wheelchair.return',{chairId:c.id,location:'clinic',expectedVersion:c.version}),/changed/);
});
test('inventory survives normalization and JSON backup and rejects negative or corrupt input',()=>{
    const f=fixture(),id=f.call();f.op('wheelchair.attach',{callId:id,teamId:'t_a',source:'table'});f.op('call.cancel',{resolution:'Cancelled'},id);
    const reloaded=C.normalizeEvent(JSON.parse(JSON.stringify(f.event)));assert.equal(W.exceptions(reloaded.wheelchairInventory).pending,1);
    assert.throws(()=>f.op('wheelchair.setup',{clinic:-1,table:1}),/Resolve/);
    assert.throws(()=>W.normalize({chairs:[{id:'same',status:'available',location:'scene'}]}),/confirmed location/);
});
test('closing a show still allows returning its released chairs during cleanup',()=>{
    const f=fixture(),id=f.call();f.op('wheelchair.attach',{callId:id,teamId:'t_a',source:'table'});f.op('call.cancel',{resolution:'Cancelled'},id);f.op('event.close');
    const c=f.inventory.chairs.find(c=>c.status==='needs-return');f.op('wheelchair.return',{chairId:c.id,location:'clinic',expectedVersion:c.version});assert.equal(W.exceptions(f.inventory).pending,0);
    assert.throws(()=>f.op('wheelchair.discharge',{}),/Reopen/);
});
test('viewer permissions and a cancelled call never permit a new chair assignment',()=>{
    const f=fixture(),id=f.call();assert.throws(()=>C.applyOperation(f.event,{type:'wheelchair.move',data:{source:'clinic',destination:'table'}},{now:Date.now(),actor:'Viewer',role:'viewer'}),/view-only/);
    f.op('call.cancel',{resolution:'Cancelled'},id);assert.throws(()=>f.op('wheelchair.attach',{callId:id,teamId:'t_a',source:'table'}),/open call/);
});
test('correcting a response back to on-scene does not invent a physical return',()=>{
    const f=fixture(),id=f.call();f.op('call.progress',{stage:'transporting',teamId:'t_a',transportMode:'wheelchair',wheelchairSource:'table'},id);
    f.op('call.progress',{stage:'arrived',teamId:'t_a'},id);
    f.op('call.correctStage',{stage:'onscene',teamId:'t_a',reason:'Correcting response record'},id);
    assert.equal(W.forCall(f.inventory,id).location,'clinic');assert.equal(f.counts().busy,1);assert.equal(f.counts().clinic,2);
});
test('a returned chair reused on another call completes the new delivery task only',()=>{
    const f=fixture(),id=f.call();f.op('call.resource.add',{teamId:'t_b',resource:'Wheelchair'},id,{taskId:'first_task'});
    f.op('call.cancel',{resolution:'Cancelled'},id);const pending=f.inventory.chairs.find(c=>c.status==='needs-return');
    f.op('wheelchair.return',{chairId:pending.id,location:'table',expectedVersion:pending.version});
    const other=f.call('call_102','t_c');f.op('call.resource.add',{teamId:'t_b',resource:'Wheelchair'},other,{taskId:'second_task'});
    const chair=W.forCall(f.inventory,other);f.op('wheelchair.return',{chairId:chair.id,location:'clinic',expectedVersion:chair.version});
    assert.ok(f.event.calls.find(c=>c.id===other).resourceTasks[0].completedAt);assert.equal(f.counts().busy,0);
});
