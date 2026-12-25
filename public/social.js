(function () {
  'use strict';
  var P=window.PB.store, states=new Map(), pending=new Set(), timer=null, viewer=null, generation=0;
  var choices=[['fire','🔥','On fire'],['laugh','😂','What just happened?'],['clap','👏','Well played'],['brutal','😬','Brutal'],['rooster','🐓','Rooster Rush']];
  var quickEmoji=[
    ['🥳','Party in the kitchen'],['😎','Cool as a cucumber'],['🤯','Mind blown'],
    ['🙌','Raise the paddles!'],['❤️','For the love of dink'],['💪','Paddle power'],
    ['🏓','Game on'],['💀','Rest in pickle'],['🤣','Absolutely pickled'],
    ['👀','Scouting the rematch'],['🤝','Respect the rally'],['👑','Court royalty']
  ].map(function(c){return ['emoji:'+c[0],c[0],c[1]];});
  var quickKeys=new Set(quickEmoji.map(c=>c[0]));
  // Shuffle once per cycle and keep each match's invitation stable throughout
  // this page session, including background refreshes and reopening comments.
  var emptyPrompts=[
    "No comments yet. Start the banter!",
    "The score is settled. The banter isn't.",
    "Quiet as the kitchen. Who's serving the first comment?",
    "Let's hear the post-match highlight reel!",
    "Paddles down, opinions up. Your serve!",
    "A little friendly smack talk never hurt a dink.",
    "Got a rally worth bragging about? Drop it here.",
    "The scoreboard told its side. What's yours?",
    "One more rally, this time with words.",
    "Don't let the conversation go out of bounds!",
    "Who brought the heat? Give them a shout.",
    "Any questionable bounces? The court is listening.",
    "Time for the unofficial post-game press conference.",
    "The kitchen is closed. The comment section is open.",
    "Good game? Great excuse? Let's hear it.",
    "All dinks, no dialogue? Surely not!",
    "The pickleball can rest. The banter doesn't have to.",
    "Nominate the shot of the match!",
    "Claim your moral victory. No replay required.",
    "Fresh court gossip? Keep it friendly.",
    "Give your partner some glory. Or a little grief.",
    "Break the silence like an overhead smash.",
    "Rematch requests and humble brags welcome.",
    "Which point will you still be talking about tomorrow?",
    "The first comment is an ace. Your serve!"
  ], promptDeck=[], lastPrompt=null;
  function emptyPrompt(s){
    if(s.emptyPrompt)return s.emptyPrompt;
    if(!promptDeck.length){
      promptDeck=emptyPrompts.slice();
      for(var i=promptDeck.length-1;i>0;i--){
        var j=Math.floor(Math.random()*(i+1));
        var temp=promptDeck[i];promptDeck[i]=promptDeck[j];promptDeck[j]=temp;
      }
      // Avoid an immediate repeat across shuffle cycles.
      var last=promptDeck.length-1;
      if(promptDeck[last]===lastPrompt){var swap=promptDeck[0];promptDeck[0]=promptDeck[last];promptDeck[last]=swap;}
    }
    lastPrompt=promptDeck.pop();
    return s.emptyPrompt=lastPrompt;
  }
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
    return choices.find(c=>c[0]===kind)||quickEmoji.find(c=>c[0]===kind)||(kind.startsWith('emoji:')?[kind,kind.slice(6),kind.slice(6)]:null);
  }
  function customChoices(summary){
    return summary?Object.keys(summary.counts).filter(k=>k.startsWith('emoji:')&&summary.counts[k]>0)
      .sort((a,b)=>summary.counts[b]-summary.counts[a]||a.localeCompare(b)).map(describe):[];
  }
  var calm=window.matchMedia('(prefers-reduced-motion: reduce)');
  function el(tag,cls,text){var x=document.createElement(tag);if(cls)x.className=cls;if(text!=null)x.textContent=text;return x;}
  function button(cls,text,fn){var x=el('button',cls,text);x.type='button';if(fn)x.addEventListener('click',fn);return x;}
  function keyFor(g){return g.socialKey||(g.id&&g.source!=='tournament'?'pickup:'+g.id:null);}
  function state(key){if(!states.has(key))states.set(key,{key:key,summary:null,thread:null,loadedOlder:false,open:false,draft:'',editId:null,editDraft:'',confirmId:null,showReactors:false,emojiOpen:false,emojiDraft:'',busy:false,loading:false,error:'',nonce:null,version:0,commentStates:new Map()});return states.get(key);}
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
    var b=button('social-reaction',null,function(){chooseEmoji(s,c[0],b);});
    b.dataset.reaction=c[0];b.dataset.label=c[2];b.title=c[2];
    var icon=el('span','social-emoji',c[1]);icon.setAttribute('aria-hidden','true');
    b.append(icon,el('span','social-count'));return b;
  }
  function paintCustom(card,s){
    var row=card.querySelector('.social-emoji-picker .social-custom-row'), all=customChoices(s.summary).filter(c=>!quickKeys.has(c[0])), shown=all.slice(0,6);
    var mine=s.summary&&all.find(c=>c[0]===s.summary.mine);
    if(mine&&!shown.includes(mine))shown[shown.length-1]=mine;
    var more=all.length-shown.length, sig=JSON.stringify([shown.map(c=>c[0]),more]);
    if(row.dataset.signature!==sig){
      var focus=row.contains(document.activeElement)?document.activeElement.dataset.reaction:null;
      row.replaceChildren(...shown.map(c=>reactionButton(c,s)));
      if(more){
        var extra=button('social-action social-custom-more','+'+more+' more',function(){setReactorsOpen(s,true,true);});
        extra.setAttribute('aria-label','See '+more+' more emoji reactions');row.appendChild(extra);
      }
      row.dataset.signature=sig;
      if(focus){var next=Array.from(row.querySelectorAll('.social-reaction')).find(b=>b.dataset.reaction===focus);(next||card.querySelector(':scope > .social-bar .social-add-emoji')).focus({preventScroll:true});}
    }
    row.hidden=!all.length;
  }
  function paintSummary(card,s){
    var trigger=card.querySelector(':scope > .social-bar .social-add-emoji'), summary=s.summary;
    var counts=summary?Object.entries(summary.counts).filter(([k,n])=>n>0):[];
    counts.sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]));
    var total=counts.reduce((sum,r)=>sum+r[1],0), shown=counts.slice(0,3);
    var mine=summary&&counts.find(r=>r[0]===summary.mine);
    if(mine&&!shown.includes(mine))shown[shown.length-1]=mine;
    var icons=trigger.querySelector('.social-summary-icons');
    icons.replaceChildren(...(total?shown.map(r=>describe(r[0])[1]):['🙂']).map(emoji=>el('span','social-preview-emoji',emoji)));
    trigger.querySelector('.social-summary-label').textContent=total?String(total):'React';
    trigger.classList.toggle('has-reactions',!!total);
    trigger.classList.toggle('has-mine',!!mine);
    trigger.setAttribute('aria-label',(s.emojiOpen?'Hide':'Show')+' reactions'+(summary?', '+count(total,'reaction'):'')+(mine?', your reaction '+describe(mine[0])[1]:''));
    trigger.setAttribute('aria-expanded',String(s.emojiOpen));
    trigger.disabled=isBusy(s)||s.loading;
  }
  function paintPicker(card,s){
    var picker=card.querySelector(':scope > .social-emoji-picker');
    // Mount the options only after the compact summary is first tapped.
    if(!picker.firstElementChild){if(!s.emojiOpen)return;mountPicker(picker,s);}
    var input=picker.querySelector('input'), submit=picker.querySelector('[type=submit]'), hint=picker.querySelector('.social-emoji-hint');
    var canPost=!!(viewer&&viewer.canPost);
    picker.querySelector('.social-picker-options').hidden=!canPost;
    var guest=picker.querySelector('.social-picker-guest');guest.hidden=canPost;
    guest.querySelector('p').textContent=viewer&&viewer.signedIn?'Link your player to react.':'Sign in to react.';
    guest.querySelector('a').textContent=viewer&&viewer.signedIn?'Link my player':'Go to Profile';
    if(input.value!==s.emojiDraft)input.value=s.emojiDraft;
    var kind=emojiKey(s.emojiDraft), invalid=!!s.emojiDraft.trim()&&!kind;
    submit.disabled=isBusy(s)||s.loading||!kind;input.setAttribute('aria-invalid',String(invalid));
    hint.textContent=invalid?'Choose just one emoji.':'Use your keyboard’s emoji key or paste an emoji.';
    hint.classList.toggle('error',invalid);
    paintCustom(card,s);
    picker.querySelectorAll('[data-reaction]').forEach(function(b){
      var kind=b.dataset.reaction,n=s.summary?(s.summary.counts[kind]||0):0;
      var badge=b.querySelector('.social-count');if(badge)badge.textContent=n?String(n):'';
      b.setAttribute('aria-pressed',String(!!s.summary&&s.summary.mine===kind));
      b.setAttribute('aria-label',b.dataset.label+(s.summary?', '+count(n,'reaction'):''));
      b.disabled=isBusy(s)||s.loading||!canPost;
    });
    var selected=picker.querySelector('.social-selected-reaction'), mine=s.summary&&s.summary.mine&&describe(s.summary.mine);
    var selectionText=mine?'Your reaction: '+mine[1]+(mine[2]===mine[1]?'':' '+mine[2]):'';
    selected.hidden=!mine;if(selected.textContent!==selectionText)selected.textContent=selectionText;
  }
  function paintReactors(card,s,animate){
    var who=card.querySelector(':scope > .social-bar .social-who');
    var list=card.querySelector(':scope > .social-picker-reactors');
    var has=!!(s.summary&&Object.values(s.summary.counts).some(n=>n>0));
    if(!has)s.showReactors=false;
    var open=has&&s.showReactors, wasOpen=!list.inert;
    var previousHeight=list.hidden?0:list.getBoundingClientRect().height;
    function clear(){list.replaceChildren();delete list.dataset.signature;}
    who.hidden=!has;who.textContent=open?'Hide reactions':'See who reacted';
    who.setAttribute('aria-expanded',String(open));
    if(open){
      var reactors=s.parent?s.reactors:(s.thread&&s.thread.reactors);
      var signature=JSON.stringify([s.summary.counts,reactors,s.error]);
      if(list.dataset.signature!==signature){
        list.dataset.signature=signature;
        list.replaceChildren(reactors?reactorList(s.summary,reactors):el('p','social-status',s.error?'Could not load reactions. Tap to retry.':'Loading reactions…'));
      }
    }
    // Morph a loading placeholder into its populated list, too, without
    // restarting an unchanged disclosure during periodic summary updates.
    var resized=open&&wasOpen&&!list.hidden&&Math.abs(list.scrollHeight-(list.motion?list.targetHeight:previousHeight))>1;
    if(open!==wasOpen||resized){
      var from=previousHeight;
      if(list.motion){list.motion.cancel();list.motion=null;}
      list.inert=!open;
      if(open)list.hidden=false;
      if((animate||resized)&&!calm.matches&&list.animate&&!list.hidden){
        list.style.overflow='hidden';
        list.targetHeight=open?list.scrollHeight:0;
        var a=list.animate([{height:from+'px',opacity:open&&!wasOpen?0:1},{height:list.targetHeight+'px',opacity:open?1:0}],{duration:open?240:200,easing:'cubic-bezier(.22,.61,.36,1)'});
        list.motion=a;a.onfinish=function(){if(list.motion!==a)return;list.hidden=!open;list.style.overflow='';list.motion=null;if(!open)clear();};
      }else{list.hidden=!open;list.style.overflow='';if(!open)clear();}
    }else if(!list.motion){list.hidden=!open;if(!open)clear();}
  }
  function setReactorsOpen(s,open,animate){
    if(open){
      eachReactionState(function(other){
        // The picker and reactor list can coexist for the same match/comment.
        if(other===s)return;
        if(other.emojiOpen)setEmojiOpen(other,false,animate);
        if(other.showReactors)setReactorsOpen(other,false,animate);
      });
    }
    s.showReactors=open;
    cards(s).forEach(card=>paintReactors(card,s,animate));
    if(open&&!s.parent)load(s);
  }
  function paintToolbar(card,s){
    var summary=s.summary;
    paintSummary(card,s);paintPicker(card,s);paintReactors(card,s,false);
    if(s.parent){
      var commentStatus=card.querySelector(':scope > .social-inline-status');commentStatus.hidden=!s.error;commentStatus.textContent=s.error;
      return;
    }
    var toggle=card.querySelector('.social-toggle');
    toggle.setAttribute('aria-expanded',String(s.open));
    toggle.querySelector('.social-comment-count').textContent=summary&&summary.comments?String(summary.comments):'Comment';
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
      people.appendChild(el('small','social-reaction-title',c[1]+(c[2]===c[1]?'':' '+c[2])+' · '+summary.counts[c[0]]));
      var row=el('div','social-reactor-list');list.forEach(r=>row.appendChild(displayAuthor(r.author)));people.appendChild(row);
    });
    if(reactors.length<Object.values(summary.counts).reduce((a,b)=>a+b,0))people.appendChild(el('p','muted hint','Showing the most recent reactions.'));
    return people;
  }
  function commentControls(parent,c){
    var s=commentState(parent,c),card=el('div','social-comment-card');card.dataset.commentId=c.id;
    card.setAttribute('role','group');card.setAttribute('aria-label','Reactions to comment');
    mountReactionBar(card,s);paintToolbar(card,s);return card;
  }
  function displayAuthor(a){return window.PB.identity.node({id:a.id||0,name:a.name},{compact:true});}
  function notice(panel,text,error){if(!text)return;var n=el('p','social-status'+(error?' error':''),text);n.setAttribute('role','status');panel.appendChild(n);}
  function time(ts){return new Date(ts).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});}
  function typed(area,fn){area.addEventListener('input',function(){fn(area.value);});}
  function inputBox(value,label){var area=el('textarea','social-input');area.value=value;area.maxLength=500;area.rows=2;area.placeholder='Keep it friendly…';area.setAttribute('aria-label',label);return area;}
  // Refresh the range the reader deliberately loaded, not just page one.
  // Re-read each page from the authoritative API instead of unioning cached
  // older comments with new results (which could resurrect a deleted comment).
  function loadedFloor(s){return s.loadedOlder&&s.thread?s.thread.comments.at(-1)?.id:null;}
  async function refreshLoadedRange(s,result,floor,current){
    if(!floor)return result;
    var comments=result.comments.slice(),before=result.nextBefore;
    while(before&&comments.at(-1)?.id>floor){
      if(!current())return null;
      var next=await P.socialThread(s.key,before);
      if(!current())return null;
      // Preserve the exact previous lower boundary even when new posts move
      // the page breaks. A deleted boundary still leaves a valid next cursor.
      var kept=next.comments.filter(c=>c.id>=floor);
      comments.push(...kept);
      if(kept.length<next.comments.length){before=comments.at(-1).id;break;}
      if(next.nextBefore&&next.nextBefore>=before)throw Error('Could not refresh older comments. Try again.');
      before=next.nextBefore;
    }
    return Object.assign({},result,{comments:comments,nextBefore:before});
  }
  function write(s,body,done){
    if(s.busy)return Promise.resolve(false);
    var floor=loadedFloor(s),epoch=generation,version=++s.version;
    var current=()=>epoch===generation&&version===s.version;
    s.busy=true;s.error='';repaint(s,true);
    return P.socialWrite(Object.assign({key:s.key},body)).then(async function(result){
      if(!current())return false;
      // The write has succeeded independently of any follow-up page reads.
      // Confirm the reaction immediately; keep the existing range on screen
      // until its authoritative refresh is complete.
      setViewer(result.viewer);s.summary=result.summary;
      if(s.thread)s.thread=Object.assign({},s.thread,{summary:result.summary,reactors:result.reactors});
      repaint(s,false);
      var refreshed;
      try{refreshed=await refreshLoadedRange(s,result,floor,current);}
      catch(err){
        if(!current())return false;
        // Don't report a successful write as failed or display deleted cached
        // comments after an incomplete refresh. Page one is still authoritative.
        refreshed=result;s.error='Saved, but older comments could not refresh. Load them again.';
      }
      if(!current()||!refreshed)return false;
      s.thread=refreshed;s.summary=refreshed.summary;
      if(done)done();
      return true;
    }).catch(function(err){if(current())s.error=err.message;return false;}).finally(function(){s.busy=false;repaint(s,true);});
  }
  function load(s,before){
    if(s.loading||s.busy)return Promise.resolve();
    var floor=loadedFloor(s);
    s.loading=true;s.error='';var version=++s.version;repaint(s,true);
    var epoch=generation,current=()=>epoch===generation&&version===s.version;
    return P.socialThread(s.key,before).then(async function(result){
      if(!current())return;
      if(before&&s.thread){
        var ids=new Set(s.thread.comments.map(c=>c.id));
        result.comments=s.thread.comments.concat(result.comments.filter(c=>!ids.has(c.id)));
        s.loadedOlder=true;
      }else result=await refreshLoadedRange(s,result,floor,current);
      if(!current()||!result)return;
      setViewer(result.viewer);s.thread=result;s.summary=result.summary;
    }).catch(function(err){if(current())s.error=err.message;}).finally(function(){s.loading=false;repaint(s,true);});
  }
  function renderPanel(card,s){
    var inner=card.querySelector('.social-inner'), active=document.activeElement;
    var focus=inner.contains(active)&&active.matches('textarea')?{label:active.getAttribute('aria-label'),start:active.selectionStart,end:active.selectionEnd}:null;
    inner.replaceChildren();
    var head=el('div','social-thread-head');head.appendChild(el('strong',null,'Post-game banter'));head.appendChild(el('small','muted',s.summary?count(s.summary.comments,'comment'):''));inner.appendChild(head);
    if(!s.thread&&s.loading)notice(inner,'Loading the conversation…');
    if(s.thread){
      if(!s.thread.comments.length&&(!s.summary||!s.summary.comments)){
        var empty=el('p','social-status social-empty-prompt',emptyPrompt(s));
        empty.setAttribute('role','status');inner.appendChild(empty);
      }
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
          var controls=commentControls(s,c);article.appendChild(controls);
          if(c.canEdit||c.canDelete){
            var cs=commentState(s,c),actions=el('div','social-actions social-comment-actions');
            var menu=button('social-comment-menu','···',function(){
              cs.menuOpen=!cs.menuOpen;menu.setAttribute('aria-expanded',String(cs.menuOpen));
              if(!cs.menuOpen&&s.confirmId===c.id){s.confirmId=null;repaint(s,true);return;}
              if(actions.motion){actions.motion.cancel();actions.motion=null;}
              actions.inert=!cs.menuOpen;
              if(cs.menuOpen)actions.hidden=false;
              if(!calm.matches&&actions.animate&&!actions.hidden){
                var height=actions.scrollHeight,opening=cs.menuOpen;
                actions.style.overflow='hidden';
                var motion=actions.animate(opening?[{height:'0px',opacity:0},{height:height+'px',opacity:1}]:[{height:actions.getBoundingClientRect().height+'px',opacity:1},{height:'0px',opacity:0}],{duration:opening?200:170,easing:'ease-out'});
                actions.motion=motion;motion.onfinish=function(){if(actions.motion!==motion)return;actions.hidden=!cs.menuOpen;actions.style.overflow='';actions.motion=null;};
              }else{actions.hidden=!cs.menuOpen;actions.style.overflow='';}
            });
            menu.setAttribute('aria-label','Comment actions');menu.title='Comment actions';menu.setAttribute('aria-expanded',String(!!cs.menuOpen));
            controls.querySelector(':scope > .social-bar').appendChild(menu);
            actions.hidden=!cs.menuOpen;actions.inert=!cs.menuOpen;
            if(c.canEdit)actions.appendChild(button('social-action','Edit',function(){setEmojiOpen(cs,false,false);cs.menuOpen=false;s.editId=c.id;s.editDraft=c.body;s.confirmId=null;repaint(s,true);cards(s).filter(n=>n.offsetWidth).at(0)?.querySelector('textarea[aria-label="Edit comment"]')?.focus();}));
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
    if(!open)s.commentStates.forEach(c=>{setEmojiOpen(c,false,false);setReactorsOpen(c,false,false);c.menuOpen=false;});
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
    if(open)eachReactionState(function(other){
      if(other===s)return;
      if(other.emojiOpen)setEmojiOpen(other,false,animate);
      if(other.showReactors)setReactorsOpen(other,false,animate);
    });
    s.emojiOpen=open;
    cards(s).forEach(function(card){
      if(!open&&card.querySelector(':scope > .social-emoji-picker').contains(document.activeElement)){
        var trigger=card.querySelector(':scope > .social-bar .social-add-emoji');
        if(trigger.disabled)requestAnimationFrame(function(){if(card.isConnected&&document.activeElement===document.body)trigger.focus({preventScroll:true});});
        else trigger.focus({preventScroll:true});
      }
      paintSummary(card,s);paintPicker(card,s);revealEmoji(card,s,animate);
    });
  }
  function openEmoji(s){
    if(isBusy(s)||s.loading)return;
    if(s.emojiOpen){setEmojiOpen(s,false,true);return;}
    if(!s.parent&&(!viewer||!s.summary)){load(s).then(function(){if(s.summary)setEmojiOpen(s,true,true);});return;}
    setEmojiOpen(s,true,true);
  }
  function chooseEmoji(s,kind,b){
    if(!kind||isBusy(s)||s.loading)return;
    // Give immediate visual feedback before issuing the network request.
    // Counts and selection still change only on the server's confirmation.
    var cancelBurst=null, add=viewer&&viewer.canPost&&s.summary&&s.summary.mine!==kind;
    if(add&&b&&!calm.matches&&typeof window.DinkEaster?.reactionBurst==='function'){
      var card=b.closest('.social-comment-card,.social-card');
      var icons=card&&card.querySelector(':scope > .social-bar .social-summary-icons');
      if(icons){
        var glyph=b.querySelector('.social-emoji')||b, rect=glyph.getBoundingClientRect(), style=getComputedStyle(icons);
        var origin={x:rect.left+rect.width/2,y:rect.top+rect.height/2,size:parseFloat(style.fontSize),font:style.fontFamily};
        cancelBurst=window.DinkEaster.reactionBurst(describe(kind)[1],origin);
      }
    }
    react(s,kind,b,function(){s.emojiDraft='';}).then(function(ok){
      if(cancelBurst&&(!ok||!s.summary||s.summary.mine!==kind))cancelBurst();
    });
  }
  function mountPicker(picker,s){
    var inner=el('div','social-emoji-inner');
    var heading=el('div','social-emoji-heading'), close=button('social-action social-emoji-close','Hide picker',function(){setEmojiOpen(s,false,true);});
    close.setAttribute('aria-label','Collapse reaction picker');var chevron=el('span','social-chevron');chevron.setAttribute('aria-hidden','true');close.appendChild(chevron);
    heading.append(el('strong',null,'Pick a reaction'),close);
    var options=el('div','social-picker-options'),presets=el('div','social-preset-row');
    choices.forEach(c=>presets.appendChild(reactionButton(c,s)));
    var selected=el('p','social-selected-reaction');selected.hidden=true;selected.setAttribute('role','status');
    options.append(selected,presets,el('div','social-custom-row'));
    var quick=el('div','social-emoji-grid');
    quickEmoji.forEach(function(c){
      var b=button('social-emoji-quick',c[1],function(){chooseEmoji(s,c[0],b);});
      b.dataset.reaction=c[0];b.dataset.label=c[2];b.title=c[2];quick.appendChild(b);
    });
    var form=el('form','social-emoji-form'), input=el('input','social-emoji-input');
    input.type='text';input.maxLength=64;input.autocomplete='off';input.setAttribute('autocapitalize','off');input.spellcheck=false;
    input.placeholder='Choose Your Own';input.setAttribute('aria-label','Your emoji');input.setAttribute('enterkeyhint','done');
    var submit=el('button','social-action primary','React');submit.type='submit';
    input.addEventListener('input',function(){s.emojiDraft=input.value;cards(s).forEach(c=>paintPicker(c,s));});
    form.addEventListener('submit',function(e){e.preventDefault();chooseEmoji(s,emojiKey(s.emojiDraft),submit);});
    form.append(input,submit);options.append(quick,form,el('p','social-emoji-hint','Use your keyboard’s emoji key or paste an emoji.'));
    var guest=el('div','social-picker-guest'), link=el('a','social-action','Go to Profile');link.href='#profile';guest.append(el('p','muted hint'),link);
    inner.append(heading,options,guest);picker.appendChild(inner);
    picker.addEventListener('keydown',function(e){if(e.key==='Escape'){e.preventDefault();setEmojiOpen(s,false,true);}});
  }
  function reactComment(s,kind,b,done){
    if(isBusy(s)||s.parent.loading)return Promise.resolve(false);
    if(!viewer||!viewer.canPost){setEmojiOpen(s,true,true);return Promise.resolve(false);}
    var parent=s.parent,next=s.summary.mine===kind?null:kind,epoch=generation;
    if(!calm.matches&&b&&b.animate)b.animate([{transform:'scale(.94)'},{transform:'scale(1.14)'},{transform:'scale(1)'}],{duration:300,easing:'ease-out'});
    s.busy=true;parent.busy=true;parent.version++;s.error='';repaintCommentTree(parent);
    return P.socialWrite({key:parent.key,action:'react-comment',id:s.id,reaction:next}).then(function(result){
      if(epoch!==generation)return false;
      setViewer(result.viewer);s.summary=result.reactions;s.reactors=result.reactions.reactors;
      var comment=parent.thread&&parent.thread.comments.find(c=>c.id===s.id);
      if(comment)comment.reactions=result.reactions;
      if(done)done();
      return true;
    }).catch(function(err){if(epoch===generation)s.error=err.message;return false;}).finally(function(){s.busy=false;parent.busy=false;repaintCommentTree(parent);});
  }
  function react(s,kind,b,done){
    if(s.parent)return reactComment(s,kind,b,done);
    if(isBusy(s)||s.loading)return Promise.resolve(false);
    if(!viewer||!s.summary)return load(s).then(function(){if(viewer&&viewer.canPost&&s.summary)return react(s,kind,b,done);if(!s.open)toggle(s,true);return false;});
    if(!viewer.canPost){toggle(s,true);return Promise.resolve(false);}
    var next=s.summary.mine===kind?null:kind;
    if(!calm.matches&&b&&b.animate)b.animate([{transform:'scale(.94)'},{transform:'scale(1.14)'},{transform:'scale(1)'}],{duration:300,easing:'ease-out'});
    return write(s,{action:'react',reaction:next},done);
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
    var add=button('social-add-emoji social-summary-pill',null,function(){openEmoji(s);});
    add.title='Reactions';
    var icons=el('span','social-summary-icons','🙂'),label=el('span','social-summary-label','React');
    icons.setAttribute('aria-hidden','true');label.setAttribute('aria-hidden','true');
    var dots=el('span','social-summary-dots','…');dots.setAttribute('aria-hidden','true');
    add.append(icons,label,dots);
    var group=el('div','social-reaction-actions');
    var who=button('social-who','See who reacted',function(){setReactorsOpen(s,!s.showReactors,true);});
    who.hidden=true;who.setAttribute('aria-expanded','false');
    group.append(add,who);bar.appendChild(group);
    var status=el('p','social-inline-status social-status error');status.hidden=true;status.setAttribute('role','status');
    var picker=el('div','social-emoji-picker');picker.hidden=!s.emojiOpen;picker.inert=!s.emojiOpen;
    var reactors=el('div','social-picker-reactors');reactors.hidden=true;reactors.inert=true;
    reactors.addEventListener('keydown',function(e){if(e.key==='Escape'){e.preventDefault();setReactorsOpen(s,false,true);who.focus({preventScroll:true});}});
    who.addEventListener('keydown',function(e){if(e.key==='Escape'&&s.showReactors){e.preventDefault();setReactorsOpen(s,false,true);}});
    card.append(bar,status,reactors,picker);return bar;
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
      if((s.open||s.showReactors)&&!s.busy&&!s.loading&&!s.editId&&!s.confirmId&&!card.contains(document.activeElement))load(s);
    });
  }
  function resetViewer(){
    generation++;viewer=null;pending.clear();
    states.forEach(function(s){s.version++;s.summary=null;s.thread=null;s.loadedOlder=false;s.draft='';s.editDraft='';s.editId=null;s.confirmId=null;s.nonce=null;s.emojiDraft='';s.showReactors=false;s.commentStates.forEach(c=>{setEmojiOpen(c,false,false);setReactorsOpen(c,false,false);});s.commentStates.clear();setEmojiOpen(s,false,false);repaint(s,true);});
    refreshVisible();
  }
  window.PB.social={wrap:wrap,resetViewer:resetViewer};
  setInterval(refreshVisible,30000);
  document.addEventListener('visibilitychange',refreshVisible);
})();
