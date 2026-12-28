// Optional full browser regression against the real Worker and in-memory D1.
// All WorkOS identities, passwords, sessions, and games are synthetic.
// No requests to preview, production, or live WorkOS are made.
const { chromium, webkit }=require('playwright-core');
const { DatabaseSync }=require('node:sqlite');
const { createHmac }=require('crypto');
const fs=require('fs'),path=require('path'),assert=require('assert/strict');
const { pathToFileURL }=require('node:url');
const root=path.resolve(__dirname,'..'), origin='https://dink.test';
const sqlite=new DatabaseSync(':memory:');
const db={prepare(sql){function stmt(args=[]){const all=()=>({results:sqlite.prepare(sql).all(...args),meta:{changes:sqlite.prepare('SELECT changes() AS n').get().n}}); return {bind:(...values)=>stmt(values),_all:all,all:async()=>all(),first:async()=>sqlite.prepare(sql).get(...args)||null,run:async()=>({meta:sqlite.prepare(sql).run(...args)})}}return stmt()},async batch(statements){sqlite.exec('BEGIN');try{const results=statements.map(s=>s._all());sqlite.exec('COMMIT');return results}catch(e){sqlite.exec('ROLLBACK');throw e}}};
const types={'.html':'text/html','.js':'application/javascript','.css':'text/css','.json':'application/json','.webp':'image/webp','.gif':'image/gif','.svg':'image/svg','.png':'image/png','.ico':'image/x-icon'};
const env={DB:db,ADMIN_PASSWORD:'fixture-password',WORKOS_CLIENT_ID:'client_fixture',WORKOS_API_KEY:'sk_fixture',WORKOS_REDIRECT_URI:origin+'/api/account/callback',ASSETS:{async fetch(req){const p=new URL(req.url).pathname;const f=path.join(root,'public',p==='/'?'index.html':p);return fs.existsSync(f)&&fs.statSync(f).isFile()?new Response(fs.readFileSync(f),{headers:{'Content-Type':types[path.extname(f)]||'application/octet-stream'}}):new Response(null,{status:404})}}};
const provider=new Map();
const origFetch=global.fetch;
global.fetch=async(url,opts)=>{if(String(url).startsWith('https://api.workos.com/user_management/users/')){const u=provider.get(String(url).split('/').at(-1));return u?Response.json(u):new Response(null,{status:404});}throw Error('Unexpected network request '+url)};
const delay=ms=>new Promise(r=>setTimeout(r,ms));let browser, worker, seq=0;
const errors=[];
async function api(p,b,opts={}) {
 const h={Origin:origin,'Content-Type':'application/json','X-Client-Token':'a'.repeat(48)};
 if(opts.admin)h.Authorization='Bearer '+opts.admin;
 if(opts.cookie)h.Cookie='__Host-dink-player='+opts.cookie;
 const r=await worker.fetch(new Request(origin+p,{method:b?'POST':'GET',headers:h,...(b?{body:JSON.stringify(b)}:{})}),env);
 const result=await r.json();assert.equal(r.status,opts.status||200,JSON.stringify({p,result,status:r.status}));return result;
}
async function seedSession(name){const uid='user_fixture'+(++seq),email=name+'@example.test',token=String(seq).padStart(64,'0');provider.set(uid,{id:uid,email,email_verified:true});const {sessionKey}=await import(pathToFileURL(path.join(root,'src/admin-access.js')).href);const emailKey=createHmac('sha256',env.WORKOS_API_KEY).update('dink-player-email:'+email).digest('hex');sqlite.prepare('INSERT INTO player_account_sessions VALUES (?,?,?,?,?)').run(await sessionKey(env,token),uid,'session_fixture'+seq,emailKey,Date.now()+3600000);return token}
async function context(width,theme,token,reduce=false){
 const c=await browser.newContext({viewport:{width,height:900},deviceScaleFactor:1,isMobile:width<500,hasTouch:width<500,reducedMotion:reduce?'reduce':'no-preference'});
 if(token)await c.addCookies([{name:'__Host-dink-player',value:token,url:origin+'/',httpOnly:true,secure:true,sameSite:'Lax'}]);
 await c.addInitScript(t=>localStorage.setItem('pickle-theme',t),theme);
 const requests=[],failed=[],holds=new Map();
 await c.route(origin+'/**',async route=>{
   const q=route.request(),p=new URL(q.url()).pathname;
   requests.push(q.url());
   if(q.method()==='POST'&&holds.has(p))await holds.get(p);
   if(failed.includes(p))return route.fulfill({status:503,json:{error:'temporary offline'}});
   try{
     const headers=new Headers(await q.allHeaders());
     const cookies=await c.cookies(origin);headers.set('Cookie',cookies.map(x=>x.name+'='+x.value).join('; '));
     if(q.method()==='POST')headers.set('Origin',origin);
     const r=await worker.fetch(new Request(q.url(),{method:q.method(),headers,...(q.method()==='POST'?{body:q.postData()}: {})}),env);
     const rh=Object.fromEntries(r.headers);
     const binary=Buffer.from(await r.arrayBuffer());
     return route.fulfill({status:r.status,headers:rh,body:binary});
   }catch(e){console.error('route',p,e);return route.fulfill({status:500,json:{error:String(e)}})}
 });
 await c.route('https://api.workos.com/**',async r=>r.fulfill({status:303,headers:{location:origin+'/#profile'}}));
 const page=await c.newPage();page.on('pageerror',e=>errors.push(e.stack));
 page.setDefaultTimeout(7000);
 return {c,page,requests,failed,holds};
}
async function visible(p,s){await p.locator(s).first().waitFor({state:'visible'})}
async function click(p,s){await p.locator(s).first().click()}
async function route(p,hash,s){await p.evaluate(hash=>location.hash=hash,hash);await visible(p,s);await delay(350)}
async function textHas(p,s,value){await p.waitForFunction(({s,value})=>document.querySelector(s)?.textContent.includes(value),{s,value})}
async function checkOverflow(p,tag){const d=await p.evaluate(()=>({vw:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth}));assert.ok(d.scroll<=d.vw+2,tag+': '+JSON.stringify(d))}
async function adminLogin(p){await click(p,'#gear');await click(p,'#settings-more-link');await visible(p,'#adminPass');await p.locator('#adminPass').fill(env.ADMIN_PASSWORD);await click(p,'#adminForm button');await visible(p,'#admin-role-manager');await visible(p,'#registration-trusted')}
async function selection(p,kind,value){await click(p,'label:has(input[name="profile-'+kind+'-choice"][value="'+value+'"])')}
async function confirmAppearance(p,value){await p.waitForFunction(v=>document.querySelector('#profile-preview').dataset.color===v,value)}
async function placeholderOpacity(input,value){
 for(let i=0;i<30;i++){if(Number(await input.evaluate(e=>getComputedStyle(e,'::placeholder').opacity))===value)return;await delay(100);}
 assert.equal(Number(await input.evaluate(e=>getComputedStyle(e,'::placeholder').opacity)),value);
}
async function verifyReactionBurst(p,card,emoji,label){
 const layer=p.locator('.reaction-burst').last();
 await layer.waitFor({state:'visible'});
 const glyphs=layer.locator('.reaction-particle');
 const styles=await glyphs.evaluateAll(nodes=>nodes.map(n=>({emoji:n.textContent,size:getComputedStyle(n).fontSize,trans:n.style.transform})));
 assert.ok(styles.length>=5&&styles.length<=10,'5–10 particles per burst');
 const size=await card.locator(':scope > .social-bar .social-summary-icons').evaluate(e=>getComputedStyle(e).fontSize);
 assert.ok(styles.every(s=>s.emoji===emoji&&s.size===size),'emoji and size match the saved reaction');
 assert.equal(await layer.evaluate(e=>getComputedStyle(e).pointerEvents),'none');
 assert.equal(await layer.getAttribute('aria-hidden'),'true');
 await p.waitForFunction(start=>{const g=document.querySelector('.reaction-burst:last-of-type .reaction-particle')||document.querySelector('.reaction-burst .reaction-particle');return g&&g.style.transform!==start;},styles[0].trans);
 if(process.env.DINK_SMOKE_SCREENSHOTS)await p.screenshot({path:path.join(process.env.DINK_SMOKE_SCREENSHOTS,label+'.png')});
 await p.locator('.reaction-burst').waitFor({state:'detached',timeout:4000});
}
async function socialPhaseOne(){
 const target='pickup:fixture-game-5', keySelector='.social-card[data-social-key="'+target+'"]', apiTarget='/api/social?key='+encodeURIComponent(target);
 const first=await seedSession('social-first'),second=await seedSession('social-second');
 await api('/api/account/profile',{action:'claim-roster',playerId:1,confirm:true},{cookie:first});
 await api('/api/account/profile',{action:'update',name:'Richard Fixture',appearance:{avatar:'preset:gc-smash-animated',font:'classic',color:'garnet'}},{cookie:first});
 await api('/api/account/profile',{action:'claim-roster',playerId:2,confirm:true},{cookie:second});
 const a=await context(390,'dark',first),p=a.page;
 await p.goto(origin+'/#play');await click(p,'.dock [data-tab=feed]');await visible(p,keySelector);
 const card=p.locator('#histList '+keySelector);
 const article=p.locator('#histList > article.feed-match-card').filter({has:p.locator(keySelector)});
 const matches=p.locator('#histList > article.feed-match-card');
 assert.equal(await matches.count(),(await api('/api/data')).games.length,'every match has its own card');
 await delay(350);
 const distinct=await matches.evaluateAll(cards=>cards.every((e,i)=>{
   const r=e.getBoundingClientRect(),style=getComputedStyle(e);
   return e.querySelectorAll('.feed-match').length===1&&e.querySelectorAll('.social-card').length===1&&
     parseFloat(style.borderTopWidth)>0&&parseFloat(style.borderTopLeftRadius)>0&&
     (i===0||r.top-cards[i-1].getBoundingClientRect().bottom>=10);
 }));
 assert.ok(distinct,'match cards have independent borders and breathing room');
 const articleHeight=()=>article.evaluate(e=>e.getBoundingClientRect().height);
 const neighbor=matches.filter({hasNot:p.locator(keySelector)}).first();
 const neighborHeight=await neighbor.evaluate(e=>e.getBoundingClientRect().height);
 const initialHeight=await articleHeight();
 if(process.env.DINK_SMOKE_SCREENSHOTS)await p.screenshot({path:path.join(process.env.DINK_SMOKE_SCREENSHOTS,'match-cards-390.png')});
 const pill=c=>c.locator(':scope > .social-bar .social-summary-pill');
 const picker=c=>c.locator(':scope > .social-emoji-picker');
 const who=c=>c.locator(':scope > .social-bar .social-who');
 const reactors=c=>c.locator(':scope > .social-picker-reactors');
 const adjacent=async c=>assert.ok(await who(c).evaluate(b=>{const a=b.previousElementSibling,r=a.getBoundingClientRect(),w=b.getBoundingClientRect();return a.classList.contains('social-summary-pill')&&w.left>=r.right&&Math.abs(w.top-r.top)<2&&w.right<=b.parentElement.getBoundingClientRect().right+1;}),'Who reacted should be beside the summary');
 const pick=async c=>{await pill(c).click();await picker(c).waitFor({state:'visible'});};
 const collapsed=async c=>{await picker(c).waitFor({state:'hidden'});assert.equal(await pill(c).getAttribute('aria-expanded'),'false');};
 const saved=async c=>{
   for(let i=0;i<60&&!(await pill(c).isEnabled());i++)await delay(100);
   assert.equal(await pill(c).isEnabled(),true,'reaction save has settled');
   assert.equal(await pill(c).getAttribute('aria-expanded'),'true','picker stays open after saving');
   assert.equal(await picker(c).isVisible(),true);
 };
 const hide=async c=>{await picker(c).getByRole('button',{name:'Collapse reaction picker'}).click();await collapsed(c);};
 const finish=async c=>{await saved(c);await hide(c);};

 assert.equal(await picker(card).locator('input').count(),0,'choices mount lazily');
 assert.equal(await who(card).isVisible(),false,'zero reactions must not add clutter');
 assert.equal(await card.locator(':scope > .social-bar .social-reaction').count(),0,'no clutter');
 await pick(card);await delay(350);
 const quick=picker(card).locator('.social-emoji-quick');
 assert.equal(await quick.count(),12);const labels=await quick.evaluateAll(nodes=>nodes.map(n=>n.title));
 assert.equal(new Set(labels).size,12);assert.ok(labels.every(Boolean),'every quick emoji has a distinct tagline');
 assert.equal(await p.evaluate(()=>getComputedStyle(document.documentElement).touchAction),'manipulation');
 assert.equal(await quick.first().evaluate(e=>getComputedStyle(e).touchAction),'manipulation');
 assert.ok(!(await p.locator('meta[name=viewport]').getAttribute('content')).includes('user-scalable=no'),'pinch zoom remains allowed');
 assert.ok(await articleHeight()>initialHeight+70,'picker expands the entire match card');
 assert.ok(Math.abs(await neighbor.evaluate(e=>e.getBoundingClientRect().height)-neighborHeight)<2,'neighbor remains collapsed');
 if(process.env.DINK_SMOKE_SCREENSHOTS)await article.screenshot({path:path.join(process.env.DINK_SMOKE_SCREENSHOTS,'match-card-picker-390.png')});
 const reaction=picker(card).locator('[data-reaction="fire"]');
 const pauseSave=()=>{let release;const key='/api/social';a.holds.set(key,new Promise(resolve=>{release=resolve;}));return ()=>{a.holds.delete(key);release();};};
 const startsBeforeSave=async(c,button)=>{
   const resume=pauseSave();
   try{
     await button.click();await p.locator('.reaction-burst').waitFor({state:'visible',timeout:800});
     assert.equal(await pill(c).getAttribute('aria-expanded'),'true','picker stays open while saving');
     const initial=await p.locator('.reaction-particle').first().evaluate(e=>e.style.transform);
     await delay(500);
     assert.notEqual(await p.locator('.reaction-particle').first().evaluate(e=>e.style.transform),initial,'particles move during a deliberately delayed save');
     assert.equal(await pill(c).getAttribute('aria-expanded'),'true');
   }finally{resume();}
 };
 a.failed.push('/api/social');await startsBeforeSave(card,reaction);await card.locator(':scope > .social-inline-status').waitFor({state:'visible'});
 await p.locator('.reaction-burst').waitFor({state:'detached',timeout:500});
 assert.equal((await api(apiTarget,null,{cookie:first})).summary.mine,null,'failed save does not change the reaction');a.failed.pop();
 await startsBeforeSave(card,reaction);await verifyReactionBurst(p,card,'🔥','burst-game-390');await saved(card);
 assert.equal(await reaction.getAttribute('aria-pressed'),'true');
 assert.equal(await picker(card).locator('.social-selected-reaction').textContent(),'Your reaction: 🔥 On fire');
 await hide(card);assert.equal((await api(apiTarget,null,{cookie:first})).summary.mine,'fire');
 assert.equal(await pill(card).locator('.social-summary-icons').textContent(),'🔥');
 await who(card).waitFor({state:'visible'});await adjacent(card);
 await delay(300);const reactedHeight=await articleHeight();assert.ok(reactedHeight<initialHeight+55,'card retracts only after the user hides the picker');
 await who(card).click();await reactors(card).locator('.social-reaction-title').filter({hasText:'🔥'}).waitFor({state:'visible'});
 assert.equal(await picker(card).isVisible(),false,'names open independently of the picker');
 assert.equal(await card.locator(':scope > .social-panel').isVisible(),false,'names do not force comments open');
 await pick(card);
 assert.equal(await who(card).getAttribute('aria-expanded'),'true','opening picker retains reactor list');
 assert.equal(await reactors(card).isVisible(),true);
 assert.equal(await reaction.getAttribute('aria-pressed'),'true');
 if(process.env.DINK_SMOKE_SCREENSHOTS){await delay(350);await article.screenshot({path:path.join(process.env.DINK_SMOKE_SCREENSHOTS,'independent-game-390.png')});}
 await who(card).click();await reactors(card).waitFor({state:'hidden'});
 assert.equal(await picker(card).isVisible(),true,'hiding names does not close picker');
 await who(card).click();await reactors(card).locator('.social-reaction-title').filter({hasText:'🔥'}).waitFor({state:'visible'});
 assert.equal(await picker(card).isVisible(),true,'opening names does not close picker');
 const emoji=picker(card).getByRole('textbox',{name:'Your emoji'}),sendEmoji=picker(card).getByRole('button',{name:'React',exact:true});
 assert.equal(await emoji.getAttribute('placeholder'),'Choose Your Own');
 await emoji.focus();await placeholderOpacity(emoji,0);await emoji.blur();await placeholderOpacity(emoji,1);
 await emoji.fill('not an emoji');assert.equal(await sendEmoji.isEnabled(),false);
 await emoji.fill('🥳🥳');assert.equal(await sendEmoji.isEnabled(),false);
 await emoji.fill('👨‍👩‍👧‍👦');await sendEmoji.click();await verifyReactionBurst(p,card,'👨‍👩‍👧‍👦','burst-custom-390');await saved(card);
 assert.equal((await api(apiTarget,null,{cookie:first})).summary.mine,'emoji:👨‍👩‍👧‍👦');
 assert.equal(await who(card).getAttribute('aria-expanded'),'true');
 await reactors(card).locator('.social-reaction-title').filter({hasText:'👨‍👩‍👧‍👦'}).waitFor({state:'visible'});
 assert.equal(await reactors(card).locator('.social-reaction-title').filter({hasText:'🔥'}).count(),0,'list reflects changed reaction');
 assert.equal(await picker(card).locator('[data-reaction="emoji:👨‍👩‍👧‍👦"]').getAttribute('aria-pressed'),'true');
 const party=picker(card).locator('[data-reaction="emoji:🥳"]');await party.click();await saved(card);
 assert.equal(await party.getAttribute('aria-pressed'),'true');assert.equal(await party.count(),1,'quick pick has no duplicate tile');
 await reactors(card).locator('.social-reaction-title').filter({hasText:'Party in the kitchen'}).waitFor({state:'visible'});
 assert.equal(await picker(card).locator('.social-selected-reaction').textContent(),'Your reaction: 🥳 Party in the kitchen');
 await p.locator('.reaction-burst').waitFor({state:'detached',timeout:4000});
 await party.click();await saved(card);assert.equal(await party.getAttribute('aria-pressed'),'false');await hide(card);
 assert.equal(await p.locator('.reaction-burst').count(),0,'removing a reaction never celebrates');
 assert.equal((await api(apiTarget,null,{cookie:first})).summary.mine,null);
 await who(card).waitFor({state:'hidden'});assert.equal(await reactors(card).isVisible(),false);
 await pick(card);await emoji.fill('🏳️‍🌈');await sendEmoji.click();await finish(card);
 await card.locator('.social-toggle').click();await card.locator('textarea[aria-label="Write a comment"]').waitFor({state:'visible'});
 const message='<b>Nice rally!</b>';
 await card.locator('.social-empty-prompt').waitFor({state:'visible'});
 const invitation=await card.locator('.social-empty-prompt').textContent();
 assert.ok(invitation.length>10);
 await card.locator('.social-toggle').click();await card.locator(':scope > .social-panel').waitFor({state:'hidden'});
 await card.locator('.social-toggle').click();await card.locator('.social-empty-prompt').waitFor({state:'visible'});
 assert.equal(await card.locator('.social-empty-prompt').textContent(),invitation,'prompt is stable when reopening the same match');
 await delay(350);assert.ok(await articleHeight()>reactedHeight+80,'comments expand the match card');
 await card.locator('textarea[aria-label="Write a comment"]').fill(message);await card.getByRole('button',{name:'Post comment'}).click();
 await card.locator('.social-comment-body').filter({hasText:message}).waitFor({state:'visible'});assert.equal(await card.locator('.social-comment-body b').count(),0);
 assert.equal(await card.locator('.social-empty-prompt').count(),0,'prompt disappears as soon as the first comment is posted');
 await who(card).click();await reactors(card).locator('.social-reaction-title').filter({hasText:'🏳️‍🌈'}).waitFor({state:'visible'});
 assert.equal(await picker(card).isVisible(),false);
 const comment=card.locator('.social-comment-card');assert.equal(await picker(comment).locator('input').count(),0);
 assert.equal(await who(comment).isVisible(),false);
 assert.equal(await card.locator('.social-comment-actions').isVisible(),false);
 const draftBox=card.locator('textarea[aria-label="Write a comment"]');await draftBox.fill('A draft to preserve');
 await pick(comment);await collapsed(card);await reactors(card).waitFor({state:'hidden'});
 await p.locator('.reaction-burst').waitFor({state:'detached',timeout:4000});
 await startsBeforeSave(comment,picker(comment).locator('[data-reaction="fire"]'));await verifyReactionBurst(p,comment,'🔥','burst-comment-390');await saved(comment);
 assert.equal(await pill(comment).locator('.social-summary-icons').textContent(),'🔥');
 assert.equal((await api(apiTarget,null,{cookie:first})).summary.mine,'emoji:🏳️‍🌈');
 await checkOverflow(p,'comment picker 390');
 if(process.env.DINK_SMOKE_SCREENSHOTS){await comment.evaluate(e=>e.scrollIntoView({block:'center'}));await delay(350);await comment.screenshot({path:path.join(process.env.DINK_SMOKE_SCREENSHOTS,'quiet-comment-picker-390.png')});}
 const commentEmoji=picker(comment).getByRole('textbox',{name:'Your emoji'});
 await commentEmoji.focus();await placeholderOpacity(commentEmoji,0);await commentEmoji.blur();await placeholderOpacity(commentEmoji,1);
 await commentEmoji.fill('🥳');await picker(comment).getByRole('button',{name:'React',exact:true}).click();await finish(comment);
 assert.equal(await draftBox.inputValue(),'A draft to preserve');await draftBox.fill('');
 await who(comment).waitFor({state:'visible'});await adjacent(comment);
 await who(comment).click();await reactors(comment).locator('.social-reactor-list .profile-name').waitFor({state:'visible'});
 assert.equal(await picker(comment).isVisible(),false);
 await pick(comment);assert.equal(await reactors(comment).isVisible(),true);
 await picker(comment).locator('[data-reaction="emoji:😎"]').click();await saved(comment);
 await reactors(comment).locator('.social-reaction-title').filter({hasText:'😎'}).waitFor({state:'visible'});
 assert.equal(await who(comment).getAttribute('aria-expanded'),'true');
 await picker(comment).locator('[data-reaction="emoji:🥳"]').click();await finish(comment);
 await reactors(comment).locator('.social-reaction-title').filter({hasText:'🥳'}).waitFor({state:'visible'});
 await who(comment).click();await reactors(comment).waitFor({state:'hidden'});
 assert.equal(await card.locator('.social-comment-head > .player-identity').getAttribute('data-color'),'garnet');
 await comment.getByRole('button',{name:'Comment actions'}).click();await card.getByRole('button',{name:'Edit',exact:true}).click();
 await card.locator('textarea[aria-label="Edit comment"]').fill('Excellent rally!');await card.getByRole('button',{name:'Save',exact:true}).click();
 await card.locator('.social-comment-body').filter({hasText:'Excellent rally!'}).waitFor({state:'visible'});
 await checkOverflow(p,'compact history 390');
 assert.ok(await articleHeight()>reactedHeight+150,'posted comments stay within the match card');
 if(process.env.DINK_SMOKE_SCREENSHOTS){await card.evaluate(e=>e.scrollIntoView({block:'center'}));await delay(350);await card.screenshot({path:path.join(process.env.DINK_SMOKE_SCREENSHOTS,'quiet-thread-390.png')});}
 await card.locator('.social-toggle').click();await card.locator(':scope > .social-panel').waitFor({state:'hidden'});
 assert.ok(await articleHeight()<reactedHeight+55,'closing comments retracts the card');
 await route(p,'profile','#profile-linked');await click(p,'[data-section=recent] .profile-stat-toggle');
 const recent=p.locator('#profile-stats-recent '+keySelector);await recent.waitFor({state:'visible'});
 if(await recent.locator('.social-toggle').getAttribute('aria-expanded')!=='true')await recent.locator('.social-toggle').click();
 await recent.locator('.social-comment-body').filter({hasText:'Excellent rally!'}).waitFor({state:'visible'});
 assert.ok((await pill(recent).textContent()).includes('🏳️‍🌈'));assert.ok((await pill(recent.locator('.social-comment-card')).textContent()).includes('🥳'));

 const g=await context(320,'light',null,true),gp=g.page;await gp.goto(origin+'/#history');const gc=gp.locator('#histList '+keySelector);await gc.waitFor({state:'visible'});
 await who(gc).waitFor({state:'visible'});await who(gc).click();await reactors(gc).locator('.social-reactor-list .profile-name').waitFor({state:'visible'});
 assert.equal(await gc.locator(':scope > .social-panel').isVisible(),false);
 await who(gc).click();await reactors(gc).waitFor({state:'hidden'});
 await gc.locator('.social-toggle').click();await gc.locator('.social-comment-body').filter({hasText:'Excellent rally!'}).waitFor({state:'visible'});
 assert.equal(await gc.locator('textarea').count(),0);assert.equal(await gc.locator('.social-comment-menu').count(),0);
 await pick(gc.locator('.social-comment-card'));await picker(gc.locator('.social-comment-card')).getByRole('link',{name:'Go to Profile'}).waitFor({state:'visible'});
 assert.equal(await picker(gc.locator('.social-comment-card')).getByRole('textbox',{name:'Your emoji'}).isVisible(),false);
 await who(gc.locator('.social-comment-card')).click();
 await reactors(gc.locator('.social-comment-card')).locator('.social-reactor-list .profile-name').waitFor({state:'visible'});
 assert.equal(await picker(gc.locator('.social-comment-card')).isVisible(),true,'guest picker and names coexist');
 await picker(gc.locator('.social-comment-card')).getByRole('button',{name:'Collapse reaction picker'}).click();await collapsed(gc.locator('.social-comment-card'));
 assert.equal(await reactors(gc.locator('.social-comment-card')).isVisible(),true);await adjacent(gc.locator('.social-comment-card'));
 await checkOverflow(gp,'social guest320');
 const b=await context(320,'light',second,true),bp=b.page;await bp.goto(origin+'/#feed');const bc=bp.locator('#histList '+keySelector);await bc.waitFor({state:'visible'});
 await bc.locator('.social-toggle').click();await bc.locator('.social-comment-body').filter({hasText:'Excellent rally!'}).waitFor({state:'visible'});
 await pick(bc);await picker(bc).getByRole('textbox',{name:'Your emoji'}).fill('🏳️‍🌈');await picker(bc).getByRole('button',{name:'React',exact:true}).click();await saved(bc);
 assert.equal(await bp.locator('.reaction-burst').count(),0,'Reduced Motion disables emoji particles');
 assert.equal(await pill(bc).locator('.social-summary-label').textContent(),'2');
 await picker(bc).locator('[data-reaction="clap"]').click();await finish(bc);
 await who(bc).waitFor({state:'visible'});await adjacent(bc);await who(bc).click();await reactors(bc).locator('.social-reaction-title').filter({hasText:'Well played'}).waitFor({state:'visible'});await checkOverflow(bp,'reactor list320');
 if(process.env.DINK_SMOKE_SCREENSHOTS){await reactors(bc).evaluate(e=>e.scrollIntoView({block:'center'}));await delay(100);await bc.screenshot({path:path.join(process.env.DINK_SMOKE_SCREENSHOTS,'who-game-320.png')});}
 const bcComment=bc.locator('.social-comment-card');await pick(bcComment);await checkOverflow(bp,'compact comment picker');
 const bcEmoji=picker(bcComment).getByRole('textbox',{name:'Your emoji'});
 assert.equal(await bcEmoji.evaluate(e=>getComputedStyle(e,'::placeholder').transitionDuration),'0s');
 if(process.env.DINK_SMOKE_SCREENSHOTS){await bcComment.evaluate(e=>e.scrollIntoView({block:'center'}));await delay(100);await bcComment.screenshot({path:path.join(process.env.DINK_SMOKE_SCREENSHOTS,'quiet-comment-picker-320.png')});}
 await picker(bcComment).locator('[data-reaction="emoji:🥳"]').click();await saved(bcComment);
 assert.equal(await pill(bcComment).locator('.social-summary-label').textContent(),'2');
 await who(bcComment).click();await reactors(bcComment).locator('.social-reactor-list .profile-name').first().waitFor({state:'visible'});
 assert.equal(await reactors(bcComment).isVisible(),true);
 await picker(bcComment).locator('[data-reaction="emoji:🥳"]').click();await finish(bcComment);
 assert.equal(await pill(bcComment).locator('.social-summary-label').textContent(),'1');
 assert.equal(await who(bcComment).getAttribute('aria-expanded'),'true','names stay open when another reaction remains');
 await adjacent(bcComment);await reactors(bcComment).locator('.social-reactor-list .profile-name').waitFor({state:'visible'});
 if(process.env.DINK_SMOKE_SCREENSHOTS){await bcComment.evaluate(e=>e.scrollIntoView({block:'center'}));await delay(100);await bcComment.screenshot({path:path.join(process.env.DINK_SMOKE_SCREENSHOTS,'who-comment-320.png')});}
 await checkOverflow(bp,'comment reaction light320');
 await adminLogin(gp);await click(gp,'.dock [data-tab=feed]');await visible(gp,'#histList .social-card');
 const mod=gp.locator('#histList '+keySelector);
 if(await mod.locator('.social-toggle').getAttribute('aria-expanded')!=='true')await mod.locator('.social-toggle').click();
 await mod.locator('.social-comment-menu').click();await mod.getByRole('button',{name:'Remove',exact:true}).click();await mod.getByRole('button',{name:'Confirm removal'}).click();
 await mod.locator('.social-comment-body').waitFor({state:'detached'});
 await mod.locator('.social-empty-prompt').waitFor({state:'visible'});
 assert.equal((await api(apiTarget)).summary.comments,0);assert.equal((await api(apiTarget)).summary.counts['emoji:🏳️‍🌈'],1);
 const desktop=await context(1280,'light',null,false),dp=desktop.page;
 await dp.goto(origin+'/#feed');await visible(dp,'#histList > .feed-match-card');
 await checkOverflow(dp,'standalone match cards desktop');
 const dc=dp.locator('#histList > .feed-match-card').first();
 await dc.locator('.social-toggle').click();await dc.locator('.social-inner').waitFor({state:'visible'});
 await dp.waitForFunction(()=>{const e=document.querySelector('#histList > .feed-match-card'), panel=e?.querySelector('.social-panel'), inner=panel?.querySelector('.social-inner');return inner&&!panel.hidden&&!panel.motion&&e.getBoundingClientRect().bottom>=inner.getBoundingClientRect().bottom;});
 if(process.env.DINK_SMOKE_SCREENSHOTS)await dp.screenshot({path:path.join(process.env.DINK_SMOKE_SCREENSHOTS,'match-cards-desktop.png')});
 const prompts=new Set();
 const desktopCards=dp.locator('#histList > .feed-match-card');
 for(let i=0;i<Math.min(6,await desktopCards.count());i++){
   const item=desktopCards.nth(i),toggle=item.locator('.social-toggle'),prompt=item.locator('.social-empty-prompt');
   if(await toggle.getAttribute('aria-expanded')!=='true')await toggle.click();
   await prompt.waitFor({state:'visible'});const copy=await prompt.textContent();
   assert.ok(!prompts.has(copy),'different empty matches should draw different invitations');prompts.add(copy);
   await toggle.click();await item.locator('.social-panel').waitFor({state:'hidden'});
 }
 assert.ok(prompts.size>=3);
 // Shared physics extraction must also preserve the existing celebration.
 await dp.evaluate(()=>window.DinkEaster.celebrateChampion());
 await dp.locator('canvas[data-easter=trophies]').waitFor({state:'visible'});
 await dp.evaluate(()=>window.DinkEaster.stopChampion());
 await dp.locator('canvas[data-easter=trophies]').waitFor({state:'detached'});
 await desktop.c.close();await a.c.close();await b.c.close();await g.c.close();
 console.log('PASS compact game and comment reactions, independent counts, fade, guest list, moderation, and mobile layouts');
}
// A busy thread must not lose the reader's loaded pages or resurrect
// comments edited/deleted by another player. Seed history directly only
// to avoid artificially triggering the live 20-comments/hour cap.
async function longSocialThreads(){
 const target='pickup:fixture-game-0',keySelector='.social-card[data-social-key="'+target+'"]';
 const first=await seedSession('paging-first'),second=await seedSession('paging-second');
 await api('/api/account/profile',{action:'claim-roster',playerId:7,confirm:true},{cookie:first});
 await api('/api/account/profile',{action:'claim-roster',playerId:8,confirm:true},{cookie:second});
 const links=[7,8].map(id=>sqlite.prepare('SELECT * FROM player_account_links WHERE player_id=?').get(id));
 const write=(body,cookie=first)=>api('/api/social',{key:target,...body},{cookie});
 await write({action:'react',reaction:'fire'});
 const post=sqlite.prepare('SELECT id FROM social_posts WHERE target_key=?').get(target).id;
 const insert=sqlite.prepare('INSERT INTO social_comments(post_id,author_uid,player_id,linked_at,client_id,body,created_at) VALUES (?,?,?,?,?,?,?)');
 const ids=[];
 for(let n=0;n<65;n++){const l=links[n%2];ids.push(Number(insert.run(post,l.workos_user_id,l.player_id,l.linked_at,'long-thread-'+String(n).padStart(4,'0'),'Paging comment '+n,Date.now()-7200000+n).lastInsertRowid));}
 const a=await context(390,'dark',first,true),p=a.page;
 await p.goto(origin+'/#feed');await visible(p,keySelector);
 const card=p.locator('#histList '+keySelector),toggle=card.locator('.social-toggle'),older=card.locator('.social-older');
 const rows=card.locator('article.social-comment'),idList=()=>rows.evaluateAll(nodes=>nodes.map(e=>Number(e.dataset.commentId)));
 const waitRows=async n=>p.waitForFunction(({keySelector,n})=>document.querySelector('#histList '+keySelector)?.querySelectorAll('article.social-comment').length===n,{keySelector,n});
 const settled=async()=>{await p.waitForFunction(sel=>{const c=document.querySelector('#histList '+sel);return c&&!c.querySelector(':scope > .social-bar .social-summary-pill').disabled&&!c.querySelector('.social-inner').hasAttribute('aria-busy')&&(!c.querySelector('.social-older')||!c.querySelector('.social-older').disabled);},keySelector);};
 const expectIds=async expected=>{await settled();await waitRows(expected.length);assert.deepEqual(await idList(),expected);};
 const newest=ids.slice().reverse(),expected=newest.slice(0,60);
 await toggle.click();await waitRows(30);await older.click();await expectIds(expected);
 const who=card.locator(':scope > .social-bar .social-who'),reaction=card.locator(':scope > .social-bar .social-summary-pill'),picker=card.locator(':scope > .social-emoji-picker');
 await who.click();await card.locator(':scope > .social-picker-reactors .social-reactor-list').waitFor({state:'visible'});
 await expectIds(expected);assert.equal(await older.isVisible(),true);
 // An older deletion and edit from a different account must be reflected
 // by the fresh window when a match reaction is saved.
 const removed=ids[9],edited=ids[11],mine=ids[10];
 await write({action:'delete',id:removed},second);
 await write({action:'edit',id:edited,body:'Edited by another player'},second);
 await reaction.click();await picker.locator('[data-reaction="laugh"]').click();
 await expectIds(expected.filter(id=>id!==removed));
 assert.equal(await picker.locator('[data-reaction="laugh"]').getAttribute('aria-pressed'),'true');
 assert.equal(await card.locator('article[data-comment-id="'+edited+'"] .social-comment-body').textContent(),'Edited by another player');
 assert.equal(await card.locator('article[data-comment-id="'+removed+'"]').count(),0);
 const own=card.locator('article[data-comment-id="'+mine+'"]');
 await own.locator('.social-add-emoji').click();await own.locator('[data-reaction="clap"]').click();
 await p.waitForFunction(id=>document.querySelector('article[data-comment-id="'+id+'"] [data-reaction="clap"]')?.getAttribute('aria-pressed')==='true',mine);
 await expectIds(expected.filter(id=>id!==removed));
 await own.getByRole('button',{name:'Comment actions'}).click();await own.getByRole('button',{name:'Edit',exact:true}).click();
 await own.getByRole('textbox',{name:'Edit comment'}).fill('Edited from older page');await own.getByRole('button',{name:'Save',exact:true}).click();
 await own.locator('.social-comment-body').filter({hasText:'Edited from older page'}).waitFor({state:'visible'});
 await expectIds(expected.filter(id=>id!==removed));
 await own.getByRole('button',{name:'Comment actions'}).click();await own.getByRole('button',{name:'Delete',exact:true}).click();await own.getByRole('button',{name:'Confirm removal'}).click();
 const remaining=expected.filter(id=>id!==removed&&id!==mine);
 await expectIds(remaining);
 // Newer posts move page boundaries; the old lower boundary and cursor
 // must still hold. Loading the last page must not duplicate anything.
 await card.getByRole('textbox',{name:'Write a comment'}).fill('A brand-new comment');
 await card.getByRole('button',{name:'Post comment'}).click();
 await card.locator('.social-comment-body').filter({hasText:'A brand-new comment'}).waitFor({state:'visible'});
 const latest=sqlite.prepare('SELECT MAX(id) id FROM social_comments WHERE post_id=?').get(post).id;
 await expectIds([latest,...remaining]);await older.click();
 const all=[latest,...newest.filter(id=>id!==removed&&id!==mine)];
 await expectIds(all);assert.equal(await older.count(),0);
 await toggle.click();await card.locator('.social-panel').waitFor({state:'hidden'});
 await toggle.click();await expectIds(all);
 // A periodic/visibility refresh also re-reads the extended window.
 await write({action:'delete',id:ids[1]},second);
 const updated=all.filter(id=>id!==ids[1]);
 await p.evaluate(()=>{document.activeElement?.blur();const el=document.querySelector('#histList '+'.social-card[data-social-key="pickup:fixture-game-0"]');el.scrollIntoView({block:'start'});document.dispatchEvent(new Event('visibilitychange'));});
 await expectIds(updated);await checkOverflow(p,'long comment thread');
 // A saved reaction is still successful if a subsequent older-page read
 // fails. Fall back to the authoritative first page, then allow recovery.
 await a.c.route(url=>url.pathname==='/api/social'&&url.searchParams.has('before'),r=>r.fulfill({status:503,json:{error:'temporary paging failure'}}),{times:1});
 if(await reaction.getAttribute('aria-expanded')!=='true')await reaction.click();
 await picker.locator('[data-reaction="fire"]').click();
 await card.locator('.social-inner > .social-status').filter({hasText:'Saved, but older comments could not refresh'}).waitFor({state:'visible'});
 await expectIds(updated.slice(0,30));
 assert.equal(await picker.locator('[data-reaction="fire"]').getAttribute('aria-pressed'),'true');
 await older.click();await expectIds(updated.slice(0,60));await older.click();await expectIds(updated);
 await a.c.close();console.log('PASS 65-comment thread, cursor, match/older comment reactions, remote edits/deletes, local edits/deletes, new comments, reopen, refresh and recovery');
}
async function quietMatchActions(){
 for(const [width,theme,reduce] of [[320,'light',true],[390,'dark',false]]){
   const v=await context(width,theme,null,reduce),p=v.page;await p.goto(origin+'/#feed');await visible(p,'#histList .feed-match');
   await adminLogin(p);await click(p,'.dock [data-tab=feed]');await visible(p,'#histList .history-action-toggle');
   const match=p.locator('#histList .feed-match').first(),menu=match.getByRole('button',{name:'Match actions'}),panel=match.locator('.history-actions');
   assert.equal(await panel.isVisible(),false);assert.equal(await match.locator('.feed-team-players .profile-avatar').count(),4);
   assert.ok(await match.evaluate(e=>e.closest('article.feed-match-card')!==null));
   await checkOverflow(p,'quiet match '+width);
   if(process.env.DINK_SMOKE_SCREENSHOTS){await delay(350);await p.screenshot({path:path.join(process.env.DINK_SMOKE_SCREENSHOTS,'quiet-feed-'+width+'.png')});}
   await menu.click();await panel.waitFor({state:'visible'});assert.equal(await menu.getAttribute('aria-expanded'),'true');
   assert.equal(await panel.getByRole('button',{name:'Switch the winner of this game'}).isVisible(),true);
   const before=await match.locator('.feed-team-winner .profile-name').allTextContents();
   await panel.getByRole('button',{name:'Switch the winner of this game'}).click();
   await p.waitForFunction(before=>JSON.stringify(Array.from(document.querySelector('#histList .feed-match').querySelectorAll('.feed-team-winner .profile-name'),e=>e.textContent))!==JSON.stringify(before),before);
   // Restore the fixture before other tests; verify the real server changed the winner.
   await panel.getByRole('button',{name:'Switch the winner of this game'}).click();
   await p.waitForFunction(before=>JSON.stringify(Array.from(document.querySelector('#histList .feed-match').querySelectorAll('.feed-team-winner .profile-name'),e=>e.textContent))===JSON.stringify(before),before);
   await panel.getByRole('button',{name:'Change the score for this game'}).click();await visible(p,'#histList .history-actions .score');
   await checkOverflow(p,'quiet score '+width);
   let release;v.holds.set('/api/games/update',new Promise(resolve=>{release=resolve;}));
   await panel.locator('.scchips [data-low="4"]').click();
   await panel.locator('.score[aria-busy="true"]').waitFor({state:'visible'});
   assert.equal(await panel.getByRole('button',{name:'Switch the winner of this game'}).isDisabled(),true,'winner cannot change while score saves');
   assert.equal(await panel.getByRole('button',{name:'Delete this game'}).isDisabled(),true,'game cannot be removed while score saves');
   v.holds.delete('/api/games/update');release();
   await p.waitForFunction(()=>document.querySelector('#histList .feed-match .feed-team:not(.feed-team-winner) .feed-team-score')?.textContent==='4');
   await panel.locator('.score').waitFor({state:'detached'});
   await panel.getByRole('button',{name:'Delete this game'}).click();await panel.getByRole('button',{name:'Confirm removal'}).waitFor({state:'visible'});
   await panel.locator('.history-delete-confirm').getByRole('button',{name:'Cancel'}).click();
   assert.equal(await panel.locator('.history-delete-confirm').isVisible(),false);
   await menu.click();await panel.waitFor({state:'hidden'});
   const id='fixture-quiet-remove-'+width;
   await api('/api/games',{id,a:[1,2],b:[3,4],winner:'a',score_a:11,score_b:8});
   await p.reload();await visible(p,'#histList .feed-match');
   const extra=p.locator('.social-game').filter({has:p.locator('.social-card[data-social-key="pickup:'+id+'"]')});
   await extra.getByRole('button',{name:'Match actions'}).click();
   await extra.locator('.history-rating > .history-rate').click();
   await extra.locator('.history-elo-apply').click();
   await extra.locator('.history-rated').waitFor({state:'visible'});
   await extra.locator('.history-rating > .history-rate').click();
   await extra.locator('.history-elo-apply').click();
   await extra.locator('.history-rated').waitFor({state:'detached'});
   await extra.getByRole('button',{name:'Delete this game'}).click();
   await extra.getByRole('button',{name:'Confirm removal'}).click();
   await extra.waitFor({state:'detached'});
   await v.c.close();
   console.log('PASS quiet match, condensed actions, score, remove confirmation, mobile',width);
 }
}
async function compactScoreFlow(){
 for(const [width,theme,reduce] of [[320,'light',true],[390,'dark',false],[430,'light',false]]){
   const v=await context(width,theme,null,reduce),p=v.page;
   await p.goto(origin+'/#play');await visible(p,'#regulars button');
   for(const id of [1,2,3,4])await click(p,'#regulars button:has([data-identity-player="'+id+'"])');
   await click(p,'#shuffle');await visible(p,'#play-match-0-a');
   const match=p.locator('#results .match').first(),picker=match.locator('.score-compact');
   await click(p,'#play-match-0-a');await picker.waitFor({state:'visible'});
   const id=await picker.getAttribute('data-score-game');
   assert.equal(await match.locator('.sides .profile-avatar').count(),4,'show identities only once');
   assert.equal(await picker.locator('.profile-avatar,.sctile').count(),0);
   assert.equal(await p.locator('#toast').evaluate(e=>e.classList.contains('show')),false,'winner acknowledgment must not obscure scoring');
   assert.match(await picker.locator('.score-prompt').textContent(),/^What did .+ score\?$/);
   await checkOverflow(p,'compact pickup score '+width);
   if(process.env.DINK_SMOKE_SCREENSHOTS){await delay(400);await match.evaluate(e=>e.scrollIntoView({block:'center'}));await delay(100);await match.screenshot({path:path.join(process.env.DINK_SMOKE_SCREENSHOTS,'compact-score-'+width+'.png')});}
   await picker.locator('[data-low="7"]').click();await picker.waitFor({state:'detached'});
   assert.match(await match.locator('.scfinal').textContent(),/11–7/);
   let saved=(await api('/api/data')).games.find(g=>g.id===id);assert.equal(saved.score_a,11);assert.equal(saved.score_b,7);
   await match.getByRole('button',{name:'Edit score'}).click();await picker.waitFor({state:'visible'});
   await picker.locator('[data-low="10"]').click();await picker.locator('.scmore').waitFor({state:'visible'});
   await picker.getByRole('button',{name:'One more'}).click();
   assert.match(await picker.locator('.scmore .muted').textContent(),/13–11/);
   await picker.getByRole('button',{name:'Save',exact:true}).click();await picker.waitFor({state:'detached'});
   assert.match(await match.locator('.scfinal').textContent(),/13–11/);
   saved=(await api('/api/data')).games.find(g=>g.id===id);assert.equal(saved.score_a,13);assert.equal(saved.score_b,11);
   // Undo the original result; a different winner immediately gets a score picker.
   await click(p,'#play-match-0-a');await p.waitForFunction(()=>document.querySelector('#play-match-0-a').getAttribute('aria-pressed')==='false');
   await click(p,'#play-match-0-b');await picker.waitFor({state:'visible'});
   await picker.getByRole('button',{name:'Skip score'}).click();await picker.waitFor({state:'detached'});
   assert.match(await match.locator('.scline').textContent(),/No score/);
   const afterSkip=(await api('/api/data')).games.find(g=>g.id===id);assert.equal(afterSkip.winner,'b');assert.equal(afterSkip.score_a,null);assert.equal(afterSkip.score_b,null);
   await match.getByRole('button',{name:'Add score'}).click();await picker.waitFor({state:'visible'});
   await picker.locator('[data-low="0"]').click();await picker.waitFor({state:'detached'});assert.match(await match.locator('.scfinal').textContent(),/11–0/);
   // The tournament team's action must stay on one line even at 320px.
   await route(p,'tournament','#tp-today');await click(p,'#tp-today');await click(p,'#tp-shuffle');
   const unpairs=p.locator('[data-setup=teams] .tp-unpair');await unpairs.first().waitFor({state:'visible'});
   assert.equal(await unpairs.count(),2);
   const measurements=await unpairs.evaluateAll(buttons=>buttons.map(b=>{
     const range=document.createRange();range.selectNodeContents(b);
     const rect=b.getBoundingClientRect(),row=b.closest('.tp-line').getBoundingClientRect();
     return {lines:range.getClientRects().length,inside:rect.right<=row.right+1,whiteSpace:getComputedStyle(b).whiteSpace};
   }));
   assert.ok(measurements.every(x=>x.lines===1&&x.inside&&x.whiteSpace==='nowrap'),JSON.stringify(measurements));
   await checkOverflow(p,'tournament Unpair '+width);
   if(process.env.DINK_SMOKE_SCREENSHOTS){await delay(300);await p.locator('[data-setup=teams]').evaluate(e=>e.scrollIntoView({block:'center'}));await delay(100);await p.locator('[data-setup=teams]').screenshot({path:path.join(process.env.DINK_SMOKE_SCREENSHOTS,'tournament-unpair-'+width+'.png')});}
   await unpairs.first().click();assert.equal(await unpairs.count(),1);await click(p,'#tp-shuffle');assert.equal(await unpairs.count(),2);
   await p.getByRole('button',{name:'Start tournament'}).click();await visible(p,'#tp-team-0-a');
   await click(p,'#tp-team-0-a');await visible(p,'.tp-score-picker .scchips');
   await p.locator('.tp-score-picker .scchips button').filter({hasText:/^7$/}).click();
   await p.locator('.tp-final').filter({hasText:'11–7'}).waitFor({state:'visible'});
   await v.c.close();
   console.log('PASS automatic pickup score, skip/undo, 10+, and one-line Unpair',width,theme);
 }
}
async function adminWelcomeFlow(admin){
 const player=(await api('/api/players',{name:'Welcome Fixture'})).player;
 const token=await seedSession('admin-welcome');
 await api('/api/account/profile',{action:'claim-roster',playerId:player.id,confirm:true},{cookie:token});
 const adminPath='/api/admin/player-accounts',welcomePath='/api/account/admin-welcome';
 const linkedAt=sqlite.prepare('SELECT linked_at FROM player_account_links WHERE player_id=?').get(player.id).linked_at;
 const grant={action:'grant-admin',playerId:player.id,linkedAt};
 for(const [width,theme,reduce] of [[320,'light',true],[390,'dark',false],[1280,'light',false]]){
   const v=await context(width,theme,token,reduce),p=v.page;
   await p.goto(origin+'/#play');await visible(p,'#rankedShuffle');
   await p.waitForFunction(()=>window.PB.store.state().players.length>0);
   await p.waitForFunction(()=>window.PB.accounts);
   await p.waitForFunction(()=>!document.querySelector('#admin-welcome').open);
   await api(adminPath,grant,{admin});
   // The regular data refresh path notices an in-session grant even without navigation.
   await p.evaluate(()=>window.PB.refreshStats());
   await p.waitForFunction(()=>document.querySelector('#admin-welcome').open,null,{timeout:35000});
   assert.equal(await p.locator('#admin-welcome .admin-capabilities li').count(),6);
   assert.equal(await p.locator('#admin-welcome-title').textContent(),'You’re an administrator!');
   const sapphire=theme==='dark'?'rgb(167, 213, 255)':'rgb(36, 90, 143)';
   const sapphireSoft=theme==='dark'?'rgb(32, 58, 80)':'rgb(237, 245, 253)';
   const welcomeTheme=await p.locator('#admin-welcome').evaluate(el=>{
     const css=s=>getComputedStyle(el.querySelector(s));
     return {heading:css('h2 span').color,icon:css('.admin-welcome-emblem').color,
       surface:css('.admin-welcome-emblem').backgroundColor,guide:css('.admin-capability-icon').backgroundColor,
       dialog:getComputedStyle(el).backgroundColor,card:css('.admin-capabilities li').backgroundColor,footer:css('.admin-welcome-footer').backgroundColor,
       paths:css('.admin-capabilities small').color,button:css('#admin-welcome-done').backgroundImage};
   });
   assert.equal(welcomeTheme.heading,sapphire);assert.equal(welcomeTheme.icon,sapphire);assert.equal(welcomeTheme.surface,sapphireSoft);
   assert.equal(welcomeTheme.guide,sapphireSoft);assert.equal(welcomeTheme.paths,sapphire);
   assert.equal(welcomeTheme.dialog,theme==='dark'?'rgb(24, 37, 47)':'rgb(255, 255, 255)');
   assert.equal(welcomeTheme.card,theme==='dark'?'rgb(28, 43, 55)':'rgb(255, 255, 255)');
   assert.equal(welcomeTheme.footer,welcomeTheme.dialog);
   assert.ok(welcomeTheme.button.includes(theme==='dark'?'123, 190, 240':'36, 90, 143'),welcomeTheme.button);

   const geometry=await p.locator('#admin-welcome').evaluate(el=>{
     const r=el.getBoundingClientRect(),footer=el.querySelector('footer').getBoundingClientRect(),close=el.querySelector('#admin-welcome-close').getBoundingClientRect();
     return {inside:r.left>=0&&r.right<=innerWidth+1&&r.top>=0&&r.bottom<=innerHeight+1,footer:footer.bottom<=r.bottom+1,close:close.right<=r.right+1,duration:getComputedStyle(el).animationDuration};
   });
   assert.ok(geometry.inside&&geometry.footer&&geometry.close,JSON.stringify(geometry));
   if(reduce)assert.equal(geometry.duration,'0s');
   if(process.env.DINK_SMOKE_SCREENSHOTS)await p.locator('#admin-welcome').screenshot({path:path.join(process.env.DINK_SMOKE_SCREENSHOTS,'admin-welcome-'+width+'.png')});
   if(width===320){
     // A failed dismissal is retained locally and retried on reload.
     v.failed.push(welcomePath);
     const before=v.requests.length;
     await click(p,'#admin-welcome-close');
     await p.waitForFunction(()=>!document.querySelector('#admin-welcome').open);
     for(let i=0;i<20&&!v.requests.slice(before).some(x=>new URL(x).pathname===welcomePath);i++)await delay(100);
     await delay(250);
     v.failed.splice(v.failed.indexOf(welcomePath),1);
     await p.reload();await visible(p,'#rankedShuffle');
   }else if(width===390){
     await click(p,'#admin-welcome-tools');
     await visible(p,'#admin-permissions-guide[open] .admin-capabilities');
     assert.equal(await p.locator('#admin-permissions-list .admin-capabilities li').count(),6);
     assert.match(await p.locator('#admin-permissions-list').textContent(),/Only the original password administrator/);
     await p.waitForFunction(()=>document.querySelector('.registration-mode .btn[aria-pressed=true]'));
     const toolsTheme=await p.locator('.account-administrator').evaluate(el=>{
       const css=s=>getComputedStyle(el.querySelector(s));
       return {header:css(':scope > .card-head h2').color,mark:css('.admin-area-mark').backgroundColor,
         guide:css('.admin-guide-mark').backgroundColor,mode:css('.registration-mode .btn[aria-pressed=true]').color,
         card:getComputedStyle(el).backgroundColor,guideSurface:css('.admin-guide').backgroundColor,capability:css('.admin-capabilities li').backgroundColor,root:getComputedStyle(document.documentElement).getPropertyValue('--card').trim(),
         danger:css('#account-admin-unlink').color};
     });
     assert.equal(toolsTheme.header,sapphire);assert.equal(toolsTheme.mark,sapphireSoft);assert.equal(toolsTheme.guide,sapphireSoft);assert.equal(toolsTheme.mode,sapphire);
     assert.equal(toolsTheme.danger,'rgb(255, 138, 128)');
     assert.equal(toolsTheme.card,'rgb(24, 37, 47)');assert.equal(toolsTheme.guideSurface,'rgb(24, 38, 48)');assert.equal(toolsTheme.capability,'rgb(28, 43, 55)');assert.equal(toolsTheme.root,'#1d2b24','non-admin surfaces stay green');

     if(process.env.DINK_SMOKE_SCREENSHOTS)await p.locator('#admin-permissions-guide').screenshot({path:path.join(process.env.DINK_SMOKE_SCREENSHOTS,'admin-guide-'+width+'.png')});
   }else{
     await p.keyboard.press('Escape');
   }
   await p.waitForFunction(()=>!document.querySelector('#admin-welcome').open);
   for(let i=0;i<30;i++){if(!(await api(welcomePath,null,{cookie:token})).grant)break;await delay(200);}
   assert.deepEqual(await api(welcomePath,null,{cookie:token}),{administrator:true,grant:null});
   await route(p,'profile','#profile-admin-badge');
   const badge=p.locator('#profile-admin-badge');
   assert.equal(await badge.innerText(),'Administrator');
   // Profile identity has a dedicated left-aligned status row, not spaced-out badges.
   const statusLayout=await badge.evaluate(el=>{
     const row=el.parentElement, linked=row.querySelector('.profile-linked-badge'),
       name=document.querySelector('#profile-linked-name'), a=linked.getBoundingClientRect(),
       b=el.getBoundingClientRect(), r=row.getBoundingClientRect(), n=name.getBoundingClientRect();
     // Layout offsets exclude the intentional entrance animation transform.
     const sameRow=Math.abs(linked.offsetTop+linked.offsetHeight/2-el.offsetTop-el.offsetHeight/2)<2;
     return {group:row.classList.contains('profile-status-badges'),start:Math.abs(a.left-r.left)<1&&Math.abs(r.left-n.left)<1,
       below:a.top>=n.bottom,inside:b.right<=r.right+1,sameRow,
       adjacent:sameRow?b.left-a.right>0&&b.left-a.right<=10:Math.abs(b.left-r.left)<1&&el.offsetTop>=linked.offsetTop+linked.offsetHeight};
   });
   assert.ok(statusLayout.group&&statusLayout.start&&statusLayout.below&&statusLayout.inside&&statusLayout.adjacent,JSON.stringify(statusLayout));
   if(width>=390)assert.ok(statusLayout.sameRow,'badges share a compact row at standard phone and desktop widths');
   assert.equal(await badge.locator('.admin-badge-shield').getAttribute('aria-hidden'),'true');
   const colors=await badge.evaluate(el=>({color:getComputedStyle(el).color,background:getComputedStyle(el).backgroundColor,
     halo:getComputedStyle(el.querySelector('.admin-badge-halo')).animationDuration,
     icon:getComputedStyle(el.querySelector('.admin-badge-shield')).animationDuration}));
   assert.equal(colors.color,theme==='dark'?'rgb(167, 213, 255)':'rgb(36, 90, 143)');
   assert.equal(colors.background,theme==='dark'?'rgb(32, 58, 80)':'rgb(237, 245, 253)');
   if(reduce){
     assert.equal(colors.halo,'0s');assert.equal(colors.icon,'0s');
     assert.equal(await badge.locator('.admin-badge-halo').isVisible(),false);
     assert.equal(await badge.evaluate(el=>el.classList.contains('admin-grant-pulse')),false);
   }else{
     assert.equal(colors.halo,'5s');assert.equal(colors.icon,'5s');
     assert.equal(await badge.evaluate(el=>el.classList.contains('admin-grant-pulse')),true,'new grant pulses on the first visible Profile visit');
     // A single moving radial gradient must actually change its position.
     // The stop opacities taper monotonically to transparent, not two dashes.
     const light=badge.locator('#admin-halo-light');
     const stops=await light.evaluate(el=>Array.from(el.querySelectorAll('stop'),s=>({opacity:Number(s.getAttribute('stop-opacity')),color:getComputedStyle(s).stopColor})));
     assert.ok(stops.length>=6&&stops.at(-1).opacity===0&&stops.every((s,i)=>i===0||s.opacity<=stops[i-1].opacity));
     assert.equal(stops[0].color,theme==='dark'?'rgb(136, 212, 255)':'rgb(49, 139, 210)');
     assert.equal(await badge.locator('.admin-halo-trace').evaluate(el=>getComputedStyle(el).strokeDasharray),'none');
     const position=()=>light.evaluate(el=>[el.getAttribute('cx'),el.getAttribute('cy')].join(','));
     const before=await position();
     await p.waitForFunction(old=>{const el=document.querySelector('#admin-halo-light');return [el.getAttribute('cx'),el.getAttribute('cy')].join(',')!==old;},before);
     const bounds=await badge.evaluate(el=>{const box=el.getBoundingClientRect(),r=el.querySelector('.admin-halo-trace').getBBox(),svg=el.querySelector('.admin-badge-halo').getBoundingClientRect();return {box:{w:box.width,h:box.height},rect:{w:r.width,h:r.height},contained:svg.left>=box.left-2&&svg.right<=box.right+2};});
     assert.ok(bounds.contained&&Math.abs(bounds.rect.w-bounds.box.w)<4&&Math.abs(bounds.rect.h-bounds.box.h)<4,JSON.stringify(bounds));
     await p.waitForFunction(()=>!document.querySelector('#profile-admin-badge').classList.contains('admin-grant-pulse'));
     if(process.env.DINK_SMOKE_SCREENSHOTS){
       await p.waitForFunction(()=>{const g=document.querySelector('#admin-halo-light'),b=document.querySelector('.admin-halo-trace').getBBox();return +g.getAttribute('cy')<2&&Math.abs(+g.getAttribute('cx')-b.width/2)<8;});
       await badge.screenshot({path:path.join(process.env.DINK_SMOKE_SCREENSHOTS,'admin-halo-'+width+'.png')});
     }
     await route(p,'play','#rankedShuffle');const asleep=await position();await delay(200);assert.equal(await position(),asleep,'no animation on hidden Profile tab');
     await route(p,'profile','#profile-admin-badge');
     assert.equal(await badge.evaluate(el=>el.classList.contains('admin-grant-pulse')),false,'ordinary navigation does not replay the grant pulse');
     await p.emulateMedia({reducedMotion:'reduce'});await delay(100);const still=await position();await delay(200);assert.equal(await position(),still,'reduced motion stops gradient updates');
     await p.emulateMedia({reducedMotion:'no-preference'});
   }
   await checkOverflow(p,'admin sapphire badge '+width);
   await p.reload();await visible(p,'#profile-admin-badge');
   await p.evaluate(()=>window.PB.refreshStats());
   await delay(400);
   assert.equal(await p.locator('#admin-welcome').isVisible(),false);
   assert.equal(await p.locator('#profile-admin-badge').evaluate(el=>el.classList.contains('admin-grant-pulse')),false);
   await api(adminPath,{...grant,action:'revoke-admin'},{admin});
   await p.evaluate(()=>window.PB.refreshStats());
   await p.waitForFunction(()=>!window.PB.store.isPlayerAdmin());
   await p.locator('#profile-admin-badge').waitFor({state:'hidden'});
   assert.equal(await p.locator('#admin-welcome').isVisible(),false);
   await v.c.close();
   console.log('PASS administrator welcome, guide, sapphire halo, one-time grant pulse and reduced motion',width,theme);
 }
 // Password-only admin has the same permanent guide, never a player welcome.
 const guest=await context(390,'light',null);await guest.page.goto(origin+'/#play');await adminLogin(guest.page);
 await click(guest.page,'#admin-permissions-guide summary');await visible(guest.page,'#admin-permissions-list .admin-capabilities');
 assert.equal(await guest.page.locator('#admin-welcome').isVisible(),false);await guest.c.close();
}

async function pickupRotation(){
 for(const [width,theme,reduce] of [[320,'light',true],[390,'dark',false],[1280,'light',false]]){
   const v=await context(width,theme,null,reduce),p=v.page;
   await p.goto(origin+'/#play');
   await p.waitForFunction(()=>document.querySelectorAll('#regulars>.reg').length>=8);
   const leagueRequests=()=>v.requests.filter(x=>new URL(x).pathname==='/api/league').length;
   const state=()=>p.evaluate(()=>window.PB.store.state());
   const leagueBefore=leagueRequests();
   assert.equal(await p.locator('#rankedCb').isChecked(),false);
   await checkOverflow(p,'ranked toggle '+width);
   if(reduce)assert.equal(await p.locator('#rankedShuffle .slider').evaluate(el=>getComputedStyle(el).transitionDuration),'0s');
   for(let id=1;id<=8;id++)await click(p,'#regulars button:has([data-identity-player="'+id+'"])');
   await click(p,'#shuffle');await visible(p,'#results .match');
   assert.equal(leagueRequests(),leagueBefore,'variety mode needs no ranking request');
   let r=(await state()).round;
   const firstId=r.id;
   await click(p,'#editTeams');
   const first=r.matches[0].a[0].id,second=r.matches[1].b[0].id;
   await click(p,'#results .side button:has([data-identity-player="'+first+'"])');
   await click(p,'#results .side button:has([data-identity-player="'+second+'"])');
   await click(p,'#editTeams');
   r=(await state()).round;
   assert.equal(r.matches[0].a[0].id,second);
   assert.equal(r.matches[1].b[0].id,first);
   await p.locator('#rankedCb').check();
   await textHas(p,'#rankedStatus','Applies to the next shuffle');
   v.failed.push('/api/league');
   await click(p,'#skipRound');
   await textHas(p,'#rankedStatus','Could not load rankings');
   assert.equal((await state()).round.id,firstId,'failed ranking fetch must not consume the round');
   assert.equal(Object.keys((await state()).rotation.partners).length,0);
   v.failed.splice(v.failed.indexOf('/api/league'),1);
   await click(p,'#skipRound');
   await p.waitForFunction(id=>window.PB.store.state().round?.id!==id,firstId);
   await visible(p,'#results .match');
   const after=await state();
   assert.equal(after.round.ranked,true);
   assert.equal(leagueRequests(),leagueBefore+2);
   const key=(a,b)=>JSON.stringify([String(a),String(b)].sort());
   assert.equal(Object.keys(after.rotation.partners).length,4);
   assert.equal(Object.keys(after.rotation.opponents).length,8);
   for(const m of r.matches){
     for(const side of [m.a,m.b])assert.equal(after.rotation.partners[key(side[0].id,side[1].id)],1);
     for(const a of m.a)for(const b of m.b)assert.equal(after.rotation.opponents[key(a.id,b.id)],1);
   }
   const rotation=JSON.stringify(after.rotation);
   await click(p,'#shuffle');
   await p.waitForFunction(id=>window.PB.store.state().round?.id!==id,after.round.id);
   assert.equal(JSON.stringify((await state()).rotation),rotation,'ranked re-deals do not consume pairings');
   const oldRound=(await state()).round.id;
   await click(p,'#restartRotation');await visible(p,'#restartRotationYes');
   await click(p,'#restartRotationNo');
   assert.equal((await state()).round.id,oldRound);
   assert.equal(JSON.stringify((await state()).rotation),rotation);
   await click(p,'#restartRotation');
   v.failed.push('/api/league');
   await click(p,'#restartRotationYes');
   await textHas(p,'#rankedStatus','Could not load rankings');
   assert.equal((await state()).round.id,oldRound);
   assert.equal(JSON.stringify((await state()).rotation),rotation);
   v.failed.splice(v.failed.indexOf('/api/league'),1);
   await click(p,'#restartRotationYes');
   await p.waitForFunction(id=>window.PB.store.state().round?.id!==id,oldRound);
   assert.ok(Object.values((await state()).rotation).every(x=>Object.keys(x).length===0));
   assert.equal((await state()).round.ranked,true);
   assert.equal(Object.keys((await state()).here).length,8);
   await p.reload();await visible(p,'#rankedShuffle');assert.equal(await p.locator('#rankedCb').isChecked(),true);
   await p.locator('#rankedCb').uncheck();
   await click(p,'#shuffle');assert.equal((await state()).round.ranked,false);
   // A real fixture game survives a variety-first restart. No server write
   // should be issued by the reset itself.
   const match=(await state()).round.matches[0];
   await click(p,'#play-match-0-a');
   await p.waitForFunction(id=>window.PB.store.state().games.some(g=>g.id===id),match.id);
   await p.waitForFunction(()=>document.querySelector('#play-match-0-a')?.getAttribute('aria-pressed')==='true');
   const games=JSON.stringify((await state()).games);
   const already=(await state()).round.id;
   await click(p,'#restartRotation');await visible(p,'#restartRotationYes');
   await checkOverflow(p,'restart confirmation '+width);
   await click(p,'#restartRotationYes');
   await p.waitForFunction(id=>window.PB.store.state().round?.id!==id,already);
   assert.equal(JSON.stringify((await state()).games),games);
   assert.equal((await state()).round.ranked,false);
   assert.ok(Object.values((await state()).rotation).every(x=>Object.keys(x).length===0));
   await checkOverflow(p,'ranked toggle '+width);
   if(process.env.DINK_SMOKE_SCREENSHOTS)await p.locator('#rankedShuffle').screenshot({path:path.join(process.env.DINK_SMOKE_SCREENSHOTS,'ranked-'+width+'.png')});
   await v.c.close();
   console.log('PASS Play rotation, hand-swaps, ranked switch, retry, re-deal and reload',width,theme);
 }
}
async function playerPickerGrid(){
 // Long names (including a long unbroken surname), styled animated
 // avatar, and a realistically sized roster. All fixtures are synthetic.
 const picks=[];
 for(const name of ['Alex Example','Blake VanEvergreen','Casey Longsurname','Dana Taylor','Ellis Avery','Finley Cole','Gray Diaz','Hayden Reed','Indigo Santos']){
   picks.push((await api('/api/players',{name})).player);
 }
 const member=await seedSession('picker');
 const featured=picks[0];
 await api('/api/account/profile',{action:'claim-roster',playerId:featured.id,confirm:true},{cookie:member});
 await api('/api/account/profile',{action:'update',name:featured.name,appearance:{avatar:'preset:gc-smash-animated',font:'classic',color:'garnet'}},{cookie:member});
 async function geometry(p,selector){
   return p.locator(selector).evaluate(el=>{
     const cards=Array.from(el.children), rect=e=>e.getBoundingClientRect();
     return {columns:getComputedStyle(el).gridTemplateColumns.split(' ').length,
       cards:cards.map(c=>{const r=rect(c),n=c.querySelector('.profile-name'),a=c.querySelector('.profile-avatar'),nr=rect(n),ar=rect(a);
         return {x:r.x,y:r.y,w:r.width,h:r.height,name:n.textContent,avatar:ar.width,avatarH:ar.height,
           contains:nr.right<=r.right+1&&nr.left>=r.left-1&&nr.bottom<=r.bottom+1&&ar.right<=r.right+1&&ar.left>=r.left-1,
           nameFits:n.scrollWidth<=n.clientWidth+1,
           stacked:!n.querySelector('.profile-name-rest')||rect(n.querySelector('.profile-name-rest')).top>=rect(n.querySelector('.profile-name-first')).bottom-1}
       })};
   });
 }
 for(const [width,theme] of [[320,'light'],[390,'dark'],[430,'light'],[1280,'dark']]){
   const v=await context(width,theme,null,width===320),p=v.page;
   await p.goto(origin+'/#play');await p.waitForFunction(n=>document.querySelectorAll('#regulars>.reg').length>=n,picks.length);
   await delay(350);
   const away=await geometry(p,'#regulars');
   assert.equal(away.columns,2);
   for(let i=0;i<away.cards.length;i++){
     const c=away.cards[i];assert.ok(c.contains&&c.nameFits,JSON.stringify({width,c}));assert.ok(c.avatar>=(width<=360?39:43)-1);assert.equal(c.avatar,c.avatarH);
     if(i%2===1){assert.ok(Math.abs(c.y-away.cards[i-1].y)<1&&Math.abs(c.w-away.cards[i-1].w)<1&&c.x>away.cards[i-1].x,JSON.stringify(c));}
     if(c.name.includes('\n'))assert.ok(c.stacked,JSON.stringify(c));
   }
   const featuredSelector='#regulars button:has([data-identity-player="'+featured.id+'"])';
   await p.waitForFunction(s=>document.querySelector(s+' img')?.currentSrc.includes('gc-smash'),featuredSelector);
   assert.equal(await p.locator(featuredSelector).getAttribute('data-color'),'garnet');
   assert.equal(await p.locator(featuredSelector+' .player-identity').getAttribute('data-font'),'classic');
   if(process.env.DINK_SMOKE_SCREENSHOTS)await p.locator('#regulars').screenshot({path:path.join(process.env.DINK_SMOKE_SCREENSHOTS,'picker-'+width+'.png')});
   for(const player of picks.slice(0,4))await click(p,'#regulars button:has([data-identity-player="'+player.id+'"])');
   await p.waitForFunction(()=>document.querySelectorAll('#chips>.chip').length===4);
   await delay(350);
   const here=await geometry(p,'#chips');assert.equal(here.columns,2);
   for(const c of here.cards){assert.ok(c.contains&&c.nameFits,JSON.stringify({width,c}));assert.ok(c.avatar>=(width<=360?45:51)-1);}
   assert.ok(Math.abs(here.cards[0].y-here.cards[1].y)<1);
   await p.getByRole('button',{name:'Remove '+featured.name+' from today'}).click();
   await p.waitForFunction(()=>document.querySelectorAll('#chips>.chip').length===3);
   await visible(p,featuredSelector);
   await click(p,'#clearToday');await p.waitForFunction(()=>document.querySelectorAll('#chips>.chip').length===0);
   await checkOverflow(p,'picker '+width);
   await v.c.close();console.log('PASS two-column player picker',width,theme,away.cards.length+' players');
 }
}
async function statsCardScrolling(){
 // Add enough players with singles results to exceed the former 65vh cap.
 // The smaller Doubles filter then proves the card shrinks dynamically.
 const ids=[];
 for(let i=0;i<24;i++){
   const added=await api('/api/players',{name:'Long Fixture '+String(i+1).padStart(2,'0')});
   ids.push(added.player.id);
 }
 for(let i=0;i<ids.length;i+=2)await api('/api/games',{id:'scroll-fixture-'+i,a:[ids[i]],b:[ids[i+1]],winner:'a',score_a:11,score_b:7});
 for(const [width,theme] of [[320,'light'],[390,'dark'],[430,'light'],[1280,'dark']]){
   const v=await context(width,theme,null,true),p=v.page;
   await p.goto(origin+'/#stats');await p.waitForFunction(()=>document.querySelectorAll('#board tbody tr').length>=24);
   async function measurement(){
     return p.locator('#board').evaluate(el=>{
       const style=getComputedStyle(el);
       el.scrollTop=100;
       const result={height:el.clientHeight,contentHeight:el.scrollHeight,scrollTop:el.scrollTop,overflowY:style.overflowY,maxHeight:style.maxHeight,rows:el.querySelectorAll('tbody tr').length,columns:el.querySelectorAll('thead th').length};
       el.scrollTop=0;return result;
     });
   }
   const full=await measurement();assert.equal(full.overflowY,'visible');assert.equal(full.maxHeight,'none');
   assert.ok(full.height>=full.contentHeight-1&&full.scrollTop===0&&full.height>900,JSON.stringify(full));
   assert.equal(full.columns,7);await checkOverflow(p,'long stats '+width);
   await p.evaluate(()=>window.scrollTo(0,document.documentElement.scrollHeight));
   const end=await p.evaluate(()=>({y:window.scrollY,bottom:document.querySelector('#board tbody tr:last-child').getBoundingClientRect().bottom,screen:innerHeight,dock:document.querySelector('.dock').getBoundingClientRect().top}));
   assert.ok(end.y>0&&end.bottom<=end.dock+1,JSON.stringify(end));
   await p.evaluate(()=>window.scrollTo(0,0));
   await click(p,'#statSeg [data-f="doubles"]');
   await p.waitForFunction(count=>document.querySelectorAll('#board tbody tr').length<count,full.rows);
   const small=await measurement();assert.ok(small.height<full.height&&small.rows<=full.rows-24&&small.scrollTop===0,JSON.stringify(small));
   await click(p,'#statSeg [data-f="all"]');
   await p.waitForFunction(count=>document.querySelectorAll('#board tbody tr').length===count,full.rows);
   await p.locator('#sortBy').selectOption('pct');
   await click(p,'#board .plink');await visible(p,'#playerTitle');
   await p.getByRole('button',{name:'All players',exact:true}).click();
   await p.waitForFunction(count=>document.querySelectorAll('#board tbody tr').length===count,full.rows);
   const returned=await measurement();assert.equal(returned.overflowY,'visible');assert.equal(returned.maxHeight,'none');assert.ok(returned.height>=returned.contentHeight-1&&returned.scrollTop===0);
   await v.c.close();console.log('PASS page-scroll leaderboard',width,full.rows+' rows',full.height+'px -> '+small.height+'px');
 }
}

async function dockRootNavigation(){
 for(const [width,theme,reduce] of [[320,'light',true],[390,'dark',false],[1280,'light',true]]){
   const {c,page:p}=await context(width,theme,null,reduce);
   await p.goto(origin+'/#stats');await visible(p,'#board table');
   assert.equal(await p.locator('#account-stats-link').count(),0);
   const back=p.getByRole('button',{name:'All players',exact:true});
   assert.equal(await back.isVisible(),false);
   await click(p,'#statSeg [data-f="doubles"]');
   await p.locator('#sortBy').selectOption('pct');
   await click(p,'#board .plink');await visible(p,'#playerTitle');await back.waitFor({state:'visible'});
   assert.equal(await p.locator('#board button').filter({hasText:'All players'}).count(),0);
   assert.equal(await back.evaluate(e=>e.parentElement.id),'view-stats');
   await checkOverflow(p,'stats detail '+width);
   if(process.env.DINK_SMOKE_SCREENSHOTS){await delay(350);await p.screenshot({path:path.join(process.env.DINK_SMOKE_SCREENSHOTS,'stats-detail-'+width+'.png')});}
   await back.click();await visible(p,'#board table');assert.equal(await back.isVisible(),false);
   assert.equal(await p.locator('#statSeg [data-f="doubles"]').getAttribute('aria-pressed'),'true');
   assert.equal(await p.locator('#sortBy').inputValue(),'pct');
   await click(p,'#board .plink');await visible(p,'#playerTitle');
   await click(p,'.dock [data-tab=stats]');await visible(p,'#board table');assert.equal(await back.isVisible(),false);
   assert.equal(await p.locator('#sortBy').inputValue(),'pct');
   await p.waitForFunction(()=>window.scrollY<2);
   await click(p,'.dock [data-tab=league]');await visible(p,'#league-standings');
   await click(p,'#league-tournament-link');await visible(p,'#view-tournament');
   await click(p,'.dock [data-tab=league]');await visible(p,'#league-standings');
   assert.equal(await p.locator('#view-tournament').isVisible(),false);
   for(const [tab,view] of [['profile','#view-profile'],['play','#view-play'],['feed','#view-feed'],['league','#league-standings'],['stats','#view-stats']]){
     await click(p,'.dock [data-tab='+tab+']');await visible(p,view);
     await p.evaluate(()=>window.scrollTo(0,document.documentElement.scrollHeight));
     await click(p,'.dock [data-tab='+tab+']');
     await p.waitForFunction(()=>window.scrollY<2);
     assert.equal(await p.locator('.dock [aria-current=page]').getAttribute('data-tab'),tab);
     assert.equal(await p.locator(view).isVisible(),true);
   }
   await c.close();console.log('PASS external All players back, preserved filters, dock root navigation',width,theme);
 }
}
async function feedNavigation(){
 for(const [width,theme,reduce] of [[320,'light',true],[390,'dark',false],[430,'light',false],[1280,'dark',true]]){
   const {c,page:p}=await context(width,theme,null,reduce);
   await p.goto(origin+'/#play');await visible(p,'#view-play');
   const gear=p.getByRole('button',{name:'Menu',exact:true});
   const header=await p.locator('.top').evaluate(el=>{
     const brand=el.querySelector('.brand').getBoundingClientRect(), button=el.querySelector('#gear').getBoundingClientRect(), header=el.getBoundingClientRect();
     const icon=el.querySelector('#gear .ico').getBoundingClientRect(), text=el.querySelector('#gear span').getBoundingClientRect();
     return {inside:brand.left>=header.left&&button.right<=header.right&&brand.right<=button.left,beside:icon.right<=text.left&&Math.abs((icon.top+icon.bottom)-(text.top+text.bottom))<2,tap:button.height>=44};
   });
   assert.ok(header.inside&&header.beside&&header.tap,JSON.stringify({width,header}));
   await checkOverflow(p,'menu header '+width);
      const tabs=p.locator('.dock a');
   assert.deepEqual(await tabs.evaluateAll(els=>els.map(a=>a.textContent.trim())),['Profile','Stats','Play','League','Feed']);
   await click(p,'.dock [data-tab=feed]');await visible(p,'#view-feed #histList .social-card');
   assert.equal(await p.locator('.dock [aria-current=page]').getAttribute('data-tab'),'feed');
   assert.equal(await p.locator('#view-more').isVisible(),false);
   await visible(p,'#errEmpty'); // the error panel is still part of Feed
   await checkOverflow(p,'feed '+width);
   if(process.env.DINK_SMOKE_SCREENSHOTS)await p.screenshot({path:path.join(process.env.DINK_SMOKE_SCREENSHOTS,'feed-'+width+'.png')});
   await click(p,'#gear');await visible(p,'#settings-more-link');
   assert.equal(await p.locator('#gear').getAttribute('aria-expanded'),'true');
   await p.waitForFunction(()=>{const t=getComputedStyle(document.querySelector('#gear .ico')).transform;return t!=='none'&&Math.abs(new DOMMatrix(t).a+1)<.02});
   assert.equal(await gear.locator('span').textContent(),'Menu');
   assert.equal(await gear.locator('span').evaluate(el=>getComputedStyle(el).transform),'none');

   assert.equal(await p.locator('#settings').evaluate(el=>el.inert),false);
   await delay(250);const pop=await p.locator('#settings').boundingBox(),gearBox=await p.locator('#gear').boundingBox();
   assert.ok(Math.abs(pop.x+pop.width-gearBox.x-gearBox.width)<3,'Settings aligns to gear');
   await click(p,'#settings [data-theme-choice="'+(theme==='dark'?'light':'dark')+'"]');
   await p.waitForFunction(t=>document.documentElement.dataset.theme===t,theme==='dark'?'light':'dark');
   await click(p,'#settings [data-theme-choice="'+theme+'"]');
   if(process.env.DINK_SMOKE_SCREENSHOTS)await p.screenshot({path:path.join(process.env.DINK_SMOKE_SCREENSHOTS,'settings-'+width+'.png')});
   await click(p,'#settings-more-link');await visible(p,'#view-more');
   await p.locator('#settings').waitFor({state:'hidden'});
   assert.equal(await p.locator('#settings').evaluate(el=>el.inert),true);
   assert.equal(await p.locator('#gear').getAttribute('aria-expanded'),'false');
   assert.equal(await p.locator('.dock [aria-current=page]').count(),0);
   assert.equal(await p.locator('#dockInd.on').count(),0);
   assert.equal(await p.locator('#gear.settings-active').count(),1);
   for(const selector of ['#adminPass','#more-players-link','#exportBtn','#resetLocal','#about-card'])await visible(p,selector);
   await p.getByRole('heading',{name:'Report a problem or idea'}).waitFor({state:'visible'});
   await checkOverflow(p,'more '+width);
   await click(p,'#more-players-link');await visible(p,'#view-players');
   await click(p,'#view-players .more-back');await visible(p,'#view-more');
   assert.equal(await p.locator('#more-players-link').evaluate(el=>document.activeElement===el),true);
   await click(p,'#gear');await visible(p,'#settings-more-link');await p.keyboard.press('Escape');
   await p.locator('#settings').waitFor({state:'hidden'});
   await click(p,'.dock [data-tab=feed]');await visible(p,'#view-feed #histList .social-card');
   await route(p,'history','#view-feed #histList .social-card');
   assert.equal(await p.locator('.dock [aria-current=page]').getAttribute('data-tab'),'feed');
   await p.reload();await visible(p,'#view-feed #histList .social-card');
   await c.close();console.log('PASS Feed dock, Settings → More, roster back, legacy history, themes',width,theme);
 }
}

async function aboutGuide(){
 const destinations=[['#play','#view-play'],['#stats','#view-stats'],['#league','#league-standings'],['#tournament','#view-tournament'],['#profile','#view-profile'],['#feed','#view-feed']];
 for(const [width,theme,reduce] of [[320,'light',true],[390,'dark',false],[430,'light',false],[1280,'dark',true]]){
   const {c,page:p}=await context(width,theme,null,reduce);
   await p.goto(origin+'/#more');await visible(p,'#about-card');
   const about=p.locator('#about-card');
   assert.equal(await about.locator('.about-feature').count(),destinations.length);
   assert.equal(await about.evaluate(el=>el.previousElementSibling.id),'more-players-link');
   assert.equal(await about.evaluate(el=>el.nextElementSibling.id),'shared-stats-card');
   await p.waitForFunction(()=>document.querySelector('#shared-stats-card')?.nextElementSibling?.textContent.includes('Report a problem or idea'));

   await textHas(p,'#about-card','About DINK Teams');
   await textHas(p,'#about-card','Elo (ranking)');
   await textHas(p,'#about-card','Linked players can react and comment');
   const metrics=await about.evaluate(el=>{
     const links=[...el.querySelectorAll('.about-feature')],r=el.getBoundingClientRect();
     return {count:new Set(links.map(a=>Math.round(a.getBoundingClientRect().left))).size,
       inside:links.every(a=>{const b=a.getBoundingClientRect();return b.left>=r.left&&b.right<=r.right&&a.scrollWidth<=a.clientWidth+1}),
       motion:getComputedStyle(links[0]).transitionDuration};
   });
   assert.equal(metrics.count,width>=650?2:1);assert.ok(metrics.inside,JSON.stringify(metrics));
   if(reduce)assert.equal(metrics.motion,'0s');
   await checkOverflow(p,'about '+width+' '+theme);
   if(process.env.DINK_SMOKE_SCREENSHOTS)await about.screenshot({path:path.join(process.env.DINK_SMOKE_SCREENSHOTS,'about-'+width+'.png')});
   for(const [href,target] of destinations){
     await about.locator('a[href="'+href+'"]').click();
     await p.waitForFunction(h=>location.hash===h,href);await visible(p,target);
     await route(p,'more','#about-card');
   }
   await c.close();console.log('PASS About guide links, layout, and motion',width,theme);
 }
}

async function profilePaletteFlow(token){
 const colors=['mint','blue','gold','plum','coral','slate','garnet','teal','indigo','orange','lime','rose'];
 await api('/api/account/profile',{action:'claim-roster',playerId:1,confirm:true},{cookie:token});
 await api('/api/account/profile',{action:'update',name:'Richard Fixture',appearance:{avatar:'initials',font:'dink',color:'garnet'}},{cookie:token});
 for(const [width,theme,chosen] of [[320,'light','teal'],[390,'dark','garnet'],[430,'light','orange'],[1280,'dark','rose']]){
   const v=await context(width,theme,token),p=v.page;
   await p.goto(origin+'/#profile');await visible(p,'#profile-linked');await click(p,'#profile-edit-toggle');
   assert.equal(await p.locator('input[name="profile-color-choice"]').count(),12);
   const inks=new Set();
   for(const color of colors){
     await selection(p,'color',color);await confirmAppearance(p,color);
     await p.waitForFunction(()=>{
       const el=document.querySelector('#profile-preview'),name=el.querySelector('.profile-name');
       const ctx=document.createElement('canvas').getContext('2d');
       ctx.fillStyle=getComputedStyle(el).getPropertyValue('--profile-ink').trim();const target=ctx.fillStyle;
       ctx.fillStyle=getComputedStyle(name).color;return ctx.fillStyle===target;
     });
     await delay(100);
     const palette=await p.evaluate(()=>{
       const preview=document.querySelector('#profile-preview'),name=preview.querySelector('.profile-name'),avatar=preview.querySelector('.profile-avatar');
       const picked=document.querySelector('input[name="profile-color-choice"]:checked').nextElementSibling;
       const contrast=(a,b)=>{
         const lum=s=>(s.match(/[\d.]+/g)||[]).slice(0,3).map(Number).map(x=>x/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4).reduce((sum,x,i)=>sum+x*[.2126,.7152,.0722][i],0);
         const x=lum(a),y=lum(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);
       };
       const cs=getComputedStyle(name),ink=cs.color,root=getComputedStyle(preview),a=getComputedStyle(avatar),o=getComputedStyle(picked);
       const card=getComputedStyle(document.querySelector('#account-card')).backgroundColor;
       const surfaceChecks=[];
       if(preview.dataset.color==='garnet'){
         for(const cls of ['side a','side b','side win']){
           const surface=document.createElement('div');surface.className=cls;
           const identity=document.createElement('span');identity.className='profile-identity';identity.dataset.color='garnet';
           const text=document.createElement('span');text.className='profile-name';text.textContent='Garnet player';
           identity.append(text);surface.append(identity);document.body.append(surface);
           surfaceChecks.push(contrast(getComputedStyle(text).color,getComputedStyle(surface).backgroundColor));
           surface.remove();
         }
       }
       return {ink,preview:contrast(ink,root.backgroundColor),avatar:contrast(a.color,a.backgroundColor),option:contrast(o.color,o.backgroundColor),card:contrast(ink,card),fits:picked.scrollWidth<=picked.clientWidth+1,surfaceChecks};
     });
     // All twelve names use distinct, readable ink in both themes.
     assert.ok(palette.preview>=4.5&&palette.avatar>=4.5&&palette.option>=4.5&&palette.card>=4.5&&palette.fits&&palette.surfaceChecks.every(n=>n>=4.5),JSON.stringify({width,theme,color,palette}));
     inks.add(palette.ink);
     if(color==='garnet')assert.equal(palette.ink,theme==='dark'?'rgb(244, 109, 99)':'rgb(115, 0, 10)');
   }
   assert.equal(inks.size,12);
   await selection(p,'color',chosen);await confirmAppearance(p,chosen);await delay(230);
   const previewInk=await p.locator('#profile-preview .profile-name').evaluate(el=>getComputedStyle(el).color);
   if(process.env.DINK_SMOKE_SCREENSHOTS)await p.locator('.profile-color-choices').screenshot({path:path.join(process.env.DINK_SMOKE_SCREENSHOTS,'palettes-'+width+'.png')});
   await click(p,'#profile-edit-save');
   await p.waitForFunction(c=>document.querySelector('#profile-linked').dataset.color===c&&document.querySelector('#profile-edit-toggle').getAttribute('aria-expanded')==='false',chosen);
   assert.equal((await api('/api/data')).players.find(x=>x.id===1).appearance.color,chosen);
   await delay(250);assert.equal(await p.locator('#profile-linked-name').evaluate(el=>getComputedStyle(el).color),previewInk);
   await p.reload();await visible(p,'#profile-linked');await p.waitForFunction(c=>document.querySelector('#profile-linked').dataset.color===c,chosen);
   await route(p,'stats','#board .stats-identity');const identity=p.locator('#board [data-identity-player="1"]');
   await identity.waitFor({state:'visible'});assert.equal(await identity.getAttribute('data-color'),chosen);
   assert.equal(await identity.locator('.profile-name').evaluate(el=>getComputedStyle(el).color),previewInk);
   await route(p,'play','#regulars button');const player=p.locator('#regulars [data-identity-player="1"]');
   assert.equal(await player.getAttribute('data-color'),chosen);
   assert.equal(await player.locator('.profile-name').evaluate(el=>getComputedStyle(el).color),previewInk);
   await checkOverflow(p,'profile palette '+width);await v.c.close();
   console.log('PASS twelve profile accents, contrast, save, reload, Stats and Play',width,theme);
 }
}

(async()=>{
 worker=(await import(pathToFileURL(path.join(root,'src/entry.js')).href)).default;
 // Initialize guest-only runtime, then explicitly apply all six account files twice.
 await api('/api/data');
 sqlite.exec(fs.readFileSync(root+'/migrations/0002_tournament_results.sql','utf8'));
 for(let i=0;i<2;i++)for(const f of fs.readdirSync(root+'/migrations').filter(f=>/^000[3-8]_/.test(f)).sort())sqlite.exec(fs.readFileSync(root+'/migrations/'+f,'utf8'));
 const admin=(await api('/api/admin/login',{password:env.ADMIN_PASSWORD})).token;
 for(const name of ['Richard Fixture','Morgan Longname','Taylor Player','Jesse Player','Casey Player','Jordan Player','Pending Player','Invited Player'])await api('/api/players',{name});
 for(let i=0;i<6;i++){const id='fixture-game-'+i;await api('/api/games',{id,a:[1,2],b:[3,4],winner:i===4?'b':'a',score_a:i===4?7:11,score_b:i===4?11:7});}
 const game=(await api('/api/data',null,{admin})).games[0];await api('/api/admin/league',{include:true,games:[{id:game.id,revision:game.revision}]},{admin});
 const token=await seedSession('richard'),pendingToken=await seedSession('pending'),newToken=await seedSession('new'),inviteToken=await seedSession('invited');
 if(process.argv.includes('--webkit')) browser=await webkit.launch({headless:true});
 else if(process.env.DINK_SERVERLESS_CHROMIUM==='1'){
   const sp=(await import(process.env.DINK_SERVERLESS_CHROMIUM_PATH || '@sparticuz/chromium')).default;
   browser=await chromium.launch({executablePath:await sp.executablePath(),args:sp.args,headless:true});
 } else browser=await chromium.launch({headless:true});
 if(process.argv.includes('--palettes-only')){await profilePaletteFlow(token);assert.deepEqual(errors,[]);return;}
 if(process.argv.includes('--dock-only')){await dockRootNavigation();assert.deepEqual(errors,[]);return;}
 if(process.argv.includes('--feed-only')){await feedNavigation();await socialPhaseOne();assert.deepEqual(errors,[]);return;}
 if(process.argv.includes('--about-only')){await aboutGuide();assert.deepEqual(errors,[]);return;}
 if(process.argv.includes('--score-only')){await compactScoreFlow();await quietMatchActions();assert.deepEqual(errors,[]);return;}
 if(process.argv.includes('--quiet-only')){await quietMatchActions();await socialPhaseOne();assert.deepEqual(errors,[]);return;}
 if(process.argv.includes('--paging-only')){await longSocialThreads();assert.deepEqual(errors,[]);return;}
 if(process.argv.includes('--social-only')){await socialPhaseOne();await longSocialThreads();assert.deepEqual(errors,[]);return;}
 if(process.argv.includes('--admin-welcome-only')){await adminWelcomeFlow(admin);assert.deepEqual(errors,[]);return;}
 if(process.argv.includes('--rotation-only')){await pickupRotation();assert.deepEqual(errors,[]);return;}
 if(process.argv.includes('--picker-only')){await playerPickerGrid();assert.deepEqual(errors,[]);return;}
 const guest=await context(320,'light',null,true);await guest.page.goto(origin+'/#profile');await visible(guest.page,'#profile-welcome');await visible(guest.page,'#account-sign-in');await checkOverflow(guest.page,'guest320');
 assert.equal((await guest.page.locator('#profile-welcome').evaluate(el=>getComputedStyle(el).animationDuration)),'0s');
 await route(guest.page,'stats','#board table');await checkOverflow(guest.page,'guest stats');
 const statsWidth=await guest.page.locator('#board').evaluate(el=>({width:el.clientWidth,scroll:el.scrollWidth}));
 assert.ok(statsWidth.scroll<=statsWidth.width+2,JSON.stringify(statsWidth));
 await guest.c.close();
 console.log('PASS guest, signed-out profile, reduced-motion, stats 320');
 const u=await context(390,'dark',token);const p=u.page;await p.goto(origin+'/#profile');await visible(p,'#profile-options');
 const badge=await p.locator('#profile-new-choice .profile-onboard-plus').evaluate(svg=>{
   const circle=svg.querySelector('circle'),cross=svg.querySelector('path').getBBox(),rect=svg.getBoundingClientRect();
   return {cx:circle.cx.baseVal.value,cy:circle.cy.baseVal.value,x:cross.x+cross.width/2,y:cross.y+cross.height/2,width:rect.width,height:rect.height};
 });
 assert.equal(badge.x,badge.cx);assert.equal(badge.y,badge.cy);assert.equal(badge.width,badge.height);
 await click(p,'#profile-existing-choice');assert.equal(await p.locator('#profile-existing-choice').getAttribute('aria-expanded'),'true');
 await p.locator('#profile-player').selectOption('1');
 await click(p,'#profile-request-submit');await visible(p,'#profile-linked');await textHas(p,'#profile-linked-name','Richard Fixture');await visible(p,'#account-stats-detail');
 assert.equal(await p.locator('[data-section=errors] button').getAttribute('aria-expanded'),'false');
 assert.equal(await p.locator('[data-section=recent] .profile-stat-toggle').getAttribute('aria-expanded'),'false');
 await click(p,'[data-section=recent] .profile-stat-toggle');assert.equal(await p.locator('[data-section=recent] .profile-stat-toggle').getAttribute('aria-expanded'),'true');await visible(p,'#profile-stats-recent .game');
 assert.ok((await p.locator('#profile-stats-recent').evaluate(el=>getComputedStyle(el).transitionDuration)).includes('0.27s'));
 u.failed.push('/images/avatars/catalog.json');
 await click(p,'#profile-edit-toggle');await visible(p,'#profile-preset-retry');
 u.failed.pop();await click(p,'#profile-preset-retry');await visible(p,'#profile-preset-choices img');
 await p.locator('#profile-preset-choices').scrollIntoViewIfNeeded();await delay(500);
 assert.equal(u.requests.filter(x=>x.endsWith('.gif')).length,0,'Animated gallery loaded heavy GIF before selection');
 const groupSelector='.profile-preset-trigger';
 const smashTrigger=p.locator(groupSelector).filter({hasText:'Gamecock Smash'});
 const tileSelector='label:has(input[value="preset:gc-smash-animated"])';
 // Browsing the gallery shows one portrait per character and no animation requests.
 const groups=await p.locator(groupSelector).count();
 assert.ok(groups>=9);
 assert.equal(await smashTrigger.count(),1);
 assert.equal(await p.locator('#profile-preset-variants').count(),0);
 assert.equal(await p.locator('#profile-preset-choices input[value="preset:gc-smash"]').count(),0);
 // Each new animated-only upload also has a selectable still variant from its poster.
 for(const [title,still,motion] of [
   ['Sir Dink-A-Lot','dinkalot-animated-still','dinkalot-animated'],
   ['Do You Even Dink?!','dyed','dyed-animated'],
   ['In a Pickle','in-a-pickle-animated-still','in-a-pickle-animated'],
   ['Smashquatch','smashsquatch-animated-still','smashsquatch-animated'],
   ['Net Magnet','tiger-netmag-animated-still','tiger-netmag-animated'],
   ['Brick Wall','brick-wall-animated-still','brick-wall-animated'],
   ['Nasty Nelson','nasty-nelson-animated-still','nasty-nelson-animated'],
   ['One More Game!','skeleton-animated-still','skeleton-animated']
 ]){
   const trigger=p.locator(groupSelector).filter({hasText:title});
   assert.equal(await trigger.count(),1);
   await trigger.click();
   assert.equal(await trigger.getAttribute('aria-expanded'),'true');
   await p.waitForFunction(id=>{const img=document.querySelector('label:has(input[value="preset:'+id+'"]) .profile-preset-motion.ready img'); return img?.complete&&img.naturalWidth&&img.currentSrc.endsWith(id+'.gif')},motion);
   assert.equal(await p.locator('#profile-preset-variants .profile-preset-option').count(),2);
   await selection(p,'avatar','preset:'+still);
   await p.waitForFunction(id=>document.querySelector('#profile-preview-avatar img')?.currentSrc.endsWith(id+'.webp'),still);
   assert.equal(await trigger.locator('small').textContent(),'Still');
   if(['Brick Wall','Nasty Nelson','One More Game!'].includes(title)){
     await selection(p,'avatar','preset:'+motion);
     await p.waitForFunction(id=>document.querySelector('#profile-preview-avatar img')?.currentSrc.endsWith(id+'.gif'),motion);
     assert.equal(await trigger.locator('small').textContent(),'Animated');
     // Real server allowlist and public projection accept both variants.
     for(const id of [still,motion]){
       await api('/api/account/profile',{action:'update',name:'Richard Fixture',appearance:{avatar:'preset:'+id,font:'dink',color:'mint'}},{cookie:token});
       assert.equal((await api('/api/data')).players.find(player=>player.id===1).appearance.avatar,'preset:'+id);
     }
   }
   assert.equal(await p.locator('#profile-preset-variants .profile-preset-motion').count(),1);
   await checkOverflow(p,title);
   await click(p,'#profile-preset-variants .profile-preset-done');
   await p.locator('#profile-preset-variants').waitFor({state:'detached'});
 }
 await smashTrigger.click();
 assert.equal(await smashTrigger.getAttribute('aria-expanded'),'true');
 assert.equal(await p.locator('label:has(input[value="preset:gc-smash"]) small').textContent(),'Still');
 assert.equal(await p.locator(tileSelector+' small').textContent(),'Animated');
 const activeTile=p.locator(tileSelector);
 // Motion begins on opening the choices, before selecting either style.
 await p.waitForFunction(s=>{const img=document.querySelector(s+' .profile-preset-motion.ready img');return img?.complete&&img.naturalWidth&&img.currentSrc.endsWith('.gif')},tileSelector);
 assert.equal(await p.locator('#profile-preset-choices .profile-preset-motion').count(),1);
 const tileArt=activeTile.locator('.profile-preset-art');
 await delay(330);
 assert.equal(await activeTile.locator('.profile-preset-art>img').evaluate(el=>getComputedStyle(el).visibility),'hidden');
 const startTile=await tileArt.screenshot();let tileMoved=false;
 for(let i=0;i<6;i++){await delay(400);if(!startTile.equals(await tileArt.screenshot())){tileMoved=true;break;}}
 assert.ok(tileMoved,'Opening the style comparison did not animate');
 await selection(p,'avatar','preset:gc-smash');
 await p.waitForFunction(()=>document.querySelector('#profile-preview-avatar img')?.currentSrc.endsWith('gc-smash.webp'));
 assert.equal(await p.locator('#profile-preset-choices .profile-preset-motion').count(),1,'Still choice stopped the comparison');
 await selection(p,'avatar','preset:gc-smash-animated');
 await p.waitForFunction(()=>document.querySelector('#profile-preview-avatar img')?.currentSrc.endsWith('gc-smash-animated.gif'));
 assert.equal(await smashTrigger.locator('small').textContent(),'Animated');
 await p.evaluate(s=>window.testActiveTile=document.querySelector(s+' .profile-preset-motion'),tileSelector);
 await selection(p,'font','classic');await selection(p,'color','garnet');await confirmAppearance(p,'garnet');
 assert.ok(await p.evaluate(s=>window.testActiveTile===document.querySelector(s+' .profile-preset-motion'),tileSelector),'Unrelated edits restarted comparison');
 await p.emulateMedia({reducedMotion:'reduce'});
 await p.waitForFunction(s=>document.querySelector(s+' .profile-preset-motion img')?.currentSrc.endsWith('-still.webp'),tileSelector);
 await p.emulateMedia({reducedMotion:'no-preference'});
 await p.waitForFunction(s=>document.querySelector(s+' .profile-preset-motion img')?.currentSrc.endsWith('.gif'),tileSelector);
 await p.keyboard.press('Escape');
 await p.locator('#profile-preset-variants').waitFor({state:'detached'});
 assert.equal(await smashTrigger.getAttribute('aria-expanded'),'false');
 assert.equal(await p.locator('#profile-edit-toggle').getAttribute('aria-expanded'),'true');
 assert.equal(await smashTrigger.locator('small').textContent(),'Animated');
 await smashTrigger.click();
 await p.waitForFunction(s=>document.querySelector(s+' .profile-preset-motion img')?.currentSrc.endsWith('.gif'),tileSelector);
 await delay(330);
 console.log('PASS grouped avatars, animated comparison before selection, Still/Animated, focus and reduced motion');
 if(process.env.DINK_SMOKE_SCREENSHOTS)await p.screenshot({path:path.join(process.env.DINK_SMOKE_SCREENSHOTS,'profile-editor.png')});
 await p.locator('#profile-edit-name').fill('Richard Fixture Ace');
 // Simulate a transient account refresh while the editor is open; draft should remain.
 u.failed.push('/api/account');await p.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));await visible(p,'#profile-retry');
 assert.equal(await p.locator('#profile-edit-name').inputValue(),'Richard Fixture Ace');u.failed.pop();
 await click(p,'#profile-edit-save');await textHas(p,'#profile-linked-name','Richard Fixture Ace');await delay(350);
 assert.equal(sqlite.prepare('SELECT avatar FROM player_profile_styles_v2 WHERE player_id=1').get().avatar,'preset:gc-smash-animated');
 assert.equal(await p.locator('#profile-preset-choices .profile-preset-motion').count(),0,'Closing the editor left a tile playing');
 console.log('PASS instant roster claim, linked stats, animated gallery preview, draft recovery, save');
 const motionOff=await context(320,'light',token,true);await motionOff.page.goto(origin+'/#profile');
 await visible(motionOff.page,'#profile-avatar img');
 await motionOff.page.waitForFunction(()=>document.querySelector('#profile-avatar img').currentSrc.endsWith('-still.webp'));
 await click(motionOff.page,'#profile-edit-toggle');
 await motionOff.page.locator(groupSelector).filter({hasText:'Gamecock Smash'}).click();
 await motionOff.page.waitForFunction(s=>document.querySelector(s+' .profile-preset-motion img')?.currentSrc.endsWith('-still.webp'),tileSelector);
 assert.equal(motionOff.requests.filter(url=>url.endsWith('.gif')).length,0);
 await motionOff.c.close();
 console.log('PASS saved avatar on another browser with Reduce Motion uses the still poster');
 if(process.argv.includes('--avatars-only')){await u.c.close();assert.deepEqual(errors,[]);return;}

 await route(p,'stats','#board .stats-identity');await p.waitForFunction(()=>document.querySelector('#board [data-identity-player="1"]')?.dataset.color==='garnet');
 if(process.env.DINK_SMOKE_SCREENSHOTS)await p.screenshot({path:path.join(process.env.DINK_SMOKE_SCREENSHOTS,'stats.png')});
 assert.equal(await p.locator('#account-stats-link').count(),0);
 assert.equal(await p.locator('#stats-all-players').isVisible(),false);
 assert.equal(await p.locator('#statReportOpen svg use').count(),0);
 await visible(p,'#statReportOpen svg path');
 await click(p,'#statReportOpen');await visible(p,'.stat-report-entry .profile-avatar');await p.keyboard.press('Escape');
 await route(p,'league','.league-player');await click(p,'.league-player summary');await visible(p,'.league-player[open] .elo-report-open');await click(p,'.league-player[open] .elo-report-open');await visible(p,'#eloReportTitle .profile-avatar');await p.keyboard.press('Escape');
 await route(p,'history','#histList .profile-avatar');await checkOverflow(p,'history');
 await route(p,'players','.rname .profile-avatar');await checkOverflow(p,'roster');
 console.log('PASS shared profile styling in Stats, Quick report, League, Elo report, History, roster');
 await route(p,'play','#regulars button');
 for(const id of [1,2,3,4,5,6])await click(p,'#regulars button:has([data-identity-player="'+id+'"])');
 await click(p,'#shuffle');await visible(p,'#results .side .profile-avatar');
 await click(p,'#editTeams');await visible(p,'#results .side .btn .profile-avatar');
 await click(p,'#editTeams');await visible(p,'#play-match-0-a');
 await click(p,'#play-match-0-a');await visible(p,'#results .scchips button');
 assert.equal(await p.locator('#results .score .profile-avatar').count(),0);
 await p.locator('#results .scchips button').filter({hasText:/^7$/}).click();
 await p.locator('#results .score').waitFor({state:'detached'});await visible(p,'#results .scfinal');
 await p.waitForFunction(()=>document.querySelector('#results .side.win'));
 assert.ok((await api('/api/data')).games.length===7);
 await checkOverflow(p,'play lineup and score');
 console.log('PASS lineup, shuffle, team editor, winner and score logging');

 await route(p,'profile','#profile-edit-toggle');await click(p,'#profile-edit-toggle');
 const image=fs.readFileSync(root+'/public/images/avatars/gc-smash.webp');
 await p.locator('#profile-photo-file').setInputFiles({name:'fixture.webp',mimeType:'image/webp',buffer:image});
 await p.locator('#profile-photo-manager').waitFor({state:'visible',timeout:20000}).catch(async e=>{console.log('Photo status:',await p.locator('#profile-photo-status').textContent(),'Page errors:',errors);throw e});await textHas(p,'#profile-photo-state','Not saved yet');assert.equal(await p.locator('#profile-share-photo').isChecked(),false);
 await click(p,'#profile-edit-save');await textHas(p,'#account-status','Profile updated');await delay(300);
 let publicStyle=(await api('/api/data')).players.find(p=>p.id===1).appearance;assert.equal(publicStyle.avatar,'initials');
 await click(p,'#profile-edit-toggle');await visible(p,'#profile-photo-manager');await p.locator('#profile-share-photo').check();await click(p,'#profile-edit-save');await p.waitForFunction(()=>document.querySelector('#profile-edit-toggle')?.getAttribute('aria-expanded')==='false');await textHas(p,'#account-status','Profile updated');await delay(300);
 assert.equal((await api('/api/data')).players.find(p=>p.id===1).appearance.avatar,'photo');
 await click(p,'#profile-edit-toggle');await click(p,'#profile-remove-photo');await visible(p,'#profile-delete-confirm');await click(p,'#profile-delete-cancel');assert.equal(sqlite.prepare('SELECT avatar FROM player_profile_styles_v2 WHERE player_id=1').get().avatar,'photo');
 await click(p,'#profile-remove-photo');await click(p,'#profile-delete-confirm');await textHas(p,'#profile-photo-status','Photo deleted');assert.equal(sqlite.prepare('SELECT photo FROM player_profile_styles_v2 WHERE player_id=1').get().photo,null);
 await click(p,'#profile-edit-cancel');await checkOverflow(p,'profile');console.log('PASS upload/crop, explicit sharing, cancellation, permanent photo deletion');
 // Use the actual bundled multi-megabyte Gamecock GIF as a representative
 // user upload, not a pre-compressed small fixture.
 await click(p,'#profile-edit-toggle');
 const largeGif=fs.readFileSync(root+'/public/images/avatars/gc-smash-animated.gif');
 await p.locator('#profile-photo-file').setInputFiles({name:'personal.gif',mimeType:'image/gif',buffer:largeGif});
 await p.waitForFunction(()=>document.querySelector('#profile-photo-status')?.textContent.includes('GIF ready'),null,{timeout:90000}).catch(async e=>{console.log('GIF status:',await p.locator('#profile-photo-status').textContent(),'Page errors:',errors);throw e});
 await p.waitForFunction(()=>document.querySelector('#profile-preview-avatar img')?.currentSrc.startsWith('data:image/gif;base64,'));
 const gifSrc=await p.locator('#profile-preview-avatar img').evaluate(el=>el.currentSrc);
 const {inspectGif,gifBytes}=await import('../public/avatar-gif.js');
 const metadata=inspectGif(gifBytes(gifSrc),{avatar:true});
 assert.ok(metadata.frames>1);assert.ok(gifSrc.length<=80000);assert.ok(metadata.duration>=7800&&metadata.duration<=8200,JSON.stringify(metadata));
 console.log('GIF compressed',largeGif.length,'bytes to',gifBytes(gifSrc).length,'bytes',metadata);
 // Check actual pixel changes across the playing preview, then reduced-motion
 // uses the first-frame-only source for both preview and saved photo.
 const portrait=p.locator('#profile-preview-avatar');
 const initial=await portrait.screenshot();let changed=false;
 for(let i=0;i<6;i++){await delay(400);if(!initial.equals(await portrait.screenshot())){changed=true;break;}}
 assert.ok(changed,'The uploaded GIF did not visibly animate');
 await p.emulateMedia({reducedMotion:'reduce'});
 await p.waitForFunction(src=>document.querySelector('#profile-preview-avatar img')?.currentSrc!==src,gifSrc);
 const poster=await p.locator('#profile-preview-avatar img').evaluate(el=>el.currentSrc);
 assert.equal(inspectGif(gifBytes(poster),{avatar:true}).frames,1);
 await p.emulateMedia({reducedMotion:'no-preference'});
 await click(p,'#profile-edit-save');await p.waitForFunction(()=>document.querySelector('#profile-edit-toggle')?.getAttribute('aria-expanded')==='false').catch(async e=>{console.log('Save status:',await p.locator('#profile-edit-status').textContent());throw e});
 assert.ok((await api('/api/account',null,{cookie:token})).appearance.photo===gifSrc,'GIF did not persist');
 assert.equal((await api('/api/data')).players.find(p=>p.id===1).appearance.avatar,'initials');
 await p.reload();await visible(p,'#profile-linked');
 await p.waitForFunction(()=>document.querySelector('#profile-avatar img')?.currentSrc.startsWith('data:image/gif;base64,'));
 await click(p,'#profile-edit-toggle');await p.locator('#profile-share-photo').check();await click(p,'#profile-edit-save');await p.waitForFunction(()=>document.querySelector('#profile-edit-toggle')?.getAttribute('aria-expanded')==='false');
 const motionGuest=await context(390,'dark',null);await motionGuest.page.goto(origin+'/#stats');await visible(motionGuest.page,'#board [data-identity-player="1"] img');
 const guestImg=motionGuest.page.locator('#board [data-identity-player="1"] img').first();
 await guestImg.scrollIntoViewIfNeeded();await motionGuest.page.waitForFunction(()=>document.querySelector('#board [data-identity-player="1"] img')?.complete);
 assert.ok((await guestImg.evaluate(el=>el.currentSrc)).includes('/api/player-avatar?player=1'));
 await motionGuest.page.emulateMedia({reducedMotion:'reduce'});
 await motionGuest.page.waitForFunction(()=>document.querySelector('#board [data-identity-player="1"] img')?.currentSrc.includes('still=1'));
 await motionGuest.c.close();
 await click(p,'#profile-edit-toggle');await click(p,'#profile-remove-photo');await click(p,'#profile-delete-confirm');await textHas(p,'#profile-photo-status','Photo deleted');
 await click(p,'#profile-edit-cancel');
 console.log('PASS uploaded GIF motion, reduced motion, persistence and explicit sharing');
 // Grant account admin through password, test toggling modes and stale confirmation.
 await adminLogin(p);await p.locator('#admin-role-player').selectOption('1');await click(p,'#admin-role-action');await visible(p,'#admin-role-confirm');await click(p,'#admin-role-confirm');
 await textHas(p,'#admin-role-status','can now administer');await p.waitForFunction(()=>document.querySelector('#adminLogout').textContent.includes('Exit password mode'));
 await p.evaluate(()=>document.activeElement?.blur());
 await p.waitForFunction(()=>document.querySelector('#admin-welcome').open,null,{timeout:35000});await click(p,'#admin-welcome-done');
 await click(p,'#adminLogout');await p.locator('#admin-role-manager').waitFor({state:'hidden'});await visible(p,'#registration-trusted');await click(p,'#registration-approval');await textHas(p,'#registration-status','Private-code approval');
 if(process.env.DINK_SMOKE_SCREENSHOTS)await p.screenshot({path:path.join(process.env.DINK_SMOKE_SCREENSHOTS,'admin.png')});
 await click(p,'#registration-history summary');await visible(p,'#registration-history-list .registration-history-row');await delay(270);await click(p,'#registration-history summary');await p.waitForFunction(()=>!document.querySelector('#registration-history').open);
 await click(p,'.dock [data-tab=feed]');const rateMatch=p.locator('#histList .feed-match:has(.history-rate)').first();await rateMatch.locator('.history-action-toggle').click();
 await rateMatch.locator('.history-rating > .history-rate').click();await rateMatch.locator('.history-elo-apply').waitFor({state:'visible'});await rateMatch.locator('.history-elo-apply').click();
 await p.waitForFunction(()=>document.querySelector('#histList .history-rated'));
 await route(p,'tournament','#tp-today');await click(p,'#tp-today');await click(p,'#tp-shuffle');
 await p.locator('#tp-format').selectOption('knockout');await p.getByRole('button',{name:'Start tournament'}).click();
 await visible(p,'.tp-team .profile-avatar');await click(p,'#tp-view-bracket');await visible(p,'.tp-br-name .profile-avatar');
 await checkOverflow(p,'tournament bracket');
 await route(p,'more','#registration-trusted');
 console.log('PASS History Elo selection, tournament setup and bracket graphics');

 const pend=await context(320,'light',pendingToken,true);const pp=pend.page;await pp.goto(origin+'/#profile');await visible(pp,'#profile-existing-choice');await click(pp,'#profile-existing-choice');await pp.locator('#profile-player').selectOption('7');await click(pp,'#profile-request-submit');await visible(pp,'#profile-proof');const code=(await pp.locator('#profile-code').textContent()).replace('-','');
 await click(p,'#profile-review-refresh');await visible(p,'.account-review-row');await click(p,'.account-review-row button');await visible(p,'.account-review-row .claim-code-field input');
 await p.locator('.account-review-row .claim-code-field input').fill('00000000');await click(p,'.account-review-row button[type=submit]');await textHas(p,'.account-review-row .status','does not match');await p.locator('.account-review-row .claim-code-field input').fill(code);await click(p,'.account-review-row button[type=submit]');await textHas(p,'#profile-review-status','Player linked');
 await click(pp,'#profile-refresh');await visible(pp,'#profile-linked');await textHas(pp,'#profile-linked-name','Pending Player');
 await pend.c.close();console.log('PASS password bootstrap, grant, exit to account admin, registration switch, private-code approval and bad-code error');
 const newcomer=await context(430,'light',newToken);const np=newcomer.page;await np.goto(origin+'/#profile');await visible(np,'#profile-new-choice');await click(np,'#profile-new-choice');await np.locator('#profile-name').fill('Morgan Longname');await click(np,'#profile-create button');await visible(np,'#profile-create-status');await np.locator('#profile-name').fill('New Fixture Player');await click(np,'#profile-create button');await visible(np,'#profile-linked');await textHas(np,'#profile-linked-name','New Fixture Player');await checkOverflow(np,'new player430');await newcomer.c.close();
 console.log('PASS new-player registration, duplicate rejection, no history');
 // Invite link still works through verified identity. Test admin confirmation and closure.
 await click(p,'#account-invites summary');await visible(p,'#account-admin-player');await p.locator('#account-admin-player').selectOption('8');await p.locator('#account-admin-email').fill('invited@example.test');await click(p,'#account-admin-create');await visible(p,'#account-admin-url');const invite=(await p.locator('#account-admin-url').inputValue()).split('#')[1];
 const invited=await context(1280,'light',inviteToken);const ip=invited.page;await ip.goto(origin+'/#'+invite);await visible(ip,'#account-confirm');await click(ip,'#account-confirm');await visible(ip,'#profile-linked');await textHas(ip,'#profile-linked-name','Invited Player');await invited.c.close();
 // Another admin unlinks and a new owner claims while confirmation is open.
 await click(p,'#profile-review-refresh');
 await visible(p,'#account-admin-unlink');
 await click(p,'#account-admin-unlink');
 await visible(p,'#account-admin-confirm');
 const getLink=()=>sqlite.prepare('SELECT linked_at FROM player_account_links WHERE player_id=8').get();
 const oldStamp=getLink().linked_at;
 const adminPath='/api/admin/player-accounts';
 await api(adminPath,{action:'unlink',playerId:8,linkedAt:oldStamp},{cookie:token});
 await api(adminPath,{action:'set-registration',trusted:true},{cookie:token});
 const replacement=await seedSession('replacement');
 await api('/api/account/profile',{action:'claim-roster',playerId:8,confirm:true},{cookie:replacement});
 const nextStamp=getLink().linked_at;
 assert.notEqual(oldStamp,nextStamp);
 await click(p,'#account-admin-confirm');
 await textHas(p,'#account-admin-status','link changed');
 await p.locator('#account-admin-confirm').waitFor({state:'hidden'});
 assert.equal(getLink().linked_at,nextStamp);
 await click(p,'#account-admin-unlink');
 await click(p,'#account-admin-confirm');
 await textHas(p,'#account-admin-status','Account unlinked');
 assert.equal(getLink(),undefined);
 console.log('PASS stale unlink refresh and fresh confirmation');
 await click(p,'#account-invites summary');await p.waitForFunction(()=>!document.querySelector('#account-invites').open);
 console.log('PASS legacy invite, desktop claim, animated admin disclosures');
 await click(p,'#admin-password-toggle');await visible(p,'#adminPass');await p.locator('#adminPass').fill(env.ADMIN_PASSWORD);await click(p,'#adminForm button');await visible(p,'#admin-role-manager');
 await p.locator('#admin-role-player').selectOption('1');await p.waitForFunction(()=>document.querySelector('#admin-role-action').textContent.includes('Revoke'));
 await click(p,'#admin-role-action');await click(p,'#admin-role-confirm');await textHas(p,'#admin-role-status','Administrator access removed');await delay(400);await click(p,'#adminLogout');await p.locator('#adminOut').waitFor({state:'hidden'});await route(p,'profile','#profile-linked');assert.equal(await p.locator('#profile-admin-badge').isVisible(),false);
 await u.c.close();console.log('PASS revoke admin, password exit, no remaining administrator access');
 await statsCardScrolling();
 await playerPickerGrid();
 await pickupRotation();
 assert.deepEqual(errors,[]);
 console.log('ALL end-to-end browser scenarios passed (actual Worker + SQLite; mock WorkOS identity).');
})().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{if(browser)await browser.close();sqlite.close();global.fetch=origFetch});
