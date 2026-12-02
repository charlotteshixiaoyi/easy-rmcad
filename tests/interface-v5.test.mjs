import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {harness} from './row-harness.mjs';
const event=h=>h.training.events[0];
const row=(h,id)=>h.document.querySelector('tr.dispatch-call-row[data-call-id="'+id+'"]');
const panel=(h,id,kind)=>h.document.querySelector('tr.call-'+kind+'-row[data-call-id="'+id+'"]');
const change=async(n,v)=>{n.value=v;await n.fire('change').done;};
async function fresh(h){await h.click('#new-call');return event(h).calls.at(-1).id;}
async function dispatch(h,id,team='t_training_2'){await change(row(h,id).querySelector('[data-unit-select]'),team);}
async function advance(h,id){await row(h,id).querySelector('[data-row-response]').fire('click').done;}
async function more(h,id){const p=panel(h,id,'extra');if(p.hidden)await row(h,id).querySelector('[data-row-more]').fire('click').done;return p;}
test('only Main Medical arrival moves a responding team, and clearing keeps that position',async()=>{
 const h=await harness(),id=await fresh(h),before=event(h).board.teams[1];await dispatch(h,id);
 for(let i=0;i<2;i++){await advance(h,id);const t=event(h).board.teams[1];assert.equal(t.location,before.location);assert.equal(t.zone,before.zone);}
 await advance(h,id);assert.equal(event(h).board.teams[1].zone,'clinic-zone');
 assert.equal(h.document.querySelector('[data-map-team="t_training_2"]').closest('[data-venue-post]').dataset.venuePost,'clinic-zone');
 await advance(h,id);assert.equal(event(h).board.teams[1].zone,'clinic-zone');assert.equal(event(h).board.teams[1].status,'roaming');
});
test('EMS arrival at another destination preserves the current map placement',async()=>{
 const h=await harness(),id=await fresh(h),before=event(h).board.teams[1];await dispatch(h,id);await row(h,id).querySelector('[data-row-ems]').fire('click').done;
 const p=panel(h,id,'ems');await change(p.querySelector('[data-call-field="ems.destination"]'),'Receiving hospital');for(let i=0;i<3;i++)await advance(h,id);
 const t=event(h).board.teams[1];assert.equal(t.zone,before.zone);assert.equal(t.location,before.location);assert.equal(t.status,'transportarrived');
});
test('call number is a plain first-column label and never opens details',async()=>{
 const h=await harness(),id=await fresh(h),r=row(h,id),number=r.querySelector('.call-number');assert.equal(number.tagName,'span');assert.equal(number.closest('button'),null);assert.equal(number.getAttribute('tabindex'),null);
 assert.equal(h.document.querySelector('.dispatch-call-table thead th').textContent,'Call');assert.equal(r.querySelectorAll('th').length+r.querySelectorAll('td').length,11);
 await number.fire('click').done;assert.equal(panel(h,id,'extra').hidden,true);assert.ok(!h.el('workspace-dialog').open);
});
test('More stays compact and only Activity history opens a timestamp popup',async()=>{
 const h=await harness(),id=await fresh(h);await dispatch(h,id);const p=await more(h,id);assert.equal(p.querySelector('time'),null);assert.equal(p.querySelector('.row-history'),null);assert.ok(!h.el('workspace-dialog').open);
 await p.querySelector('[data-row-tool="history"]').fire('click').done;assert.ok(h.el('workspace-dialog').open);assert.equal(h.el('workspace-dialog').dataset.view,'call-history');
 assert.match(h.document.querySelector('.call-history-popup').textContent,/Assigned TRAIN-2/);assert.ok(h.document.querySelector('.call-history-popup time').getAttribute('datetime'));
 await h.document.querySelector('[data-close-dialog]').fire('click').done;assert.ok(!h.el('workspace-dialog').open);assert.equal(p.querySelector('time'),null);
});
test('Resources excludes this call responder and lists color, call sign, and current map place only',async()=>{
 const h=await harness(),id=await fresh(h);await dispatch(h,id);await row(h,id).querySelector('[data-row-resources]').fire('click').done;
 const select=panel(h,id,'resource').querySelector('[data-resource-team]');assert.equal(select.querySelector('[value="t_training_2"]'),null);
 assert.equal(select.querySelector('[value="t_training_1"]').textContent,'🔴 TRAIN-1: 1st floor Polk');assert.equal(select.querySelector('[value="t_training_3"]').textContent,'🔴 TRAIN-3: 1st floor Grove');
 h.run("moveTeam('t_training_1','venue-2-grove')");assert.equal(select.querySelector('[value="t_training_1"]').textContent,'🔴 TRAIN-1: 2nd floor Grove');
 const other=await fresh(h);await row(h,other).querySelector('[data-row-resources]').fire('click').done;assert.ok(panel(h,other,'resource').querySelector('[data-resource-team] [value="t_training_2"]'));
 const own=panel(h,id,'resource');select.value='t_training_2';await change(own.querySelector('[data-resource-needed]'),'Wheelchair');await own.querySelector('form').fire('submit').done;assert.equal(event(h).calls.find(c=>c.id===id).resourceTasks.length,0);
});
test('sidebar and selected-unit colors follow the same aggregate state after selection and filter rerenders',async()=>{
 const h=await harness(),id=await fresh(h);h.run("setView('venue');selectVenueTeam('t_training_1')");assert.equal(h.el('venue-selected-name').dataset.teamColor,'red');
 h.run("selectVenueTeam('t_training_2')");assert.equal(h.el('venue-selected-name').dataset.teamColor,'green');await dispatch(h,id);
 const check=color=>{for(const n of [row(h,id).querySelector('.primary-team-identifier'),h.el('t_training_2'),h.el('status-t_training_2'),h.document.querySelector('[data-move-team="t_training_2"]'),h.document.querySelector('[data-map-team="t_training_2"]'),h.el('venue-selected-name'),h.el('venue-selected-status'),h.el('venue-team-picker')])assert.equal(n.dataset.teamColor,color);};
 check('red');h.el('venue-search').value='TRAIN-2';await h.el('venue-search').fire('input').done;check('red');await advance(h,id);check('red');await advance(h,id);check('amber');await advance(h,id);check('blue');
});
test('compact rows reserve one line for actions and sidebar cards cannot shrink over their location text',()=>{
 const css=fs.readFileSync(new URL('../workspace.css',import.meta.url),'utf8');const desktop=css.slice(css.indexOf('/* Desktop call entry'));
 assert.match(desktop,/\.call-row-actions \{[^}]*flex-flow: row nowrap/);assert.match(desktop,/textarea\.long-text[^}]*min-height: 30px; height: 30px/);assert.match(desktop,/button\.venue-unit \{[^}]*flex: 0 0 auto[^}]*height: auto/);assert.match(desktop,/\.venue-unit-list \{[^}]*display: flex/);
 const compact=desktop.slice(desktop.indexOf('/* Compact call entry')); const fixed=[...compact.matchAll(/\.call-(?:id|age|sex|unit|response|actions)-col \{ width: (\d+)px; \}/g)].map(m=>+m[1]);const flexible=[...compact.matchAll(/\.call-(?:reporter|location|info|nature|outcome)-col \{ width: calc\((\d+)% - ([\d.]+)px\); \}/g)].map(m=>[+m[1],+m[2]]);
 assert.equal(fixed.length,6);assert.equal(flexible.length,5);assert.equal(flexible.reduce((n,v)=>n+v[0],0),100);assert.ok(Math.abs(fixed.reduce((n,v)=>n+v,0)-flexible.reduce((n,v)=>n+v[1],0))<.001);
});
