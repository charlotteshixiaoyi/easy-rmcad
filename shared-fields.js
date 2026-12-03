/* Shared call fields. The browser and server use the same Yjs document format. */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory(require('yjs'));
    else root.DispatchFields = factory(root.YJS);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Y) {
    'use strict';
    const limits = Object.freeze({ location:120, 'patient.chiefComplaint':500, resolution:200, 'ems.destination':100, 'ems.agency':100, 'ems.unitIdentifier':100 });
    const scalarPaths = ['reporter','nature','patient.age','patient.sex'];
    const paths = [...Object.keys(limits),...scalarPaths];
    const isText = path => Object.hasOwn(limits,path);
    const get = (call,path) => path.split('.').reduce((value,key)=>value?.[key],call) ?? '';
    const set = (call,path,value) => { const keys=path.split('.'); if(keys.length===2)call[keys[0]][keys[1]]=value;else call[path]=value; };
    function encode(bytes) {
        if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
        let binary='';for(let i=0;i<bytes.length;i+=32768)binary+=String.fromCharCode(...bytes.subarray(i,i+32768));return btoa(binary);
    }
    function decode(value) {
        if(typeof value!=='string'||value.length>400000||!value.length||!/^[A-Za-z0-9+/]*={0,2}$/.test(value))throw Error('Invalid shared field update.');
        return typeof Buffer!=='undefined'?new Uint8Array(Buffer.from(value,'base64')):Uint8Array.from(atob(value),char=>char.charCodeAt(0));
    }
    function checkedPath(path) { if(!paths.includes(path))throw Error('Choose a valid shared call field.'); }
    function text(doc) {
        const epoch=doc.getMap('meta').get('epoch');
        if(typeof epoch!=='string'||epoch.length>120)throw Error('Invalid shared text state.');
        return doc.getText('text:'+epoch);
    }
    function value(doc,path) { return isText(path)?text(doc).toString():doc.getMap('value').get('value'); }
    function validate(doc,path) {
        const result=value(doc,path);
        if(isText(path)&&(typeof result!=='string'||result.length>limits[path]))throw Error(`This field must be ${limits[path]} characters or fewer after shared edits merge.`);
        if(!isText(path)&&!['string','number'].includes(typeof result))throw Error('Invalid shared field value.');
        return result;
    }
    function open(call,path) {
        checkedPath(path);const doc=new Y.Doc();
        try {
            if(call.sharedFields?.[path])Y.applyUpdate(doc,decode(call.sharedFields[path]));
            else {
                const own=doc.clientID;doc.clientID=1;
                if(isText(path)){doc.getMap('meta').set('epoch','initial');const initial=String(get(call,path));if(initial)doc.getText('text:initial').insert(0,initial);}
                else doc.getMap('value').set('value',get(call,path));
                doc.clientID=own>1?own:2;
            }
            validate(doc,path);return doc;
        }catch(error){doc.destroy();throw error;}
    }
    function edit(doc,path,next,{replace=false,epoch:specifiedEpoch}={}) {
        checkedPath(path);
        if(isText(path)&&(typeof next!=='string'||next.length>limits[path]))throw Error(`This field must be ${limits[path]} characters or fewer.`);
        const vector=Y.encodeStateVector(doc);
        doc.transact(()=>{
            if(!isText(path)){doc.getMap('value').set('value',next);return;}
            if(replace){const epoch=specifiedEpoch||doc.clientID+'-'+Math.random().toString(36).slice(2);doc.getMap('meta').set('epoch',epoch);if(next)doc.getText('text:'+epoch).insert(0,next);return;}
            const shared=text(doc),before=shared.toString();let start=0,end=0;
            while(start<before.length&&start<next.length&&before[start]===next[start])start++;
            while(end<before.length-start&&end<next.length-start&&before[before.length-1-end]===next[next.length-1-end])end++;
            if(before.length-start-end)shared.delete(start,before.length-start-end);
            if(next.length-start-end)shared.insert(start,next.slice(start,next.length-end));
        },'local');
        validate(doc,path);return encode(Y.encodeStateAsUpdate(doc,vector));
    }
    function apply(call,path,update) {
        const doc=open(call,path);
        try {Y.applyUpdate(doc,decode(update),'remote');const result=validate(doc,path),state=encode(Y.encodeStateAsUpdate(doc));if(state.length>400000)throw Error('The shared field history has reached its supported size.');return {value:result,state};}
        finally {doc.destroy();}
    }
    const hash=value=>[...String(value)].reduce((result,char)=>Math.imul(result^char.charCodeAt(0),16777619)>>>0,2166136261);
    function replace(call,path,next,key) { const doc=open(call,path);try{if(key)doc.clientID=Math.max(2,hash(key));edit(doc,path,next,{replace:true,...(key?{epoch:'edit-'+hash(key).toString(36)+'-'+hash('epoch:'+key).toString(36)}:{})});return encode(Y.encodeStateAsUpdate(doc));}finally{doc.destroy();} }
    function merge(updates) { return encode(Y.mergeUpdates(updates.map(decode))); }
    function snapshot(doc) { return encode(Y.encodeStateAsUpdate(doc)); }
    function preview(call,path,updates) {const doc=open(call,path);try{for(const update of updates)Y.applyUpdate(doc,decode(update),'remote');return value(doc,path);}finally{doc.destroy();}}
    function accept(doc,call,path) { if(call.sharedFields?.[path])Y.applyUpdate(doc,decode(call.sharedFields[path]),'remote'); }
    function position(doc,path,index) { if(!isText(path))return null;return encode(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(text(doc),Math.max(0,Math.min(value(doc,path).length,index))))); }
    function resolvePosition(doc,path,encoded) {
        if(!encoded||!isText(path))return null;
        try{const result=Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(decode(encoded)),doc);return result?.type===text(doc)?result.index:null;}catch{return null;}
    }
    return {limits,paths,scalarPaths,isText,get,set,open,text,value,edit,apply,replace,merge,accept,position,resolvePosition,encode,decode,snapshot,preview};
});
