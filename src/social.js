import { currentSession, isPasswordAdmin, isPlayerAdmin } from './admin-access.js';

export const REACTIONS = ['fire','laugh','clap','brutal','rooster'];
const PRESET_EMOJI = new Map([['🔥','fire'],['😂','laugh'],['👏','clap'],['😬','brutal'],['🐓','rooster']]);
// RGI_Emoji matches an entire standard Unicode emoji sequence (including a
// flag, skin tone, keycap, or family), not arbitrary text or lone joiners.
const RGI_EMOJI = /^\p{RGI_Emoji}$/v;
function reactionValue(value,need){
  if(value===null||REACTIONS.includes(value))return value;
  need(typeof value==='string'&&value.startsWith('emoji:')&&value.length<=70,'Choose one emoji.');
  let emoji=value.slice(6).trim().normalize('NFC');
  if(!RGI_EMOJI.test(emoji)){
    if(/^[0-9#*]\u20e3$/u.test(emoji))emoji=emoji[0]+'\ufe0f\u20e3';
    else if(Array.from(emoji).length===1)emoji+='\ufe0f';
  }
  need(RGI_EMOJI.test(emoji),'Choose one emoji from your keyboard.');
  return PRESET_EMOJI.get(emoji)||'emoji:'+emoji;
}
// Both tables have the same projection; a guarded batch ensures only one
// active reaction across them, preserving existing rows without a rebuild.
const REACTION_ROWS = '(SELECT post_id,author_uid,player_id,linked_at,reaction,updated_at FROM social_reactions UNION ALL SELECT post_id,author_uid,player_id,linked_at,reaction,updated_at FROM social_custom_reactions)';

export const playedMatchKey = g => JSON.stringify([g.ts,g.a[0].id,g.a[1].id,g.b[0].id,g.b[1].id]);

// A tournament slot can be reused for a different played game. Include the
// same identity tuple used by tournament score overrides, never the score.
export const tournamentSocialKey = (id,g) => 'tournament:' + id + ':' + g.id + ':' + playedMatchKey(g);
const tournamentTuple = `json_array(json_extract(g.value,'$.ts'),json_extract(g.value,'$.a[0].id'),json_extract(g.value,'$.a[1].id'),json_extract(g.value,'$.b[0].id'),json_extract(g.value,'$.b[1].id'))`;
const KEY = /^(?:pickup:[A-Za-z0-9_-]{8,64}|tournament:[A-Za-z0-9_-]{8,64}:r(?:0|[1-9][0-9]?)-m(?:0|[1-9][0-9]?):\[[1-9][0-9]{0,15}(?:,[1-9][0-9]{0,15}){4}\])$/;
const PAGE = 30;
const MAX_REACTORS = 500;
const MAX_COMMENTS_HOUR = 20;
function checkKey(key, need) {
  need(typeof key === 'string' && KEY.test(key), 'Invalid game reference.');
  return key;
}
async function hasTable(db, name) {
  return !!await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").bind(name).first();
}
async function visibility(db) {
  const pickup = `(sp.target_key LIKE 'pickup:%' AND EXISTS(SELECT 1 FROM games WHERE id=substr(sp.target_key,8) AND deleted_at IS NULL))`;
  if (!await hasTable(db,'tournament_results')) return pickup;
  const tournament = `(sp.target_key LIKE 'tournament:%' AND EXISTS(
    SELECT 1 FROM tournament_results t CROSS JOIN json_each(t.games_json) g
    LEFT JOIN tournament_game_overrides o ON o.tournament_id=t.id AND o.match_id=json_extract(g.value,'$.id') AND o.match_key=${tournamentTuple}
    WHERE t.id=substr(substr(sp.target_key,12),1,instr(substr(sp.target_key,12),':')-1)
      AND sp.target_key='tournament:'||t.id||':'||json_extract(g.value,'$.id')||':'||${tournamentTuple}
      AND COALESCE(o.removed,0)=0 AND NOT EXISTS(SELECT 1 FROM tournament_visibility v WHERE v.tournament_id=t.id AND v.removed=1)))`;
  return '('+pickup+' OR '+tournament+')';
}
async function viewer(req, env) {
  const db = env.DB, now = Date.now();
  const links = await hasTable(db,'player_account_links');
  const session = links ? await currentSession(req,env) : null;
  const actor = session ? await db.prepare(`SELECT l.player_id,l.workos_user_id,l.linked_at,p.name
    FROM player_account_links l JOIN players p ON p.id=l.player_id AND p.deleted_at IS NULL
    WHERE l.workos_user_id=?`).bind(session.workos_user_id).first() : null;
  const password = await isPasswordAdmin(req,env);
  const moderator = password || (!!actor && await isPlayerAdmin(req,env));
  return { session,actor,password,moderator,now,links };
}
const publicViewer = v => ({ signedIn:!!v.session, canPost:!!v.actor, canModerate:!!v.moderator });
const actorGuard = v => v.actor ? {
  sql:`EXISTS(SELECT 1 FROM player_account_sessions s JOIN player_account_links l ON l.workos_user_id=s.workos_user_id
    JOIN players p ON p.id=l.player_id AND p.deleted_at IS NULL
    WHERE s.token_hash=? AND s.expires_at>? AND l.workos_user_id=? AND l.player_id=? AND l.linked_at=?)`,
  args:[v.session.token_hash,v.now,v.actor.workos_user_id,v.actor.player_id,v.actor.linked_at]
} : {sql:'0',args:[]};
function moderatorGuard(v) {
  if (v.password) return {sql:'1',args:[]};
  if (!v.moderator || !v.actor) return {sql:'0',args:[]};
  const g=actorGuard(v);
  return {sql:g.sql+` AND EXISTS(SELECT 1 FROM player_account_admins WHERE workos_user_id=? AND player_id=? AND linked_at=?)`,args:[...g.args,v.actor.workos_user_id,v.actor.player_id,v.actor.linked_at]};
}
function emptySummary() { return { counts:Object.fromEntries(REACTIONS.map(r=>[r,0])), comments:0, mine:null }; }
async function summaries(db, keys, visible, v) {
  const result=Object.fromEntries(keys.map(k=>[k,emptySummary()]));
  if(!keys.length)return result;
  const marks=keys.map(()=>'?').join(',');
  const filter=`sp.target_type='game' AND sp.target_key IN (${marks}) AND ${visible}`;
  const actor=v.actor || {};
  const [react,comment]=await db.batch([
    db.prepare(`SELECT sp.target_key,r.reaction,COUNT(*) AS n,
      MAX(CASE WHEN r.author_uid=? AND r.player_id=? AND r.linked_at=? THEN 1 ELSE 0 END) AS mine
      FROM social_posts sp JOIN ${REACTION_ROWS} r ON r.post_id=sp.id WHERE ${filter} GROUP BY sp.target_key,r.reaction`)
      .bind(actor.workos_user_id||'',actor.player_id||0,actor.linked_at||0,...keys),
    db.prepare(`SELECT sp.target_key,COUNT(*) AS n FROM social_posts sp JOIN social_comments c ON c.post_id=sp.id AND c.deleted_at IS NULL WHERE ${filter} GROUP BY sp.target_key`).bind(...keys)
  ]);
  for(const r of react.results){ result[r.target_key].counts[r.reaction]=r.n;if(r.mine)result[r.target_key].mine=r.reaction; }
  for(const c of comment.results)result[c.target_key].comments=c.n;
  return result;
}
function authorProjection(alias,links){
  return links ? `LEFT JOIN player_account_links l ON l.workos_user_id=${alias}.author_uid AND l.player_id=${alias}.player_id AND l.linked_at=${alias}.linked_at
    LEFT JOIN players p ON p.id=l.player_id AND p.deleted_at IS NULL` : '';
}
function authorFields(links){return links?'p.id AS active_id,p.name AS active_name':'NULL AS active_id,NULL AS active_name';}
function publicAuthor(row){return row.active_id?{id:row.active_id,name:row.active_name}:{id:null,name:'Former player'};}
function own(row,v){return !!v.actor&&row.author_uid===v.actor.workos_user_id&&row.player_id===v.actor.player_id&&row.linked_at===v.actor.linked_at;}
// Batch counts and a bounded recent reactor list for the comments on this
// page. No email, account IDs or private profile fields leave the Worker.
const MAX_COMMENT_REACTORS = 50;
async function commentReactionInfo(db,key,ids,visible,v){
  const info=new Map(ids.map(id=>[id,{counts:Object.fromEntries(REACTIONS.map(r=>[r,0])),mine:null,reactors:[]}]));
  if(!ids.length)return info;
  const marks=ids.map(()=>'?').join(',');
  const filter=`sp.target_type='game' AND sp.target_key=? AND ${visible} AND c.deleted_at IS NULL AND c.id IN (${marks})`;
  const actor=v.actor||{};
  const from='FROM social_comment_reactions r JOIN social_comments c ON c.id=r.comment_id JOIN social_posts sp ON sp.id=c.post_id';
  const [counts,reactors]=await db.batch([
    db.prepare(`SELECT r.comment_id,r.reaction,COUNT(*) AS n,
      MAX(CASE WHEN r.author_uid=? AND r.player_id=? AND r.linked_at=? THEN 1 ELSE 0 END) AS mine
      ${from} WHERE ${filter} GROUP BY r.comment_id,r.reaction`).bind(actor.workos_user_id||'',actor.player_id||0,actor.linked_at||0,key,...ids),
    db.prepare(`SELECT comment_id,reaction,active_id,active_name FROM (
      SELECT r.comment_id,r.reaction,${authorFields(v.links)},ROW_NUMBER() OVER(PARTITION BY r.comment_id ORDER BY r.updated_at DESC,r.author_uid) AS rn
      ${from} ${authorProjection('r',v.links)} WHERE ${filter}
      ) WHERE rn<=${MAX_COMMENT_REACTORS} ORDER BY comment_id,rn`).bind(key,...ids)
  ]);
  for(const r of counts.results){const item=info.get(r.comment_id);item.counts[r.reaction]=r.n;if(r.mine)item.mine=r.reaction;}
  for(const r of reactors.results)info.get(r.comment_id).reactors.push({reaction:r.reaction,author:publicAuthor(r)});
  return info;
}
async function detail(db,key,visible,v,before,need){
  need(await db.prepare(`SELECT 1 FROM (SELECT ? AS target_key) sp WHERE ${visible}`).bind(key).first(),'This game is no longer available.',404,'GAME_GONE');
  const summary=(await summaries(db,[key],visible,v))[key];
  const filter=`sp.target_type='game' AND sp.target_key=? AND ${visible}`;
  const [comments,reactions]=await db.batch([
    db.prepare(`SELECT c.id,c.author_uid,c.player_id,c.linked_at,c.body,c.created_at,c.edited_at,${authorFields(v.links)}
      FROM social_posts sp JOIN social_comments c ON c.post_id=sp.id ${authorProjection('c',v.links)}
      WHERE ${filter} AND c.deleted_at IS NULL AND c.id<? ORDER BY c.id DESC LIMIT ${PAGE+1}`).bind(key,before),
    db.prepare(`SELECT r.reaction,${authorFields(v.links)} FROM social_posts sp JOIN ${REACTION_ROWS} r ON r.post_id=sp.id
      ${authorProjection('r',v.links)} WHERE ${filter} ORDER BY r.updated_at DESC LIMIT ${MAX_REACTORS}`).bind(key)
  ]);
  const rows=comments.results.slice(0,PAGE);
  const commentReactions=await commentReactionInfo(db,key,rows.map(c=>c.id),visible,v);
  return {viewer:publicViewer(v),summary,comments:rows.map(c=>({id:c.id,body:c.body,createdAt:c.created_at,editedAt:c.edited_at,
    author:publicAuthor(c),canEdit:own(c,v),canDelete:own(c,v)||v.moderator,reactions:commentReactions.get(c.id)})),nextBefore:comments.results.length>PAGE?rows.at(-1).id:null,
    reactors:reactions.results.map(r=>({reaction:r.reaction,author:publicAuthor(r)}))};
}
function commentText(body,need){
  need(typeof body==='string','Write a comment first.');
  const text=body.trim();
  need(text.length>=1&&text.length<=500&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text),'Comments must contain 1 to 500 characters.');
  return text;
}
export async function social(req,env,url,body,need,json){
  const db=env.DB, v=await viewer(req,env), visible=await visibility(db);
  if(req.method==='GET'){
    if(url.pathname==='/api/social/summary'){
      let keys;try{keys=JSON.parse(url.searchParams.get('keys'));}catch{}
      need(Array.isArray(keys)&&keys.length>0&&keys.length<=20,'Choose up to 20 games.');
      keys=[...new Set(keys.map(k=>checkKey(k,need)))];
      return json({viewer:publicViewer(v),summaries:await summaries(db,keys,visible,v)});
    }
    const key=checkKey(url.searchParams.get('key'),need), raw=url.searchParams.get('before'), before=raw===null?Number.MAX_SAFE_INTEGER:Number(raw);
    need(Number.isSafeInteger(before)&&before>0,'Invalid comment page.');
    return json(await detail(db,key,visible,v,before,need));
  }
  need(url.pathname==='/api/social','Not found.',404);
  const key=checkKey(body.key,need), action=body.action, actor=v.actor, guard=actorGuard(v);
  need(['react','react-comment','comment','edit','delete'].includes(action),'Invalid social action.');
  need(actor||(action==='delete'&&v.moderator),'Sign in and link your player to join the conversation.',401,'SOCIAL_LINK_REQUIRED');
  need(await db.prepare(`SELECT 1 FROM (SELECT ? AS target_key) sp WHERE ${visible}`).bind(key).first(),'This game is no longer available.',404,'GAME_GONE');
  const post=`sp.target_type='game' AND sp.target_key=? AND ${visible}`;
  const createPost=db.prepare(`INSERT OR IGNORE INTO social_posts(target_type,target_key,created_at)
    SELECT 'game',sp.target_key,? FROM (SELECT ? AS target_key) sp WHERE ${visible} AND ${guard.sql}`).bind(v.now,key,...guard.args);
  if(action==='react'){
    const reaction=reactionValue(body.reaction,need);
    const remove=table=>db.prepare(`DELETE FROM ${table} WHERE author_uid=? AND post_id IN(SELECT sp.id FROM social_posts sp WHERE ${post}) AND ${guard.sql}`)
      .bind(actor.workos_user_id,key,...guard.args);
    if(reaction===null){
      await db.batch([remove('social_reactions'),remove('social_custom_reactions')]);
    }else{
      const custom=reaction.startsWith('emoji:'), table=custom?'social_custom_reactions':'social_reactions';
      const write=db.prepare(`INSERT INTO ${table}(post_id,author_uid,player_id,linked_at,reaction,updated_at)
        SELECT sp.id,?,?,?,?,? FROM social_posts sp WHERE ${post} AND ${guard.sql}
        ON CONFLICT(post_id,author_uid) DO UPDATE SET player_id=excluded.player_id,linked_at=excluded.linked_at,reaction=excluded.reaction,updated_at=excluded.updated_at`)
        .bind(actor.workos_user_id,actor.player_id,actor.linked_at,reaction,v.now,key,...guard.args);
      const [,,saved]=await db.batch([createPost,remove(custom?'social_reactions':'social_custom_reactions'),write]);
      need(saved.meta.changes===1,'The game or your linked account changed. Refresh and try again.',409,'SOCIAL_CHANGED');
    }
  }else if(action==='react-comment'){
    const id=body.id;
    need(Number.isSafeInteger(id)&&id>0,'Choose a comment.');
    const reaction=reactionValue(body.reaction,need);
    const target=`SELECT c.id FROM social_comments c JOIN social_posts sp ON sp.id=c.post_id WHERE c.id=? AND c.deleted_at IS NULL AND ${post} AND ${guard.sql}`;
    const args=[id,key,...guard.args];
    if(reaction===null){
      const [existing]=await db.batch([
        db.prepare(target).bind(...args),
        db.prepare(`DELETE FROM social_comment_reactions WHERE author_uid=? AND comment_id IN(${target})`).bind(actor.workos_user_id,...args)
      ]);
      need(existing.results.length===1,'That comment or your linked account changed.',409,'SOCIAL_CHANGED');
    }else{
      const saved=await db.prepare(`INSERT INTO social_comment_reactions(comment_id,author_uid,player_id,linked_at,reaction,updated_at)
        SELECT c.id,?,?,?,?,? FROM social_comments c JOIN social_posts sp ON sp.id=c.post_id
        WHERE c.id=? AND c.deleted_at IS NULL AND ${post} AND ${guard.sql}
        ON CONFLICT(comment_id,author_uid) DO UPDATE SET player_id=excluded.player_id,linked_at=excluded.linked_at,reaction=excluded.reaction,updated_at=excluded.updated_at`)
        .bind(actor.workos_user_id,actor.player_id,actor.linked_at,reaction,v.now,...args).run();
      need(saved.meta.changes===1,'That comment or your linked account changed.',409,'SOCIAL_CHANGED');
    }
    // Return just the affected comment so reacting to an older loaded page
    // never discards other comments or the user's in-progress draft.
    const current=await viewer(req,env);
    return json({viewer:publicViewer(current),commentId:id,reactions:(await commentReactionInfo(db,key,[id],visible,current)).get(id)});
  }else if(action==='comment'){
    const text=commentText(body.body,need), nonce=body.clientId;
    need(typeof nonce==='string'&&/^[A-Za-z0-9_-]{16,64}$/.test(nonce),'Invalid comment reference.');
    const write=db.prepare(`INSERT OR IGNORE INTO social_comments(post_id,author_uid,player_id,linked_at,client_id,body,created_at)
      SELECT sp.id,?,?,?,?,?,? FROM social_posts sp WHERE ${post} AND ${guard.sql}
      AND (SELECT COUNT(*) FROM social_comments WHERE author_uid=? AND created_at>?)<${MAX_COMMENTS_HOUR}`)
      .bind(actor.workos_user_id,actor.player_id,actor.linked_at,nonce,text,v.now,key,...guard.args,actor.workos_user_id,v.now-3600000);
    const [,saved]=await db.batch([createPost,write]);
    if(!saved.meta.changes){
      const replay=await db.prepare(`SELECT 1 FROM social_comments c JOIN social_posts sp ON sp.id=c.post_id
        WHERE ${post} AND c.author_uid=? AND c.player_id=? AND c.linked_at=? AND c.client_id=? AND c.body=? AND c.deleted_at IS NULL AND ${guard.sql}`)
        .bind(key,actor.workos_user_id,actor.player_id,actor.linked_at,nonce,text,...guard.args).first();
      need(replay,'Comment not saved. Check your account, the game, or try again later (20 comments per hour).',409,'SOCIAL_CHANGED');
    }
  }else{
    const id=body.id;
    need(Number.isSafeInteger(id)&&id>0,'Choose a comment.');
    const owner=actor?{sql:`(author_uid=? AND player_id=? AND linked_at=? AND ${guard.sql})`,args:[actor.workos_user_id,actor.player_id,actor.linked_at,...guard.args]}:{sql:'0',args:[]};
    const mod=moderatorGuard(v);
    const condition=action==='edit'?owner.sql:'('+owner.sql+' OR ('+mod.sql+'))';
    const args=action==='edit'?owner.args:[...owner.args,...mod.args];
    const prefix=action==='edit'?'body=?,edited_at=?':"body='[deleted]',deleted_at=?";
    const values=action==='edit'?[commentText(body.body,need),v.now]:[v.now];
    const write=await db.prepare(`UPDATE social_comments SET ${prefix} WHERE id=? AND deleted_at IS NULL AND post_id IN(SELECT sp.id FROM social_posts sp WHERE ${post}) AND ${condition}`)
      .bind(...values,id,key,...args).run();
    need(write.meta.changes===1,'That comment changed or you do not have permission.',409,'SOCIAL_CHANGED');
  }
  // Return the authoritative thread after each write. No score or Elo writes.
  return json(await detail(db,key,visible,await viewer(req,env),Number.MAX_SAFE_INTEGER,need));
}
