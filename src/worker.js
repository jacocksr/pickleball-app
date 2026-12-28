import { SOCIAL_SCHEMA } from './social-schema.js';
import { social, tournamentSocialKey } from './social.js';
import { leagueStandings } from './league.js';
import { accounts } from './accounts.js';
import { isAdmin, isPasswordAdmin, isPlayerAdmin, isGrantedPlayer, REGISTRATION_SCHEMA, ADMIN_ROLE_SCHEMA } from './admin-access.js';
import { PROFILE_STYLE_SCHEMA, PROFILE_STYLE_V2_SCHEMA, PROFILE_ACCENT_SCHEMA, PROFILE_PHOTO_SHARING_SCHEMA, publicAppearance, sharedPhotoBytes } from './profile-style.js';

const VERSION = 'dink-1.0.0';
const MAX_PLAYERS = 500;
const MAX_GAMES_PER_HOUR = 60;
const MAX_SHARED_TOURNAMENTS_PER_HOUR = 12;
const MAX_ERRORS_PER_HOUR = 120;
const ERROR_TYPES = ['net', 'out', 'two', 'other'];
const SEC = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Frame-Options': 'DENY' };
const CSP = `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`;
const HIDDEN = ['/src', '/wrangler', '/package', '/readme', '/.'];
const SCHEMA = [
  ...SOCIAL_SCHEMA,
  PROFILE_STYLE_SCHEMA, PROFILE_STYLE_V2_SCHEMA, PROFILE_ACCENT_SCHEMA, PROFILE_PHOTO_SHARING_SCHEMA, REGISTRATION_SCHEMA, ADMIN_ROLE_SCHEMA,
  `CREATE TABLE IF NOT EXISTS players(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, name_key TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, deleted_at INTEGER)`,
  `CREATE TABLE IF NOT EXISTS games(id TEXT PRIMARY KEY, ts INTEGER NOT NULL, type TEXT NOT NULL CHECK(type IN ('doubles','singles')), winner TEXT NOT NULL CHECK(winner IN ('a','b')), creator_hash TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER, edited_by TEXT, deleted_at INTEGER, score_a INTEGER, score_b INTEGER)`,
  `CREATE TABLE IF NOT EXISTS game_players(game_id TEXT NOT NULL, side TEXT NOT NULL CHECK(side IN ('a','b')), player_id INTEGER NOT NULL, name TEXT NOT NULL, PRIMARY KEY(game_id, side, player_id))`,
  `CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, game_id TEXT, detail TEXT)`,
  `CREATE TABLE IF NOT EXISTS errors(id TEXT PRIMARY KEY, ts INTEGER NOT NULL, player_id INTEGER NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL CHECK(type IN ('net','out','two','other')), creator_hash TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER, edited_by TEXT, deleted_at INTEGER)`,
  `CREATE TABLE IF NOT EXISTS tournament_game_overrides(
    tournament_id TEXT NOT NULL, match_id TEXT NOT NULL, match_key TEXT NOT NULL, version INTEGER NOT NULL,
    score_a INTEGER NOT NULL, score_b INTEGER NOT NULL, removed INTEGER NOT NULL CHECK(removed IN (0,1)),
    PRIMARY KEY(tournament_id,match_id,match_key))`,
  `CREATE TABLE IF NOT EXISTS tournament_visibility(
    tournament_id TEXT PRIMARY KEY NOT NULL, version INTEGER NOT NULL,
    removed INTEGER NOT NULL CHECK (removed IN (0,1)))`,
  `CREATE TABLE IF NOT EXISTS league_rated_games(game_id TEXT PRIMARY KEY NOT NULL, approved_at INTEGER NOT NULL)`,
  `CREATE TRIGGER IF NOT EXISTS lock_rated_pickup BEFORE UPDATE ON games
    WHEN COALESCE(NEW.edited_by, '') <> 'admin'
      AND EXISTS (SELECT 1 FROM league_rated_games WHERE game_id=OLD.id)
    BEGIN SELECT RAISE(ABORT, 'LEAGUE_LOCKED'); END`,
  `CREATE INDEX IF NOT EXISTS idx_errors_ts ON errors(ts)`,
  `CREATE INDEX IF NOT EXISTS idx_errors_creator ON errors(creator_hash, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_games_ts ON games(ts)`,
  `CREATE INDEX IF NOT EXISTS idx_games_creator ON games(creator_hash, created_at)`
];

class HttpError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code || 'ERROR'; }
}
function need(cond, message, status, code) { if (!cond) throw new HttpError(status || 400, message, code); }
function json(data, status) {
  return new Response(JSON.stringify(data), { status: status || 200, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SEC } });
}

const enc = new TextEncoder();
function hex(buf) { return Array.from(new Uint8Array(buf)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join(''); }
async function sha(s) { return hex(await crypto.subtle.digest('SHA-256', enc.encode(s))); }
async function hmac(key, msg) {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', k, enc.encode(msg)));
}
async function same(a, b) { return (await sha(a)) === (await sha(b)); }

let ready = null;
function ensure(db) {
  if (!ready) ready = db.batch(SCHEMA.map(function (s) { return db.prepare(s); })).catch(function (e) { ready = null; throw e; });
  return ready;
}

/* ---------- Identity: anonymous device token and administrator session ---------- */
function clientToken(req) {
  const t = req.headers.get('X-Client-Token') || '';
  return /^[0-9a-f]{32,64}$/.test(t) ? t : null;
}
async function creatorOf(req) {
  const t = clientToken(req);
  return t ? sha('dink-client|' + t) : null;
}
async function makeToken(env) {
  const exp = Date.now() + 12 * 3600 * 1000;
  return { token: exp + '.' + (await hmac(env.ADMIN_PASSWORD, 'dink-admin|' + exp)), expires: exp };
}
/* Anyone may fix or remove a logged error unless ERROR_EDIT is set to "creator". Administrators always may. */
function errorsOpen(env) { return String(env.ERROR_EDIT || 'everyone').toLowerCase() !== 'creator'; }
function editWindow(env) { return (Number(env.EDIT_WINDOW_MINUTES) || 120) * 60000; }

/* ---------- Validation helpers ---------- */
function cleanName(v) {
  const s = Array.from(String(v == null ? '' : v)).filter(function (c) { return c.charCodeAt(0) > 31 && c.charCodeAt(0) !== 127; }).join('');
  const out = s.split(' ').filter(Boolean).join(' ');
  need(out.length >= 1 && out.length <= 20, 'Names must be 1 to 20 characters.');
  return out;
}
function tryName(v) { try { return cleanName(v); } catch (e) { return null; } }
function gameId(v) {
  need(typeof v === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(v), 'Invalid game ID.');
  return v;
}
function idList(v) {
  need(Array.isArray(v) && v.length >= 1 && v.length <= 2, 'A match is 1 v 1 or 2 v 2.');
  return v.map(function (x) { need(Number.isInteger(x) && x > 0, 'Invalid player.'); return x; });
}
function parseGame(b) {
  need(b && typeof b === 'object', 'Invalid request.');
  const a = idList(b.a), c = idList(b.b);
  need(a.length === c.length, 'Both sides need the same number of players.');
  need(new Set(a.concat(c)).size === a.length + c.length, 'A player cannot be on both sides.');
  need(b.winner === 'a' || b.winner === 'b', 'Pick a winner.');
  return { a: a, b: c, type: a.length === 1 ? 'singles' : 'doubles', winner: b.winner };
}
/* The final score is optional. A game goes to 11. From 10-10 it goes on until one side leads by 2.
   So 11 against 0 to 9 is final, and anything higher has to be exactly 2 apart with the loser on 10 or more. */
function scoreOf(b, winner) {
  const has = function (k) { return b[k] !== undefined && b[k] !== null; };
  if (!has('score_a') && !has('score_b')) return null;
  need(has('score_a') && has('score_b'), 'Enter a score for both sides.');
  const x = b.score_a, y = b.score_b;
  need(Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x <= 99 && y <= 99, 'Scores must be whole numbers.');
  const hi = Math.max(x, y), lo = Math.min(x, y);
  need(hi !== lo, 'A game cannot end in a tie.');
  need(hi === 11 ? lo <= 9 : (hi > 11 && lo >= 10 && hi - lo === 2), 'That is not a final score. Games go to 11, and from 10-10 must be won by 2.');
  need((x > y ? 'a' : 'b') === winner, 'The higher score has to belong to the winning side.');
  return { a: x, b: y };
}
function errorType(v) {
  need(ERROR_TYPES.indexOf(v) >= 0, 'Pick an error type.');
  return v;
}
async function playersByIds(db, ids) {
  const marks = ids.map(function () { return '?'; }).join(',');
  const rows = (await db.prepare('SELECT id,name FROM players WHERE deleted_at IS NULL AND id IN (' + marks + ')').bind(...ids).all()).results;
  need(rows.length === ids.length, 'One of those players no longer exists.', 400, 'UNKNOWN_PLAYER');
  return new Map(rows.map(function (r) { return [r.id, r.name]; }));
}

/* ---------- Game helpers ---------- */
function gameStmts(db, id, g, names) {
  const s = [db.prepare('DELETE FROM game_players WHERE game_id=?').bind(id)];
  [['a', g.a], ['b', g.b]].forEach(function (pair) {
    pair[1].forEach(function (pid) {
      s.push(db.prepare('INSERT INTO game_players(game_id,side,player_id,name) VALUES(?,?,?,?)').bind(id, pair[0], pid, names.get(pid)));
    });
  });
  return s;
}
function audit(db, actor, action, id, detail) {
  return db.prepare('INSERT INTO audit(ts,actor,action,game_id,detail) VALUES(?,?,?,?,?)').bind(Date.now(), actor, action, id || null, JSON.stringify(detail || {}));
}
async function gameJson(db, id) {
  const g = await db.prepare('SELECT id,ts,type,winner,score_a,score_b FROM games WHERE id=? AND deleted_at IS NULL').bind(id).first();
  if (!g) return null;
  const rows = (await db.prepare('SELECT side,player_id,name FROM game_players WHERE game_id=?').bind(id).all()).results;
  const out = { id: g.id, ts: g.ts, type: g.type, winner: g.winner, score_a: g.score_a, score_b: g.score_b, a: [], b: [] };
  rows.forEach(function (r) { out[r.side].push({ id: r.player_id, name: r.name }); });
  return out;
}
async function latestBy(db, me) {
  return db.prepare('SELECT id,created_at FROM games WHERE creator_hash=? AND deleted_at IS NULL ORDER BY created_at DESC, rowid DESC LIMIT 1').bind(me).first();
}
async function mayEdit(db, env, req, game, admin) {
  if (admin) return 'admin';
  need(!await db.prepare('SELECT 1 FROM league_rated_games WHERE game_id=?').bind(game.id).first(),
    'Ask an administrator to change this rated game.', 403, 'LEAGUE_LOCKED');
  const me = await creatorOf(req);
  const msg = 'Only an administrator can change this result.';
  need(me && game.creator_hash === me, msg, 403, 'ADMIN_ONLY');
  const last = await latestBy(db, me);
  need(last && last.id === game.id, 'You can only change your most recent game. Ask an administrator for older results.', 403, 'ADMIN_ONLY');
  need(Date.now() - game.created_at <= editWindow(env), 'The edit window for this game has closed. Ask an administrator.', 403, 'ADMIN_ONLY');
  return 'creator';
}
async function loadGame(db, id) {
  const g = await db.prepare('SELECT * FROM games WHERE id=? AND deleted_at IS NULL').bind(id).first();
  need(g, 'Game not found.', 404, 'NOT_FOUND');
  return g;
}
async function checkRate(db, me) {
  const row = await db.prepare('SELECT COUNT(*) AS n FROM games WHERE creator_hash=? AND created_at>?').bind(me, Date.now() - 3600000).first();
  need(row.n < MAX_GAMES_PER_HOUR, 'Too many games logged from this device in the last hour.', 429, 'RATE_LIMIT');
}

/* ---------- Error helpers ---------- */
async function errorJson(db, id) {
  const e = await db.prepare('SELECT id,ts,player_id,name,type FROM errors WHERE id=? AND deleted_at IS NULL').bind(id).first();
  return e ? { id: e.id, ts: e.ts, player_id: e.player_id, name: e.name, type: e.type } : null;
}
async function loadError(db, id) {
  const e = await db.prepare('SELECT * FROM errors WHERE id=? AND deleted_at IS NULL').bind(id).first();
  need(e, 'Error entry not found.', 404, 'NOT_FOUND');
  return e;
}
async function mayEditError(env, req, entry, admin) {
  if (admin) return 'admin';
  if (errorsOpen(env)) return 'user';
  const me = await creatorOf(req);
  need(me && entry.creator_hash === me, 'Only an administrator can change this entry.', 403, 'ADMIN_ONLY');
  need(Date.now() - entry.created_at <= editWindow(env), 'The edit window for this entry has closed. Ask an administrator.', 403, 'ADMIN_ONLY');
  return 'creator';
}

/* ---------- Reads ---------- */
async function tournamentStorageReady(db) {
  return Boolean(await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tournament_results'").first());
}

// Bind a correction to the played game, not just its slot. A rematch or a
// new pair in the same bracket slot must not inherit an old correction.
const PLAYED_MATCH_KEY = `json_array(json_extract(g.value,'$.ts'),
  json_extract(g.value,'$.a[0].id'),json_extract(g.value,'$.a[1].id'),
  json_extract(g.value,'$.b[0].id'),json_extract(g.value,'$.b[1].id'))`;
const TOURNAMENT_MATCHES = `FROM tournament_results t CROSS JOIN json_each(t.games_json) g
  LEFT JOIN tournament_game_overrides o ON o.tournament_id=t.id
  AND o.match_id=json_extract(g.value,'$.id') AND o.match_key=${PLAYED_MATCH_KEY}`;
const TOURNAMENT_FIELDS = 't.id AS tournament_id, g.value AS game, o.score_a, o.score_b, o.removed, o.version';

function applyTournamentCorrection(row) {
  const g = JSON.parse(row.game);
  if (row.version != null) {
    g.score_a = row.score_a;
    g.score_b = row.score_b;
    g.winner = g.score_a > g.score_b ? 'a' : 'b';
  }
  return g;
}

async function readTournamentGames(db) {
  const rows = (await db.prepare(`SELECT ${TOURNAMENT_FIELDS} ${TOURNAMENT_MATCHES}
    WHERE COALESCE(o.removed,0)=0 AND NOT EXISTS
      (SELECT 1 FROM tournament_visibility WHERE tournament_id=t.id AND removed=1)
    ORDER BY json_extract(g.value, '$.ts') DESC, t.id, g.key DESC LIMIT 3000`).all()).results;
  return rows.map(function (row) {
    const g = applyTournamentCorrection(row);
    g.socialKey = tournamentSocialKey(row.tournament_id,g);
    g.id = row.tournament_id + ':' + g.id;
    g.type = 'doubles';
    g.source = 'tournament';
    return g;
  });
}

async function listTournamentResults(db, url) {
  need(await tournamentStorageReady(db), 'Shared tournament stats are not set up yet.', 503, 'TOURNAMENT_MIGRATION');
  const id = url.searchParams.get('id');
  if (id !== null) {
    const rows = (await db.prepare(`SELECT ${TOURNAMENT_FIELDS}, ${PLAYED_MATCH_KEY} AS match_key,
      t.revision AS source_revision, COALESCE(v.version,0) AS visibility_version,
      COALESCE(v.removed,0) AS tournament_removed ${TOURNAMENT_MATCHES}
      LEFT JOIN tournament_visibility v ON v.tournament_id=t.id WHERE t.id=? ORDER BY g.key`).bind(gameId(id)).all()).results;
    need(rows.length, 'Tournament not found.', 404, 'NOT_FOUND');
    return { visibility: { version: rows[0].visibility_version, removed: Boolean(rows[0].tournament_removed),
      source_revision: rows[0].source_revision }, games: rows.map(row => ({
      ...applyTournamentCorrection(row), match_key: row.match_key, version: row.version || 0,
      source_revision: row.source_revision, removed: Boolean(row.removed)
    })) };
  }
  const offset = Number(url.searchParams.get('offset') || 0);
  need(Number.isInteger(offset) && offset >= 0 && offset <= 1000000, 'Invalid page.');
  const rows = (await db.prepare(`SELECT t.id, t.created_at, json_array_length(t.games_json) AS games,
    json_extract(t.games_json,'$[0].a[0].name') AS first_a,
    json_extract(t.games_json,'$[0].b[0].name') AS first_b, COALESCE(v.removed,0) AS removed
    FROM tournament_results t LEFT JOIN tournament_visibility v ON v.tournament_id=t.id
    ORDER BY t.created_at DESC, t.id DESC LIMIT 21 OFFSET ?`).bind(offset).all()).results;
  return { tournaments: rows.slice(0, 20), hasMore: rows.length > 20 };
}

async function setTournamentVisibility(db, b) {
  const id = gameId(b.id), removed = b.action === 'remove-tournament' ? 1 : 0;
  need(Number.isSafeInteger(b.version) && b.version >= 0 &&
    Number.isSafeInteger(b.source_revision) && b.source_revision > 0, 'Invalid tournament version.');
  // The audit entry commits with the visibility change; game corrections are retained.
  const result = await db.batch([
    db.prepare(`INSERT INTO tournament_visibility(tournament_id,version,removed)
      SELECT t.id,?,? FROM tournament_results t LEFT JOIN tournament_visibility v ON v.tournament_id=t.id
      WHERE t.id=? AND t.revision=? AND COALESCE(v.version,0)=? AND COALESCE(v.removed,0)<>?
      ON CONFLICT(tournament_id) DO UPDATE SET version=excluded.version,removed=excluded.removed
      RETURNING version`).bind(b.version+1, removed, id, b.source_revision, b.version, removed),
    db.prepare(`INSERT INTO audit(ts,actor,action,game_id,detail)
      SELECT ?,'admin',?,?,? WHERE changes()=1`).bind(Date.now(), b.action === 'remove-tournament' ?
      'tournament-remove-all' : 'tournament-restore-all', id, JSON.stringify({ removed: Boolean(removed) }))
  ]);
  need(result[0].results.length === 1, 'This tournament changed since you opened it. Refresh and try again.', 409, 'TOURNAMENT_CHANGED');
  return { ok: true };
}

async function correctTournamentResult(db, b) {
  need(await tournamentStorageReady(db), 'Shared tournament stats are not set up yet.', 503, 'TOURNAMENT_MIGRATION');
  if (b.action === 'remove-tournament' || b.action === 'restore-tournament') return setTournamentVisibility(db, b);
  const id = gameId(b.id), match = b.match;
  need(typeof match === 'string' && /^r[0-9]{1,2}-m[0-9]{1,2}$/.test(match), 'Invalid match.');
  const row = await db.prepare(`SELECT ${TOURNAMENT_FIELDS}, ${PLAYED_MATCH_KEY} AS match_key,
    t.revision AS source_revision ${TOURNAMENT_MATCHES}
    WHERE t.id=? AND json_extract(g.value,'$.id')=?`).bind(id, match).first();
  const stale = 'This result changed since you opened it. Refresh and try again.';
  need(row && row.match_key === b.match_key && (row.version || 0) === b.version &&
    row.source_revision === b.source_revision, stale, 409, 'TOURNAMENT_CHANGED');
  const before = applyTournamentCorrection(row);
  const actions = ['score', 'remove', 'restore'];
  need(actions.includes(b.action), 'Choose a result action.');
  let a = before.score_a, c = before.score_b;
  if (b.action === 'score') {
    need(!row.removed, 'Restore this game before editing it.', 409);
    const score = scoreOf(b, b.score_a > b.score_b ? 'a' : 'b');
    need(score && score.a <= 42 && score.b <= 42, 'Enter a valid tournament score.');
    a = score.a; c = score.b;
  } else {
    need(Boolean(row.removed) === (b.action === 'restore'), stale, 409, 'TOURNAMENT_CHANGED');
  }
  const removed = b.action === 'remove' ? 1 : 0;
  const result = await db.batch([
    db.prepare(`INSERT INTO tournament_game_overrides
      (tournament_id,match_id,match_key,version,score_a,score_b,removed)
      SELECT ?,?,?,?,?,?,? FROM tournament_results WHERE id=? AND revision=?
      ON CONFLICT(tournament_id,match_id,match_key) DO UPDATE SET
        version=excluded.version, score_a=excluded.score_a, score_b=excluded.score_b, removed=excluded.removed
      WHERE tournament_game_overrides.version=?
      RETURNING version`).bind(id, match, row.match_key, b.version + 1, a, c, removed, id, row.source_revision, b.version),
    db.prepare(`INSERT INTO audit(ts,actor,action,game_id,detail)
      SELECT ?,'admin',?,?,? WHERE changes()=1`).bind(Date.now(), 'tournament-' + b.action, id + ':' + match,
      JSON.stringify({ before: [before.score_a, before.score_b], after: [a, c], removed: Boolean(removed) }))
  ]);
  need(result[0].results.length === 1, stale, 409, 'TOURNAMENT_CHANGED');
  return { ok: true };
}

async function readData(db, req, env) {
  const [passwordAdmin, playerAdmin] = await Promise.all([isPasswordAdmin(req, env), isPlayerAdmin(req, env)]);
  const admin = passwordAdmin || playerAdmin;
  const gameColumns = 'g.id,g.ts,g.type,g.winner,g.score_a,g.score_b';
  const recentGames = ' WHERE g.deleted_at IS NULL ORDER BY g.ts DESC, g.id DESC LIMIT 3000';
  const hasLinks = !!await db.prepare("SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name='player_account_links'").first();
  const roster = hasLinks
    ? `SELECT p.id,p.name,l.workos_user_id IS NOT NULL AS nameLocked,
        COALESCE(v.avatar,o.avatar) AS avatar,COALESCE(v.font,o.font) AS font,COALESCE(a.color,v.color,o.color) AS color,
        CASE WHEN v.avatar='photo' AND s.player_id IS NOT NULL THEN v.updated_at END AS photoRevision
        FROM players p LEFT JOIN player_account_links l ON l.player_id=p.id AND l.workos_user_id IS NOT NULL
        LEFT JOIN player_profile_styles_v2 v ON v.workos_user_id=l.workos_user_id AND v.player_id=p.id
        LEFT JOIN player_profile_accent_colors a ON a.workos_user_id=v.workos_user_id AND a.player_id=v.player_id
        LEFT JOIN player_profile_styles o ON o.workos_user_id=l.workos_user_id AND o.player_id=p.id
        LEFT JOIN player_profile_photo_sharing s ON s.workos_user_id=l.workos_user_id AND s.player_id=p.id
        WHERE p.deleted_at IS NULL ORDER BY p.name COLLATE NOCASE`
    : 'SELECT id,name FROM players WHERE deleted_at IS NULL ORDER BY name COLLATE NOCASE';
  const res = await db.batch([
    db.prepare(roster),
    db.prepare(admin
      ? `SELECT ${gameColumns}, COALESCE(g.updated_at,g.created_at) AS revision, r.game_id IS NOT NULL AS rated,
          (${SCORED_DOUBLES} AND ${LEAGUE_DOUBLES_SIDES}) AS canRate
          FROM games g LEFT JOIN league_rated_games r ON r.game_id=g.id${recentGames}`
      : 'SELECT ' + gameColumns + ' FROM games g' + recentGames),
    db.prepare('SELECT game_id,side,player_id,name FROM game_players WHERE game_id IN (SELECT g.id FROM games g' + recentGames + ')'),
    db.prepare('SELECT id,ts,player_id,name,type FROM errors WHERE deleted_at IS NULL ORDER BY ts DESC LIMIT 3000')
  ]);
  const by = new Map();
  res[2].results.forEach(function (r) {
    const o = by.get(r.game_id) || { a: [], b: [] };
    o[r.side].push({ id: r.player_id, name: r.name });
    by.set(r.game_id, o);
  });
  const games = res[1].results.map(function (r) {
    const o = by.get(r.id) || { a: [], b: [] };
    const game = { id: r.id, ts: r.ts, type: r.type, winner: r.winner, score_a: r.score_a, score_b: r.score_b, a: o.a, b: o.b };
    return admin ? { ...game, revision: r.revision, rated: Boolean(r.rated), canRate: Boolean(r.canRate) } : game;
  });
  let canEdit = null;
  const me = await creatorOf(req);
  if (me) {
    const last = await latestBy(db, me);
    if (last && Date.now() - last.created_at <= editWindow(env) &&
        !await db.prepare('SELECT 1 FROM league_rated_games WHERE game_id=?').bind(last.id).first()) canEdit = last.id;
  }
  const tournamentAvailable = await tournamentStorageReady(db);
  const tournamentGames = tournamentAvailable ? await readTournamentGames(db) : [];
  const players = res[0].results.map(row => {
    const appearance = publicAppearance(row);
    return { id: row.id, name: row.name, ...(hasLinks ? { nameLocked: row.nameLocked } : {}), ...(appearance ? { appearance } : {}) };
  });
  return { players, games: games, tournamentGames: tournamentGames, tournamentAvailable: tournamentAvailable, errors: res[3].results, errorsOpen: errorsOpen(env), admin: admin, passwordAdmin, playerAdmin, canEdit: canEdit, editWindowMinutes: editWindow(env) / 60000, version: VERSION, serverTime: Date.now() };
}

/* ---------- League standings ---------- */
const SCORED_DOUBLES = `g.type='doubles' AND g.deleted_at IS NULL AND g.score_a IS NOT NULL AND g.score_b IS NOT NULL
  AND ((g.winner='a' AND g.score_a>g.score_b) OR (g.winner='b' AND g.score_b>g.score_a))
  AND ((max(g.score_a,g.score_b)=11 AND min(g.score_a,g.score_b) BETWEEN 0 AND 9)
    OR (max(g.score_a,g.score_b) BETWEEN 12 AND 99 AND abs(g.score_a-g.score_b)=2))`;
const LEAGUE_DOUBLES_SIDES = `4=(SELECT count(DISTINCT player_id) FROM game_players WHERE game_id=g.id)
  AND 2=(SELECT count(*) FROM game_players WHERE game_id=g.id AND side='a')
  AND 2=(SELECT count(*) FROM game_players WHERE game_id=g.id AND side='b')`;
const LEAGUE_GAME_COLUMNS = 'g.id,g.ts,g.winner,g.score_a,g.score_b,COALESCE(g.updated_at,g.created_at) AS revision';
function assembleLeagueGames(rows, sides) {
  const games = new Map(rows.map(r => [r.id, { ...r, a: [], b: [] }]));
  for (const p of sides) games.get(p.game_id)[p.side].push({ id: p.player_id, name: p.name });
  return Array.from(games.values());
}
async function readLeague(db, reportId = null) {
  const scope = 'FROM games g JOIN league_rated_games r ON g.id=r.game_id WHERE ' + SCORED_DOUBLES;
  const [players, games, sides] = await db.batch([
    db.prepare('SELECT id,name FROM players WHERE deleted_at IS NULL'),
    db.prepare('SELECT ' + LEAGUE_GAME_COLUMNS + ' ' + scope),
    db.prepare('SELECT game_id,side,player_id,name FROM game_players WHERE game_id IN (SELECT g.id ' + scope + ')')
  ]);
  const active = new Map(players.results.map(p => [p.id, p.name]));
  need(reportId === null || active.has(reportId), 'Player not found.', 404);
  return leagueStandings(assembleLeagueGames(games.results, sides.results), active, reportId);
}
async function leagueReview(db, url) {
  const start = Number(url.searchParams.get('start')), end = Number(url.searchParams.get('end'));
  need(Number.isSafeInteger(start) && Number.isSafeInteger(end) && start > 0 && end > start &&
    end - start <= 25 * 3600000, 'Choose one date to review.');
  const scope = `FROM games g LEFT JOIN league_rated_games r ON g.id=r.game_id
    WHERE g.ts>=? AND g.ts<? AND g.deleted_at IS NULL AND ((${SCORED_DOUBLES} AND ${LEAGUE_DOUBLES_SIDES}) OR r.game_id IS NOT NULL)
    ORDER BY g.ts DESC, g.id DESC LIMIT 100`;
  const [rows, sides] = await db.batch([
    db.prepare('SELECT ' + LEAGUE_GAME_COLUMNS + ', r.game_id IS NOT NULL AS rated ' + scope).bind(start, end),
    db.prepare('SELECT game_id,side,player_id,name FROM game_players WHERE game_id IN (SELECT g.id ' + scope + ')').bind(start, end)
  ]);
  return { games: assembleLeagueGames(rows.results, sides.results), limited: rows.results.length === 100 };
}
async function changeLeague(db, b) {
  need(typeof b.include === 'boolean' && Array.isArray(b.games) && b.games.length > 0 && b.games.length <= 100,
    'Select up to 100 games.');
  const items = b.games.map(item => {
    need(item && Number.isSafeInteger(item.revision), 'Review the latest results first.');
    return { id: gameId(item.id), revision: item.revision };
  });
  need(new Set(items.map(item => item.id)).size === items.length, 'Select each game only once.');
  const now = Date.now(), packed = JSON.stringify(items), action = b.include ? 'league-approve' : 'league-remove';
  const selection = `WITH requested AS (
      SELECT json_extract(value,'$.id') AS id, json_extract(value,'$.revision') AS rev FROM json_each(?)
    ), eligible AS (
      SELECT g.id FROM games g JOIN requested q ON q.id=g.id
      LEFT JOIN league_rated_games r ON r.game_id=g.id
      WHERE COALESCE(g.updated_at,g.created_at)=q.rev AND `;
  const change = b.include
    ? db.prepare(selection + SCORED_DOUBLES + ` AND r.game_id IS NULL AND ${LEAGUE_DOUBLES_SIDES})
      INSERT INTO league_rated_games(game_id, approved_at) SELECT id, ? FROM eligible
      WHERE (SELECT count(*) FROM eligible)=(SELECT count(*) FROM requested) RETURNING game_id`).bind(packed, now)
    : db.prepare(selection + `r.game_id IS NOT NULL)
      DELETE FROM league_rated_games WHERE game_id IN (SELECT id FROM eligible
        WHERE (SELECT count(*) FROM eligible)=(SELECT count(*) FROM requested)) RETURNING game_id`).bind(packed);
  const result = await db.batch([change,
    db.prepare(`INSERT INTO audit(ts,actor,action,detail) SELECT ?, 'admin', ?, ? WHERE changes()>0`)
      .bind(now, action, JSON.stringify({ ids: items.map(item => item.id) }))
  ]);
  need(result[0].results.length === items.length, 'One of those results changed. Reload the games and try again.', 409, 'LEAGUE_CHANGED');
  return { ok: true, count: items.length };
}

/* ---------- Writes ---------- */
// Account migrations are optional on guest-only installations. Only clean
// records while this specific soft deletion is still current in the batch.
async function deletedPlayerCleanup(db, id, deletedAt) {
  const tables = await db.prepare(`SELECT name FROM sqlite_master WHERE type='table'
    AND name IN ('player_requests','player_account_links')`).all();
  const names = new Set(tables.results.map(row => row.name));
  return ['player_account_admins', 'player_profile_photo_sharing',
    ...['player_requests', 'player_account_links'].filter(name => names.has(name))]
    .map(table => db.prepare(`DELETE FROM ${table} WHERE player_id=?
      AND EXISTS (SELECT 1 FROM players WHERE id=? AND deleted_at=?)`).bind(id, id, deletedAt));
}

async function addPlayer(db, b) {
  const name = cleanName(b.name), key = name.toLowerCase();
  let row = await db.prepare('SELECT id,name,deleted_at FROM players WHERE name_key=?').bind(key).first();
  if (!row) {
    const n = (await db.prepare('SELECT COUNT(*) AS n FROM players WHERE deleted_at IS NULL').first()).n;
    need(n < MAX_PLAYERS, 'The player list is full.', 409, 'FULL');
    await db.prepare('INSERT OR IGNORE INTO players(name,name_key,created_at) VALUES(?,?,?)').bind(name, key, Date.now()).run();
    row = await db.prepare('SELECT id,name,deleted_at FROM players WHERE name_key=?').bind(key).first();
  } else if (row.deleted_at) {
    // Older deletions may still have a link. Never clear a guest's newly
    // restored and re-claimed record if another request restored it first.
    await db.batch([
      ...await deletedPlayerCleanup(db, row.id, row.deleted_at),
      db.prepare('UPDATE players SET deleted_at=NULL WHERE id=? AND deleted_at=?').bind(row.id, row.deleted_at)
    ]);
  }
  return { ok: true, player: { id: row.id, name: row.name } };
}

/* A tournament is owned by the browser that publishes it. Replace the complete
   scored snapshot in one write so a corrected bracket cannot leave stale games. */
async function saveTournamentResults(db, req, b) {
  const me = await creatorOf(req);
  need(me, 'Missing device token. Reload the page and try again.');
  need(await tournamentStorageReady(db), 'Shared tournament stats are not set up on this database yet.', 503, 'TOURNAMENT_MIGRATION');
  const id = gameId(b.id), revision = b.revision, now = Date.now();
  need(Number.isSafeInteger(revision) && revision > 0, 'Invalid tournament revision.');
  need(Array.isArray(b.games) && b.games.length > 0 && b.games.length <= 120, 'Send between 1 and 120 scored tournament games.');
  const ids = new Set(), players = new Set();
  const games = b.games.map(function (m) {
    need(m && typeof m.id === 'string' && /^r(?:0|[1-9][0-9]?)-m(?:0|[1-9][0-9]?)$/.test(m.id) && !ids.has(m.id), 'Invalid or repeated tournament matchup.');
    ids.add(m.id);
    const g = parseGame(m), score = scoreOf(m, g.winner);
    need(g.type === 'doubles' && score, 'Tournament results must be scored doubles games.');
    need(Number.isSafeInteger(m.ts) && m.ts > 0 && m.ts <= now + 600000, 'Check this device’s time before sharing tournament scores.');
    g.a.concat(g.b).forEach(p => players.add(p));
    return { id: m.id, ts: m.ts, a: g.a, b: g.b, winner: g.winner, score_a: score.a, score_b: score.b };
  });
  need(players.size <= 32, 'A tournament can have at most 32 players.');
  const hash = await sha(JSON.stringify(games));
  const read = db.prepare(`SELECT t.creator_hash, t.revision, t.payload_hash, COALESCE(v.removed,0) AS removed
    FROM tournament_results t LEFT JOIN tournament_visibility v ON v.tournament_id=t.id WHERE t.id=?`).bind(id);
  function replay(row) {
    if (!row) return false;
    need(row.creator_hash === me, 'Only the original tournament device can update these scores.', 403, 'TOURNAMENT_OWNER');
    need(!row.removed, 'This tournament was removed from shared Stats. Restore it in admin tools before sharing changes.',
      409, 'TOURNAMENT_REMOVED');
    if (row.revision < revision) return false;
    need(row.revision === revision && row.payload_hash === hash,
      'A different version is already shared. Reopen the tournament on the tab that last saved it.', 409, 'TOURNAMENT_REVISION');
    return true;
  }
  const previous = await read.first();
  if (replay(previous)) return { ok: true, revision: revision };
  const marks = Array.from(players, () => '?').join(',');
  const names = new Map((await db.prepare('SELECT id,name FROM players WHERE id IN (' + marks + ')')
    .bind(...players).all()).results.map(p => [p.id, p.name]));
  need(names.size === players.size, 'A tournament player is missing from this database.', 400, 'UNKNOWN_PLAYER');
  games.forEach(function (g) {
    function withNames(ids) { return ids.map(id => ({ id: id, name: names.get(id) })); }
    g.a = withNames(g.a); g.b = withNames(g.b);
  });
  const saved = await db.prepare(`INSERT INTO tournament_results (id,creator_hash,revision,payload_hash,created_at,games_json)
    SELECT ?,?,?,?,?,? WHERE NOT EXISTS
      (SELECT 1 FROM tournament_visibility WHERE tournament_id=? AND removed=1)
      AND (EXISTS (SELECT 1 FROM tournament_results WHERE id=?) OR
        (SELECT COUNT(*) FROM tournament_results WHERE created_at>?) < ?)
    ON CONFLICT(id) DO UPDATE SET revision=excluded.revision, payload_hash=excluded.payload_hash, games_json=excluded.games_json
    WHERE tournament_results.creator_hash=excluded.creator_hash AND tournament_results.revision<excluded.revision`)
    .bind(id, me, revision, hash, now, JSON.stringify(games), id, id, now - 3600000, MAX_SHARED_TOURNAMENTS_PER_HOUR).run();
  if (!saved.meta.changes) {
    const current = await read.first();
    need(current, 'Too many new tournaments shared in the last hour. Try again later.', 429, 'RATE_LIMIT');
    need(replay(current), 'Could not save tournament results.', 409);
  }
  return { ok: true, revision: revision };
}

async function createGame(db, req, b) {
  const me = await creatorOf(req);
  need(me, 'Missing device token. Reload the page and try again.');
  const id = gameId(b.id), g = parseGame(b), sc = scoreOf(b, g.winner);
  const sa = sc ? sc.a : null, sb = sc ? sc.b : null;
  const old = await db.prepare('SELECT * FROM games WHERE id=?').bind(id).first();
  if (old) {
    need(old.creator_hash === me, 'That game ID is already used.', 409, 'CONFLICT');
    if (!old.deleted_at) return { ok: true, replay: true, game: await gameJson(db, id), canEdit: id };
  }
  await checkRate(db, me);
  const names = await playersByIds(db, g.a.concat(g.b));
  const now = Date.now();
  const head = old
    ? db.prepare('UPDATE games SET deleted_at=NULL, ts=?, type=?, winner=?, score_a=?, score_b=?, created_at=?, updated_at=NULL, edited_by=NULL WHERE id=?').bind(now, g.type, g.winner, sa, sb, now, id)
    : db.prepare('INSERT INTO games(id,ts,type,winner,creator_hash,created_at,score_a,score_b) VALUES(?,?,?,?,?,?,?,?)').bind(id, now, g.type, g.winner, me, now, sa, sb);
  await db.batch([head].concat(gameStmts(db, id, g, names), [audit(db, 'user', 'create', id, { type: g.type, winner: g.winner, score: sc })]));
  return { ok: true, game: await gameJson(db, id), canEdit: id };
}

async function createError(db, req, b) {
  const me = await creatorOf(req);
  need(me, 'Missing device token. Reload the page and try again.');
  const id = gameId(b.id), pid = Number(b.player), type = errorType(b.type);
  need(Number.isInteger(pid) && pid > 0, 'Invalid player.');
  const old = await db.prepare('SELECT * FROM errors WHERE id=?').bind(id).first();
  if (old) {
    need(old.creator_hash === me, 'That entry ID is already used.', 409, 'CONFLICT');
    if (!old.deleted_at) return { ok: true, replay: true, entry: await errorJson(db, id) };
  }
  const row = await db.prepare('SELECT COUNT(*) AS n FROM errors WHERE creator_hash=? AND created_at>?').bind(me, Date.now() - 3600000).first();
  need(row.n < MAX_ERRORS_PER_HOUR, 'Too many errors logged from this device in the last hour.', 429, 'RATE_LIMIT');
  const name = (await playersByIds(db, [pid])).get(pid), now = Date.now();
  const head = old
    ? db.prepare('UPDATE errors SET deleted_at=NULL, ts=?, player_id=?, name=?, type=?, created_at=?, updated_at=NULL, edited_by=NULL WHERE id=?').bind(now, pid, name, type, now, id)
    : db.prepare('INSERT INTO errors(id,ts,player_id,name,type,creator_hash,created_at) VALUES(?,?,?,?,?,?,?)').bind(id, now, pid, name, type, me, now);
  await db.batch([head, audit(db, 'user', 'error-add', id, { player: name, type: type })]);
  return { ok: true, entry: await errorJson(db, id) };
}

async function updateError(db, env, req, b, admin) {
  const id = gameId(b.id), cur = await loadError(db, id), type = errorType(b.type);
  const actor = await mayEditError(env, req, cur, admin);
  await db.batch([
    db.prepare('UPDATE errors SET type=?, updated_at=?, edited_by=? WHERE id=?').bind(type, Date.now(), actor, id),
    audit(db, actor, 'error-update', id, { player: cur.name, before: cur.type, after: type })
  ]);
  return { ok: true, entry: await errorJson(db, id) };
}

async function deleteError(db, env, req, b, admin) {
  const id = gameId(b.id), cur = await loadError(db, id);
  const actor = await mayEditError(env, req, cur, admin);
  await db.batch([
    db.prepare('UPDATE errors SET deleted_at=?, edited_by=? WHERE id=?').bind(Date.now(), actor, id),
    audit(db, actor, 'error-delete', id, { player: cur.name, type: cur.type })
  ]);
  return { ok: true };
}

/* Changing the winner without sending a score swaps the saved score so it still matches. Sending score_a and score_b
   sets them, and sending them as null clears the score. */
async function updateGame(db, env, req, b, admin) {
  const id = gameId(b.id), cur = await loadGame(db, id);
  const actor = await mayEdit(db, env, req, cur, admin);
  const old = await gameJson(db, id);
  const snap = new Map();
  old.a.concat(old.b).forEach(function (p) { snap.set(p.id, p.name); });
  const g = parseGame({ a: b.a || old.a.map(function (p) { return p.id; }), b: b.b || old.b.map(function (p) { return p.id; }), winner: b.winner || cur.winner });
  let sa = cur.score_a, sb = cur.score_b;
  if ('score_a' in b || 'score_b' in b) {
    const sc = scoreOf(b, g.winner);
    sa = sc ? sc.a : null;
    sb = sc ? sc.b : null;
  } else if (g.winner !== cur.winner && sa != null && sb != null) {
    const t = sa; sa = sb; sb = t;
  }
  const missing = g.a.concat(g.b).filter(function (pid) { return !snap.has(pid); });
  if (missing.length) (await playersByIds(db, missing)).forEach(function (v, k) { snap.set(k, v); });
  await db.batch([db.prepare('UPDATE games SET type=?, winner=?, score_a=?, score_b=?, updated_at=?, edited_by=? WHERE id=?').bind(g.type, g.winner, sa, sb, Date.now(), actor, id)]
    .concat(gameStmts(db, id, g, snap), [audit(db, actor, 'update', id, { before: { type: old.type, winner: old.winner, score_a: old.score_a, score_b: old.score_b }, after: { type: g.type, winner: g.winner, score_a: sa, score_b: sb } })]));
  return { ok: true, game: await gameJson(db, id) };
}

async function deleteGame(db, env, req, b, admin) {
  const id = gameId(b.id), cur = await loadGame(db, id);
  const actor = await mayEdit(db, env, req, cur, admin);
  const old = await gameJson(db, id);
  await db.batch([
    db.prepare('UPDATE games SET deleted_at=?, edited_by=? WHERE id=?').bind(Date.now(), actor, id),
    db.prepare('DELETE FROM league_rated_games WHERE game_id=?').bind(id),
    audit(db, actor, 'delete', id, { type: old.type, winner: old.winner, score_a: old.score_a, score_b: old.score_b, a: old.a.map(function (p) { return p.name; }), b: old.b.map(function (p) { return p.name; }) })
  ]);
  return { ok: true };
}

async function importData(db, b) {
  const plist = Array.isArray(b.players) ? b.players : [], glist = Array.isArray(b.games) ? b.games : [];
  need(plist.length <= MAX_PLAYERS && glist.length <= 5000, 'Too many rows in that file.', 413);
  const names = new Map();
  function add(n) { const c = tryName(n); if (c) names.set(c.toLowerCase(), c); }
  plist.forEach(function (p) { add(p && p.name); });
  glist.forEach(function (g) {
    ['a', 'b'].forEach(function (s) { (Array.isArray(g && g[s]) ? g[s] : []).forEach(function (p) { add(p && p.name); }); });
  });
  need(names.size <= MAX_PLAYERS, 'Too many different players in that file.', 413);
  const now = Date.now(), entries = Array.from(names.entries());
  for (let i = 0; i < entries.length; i += 50) {
    await db.batch(entries.slice(i, i + 50).map(function (e) { return db.prepare('INSERT OR IGNORE INTO players(name,name_key,created_at) VALUES(?,?,?)').bind(e[1], e[0], now); }));
  }
  const idMap = new Map((await db.prepare('SELECT id,name_key FROM players').all()).results.map(function (r) { return [r.name_key, r.id]; }));
  const have = new Set((await db.prepare('SELECT id FROM games').all()).results.map(function (r) { return r.id; }));
  let added = 0, skipped = 0, stmts = [];
  async function flush() { if (stmts.length) { await db.batch(stmts); stmts = []; } }
  for (const g of glist) {
    try {
      const id = gameId(g.id);
      if (have.has(id)) { skipped++; continue; }
      const side = function (s) { return g[s].map(function (p) { const n = cleanName(p.name); return { id: idMap.get(n.toLowerCase()), name: n }; }); };
      const a = side('a'), c = side('b');
      const parsed = parseGame({ a: a.map(function (p) { return p.id; }), b: c.map(function (p) { return p.id; }), winner: g.winner });
      let sc = null;
      try { sc = scoreOf(g, parsed.winner); } catch (e) { sc = null; }
      const ts = Number.isFinite(Number(g.ts)) ? Math.min(Number(g.ts), now + 86400000) : now;
      const nm = new Map();
      a.concat(c).forEach(function (p) { nm.set(p.id, p.name); });
      stmts.push(db.prepare('INSERT INTO games(id,ts,type,winner,creator_hash,created_at,score_a,score_b) VALUES(?,?,?,?,?,?,?,?)').bind(id, ts, parsed.type, parsed.winner, 'import', now, sc ? sc.a : null, sc ? sc.b : null));
      gameStmts(db, id, parsed, nm).slice(1).forEach(function (s) { stmts.push(s); });
      have.add(id); added++;
      if (stmts.length >= 60) await flush();
    } catch (e) { skipped++; }
  }
  await flush();
  await audit(db, 'admin', 'import', null, { players: names.size, added: added, skipped: skipped }).run();
  return { ok: true, players: names.size, added: added, skipped: skipped };
}

/* ---------- Router ---------- */
async function api(request, env, url) {
  const db = env.DB, path = url.pathname;
  const adminAccounts = path === '/api/admin/player-accounts';
  const accountRoute = adminAccounts || path === '/api/account' || path.startsWith('/api/account/');
  if (request.method === 'GET') {
    if (path === '/api/social' || path === '/api/social/summary') return social(request,env,url,null,need,json);
    if (accountRoute) return accounts(request, env, url, null, adminAccounts && await isAdmin(request, env), need, json, cleanName, MAX_PLAYERS);
    if (path === '/api/data') return json(await readData(db, request, env));
    if (path === '/api/player-avatar') {
      const raw = url.searchParams.get('player'), id = Number(raw);
      need(typeof raw === 'string' && /^[1-9][0-9]*$/.test(raw) && Number.isSafeInteger(id), 'Choose a player.');
      const photo = await sharedPhotoBytes(db, id, url.searchParams.get('still') === '1');
      if (!photo) return json({ error: 'Avatar not found' }, 404);
      return new Response(photo.bytes, { headers: { 'Content-Type': photo.type, 'Cache-Control': 'no-store', ...SEC } });
    }
    if (path === '/api/league') return json(await readLeague(db));
    if (path === '/api/league/report') {
      const raw = url.searchParams.get('player'), id = Number(raw);
      need(typeof raw === 'string' && /^[1-9][0-9]*$/.test(raw) && Number.isSafeInteger(id), 'Choose a player.');
      return json(await readLeague(db, id));
    }
    if (path === '/api/admin/league') {
      need(await isAdmin(request, env), 'Administrator sign-in required.', 401, 'ADMIN_ONLY');
      return json(await leagueReview(db, url));
    }
    if (path === '/api/admin/tournaments/results') {
      need(await isAdmin(request, env), 'Administrator sign-in required.', 401, 'ADMIN_ONLY');
      return json(await listTournamentResults(db, url));
    }
    if (path === '/api/admin/audit') {
      need(await isAdmin(request, env), 'Administrator sign-in required.', 401, 'ADMIN_ONLY');
      return json({ rows: (await db.prepare('SELECT ts,actor,action,game_id,detail FROM audit ORDER BY id DESC LIMIT 100').all()).results });
    }
    return json({ error: 'Not found' }, 404);
  }
  need(request.method === 'POST', 'Method not allowed.', 405);
  need(request.headers.get('Origin') === url.origin, 'Cross-origin or missing-origin write rejected.', 403);
  need((request.headers.get('Content-Type') || '').startsWith('application/json'), 'JSON required.', 415);
  const text = await request.text();
  need(text.length <= (path === '/api/admin/import' ? 1500000 : path === '/api/account/profile' ? 90000 : 20000), 'Request too large.', 413);
  let b;
  try { b = text ? JSON.parse(text) : {}; } catch (e) { throw new HttpError(400, 'Invalid JSON.'); }
  need(b && typeof b === 'object', 'Invalid request.');

  if (path === '/api/social' || path === '/api/social/summary') return social(request,env,url,b,need,json);
  if (accountRoute) return accounts(request, env, url, b, adminAccounts && await isAdmin(request, env), need, json, cleanName, MAX_PLAYERS);

  if (path === '/api/admin/login') {
    need(env.ADMIN_PASSWORD, 'The administrator password has not been set up yet.', 503, 'NO_ADMIN');
    if (!(await same(String(b.password || ''), env.ADMIN_PASSWORD))) {
      await new Promise(function (r) { setTimeout(r, 600); });
      throw new HttpError(401, 'That password is not correct.', 'BAD_PASSWORD');
    }
    return json(Object.assign({ ok: true }, await makeToken(env)));
  }
  if (path === '/api/players') return json(await addPlayer(db, b));
  if (path === '/api/games') return json(await createGame(db, request, b));
  if (path === '/api/tournaments/results') {
    need(await isAdmin(request, env), 'Sign in as an administrator to share tournament results.', 401, 'ADMIN_ONLY');
    return json(await saveTournamentResults(db, request, b));
  }
  if (path === '/api/errors') return json(await createError(db, request, b));

  const admin = await isAdmin(request, env);
  if (path === '/api/games/update') return json(await updateGame(db, env, request, b, admin));
  if (path === '/api/games/delete') return json(await deleteGame(db, env, request, b, admin));
  if (path === '/api/errors/update') return json(await updateError(db, env, request, b, admin));
  if (path === '/api/errors/delete') return json(await deleteError(db, env, request, b, admin));

  need(admin, 'Administrator sign-in required.', 401, 'ADMIN_ONLY');
  if (path === '/api/admin/league') return json(await changeLeague(db, b));
  if (path === '/api/admin/tournaments/results') return json(await correctTournamentResult(db, b));
  if (path === '/api/admin/import') return json(await importData(db, b));
  if (path === '/api/admin/player/rename') {
    const id = Number(b.id), name = cleanName(b.name), key = name.toLowerCase();
    need(Number.isInteger(id), 'Invalid player.');
    const dup = await db.prepare('SELECT id FROM players WHERE name_key=? AND id<>?').bind(key, id).first();
    need(!dup, 'Another player already has that name.', 409, 'CONFLICT');
    await db.batch([db.prepare('UPDATE players SET name=?, name_key=? WHERE id=?').bind(name, key, id), audit(db, 'admin', 'rename-player', null, { id: id, name: name })]);
    return json({ ok: true });
  }
  if (path === '/api/admin/player/delete') {
    const id = Number(b.id);
    need(Number.isInteger(id), 'Invalid player.');
    const passwordAdmin = await isPasswordAdmin(request, env);
    need(passwordAdmin || !await isGrantedPlayer(db, id), 'Use the administrator password to remove an administrator’s player.', 403, 'PASSWORD_ADMIN');
    const guard = passwordAdmin ? '1=1' : `NOT EXISTS(SELECT 1 FROM player_account_admins a
      JOIN player_account_links l ON a.player_id=l.player_id AND a.workos_user_id=l.workos_user_id AND a.linked_at=l.linked_at
      WHERE a.player_id=?)`;
    const now = Date.now();
    const [result] = await db.batch([
      db.prepare('UPDATE players SET deleted_at=? WHERE id=? AND deleted_at IS NULL AND ' + guard).bind(now,id,...(passwordAdmin ? [] : [id])),
      db.prepare("INSERT INTO audit(ts,actor,action,game_id,detail) SELECT ?,'admin','delete-player',NULL,? WHERE changes()=1").bind(now,JSON.stringify({ id })),
      ...await deletedPlayerCleanup(db, id, now)
    ]);
    need(result.meta.changes === 1, 'The player or administrator access changed. Refresh and try again.', 409);
    return json({ ok: true });
  }
  return json({ error: 'Not found' }, 404);
}

async function serveAsset(request, env, url) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return json({ error: 'Not found' }, 404);
  const p = url.pathname.toLowerCase();
  if (HIDDEN.some(function (h) { return p.startsWith(h); })) return new Response('Not found', { status: 404, headers: SEC });
  need(env.ASSETS, 'Missing ASSETS binding.', 503);
  const res = await env.ASSETS.fetch(request);
  const out = new Response(res.body, res);
  Object.keys(SEC).forEach(function (k) { out.headers.set(k, SEC[k]); });
  if ((out.headers.get('Content-Type') || '').indexOf('text/html') >= 0) out.headers.set('Content-Security-Policy', CSP);
  return out;
}

export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);
      if (url.pathname === '/health') return json({ ok: true, app: 'dink-teams', version: VERSION });
      if (url.pathname !== '/api' && url.pathname.indexOf('/api/') !== 0) return await serveAsset(request, env, url);
      need(env.DB, 'The database is not connected yet.', 503, 'NO_DB');
      await ensure(env.DB);
      return await api(request, env, url);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message, code: e.code }, e.status);
      if (String(e.message || '').includes('LEAGUE_LOCKED')) {
        return json({ error: 'Ask an administrator to change this rated game.', code: 'LEAGUE_LOCKED' }, 403);
      }
      console.error(e);
      return json({ error: 'Something went wrong on the server.', code: 'SERVER_ERROR' }, 500);
    }
  }
};
