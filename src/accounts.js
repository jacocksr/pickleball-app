// The WorkOS hosted flow supplies the verified identity. An app session does not
// confer administrator rights and never replaces an anonymous match edit token.
const API = 'https://api.workos.com/user_management/';
const SESSION = '__Host-dink-player';
const FLOW = '__Host-dink-auth-flow';
const TOKEN = /^[a-f0-9]{64}$/;
const INVITE_MS = 48 * 3600 * 1000;
const SESSION_SECONDS = 7 * 86400;
const encoder = new TextEncoder();

function hex(bytes) {
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
}
function random() { return hex(crypto.getRandomValues(new Uint8Array(32))); }
function digest(s) { return crypto.subtle.digest('SHA-256', encoder.encode(s)); }
function email(value) {
  const e = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : '';
}
async function emailKey(env, value) {
  const k = await crypto.subtle.importKey('raw', encoder.encode(env.WORKOS_API_KEY), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', k, encoder.encode('dink-player-email:' + value)));
}
async function sessionKey(env, value) {
  return hex(await digest('dink-player-session:' + env.WORKOS_CLIENT_ID + ':' + value));
}
async function inviteKey(value) { return hex(await digest('dink-player-invite:' + value)); }
function cookie(req, key) {
  const entry = (req.headers.get('Cookie') || '').split(';').map(s => s.trim()).find(s => s.startsWith(key + '='));
  return entry ? entry.slice(key.length + 1) : '';
}
function setCookie(key, value, seconds) {
  return key + '=' + value + '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=' + seconds;
}
function redirect(location, cookies = []) {
  const headers = new Headers({ Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  cookies.forEach(c => headers.append('Set-Cookie', c));
  return new Response(null, { status: 303, headers });
}
function settings(env, url) {
  return /^client_[A-Za-z0-9_]+$/.test(env.WORKOS_CLIENT_ID || '') &&
    /^sk_[A-Za-z0-9_]+$/.test(env.WORKOS_API_KEY || '') &&
    url.protocol === 'https:' && env.WORKOS_REDIRECT_URI === url.origin + '/api/account/callback';
}
function sessionIdFromWorkOS(value) {
  // This token comes directly from the authenticated WorkOS HTTPS exchange,
  // never from the browser. We only read sid to build the WorkOS sign-out URL.
  try {
    const part = value.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const sid = JSON.parse(atob(part)).sid;
    return typeof sid === 'string' && /^session_[a-zA-Z0-9_]{1,120}$/.test(sid) ? sid : '';
  } catch { return ''; }
}
async function currentSession(req, env) {
  const token = cookie(req, SESSION);
  if (!TOKEN.test(token)) return null;
  return env.DB.prepare('SELECT token_hash,workos_user_id,workos_session_id,email_key FROM player_account_sessions WHERE token_hash=? AND expires_at>?')
    .bind(await sessionKey(env, token), Date.now()).first();
}
function linkedPlayer(db, uid) {
  return db.prepare('SELECT p.id,p.name FROM player_account_links l JOIN players p ON p.id=l.player_id WHERE l.workos_user_id=? AND p.deleted_at IS NULL').bind(uid).first();
}

export async function accounts(req, env, url, body, admin, need, json) {
  const path = url.pathname, db = env.DB;
  const enabled = settings(env, url);
  if (path === '/api/account' && req.method === 'GET') {
    if (!enabled) return json({ enabled: false });
    const session = await currentSession(req, env);
    return json({ enabled: true, signedIn: !!session, player: session ? await linkedPlayer(db, session.workos_user_id) : null });
  }
  need(enabled, 'Player sign-in has not been set up on this site.', 503, 'NO_PLAYER_AUTH');

  if (path === '/api/account/sign-in' && req.method === 'GET') {
    const state = random(), verifier = random();
    const challenge = btoa(String.fromCharCode(...new Uint8Array(await digest(verifier)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const next = new URL(API + 'authorize');
    next.search = new URLSearchParams({ provider: 'authkit', client_id: env.WORKOS_CLIENT_ID, redirect_uri: env.WORKOS_REDIRECT_URI,
      response_type: 'code', state, code_challenge: challenge, code_challenge_method: 'S256' }).toString();
    return redirect(next.href, [setCookie(FLOW, state + '.' + verifier, 600)]);
  }

  if (path === '/api/account/callback' && req.method === 'GET') {
    const expired = setCookie(FLOW, '', 0), fail = () => redirect('/#account-error', [expired]);
    const [state, verifier] = cookie(req, FLOW).split('.');
    const code = url.searchParams.get('code');
    if (!TOKEN.test(state || '') || !TOKEN.test(verifier || '') || state !== url.searchParams.get('state') ||
      url.searchParams.has('error') || !code || code.length > 2048) return fail();
    let auth;
    try {
      const exchange = await fetch(API + 'authenticate', { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_id: env.WORKOS_CLIENT_ID, client_secret: env.WORKOS_API_KEY, grant_type: 'authorization_code',
          code, code_verifier: verifier }), signal: AbortSignal.timeout(10000) });
      if (!exchange.ok) return fail();
      auth = await exchange.json();
    } catch { return fail(); }
    const user = auth && auth.user, addr = user && email(user.email);
    const sid = auth && sessionIdFromWorkOS(auth.access_token);
    if (!addr || user.email_verified !== true || !/^user_[a-zA-Z0-9_]{1,120}$/.test(user.id || '') || !sid) return fail();

    const token = random(), old = cookie(req, SESSION);
    const statements = [db.prepare('DELETE FROM player_account_sessions WHERE expires_at<=?').bind(Date.now())];
    if (TOKEN.test(old)) statements.push(db.prepare('DELETE FROM player_account_sessions WHERE token_hash=?').bind(await sessionKey(env, old)));
    statements.push(db.prepare('INSERT INTO player_account_sessions(token_hash,workos_user_id,workos_session_id,email_key,expires_at) VALUES(?,?,?,?,?)')
      .bind(await sessionKey(env, token), user.id, sid, await emailKey(env, addr), Date.now() + SESSION_SECONDS * 1000));
    await db.batch(statements);
    return redirect('/#account', [expired, setCookie(SESSION, token, SESSION_SECONDS)]);
  }

  if (path === '/api/admin/player-accounts') {
    need(admin, 'Administrator sign-in required.', 401, 'ADMIN_ONLY');
    if (req.method === 'GET') {
      const rows = await db.prepare(`SELECT p.id,p.name,CASE WHEN l.workos_user_id IS NOT NULL THEN 'linked'
        WHEN l.invite_expires_at>? THEN 'pending' ELSE 'unlinked' END AS status
        FROM players p LEFT JOIN player_account_links l ON l.player_id=p.id WHERE p.deleted_at IS NULL ORDER BY p.name COLLATE NOCASE`)
        .bind(Date.now()).all();
      return json({ players: rows.results });
    }
    const id = Number(body.playerId);
    need(Number.isSafeInteger(id) && id > 0, 'Choose a player.');
    if (body.action === 'invite') {
      const addr = email(body.email);
      need(addr, 'Enter the player’s email address.');
      const token = random();
      const result = await db.prepare(`INSERT INTO player_account_links(player_id,invite_hash,email_key,invite_expires_at)
        SELECT id,?,?,? FROM players WHERE id=? AND deleted_at IS NULL
        ON CONFLICT(player_id) DO UPDATE SET invite_hash=excluded.invite_hash,email_key=excluded.email_key,
          invite_expires_at=excluded.invite_expires_at WHERE player_account_links.workos_user_id IS NULL`)
        .bind(await inviteKey(token), await emailKey(env, addr), Date.now() + INVITE_MS, id).run();
      need(result.meta.changes === 1, 'That player is already linked or no longer on the roster.', 409);
      return json({ invite: url.origin + '/#claim=' + token });
    }
    need(body.action === 'unlink' || body.action === 'revoke', 'Invalid action.');
    const condition = body.action === 'unlink' ? 'IS NOT NULL' : 'IS NULL';
    const result = await db.prepare('DELETE FROM player_account_links WHERE player_id=? AND workos_user_id ' + condition).bind(id).run();
    need(result.meta.changes === 1, 'The link changed. Refresh and try again.', 409);
    return json({ ok: true });
  }

  if (req.method === 'POST' && path === '/api/account/sign-out') {
    const session = await currentSession(req, env);
    let next = '/#account';
    if (session) {
      await db.prepare('DELETE FROM player_account_sessions WHERE token_hash=?').bind(session.token_hash).run();
      next = API + 'sessions/logout?' + new URLSearchParams({ session_id: session.workos_session_id, return_to: url.origin + '/' });
    }
    const response = json({ next });
    response.headers.append('Set-Cookie', setCookie(SESSION, '', 0));
    return response;
  }

  if (req.method === 'POST' && path === '/api/account/claim') {
    const session = await currentSession(req, env);
    need(session, 'Sign in before linking your player.', 401);
    need(typeof body.token === 'string' && TOKEN.test(body.token), 'This invite is not valid.', 400);
    need(body.confirm === true || body.confirm === false, 'Choose whether to link this player.', 400);
    const key = await inviteKey(body.token), now = Date.now();
    const player = await db.prepare(`SELECT p.id,p.name FROM player_account_links l JOIN players p ON p.id=l.player_id
      WHERE l.invite_hash=? AND l.email_key=? AND l.invite_expires_at>? AND l.workos_user_id IS NULL AND p.deleted_at IS NULL`)
      .bind(key, session.email_key, now).first();
    need(player, 'This invite is expired, already used, or tied to a different email. Check your sign-in or ask an administrator for a new link.', 404);
    need(!await db.prepare('SELECT 1 AS found FROM player_account_links WHERE workos_user_id=?').bind(session.workos_user_id).first(),
      'This account is already linked. Ask an administrator before changing players.', 409);
    if (!body.confirm) return json({ player });
    const result = await db.prepare(`UPDATE player_account_links SET workos_user_id=?,linked_at=?,invite_hash=NULL,email_key=NULL,invite_expires_at=NULL
      WHERE player_id=? AND invite_hash=? AND email_key=? AND invite_expires_at>? AND workos_user_id IS NULL
        AND EXISTS (SELECT 1 FROM players WHERE id=? AND deleted_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM player_account_links WHERE workos_user_id=?)
        AND EXISTS (SELECT 1 FROM player_account_sessions WHERE token_hash=? AND expires_at>?)`)
      .bind(session.workos_user_id, now, player.id, key, session.email_key, now, player.id, session.workos_user_id, session.token_hash, now).run();
    need(result.meta.changes === 1, 'The invite or account changed. Reopen the invite and try again.', 409);
    return json({ player });
  }
  return json({ error: 'Not found' }, 404);
}
