import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {harness} from './row-harness.mjs';
const event=h=>h.training.events[0];
const row=(h,id)=>h.document.querySelector('tr.dispatch-call-row[data-call-id="'+id+'"]');
const panel=(h,id,kind)=>h.document.querySelector('tr.call-'+kind+'-row[data-call-id="'+id+'"]');
const change=async(n,v)=>{n.value=v;await n.fire('change').done;};
async function call(h){await h.click('#new-call');return event(h).calls.at(-1).id;}
async function assign(h,id,team='t_training_2'){await change(row(h,id).querySelector('[data-unit-select]'),team);}
async function support(h,id,team,resource='Wheelchair'){
 const p=panel(h,id,'resource');if(p.hidden)await row(h,id).querySelector('[data-row-resources]').fire('click').done;
 await change(p.querySelector('[data-resource-team]'),team);await change(p.querySelector('[data-resource-needed]'),resource);await p.querySelector('form').fire('submit').done;return p;
}
test('initial dispatch removes the row selector and Resources adds supporting teams beneath the initial unit',async()=>{
 const h=await harness(),id=await call(h),r=row(h,id);await assign(h,id);
 const select=r.querySelector('[data-unit-select]');assert.equal(select.hidden,true);assert.equal(select.disabled,true);
 await change(select,'t_training_1');assert.equal(event(h).calls.at(-1).assignments.length,1);
 await support(h,id,'t_training_1');
 const labels=r.querySelectorAll('.assigned-team-identifier');assert.equal(labels[0].textContent,'TRAIN-2');assert.equal(labels[1].textContent,'TRAIN-1 (Support)');
 assert.equal(event(h).calls.at(-1).resourceTasks[0].teamId,'t_training_1');assert.equal(event(h).calls.at(-1).assignments[0].releasedAt,null);
 assert.ok(!r.textContent.includes('Dispatch another team'));
});
test('resource menus accept every team and custom resource text without disturbing other assignments',async()=>{
 const h=await harness(),id=await call(h);await assign(h,id);for(let i=0;i<3;i++)await row(h,id).querySelector('[data-row-response]').fire('click').done;
 const other=await call(h),p=panel(h,other,'resource');await row(h,other).querySelector('[data-row-resources]').fire('click').done;
 assert.equal(p.querySelector('[data-resource-needed]').tagName,'select');assert.equal(p.querySelectorAll('[data-resource-team] option').length,4);
 await change(p.querySelector('[data-resource-team]'),'t_training_2');await change(p.querySelector('[data-resource-needed]'),'__other__');
 assert.equal(p.querySelector('.other-resource-field').hidden,false);p.querySelector('[data-other-resource]').value='Bariatric wheelchair';await p.querySelector('form').fire('submit').done;
 assert.equal(event(h).calls.at(-1).resourceTasks[0].resource,'Bariatric wheelchair');assert.equal(event(h).board.teams[1].status,'atclinic');
 await p.querySelector('[data-task-complete]').fire('click').done;assert.equal(event(h).board.teams[1].status,'atclinic');
});
test('911 reveals EMS details and toggles them without repeating activation or losing entries',async()=>{
 const h=await harness(),id=await call(h),r=row(h,id);await assign(h,id);
 await r.querySelector('[data-row-ems]').fire('click').done;
 assert.ok(event(h).calls.at(-1).timestamps.emsRequested);assert.ok(!h.el('workspace-dialog').open);
 const button=r.querySelector('[data-row-ems]'),ems=panel(h,id,'ems');
 assert.equal(button.hidden,false);assert.equal(button.textContent,'911 ✓');assert.equal(button.getAttribute('aria-expanded'),'true');assert.equal(ems.hidden,false);
 assert.equal(panel(h,id,'extra').hidden,true);
 assert.equal(panel(h,id,'extra').querySelector('[data-call-field="ems.agency"]'),null);
 await change(ems.querySelector('[data-call-field="ems.destination"]'),'City Medical');await change(ems.querySelector('[data-call-field="ems.agency"]'),'SF Fire');await change(ems.querySelector('[data-call-field="ems.unitIdentifier"]'),'Engine 12');
 const before=h.data.get('ems-dispatch-training-workspace-v1'),field=ems.querySelector('[data-call-field="ems.unitIdentifier"]');
 await button.fire('click').done;assert.equal(ems.hidden,true);assert.equal(button.getAttribute('aria-expanded'),'false');
 await button.fire('click').done;assert.equal(ems.hidden,false);assert.equal(ems.querySelector('[data-call-field="ems.unitIdentifier"]'),field);assert.equal(field.value,'Engine 12');assert.equal(h.data.get('ems-dispatch-training-workspace-v1'),before);
 await h.click('[data-call-filter="closed"]');assert.equal(ems.hidden,true);await h.click('[data-call-filter="open"]');assert.equal(ems.hidden,false);
 await r.querySelector('[data-row-more]').fire('click').done;
 const more=panel(h,id,'extra');
 assert.equal(event(h).calls.at(-1).ems.unitIdentifier,'Engine 12');
 assert.equal(more.querySelector('time'),null); await more.querySelector('[data-row-tool="history"]').fire('click').done; assert.ok(h.document.querySelector('.call-history-popup time').getAttribute('datetime'));
 const reloaded=await harness(undefined,{storage:[...h.data]});const restored=panel(reloaded,id,'ems');assert.equal(restored.hidden,true);await row(reloaded,id).querySelector('[data-row-ems]').fire('click').done;assert.equal(restored.hidden,false);assert.equal(restored.querySelector('[data-call-field="ems.destination"]').value,'City Medical');assert.equal(restored.querySelector('[data-call-field="ems.agency"]').value,'SF Fire');assert.equal(restored.querySelector('[data-call-field="ems.unitIdentifier"]').value,'Engine 12');
});
test('Resolution is a native select with a custom text option and never closes the call',async()=>{
 const h=await harness(),id=await call(h),r=row(h,id);await assign(h,id);
 const select=r.querySelector('[data-outcome-select]');assert.equal(select.tagName,'select');await change(select,'Discharged (Self)');
 assert.equal(event(h).calls.at(-1).resolution,'Discharged (Self)');assert.equal(event(h).calls.at(-1).stage,'dispatched');
 await change(select,'__other__');assert.equal(r.querySelector('.custom-outcome').hidden,false);await change(r.querySelector('[data-call-field="resolution"]'),'Released to guardian');
 assert.equal(event(h).calls.at(-1).resolution,'Released to guardian');assert.equal(event(h).calls.at(-1).assignments[0].releasedAt,null);
 await change(select,'Transferred to EMS');assert.equal(r.querySelector('.custom-outcome').hidden,true);assert.equal(event(h).calls.at(-1).resolution,'Transferred to EMS');
});
test('cancellation reasons use a dropdown and preserve custom reasons in history',async()=>{
 const h=await harness(),id=await call(h),r=row(h,id);await assign(h,id);await r.querySelector('[data-row-more]').fire('click').done;
 await panel(h,id,'extra').querySelector('[data-row-tool="cancel"]').fire('click').done;
 let form=h.el('call-action-form');assert.equal(form.querySelector('[name="resolution"]').tagName,'select');await change(form.querySelector('[name="resolution"]'),'__other__');
 assert.equal(form.querySelector('.other-cancellation-field').hidden,false);await h.submit('call-action-form',{customReason:'Cancelled by venue command'});
 assert.equal(event(h).calls.at(-1).stage,'cancelled');assert.equal(event(h).calls.at(-1).resolution,'Cancelled by venue command');
 await h.click('[data-call-filter="closed"]');await r.querySelector('[data-row-more]').fire('click').done;await panel(h,id,'extra').querySelector('[data-row-tool="history"]').fire('click').done;
 assert.match(h.document.querySelector('.call-history-popup').textContent,/Cancelled by venue command/);
});
test('removed panels and routine hints are absent while call activity stays under More',async()=>{
 const h=await harness();for(const selector of ['.overview','.activity-layout','.timestamp-panel','.notes-panel','#shift-notes','.board-tools','#export-board','#show-all-activity'])assert.equal(h.document.querySelector(selector),null,selector);
 assert.ok(!h.document.body.textContent.includes('Training saved in this browser'));assert.ok(!h.document.body.textContent.includes('Details can follow'));assert.ok(!h.document.body.textContent.includes('Location: Enter'));
 const id=await call(h);await assign(h,id);await row(h,id).querySelector('[data-row-more]').fire('click').done;
 assert.equal(panel(h,id,'extra').querySelector('.row-history'),null); await panel(h,id,'extra').querySelector('[data-row-tool="history"]').fire('click').done; const history=h.document.querySelector('.call-history-popup'); assert.match(history.textContent,/Assigned TRAIN-2/);
 await row(h,id).querySelector('[data-row-response]').fire('click').done;assert.match(history.textContent,/On scene/);assert.ok(!history.textContent.includes('·'));
});
test('main fields are separate and long-text controls preserve their size and input node through updates',async()=>{
 const h=await harness(),id=await call(h),r=row(h,id);
 const headers=h.document.querySelector('.dispatch-call-table thead').querySelectorAll('th').map(n=>n.textContent);
 assert.equal(headers[7],'CC / Notes');assert.equal(headers.length,11);
 const text=r.querySelector('[data-call-field="patient.chiefComplaint"]');assert.equal(text.tagName,'textarea');assert.ok(text.classList.contains('long-text'));text.style.height='240px';await change(text,'Long additional information\nSecond line');await assign(h,id);
 assert.equal(row(h,id).querySelector('[data-call-field="patient.chiefComplaint"]'),text);assert.equal(text.style.height,'240px');assert.equal(event(h).calls.at(-1).patient.chiefComplaint,'Long additional information\nSecond line');
 for(const path of ['location','patient.chiefComplaint','resolution'])assert.equal(r.querySelector('[data-call-field="'+path+'"]').tagName,'textarea');
});
test('desktop table widths stay within the container and long text resizes vertically',()=>{
 const css=fs.readFileSync(new URL('../workspace.css',import.meta.url),'utf8');const section=css.slice(css.indexOf('/* Desktop call entry'));
 const compact=section.slice(section.indexOf('/* Compact call entry')); const flexible=[...compact.matchAll(/\.call-(?:reporter|location|info|nature|outcome)-col \{ width: calc\((\d+)% - ([\d.]+)px\); \}/g)].map(m=>[+m[1],+m[2]]);
 const fixed=[...compact.matchAll(/\.call-(?:id|age|sex|unit|response|actions)-col \{ width: (\d+)px; \}/g)].map(m=>+m[1]);assert.equal(flexible.length,5);assert.equal(fixed.length,6);assert.equal(flexible.reduce((n,v)=>n+v[0],0),100);assert.ok(Math.abs(flexible.reduce((n,v)=>n+v[1],0)-fixed.reduce((n,v)=>n+v,0))<.001);
 assert.match(section,/\.dispatch-call-table \{[^}]*min-width: 0/);assert.match(section,/resize: vertical/);assert.match(section,/textarea\.long-text[^}]*max-width: 100%/);
 assert.match(section,/button[^}]*border: 1px solid/);assert.match(section,/:focus-visible/);assert.match(section,/:active/);assert.match(section,/:disabled/);
});
