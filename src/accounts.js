import { renamePlayer, PlayerRenameError } from './players.js';
import { readAppearance, validateAppearance } from './profile-style.js';
import { accountSettings as settings, currentSession, sessionKey, cookie, isPlayerAdmin, isPasswordAdmin, trustedRegistration, isGrantedPlayer } from './admin-access.js';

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
async function keyedHash(env, value) {
  const k = await crypto.subtle.importKey('raw', encoder.encode(env.WORKOS_API_KEY), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', k, encoder.encode(value)));
}
async function emailKey(env, value) {
  return keyedHash(env, 'dink-player-email:' + value);
}
// The private code is derived from this exact outstanding request and verified
// identity, not its public reference. No plaintext code or new DB column is needed.
async function claimCode(env, request) {
  const hash = await keyedHash(env, 'dink-player-claim-code:v1:' + request.id + ':' + request.workos_user_id + ':' + request.email_key);
  return hash.slice(0, 8).toUpperCase();
}
function normalizeCode(value) {
  if (typeof value !== 'string' || value.length > 32) return '';
  const code = value.replace(/[\s-]/g, '').toUpperCase();
  return /^[A-F0-9]{8}$/.test(code) ? code : '';
}
function equalCode(a, b) {
  let diff = a.length ^ b.length;
  for (let i = 0; i < 8; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
async function inviteKey(value) { return hex(await digest('dink-player-invite:' + value)); }
function setCookie(key, value, seconds) {
  return key + '=' + value + '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=' + seconds;
}
function redirect(location, cookies = []) {
  const headers = new Headers({ Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  cookies.forEach(c => headers.append('Set-Cookie', c));
  return new Response(null, { status: 303, headers });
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
// Fetch only the authenticated visitor's verified identity. Email addresses
// remain with WorkOS; the D1 session still stores only an HMAC for claims.
async function sessionEmail(env, session) {
  if (!session || !/^user_[a-zA-Z0-9_]{1,120}$/.test(session.workos_user_id)) return null;
  try {
    const response = await fetch(API + 'users/' + encodeURIComponent(session.workos_user_id), {
      method: 'GET', redirect: 'manual', headers: { Authorization: 'Bearer ' + env.WORKOS_API_KEY },
      signal: AbortSignal.timeout(4000)
    });
    if (!response.ok) return null;
    const user = await response.json(), addr = email(user.email);
    return user.id === session.workos_user_id && user.email_verified === true && addr &&
      await emailKey(env, addr) === session.email_key ? addr : null;
  } catch { return null; }
}
function linkedPlayer(db, uid) {
  return db.prepare('SELECT p.id,p.name FROM player_account_links l JOIN players p ON p.id=l.player_id WHERE l.workos_user_id=? AND p.deleted_at IS NULL').bind(uid).first();
}

// A welcome belongs to a specific grant on a specific linked account, not
// the public player name, browser, or WorkOS session. The audit receipt keeps
// dismissal synchronized across devices without a new database migration.
const WELCOME_ACTION = 'admin-welcome-dismissed';
const GRANT_TIME = `MAX(?, COALESCE((SELECT MAX(ts)+1 FROM audit WHERE action='grant-admin'),0),
  COALESCE((SELECT MAX(granted_at)+1 FROM player_account_admins),0))`;
const WELCOME_GRANT = `FROM player_account_sessions s
  JOIN player_account_links l ON l.workos_user_id=s.workos_user_id
  JOIN player_account_admins a ON a.workos_user_id=l.workos_user_id
    AND a.player_id=l.player_id AND a.linked_at=l.linked_at
  JOIN players p ON p.id=l.player_id AND p.deleted_at IS NULL
  WHERE s.token_hash=? AND s.workos_user_id=? AND s.expires_at>?`;
async function welcomeGrant(db, session) {
  if (!session) return null;
  const row = await db.prepare('SELECT a.player_id,a.linked_at,a.granted_at ' + WELCOME_GRANT)
    .bind(session.token_hash,session.workos_user_id,Date.now()).first();
  if (!row) return null;
  const grant = hex(await digest('dink-admin-welcome:v1:' + JSON.stringify([session.workos_user_id,row.player_id,row.linked_at,row.granted_at])));
  return { ...row, grant, actor: 'admin-welcome:' + grant };
}
async function welcomeDismissed(db, grant) {
  return !!await db.prepare('SELECT 1 FROM audit WHERE action=? AND actor=? LIMIT 1').bind(WELCOME_ACTION,grant.actor).first();
}

// linkedAt doubles as the confirmation version. Generate it inside the
// serialized write so replacement links cannot reuse the same millisecond.
// The matching audit row in this batch preserves the clock across unlinks.
const LINK_TIME = `MAX(?, COALESCE((SELECT ts + 1 FROM audit
  WHERE action='player-claim' ORDER BY id DESC LIMIT 1), 0))`;

async function claimAudit(db, uid, method) {
  const ref = hex(await digest('dink-claim-owner:' + uid)).slice(0, 24);
  return db.prepare(`INSERT INTO audit(ts,actor,action,game_id,detail)
    SELECT l.linked_at,?,'player-claim',NULL,json_object('id',p.id,'name',p.name,'method',?)
    FROM player_account_links l JOIN players p ON p.id=l.player_id
    WHERE changes()=1 AND l.workos_user_id=? AND p.deleted_at IS NULL`)
    .bind('player:' + ref, method, uid);
}
export async function accounts(req, env, url, body, admin, need, json, cleanName, maxPlayers) {
  const path = url.pathname, db = env.DB;
  const enabled = settings(env, url);
  if (path === '/api/account' && req.method === 'GET') {
    if (!enabled) return json({ enabled: false });
    const session = await currentSession(req, env);
    const player = session ? await linkedPlayer(db, session.workos_user_id) : null;
    const identity = session ? { email: await sessionEmail(env, session) } : {};
    if (session && !player) {
      const request = await db.prepare(`SELECT r.id,r.workos_user_id,r.email_key,p.name FROM player_requests r LEFT JOIN players p
        ON p.id=r.player_id AND p.deleted_at IS NULL WHERE r.workos_user_id=?`).bind(session.workos_user_id).first();
      // Only the signed-in requester receives the secret code, not the admin list.
      const pending = request ? { id: request.id, name: request.name,
        code: request.name && request.email_key === session.email_key ? await claimCode(env, request) : null } : null;
      const roster = await db.prepare(`SELECT p.id,p.name FROM players p LEFT JOIN player_account_links l ON l.player_id=p.id
        WHERE p.deleted_at IS NULL AND l.workos_user_id IS NULL AND COALESCE(l.invite_expires_at,0)<=?
        ORDER BY p.name COLLATE NOCASE`).bind(Date.now()).all();
      return json({ enabled: true, signedIn: true, player: null, pending, roster: roster.results, trustedRegistration: await trustedRegistration(db), ...identity });
    }
    const appearance = player ? await readAppearance(db, session.workos_user_id, player.id) : null;
    return json({ enabled: true, signedIn: !!session, player, ...identity, ...(appearance ? { appearance } : {}), ...(player && await isPlayerAdmin(req, env) ? { administrator: true } : {}) });
  }
  need(enabled, 'Player sign-in has not been set up on this site.', 503, 'NO_PLAYER_AUTH');

  if (path === '/api/account/admin-welcome') {
    const session = await currentSession(req, env);
    const grant = await welcomeGrant(db, session);
    if (req.method === 'GET') {
      return json({ administrator: !!grant, grant: grant && !await welcomeDismissed(db,grant) ? grant.grant : null });
    }
    if (req.method === 'POST') {
      need(session, 'Sign in first.', 401);
      need(grant, 'Your administrator access is no longer active.', 403, 'ADMIN_ONLY');
      need(typeof body.grant === 'string' && body.grant === grant.grant, 'Your administrator access changed. Refresh and try again.', 409, 'GRANT_CHANGED');
      const now = Date.now();
      // A single guarded INSERT prevents duplicates and cannot acknowledge a
      // replacement grant if access is revoked or the link changes mid-request.
      await db.prepare(`INSERT INTO audit(ts,actor,action,detail)
        SELECT ?,?,?,? WHERE EXISTS(SELECT 1 ${WELCOME_GRANT}
          AND a.player_id=? AND a.linked_at=? AND a.granted_at=?)
        AND NOT EXISTS(SELECT 1 FROM audit WHERE action=? AND actor=?)`)
        .bind(now,grant.actor,WELCOME_ACTION,'{}',session.token_hash,session.workos_user_id,now,
          grant.player_id,grant.linked_at,grant.granted_at,WELCOME_ACTION,grant.actor).run();
      return json({ ok: true });
    }
  }

  if (path === '/api/account/sign-in' && req.method === 'GET') {
    const state = random(), verifier = random();
    const challenge = btoa(String.fromCharCode(...new Uint8Array(await digest(verifier)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const next = new URL(API + 'authorize');
    next.search = new URLSearchParams({ provider: 'authkit', client_id: env.WORKOS_CLIENT_ID, redirect_uri: env.WORKOS_REDIRECT_URI,
      response_type: 'code', state, code_challenge: challenge, code_challenge_method: 'S256' }).toString();
    return redirect(next.href, [setCookie(FLOW, state + '.' + verifier, 600)]);
  }

  if (path === '/api/account/callback' && req.method === 'GET') {
    const expired = setCookie(FLOW, '', 0);
    // Only fixed diagnostic labels may leave this route; never return provider
    // messages, URLs, authorization codes, tokens, emails or cookie values.
    const fail = reason => redirect('/#account-error=' + reason, [expired]);
    const [state, verifier] = cookie(req, FLOW).split('.');
    const code = url.searchParams.get('code');
    if (!TOKEN.test(state || '') || !TOKEN.test(verifier || '')) return fail('flow-cookie');
    if (state !== url.searchParams.get('state')) return fail('state');
    if (url.searchParams.has('error')) return fail('provider-return');
    if (!code || code.length > 2048) return fail('code-missing');
    let auth;
    try {
      // Workers with the current compatibility date reject redirect: 'error'
      // before sending the request. Manual mode is supported on older runtimes
      // and prevents the authorization code or API key following any redirect.
      const exchange = await fetch(API + 'authenticate', { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_id: env.WORKOS_CLIENT_ID, client_secret: env.WORKOS_API_KEY, grant_type: 'authorization_code',
          code, code_verifier: verifier }), signal: AbortSignal.timeout(10000) });
      if (exchange.status >= 300 && exchange.status < 400) return fail('exchange-service');
      if (!exchange.ok) {
        // WorkOS's OAuth error names are useful for troubleshooting without
        // exposing any returned descriptions, which may contain private data.
        let type;
        try { const payload = await exchange.json(); type = payload.error || payload.code; } catch {}
        if (type === 'invalid_client') return fail('exchange-client');
        if (type === 'invalid_grant') return fail('exchange-grant');
        return fail(exchange.status === 401 || exchange.status === 403 ? 'exchange-client' :
          exchange.status === 400 ? 'exchange-request' : 'exchange-service');
      }
      try { auth = await exchange.json(); } catch { return fail('exchange-service'); }
    } catch { return fail('exchange-network'); }
    const user = auth && auth.user, addr = user && email(user.email);
    const sid = auth && sessionIdFromWorkOS(auth.access_token);
    if (!addr || user.email_verified !== true || !/^user_[a-zA-Z0-9_]{1,120}$/.test(user.id || '')) return fail('identity');
    if (!sid) return fail('session-token');

    const token = random(), old = cookie(req, SESSION);
    const statements = [db.prepare('DELETE FROM player_account_sessions WHERE expires_at<=?').bind(Date.now())];
    if (TOKEN.test(old)) statements.push(db.prepare('DELETE FROM player_account_sessions WHERE token_hash=?').bind(await sessionKey(env, old)));
    statements.push(db.prepare('INSERT INTO player_account_sessions(token_hash,workos_user_id,workos_session_id,email_key,expires_at) VALUES(?,?,?,?,?)')
      .bind(await sessionKey(env, token), user.id, sid, await emailKey(env, addr), Date.now() + SESSION_SECONDS * 1000));
    try { await db.batch(statements); } catch { return fail('session-db'); }
    return redirect('/#profile', [expired, setCookie(SESSION, token, SESSION_SECONDS)]);
  }

  if (req.method === 'POST' && path === '/api/account/profile') {
    const session = await currentSession(req, env);
    need(session, 'Sign in first.', 401);
    const uid = session.workos_user_id;
    if (body.action === 'delete-photo') {
      const player = await linkedPlayer(db, uid);
      need(player, 'Link your roster player before deleting your photo.', 403, 'PROFILE_LINK');
      // Delete only this account's photo, not a submitted player ID or the
      // caller's other saved appearance settings. Clear legacy copies and
      // public-sharing permission in the same guarded transaction.
      const guard = `EXISTS (SELECT 1 FROM player_account_links l JOIN players p ON p.id=l.player_id
        WHERE l.workos_user_id=? AND l.player_id=? AND p.deleted_at IS NULL)
        AND EXISTS (SELECT 1 FROM player_account_sessions s WHERE s.token_hash=? AND s.workos_user_id=? AND s.expires_at>?)`;
      const now = Date.now(), args = [uid, player.id, session.token_hash, uid, now];
      const result = await db.batch([
        db.prepare('SELECT 1 AS allowed WHERE ' + guard).bind(...args),
        db.prepare("UPDATE player_profile_styles_v2 SET avatar='initials',photo=NULL,updated_at=? WHERE workos_user_id=? AND player_id=? AND avatar='photo' AND " + guard).bind(now,uid,player.id,...args),
        db.prepare("UPDATE player_profile_styles SET avatar='initials',photo=NULL,updated_at=? WHERE workos_user_id=? AND player_id=? AND avatar='photo' AND " + guard).bind(now,uid,player.id,...args),
        db.prepare('DELETE FROM player_profile_photo_sharing WHERE workos_user_id=? AND player_id=? AND ' + guard).bind(uid,player.id,...args)
      ]);
      need(result[0].results.length === 1, 'Your player link or session changed. Sign in again.', 403, 'PROFILE_LINK');
      return json({ ok: true, player, appearance: await readAppearance(db, uid, player.id) });
    }
    if (body.action === 'rename' || body.action === 'update') {
      const player = await linkedPlayer(db, uid);
      need(player, 'Link your roster player before editing your profile.', 403, 'PROFILE_LINK');
      need(typeof body.name === 'string', 'Enter a player name.');
      const appearance = body.action === 'update' ? validateAppearance(body.appearance, need) : null;
      try {
        const result = await renamePlayer(req, env, { name: body.name }, {
          playerId: player.id, workosUserId: uid, sessionHash: session.token_hash
        }, appearance);
        return json(appearance ? { ...result, appearance } : result);
      } catch (err) {
        if (err instanceof PlayerRenameError) return json({ error: err.message, code: err.code }, err.status);
        throw err;
      }
    }
    if (body.action === 'cancel') {
      await db.prepare('DELETE FROM player_requests WHERE workos_user_id=? AND id=?').bind(uid, String(body.id)).run();
      return json({ ok: true });
    }
    const now = Date.now();
    const available = `NOT EXISTS (SELECT 1 FROM player_account_links WHERE workos_user_id=?)
      AND NOT EXISTS (SELECT 1 FROM player_requests WHERE workos_user_id=?)
      AND EXISTS (SELECT 1 FROM player_account_sessions WHERE token_hash=? AND workos_user_id=? AND expires_at>?)`;
    if (body.action === 'claim-roster') {
      need(body.confirm === true && Number.isSafeInteger(body.playerId) && body.playerId > 0, 'Confirm that this is your own roster player.');
      need(await trustedRegistration(db), 'An administrator now needs to approve your claim. Refresh and request your existing stats.', 409, 'APPROVAL_REQUIRED');
      // The mode, active session, unclaimed link, expired/absent invite and
      // unused account are checked inside the same atomic link statement.
      const statement = db.prepare(`INSERT INTO player_account_links(player_id,workos_user_id,linked_at)
        SELECT p.id,?,${LINK_TIME} FROM players p LEFT JOIN player_account_links l ON l.player_id=p.id
        WHERE p.id=? AND p.deleted_at IS NULL AND l.workos_user_id IS NULL
          AND COALESCE(l.invite_expires_at,0)<=? AND ${available}
          AND COALESCE((SELECT trusted_claims FROM player_registration_settings WHERE id=1),1)=1
        ON CONFLICT(player_id) DO UPDATE SET workos_user_id=excluded.workos_user_id,
          linked_at=excluded.linked_at,invite_hash=NULL,email_key=NULL,invite_expires_at=NULL
        WHERE player_account_links.workos_user_id IS NULL AND COALESCE(player_account_links.invite_expires_at,0)<=?
        RETURNING player_id`).bind(uid,now,body.playerId,now,uid,uid,session.token_hash,uid,now,now);
      const [linked] = await db.batch([statement, await claimAudit(db,uid,'trusted')]);
      need(linked.results.length === 1, 'That player or the registration mode changed. Refresh and try again.', 409, 'CLAIM_UNAVAILABLE');
      return json({ player: await linkedPlayer(db,uid) });
    }
    if (body.action === 'request') {
      need(Number.isSafeInteger(body.playerId), 'Choose a roster player.');
      const result = await db.prepare(`INSERT INTO player_requests(id,workos_user_id,email_key,player_id,created_at)
        SELECT ?,?,?,p.id,? FROM players p LEFT JOIN player_account_links l ON l.player_id=p.id
        WHERE p.id=? AND p.deleted_at IS NULL AND l.workos_user_id IS NULL
        AND COALESCE(l.invite_expires_at,0)<=? AND ${available}`)
        .bind(random(), uid, session.email_key, now, body.playerId, now, uid, uid, session.token_hash, uid, now).run();
      need(result.meta.changes === 1, 'Player or account unavailable. Refresh and try again.', 409);
      return json({ ok: true });
    }
    need(body.action === 'create' && typeof body.name === 'string', 'Enter a new player name.');
    const name = cleanName(body.name.trim()), key = name.toLowerCase();
    // A temporary key longer than any roster name identifies only this batch's new row.
    // D1 commits all three statements together or rolls them all back.
    const marker = random();
    const [created] = await db.batch([
      db.prepare(`INSERT INTO players(name,name_key,created_at)
        SELECT ?,?,? WHERE ${available} AND NOT EXISTS (SELECT 1 FROM players WHERE name_key=?)
        AND (SELECT COUNT(*) FROM players WHERE deleted_at IS NULL) < ? RETURNING id,name`)
        .bind(name, marker, now, uid, uid, session.token_hash, uid, now, key, maxPlayers),
      db.prepare(`INSERT INTO player_account_links(player_id,workos_user_id,linked_at)
        SELECT id,?,${LINK_TIME} FROM players WHERE name_key=?`).bind(uid, now, marker),
      await claimAudit(db,uid,'new-player'),
      db.prepare('UPDATE players SET name_key=? WHERE name_key=?').bind(key, marker)
    ]);
    need(created.results.length, 'Check for a pending request, an existing name or a full roster.', 409);
    return json({ player: created.results[0] });
  }

  if (path === '/api/admin/player-accounts') {
    need(admin, 'Administrator sign-in required.', 401, 'ADMIN_ONLY');
    if (req.method === 'GET') {
      const rows = await db.prepare(`SELECT p.id,p.name,CASE WHEN l.workos_user_id IS NOT NULL THEN 'linked'
        WHEN l.invite_expires_at>? THEN 'pending' ELSE 'unlinked' END AS status
        , l.linked_at AS linkedAt,
        EXISTS(SELECT 1 FROM player_account_admins a WHERE a.player_id=p.id AND a.workos_user_id=l.workos_user_id AND a.linked_at=l.linked_at) AS administrator
        FROM players p LEFT JOIN player_account_links l ON l.player_id=p.id WHERE p.deleted_at IS NULL ORDER BY p.name COLLATE NOCASE`)
        .bind(Date.now()).all();
      const requests = await db.prepare(`SELECT r.id,p.id AS playerId,p.name,r.created_at FROM player_requests r
        JOIN players p ON p.id=r.player_id WHERE p.deleted_at IS NULL ORDER BY r.created_at`).all();
      const events = await db.prepare("SELECT ts,detail FROM audit WHERE action='player-claim' ORDER BY id DESC LIMIT 20").all();
      const recentClaims = events.results.map(r => { try { return { ts: r.ts, ...JSON.parse(r.detail) }; } catch { return null; } }).filter(Boolean);
      return json({ players: rows.results, requests: requests.results, trustedRegistration: await trustedRegistration(db),
        canManageAdmins: await isPasswordAdmin(req,env), recentClaims });
    }
    if (body.action === 'set-registration') {
      need(typeof body.trusted === 'boolean', 'Choose a registration mode.');
      const now = Date.now();
      await db.batch([
        db.prepare(`INSERT INTO player_registration_settings(id,trusted_claims,updated_at) VALUES(1,?,?)
          ON CONFLICT(id) DO UPDATE SET trusted_claims=excluded.trusted_claims,updated_at=excluded.updated_at`).bind(body.trusted ? 1 : 0,now),
        db.prepare("INSERT INTO audit(ts,actor,action,game_id,detail) VALUES(?,'admin','registration-mode',NULL,?)").bind(now,JSON.stringify({ trusted: body.trusted }))
      ]);
      return json({ ok: true, trustedRegistration: body.trusted });
    }
    const id = Number(body.playerId);
    need(Number.isSafeInteger(id) && id > 0, 'Choose a player.');
    if (body.action === 'grant-admin' || body.action === 'revoke-admin') {
      need(await isPasswordAdmin(req,env), 'Sign in with the administrator password to manage administrator access.', 403, 'PASSWORD_ADMIN');
      const now = Date.now(), granting = body.action === 'grant-admin';
      need(Number.isSafeInteger(body.linkedAt) && body.linkedAt > 0,
        'Refresh administrator accounts and confirm the current linked account.', 409, 'LINK_CHANGED');
      const mutation = granting
        ? db.prepare(`INSERT INTO player_account_admins(player_id,workos_user_id,linked_at,granted_at)
          SELECT p.id,l.workos_user_id,l.linked_at,${GRANT_TIME} FROM players p JOIN player_account_links l ON l.player_id=p.id
          WHERE p.id=? AND p.deleted_at IS NULL AND l.workos_user_id IS NOT NULL AND l.linked_at=?
          ON CONFLICT(player_id) DO NOTHING`).bind(now,id,body.linkedAt)
        : db.prepare(`DELETE FROM player_account_admins WHERE player_id=? AND linked_at=? AND EXISTS(
            SELECT 1 FROM player_account_links l WHERE l.player_id=player_account_admins.player_id
              AND l.workos_user_id=player_account_admins.workos_user_id AND l.linked_at=player_account_admins.linked_at)`).bind(id,body.linkedAt);
      // Persist the exact monotonically increasing grant version in the audit
      // row so even a revoke/regrant in the same millisecond is a fresh grant.
      const audit = granting
        ? db.prepare("INSERT INTO audit(ts,actor,action,game_id,detail) SELECT granted_at,'password-admin','grant-admin',NULL,? FROM player_account_admins WHERE player_id=? AND changes()=1")
          .bind(JSON.stringify({ id }),id)
        : db.prepare("INSERT INTO audit(ts,actor,action,game_id,detail) SELECT ?,'password-admin',?,NULL,? WHERE changes()=1")
          .bind(now,body.action,JSON.stringify({ id }));
      const [result] = await db.batch([mutation,audit]);
      need(result.meta.changes === 1, 'The link or administrator access changed. Refresh and confirm again.', 409, 'LINK_CHANGED');
      return json({ ok: true });
    }
    if (body.action === 'approve' || body.action === 'deny') {
      const requestId = String(body.requestId);
      if (body.action === 'deny') {
        const result = await db.prepare('DELETE FROM player_requests WHERE id=? AND player_id=?').bind(requestId, id).run();
        need(result.meta.changes, 'Request already closed.', 409);
      } else {
        const code = normalizeCode(body.code);
        need(code, 'Enter the eight-character claim code.');
        const request = await db.prepare('SELECT id,workos_user_id,email_key FROM player_requests WHERE id=? AND player_id=?')
          .bind(requestId, id).first();
        need(request, 'This request is already closed. Refresh the list.', 409);
        need(equalCode(code, await claimCode(env, request)), 'That code does not match this request. Ask the player to check their code.', 409);
        const now = Date.now();
        const statement = db.prepare(`INSERT INTO player_account_links(player_id,workos_user_id,linked_at)
          SELECT p.id,r.workos_user_id,${LINK_TIME} FROM player_requests r JOIN players p ON p.id=r.player_id
          WHERE r.id=? AND p.id=? AND p.deleted_at IS NULL AND r.workos_user_id=? AND r.email_key=?
          AND NOT EXISTS (SELECT 1 FROM player_account_links WHERE workos_user_id=r.workos_user_id)
          ON CONFLICT(player_id) DO UPDATE SET workos_user_id=excluded.workos_user_id,
            linked_at=excluded.linked_at,invite_hash=NULL,email_key=NULL,invite_expires_at=NULL
          WHERE player_account_links.workos_user_id IS NULL AND COALESCE(player_account_links.invite_expires_at,0)<=?`)
          .bind(now, requestId, id, request.workos_user_id, request.email_key, now);
        const [result] = await db.batch([statement, await claimAudit(db,request.workos_user_id,'code')]);
        need(result.meta.changes, 'Active invite, linked player or closed request. Refresh and check before retrying.', 409);
      }
      return json({ ok: true });
    }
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
    const passwordAdmin = await isPasswordAdmin(req,env);
    if (body.action === 'unlink') need(passwordAdmin || !await isGrantedPlayer(db,id),
      'Use the administrator password to unlink an administrator.', 403, 'PASSWORD_ADMIN');
    if (body.action === 'revoke') {
      const result = await db.prepare('DELETE FROM player_account_links WHERE player_id=? AND workos_user_id IS NULL').bind(id).run();
      need(result.meta.changes === 1, 'The invite changed. Refresh and try again.', 409);
      return json({ ok: true });
    }
    const conflict = 'The account link changed. Review the refreshed list and confirm again.';
    need(Number.isSafeInteger(body.linkedAt) && body.linkedAt > 0, conflict, 409, 'LINK_CHANGED');
    // Recheck the grant in the write itself. changes() gates consent cleanup
    // on the immediately preceding conditional delete within this D1 batch.
    const roleGuard = passwordAdmin ? '1=1' : `NOT EXISTS (SELECT 1 FROM player_account_admins a
      WHERE a.player_id=player_account_links.player_id AND a.workos_user_id=player_account_links.workos_user_id
        AND a.linked_at=player_account_links.linked_at)`;
    const [result] = await db.batch([
      db.prepare(`DELETE FROM player_account_links WHERE player_id=? AND workos_user_id IS NOT NULL
        AND linked_at=? AND ${roleGuard}`).bind(id,body.linkedAt),
      db.prepare('DELETE FROM player_profile_photo_sharing WHERE player_id=? AND changes()=1').bind(id),
      db.prepare(`DELETE FROM player_account_admins WHERE player_id=? AND linked_at=?
        AND NOT EXISTS(SELECT 1 FROM player_account_links WHERE player_id=?)`).bind(id,body.linkedAt,id)
    ]);
    need(result.meta.changes === 1, conflict, 409, 'LINK_CHANGED');
    return json({ ok: true });
  }

  if (req.method === 'POST' && path === '/api/account/sign-out') {
    const session = await currentSession(req, env);
    let next = '/#profile';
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
    const statement = db.prepare(`UPDATE player_account_links SET workos_user_id=?,linked_at=${LINK_TIME},invite_hash=NULL,email_key=NULL,invite_expires_at=NULL
      WHERE player_id=? AND invite_hash=? AND email_key=? AND invite_expires_at>? AND workos_user_id IS NULL
        AND EXISTS (SELECT 1 FROM players WHERE id=? AND deleted_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM player_account_links WHERE workos_user_id=?)
        AND EXISTS (SELECT 1 FROM player_account_sessions WHERE token_hash=? AND expires_at>?)`)
      .bind(session.workos_user_id, now, player.id, key, session.email_key, now, player.id, session.workos_user_id, session.token_hash, now);
    const [result] = await db.batch([statement, await claimAudit(db,session.workos_user_id,'invite')]);
    need(result.meta.changes === 1, 'The invite or account changed. Reopen the invite and try again.', 409);
    return json({ player });
  }
  return json({ error: 'Not found' }, 404);
}
