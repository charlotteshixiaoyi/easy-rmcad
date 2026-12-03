import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import {createApplication} from '../server/app.mjs';
const F=createRequire(import.meta.url)('../shared-fields.js');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));

test('live streams authenticate, isolate shows, deliver merged call updates and remove revoked editors',async t=>{
    const app=await createApplication({secureCookies:false}),streams=[];
    const manager=await app.store.bootstrap('live-manager','Synthetic-first-password-123');app.store.run('UPDATE users SET must_change_password=0 WHERE id=?',manager.id);
    const other=(await app.store.createUser(manager.id,{username:'live-dispatcher',role:'dispatcher'})).user,viewer=(await app.store.createUser(manager.id,{username:'live-viewer',role:'viewer'})).user;
    for(const user of [other,viewer])app.store.run('UPDATE users SET must_change_password=0 WHERE id=?',user.id);
    const sessionFor=user=>({...app.store.newSession(user.id),user});
    const own=sessionFor(manager),peer=sessionFor(other),readOnly=sessionFor(viewer);
    const initial=app.store.createEvent(manager.id,{requestId:randomUUID(),meta:{name:'Live API test',date:'2026-12-03'},board:{teams:[],locations:[],notes:''}});
    const second=app.store.createEvent(manager.id,{requestId:randomUUID(),meta:{name:'Other show',date:'2026-12-03'},board:{teams:[],locations:[],notes:''}});
    await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+app.server.address().port;
    t.after(async()=>{for(const stream of streams)stream.controller.abort();await app.close();});
    const request=async(session,path,body,{method=body?'POST':'GET',headers={},csrf=true}={})=>{
        const response=await fetch(base+'/api/'+path,{method,headers:{...(session?{Cookie:'rmcad_session='+session.token}:{}),...(body?{'Content-Type':'application/json'}:{}),...(csrf&&session?{'X-CSRF-Token':session.csrf}:{}),...headers},body:body?JSON.stringify(body):undefined});
        return {status:response.status,data:await response.json()};
    };
    async function connect(session,eventId=initial.event.id,clientId=randomUUID()){
        const controller=new AbortController(),events=[];
        const response=await fetch(base+`/api/events/${eventId}/live?client=${clientId}`,{headers:{Cookie:'rmcad_session='+session.token},signal:controller.signal});assert.equal(response.status,200);assert.match(response.headers.get('content-type'),/text\/event-stream/);
        const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='';
        const pump=(async()=>{try{for(;;){const part=await reader.read();if(part.done)break;buffer+=decoder.decode(part.value,{stream:true});let end;while((end=buffer.indexOf('\n\n'))>=0){const frame=buffer.slice(0,end);buffer=buffer.slice(end+2);const type=/^event: (.+)$/m.exec(frame)?.[1],data=/^data: (.+)$/m.exec(frame)?.[1];if(type&&data)events.push({type,data:JSON.parse(data)});}}}catch(error){if(!controller.signal.aborted)throw error;}})();
        const stream={controller,events,clientId,pump,next:async(type,predicate=()=>true)=>{const deadline=Date.now()+5000;for(;;){const index=events.findIndex(event=>event.type===type&&predicate(event.data));if(index>=0)return events.splice(index,1)[0].data;assert.ok(Date.now()<deadline,'Missing live '+type+' event');await delay(5);}}};streams.push(stream);await stream.next('ready');return stream;
    }
    assert.equal((await request(null,`events/${initial.event.id}/live?client=unauthorized`)).status,401);
    assert.equal((await request(own,`events/${initial.event.id}/live?client=bad`)).status,400);
    assert.equal((await request(own,`events/${initial.event.id}/live?client=cross_site_client`,null,{headers:{Origin:'https://unrelated.example'}})).status,403);
    const a=await connect(own),b=await connect(peer),c=await connect(readOnly),otherShow=await connect(own,second.event.id);
    const created=await request(own,`events/${initial.event.id}/actions`,{requestId:randomUUID(),revision:0,operation:{type:'call.create',callId:'live_api_call',data:{patient:{chiefComplaint:'Base'}}}});assert.equal(created.status,200);
    const delta=await b.next('change');assert.equal(delta.baseRevision,0);assert.equal(delta.calls[0].id,'live_api_call');assert.ok(delta.audit[0].requestId);
    await c.next('change');await a.next('change');await delay(20);assert.equal(otherShow.events.some(event=>event.type==='change'),false);
    const call=created.data.event.calls[0],docA=F.open(call,'patient.chiefComplaint'),docB=F.open(call,'patient.chiefComplaint');
    F.edit(docA,'patient.chiefComplaint','A Base');F.edit(docB,'patient.chiefComplaint','Base B');
    for(const [session,doc] of [[own,docA],[peer,docB]]){const result=await request(session,`events/${initial.event.id}/actions`,{requestId:randomUUID(),revision:1,operation:{type:'call.collaborate',callId:call.id,data:{fields:[{path:'patient.chiefComplaint',update:F.snapshot(doc)}]}}});assert.equal(result.status,200);}
    assert.equal(app.store.event(initial.event.id,manager.id).calls[0].patient.chiefComplaint,'A Base B');docA.destroy();docB.destroy();
    const position={clientId:b.clientId,callId:call.id,path:'patient.chiefComplaint',typing:true};
    assert.equal((await request(peer,`events/${initial.event.id}/presence`,position,{csrf:false})).status,403);
    assert.equal((await request(own,`events/${initial.event.id}/presence`,position)).status,409);
    assert.equal((await request(readOnly,`events/${initial.event.id}/presence`,{...position,clientId:c.clientId})).status,403);
    assert.equal((await request(peer,`events/${initial.event.id}/presence`,position)).status,200);
    const presence=await a.next('presence',data=>data.peers.some(item=>item.clientId===b.clientId));assert.equal(presence.peers[0].username,'live-dispatcher');assert.equal(presence.peers[0].path,'patient.chiefComplaint');assert.equal(JSON.stringify(presence).includes('A Base B'),false);
    assert.equal((await request(own,`events/${initial.event.id}/live?client=${b.clientId}`)).status,409);
    const disabled=await request(own,`users/${other.id}`,{active:false},{method:'PATCH'});assert.equal(disabled.status,200);await b.next('access');
    await a.next('presence',data=>!data.peers.some(item=>item.clientId===b.clientId));
    const data=await request(readOnly,`events/${initial.event.id}`);assert.equal(data.status,200);assert.equal(data.data.event.calls[0].patient.chiefComplaint,'A Base B');
    otherShow.controller.abort();
});
