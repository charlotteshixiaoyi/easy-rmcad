import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {harness} from './row-harness.mjs';
const event=h=>h.training.events[0];
const row=(h,id)=>h.document.querySelector('tr.dispatch-call-row[data-call-id="'+id+'"]');
const panel=(h,id,kind)=>h.document.querySelector('tr.call-'+kind+'-row[data-call-id="'+id+'"]');
const change=async(n,v)=>{n.value=v;await n.fire('change').done;};
async function fresh(h){await h.click('#new-call');return event(h).calls.at(-1).id;}
async function dispatch(h,id){await change(row(h,id).querySelector('[data-unit-select]'),'t_training_2');}
async function advance(h,id){await row(h,id).querySelector('[data-row-response]').fire('click').done;}
async function clinic(h,id){await dispatch(h,id);for(let i=0;i<4;i++)await advance(h,id);}
async function resources(h,id){const p=panel(h,id,'resource');if(p.hidden)await row(h,id).querySelector('[data-row-resources]').fire('click').done;return p;}
test('dropdown values have no duplicate text and full native option labels remain available',async()=>{
 const h=await harness(),id=await fresh(h),r=row(h,id);assert.equal(r.querySelector('[data-selected-label]'),null);assert.equal(r.querySelector('.selection-value'),null);
 await change(r.querySelector('[data-call-field="reporter"]'),'Law Enforcement');await change(r.querySelector('[data-call-field="nature"]'),'Chest Pain / SOB');await change(r.querySelector('[data-outcome-select]'),'Transported to Main Medical');
 for(const [selector,value] of [['[data-call-field="reporter"]','Law Enforcement'],['[data-call-field="nature"]','Chest Pain / SOB'],['[data-outcome-select]','Transported to Main Medical']]){const s=r.querySelector(selector);assert.equal(s.value,value);assert.equal(s.querySelectorAll('option').find(o=>o.value===value).textContent,value);}
 assert.equal(r.querySelector('.response-inline').querySelector('[data-row-response]'),r.querySelector('[data-row-response]'));
});
test('clinic care is a patient status and clearing the unit releases its assignment only',async()=>{
 const h=await harness(),id=await fresh(h);await clinic(h,id);const c=event(h).calls.at(-1),r=row(h,id),team=event(h).board.teams[1];
 assert.equal(c.stage,'arrived');assert.equal(c.timestamps.closed,null);assert.ok(c.assignments[0].releasedAt);assert.equal(team.status,'roaming');assert.equal(team.zone,'clinic-zone');
 assert.equal(r.querySelector('.row-stage').textContent,'In clinic care');assert.equal(r.querySelector('.response-status').dataset.teamColor,'blue');assert.equal(r.querySelector('.primary-team-identifier').dataset.teamColor,'green');assert.equal(r.querySelector('.row-elapsed').hidden,true);assert.equal(r.querySelector('[data-row-response]').hidden,true);
 await r.querySelector('[data-row-more]').fire('click').done;await panel(h,id,'extra').querySelector('[data-row-tool="print"]').fire('click').done;assert.match(h.el('dispatch-print-sheet').textContent,/In clinic care/);
});
test('clinic visibility changes neither calls, tasks, unit workload, nor audit records',async()=>{
 const h=await harness(),id=await fresh(h);await clinic(h,id);const p=await resources(h,id);await change(p.querySelector('[data-resource-needed]'),'Wheelchair');await change(p.querySelector('[data-resource-team]'),'t_training_1');await p.querySelector('form').fire('submit').done;
 const other=await fresh(h),before=h.data.get('ems-dispatch-training-workspace-v1');const toggle=h.el('show-clinic-patients');toggle.checked=false;await toggle.fire('change').done;
 assert.equal(row(h,id).hidden,true);assert.equal(p.hidden,true);assert.equal(row(h,other).hidden,false);assert.equal(h.data.get('ems-dispatch-training-workspace-v1'),before);assert.equal(event(h).board.teams[0].status,'onscene');
 toggle.checked=true;await toggle.fire('change').done;assert.equal(row(h,id).hidden,false);assert.equal(p.hidden,false);assert.equal(h.data.get('ems-dispatch-training-workspace-v1'),before);
});
test('clinic visibility and derived clinic status survive loading the saved frontend workspace',async()=>{
 const h=await harness(),id=await fresh(h);await clinic(h,id);h.el('show-clinic-patients').checked=false;await h.el('show-clinic-patients').fire('change').done;
 const reloaded=await harness(undefined,{storage:[...h.data]});assert.equal(reloaded.el('show-clinic-patients').checked,false);assert.ok(!row(reloaded,id)||row(reloaded,id).hidden);
 reloaded.el('show-clinic-patients').checked=true;await reloaded.el('show-clinic-patients').fire('change').done;assert.equal(row(reloaded,id).querySelector('.row-stage').textContent,'In clinic care');assert.equal(event(reloaded).board.teams[1].status,'roaming');
});
test('clearing without Main Medical transport never marks the patient in clinic care',async()=>{
 const h=await harness(),id=await fresh(h);await dispatch(h,id);await advance(h,id);h.run("updateStatus('t_training_2','roaming')");assert.equal(row(h,id).querySelector('.row-stage').textContent,'Unassigned');
 const other=await fresh(h);await dispatch(h,other);await row(h,other).querySelector('[data-row-ems]').fire('click').done;await row(h,other).querySelector('[data-row-more]').fire('click').done;await change(panel(h,other,'extra').querySelector('[data-call-field="ems.destination"]'),'Receiving hospital');for(let i=0;i<4;i++)await advance(h,other);assert.equal(row(h,other).querySelector('.row-stage').textContent,'Unassigned');
 h.el('show-clinic-patients').checked=false;await h.el('show-clinic-patients').fire('change').done;assert.equal(row(h,id).hidden,false);assert.equal(row(h,other).hidden,false);
});
test('closing and reopening a clinic call does not restore the old clinic state',async()=>{
 const h=await harness(),id=await fresh(h);await clinic(h,id);await row(h,id).querySelector('[data-row-close]').fire('click').done;await h.click('[data-call-filter="closed"]');assert.equal(row(h,id).querySelector('.row-stage').textContent,'Closed');
 await row(h,id).querySelector('[data-row-close]').fire('click').done;await h.submit('call-action-form',{reason:'New assessment'});assert.equal(row(h,id).querySelector('.row-stage').textContent,'Pending');assert.equal(event(h).calls.at(-1).stage,'pending');
});
test('Resources controls are ordered resource, unit, assign and custom requests remain functional',async()=>{
 const h=await harness(),id=await fresh(h),p=await resources(h,id);assert.equal(p.querySelector('h3'),null);const controls=p.querySelector('form').querySelectorAll('select,button');assert.equal(controls[0].dataset.resourceNeeded,'');assert.equal(controls[1].dataset.resourceTeam,'');assert.equal(controls[2].textContent,'Assign unit');
 await change(controls[0],'__other__');p.querySelector('[data-other-resource]').value='Transport chair';await change(controls[1],'t_training_2');await p.querySelector('form').fire('submit').done;
 assert.equal(p.querySelector('.resource-task-needed').textContent,'Transport chair');assert.equal(p.querySelector('.resource-task-team').textContent,'TRAIN-2');assert.equal(p.querySelector('[data-task-complete]').textContent,'Complete task');await p.querySelector('[data-task-complete]').fire('click').done;assert.equal(event(h).board.teams[1].status,'roaming');
});
test('911 activation stays in place and EMS fields have no example guidance',async()=>{
 const h=await harness(),id=await fresh(h),r=row(h,id);assert.equal(r.querySelector('[data-row-ems]').textContent,'911');await r.querySelector('[data-row-ems]').fire('click').done;assert.ok(event(h).calls.at(-1).timestamps.emsRequested);assert.ok(!h.el('workspace-dialog').open);assert.equal(panel(h,id,'extra').hidden,true);assert.equal(r.querySelector('.ems-activation-status').textContent,'911 ✓');
 await r.querySelector('[data-row-more]').fire('click').done;const p=panel(h,id,'extra');assert.equal(p.querySelector('.ems-inline-fields').querySelectorAll('label').length,3);assert.equal(p.querySelector('[data-call-field="ems.unitIdentifier"]').getAttribute('placeholder'),null);assert.equal(p.querySelector('h3'),null);
});
test('posting changes and renamed custom locations update resource options and other location displays',async()=>{
 const h=await harness(),id=await fresh(h),p=await resources(h,id),select=p.querySelector('[data-resource-team]');h.run("setView('venue');selectVenueTeam('t_training_2')");await change(h.el('location-t_training_2'),'venue-1-grove');
 assert.equal(select.querySelector('[value="t_training_2"]').textContent,'🟢 TRAIN-2: 1st floor Grove');assert.equal(h.el('venue-selected-post').textContent,'1st floor Grove');assert.equal(h.document.querySelector('[data-move-team="t_training_2"] .venue-unit-post').textContent,'1st floor Grove');
 await h.click('[data-event-tool="edit"]');await h.submit('event-form',{venueName:'Other venue'});h.el('newLocationInput').value='Gate A';await h.el('location-form').fire('submit').done;const post=event(h).board.locations.at(-1);await change(h.el('location-t_training_2'),post.id);assert.equal(select.querySelector('[value="t_training_2"]').textContent,'🟢 TRAIN-2: Gate A');
 h.run("renameLocation('"+post.id+"','East gate')");assert.equal(select.querySelector('[value="t_training_2"]').textContent,'🟢 TRAIN-2: East gate');assert.match(h.el('t_training_2').title,/East gate/);
});
test('fullscreen without a map shows the dispatch board and preserves data and call rows',async()=>{
 const h=await harness(),id=await fresh(h);await h.click('[data-event-tool="edit"]');await h.submit('event-form',{venueName:'Other venue'});const before=event(h),r=row(h,id);await h.el('dispatch-mode-toggle').fire('click').done;
 assert.equal(h.run('dispatchModeActive'),true);assert.equal(h.run('activeView'),'dispatch');assert.equal(h.el('dispatch-panel').hidden,false);assert.equal(h.el('venue-panel').hidden,true);assert.ok(h.document.body.classList.contains('is-board-dispatch-mode'));assert.equal(h.el('call-dock').parentElement.className,'workspace-shell');assert.equal(row(h,id),r);assert.deepEqual(event(h),before);
 await h.el('dispatch-mode-toggle').fire('click').done;assert.equal(h.run('dispatchModeActive'),false);assert.equal(row(h,id),r);assert.deepEqual(event(h),before);
 await h.click('[data-event-tool="edit"]');await h.submit('event-form',{venueName:'Bill Graham Civic Auditorium'});await h.el('dispatch-mode-toggle').fire('click').done;assert.equal(h.el('call-dock').parentElement.id,'venue-content');assert.equal(h.document.body.classList.contains('is-board-dispatch-mode'),false);
});
test('compact row sizing, distinct expanded panels, and the taller map have scoped frontend styles',()=>{
 const css=fs.readFileSync(new URL('../workspace.css',import.meta.url),'utf8'),compact=css.slice(css.indexOf('/* Compact call entry'));
 assert.match(compact,/\.dispatch-call-row \{ height: 38px/);assert.match(compact,/textarea\.long-text[^}]*min-height: 30px; height: 30px/);assert.match(compact,/\.response-inline[^}]*flex-flow: row nowrap/);assert.match(compact,/\.resource-task \{[^}]*border: 0/);assert.match(compact,/\.ems-inline-fields \{ display: flex/);assert.match(compact,/not\(\.is-dispatch-mode\) \.venue-layout \{ height: clamp\(640px/);assert.match(compact,/call-extra-row[^}]*background: color-mix/);
 const fixed=[...compact.matchAll(/\.call-(?:id|age|sex|unit|response|actions)-col \{ width: (\d+)px; \}/g)].map(m=>+m[1]);const flexible=[...compact.matchAll(/\.call-(?:reporter|location|info|nature|outcome)-col \{ width: calc\((\d+)% - ([\d.]+)px\); \}/g)].map(m=>[+m[1],+m[2]]);assert.equal(fixed.length,6);assert.equal(flexible.length,5);assert.equal(flexible.reduce((n,v)=>n+v[0],0),100);assert.ok(Math.abs(fixed.reduce((n,v)=>n+v,0)-flexible.reduce((n,v)=>n+v[1],0))<.001);
});
