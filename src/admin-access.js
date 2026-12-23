// Both the original password session and a specifically delegated, verified
// player account can authorize normal administration. Role grants themselves
// always require the original password session.
const enc = new TextEncoder();
function hex(buf) { return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join(''); }
async function sha(s) { return hex(await crypto.subtle.digest('SHA-256', enc.encode(s))); }
async function hmac(key, msg) {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', k, enc.encode(msg)));
}
export const REGISTRATION_SCHEMA = `CREATE TABLE IF NOT EXISTS player_registration_settings (
  id INTEGER PRIMARY KEY CHECK(id=1),
  trusted_claims INTEGER NOT NULL CHECK(trusted_claims IN(0,1)),
  updated_at INTEGER NOT NULL
)`;
export const ADMIN_ROLE_SCHEMA = `CREATE TABLE IF NOT EXISTS player_account_admins (
  player_id INTEGER PRIMARY KEY,
  workos_user_id TEXT NOT NULL UNIQUE,
  linked_at INTEGER NOT NULL,
  granted_at INTEGER NOT NULL
)`;

export function accountSettings(env, url) {
  return /^client_[A-Za-z0-9_]+$/.test(env.WORKOS_CLIENT_ID || '') &&
    /^sk_[A-Za-z0-9_]+$/.test(env.WORKOS_API_KEY || '') &&
    url.protocol === 'https:' && env.WORKOS_REDIRECT_URI === url.origin + '/api/account/callback';
}
export async function sessionKey(env, token) {
  return sha('dink-player-session:' + env.WORKOS_CLIENT_ID + ':' + token);
}
export function cookie(req, key) {
  const entry = (req.headers.get('Cookie') || '').split(';').map(s => s.trim()).find(s => s.startsWith(key + '='));
  return entry ? entry.slice(key.length + 1) : '';
}
export async function currentSession(req, env) {
  if (!accountSettings(env, new URL(req.url))) return null;
  const token = cookie(req, '__Host-dink-player');
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  return env.DB.prepare('SELECT token_hash,workos_user_id,workos_session_id,email_key FROM player_account_sessions WHERE token_hash=? AND expires_at>?')
    .bind(await sessionKey(env, token), Date.now()).first();
}
export async function isPasswordAdmin(req, env) {
  if (!env.ADMIN_PASSWORD) return false;
  const h = req.headers.get('Authorization') || '';
  if (h.slice(0, 7) !== 'Bearer ') return false;
  const t = h.slice(7), i = t.indexOf('.');
  if (i < 1) return false;
  const exp = Number(t.slice(0, i));
  if (!Number.isFinite(exp) || exp < Date.now()) return false;
  return (await sha(t.slice(i + 1))) === (await sha(await hmac(env.ADMIN_PASSWORD, 'dink-admin|' + exp)));
}
export async function isPlayerAdmin(req, env) {
  if (!accountSettings(env, new URL(req.url))) return false;
  const token = cookie(req, '__Host-dink-player');
  if (!/^[a-f0-9]{64}$/.test(token)) return false;
  try {
    const row = await env.DB.prepare(`SELECT 1 AS allowed FROM player_account_sessions s
      JOIN player_account_links l ON l.workos_user_id=s.workos_user_id
      JOIN player_account_admins a ON a.workos_user_id=l.workos_user_id
        AND a.player_id=l.player_id AND a.linked_at=l.linked_at
      JOIN players p ON p.id=l.player_id AND p.deleted_at IS NULL
      WHERE s.token_hash=? AND s.expires_at>?`).bind(await sessionKey(env, token), Date.now()).first();
    return !!row;
  } catch (err) {
    // Optional account migrations are not required to keep legacy guest play
    // and password administration working. Missing tables never grant access.
    if (/no such table/i.test(String(err.message || err))) return false;
    throw err;
  }
}
export async function isAdmin(req, env) {
  return await isPasswordAdmin(req, env) || await isPlayerAdmin(req, env);
}
export async function trustedRegistration(db) {
  const row = await db.prepare('SELECT trusted_claims FROM player_registration_settings WHERE id=1').first();
  return row ? row.trusted_claims === 1 : true;
}
export async function isGrantedPlayer(db, id) {
  // The role is attached to the exact linked account, not the public name.
  if (!await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='player_account_links'").first()) return false;
  const row = await db.prepare(`SELECT 1 FROM player_account_admins a JOIN player_account_links l
    ON a.player_id=l.player_id AND a.workos_user_id=l.workos_user_id AND a.linked_at=l.linked_at
    WHERE l.player_id=?`).bind(id).first();
  return !!row;
}
