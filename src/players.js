import { isAdmin } from './admin-access.js';
import { EXTENDED_ACCENTS } from './profile-style.js';
const SEC = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Frame-Options': 'DENY' };
const RENAMES_PER_HOUR = 10;
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS players(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, name_key TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, deleted_at INTEGER)`,
  `CREATE TABLE IF NOT EXISTS game_players(game_id TEXT NOT NULL, side TEXT NOT NULL CHECK(side IN ('a','b')), player_id INTEGER NOT NULL, name TEXT NOT NULL, PRIMARY KEY(game_id, side, player_id))`,
  `CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, game_id TEXT, detail TEXT)`
];

export class PlayerRenameError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code || 'ERROR'; }
}
function need(cond, message, status, code) { if (!cond) throw new PlayerRenameError(status || 400, message, code); }
function json(data, status) {
  return new Response(JSON.stringify(data), { status: status || 200, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SEC } });
}

const enc = new TextEncoder();
function hex(buf) { return Array.from(new Uint8Array(buf)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join(''); }
async function sha(s) { return hex(await crypto.subtle.digest('SHA-256', enc.encode(s))); }
async function creatorOf(req) {
  const t = req.headers.get('X-Client-Token') || '';
  return /^[0-9a-f]{32,64}$/.test(t) ? sha('dink-client|' + t) : null;
}

let ready = null;
function ensure(db) {
  if (!ready) ready = db.batch(SCHEMA.map(function (s) { return db.prepare(s); })).catch(function (e) { ready = null; throw e; });
  return ready;
}

function cleanName(v) {
  const s = Array.from(String(v == null ? '' : v)).filter(function (c) { return c.charCodeAt(0) > 31 && c.charCodeAt(0) !== 127; }).join('');
  const out = s.split(' ').filter(Boolean).join(' ');
  need(out.length >= 1 && out.length <= 20, 'Names must be 1 to 20 characters.');
  return out;
}

function distance(a, b) {
  let prev = [];
  for (let j = 0; j <= b.length; j++) prev.push(j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur.push(Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)));
    }
    prev = cur;
  }
  return prev[b.length];
}
/* A normal user may fix a typo or finish a name, not turn one person into another. */
function isSmallFix(from, to) {
  const a = from.toLowerCase(), b = to.toLowerCase();
  if (a === b) return true;
  if (a.indexOf(b) === 0 || b.indexOf(a) === 0) return true;
  const limit = Math.min(3, Math.floor(Math.max(a.length, b.length) / 2));
  return distance(a, b) <= limit;
}

export async function renamePlayer(request, env, b, owner = null, appearance = null) {
  const db = env.DB;
  // The self-service route supplies an already authenticated linked player,
  // never an ID from submitted JSON. Admin tokens cannot expand that scope.
  const admin = !owner && await isAdmin(request, env);
  const me = await creatorOf(request);
  need(admin || owner || me, 'Missing device token. Reload the page and try again.');
  const id = owner ? owner.playerId : Number(b.id);
  need(Number.isSafeInteger(id) && id > 0, 'Invalid player.');
  const name = cleanName(b.name), key = name.toLowerCase();
  const row = await db.prepare('SELECT id,name FROM players WHERE id=? AND deleted_at IS NULL').bind(id).first();
  need(row, 'Player not found.', 404, 'NOT_FOUND');

  // Before installing optional account migrations, legacy guest editing still
  // works. Once claimed, only the owner or an administrator may rename a player.
  const hasLinks = !!await db.prepare("SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name='player_account_links'").first();
  const link = hasLinks ? await db.prepare('SELECT workos_user_id FROM player_account_links WHERE player_id=? AND workos_user_id IS NOT NULL').bind(id).first() : null;
  if (owner) need(link && link.workos_user_id === owner.workosUserId, 'Your player link has changed. Sign in again.', 403, 'PROFILE_LINK');
  else if (!admin) need(!link, 'This profile is claimed. The player or an administrator can edit its name.', 403, 'CLAIMED_PROFILE');

  const renamed = row.name !== name;
  need(!appearance || owner, 'Only the linked player can customize this profile.', 403);
  if (!renamed && !appearance) return { ok: true, player: { id, name }, unchanged: true };
  if (renamed) {
    const dup = await db.prepare('SELECT id FROM players WHERE name_key=? AND id<>?').bind(key, id).first();
    need(!dup, 'Another player already has that name.', 409, 'CONFLICT');
  }
  const actor = admin ? 'admin' : owner ? 'p:' + (await sha(owner.workosUserId)).slice(0, 24) : 'u:' + me.slice(0, 12);
  if (!admin && renamed) {
    if (!owner) need(isSmallFix(row.name, name), 'That is a big change. Ask an administrator to rename this player.', 403, 'ADMIN_ONLY');
    const n = (await db.prepare("SELECT COUNT(*) AS n FROM audit WHERE actor=? AND action='rename-player' AND ts>?").bind(actor, Date.now() - 3600000).first()).n;
    need(n < RENAMES_PER_HOUR, 'Too many name changes in the last hour. Try again later.', 429, 'RATE_LIMIT');
  }
  if (appearance) {
    const n = (await db.prepare("SELECT COUNT(*) AS n FROM audit WHERE actor=? AND action='profile-customize' AND ts>?").bind(actor, Date.now() - 3600000).first()).n;
    need(n < 30, 'Too many profile updates in the last hour. Try again later.', 429, 'RATE_LIMIT');
  }
  // Include the same ownership constraint in the transaction, so an unlink,
  // deletion, or new claim racing this edit cannot change another player's name.
  let guard = '1=1', args = [];
  if (owner) {
    guard = 'EXISTS (SELECT 1 FROM player_account_links l WHERE l.player_id=p.id AND l.workos_user_id=?) AND EXISTS (SELECT 1 FROM player_account_sessions s WHERE s.token_hash=? AND s.workos_user_id=? AND s.expires_at>?)';
    args = [owner.workosUserId, owner.sessionHash, owner.workosUserId, Date.now()];
  } else if (!admin && hasLinks) {
    guard = 'NOT EXISTS (SELECT 1 FROM player_account_links l WHERE l.player_id=p.id AND l.workos_user_id IS NOT NULL)';
  }
  const check = 'EXISTS (SELECT 1 FROM players p WHERE p.id=? AND p.deleted_at IS NULL AND p.name=? AND ' + guard + ')';
  const statements = [];
  if (renamed) statements.push(
    db.prepare('UPDATE players SET name=?, name_key=? WHERE id=? AND ' + check).bind(name, key, id, id, row.name, ...args),
    db.prepare('UPDATE game_players SET name=? WHERE player_id=? AND ' + check).bind(name, id, id, name, ...args),
    db.prepare('INSERT INTO audit(ts,actor,action,game_id,detail) SELECT ?,?,?,?,? WHERE ' + check)
      .bind(Date.now(), actor, 'rename-player', null, JSON.stringify({ id, from: row.name, to: name }), id, name, ...args)
  );
  const appearanceIndex = statements.length;
  const extendedAccent = appearance && Object.hasOwn(EXTENDED_ACCENTS, appearance.color);
  if (appearance) statements.push(
    db.prepare(`INSERT INTO player_profile_styles_v2(workos_user_id,player_id,avatar,font,color,photo,updated_at)
      SELECT ?,?,?,?,?,?,? WHERE ${check}
      ON CONFLICT(workos_user_id) DO UPDATE SET player_id=excluded.player_id,avatar=excluded.avatar,font=excluded.font,
        color=excluded.color,photo=excluded.photo,updated_at=excluded.updated_at`)
      .bind(owner.workosUserId, id, appearance.avatar, appearance.font, extendedAccent ? EXTENDED_ACCENTS[appearance.color] : appearance.color, appearance.photo, Date.now(), id, name, ...args),
    // Once this account saves in the new table, its legacy row is redundant.
    // Retire it within the same transaction to avoid retaining another copy
    // of a photo the owner might have just removed.
    db.prepare('DELETE FROM player_profile_styles WHERE workos_user_id=? AND EXISTS (SELECT 1 FROM player_profile_styles_v2 v WHERE v.workos_user_id=? AND v.player_id=?) AND ' + check)
      .bind(owner.workosUserId, owner.workosUserId, id, id, name, ...args),
    // Store only extended colors, keyed to the very same owner and player.
    // Saving an original palette removes the override atomically.
    extendedAccent
      ? db.prepare(`INSERT INTO player_profile_accent_colors(workos_user_id,player_id,color) SELECT ?,?,? WHERE ${check}
          ON CONFLICT(workos_user_id) DO UPDATE SET player_id=excluded.player_id,color=excluded.color`)
          .bind(owner.workosUserId, id, appearance.color, id, name, ...args)
      : db.prepare('DELETE FROM player_profile_accent_colors WHERE workos_user_id=? AND ' + check).bind(owner.workosUserId, id, name, ...args),
    appearance.sharePhoto
      ? db.prepare(`INSERT INTO player_profile_photo_sharing(workos_user_id,player_id) SELECT ?,? WHERE ${check}
          ON CONFLICT(workos_user_id) DO UPDATE SET player_id=excluded.player_id`).bind(owner.workosUserId, id, id, name, ...args)
      : db.prepare('DELETE FROM player_profile_photo_sharing WHERE workos_user_id=? AND ' + check).bind(owner.workosUserId, id, name, ...args),
    db.prepare('INSERT INTO audit(ts,actor,action,game_id,detail) SELECT ?,?,?,?,? WHERE ' + check)
      .bind(Date.now(), actor, 'profile-customize', null, JSON.stringify({ id }), id, name, ...args)
  );
  // A rename and appearance change are saved together, not as two writes.
  const res = await db.batch(statements);
  need((!renamed || res[0].meta.changes === 1) && (!appearance || res[appearanceIndex].meta.changes === 1),
    'The profile changed. Refresh and try again.', 409, 'CONFLICT');
  return { ok: true, player: { id, name } };
}

export async function handlePlayers(request, env) {
  try {
    const url = new URL(request.url);
    need(env.DB, 'The database is not connected yet.', 503, 'NO_DB');
    await ensure(env.DB);
    need(request.method === 'POST', 'Method not allowed.', 405);
    if (url.pathname === '/api/admin/player/rename') need(await isAdmin(request, env), 'Administrator sign-in required.', 401, 'ADMIN_ONLY');
    need(request.headers.get('Origin') === url.origin, 'Cross-origin or missing-origin write rejected.', 403);
    need((request.headers.get('Content-Type') || '').startsWith('application/json'), 'JSON required.', 415);
    const text = await request.text();
    need(text.length <= 2000, 'Request too large.', 413);
    let b;
    try { b = text ? JSON.parse(text) : {}; } catch (e) { throw new PlayerRenameError(400, 'Invalid JSON.'); }
    need(b && typeof b === 'object', 'Invalid request.');
    return json(await renamePlayer(request, env, b));
  } catch (e) {
    if (e instanceof PlayerRenameError) return json({ error: e.message, code: e.code }, e.status);
    console.error(e);
    return json({ error: 'Something went wrong on the server.', code: 'SERVER_ERROR' }, 500);
  }
}
