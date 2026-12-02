import test from 'node:test';
import assert from 'node:assert/strict';
import { harness } from './row-harness.mjs';
const event = h => h.training.events[0];
const row = (h,id) => h.document.querySelector('tr.dispatch-call-row[data-call-id="'+id+'"]');
const panel = (h,id,kind) => h.document.querySelector('tr.call-'+kind+'-row[data-call-id="'+id+'"]');
const change = async (el,value) => { el.value=value; await el.fire('change').done; };
async function fresh(h) { await h.click('#new-call'); return event(h).calls.at(-1).id; }
const dispatch = (h,id,team) => change(row(h,id).querySelector('[data-unit-select]'),team);
const advance = async (h,id) => { await row(h,id).querySelector('[data-row-response]').fire('click').done; };
async function resource(h,id,team,name) {
 await row(h,id).querySelector('[data-row-resources]').fire('click').done;
 const p=panel(h,id,'resource'); await change(p.querySelector('[data-resource-team]'),team);
 p.querySelector('[data-resource-needed]').value=name; await p.querySelector('form').fire('submit').done;
 return p;
}
test('nine main fields retain their order and rows retain normal and fullscreen placement',async()=>{
 const h=await harness(), id=await fresh(h), r=row(h,id);
 assert.deepEqual(h.document.querySelector('.dispatch-call-table thead').querySelectorAll('th').map(x=>x.textContent).slice(1,10),['Reporting party','Location','Unit','Response','Age','Sex','CC / Notes','Nature of call','Resolution']);
 assert.equal(r.querySelectorAll('time').length,0); assert.equal(r.querySelectorAll('[data-call-field="postId"]').length,0);
 h.run('setDispatchMode(true)'); assert.equal(h.el('call-dock').parentElement.id,'venue-content'); assert.equal(row(h,id),r);
 h.run('setDispatchMode(false)'); assert.ok(h.el('call-dock').parentElement.classList.contains('workspace-shell')); assert.equal(row(h,id),r);
});
test('response stages keep a first-team timer and only Main Medical arrival moves the marker',async()=>{
 const clock={now:1800000000000}, h=await harness(undefined,{clock}), id=await fresh(h);
 const positions=event(h).board.teams.map(t=>[t.id,t.zone,t.location]);
 await dispatch(h,id,'t_training_2'); clock.now=event(h).calls.at(-1).assignments[0].stageSince+272000; h.tick();
 const timer=row(h,id).querySelector('.row-elapsed'); assert.equal(timer.textContent,'04:32');
 await resource(h,id,'t_training_1','Wheelchair'); assert.equal(timer.dataset.teamId,'t_training_2');
 clock.now+=1000; await advance(h,id); assert.equal(timer.textContent,'00:00'); assert.equal(row(h,id).querySelector('.row-stage').textContent,'On scene');
 clock.now+=30000; await panel(h,id,'resource').querySelector('[data-task-complete]').fire('click').done; h.tick(); assert.equal(timer.textContent,'00:30');
 for(const stage of ['transporting','arrived']) { clock.now+=1000; await advance(h,id); assert.equal(event(h).calls.at(-1).assignments[0].stage,stage); assert.equal(timer.textContent,'00:00'); }
 positions[1][1]='clinic-zone'; assert.deepEqual(event(h).board.teams.map(t=>[t.id,t.zone,t.location]),positions); assert.equal(h.document.querySelectorAll('.call-map-pin').length,0);
});
test('all teams stay selectable, occupied dispatch adds work, and blue colors agree across the interface',async()=>{
 const h=await harness(), id=await fresh(h); await dispatch(h,id,'t_training_2'); for(let n=0;n<3;n++) await advance(h,id);
 const other=await fresh(h); await dispatch(h,other,'t_training_2');
 const r=row(h,other), option=r.querySelector('option[value="t_training_2"]'); assert.equal(option.disabled,false); assert.match(option.textContent,/🔵.*Main Medical.*2 active/);
 assert.equal(event(h).calls.find(c=>c.id===id).assignments[0].releasedAt,null);
 assert.equal(r.querySelectorAll('[data-unit-select] option').length,4);
 for(const node of [r.querySelector('.assigned-team-identifier'),r.querySelector('.response-status'),h.el('t_training_2'),h.el('status-t_training_2'),h.document.querySelector('[data-map-team="t_training_2"]')]) assert.equal(node.dataset.teamColor,'blue');
 await r.querySelector('[data-row-close]').fire('click').done; assert.equal(event(h).board.teams[1].status,'atclinic');
});
test('Resources is distinct from More and task completion only releases that task',async()=>{
 const h=await harness(), id=await fresh(h); await dispatch(h,id,'t_training_2');
 const other=await fresh(h); const p=await resource(h,other,'t_training_2','Wheelchair');
 assert.equal(panel(h,other,'extra').hidden,true); assert.equal(p.hidden,false);
 assert.equal(p.querySelectorAll('[data-resource-team] option').length,4); assert.match(p.querySelector('option[value="t_training_2"]').textContent,/🔴 TRAIN-2: 2nd floor Larkin/);
 await p.querySelector('[data-task-complete]').fire('click').done; assert.equal(event(h).board.teams[1].status,'dispatched'); assert.equal(event(h).calls.find(c=>c.id===id).assignments[0].releasedAt,null);
 await row(h,other).querySelector('[data-row-resources]').fire('click').done;
 await resource(h,other,'t_training_2','Gurney');
 for(let n=0;n<3;n++) await advance(h,id); assert.equal(event(h).board.teams[1].status,'atclinic');
 const buttons=p.querySelectorAll('[data-task-complete]').filter(b=>!b.hidden); await buttons[0].fire('click').done; assert.equal(event(h).board.teams[1].status,'atclinic');
 await row(h,id).querySelector('[data-row-close]').fire('click').done; assert.equal(event(h).board.teams[1].status,'roaming');
 await row(h,other).querySelector('[data-row-more]').fire('click').done;
 const more=panel(h,other,'extra'); assert.equal(more.querySelectorAll('[data-resource-team],[data-call-field="resolution"],[data-call-field="postId"]').length,0);
 assert.match(more.textContent,/Activity history.*Correct response status.*Print call record.*Cancel call/);
});
test('EMS details appear only after activation and outcome edits never close a call',async()=>{
 const h=await harness(), id=await fresh(h); await dispatch(h,id,'t_training_2');
 await row(h,id).querySelector('[data-row-more]').fire('click').done; const more=panel(h,id,'extra'); assert.equal(more.querySelector('[data-call-field="ems.destination"]'),null);
 await change(row(h,id).querySelector('[data-call-field="resolution"]'),'Discharged (Self)'); assert.equal(event(h).calls.at(-1).stage,'dispatched'); assert.equal(event(h).calls.at(-1).assignments[0].releasedAt,null);
 for(let n=0;n<3;n++) await advance(h,id); assert.equal(event(h).calls.at(-1).treatmentLocation,'Main Medical'); assert.equal(h.el('workspace-dialog').open,undefined);
 await row(h,id).querySelector('[data-row-ems]').fire('click').done; assert.ok(!h.el('workspace-dialog').open);
 const ems=panel(h,id,'ems');
 for (const [key,value] of Object.entries({destination:'City Medical',agency:'City Fire',unitIdentifier:'Engine 12'})) await change(ems.querySelector('[data-call-field="ems.'+key+'"]'),value);
 assert.equal(ems.querySelector('[data-call-field="ems.unitIdentifier"]').value,'Engine 12');
 await more.querySelector('[data-row-tool="print"]').fire('click').done;
 assert.match(h.el('dispatch-print-sheet').textContent,/City Fire.*Engine 12/); assert.match(h.el('dispatch-print-sheet').textContent,/Assignments and response history/); assert.match(h.el('dispatch-print-sheet').textContent,/\d{4}-\d{2}-\d{2}T/);
});
