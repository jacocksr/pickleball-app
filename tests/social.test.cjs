const { test }=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {readFileSync,readdirSync}=require('node:fs');
const {join}=require('node:path');

function d1(sqlite){
  return {prepare(sql){function stmt(args=[]){const all=()=>({results:sqlite.prepare(sql).all(...args),meta:{changes:sqlite.prepare('SELECT changes() n').get().n}});return {bind:(...v)=>stmt(v),_all:all,all:async()=>all(),first:async()=>sqlite.prepare(sql).get(...args)||null,run:async()=>({meta:sqlite.prepare(sql).run(...args)})};}return stmt();},
    async batch(q){sqlite.exec('BEGIN');try{const r=q.map(s=>s._all());sqlite.exec('COMMIT');return r;}catch(e){sqlite.exec('ROLLBACK');throw e;}}};
}
test('Phase 1 social threads: permission, persistence, moderation, and played-game identity',async t=>{
  const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());
  const {default:worker}=await import('../src/entry.js');
  const {sessionKey}=await import('../src/admin-access.js');
  const origin='https://dink.example',env={DB:d1(sqlite),ADMIN_PASSWORD:'fixture-admin',WORKOS_CLIENT_ID:'client_social',WORKOS_API_KEY:'sk_social',WORKOS_REDIRECT_URI:origin+'/api/account/callback'};
  let admin;
  async function req(path,body,opts={}){
    const headers={Origin:opts.origin||origin,'Content-Type':'application/json','X-Client-Token':'a'.repeat(48)};
    if(opts.token)headers.Cookie='__Host-dink-player='+opts.token;
    if(opts.admin)headers.Authorization='Bearer '+admin;
    const r=await worker.fetch(new Request(origin+path,{method:body?'POST':'GET',headers,...(body?{body:JSON.stringify(body)}:{})}),env);
    return {status:r.status,data:await r.json()};
  }
  async function gives(status,path,body,opts){const r=await req(path,body,opts);assert.equal(r.status,status,JSON.stringify(r));return r.data;}
  const get=key=>'/api/social?key='+encodeURIComponent(key), summary=keys=>'/api/social/summary?keys='+encodeURIComponent(JSON.stringify(keys));
  const write=(status,key,body,opts)=>gives(status,'/api/social',{key,...body},opts);
  await gives(200,'/api/data');
  const key='pickup:fixture-game-1';
  assert.equal((await gives(200,summary([key]))).viewer.canPost,false,'guest before account migrations');
  for(const file of readdirSync(join(__dirname,'../migrations')).filter(f=>/^000[2-9]_/.test(f)).sort())sqlite.exec(readFileSync(join(__dirname,'../migrations',file),'utf8'));
  sqlite.exec(readFileSync(join(__dirname,'../migrations/0009_social.sql'),'utf8'));
  admin=(await gives(200,'/api/admin/login',{password:env.ADMIN_PASSWORD})).token;
  for(const name of ['Alex','Blake','Casey','Dana'])await gives(200,'/api/players',{name});
  const game={id:'fixture-game-1',a:[1,2],b:[3,4],winner:'a',score_a:11,score_b:8};
  await gives(200,'/api/games',game);
  await gives(200,'/api/admin/league',{include:true,games:[{id:game.id,revision:(await gives(200,'/api/data',null,{admin:true})).games[0].revision}]},{admin:true});
  const league=await gives(200,'/api/league/report?player=1');
  async function seed(n,player){
    const token=String(n).padStart(64,'0'),uid='user_fixture'+n;
    sqlite.prepare('INSERT INTO player_account_sessions VALUES(?,?,?,?,?)').run(await sessionKey(env,token),uid,'session_'+n,'email_'+n,Date.now()+3600000);
    if(player)sqlite.prepare('INSERT INTO player_account_links(player_id,workos_user_id,linked_at) VALUES(?,?,?)').run(player,uid,Date.now()+n);
    return {token};
  }
  const a=await seed(1,1),b=await seed(2,2),unlinked=await seed(3,null);
  const blank=await gives(200,get(key));assert.equal(blank.summary.comments,0);assert.equal(blank.viewer.canPost,false);
  await write(401,key,{action:'react',reaction:'fire'},{});await write(401,key,{action:'comment',body:'hi',clientId:'fixture-comment-01'},unlinked);
  await write(401,key,{action:'comment',body:'hi',clientId:'fixture-comment-01'},{admin:true});
  await write(403,key,{action:'react',reaction:'fire'},{...a,origin:'https://other.example'});
  await write(400,key,{action:'react',reaction:'invented'},a);
  await write(404,'pickup:missing-game',{action:'react',reaction:'fire'},a);
  const comment={action:'comment',body:'<img src=x onerror=alert(1)> Nice rally!',clientId:'fixture-comment-01',playerId:2};
  let result=await write(200,key,comment,a);const id=result.comments[0].id;
  assert.equal(result.comments[0].author.id,1);assert.equal(result.comments[0].body,comment.body);
  assert.ok(!JSON.stringify(result).includes('user_fixture'));
  assert.equal((await write(200,key,comment,a)).summary.comments,1,'retry idempotent');
  await write(400,key,{action:'comment',body:'x'.repeat(501),clientId:'fixture-comment-02'},a);
  await write(409,key,{action:'edit',id,body:'stolen'},b);
  await write(409,key,{action:'edit',id,body:'admin rewrite'},{admin:true,...b});
  await write(409,key,{action:'delete',id},b);
  result=await write(200,key,{action:'edit',id,body:'Well played!'},a);assert.equal(result.comments[0].body,'Well played!');assert.ok(result.comments[0].editedAt);
  // Comment reactions are independently scoped to game and comment, with
  // the same signed-in and Unicode requirements as match reactions.
  const reactComment=(status,reaction,opts,commentId=id,gameKey=key)=>write(status,gameKey,{action:'react-comment',id:commentId,reaction},opts);
  await reactComment(401,'clap',{});await reactComment(401,'clap',unlinked);await reactComment(401,'clap',{admin:true});
  await reactComment(403,'clap',{...b,origin:'https://other.example'});
  await reactComment(400,'emoji:🥳🥳',a);await reactComment(400,'emoji:<img>',a);await reactComment(400,'fire',a,'1');
  await reactComment(409,'fire',a,id+999);await reactComment(409,null,a,id+999);
  const anotherGame={...game,id:'fixture-game-2'};
  await gives(200,'/api/games',anotherGame);
  await reactComment(409,'fire',a,id,'pickup:fixture-game-2');
  await reactComment(409,null,a,id,'pickup:fixture-game-2');
  let cr=await reactComment(200,'clap',a);
  assert.equal(cr.commentId,id);assert.equal(cr.reactions.mine,'clap');assert.equal(cr.reactions.counts.clap,1);
  cr=await reactComment(200,'emoji:❤️',a);assert.equal(cr.reactions.counts.clap,0);
  cr=await reactComment(200,'emoji:❤',b);assert.equal(cr.reactions.counts['emoji:❤️'],2);assert.equal(cr.reactions.reactors.length,2);
  const commentGuest=await gives(200,get(key));
  assert.equal(commentGuest.summary.counts.clap,0);assert.equal(commentGuest.comments[0].reactions.mine,null);
  assert.equal(commentGuest.comments[0].reactions.counts['emoji:❤️'],2);assert.ok(!JSON.stringify(commentGuest).includes('user_fixture'));
  await Promise.all([reactComment(200,'fire',a),reactComment(200,'emoji:🇺🇸',a)]);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM social_comment_reactions WHERE comment_id=? AND author_uid=?').get(id,'user_fixture1').n,1);
  await reactComment(200,null,a);assert.equal((await gives(200,get(key),null,a)).comments[0].reactions.mine,null);
  await reactComment(200,'clap',a);
  sqlite.exec(readFileSync(join(__dirname,'../migrations/0011_comment_reactions.sql'),'utf8'));
  assert.equal((await gives(200,get(key))).comments[0].reactions.counts.clap,1);
  result=await write(200,key,{action:'edit',id,body:'Well played!'},a);
  assert.equal(result.comments[0].reactions.mine,'clap','editing preserves reactions');
  await write(200,key,{action:'react',reaction:'fire'},a);
  await write(200,key,{action:'react',reaction:'laugh'},a);
  await write(200,key,{action:'react',reaction:'laugh'},b);
  const [c1,c2]=await Promise.all([write(200,key,{action:'react',reaction:'clap'},b),write(200,key,{action:'react',reaction:'clap'},b)]);
  assert.equal(c1.summary.counts.clap,1);assert.equal(c2.summary.counts.clap,1);
  result=await gives(200,get(key),null,a);assert.deepEqual(result.summary.counts,{fire:0,laugh:1,clap:1,brutal:0,rooster:0});assert.equal(result.summary.mine,'laugh');assert.equal(result.reactors.length,2);
  const guest=await gives(200,get(key));assert.equal(guest.summary.mine,null);assert.equal(guest.comments[0].canEdit,false);
  const totals=await gives(200,summary([key,'pickup:missing-game']),null,b);assert.equal(totals.summaries[key].mine,'clap');assert.equal(totals.summaries['pickup:missing-game'].comments,0);
  // Custom emoji can replace a preset, coexist across distinct accounts,
  // and be tapped off. No arbitrary text, markup, or multiple emoji.
  for(const invalid of ['emoji:hello','emoji:<img>','emoji:🥳🥳','emoji:1','emoji:‍','emoji:🥳abc','emoji:'+('🥳'.repeat(40)),'emoji:__proto__'])
    await write(400,key,{action:'react',reaction:invalid},a);
  await write(401,key,{action:'react',reaction:'emoji:🥳'},unlinked);
  await write(401,key,{action:'react',reaction:'emoji:🥳'},{admin:true});
  result=await write(200,key,{action:'react',reaction:'emoji:🥳'},a);
  assert.equal(result.summary.mine,'emoji:🥳');assert.equal(result.summary.counts.laugh,0);assert.equal(result.summary.counts['emoji:🥳'],1);
  result=await write(200,key,{action:'react',reaction:'emoji:🥳'},b);
  assert.equal(result.summary.counts['emoji:🥳'],2);assert.equal(result.summary.counts.clap,0);assert.equal(result.reactors.length,2);
  assert.equal((await gives(200,summary([key]),null,a)).summaries[key].mine,'emoji:🥳');
  assert.equal((await gives(200,get(key))).summary.counts['emoji:🥳'],2);
  for(const emoji of ['👨‍👩‍👧‍👦','🇺🇸','1️⃣','👏🏽','🏳️‍🌈','❤️']){
    result=await write(200,key,{action:'react',reaction:'emoji:'+emoji},a);
    assert.equal(result.summary.mine,'emoji:'+emoji);assert.equal(result.summary.counts['emoji:'+emoji],1);
    assert.equal(result.reactors.length,2);
  }
  result=await write(200,key,{action:'react',reaction:'emoji:❤'},a);assert.equal(result.summary.mine,'emoji:❤️');
  result=await write(200,key,{action:'react',reaction:'emoji:🔥'},a);assert.equal(result.summary.mine,'fire');assert.equal(result.summary.counts.fire,1);
  // Applying additive migration again leaves all previously saved reactions intact.
  sqlite.exec(readFileSync(join(__dirname,'../migrations/0010_custom_reactions.sql'),'utf8'));
  assert.equal((await gives(200,get(key))).summary.counts['emoji:🥳'],1);
  await Promise.all([write(200,key,{action:'react',reaction:'emoji:😎'},a),write(200,key,{action:'react',reaction:'fire'},a)]);
  const active=sqlite.prepare(`SELECT (SELECT COUNT(*) FROM social_reactions WHERE author_uid='user_fixture1')+(SELECT COUNT(*) FROM social_custom_reactions WHERE author_uid='user_fixture1') n`).get();
  assert.equal(active.n,1);
  await write(200,key,{action:'react',reaction:null},a);
  await write(200,key,{action:'react',reaction:'clap'},b);
  assert.deepEqual((await gives(200,get(key))).summary.counts,{fire:0,laugh:0,clap:1,brutal:0,rooster:0});
  // Account replacement cannot inherit editing privileges or impersonate the old commenter.
  sqlite.prepare('DELETE FROM player_account_links WHERE player_id=1').run();
  const replacement=await seed(4,1);
  result=await gives(200,get(key),null,replacement);assert.equal(result.comments[0].author.id,null);assert.equal(result.comments[0].canEdit,false);
  await write(409,key,{action:'edit',id,body:'replacement'},replacement);
  assert.equal(result.comments[0].reactions.mine,null);
  assert.ok(result.comments[0].reactions.reactors.some(r=>r.author.id===null),'old reactor is Former player');
  await write(200,key,{action:'delete',id},{admin:true});assert.equal((await gives(200,get(key))).summary.comments,0);
  assert.equal(sqlite.prepare('SELECT body FROM social_comments WHERE id=?').get(id).body,'[deleted]');
  await reactComment(409,'clap',b);await reactComment(409,null,b);
  const own=await write(200,key,{action:'comment',body:'Own delete',clientId:'fixture-comment-03'},b);
  await write(200,key,{action:'delete',id:own.comments[0].id},b);
  // A delegated moderator may remove but never rewrite another player's words.
  const modStamp=sqlite.prepare('SELECT linked_at FROM player_account_links WHERE player_id=1').get().linked_at;
  await gives(200,'/api/admin/player-accounts',{action:'grant-admin',playerId:1,linkedAt:modStamp},{admin:true});
  const moderated=await write(200,key,{action:'comment',body:'Moderator test',clientId:'fixture-comment-04'},b);
  const modId=moderated.comments[0].id;
  await write(409,key,{action:'edit',id:modId,body:'not permitted'},replacement);
  assert.equal((await gives(200,get(key),null,replacement)).comments[0].canDelete,true);
  await write(200,key,{action:'delete',id:modId},replacement);
  await gives(200,'/api/admin/player-accounts',{action:'revoke-admin',playerId:1,linkedAt:modStamp},{admin:true});
  assert.deepEqual(await gives(200,'/api/league/report?player=1'),league);
  // Bounded create rate, retry safety, and cursor pagination across authors.
  for(let n=0;n<20;n++)await write(200,key,{action:'comment',body:'Page '+n,clientId:'paging-replacement-'+n},replacement);
  await write(409,key,{action:'comment',body:'Too many',clientId:'paging-replacement-20'},replacement);
  for(let n=0;n<17;n++)await write(200,key,{action:'comment',body:'Second '+n,clientId:'paging-second-'+String(n).padStart(2,'0')},b);
  const page=await gives(200,get(key));assert.equal(page.comments.length,30);assert.ok(page.nextBefore);
  const older=await gives(200,get(key)+'&before='+page.nextBefore);assert.equal(older.comments.length,7);assert.equal(older.nextBefore,null);
  assert.equal(new Set(page.comments.concat(older.comments).map(c=>c.id)).size,37);
  const olderId=older.comments.at(-1).id;
  await reactComment(200,'emoji:🥳',b,olderId);
  const olderAgain=await gives(200,get(key)+'&before='+page.nextBefore,null,b);
  assert.equal(olderAgain.comments.at(-1).reactions.mine,'emoji:🥳');

  // Tournament slot reassignment gets a new target; a score correction does not.
  const ts=Date.now()-2000, tid='fixture-tournament', tournament={id:tid,revision:1,games:[{id:'r0-m0',ts,a:[1,2],b:[3,4],winner:'a',score_a:11,score_b:8}]};
  await gives(200,'/api/tournaments/results',tournament,{admin:true});
  let tg=(await gives(200,'/api/data')).tournamentGames[0],tk=tg.socialKey;
  await write(200,tk,{action:'react',reaction:'rooster'},b);
  await gives(200,'/api/tournaments/results',{...tournament,revision:2,games:[{...tournament.games[0],score_b:7}]},{admin:true});
  assert.equal((await gives(200,'/api/data')).tournamentGames[0].socialKey,tk);assert.equal((await gives(200,get(tk))).summary.counts.rooster,1);
  await gives(200,'/api/tournaments/results',{...tournament,revision:3,games:[{...tournament.games[0],ts:ts+1,a:[1,3],b:[2,4]}]},{admin:true});
  tg=(await gives(200,'/api/data')).tournamentGames[0];assert.notEqual(tg.socialKey,tk);await gives(404,get(tk));assert.equal((await gives(200,get(tg.socialKey))).summary.counts.rooster,0);
  // Removed pickup games are no longer accessible through old direct links.
  await gives(200,'/api/games/delete',{id:game.id},{admin:true});
  await reactComment(404,'fire',b,olderId);
  await gives(404,get(key));assert.equal((await gives(200,summary([key]))).summaries[key].counts.clap,0);
});
