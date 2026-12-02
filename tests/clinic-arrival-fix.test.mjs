import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { harness } from './row-harness.mjs';
const C=createRequire(import.meta.url)('../dispatch-core.js');
const event=h=>h.training.events[0];
const row=(h,id)=>h.document.querySelector('tr.dispatch-call-row[data-call-id="'+id+'"]');
const panel=(h,id)=>h.document.querySelector('tr.call-extra-row[data-call-id="'+id+'"]');
const change=async(n,v)=>{n.value=v;await n.fire('change').done;};
async function setup(){const h=await harness();await h.click('#new-call');const id=event(h).calls.at(-1).id;await change(row(h,id).querySelector('[data-unit-select]'),'t_training_2');return{h,id};}
const advance=async(h,id)=>row(h,id).querySelector('[data-row-response]').fire('click').done;
test('911 with blank EMS details still records Main Medical arrival, moves the marker, and clears to blue clinic care',async()=>{
 const {h,id}=await setup();await row(h,id).querySelector('[data-row-ems]').fire('click').done;
 for(let n=0;n<3;n++)await advance(h,id);
 assert.equal(event(h).board.teams[1].zone,'clinic-zone');assert.equal(event(h).board.teams[1].status,'atclinic');assert.equal(event(h).calls.at(-1).assignments[0].destination,'Main Medical');assert.equal(h.document.querySelector('[data-map-team="t_training_2"]').closest('[data-venue-post]').dataset.venuePost,'clinic-zone');
 await advance(h,id);assert.equal(row(h,id).querySelector('.row-stage').textContent,'In clinic care');assert.equal(row(h,id).querySelector('.response-status').dataset.teamColor,'blue');assert.equal(event(h).board.teams[1].status,'roaming');assert.equal(event(h).calls.at(-1).timestamps.closed,null);
});
test('explicit At Main Medical selection records clinic arrival from the unit controls',async()=>{
 const {h,id}=await setup();await row(h,id).querySelector('[data-row-ems]').fire('click').done;await row(h,id).querySelector('[data-row-more]').fire('click').done;await change(panel(h,id).querySelector('[data-call-field="ems.destination"]'),'Receiving hospital');
 await h.run("updateStatus('t_training_2','atclinic')");assert.equal(event(h).calls.at(-1).assignments[0].stage,'arrived');assert.equal(event(h).board.teams[1].zone,'clinic-zone');assert.equal(event(h).calls.at(-1).ems.destination,'Main Medical');assert.ok(event(h).calls.at(-1).assignments[0].history.at(-1).correction);
 await advance(h,id);assert.equal(row(h,id).querySelector('.row-stage').textContent,'In clinic care');
});
test('a previously cleared arrival with missing destination displays clinic care after loading',async()=>{
 const {h,id}=await setup();await row(h,id).querySelector('[data-row-ems]').fire('click').done;for(let n=0;n<4;n++)await advance(h,id);
 const stored=h.training,c=stored.events[0].calls.at(-1);c.assignments[0].destination='';c.ems.destination='';c.treatmentLocation='';
 const storage=[...h.data].map(([key,value])=>[key,key==='ems-dispatch-training-workspace-v1'?JSON.stringify(stored):value]);const reloaded=await harness(undefined,{storage});
 assert.equal(row(reloaded,id).querySelector('.row-stage').textContent,'In clinic care');assert.equal(row(reloaded,id).querySelector('.response-status').dataset.teamColor,'blue');assert.equal(event(reloaded).board.teams[1].status,'roaming');
});
test('an explicitly recorded external destination does not acquire clinic care',async()=>{
 const {h,id}=await setup();await row(h,id).querySelector('[data-row-ems]').fire('click').done;await row(h,id).querySelector('[data-row-more]').fire('click').done;await change(panel(h,id).querySelector('[data-call-field="ems.destination"]'),'Receiving hospital');for(let n=0;n<4;n++)await advance(h,id);
 assert.equal(row(h,id).querySelector('.row-stage').textContent,'Unassigned');assert.equal(event(h).board.teams[1].zone,'field-zone');
});
test('CC / Notes is the visible column and accessible field label',async()=>{const {h,id}=await setup();assert.ok(h.document.querySelector('.dispatch-call-table thead').querySelectorAll('th').some(n=>n.textContent==='CC / Notes'));assert.match(row(h,id).querySelector('[data-call-field="patient.chiefComplaint"]').getAttribute('aria-label'),/^CC \/ Notes/);});
test('rapid arrival and clear keep Main Medical placement while confirmation is delayed',async()=>{
 let e=C.createEvent({name:'Clinic flow',date:'2026-11-27'},{teams:[{id:'t1',name:'ONE',status:'roaming',zone:'field-zone',location:'venue-1-grove',statusSince:Date.now(),mealBreak:null}],locations:[],notes:'',venue:'bill-graham'},{id:'shared_event',now:Date.now()});let audit=[];
 const apply=operation=>{const r=C.applyOperation(e,operation,{now:Math.max(Date.now(),e.updatedAt+1),actor:'dispatcher',role:'dispatcher',newId:randomUUID()});e=r.event;audit.push({id:audit.length+1,...r.audit});};
 apply({type:'call.create',callId:'rapid_call',data:{teamId:'t1'}});apply({type:'call.progress',callId:'rapid_call',data:{stage:'onscene',teamId:'t1'}});apply({type:'call.progress',callId:'rapid_call',data:{stage:'transporting',teamId:'t1'}});apply({type:'call.ems',callId:'rapid_call',data:{}});
 let release;const gate=new Promise(resolve=>{release=resolve;});const requests=[];
 const fetcher=async(url,options={})=>{let data;if(url.endsWith('/session'))data={mode:'shared',authenticated:true,user:{username:'dispatcher',role:'dispatcher'},csrf:'test'};else if(url.endsWith('/events'))data={events:[e]};else if(url.endsWith('/shared_event'))data={event:e,audit};else if(url.endsWith('/audit'))data={audit};else if(url.endsWith('/actions')){const input=JSON.parse(options.body);requests.push(input.operation.type);if(input.operation.type==='call.progress')await gate;assert.equal(input.revision,e.revision);apply(input.operation);data={event:e,audit};}else throw Error(url);const copy=structuredClone(data);return{ok:true,status:200,json:async()=>copy};};
 const h=await harness(fetcher);for(let n=0;n<40;n++)await Promise.resolve();const r=row(h,'rapid_call');const arrival=r.querySelector('[data-row-response]').fire('click');assert.equal(h.run("teams.find(t=>t.id==='t1').zone"),'clinic-zone');const clear=r.querySelector('[data-row-response]').fire('click');assert.equal(r.querySelector('.row-stage').textContent,'In clinic care');release();await Promise.all([arrival.done,clear.done]);for(let n=0;n<100 && (requests.length<4 || e.board.teams[0].status!=='roaming');n++)await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(requests,['call.patch','call.progress','board.patch','call.release']);assert.equal(e.board.teams[0].zone,'clinic-zone');assert.equal(e.board.teams[0].status,'roaming');assert.equal(r.querySelector('.response-status').dataset.teamColor,'blue');
});
