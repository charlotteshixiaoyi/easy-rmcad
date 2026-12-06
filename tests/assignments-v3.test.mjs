import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const C=createRequire(import.meta.url)('../dispatch-core.js');
function fixture(){
 let now=1800000000000,serial=0;
 let event=C.createEvent({name:'Assignment test',date:'2026-11-26'},{teams:['t1','t2'].map((id,i)=>({id,name:id.toUpperCase(),status:'roaming',zone:'field-zone',location:i?'venue-2-larkin':'venue-1-polk',statusSince:now,mealBreak:null})),locations:[],notes:'',venue:'bill-graham'},{id:'event1',now});
 const op=(type,data={},callId)=>{const result=C.applyOperation(event,{type,data,callId},{now:++now,actor:'dispatcher',role:'supervisor',newId:'record_'+(++serial)});event=result.event;return result;};
 op('wheelchair.setup',{clinic:2,table:2});
 const call=teamId=>{op('call.create',teamId?{teamId}:{});return event.calls.at(-1).id;};
 const progress=(id,teamId,stage)=>op('call.progress',{teamId,stage},id);
 const blue=(id,teamId)=>{for(const stage of ['onscene','transporting','arrived'])progress(id,teamId,stage);};
 return {op,call,progress,blue,get event(){return event;},get now(){return now;}};
}
test('dispatch and every response stage leave both map placement fields unchanged',()=>{
 const f=fixture(),positions=f.event.board.teams.map(t=>[t.id,t.zone,t.location]);
 const id=f.call('t1');assert.equal(f.event.board.teams[0].status,'dispatched');assert.equal(C.teamState(f.event,'t1').color,'red');
 f.progress(id,'t1','onscene');assert.equal(C.teamState(f.event,'t1').color,'red');
 f.progress(id,'t1','transporting');assert.equal(C.teamState(f.event,'t1').color,'amber');
 f.progress(id,'t1','arrived');assert.equal(C.teamState(f.event,'t1').color,'blue');
 f.op('call.close',{},id);assert.equal(C.teamState(f.event,'t1').color,'green');
 assert.deepEqual(f.event.board.teams.map(t=>[t.id,t.zone,t.location]),positions);
 assert.equal(Object.hasOwn(f.event.calls[0],'postId'),false);
});
test('an occupied team can be dispatched again and blue outranks its red assignments',()=>{
 const f=fixture(),first=f.call('t1');f.blue(first,'t1');const firstRecord=structuredClone(f.event.calls[0].assignments[0]);
 const second=f.call('t1');assert.equal(C.teamState(f.event,'t1').responseCount,2);assert.equal(C.teamState(f.event,'t1').color,'blue');
 assert.deepEqual(f.event.calls[0].assignments[0],firstRecord);
 f.op('call.close',{},first);assert.equal(C.teamState(f.event,'t1').color,'red');assert.equal(C.assigned(f.event.calls[1]).length,1);
 f.op('call.close',{},second);assert.equal(C.teamState(f.event,'t1').color,'green');
});
test('finishing only the red assignment leaves another blue assignment intact',()=>{
 const f=fixture(),first=f.call('t1');f.blue(first,'t1');const second=f.call('t1');
 f.op('call.close',{},second);assert.equal(C.teamState(f.event,'t1').color,'blue');assert.equal(C.assigned(f.event.calls[0]).length,1);
});
test('a resource task occupies its supporting team and completion releases only that task',()=>{
 const f=fixture(),id=f.call();f.op('call.resource.add',{teamId:'t2',resource:'Wheelchair'},id);
 const task=f.event.calls[0].resourceTasks[0];assert.equal(C.teamState(f.event,'t2').color,'yellow');assert.equal(task.completedAt,null);
 f.op('call.resource.complete',{taskId:task.id},id);assert.equal(C.teamState(f.event,'t2').color,'green');assert.ok(f.event.calls[0].resourceTasks[0].completedAt);
});
test('resource tasks can be given to blue or red teams without clearing their calls',()=>{
 const f=fixture(),first=f.call('t1');f.blue(first,'t1');const second=f.call();
 f.op('call.resource.add',{teamId:'t1',resource:'Custom response bag'},second);
 assert.equal(C.teamState(f.event,'t1').color,'blue');assert.equal(C.teamState(f.event,'t1').resourceCount,1);
 f.op('call.close',{},first);assert.equal(C.teamState(f.event,'t1').color,'yellow');
 const task=f.event.calls[1].resourceTasks[0];f.op('call.resource.complete',{taskId:task.id},second);assert.equal(C.teamState(f.event,'t1').color,'green');
 const third=f.call('t1');f.op('call.resource.add',{teamId:'t1',resource:'O2'},second);const next=f.event.calls[1].resourceTasks.at(-1);
 f.op('call.resource.complete',{taskId:next.id},second);assert.equal(C.teamState(f.event,'t1').color,'red');assert.equal(C.assigned(f.event.calls.find(c=>c.id===third)).length,1);
});
test('multiple resource tasks are independent and their records survive completion',()=>{
 const f=fixture(),id=f.call();f.op('call.resource.add',{teamId:'t1',resource:'Wheelchair'},id);f.op('call.resource.add',{teamId:'t1',resource:'AED'},id);
 const first=f.event.calls[0].resourceTasks[0];f.op('call.resource.complete',{taskId:first.id},id);assert.equal(C.teamState(f.event,'t1').color,'yellow');
 const second=f.event.calls[0].resourceTasks[1];f.op('call.resource.complete',{taskId:second.id},id);assert.equal(C.teamState(f.event,'t1').color,'green');assert.equal(f.event.calls[0].resourceTasks.length,2);
});
test('status timers use a resettable stage start and retain exact first times and history',()=>{
 const f=fixture(),id=f.call('t1');const initial=f.event.calls[0].assignments[0].stageSince;
 f.progress(id,'t1','onscene');const firstScene=f.event.calls[0].assignments[0].stageSince;assert.ok(firstScene>initial);
 f.op('call.assign',{teamId:'t2'},id);f.progress(id,'t2','onscene');assert.equal(f.event.calls[0].assignments[0].stageSince,firstScene);
 f.op('call.correctStage',{teamId:'t1',stage:'dispatched',reason:'Correction'},id);f.progress(id,'t1','onscene');
 const a=f.event.calls[0].assignments[0];assert.ok(a.stageSince>firstScene);assert.equal(a.timestamps.onscene,firstScene);assert.equal(a.history.length,4);
});
test('non-EMS transport uses Main Medical automatically and EMS fields require activation',()=>{
 const f=fixture(),id=f.call('t1');f.progress(id,'t1','onscene');f.op('call.progress',{teamId:'t1',stage:'transporting',treatmentLocation:'Not allowed without EMS'},id);
 assert.equal(C.effectiveDestination(f.event.calls[0]),'Main Medical');assert.equal(f.event.calls[0].ems,null);
 assert.throws(()=>f.op('call.patch',{fields:[{path:'ems.agency',expected:'',value:'Agency'}]},id),/Activate EMS/);
 f.op('call.ems',{destination:'Receiving center',agency:'City EMS',unitIdentifier:'Medic 4'},id);
 assert.deepEqual(f.event.calls[0].ems,{destination:'Receiving center',agency:'City EMS',unitIdentifier:'Medic 4'});
 assert.equal(C.effectiveDestination(f.event.calls[0]),'Receiving center');
});
test('outcome entry does not close a call or release any responder or resource task',()=>{
 const f=fixture(),id=f.call('t1');f.op('call.resource.add',{teamId:'t2',resource:'Gurney'},id);
 f.op('call.patch',{fields:[{path:'resolution',expected:'',value:'Discharged (Self)'}]},id);
 assert.equal(f.event.calls[0].stage,'dispatched');assert.equal(C.assigned(f.event.calls[0]).length,1);assert.equal(C.activeTasks(f.event.calls[0]).length,1);
});
test('overlapping assignments and tasks round-trip in backups',()=>{
 const f=fixture(),first=f.call('t1'),second=f.call('t1');f.op('call.resource.add',{teamId:'t1',resource:'Wheelchair'},second);
 assert.doesNotThrow(()=>C.validateBackup({schemaVersion:1,events:[f.event]}));
 const restored=C.normalizeEvent(f.event);assert.equal(C.workForTeam(restored,'t1').length,3);assert.equal(restored.calls[0].id,first);
});
