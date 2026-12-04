/* Authenticated event notifications and ephemeral editor presence. */
import Fields from '../shared-fields.js';
import {problem} from './store.mjs';

export function createLiveHub(store) {
    const rooms=new Map();
    const send=(connection,event,data)=>{
        if(connection.res.destroyed)return false;
        // A slow reader reconnects for a fresh snapshot instead of accumulating patient data.
        if(connection.res.writableLength>1024*1024){connection.res.destroy();return false;}
        connection.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);return true;
    };
    const members=id=>[...(rooms.get(id)?.values()||[])];
    function peers(id) {return members(id).filter(member=>member.presence&&member.presence.expiresAt>Date.now()).map(member=>({clientId:member.clientId,username:member.username,...member.presence}));}
    function publish(id,event,data) {for(const connection of members(id))send(connection,event,data);}
    function publishPeers(id) {publish(id,'presence',{peers:peers(id)});}
    function remove(connection) {
        const room=rooms.get(connection.eventId);
        if(room?.get(connection.clientId)!==connection)return;
        room.delete(connection.clientId);if(!room.size)rooms.delete(connection.eventId);else publishPeers(connection.eventId);
    }
    function attach(req,res,{eventId,clientId,session,token}) {
        if(!/^[a-zA-Z0-9_-]{8,100}$/.test(clientId||''))throw problem(400,'A browser client identifier is required.');
        const event=store.event(eventId,session.id);
        let room=rooms.get(eventId);if(!room){room=new Map();rooms.set(eventId,room);}
        const previous=room.get(clientId);if(previous){if(previous.userId!==session.id)throw problem(409,'That browser client identifier is already in use.');previous.res.end();remove(previous);if(!rooms.has(eventId))rooms.set(eventId,room);}
        const connection={eventId,clientId,userId:session.id,username:session.username,role:session.role,token,res,presence:null};room.set(clientId,connection);
        res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-cache, no-transform','Connection':'keep-alive','X-Accel-Buffering':'no'});
        res.flushHeaders();res.write('retry: 1500\n\n');
        send(connection,'ready',{revision:event.revision,peers:peers(eventId)});
        req.on('close',()=>remove(connection));
    }
    function presence(eventId,session,input) {
        if(!['supervisor','dispatcher'].includes(session.role))throw problem(403,'This account has view-only access.');
        const connection=rooms.get(eventId)?.get(input.clientId);
        if(!connection||connection.userId!==session.id)throw problem(409,'Reconnect live updates before sharing an editing position.');
        if(input.callId==null){connection.presence=null;publishPeers(eventId);return;}
        const event=store.event(eventId,session.id);
        if(event.status==='closed')throw problem(403,'This event is closed.');
        if(!event.calls.some(call=>call.id===input.callId)||![...Fields.paths,'unit','response','resources','ems'].includes(input.path))throw problem(400,'Choose a call field to share.');
        for(const key of ['anchor','head'])if(input[key]!=null&&(typeof input[key]!=='string'||input[key].length>1024))throw problem(400,'Invalid editing position.');
        connection.presence={callId:input.callId,path:input.path,anchor:input.anchor||null,head:input.head||null,typing:input.typing===true,at:Date.now(),expiresAt:Date.now()+15000};publishPeers(eventId);
    }
    function changed(before,snapshot) {
        const event=snapshot.event;if(event.revision<=before.revision)return;
        const callIds=new Map(before.calls.map(call=>[call.id,call]));
        const calls=event.calls.filter(call=>JSON.stringify(call)!==JSON.stringify(callIds.get(call.id)));
        const meta={};for(const key of ['name','date','venueName','callTime','showTime','showEndTime','medicalEndTime','status','nextCallNumber','updatedAt'])if(event[key]!==before[key])meta[key]=event[key];
        const data={id:event.id,baseRevision:before.revision,revision:event.revision,meta,calls,audit:snapshot.audit.filter(entry=>entry.revision>before.revision)};
        if(JSON.stringify(event.board)!==JSON.stringify(before.board))data.board=event.board;
        if(JSON.stringify(event.wheelchairInventory)!==JSON.stringify(before.wheelchairInventory))data.wheelchairInventory=event.wheelchairInventory;
        publish(event.id,'change',data);
    }
    function check() {
        for(const [id,room] of rooms){let expired=false;
            for(const connection of [...room.values()]){
                const session=store.session(connection.token);
                if(!session||session.id!==connection.userId||session.must_change_password||session.role!==connection.role){send(connection,'access',{});connection.res.end();remove(connection);continue;}
                if(connection.presence?.expiresAt<=Date.now()){connection.presence=null;expired=true;}
                if(!connection.res.destroyed)connection.res.write(': heartbeat\n\n');
            }
            if(expired)publishPeers(id);
        }
    }
    const timer=setInterval(check,5000);timer.unref();
    return {attach,presence,changed,check,close(){clearInterval(timer);for(const room of rooms.values())for(const connection of room.values())connection.res.end();rooms.clear();}};
}
