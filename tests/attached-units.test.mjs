import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { Store, publicUser } from '../server/store.mjs';
import { harness } from './row-harness.mjs';
const require = createRequire(import.meta.url);
const C = require('../dispatch-core.js'), W = require('../wheelchair-model.js');
const { Engine, boardChanges } = require('../sync-engine.js');
const { MemoryStore } = require('../offline-store.js');
const board = () => ({ teams: ['t1','t2','t3'].map((id,i) => ({ id, name: i === 2 ? 'SUPERVISOR' : id.toUpperCase(), status: 'roaming', statusSince: 1000, zone: 'field-zone', location: 'unassigned', mealBreak: null })), locations: [{id:'loc_gate',name:'Gate A'}], notes:'' });
function fixture() {
    let event = C.createEvent({name:'Attached units',date:'2026-12-06'},board(),{id:'attached_event',now:1000}), now = 1000;
    const op = (type,data={},callId='attached_call') => { event = C.applyOperation(event,{type,callId,data},{now:++now,actor:'Dispatcher',role:'dispatcher',newId:randomUUID()}).event; return event; };
    op('call.create',{teamId:'t1'});
    return {op,get event(){return event},call:()=>event.calls[0],group:()=>C.assigned(event.calls[0])};
}

test('multiple units share response stages while preserving their own posting locations', () => {
    const f = fixture(); f.op('call.progress',{teamId:'t1',stage:'onscene'});
    const posts = C.clone(f.event.board); posts.teams[1].location='loc_gate'; f.op('board.replace',posts);
    f.op('call.assign',{attachToTeamId:'t1',teamIds:['t2','t3']});
    assert.equal(f.group().length,3);
    assert.ok(f.group().every(a=>a.stage==='onscene'));
    assert.ok(f.group().slice(1).every(a=>a.attachedToTeamId==='t1'));
    assert.deepEqual(f.event.board.teams.map(t=>t.location),['unassigned','loc_gate','unassigned']);
    const moved = C.clone(f.event.board); moved.teams[0].location='loc_gate';
    f.op('board.replace',moved);
    assert.deepEqual(f.event.board.teams.map(t=>t.location),['loc_gate','loc_gate','unassigned']);
    const restored = C.normalizeEvent(C.validateBackup({schemaVersion:1,events:[f.event]}).events[0]);
    assert.deepEqual(restored.board.teams.map(t=>t.location),['loc_gate','loc_gate','unassigned']);
    assert.equal(C.responseGroup(restored.calls[0],'t3').length,3);
    f.op('call.progress',{teamId:'t3',stage:'transporting',transportMode:'walking'});
    assert.ok(f.group().every(a=>a.stage==='transporting'&&a.transportMode==='walking'));
    assert.ok(f.event.board.teams.every(t=>t.status==='transporting'));
    f.op('call.correctStage',{teamId:'t2',stage:'onscene',reason:'Radio correction'});
    assert.ok(f.group().every(a=>a.stage==='onscene'));
    f.op('call.release',{teamId:'t2'});
    assert.equal(f.group().length,0);
    assert.ok(f.event.board.teams.every(t=>t.status==='roaming'));
    assert.equal(f.call().timestamps.closed,null);
});

test('detaching one unit preserves the original response and other attached units', () => {
    const f = fixture(); f.op('call.assign',{attachToTeamId:'t1',teamIds:['t2','t3']});
    f.op('call.release',{teamId:'t2',detachOnly:true});
    assert.deepEqual(f.group().map(a=>a.teamId),['t1','t3']);
    assert.equal(f.event.board.teams[1].status,'roaming');
    const moved = C.clone(f.event.board); moved.teams[0].location='loc_gate';f.op('board.replace',moved);
    assert.equal(f.event.board.teams[2].location,'unassigned');
    assert.equal(f.event.board.teams[1].location,'unassigned');
    assert.throws(()=>f.op('call.release',{teamId:'t1',detachOnly:true}),/Only an attached/);
});

test('busy units, invalid attachments and viewer writes are rejected while independent posting moves remain valid', () => {
    const f = fixture(); f.op('call.create',{teamId:'t3'},'another_call');
    const before=C.clone(f.event);
    assert.throws(()=>f.op('call.assign',{attachToTeamId:'t1',teamIds:['t2','t3']}),/available units/);
    assert.deepEqual(f.event,before);
    f.op('call.assign',{attachToTeamId:'t1',teamId:'t2'});
    assert.throws(()=>f.op('call.create',{teamId:'t2'},'third_call'),/attached to another/);
    const moved=C.clone(f.event.board);moved.teams[0].location='loc_gate';moved.teams[1].zone='clinic-zone';
    f.op('board.replace',moved);
    assert.equal(f.event.board.teams[0].location,'loc_gate');
    assert.equal(f.event.board.teams[0].zone,'field-zone');
    assert.equal(f.event.board.teams[1].zone,'clinic-zone');
    const bad=C.clone(f.event);bad.calls[0].assignments[1].attachedToTeamId='missing';
    assert.throws(()=>C.validateBackup({schemaVersion:1,events:[bad]}),/no active original/);
    assert.throws(()=>C.applyOperation(f.event,{type:'call.assign',callId:'attached_call',data:{attachToTeamId:'t1',teamId:'t3'}},{now:2000,actor:'Viewer',role:'viewer'}),/view-only/);
});

test('a response group shares one transported wheelchair and clearing through a follower returns it once', () => {
    const f=fixture();f.op('wheelchair.setup',{clinic:0,table:1});
    f.op('call.progress',{teamId:'t1',stage:'onscene'});
    f.op('call.progress',{teamId:'t1',stage:'transporting',transportMode:'wheelchair',wheelchairSource:'table'});
    f.op('call.assign',{attachToTeamId:'t1',teamIds:['t2','t3']});
    assert.ok(f.group().every(a=>a.transportMode==='wheelchair'));
    assert.deepEqual(W.counts(f.event.wheelchairInventory),{clinic:0,table:0,busy:1,total:1});
    f.op('call.progress',{teamId:'t3',stage:'arrived'});
    const clear={type:'call.release',callId:'attached_call',data:{teamId:'t2',wheelchairDisposition:'clinic'}};
    assert.equal(C.affectsWheelchairs(f.event,clear),true);
    f.op(clear.type,clear.data);
    assert.equal(f.group().length,0);
    assert.deepEqual(W.counts(f.event.wheelchairInventory),{clinic:1,table:0,busy:0,total:1});
});

test('offline attachment and movement survive reload and reconcile with a newer response stage', async t => {
    const server=new Store(':memory:');t.after(()=>server.close());
    const account=await server.bootstrap('attached-manager','Synthetic-password-123');server.run('UPDATE users SET must_change_password=0 WHERE id=?',account.id);
    const user=publicUser(server.user(account.id));
    let snapshot=server.createEvent(user.id,{requestId:randomUUID(),meta:{name:'Attached offline',date:'2026-12-06'},board:board()});
    const apply=operation=>{snapshot=server.action(user.id,snapshot.event.id,{requestId:randomUUID(),revision:snapshot.event.revision,operation});};
    apply({type:'call.create',callId:'offline_group_call',data:{teamId:'t1'}});
    let online=false;const storage=new MemoryStore();
    const api=async(_path,request)=>{if(!online)throw Error('Offline');return server.action(user.id,snapshot.event.id,JSON.parse(request.body));};
    const first=new Engine({store:storage,user,eventId:snapshot.event.id,api});await first.open(snapshot);
    await first.enqueue({type:'call.assign',callId:'offline_group_call',data:{attachToTeamId:'t1',teamIds:['t2','t3']}});await first.sync();
    const moved=C.clone(snapshot.event.board);moved.teams[0].location='loc_gate';
    await first.enqueue({type:'board.patch',data:{fields:boardChanges(snapshot.event.board,moved)}});
    const next=new Engine({store:storage,user,eventId:snapshot.event.id,api});await next.open();
    apply({type:'call.progress',callId:'offline_group_call',data:{teamId:'t1',stage:'onscene'}});
    online=true;await next.sync();
    assert.equal(next.state.queue.length,0);
    const final=server.snapshot(snapshot.event.id,user.id).event;
    assert.equal(C.assigned(final.calls[0]).length,3);
    assert.ok(final.board.teams.every(team=>team.status==='onscene'));
    assert.deepEqual(final.board.teams.map(team=>team.location),['loc_gate','unassigned','unassigned']);
    assert.equal(final.calls[0].resourceTasks.length,0);
});

test('the plus button attaches selected teams, leaves Resources for equipment, and preserves call columns', async () => {
    const h=await harness();h.el('newTeamInput').value='SUPERVISOR';await h.el('team-form').fire('submit').done;
    const event=()=>h.training.events[0], callId=event().calls[0].id, supervisor=event().board.teams.find(t=>t.name==='SUPERVISOR');
    const posts=event().board.teams.map(t=>({id:t.id,zone:t.zone,location:t.location}));
    const row=h.document.querySelector(`.dispatch-call-row[data-call-id="${callId}"]`);
    assert.equal(row.querySelectorAll('th,td').length,11);
    await h.click(`[data-call-id="${callId}"] [data-row-attach]`);
    await h.click('[data-attach-team="t_training_2"]');
    await h.click(`[data-call-id="${callId}"] [data-row-attach]`);
    await h.click(`[data-attach-team="${supervisor.id}"]`);
    const group=()=>C.assigned(event().calls[0]);
    assert.equal(group().length,3);assert.ok(group().every(a=>a.stage==='onscene'));
    assert.deepEqual(event().board.teams.map(t=>({id:t.id,zone:t.zone,location:t.location})),posts);
    assert.equal(event().calls[0].resourceTasks.length,0);
    const resource=h.document.querySelector(`.call-resource-row[data-call-id="${callId}"] [data-resource-needed]`);
    for(const label of ['Additional unit','Supervisor'])assert.equal(resource.querySelectorAll('option').some(option=>option.value===label),false);
    h.run("moveTeam('t_training_2','venue-2-grove')");
    for(const a of group())assert.equal(event().board.teams.find(t=>t.id===a.teamId).location,a.teamId==='t_training_2'?'venue-2-grove':posts.find(t=>t.id===a.teamId).location);
    await h.click(`[data-call-id="${callId}"] [data-row-response]`);
    assert.ok(group().every(a=>a.stage==='transporting'));
    await h.click(`[data-call-id="${callId}"] [data-row-response]`);
    for(const a of group())assert.equal(event().board.teams.find(t=>t.id===a.teamId).zone,'clinic-zone');
    await h.click(`[data-call-id="${callId}"] [data-row-response]`);
    assert.equal(group().length,0);
    assert.equal(h.document.querySelector(`.dispatch-call-row[data-call-id="${callId}"]`),row);
});

test('a team attached after clinic arrival joins the original unit at Main Medical', async () => {
    const h=await harness(), event=()=>h.training.events[0], id=event().calls[0].id;
    const other=structuredClone(event().board.teams[2]);
    const response=()=>h.click(`[data-call-id="${id}"] [data-row-response]`);
    await response();await response();
    assert.equal(event().board.teams[0].zone,'clinic-zone');
    assert.equal(event().board.teams[1].zone,'field-zone');
    await h.click(`[data-call-id="${id}"] [data-row-attach]`);
    await h.click('[data-attach-team="t_training_2"]');
    assert.equal(event().board.teams[1].zone,'clinic-zone');
    assert.ok(C.assigned(event().calls[0]).every(a=>a.stage==='arrived'));
    assert.deepEqual(event().board.teams[2],other);
    await h.click(`[data-call-id="${id}"] [data-row-detach]`);
    assert.equal(event().board.teams[1].zone,'clinic-zone');
    assert.equal(event().board.teams[1].status,'roaming');
});

test('external transport arrival keeps each attached team at its own post', async () => {
    const h=await harness(), event=()=>h.training.events[0], id=event().calls[0].id;
    const posts=event().board.teams.map(t=>({zone:t.zone,location:t.location}));
    await h.click(`[data-call-id="${id}"] [data-row-ems]`);
    await h.click(`[data-call-id="${id}"] [data-row-more]`);
    const destination=h.document.querySelector(`.call-ems-row[data-call-id="${id}"] [data-call-field="ems.destination"]`);
    destination.value='Receiving hospital';await destination.fire('change').done;
    await h.click(`[data-call-id="${id}"] [data-row-attach]`);
    await h.click('[data-attach-team="t_training_2"]');
    await h.click(`[data-call-id="${id}"] [data-row-response]`);
    await h.click(`[data-call-id="${id}"] [data-row-response]`);
    assert.ok(C.assigned(event().calls[0]).every(a=>a.stage==='arrived'));
    assert.deepEqual(event().board.teams.map(t=>({zone:t.zone,location:t.location})),posts);
});
