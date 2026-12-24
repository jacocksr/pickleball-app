(function () {
  'use strict';
  var P=window.PB.store, states=new Map(), pending=new Set(), timer=null, viewer=null, generation=0;
  var choices=[['fire','🔥','On fire'],['laugh','😂','What just happened?'],['clap','👏','Well played'],['brutal','😬','Brutal'],['rooster','🐓','Rooster Rush']];
  var quickEmoji=['🥳','😎','🤯','🙌','❤️','💪','🏓','💀','🤣','👀','🤝','👑'];
  var rgiEmoji;try{rgiEmoji=new RegExp('^\\p{RGI_Emoji}$','v');}catch(_){}
  function emojiKey(value){
    var emoji=value.trim().normalize('NFC');
    if(!emoji||emoji.length>64)return null;
    if(rgiEmoji&&!rgiEmoji.test(emoji)){
      if(/^[0-9#*]\u20e3$/u.test(emoji))emoji=emoji[0]+'\ufe0f\u20e3';
      else if(Array.from(emoji).length===1)emoji+='\ufe0f';
    }
    // The Worker checks fully qualified Unicode sequences, even on older
    // browsers without the Unicode sets flag.
    if(rgiEmoji&&!rgiEmoji.test(emoji))return null;
    if(!rgiEmoji){
      if(!/\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(emoji))return null;
      if(typeof Intl.Segmenter==='function'&&Array.from(new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(emoji)).length!==1)return null;
    }
    var preset=choices.find(c=>c[1]===emoji);
    return preset?preset[0]:'emoji:'+emoji;
  }
  function describe(kind){
    return choices.find(c=>c[0]===kind)||(kind.startsWith('emoji:')?[kind,kind.slice(6),kind.slice(6)]:null);
  }
  function customChoices(summary){
    return summary?Object.keys(summary.counts).filter(k=>k.startsWith('emoji:')&&summary.counts[k]>0)
      .sort((a,b)=>summary.counts[b]-summary.counts[a]||a.localeCompare(b)).map(describe):[];
  }
  var calm=window.matchMedia('(prefers-reduced-motion: reduce)');
  function el(tag,cls,text){var x=document.createElement(tag);if(cls)x.className=cls;if(text!=null)x.textContent=text;return x;}
  function button(cls,text,fn){var x=el('button',cls,text);x.type='button';if(fn)x.addEventListener('click',fn);return x;}
  function keyFor(g){return g.socialKey||(g.id&&g.source!=='tournament'?'pickup:'+g.id:null);}
  function state(key){if(!states.has(key))states.set(key,{key:key,summary:null,thread:null,open:false,draft:'',editId:null,editDraft:'',confirmId:null,showReactors:false,emojiOpen:false,emojiDraft:'',busy:false,loading:false,error:'',nonce:null,version:0,commentStates:new Map()});return states.get(key);}
  function commentState(parent,c){
    if(!parent.commentStates.has(c.id))parent.commentStates.set(c.id,{parent:parent,id:c.id,summary:null,reactors:[],showReactors:false,emojiOpen:false,emojiDraft:'',busy:false,error:'',guestPrompt:false});
    var s=parent.commentStates.get(c.id);
    s.summary=c.reactions||{counts:Object.fromEntries(choices.map(c=>[c[0],0])),mine:null};
    s.reactors=s.summary.reactors||[];
    return s;
  }
  function cards(s){
    var parent=s.parent||s,selector='.social-card[data-social-key="'+CSS.escape(parent.key)+'"]';
    if(s.parent)selector+=' .social-comment-card[data-comment-id="'+s.id+'"]';
    return Array.from(document.querySelectorAll(selector));
  }
  function isBusy(s){return s.busy||!!(s.parent&&(s.parent.busy||s.parent.loading));}
  function eachReactionState(fn){states.forEach(function(s){fn(s);s.commentStates.forEach(fn);});}
  function setViewer(v){if(v)viewer=v;}
  function count(n,word){return n+' '+word+(n===1?'':'s');}
  function reactionButton(c,s){
    var b=button('social-reaction',null,function(){react(s,c[0],b);});
    b.dataset.reaction=c[0];b.dataset.label=c[2];b.title=c[2];
    var icon=el('span','social-emoji',c[1]);icon.setAttribute('aria-hidden','true');
    b.append(icon,el('span','social-count'));return b;
  }
  function paintCustom(card,s){
    var row=card.querySelector(':scope > .social-custom-row'), all=customChoices(s.summary), shown=all.slice(0,6);
    var mine=s.summary&&all.find(c=>c[0]===s.summary.mine);
    if(mine&&!shown.includes(mine))shown[shown.length-1]=mine;
    var more=all.length-shown.length, sig=JSON.stringify([shown.map(c=>c[0]),more]);
    if(row.dataset.signature!==sig){
      var focus=row.contains(document.activeElement)?document.activeElement.dataset.reaction:null;
      row.replaceChildren(...shown.map(c=>reactionButton(c,s)));
      if(more){
        var extra=button('social-action social-custom-more','+'+more+' more',function(){s.showReactors=true;if(s.parent)repaint(s,false);else toggle(s,true);});
        extra.setAttribute('aria-label','See '+more+' more emoji reactions');row.appendChild(extra);
      }
      row.dataset.signature=sig;
      if(focus){var next=Array.from(row.querySelectorAll('.social-reaction')).find(b=>b.dataset.reaction===focus);(next||card.querySelector(':scope > .social-bar .social-add-emoji')).focus({preventScroll:true});}
    }
    row.hidden=!all.length;
  }
  function paintPicker(card,s){
    var trigger=card.querySelector(':scope > .social-bar .social-add-emoji'), picker=card.querySelector(':scope > .social-emoji-picker');
    trigger.setAttribute('aria-expanded',String(s.emojiOpen));trigger.disabled=isBusy(s)||s.loading;
    // Don't create a dozen hidden buttons for every historical game. Mount
    // the picker only for the game the player actually opens.
    if(!picker.firstElementChild){if(!s.emojiOpen)return;mountPicker(picker,s);}
    var input=picker.querySelector('input'), submit=picker.querySelector('[type=submit]'), hint=picker.querySelector('.social-emoji-hint');
    if(input.value!==s.emojiDraft)input.value=s.emojiDraft;
    var kind=emojiKey(s.emojiDraft), invalid=!!s.emojiDraft.trim()&&!kind;
    submit.disabled=isBusy(s)||s.loading||!kind;input.setAttribute('aria-invalid',String(invalid));
    hint.textContent=invalid?'Choose just one emoji.':'Use your keyboard’s emoji key or paste an emoji.';
    hint.classList.toggle('error',invalid);
    picker.querySelectorAll('.social-emoji-quick').forEach(b=>b.disabled=isBusy(s)||s.loading);
  }
  function paintToolbar(card,s){
    var summary=s.summary;
    paintPicker(card,s);paintCustom(card,s);
    card.querySelectorAll(':scope > .social-bar .social-reaction,:scope > .social-custom-row .social-reaction').forEach(function(b){
      var kind=b.dataset.reaction, n=summary?(summary.counts[kind]||0):0;
      b.querySelector('.social-count').textContent=n?String(n):'';
      b.setAttribute('aria-pressed',String(!!summary&&summary.mine===kind));
      b.setAttribute('aria-label',b.dataset.label+(summary?', '+count(n,'reaction'):''));
      b.disabled=isBusy(s);
    });
    if(s.parent){paintCommentAux(card,s);return;}
    var toggle=card.querySelector('.social-toggle');
    toggle.setAttribute('aria-expanded',String(s.open));
    toggle.querySelector('.social-comment-count').textContent=summary&&summary.comments?String(summary.comments):'';
    toggle.setAttribute('aria-label',(s.open?'Hide':'Show')+' comments'+(summary?', '+count(summary.comments,'comment'):''));
    toggle.classList.toggle('active',s.open);
    var status=card.querySelector('.social-inline-status');status.hidden=s.open||!s.error;status.textContent=s.error;
  }
  function repaint(s,panel){cards(s).forEach(function(card){paintToolbar(card,s);if(panel&&s.open&&!s.parent)renderPanel(card,s);});}
  function repaintCommentTree(parent){repaint(parent,false);parent.commentStates.forEach(s=>repaint(s,false));}
  function reactorList(summary,reactors){
    var people=el('div','social-reactors');
    choices.concat(customChoices(summary)).forEach(function(c){
      var list=reactors.filter(r=>r.reaction===c[0]);
      if(!list.length)return;
      people.appendChild(el('small','social-reaction-title',c[1]+(c[0].startsWith('emoji:')?'':' '+c[2])+' · '+summary.counts[c[0]]));
      var row=el('div','social-reactor-list');list.forEach(r=>row.appendChild(displayAuthor(r.author)));people.appendChild(row);
    });
    if(reactors.length<Object.values(summary.counts).reduce((a,b)=>a+b,0))people.appendChild(el('p','muted hint','Showing the most recent reactions.'));
    return people;
  }
  function paintCommentAux(card,s){
    var aux=card.querySelector(':scope > .social-comment-aux');
    var who=aux.querySelector('.social-who');
    var visible=s.summary&&Object.values(s.summary.counts).some(n=>n>0);
    who.hidden=!visible;who.textContent=s.showReactors?'Hide reactions':'See who reacted';
    who.setAttribute('aria-expanded',String(!!visible&&s.showReactors));
    var list=aux.querySelector('.social-comment-reactors');list.hidden=!visible||!s.showReactors;
    if(!list.hidden)list.replaceChildren(reactorList(s.summary,s.reactors));
    else list.replaceChildren();
    var prompt=aux.querySelector('.social-guest');prompt.hidden=!s.guestPrompt||!!(viewer&&viewer.canPost);
    if(!prompt.hidden){prompt.querySelector('p').textContent=viewer&&viewer.signedIn?'Link your player to react.':'Sign in to react.';prompt.querySelector('a').textContent=viewer&&viewer.signedIn?'Link my player':'Go to Profile';}
    var status=card.querySelector(':scope > .social-inline-status');status.hidden=!s.error;status.textContent=s.error;
  }
  function commentControls(parent,c){
    var s=commentState(parent,c),card=el('div','social-comment-card');card.dataset.commentId=c.id;
    card.setAttribute('role','group');card.setAttribute('aria-label','Reactions to comment');
    var aux=el('div','social-comment-aux'),who=button('social-who','See who reacted',function(){s.showReactors=!s.showReactors;repaint(s,false);});
    var list=el('div','social-comment-reactors');list.hidden=true;
    var prompt=el('div','social-guest');prompt.hidden=true;var a=el('a','social-action','Go to Profile');a.href='#profile';prompt.append(el('p','muted hint'),a);
    aux.append(who,list,prompt);
    mountReactionBar(card,s);card.appendChild(aux);paintToolbar(card,s);return card;
  }
  function displayAuthor(a){return window.PB.identity.node({id:a.id||0,name:a.name},{compact:true});}
  function notice(panel,text,error){if(!text)return;var n=el('p','social-status'+(error?' error':''),text);n.setAttribute('role','status');panel.appendChild(n);}
  function time(ts){return new Date(ts).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});}
  function typed(area,fn){area.addEventListener('input',function(){fn(area.value);});}
  function inputBox(value,label){var area=el('textarea','social-input');area.value=value;area.maxLength=500;area.rows=2;area.placeholder='Keep it friendly…';area.setAttribute('aria-label',label);return area;}
  function write(s,body,done){
    if(s.busy)return Promise.resolve(false);
    s.busy=true;s.error='';s.version++;repaint(s,true);
    var epoch=generation;
    return P.socialWrite(Object.assign({key:s.key},body)).then(function(result){
      if(epoch!==generation)return false;
      setViewer(result.viewer);s.thread=result;s.summary=result.summary;
      if(done)done();
      return true;
    }).catch(function(err){if(epoch===generation)s.error=err.message;return false;}).finally(function(){s.busy=false;repaint(s,true);});
  }
  function load(s,before){
    if(s.loading||s.busy)return Promise.resolve();
    s.loading=true;s.error='';var version=++s.version;repaint(s,true);
    var epoch=generation;
    return P.socialThread(s.key,before).then(function(result){
      if(epoch!==generation||version!==s.version)return;
      if(before&&s.thread){
        var ids=new Set(s.thread.comments.map(c=>c.id));
        result.comments=s.thread.comments.concat(result.comments.filter(c=>!ids.has(c.id)));
      }
      setViewer(result.viewer);s.thread=result;s.summary=result.summary;
    }).catch(function(err){if(epoch===generation&&version===s.version)s.error=err.message;}).finally(function(){s.loading=false;repaint(s,true);});
  }
  function renderPanel(card,s){
    var inner=card.querySelector('.social-inner'), active=document.activeElement;
    var focus=inner.contains(active)&&active.matches('textarea')?{label:active.getAttribute('aria-label'),start:active.selectionStart,end:active.selectionEnd}:null;
    inner.replaceChildren();
    if(s.summary&&Object.values(s.summary.counts).some(n=>n>0)){
      var who=button('social-who',s.showReactors?'Hide reactions':'See who reacted',function(){s.showReactors=!s.showReactors;repaint(s,true);});
      who.setAttribute('aria-expanded',String(s.showReactors));inner.appendChild(who);
      if(s.showReactors&&s.thread){
        inner.appendChild(reactorList(s.summary,s.thread.reactors));
      }
    }
    var head=el('div','social-thread-head');head.appendChild(el('strong',null,'Post-game banter'));head.appendChild(el('small','muted',s.summary?count(s.summary.comments,'comment'):''));inner.appendChild(head);
    if(!s.thread&&s.loading)notice(inner,'Loading the conversation…');
    if(s.thread){
      if(!s.thread.comments.length)notice(inner,'No comments yet. Start the banter!');
      s.thread.comments.forEach(function(c){
        var article=el('article','social-comment');article.dataset.commentId=c.id;
        var header=el('div','social-comment-head');header.appendChild(displayAuthor(c.author));header.appendChild(el('small','muted',time(c.createdAt)+(c.editedAt?' · Edited':'')));article.appendChild(header);
        if(s.editId===c.id&&c.canEdit){
          var area=inputBox(s.editDraft,'Edit comment');area.disabled=s.busy;typed(area,v=>{s.editDraft=v;save.disabled=s.busy||!v.trim();});article.appendChild(area);
          var editActions=el('div','social-actions');
          var save=button('social-action primary','Save',function(){write(s,{action:'edit',id:c.id,body:s.editDraft},function(){s.editId=null;s.editDraft='';});});save.disabled=s.busy||!s.editDraft.trim();
          editActions.append(save,button('social-action','Cancel',function(){s.editId=null;s.editDraft='';repaint(s,true);}));article.appendChild(editActions);
        }else{
          article.appendChild(el('p','social-comment-body',c.body));
          article.appendChild(commentControls(s,c));
          if(c.canEdit||c.canDelete){
            var actions=el('div','social-actions');
            if(c.canEdit)actions.appendChild(button('social-action','Edit',function(){if(s.commentStates.has(c.id))setEmojiOpen(s.commentStates.get(c.id),false,false);s.editId=c.id;s.editDraft=c.body;s.confirmId=null;repaint(s,true);cards(s).filter(n=>n.offsetWidth).at(0)?.querySelector('textarea[aria-label="Edit comment"]')?.focus();}));
            if(c.canDelete)actions.appendChild(button('social-action danger',c.canEdit?'Delete':'Remove',function(){s.confirmId=s.confirmId===c.id?null:c.id;s.editId=null;repaint(s,true);}));
            article.appendChild(actions);
          }
        }
        if(s.confirmId===c.id&&c.canDelete){
          var confirm=el('div','social-confirm');confirm.appendChild(el('p',null,'Remove this comment?'));
          var yes=button('social-action danger','Confirm removal',function(){write(s,{action:'delete',id:c.id},function(){s.confirmId=null;});});
          var no=button('social-action','Cancel',function(){s.confirmId=null;repaint(s,true);});yes.disabled=s.busy;confirm.append(yes,no);article.appendChild(confirm);
        }
        inner.appendChild(article);
      });
      if(s.thread.nextBefore){var older=button('social-action social-older',s.loading?'Loading…':'Load older comments',function(){load(s,s.thread.nextBefore);});older.disabled=s.loading||s.busy;inner.appendChild(older);}
    }
    if(viewer&&viewer.canPost){
      var form=el('form','social-compose'), area=inputBox(s.draft,'Write a comment'), actions=el('div','social-compose-actions');
      area.disabled=s.busy;var meter=el('small','muted',s.draft.length+'/500');
      var submit=el('button','social-action primary','Post comment');submit.type='submit';submit.disabled=s.busy||!s.draft.trim();
      typed(area,function(v){s.draft=v;meter.textContent=v.length+'/500';submit.disabled=s.busy||!v.trim();if(s.nonce&&s.nonce.body!==v)s.nonce=null;});
      actions.append(meter,submit);form.append(area,actions);inner.appendChild(form);
      form.addEventListener('submit',function(e){e.preventDefault();if(!s.draft.trim()||s.busy)return;
        if(!s.nonce)s.nonce={id:crypto.randomUUID().replace(/-/g,''),body:s.draft};
        write(s,{action:'comment',body:s.draft,clientId:s.nonce.id},function(){s.draft='';s.nonce=null;});
      });
    }else if(viewer){
      var guest=el('div','social-guest');guest.appendChild(el('p','muted hint',viewer.signedIn?'Link your player to react or comment.':'Sign in to react or join the banter.'));
      var link=el('a','social-action',viewer.signedIn?'Link my player':'Go to Profile');link.href='#profile';guest.appendChild(link);inner.appendChild(guest);
    }
    if(s.error){
      notice(inner,s.error,true);
      if(!s.thread){var retry=button('social-action','Try again',function(){load(s);});inner.appendChild(retry);}
    }
    if(s.busy)inner.setAttribute('aria-busy','true');else inner.removeAttribute('aria-busy');
    if(focus&&!s.busy){var next=Array.from(inner.querySelectorAll('textarea')).find(t=>t.getAttribute('aria-label')===focus.label);if(next){next.focus({preventScroll:true});next.setSelectionRange(focus.start,focus.end);}}
  }
  function revealPanel(card,s,animate){
    var panel=card.querySelector('.social-panel');
    if(panel.motion){panel.motion.cancel();panel.motion=null;}
    if(s.open){
      panel.hidden=false;panel.inert=false;renderPanel(card,s);
      if(animate&&!calm.matches&&panel.animate){
        panel.style.overflow='hidden';
        panel.motion=panel.animate([{height:'0px',opacity:0},{height:panel.scrollHeight+'px',opacity:1}],{duration:260,easing:'cubic-bezier(.22,.61,.36,1)'});
        panel.motion.onfinish=function(){panel.style.overflow='';panel.motion=null;};
      }else panel.style.overflow='';
    }else{
      panel.inert=true;
      if(!panel.hidden&&animate&&!calm.matches&&panel.animate){
        panel.style.overflow='hidden';
        panel.motion=panel.animate([{height:panel.getBoundingClientRect().height+'px',opacity:1},{height:'0px',opacity:0}],{duration:220,easing:'cubic-bezier(.4,.1,.2,1)'});
        panel.motion.onfinish=function(){panel.hidden=true;panel.style.overflow='';panel.motion=null;};
      }else {panel.hidden=true;panel.style.overflow='';}
    }
  }
  function toggle(s,open){
    s.open=open;
    if(!open)s.commentStates.forEach(c=>setEmojiOpen(c,false,false));
    cards(s).forEach(function(card){paintToolbar(card,s);revealPanel(card,s,true);});
    if(open)load(s);
  }
  function revealEmoji(card,s,animate){
    var picker=card.querySelector(':scope > .social-emoji-picker');
    if(picker.motion){picker.motion.cancel();picker.motion=null;}
    picker.inert=!s.emojiOpen;
    if(s.emojiOpen)picker.hidden=false;
    if(animate&&!calm.matches&&picker.animate&&!picker.hidden){
      var height=picker.scrollHeight, open=s.emojiOpen;
      picker.style.overflow='hidden';
      picker.motion=picker.animate(open?[{height:'0px',opacity:0},{height:height+'px',opacity:1}]:[{height:picker.getBoundingClientRect().height+'px',opacity:1},{height:'0px',opacity:0}],{duration:open?260:220,easing:'cubic-bezier(.4,.1,.2,1)'});
      picker.motion.onfinish=function(){picker.hidden=!open;picker.style.overflow='';picker.motion=null;};
    }else{picker.hidden=!s.emojiOpen;picker.style.overflow='';}
  }
  function setEmojiOpen(s,open,animate){
    if(open)eachReactionState(function(other){if(other!==s&&other.emojiOpen)setEmojiOpen(other,false,animate);});
    s.emojiOpen=open;
    cards(s).forEach(function(card){
      if(!open&&card.querySelector(':scope > .social-emoji-picker').contains(document.activeElement)){
        var trigger=card.querySelector(':scope > .social-bar .social-add-emoji');
        if(trigger.disabled)requestAnimationFrame(function(){if(card.isConnected&&document.activeElement===document.body)trigger.focus({preventScroll:true});});
        else trigger.focus({preventScroll:true});
      }
      paintPicker(card,s);revealEmoji(card,s,animate);
    });
  }
  function openEmoji(s){
    if(isBusy(s)||s.loading)return;
    if(s.parent&&(!viewer||!viewer.canPost)){s.guestPrompt=true;repaint(s,false);return;}
    if(!viewer||!s.summary){load(s).then(function(){if(viewer&&viewer.canPost&&s.summary)setEmojiOpen(s,true,true);else toggle(s,true);});return;}
    if(!viewer.canPost){toggle(s,true);return;}
    setEmojiOpen(s,!s.emojiOpen,true);
  }
  function chooseEmoji(s,kind,b){
    if(!kind||isBusy(s))return;
    react(s,kind,b,function(){s.emojiDraft='';setEmojiOpen(s,false,true);});
  }
  function mountPicker(picker,s){
    var inner=el('div','social-emoji-inner');
    var heading=el('div','social-emoji-heading');heading.append(el('strong',null,'Pick a reaction'),button('social-action social-emoji-close','Done',function(){setEmojiOpen(s,false,true);}));
    var quick=el('div','social-emoji-grid');
    quickEmoji.forEach(function(emoji){
      var b=button('social-emoji-quick',emoji,function(){chooseEmoji(s,emojiKey(emoji),b);});
      b.setAttribute('aria-label','React with '+emoji);quick.appendChild(b);
    });
    var form=el('form','social-emoji-form'), input=el('input','social-emoji-input');
    input.type='text';input.maxLength=64;input.autocomplete='off';input.setAttribute('autocapitalize','off');input.spellcheck=false;
    input.placeholder='Choose Your Own';input.setAttribute('aria-label','Your emoji');input.setAttribute('enterkeyhint','done');
    var submit=el('button','social-action primary','React');submit.type='submit';
    input.addEventListener('input',function(){s.emojiDraft=input.value;cards(s).forEach(c=>paintPicker(c,s));});
    form.addEventListener('submit',function(e){e.preventDefault();chooseEmoji(s,emojiKey(s.emojiDraft),submit);});
    form.append(input,submit);inner.append(heading,quick,form,el('p','social-emoji-hint','Use your keyboard’s emoji key or paste an emoji.'));picker.appendChild(inner);
    picker.addEventListener('keydown',function(e){if(e.key==='Escape'){e.preventDefault();setEmojiOpen(s,false,true);}});
  }
  function reactComment(s,kind,b,done){
    if(isBusy(s)||s.parent.loading)return;
    if(!viewer||!viewer.canPost){s.guestPrompt=true;repaint(s,false);return;}
    var parent=s.parent,next=s.summary.mine===kind?null:kind,epoch=generation;
    if(!calm.matches&&b&&b.animate)b.animate([{transform:'scale(.94)'},{transform:'scale(1.14)'},{transform:'scale(1)'}],{duration:300,easing:'ease-out'});
    s.busy=true;parent.busy=true;parent.version++;s.error='';repaintCommentTree(parent);
    P.socialWrite({key:parent.key,action:'react-comment',id:s.id,reaction:next}).then(function(result){
      if(epoch!==generation)return;
      setViewer(result.viewer);s.summary=result.reactions;s.reactors=result.reactions.reactors;
      var comment=parent.thread&&parent.thread.comments.find(c=>c.id===s.id);
      if(comment)comment.reactions=result.reactions;
      if(done)done();
    }).catch(function(err){if(epoch===generation)s.error=err.message;}).finally(function(){s.busy=false;parent.busy=false;repaintCommentTree(parent);});
  }
  function react(s,kind,b,done){
    if(s.parent){reactComment(s,kind,b,done);return;}
    if(isBusy(s)||s.loading)return;
    if(!viewer||!s.summary){load(s).then(function(){if(viewer&&viewer.canPost&&s.summary)react(s,kind,b,done);else if(!s.open)toggle(s,true);});return;}
    if(!viewer.canPost){toggle(s,true);return;}
    var next=s.summary.mine===kind?null:kind;
    if(!calm.matches&&b&&b.animate)b.animate([{transform:'scale(.94)'},{transform:'scale(1.14)'},{transform:'scale(1)'}],{duration:300,easing:'ease-out'});
    write(s,{action:'react',reaction:next},done);
  }
  function queue(s){
    pending.add(s.key);if(timer)return;
    timer=setTimeout(flush,40);
  }
  function flush(){
    timer=null;var keys=Array.from(pending).slice(0,20),epoch=generation;keys.forEach(k=>pending.delete(k));var versions=new Map(keys.map(k=>[k,state(k).version]));
    if(!keys.length)return;
    P.socialSummary(keys).then(function(r){
      if(epoch!==generation)return;
      setViewer(r.viewer);keys.forEach(function(k){var s=state(k);if(!s.busy&&!s.loading&&s.version===versions.get(k)){s.summary=r.summaries[k];repaint(s,false);}});
    }).catch(function(){/* Counts are optional; tapping a thread can retry. */});
    if(pending.size)timer=setTimeout(flush,60);
  }
  var observer=typeof IntersectionObserver==='function'?new IntersectionObserver(function(entries){
    entries.forEach(function(entry){if(!entry.target.isConnected){observer.unobserve(entry.target);return;}if(entry.isIntersecting){observer.unobserve(entry.target);queue(state(entry.target.dataset.socialKey));}});
  },{rootMargin:'150px'}):null;
  if(observer&&typeof MutationObserver==='function')new MutationObserver(function(records){
    records.forEach(r=>r.removedNodes.forEach(function(node){if(node.nodeType!==1)return;if(node.matches('.social-card'))observer.unobserve(node);node.querySelectorAll('.social-card').forEach(c=>observer.unobserve(c));}));
  }).observe(document.body,{childList:true,subtree:true});
  function mountReactionBar(card,s){
    var bar=el('div','social-bar');
    choices.forEach(c=>bar.appendChild(reactionButton(c,s)));
    var add=button('social-add-emoji',null,function(){openEmoji(s);});
    add.setAttribute('aria-label','Add custom emoji reaction');add.title='Add custom emoji reaction';
    var addIcon=document.createElementNS('http://www.w3.org/2000/svg','svg');
    addIcon.setAttribute('viewBox','0 0 24 24');addIcon.setAttribute('aria-hidden','true');
    var addPath=document.createElementNS(addIcon.namespaceURI,'path');
    addPath.setAttribute('d','M12 5v14M5 12h14');addIcon.appendChild(addPath);add.appendChild(addIcon);bar.appendChild(add);
    var status=el('p','social-inline-status social-status error');status.hidden=true;status.setAttribute('role','status');
    var picker=el('div','social-emoji-picker');picker.hidden=!s.emojiOpen;picker.inert=!s.emojiOpen;
    card.append(bar,el('div','social-custom-row'),status,picker);return bar;
  }
  function wrap(row,g){
    var key=keyFor(g);if(!key)return row;
    var s=state(key), wrapper=el('div','social-game'), card=el('div','social-card');
    card.dataset.socialKey=key;var bar=mountReactionBar(card,s);
    var t=button('social-toggle',null,function(){toggle(s,!s.open);});
    var svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
    var p=document.createElementNS(svg.namespaceURI,'path');p.setAttribute('d','M21 11.5a8.5 8.5 0 0 1-8.5 8.5H4l1.7-4.1A8.5 8.5 0 1 1 21 11.5Z');svg.appendChild(p);t.append(svg,el('span','social-comment-count'),el('span','social-chevron'));bar.appendChild(t);
    var panel=el('div','social-panel'), inner=el('div','social-inner');panel.appendChild(inner);panel.hidden=!s.open;panel.inert=!s.open;
    card.appendChild(panel);wrapper.append(row,card);paintToolbar(card,s);
    if(s.open)renderPanel(card,s);
    queueMicrotask(function(){if(!card.isConnected)return;if(observer)observer.observe(card);else queue(s);if(s.open&&card.offsetWidth)load(s);});
    return wrapper;
  }
  function refreshVisible(){
    if(document.hidden)return;
    document.querySelectorAll('.social-card').forEach(function(card){
      if(!card.offsetWidth)return;var r=card.getBoundingClientRect();if(r.bottom<0||r.top>innerHeight)return;
      var s=state(card.dataset.socialKey);queue(s);
      if(s.open&&!s.busy&&!s.loading&&!s.editId&&!s.confirmId&&!card.contains(document.activeElement))load(s);
    });
  }
  function resetViewer(){
    generation++;viewer=null;pending.clear();
    states.forEach(function(s){s.version++;s.summary=null;s.thread=null;s.draft='';s.editDraft='';s.editId=null;s.confirmId=null;s.nonce=null;s.emojiDraft='';s.commentStates.forEach(c=>setEmojiOpen(c,false,false));s.commentStates.clear();setEmojiOpen(s,false,false);repaint(s,true);});
    refreshVisible();
  }
  window.PB.social={wrap:wrap,resetViewer:resetViewer};
  setInterval(refreshVisible,30000);
  document.addEventListener('visibilitychange',refreshVisible);
})();
