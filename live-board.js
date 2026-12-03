/* Live call-field bindings and authenticated editor presence. No patient text is sent in presence. */
(() => {
    'use strict';
    const F=window.DispatchFields,Y=window.YJS;
    if(!F||!Y)return;
    const clientId=()=>crypto.randomUUID?crypto.randomUUID():'client_'+Date.now().toString(36)+Math.random().toString(36).slice(2);
    const color=actor=>[...String(actor)].reduce((hash,char)=>(hash*31+char.charCodeAt(0))>>>0,0)%4;
    class Binding {
        constructor(board,call,path,input){
            this.board=board;this.path=path;this.callId=call.id;this.input=input;this.doc=F.open(call,path);this.source=call.sharedFields?.[path]||'';
            const scope=[this.doc.getMap('meta'),this.doc.getMap('value')];if(F.isText(path))scope.push(F.text(this.doc));
            this.undo=new Y.UndoManager(scope,{trackedOrigins:new Set(['local']),captureTimeout:400});this.pending=Promise.resolve(true);this.composing=false;this.invalid=false;
        }
        receive(call){
            const next=call.sharedFields?.[this.path]||'';
            if(next!==this.source){
                const focused=document.activeElement===this.input&&F.isText(this.path),start=focused?F.position(this.doc,this.path,this.input.selectionStart||0):null,end=focused?F.position(this.doc,this.path,this.input.selectionEnd||0):null;
                F.accept(this.doc,call,this.path);this.source=next;
                if(F.isText(this.path))this.undo.addToScope(F.text(this.doc));
                this.render(start,end);
            }else if(!this.composing&&!this.invalid)this.render();
        }
        render(anchor,head){
            if(this.composing||this.invalid)return;
            const next=String(F.value(this.doc,this.path)??'');
            if(this.input.value!==next){
                const focused=document.activeElement===this.input,start=this.input.selectionStart,end=this.input.selectionEnd,atEnd=start===this.input.value.length&&start===end;
                this.input.value=next;
                if(focused&&typeof this.input.setSelectionRange==='function'&&start!=null){
                    const a=F.resolvePosition(this.doc,this.path,anchor),b=F.resolvePosition(this.doc,this.path,head);
                    this.input.setSelectionRange(a??(atEnd?next.length:Math.min(start,next.length)),b??(atEnd?next.length:Math.min(end,next.length)));
                }
            }
        }
        edit(next,{replace=false}={}){
            if(this.composing)return Promise.resolve(true);
            if(this.path==='patient.age'){
                const raw=String(next).trim();
                if(raw!==''&&!/^\d{1,3}(?:\.\d{1,2})?$/.test(raw)){this.invalid=true;return Promise.resolve(false);}
                next=raw===''?'':Number(raw);
                if(next!==''&&(!Number.isFinite(next)||next<0||next>130)){this.invalid=true;this.board.options.onInvalid?.(this.callId,'Age must be between 0 and 130 years, or left blank.');return Promise.resolve(false);}
            }
            try{
                this.invalid=false;
                if(this.compositionDoc){F.edit(this.compositionDoc,this.path,next);Y.applyUpdate(this.doc,F.decode(F.snapshot(this.compositionDoc)),'local');this.compositionDoc.destroy();this.compositionDoc=null;return this.save();}
                if(JSON.stringify(F.value(this.doc,this.path))===JSON.stringify(next))return this.pending;
                F.edit(this.doc,this.path,next,{replace});if(F.isText(this.path))this.undo.addToScope(F.text(this.doc));
                return this.save();
            }catch(error){this.invalid=true;this.board.options.onInvalid?.(this.callId,error.message);return Promise.resolve(false);}
        }
        save(){
            const operation={type:'call.collaborate',callId:this.callId,data:{fields:[{path:this.path,update:F.snapshot(this.doc)}]}};
            const work=this.board.options.save(operation);this.pending=Promise.resolve(work);this.render();this.board.publish(true);return this.pending;
        }
        undoEdit(redo){if(redo)this.undo.redo();else this.undo.undo();this.invalid=false;this.render();return this.save();}
        startComposition(){this.composing=true;this.compositionExpected=F.value(this.doc,this.path);if(F.isText(this.path))this.compositionDoc=F.open({sharedFields:{[this.path]:F.snapshot(this.doc)}},this.path);}
        destroy(){this.compositionDoc?.destroy();this.undo.destroy();this.doc.destroy();}
    }
    class Board {
        constructor(options){
            this.options=options;this.bindings=new Map();this.clientId=clientId();this.peers=[];this.marks=[];this.enabled=false;this.live=false;this.focus=null;this.lastAnnouncement='';
            document.addEventListener('focusin',()=>this.focusChanged());
            document.addEventListener('focusout',()=>setTimeout(()=>this.focusChanged(),0));
            document.addEventListener('selectionchange',()=>this.publish(false));
            document.addEventListener('keyup',()=>this.publish(false));
            document.addEventListener('click',()=>this.publish(false));
            window.addEventListener('resize',()=>this.paint());
            document.addEventListener('scroll',()=>this.paint(),true);
            window.addEventListener('online',()=>{if(this.enabled)this.ensureSource();});
            window.addEventListener('offline',()=>{this.live=false;this.peers=[];this.paint();this.options.onConnection?.(false);});
            document.addEventListener('visibilitychange',()=>{if(document.hidden){this.sendPresence(null);}else{this.focusChanged();if(this.enabled)this.ensureSource();}});
            window.addEventListener('pagehide',()=>this.closeSource());
            this.timer=setInterval(()=>{this.paint();if(this.focus&&!document.hidden)this.publish(false);},5000);
            const table=document.querySelector('.dispatch-call-table');if(table&&window.ResizeObserver)new ResizeObserver(()=>this.paint()).observe(table);
        }
        configure(event,user,enabled,active){
            const key=enabled&&event&&user?(user.id||user.username)+':'+event.id:'';
            if(key!==this.key){this.closeSource();for(const binding of this.bindings.values())binding.destroy();this.bindings.clear();this.key=key;this.focus=null;this.peers=[];this.eventId=event?.id;this.user=user;this.clientId=clientId();}
            this.enabled=!!key;this.active=!!active;
            if(this.enabled&&this.active)this.ensureSource();else this.closeSource();
        }
        bind(call,path,input){
            const key=call.id+':'+path;let binding=this.bindings.get(key);
            if(!binding){binding=new Binding(this,call,path,input);this.bindings.set(key,binding);}else binding.input=input;
            binding.receive(call);return binding;
        }
        get(callId,path){return this.bindings.get(callId+':'+path);}
        reset(callId,paths){for(const path of paths){const key=callId+':'+path;this.bindings.get(key)?.destroy();this.bindings.delete(key);}this.paint();}
        edit(call,path,input,next,replace=false){const binding=this.get(call.id,path)||this.bind(call,path,input);binding.input=input;return binding.edit(next,{replace});}
        ensureSource(){
            if(this.source||!this.active||!this.enabled||typeof EventSource==='undefined')return;
            const source=new EventSource('./api/events/'+encodeURIComponent(this.eventId)+'/live?client='+encodeURIComponent(this.clientId));this.source=source;
            source.addEventListener('ready',event=>{
                if(this.source!==source)return;
                const data=JSON.parse(event.data);this.live=true;this.peers=data.peers||[];this.options.onConnection?.(true);this.options.onReady?.(data.revision);this.focusChanged();this.paint();
            });
            source.addEventListener('change',event=>{if(this.source===source)this.options.onDelta?.(JSON.parse(event.data));});
            source.addEventListener('presence',event=>{if(this.source===source){this.peers=JSON.parse(event.data).peers||[];this.paint();}});
            source.addEventListener('access',()=>{if(this.source===source){this.closeSource();this.options.onAccess?.();}});
            source.onerror=()=>{if(this.source===source){this.live=false;this.peers=[];this.paint();this.options.onConnection?.(false);}};
        }
        closeSource(){
            clearTimeout(this.presenceTimer);this.presenceTimer=null;
            if(this.source){this.source.close();this.source=null;}
            const changed=this.live;this.live=false;this.peers=[];this.clearMarks();if(changed)this.options.onConnection?.(false);
        }
        focusChanged(){
            const next=this.enabled?this.options.resolveControl?.(document.activeElement)||null:null;
            if(this.focus&&(!next||next.callId!==this.focus.callId||next.path!==this.focus.path))this.get(this.focus.callId,this.focus.path)?.undo.stopCapturing();
            this.focus=next;
            this.publish(false);this.paint();
        }
        publish(typing){
            if(!this.live||!this.active||!this.user||this.user.role==='viewer')return;
            this.typing=this.typing||typing;
            if(this.presenceTimer)return;
            this.presenceTimer=setTimeout(()=>{
                this.presenceTimer=null;
                const focus=this.focus;
                if(!focus||document.hidden){this.typing=false;this.sendPresence(null);return;}
                const binding=this.get(focus.callId,focus.path),control=focus.control;
                let anchor=null,head=null;
                if(binding&&F.isText(focus.path)&&control===binding.input){anchor=F.position(binding.doc,focus.path,control.selectionStart||0);head=F.position(binding.doc,focus.path,control.selectionEnd||0);}
                this.sendPresence({callId:focus.callId,path:focus.path,anchor,head,typing:!!this.typing});this.typing=false;
            },100);
        }
        sendPresence(position){
            if(!this.live||!this.eventId||this.user?.role==='viewer')return;
            void this.options.api('events/'+encodeURIComponent(this.eventId)+'/presence',{method:'POST',body:JSON.stringify({clientId:this.clientId,...(position||{callId:null})})}).catch(()=>{});
        }
        clearMarks(){
            for(const {target,badge,description,control,carets} of this.marks){
                badge.remove();description.remove();for(const caret of carets)caret.remove();target.classList.remove('has-collaborative-editor');delete target.dataset.collaborativeEditors;
                if(control){const ids=(control.getAttribute('aria-describedby')||'').split(/\s+/).filter(id=>id&&id!==description.id);if(ids.length)control.setAttribute('aria-describedby',ids.join(' '));else control.removeAttribute('aria-describedby');}
            }this.marks=[];
        }
        paint(){
            this.clearMarks();if(!this.enabled||!this.active)return;
            const groups=new Map();
            for(const peer of this.peers){
                if(peer.clientId===this.clientId||peer.expiresAt<=Date.now())continue;
                const key=peer.callId+':'+peer.path;if(!groups.has(key))groups.set(key,[]);groups.get(key).push(peer);
            }
            const announcements=[];
            for(const [key,peers] of groups){
                const first=peers[0],found=this.options.getTarget?.(first.callId,first.path);if(!found?.target||found.target.hidden||found.target.closest('[hidden]'))continue;
                const {target,control}=found,names=[...new Set(peers.map(peer=>peer.username))],badge=document.createElement('span'),description=document.createElement('span');
                target.classList.add('has-collaborative-editor');target.dataset.collaborativeEditors=names.join(', ');
                badge.className='collaborative-editor-badge';badge.dataset.sharedColor=color(first.username);badge.setAttribute('aria-hidden','true');
                const initials=first.username.split(/[\s._-]+/).filter(Boolean).map(part=>part[0]).join('').slice(0,2).toUpperCase();
                badge.textContent=(target.clientWidth&&target.clientWidth<85?initials:first.username)+(names.length>1?' +'+(names.length-1):'');badge.title=names.join(', ')+' editing this field';
                description.className='sr-only';description.id='live-editor-'+this.clientId+'-'+key.replace(/[^\w-]/g,'-');description.textContent=names.join(', ')+' editing this field';
                target.append(badge,description);if(control)control.setAttribute('aria-describedby',[(control.getAttribute('aria-describedby')||''),description.id].filter(Boolean).join(' '));
                const carets=[],binding=this.get(first.callId,first.path);
                if(binding&&control===binding.input&&F.isText(first.path))for(const peer of peers.slice(0,3)){
                    const index=F.resolvePosition(binding.doc,first.path,peer.head);if(index===null)continue;
                    const point=this.caretPoint(control,index,target);if(!point)continue;
                    const caret=document.createElement('span');caret.className='collaborative-caret';caret.dataset.sharedColor=color(peer.username);caret.style.left=point.x+'px';caret.style.top=point.y+'px';caret.style.height=point.height+'px';caret.setAttribute('aria-hidden','true');target.append(caret);carets.push(caret);
                }
                this.marks.push({target,badge,description,control,carets});announcements.push(names.join(', ')+' editing '+(this.options.fieldLabel?.(first.path)||first.path));
            }
            const announcement=announcements.join('. ');if(announcement!==this.lastAnnouncement){this.lastAnnouncement=announcement;this.options.announce?.(announcement);}
        }
        caretPoint(input,index,target){
            if(!input.getBoundingClientRect||!target.getBoundingClientRect)return null;
            const style=getComputedStyle(input),mirror=document.createElement('div');mirror.className='collaborative-caret-mirror';mirror.setAttribute('aria-hidden','true');
            for(const key of ['font','fontFamily','fontSize','fontWeight','lineHeight','letterSpacing','paddingTop','paddingRight','paddingBottom','paddingLeft','textAlign','textIndent','tabSize'])if(style[key])mirror.style[key]=style[key];
            mirror.style.width=input.clientWidth+'px';mirror.style.whiteSpace=input.tagName.toLowerCase()==='textarea'?'pre-wrap':'pre';mirror.textContent=input.value.slice(0,index);
            const point=document.createElement('span');point.textContent=input.value.slice(index)||'\u200b';mirror.append(point);target.append(mirror);
            const a=input.getBoundingClientRect(),b=target.getBoundingClientRect(),height=parseFloat(style.lineHeight)||18;
            const left=point.offsetLeft-(input.scrollLeft||0),top=point.offsetTop-(input.scrollTop||0);mirror.remove();
            if(!Number.isFinite(left)||!Number.isFinite(top)||left<0||top<0||left>input.clientWidth-3||top+height>input.clientHeight+1)return null;
            return {x:a.left-b.left+left+(parseFloat(style.borderLeftWidth)||0),y:a.top-b.top+top+(parseFloat(style.borderTopWidth)||0),height};
        }
    }
    window.DispatchLive={Board};
})();
