import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { createApplication } from '../server/app.mjs';
import { Store, publicUser } from '../server/store.mjs';
const require = createRequire(import.meta.url);
const C = require('../dispatch-core.js'), W = require('../wheelchair-model.js');
const { Engine } = require('../sync-engine.js');
const { MemoryStore } = require('../offline-store.js');
const board = () => ({ teams: ['t1','t2'].map(id => ({ id, name:id.toUpperCase(), status:'roaming', statusSince:Date.now(), location:'venue-1-polk', mealBreak:null })), locations:[], notes:'' });

test('shared HTTP inventory enforces roles, broadcasts stock changes, and rejects competing last-chair assignments', async t => {
    const app = await createApplication({ secureCookies:false });
    const manager = await app.store.bootstrap('wheelchair-manager','Synthetic-password-123');
    app.store.run('UPDATE users SET must_change_password=0 WHERE id=?', manager.id);
    const dispatcher = (await app.store.createUser(manager.id,{username:'wheelchair-dispatcher',role:'dispatcher'})).user;
    const viewer = (await app.store.createUser(manager.id,{username:'wheelchair-viewer',role:'viewer'})).user;
    for (const user of [dispatcher,viewer]) app.store.run('UPDATE users SET must_change_password=0 WHERE id=?',user.id);
    const session = user => ({...app.store.newSession(user.id),user});
    const own=session(manager),peer=session(dispatcher),readOnly=session(viewer);
    let snapshot=app.store.createEvent(manager.id,{requestId:randomUUID(),meta:{name:'Wheelchair HTTP test',date:'2026-12-04'},board:board()});
    await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
    const base=`http://127.0.0.1:${app.server.address().port}`, controller=new AbortController();
    t.after(async()=>{controller.abort();await app.close();});
    for(const file of ['wheelchair-model.js','wheelchair-dispatch.js']) assert.equal((await fetch(base+'/'+file)).status,200);
    const events=[];
    const response=await fetch(base+`/api/events/${snapshot.event.id}/live?client=${randomUUID()}`,{headers:{Cookie:'rmcad_session='+readOnly.token},signal:controller.signal});
    assert.equal(response.status,200);
    const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='';
    void (async()=>{try{for(;;){const chunk=await reader.read();if(chunk.done)break;buffer+=decoder.decode(chunk.value,{stream:true});let end;while((end=buffer.indexOf('\n\n'))>=0){const frame=buffer.slice(0,end);buffer=buffer.slice(end+2);const type=/^event: (.+)$/m.exec(frame)?.[1],data=/^data: (.+)$/m.exec(frame)?.[1];if(type&&data)events.push({type,data:JSON.parse(data)});}}}catch(error){if(!controller.signal.aborted)throw error;}})();
    const nextDelta=async revision=>{const until=Date.now()+5000;while(Date.now()<until){const found=events.find(e=>e.type==='change'&&e.data.revision===revision);if(found)return found.data;await new Promise(resolve=>setTimeout(resolve,5));}throw Error('Missing wheelchair live update');};
    const request=async(actor,operation,revision=snapshot.event.revision,requestId=randomUUID())=>{const response=await fetch(base+`/api/events/${snapshot.event.id}/actions`,{method:'POST',headers:{Cookie:'rmcad_session='+actor.token,'X-CSRF-Token':actor.csrf,'Content-Type':'application/json'},body:JSON.stringify({requestId,revision,operation})});return {status:response.status,data:await response.json()};};
    const before=structuredClone(snapshot);
    const setup=await request(own,{type:'wheelchair.setup',data:{clinic:0,table:1}});assert.equal(setup.status,200);snapshot=setup.data;
    const delta=await nextDelta(snapshot.event.revision);assert.equal(delta.wheelchairInventory.chairs.length,1);
    const receiver=new Engine({store:new MemoryStore(),user:publicUser(app.store.user(viewer.id)),eventId:snapshot.event.id,api:async()=>{throw Error('Viewer only');}});
    await receiver.open(before);assert.equal(await receiver.acceptDelta(delta),true);assert.equal(W.counts(receiver.state.confirmed.wheelchairInventory).table,1);
    assert.equal((await request(readOnly,{type:'wheelchair.move',data:{source:'table',destination:'clinic'}})).status,403);
    for(const [callId,teamId] of [['wheelchair_call_1','t1'],['wheelchair_call_2','t2']]){
        const created=await request(peer,{type:'call.create',callId,data:{teamId}});assert.equal(created.status,200);snapshot=created.data;
    }
    const revision=snapshot.event.revision;
    const outcomes=await Promise.all([request(own,{type:'wheelchair.attach',data:{callId:'wheelchair_call_1',teamId:'t1',source:'table'}},revision),request(peer,{type:'wheelchair.attach',data:{callId:'wheelchair_call_2',teamId:'t2',source:'table'}},revision)]);
    assert.deepEqual(outcomes.map(r=>r.status).sort(),[200,409]);
    const final=app.store.snapshot(snapshot.event.id,manager.id).event;
    assert.deepEqual(W.counts(final.wheelchairInventory),{clinic:0,table:0,busy:1,total:1});
    await nextDelta(final.revision);
});

test('offline devices keep conflicts for review, preserve stock on response retries, and restore pending chairs', async t => {
    const store=new Store(':memory:');t.after(()=>store.close());
    const account=await store.bootstrap('wheelchair-offline','Synthetic-password-123');store.run('UPDATE users SET must_change_password=0 WHERE id=?',account.id);
    const user=publicUser(store.user(account.id));
    let snapshot=store.createEvent(user.id,{requestId:randomUUID(),meta:{name:'Wheelchair offline test',date:'2026-12-04'},board:board()});
    const apply=operation=>{snapshot=store.action(user.id,snapshot.event.id,{requestId:randomUUID(),revision:snapshot.event.revision,operation});};
    apply({type:'wheelchair.setup',data:{clinic:0,table:1}});
    for(const [callId,teamId] of [['offline_chair_1','t1'],['offline_chair_2','t2']])apply({type:'call.create',callId,data:{teamId}});
    async function device(options={}){
        const state={online:false,drop:false},storage=options.storage||new MemoryStore();
        const engine=new Engine({store:storage,user,eventId:snapshot.event.id,api:async(path,request)=>{
            if(!state.online)throw Error('Synthetic offline network');
            const result=store.action(user.id,snapshot.event.id,JSON.parse(request.body));
            if(state.drop){state.drop=false;throw Error('Synthetic lost response after commit');}
            return structuredClone(result);
        }});
        await engine.open(options.restore?undefined:structuredClone(snapshot));return {engine,state,storage};
    }
    const a=await device(),b=await device();
    await a.engine.enqueue({type:'wheelchair.attach',data:{callId:'offline_chair_1',teamId:'t1',source:'table'}});await a.engine.sync();
    await b.engine.enqueue({type:'wheelchair.attach',data:{callId:'offline_chair_2',teamId:'t2',source:'table'}});await b.engine.sync();
    const reloaded=await device({storage:b.storage,restore:true});assert.equal(reloaded.engine.state.queue.length,1);
    a.state.online=true;a.state.drop=true;await a.engine.sync();assert.equal(a.engine.state.queue.length,1);
    await a.engine.sync();assert.equal(a.engine.state.queue.length,0);
    reloaded.state.online=true;await reloaded.engine.sync();
    assert.equal(reloaded.engine.state.queue[0].status,'conflict');
    assert.deepEqual(W.counts(store.snapshot(snapshot.event.id,user.id).event.wheelchairInventory),{clinic:0,table:0,busy:1,total:1});
    await reloaded.engine.resolve(reloaded.engine.state.queue[0].requestId,false);assert.equal(reloaded.engine.state.queue.length,0);
    const final=store.snapshot(snapshot.event.id,user.id);
    assert.equal(final.audit.filter(e=>e.type==='wheelchair.attach').length,1);
    const cancelled=store.action(user.id,final.event.id,{requestId:randomUUID(),revision:final.event.revision,operation:{type:'call.cancel',callId:'offline_chair_1',data:{resolution:'Cancelled'}}});
    const restored=C.normalizeEvent(JSON.parse(JSON.stringify(cancelled.event)));assert.equal(W.exceptions(restored.wheelchairInventory).pending,1);
});
