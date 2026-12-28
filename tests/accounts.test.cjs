const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

function d1(sqlite) {
  return {
    prepare(sql) {
      function stmt(args = []) {
        return {
          bind: (...values) => stmt(values),
          all: async () => { const results = sqlite.prepare(sql).all(...args); return { results, meta: { changes: sqlite.prepare('SELECT changes() AS n').get().n } }; },
          first: async () => sqlite.prepare(sql).get(...args) || null,
          run: async () => ({ meta: sqlite.prepare(sql).run(...args) })
        };
      }
      return stmt();
    },
    async batch(statements) {
      sqlite.exec('BEGIN');
      try {
        const result = [];
        for (const query of statements) result.push(await query.all());
        sqlite.exec('COMMIT');
        return result;
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      }
    }
  };
}

test('WorkOS account pilot: opt-in, verified identity, one-use roster claims, and independent admin access', async t => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  const { default: worker } = await import('../src/entry.js');
  const origin = 'https://dink.example';
  const env = { DB: d1(sqlite), ADMIN_PASSWORD: 'synthetic-admin-secret' };
  let admin;
  const account = '/api/account', roster = '/api/admin/player-accounts', callback = account + '/callback';
  function req(path, body, opts = {}) {
    const headers = { 'Content-Type': 'application/json', Origin: opts.origin || origin, 'X-Client-Token': '1'.repeat(48) };
    if (opts.cookie) headers.Cookie = opts.cookie;
    if (opts.admin) headers.Authorization = 'Bearer ' + admin;
    return worker.fetch(new Request(origin + path, body ? { method: 'POST', headers, body: JSON.stringify(body) } : { headers }), env);
  }
  async function gives(status, path, body, opts) {
    const res = await req(path, body, opts), result = await res.json();
    assert.equal(res.status, status, JSON.stringify(result));
    return result;
  }
  assert.deepEqual(await gives(200, account), { enabled: false });
  assert.equal((await req('/api/data')).status, 200);
  admin = (await gives(200, '/api/admin/login', { password: env.ADMIN_PASSWORD })).token;
  for (const name of ['Ava', 'Bo', 'Cam', 'Drew']) await gives(200, '/api/players', { name });
  const game = { id: 'prior-game-123', a: [1,2], b: [3,4], winner: 'a', score_a: 11, score_b: 7 };
  await gives(200, '/api/games', game);
  const gameRow = (await gives(200, '/api/data', null, { admin: true })).games.find(g => g.id === game.id);
  await gives(200, '/api/admin/league', { include: true, games: [{ id: game.id, revision: gameRow.revision }] }, { admin: true });
  const leagueBefore = await gives(200, '/api/league/report?player=1');
  await t.test('guest roster restoration still works before account migrations', async () => {
    const guest = (await gives(200, '/api/players', { name: 'Guest test' })).player;
    await gives(200, '/api/admin/player/delete', { id: guest.id }, { admin: true });
    assert.deepEqual((await gives(200, '/api/players', { name: guest.name })).player, guest);
  });
  sqlite.exec(readFileSync(join(__dirname, '../migrations/0003_player_accounts.sql'), 'utf8'));
  sqlite.exec(readFileSync(join(__dirname, '../migrations/0004_player_requests.sql'), 'utf8'));
  // Existing guest corrections remain available for unclaimed players.
  await gives(200, '/api/players/rename', { id: 2, name: 'Bo B' });
  await gives(200, '/api/players/rename', { id: 2, name: 'Bo' });
  Object.assign(env, { WORKOS_CLIENT_ID: 'client_synthetic', WORKOS_API_KEY: 'sk_synthetic',
    WORKOS_REDIRECT_URI: origin + callback });
  assert.deepEqual(await gives(200, account), { enabled: true, signedIn: false, player: null });
  const unconfigured = await worker.fetch(new Request('https://other.example/api/account'), env);
  assert.deepEqual(await unconfigured.json(), { enabled: false });
  const makeInvite = async (id, email = 'ava@example.net') => {
    const body = await gives(200, roster, { action: 'invite', playerId: id, email }, { admin: true });
    const url = new URL(body.invite);
    assert.equal(url.origin, origin);
    assert.equal(url.pathname, '/');
    assert.match(url.hash, /^#claim=[a-f0-9]{64}$/);
    assert.ok(!url.href.includes(email));
    return url.hash.slice(7);
  };
  await gives(401, roster);
  await gives(401, roster, { action: 'invite', playerId: 1, email: 'ava@example.net' });
  await gives(403, roster, { action: 'invite', playerId: 1, email: 'ava@example.net' }, { admin: true, origin: 'https://different.example' });
  const old = await makeInvite(1), invite = await makeInvite(1);
  assert.notEqual(old, invite);
  assert.equal((await gives(200, roster, null, { admin: true })).players[0].status, 'pending');
  assert.doesNotMatch(JSON.stringify(sqlite.prepare('SELECT * FROM player_account_links').get()), /ava@example|#claim=/);
  await gives(401, account + '/claim', { token: invite, confirm: false });

  let exchangeCount = 0, providerUser, expectedVerifier, providerFailure;
  const activeCodes = new Set(), users = new Map();
  let emailUnavailable = false;
  t.mock.method(global, 'fetch', async (url, options) => {
    if (url.startsWith('https://api.workos.com/user_management/users/')) {
      assert.equal(options.method, 'GET');
      assert.equal(options.redirect, 'manual');
      assert.equal(options.headers.Authorization, 'Bearer ' + env.WORKOS_API_KEY);
      const user = users.get(url.split('/').at(-1));
      return emailUnavailable || !user ? new Response(null, { status: 503 }) : Response.json(user);
    }
    assert.equal(url, 'https://api.workos.com/user_management/authenticate');
    // Older Workers reject redirect: 'error' before any request is sent.
    assert.equal(options.redirect, 'manual');
    const req = JSON.parse(options.body);
    exchangeCount++;
    assert.equal(req.client_secret, env.WORKOS_API_KEY);
    assert.equal(req.client_id, env.WORKOS_CLIENT_ID);
    assert.equal(req.grant_type, 'authorization_code');
    assert.equal(req.code_verifier, expectedVerifier);
    if (providerFailure === 'fixture-redirect') return new Response(null, { status: 307, headers: { Location: 'https://untrusted.example/' } });
    if (providerFailure === 'fixture-malformed') return new Response('not-json', { status: 200 });
    if (providerFailure) return Response.json({ error: providerFailure, error_description: 'private provider details' }, { status: 400 });
    if (activeCodes.has(req.code)) return new Response(null, { status: 400 });
    activeCodes.add(req.code);
    const access = 'a.' + Buffer.from(JSON.stringify({ sid: 'session_synthetic' })).toString('base64url') + '.b';
    return Response.json({ user: providerUser, access_token: access, refresh_token: 'do-not-store-this' });
  });

  async function login(id, email, email_verified = true) {
    providerUser = { id, email, email_verified };
    users.set(id, providerUser);
    const start = await req(account + '/sign-in');
    assert.equal(start.status, 303);
    const flow = start.headers.getSetCookie()[0].split(';')[0], values = flow.split('=')[1].split('.');
    const hosted = new URL(start.headers.get('Location'));
    assert.equal(hosted.href.startsWith('https://api.workos.com/user_management/authorize?'), true);
    const state = hosted.searchParams.get('state');
    expectedVerifier = values[1];
    assert.equal(state, values[0]);
    assert.equal(hosted.searchParams.get('code_challenge_method'), 'S256');
    assert.notEqual(hosted.searchParams.get('code_challenge'), expectedVerifier);
    assert.equal(hosted.searchParams.get('redirect_uri'), origin + callback);
    assert.ok(!hosted.href.includes(expectedVerifier));
    assert.match(start.headers.getSetCookie()[0], /HttpOnly; Secure; SameSite=Lax/);

    const calls = exchangeCount;
    assert.equal((await req(callback + '?state=other&code=valid', null, { cookie: flow })).headers.get('Location'), '/#account-error=state');
    assert.equal((await req(callback + '?state=' + state + '&code=valid')).headers.get('Location'), '/#account-error=flow-cookie');
    assert.equal(exchangeCount, calls);

    const cb = callback + '?state=' + state + '&code=fixture-' + state;
    for (const [type, reason] of [['invalid_client', 'exchange-client'], ['invalid_grant', 'exchange-grant'], ['private_unknown_error', 'exchange-request'], ['fixture-redirect', 'exchange-service'], ['fixture-malformed', 'exchange-service']]) {
      providerFailure = type;
      const failure = await req(cb, null, { cookie: flow });
      assert.equal(failure.status, 303);
      assert.equal(failure.headers.get('Location'), '/#account-error=' + reason);
      assert.doesNotMatch(JSON.stringify([...failure.headers]), /private.provider.details|private_unknown_error/);
      assert.match(failure.headers.getSetCookie()[0], /Max-Age=0/);
    }
    providerFailure = null;
    const result = await req(cb, null, { cookie: flow });
    assert.equal(result.headers.get('Location'), email_verified ? '/#profile' : '/#account-error=identity');
    assert.equal((await req(cb, null, { cookie: flow })).headers.get('Location'), '/#account-error=exchange-request');
    if (!email_verified) return;
    const session = result.headers.getSetCookie().find(c => c.startsWith('__Host-dink-player='));
    assert.match(session, /Path=\/; HttpOnly; Secure; SameSite=Lax/);
    assert.match(result.headers.get('Cache-Control'), /no-store/);
    return session.split(';')[0];
  }
  await login('user_unverified', 'ava@example.net', false);
  const wrong = await login('user_bystander', 'other@example.net');
  const identityResponse = await req(account, null, { cookie: wrong });
  assert.equal(identityResponse.headers.get('Cache-Control'), 'no-store');
  assert.equal((await identityResponse.json()).email, 'other@example.net');
  emailUnavailable = true;
  const fallbackIdentity = await gives(200, account, null, { cookie: wrong });
  assert.equal(fallbackIdentity.signedIn, true);
  assert.equal(fallbackIdentity.email, null);
  emailUnavailable = false;
  users.set('user_bystander', { id: 'user_bystander', email: 'different@example.net', email_verified: true });
  assert.equal((await gives(200, account, null, { cookie: wrong })).email, null);
  users.set('user_bystander', { id: 'user_bystander', email: 'other@example.net', email_verified: true });
  assert.equal((await gives(200, account)).email, undefined);
  await gives(404, account + '/claim', { token: invite, confirm: false }, { cookie: wrong });
  const ava = await login('user_ava', 'AVA@example.net');
  await gives(404, account + '/claim', { token: old, confirm: true }, { cookie: ava });
  const preview = await gives(200, account + '/claim', { token: invite, confirm: false }, { cookie: ava });
  assert.deepEqual(preview, { player: { id: 1, name: 'Ava' } });
  assert.equal((await gives(200, account, null, { cookie: ava })).player, null);
  assert.equal((await gives(200, account, null, { cookie: ava })).email, 'ava@example.net');
  await gives(403, account + '/claim', { token: invite, confirm: true }, { cookie: ava, origin: 'https://different.example' });
  const claims = await Promise.all([
    req(account + '/claim', { token: invite, confirm: true }, { cookie: ava }),
    req(account + '/claim', { token: invite, confirm: true }, { cookie: ava })
  ]);
  assert.equal(claims.filter(r => r.ok).length, 1);
  assert.deepEqual((await gives(200, account, null, { cookie: ava })).player, { id: 1, name: 'Ava' });
  assert.equal((await gives(200, '/api/data', null, { cookie: ava })).admin, false);
  await gives(401, roster, null, { cookie: ava });
  await gives(409, roster, { action: 'invite', playerId: 1, email: 'other@example.net' }, { admin: true });
  const linkedAt = async id => (await gives(200, roster, null, { admin: true })).players.find(p => p.id === id).linkedAt;
  const second = await makeInvite(2);
  await gives(409, account + '/claim', { token: second, confirm: true }, { cookie: ava });

  await gives(200, roster, { action: 'unlink', playerId: 1, linkedAt: await linkedAt(1) }, { admin: true });
  assert.equal((await gives(200, account, null, { cookie: ava })).player, null);
  await gives(404, account + '/claim', { token: invite, confirm: true }, { cookie: ava });
  await gives(200, roster, { action: 'revoke', playerId: 2 }, { admin: true });
  await gives(404, account + '/claim', { token: second, confirm: true }, { cookie: ava });
  const expired = await makeInvite(3);
  sqlite.exec('UPDATE player_account_links SET invite_expires_at=1 WHERE player_id=3');
  await gives(404, account + '/claim', { token: expired, confirm: true }, { cookie: ava });
  const deleted = await makeInvite(4);
  await gives(200, '/api/admin/player/delete', { id: 4 }, { admin: true });
  await gives(404, account + '/claim', { token: deleted, confirm: true }, { cookie: ava });
  const profile = account + '/profile';
  const request = { action: 'request', playerId: 1 };
  const create = { action: 'create', name: 'New player' };
  // Trusted registration is on by default but never bypasses verified
  // sign-in, a current invitation, an existing link or one account/one player.
  sqlite.exec(readFileSync(join(__dirname, '../migrations/0008_player_registration_admins.sql'), 'utf8'));
  sqlite.exec(readFileSync(join(__dirname, '../migrations/0008_player_registration_admins.sql'), 'utf8'));
  assert.equal((await gives(200, account, null, { cookie: ava })).trustedRegistration, true);
  const instant = { action: 'claim-roster', playerId: 2, confirm: true };
  await gives(401, profile, instant);
  await gives(400, profile, { ...instant, confirm: false }, { cookie: ava });
  await gives(403, profile, instant, { cookie: ava, origin: 'https://other.example' });
  const reserved = await makeInvite(2);
  await gives(409, profile, instant, { cookie: wrong });
  await gives(200, roster, { action: 'revoke', playerId: 2 }, { admin: true });
  const instantResults = await Promise.all([req(profile, instant, { cookie: ava }), req(profile, instant, { cookie: wrong })]);
  assert.equal(instantResults.filter(r=>r.ok).length, 1);
  const winnerCookie = instantResults[0].ok ? ava : wrong;
  const winnerProfile = await gives(200, account, null, { cookie: winnerCookie });
  assert.deepEqual(winnerProfile.player, { id: 2, name: 'Bo' });
  assert.equal(winnerProfile.administrator, undefined);
  await gives(409, profile, { ...instant, playerId: 1 }, { cookie: winnerCookie });
  assert.ok((await gives(200, roster, null, { admin: true })).recentClaims.some(r=>r.id===2&&r.method==='trusted'));
  await gives(200, roster, { action: 'unlink', playerId: 2, linkedAt: await linkedAt(2) }, { admin: true });
  assert.equal((await gives(200, account, null, { cookie: winnerCookie })).player, null);
  await gives(401, roster, { action: 'set-registration', trusted: false }, { cookie: ava });
  await gives(200, roster, { action: 'set-registration', trusted: false }, { admin: true });
  assert.equal((await gives(200, account, null, { cookie: ava })).trustedRegistration, false);
  await gives(409, profile, instant, { cookie: ava });
  await gives(401, profile, create);
  await gives(403, profile, create, { cookie: wrong, origin: 'https://other.example' });
  await gives(409, profile, { ...create, name: ' aVA ' }, { cookie: wrong });
  await gives(409, profile, { ...request, playerId: 4 }, { cookie: wrong });
  await gives(200, profile, request, { cookie: wrong });
  const pending = (await gives(200, account, null, { cookie: wrong })).pending;
  assert.equal(pending.name, 'Ava');
  assert.match(pending.code, /^[A-F0-9]{8}$/);
  assert.notEqual(pending.code.toLowerCase(), pending.id.slice(0, 8));
  assert.equal((await gives(200, account, null, { cookie: wrong })).pending.code, pending.code);
  assert.equal((await gives(200, account)).pending, undefined);
  assert.equal((await gives(200, account, null, { cookie: ava })).pending, null);
  await gives(409, profile, create, { cookie: wrong });
  await gives(200, profile, { action: 'cancel', id: pending.id }, { cookie: wrong });
  await gives(200, profile, request, { cookie: wrong });
  const review = (await gives(200, roster, null, { admin: true })).requests[0];
  assert.equal(review.id, (await gives(200, account, null, { cookie: wrong })).pending.id);
  assert.equal(review.name, 'Ava');
  assert.equal(review.email, undefined);
  assert.equal(review.code, undefined);
  const newPending = (await gives(200, account, null, { cookie: wrong })).pending;
  assert.notEqual(newPending.code, pending.code);
  await gives(409, roster, { action: 'approve', requestId: newPending.id, playerId: 1, code: pending.code }, { admin: true });
  await gives(400, roster, { action: 'approve', requestId: newPending.id, playerId: 1, email: 'other@example.net' }, { admin: true });
  await gives(401, roster, null, { cookie: wrong });
  const deny = { action: 'deny', requestId: review.id, playerId: 1 };
  await gives(401, roster, deny, { cookie: wrong });
  await gives(200, roster, deny, { admin: true });
  await gives(200, profile, request, { cookie: ava });
  await gives(200, profile, request, { cookie: wrong });
  const avaPending = (await gives(200, account, null, { cookie: ava })).pending;
  const wrongPending = (await gives(200, account, null, { cookie: wrong })).pending;
  assert.notEqual(avaPending.code, wrongPending.code);
  const approve = { action: 'approve', requestId: avaPending.id, playerId: 1,
    code: avaPending.code.slice(0,4).toLowerCase() + '-' + avaPending.code.slice(4).toLowerCase() };
  await gives(409, roster, { ...approve, code: wrongPending.code }, { admin: true });
  await gives(401, roster, approve, { cookie: ava });
  await gives(409, roster, { ...approve, playerId: 2 }, { admin: true });
  await gives(200, roster, approve, { admin: true });
  await gives(409, roster, approve, { admin: true });
  assert.equal((await gives(200, account, null, { cookie: ava })).player.id, 1);
  assert.equal((await gives(200, '/api/data')).players.find(p => p.id === 1).nameLocked, 1);
  assert.equal((await gives(200, '/api/data')).players.find(p => p.id === 2).nameLocked, 0);
  await gives(401, profile, { action: 'rename', name: 'Guest' });
  await gives(403, profile, { action: 'rename', name: 'Bystander' }, { cookie: wrong });
  await gives(403, '/api/players/rename', { id: 1, name: 'Avaa' });
  await gives(403, '/api/players/rename', { id: 1, name: 'Avaa' }, { cookie: wrong });
  await gives(409, profile, { action: 'rename', name: 'Bo' }, { cookie: ava });
  await gives(400, profile, { action: 'rename', name: ' ' }, { cookie: ava });
  // Even a forged ID only edits the linked owner's stable player ID.
  const ownerRename = await gives(200, profile, { action: 'rename', id: 2, name: 'Ava Champion' }, { cookie: ava });
  assert.deepEqual(ownerRename.player, { id: 1, name: 'Ava Champion' });
  assert.equal(sqlite.prepare('SELECT name FROM players WHERE id=2').get().name, 'Bo');
  assert.equal(sqlite.prepare('SELECT name FROM game_players WHERE player_id=1').get().name, 'Ava Champion');
  const originalAppearance = { avatar: 'initials', font: 'dink', color: 'mint', photo: null };
  assert.deepEqual((await gives(200, account, null, { cookie: ava })).appearance, originalAppearance);
  sqlite.exec(readFileSync(join(__dirname, '../migrations/0005_player_profile_styles.sql'), 'utf8'));
  sqlite.exec(readFileSync(join(__dirname, '../migrations/0005_player_profile_styles.sql'), 'utf8'));
  sqlite.exec(readFileSync(join(__dirname, '../migrations/0006_player_profile_style_options.sql'), 'utf8'));
  sqlite.exec(readFileSync(join(__dirname, '../migrations/0006_player_profile_style_options.sql'), 'utf8'));
  sqlite.exec(readFileSync(join(__dirname, '../migrations/0007_player_profile_photo_sharing.sql'), 'utf8'));
  sqlite.exec(readFileSync(join(__dirname, '../migrations/0007_player_profile_photo_sharing.sql'), 'utf8'));
  const image = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7Pj4+JS5ESUM8SDc9Pjv/2wBDAQoLCw4NDhwQEBw7KCIoOzs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozv/wAARCAAIAAgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDLooorE+QP/9k=';
  const rectangle = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7Pj4+JS5ESUM8SDc9Pjv/2wBDAQoLCw4NDhwQEBw7KCIoOzs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozv/wAARCAAEAAgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDLooorE+QP/9k=';
  const legacy = { avatar: 'photo', font: 'sport', color: 'blue', photo: image };
  sqlite.prepare('INSERT INTO player_profile_styles(workos_user_id,player_id,avatar,font,color,photo,updated_at) VALUES(?,?,?,?,?,?,?)')
    .run('user_ava', 1, legacy.avatar, legacy.font, legacy.color, legacy.photo, Date.now());
  assert.deepEqual((await gives(200, account, null, { cookie: ava })).appearance, legacy);
  const style = { avatar: 'photo', font: 'classic', color: 'garnet', photo: image };
  const update = { action: 'update', name: 'Ava Champion', appearance: style };
  await gives(401, profile, update);
  await gives(403, profile, update, { cookie: wrong });
  await gives(403, profile, update, { cookie: ava, origin: 'https://other.example' });
  await gives(400, profile, { ...update, appearance: { ...style, font: 'unknown' } }, { cookie: ava });
  await gives(400, profile, { ...update, appearance: { ...style, photo: 'data:image/svg+xml;base64,PHN2Zz4=' } }, { cookie: ava });
  await gives(400, profile, { ...update, appearance: { ...style, photo: rectangle } }, { cookie: ava });
  await gives(400, profile, { ...update, appearance: { ...style, photo: 'data:image/jpeg;base64,' + 'A'.repeat(80000) } }, { cookie: ava });
  await gives(413, profile, { ...update, appearance: { ...style, photo: 'A'.repeat(100000) } }, { cookie: ava });
  await gives(409, profile, { ...update, name: 'Bo' }, { cookie: ava });
  assert.deepEqual((await gives(200, account, null, { cookie: ava })).appearance, legacy);
  const savedStyle = await gives(200, profile, { ...update, id: 2 }, { cookie: ava });
  assert.deepEqual(savedStyle.player, { id: 1, name: 'Ava Champion' });
  assert.deepEqual(savedStyle.appearance, style);
  assert.equal(sqlite.prepare('SELECT 1 FROM player_profile_styles WHERE workos_user_id=?').get('user_ava'), undefined);
  assert.deepEqual((await gives(200, account, null, { cookie: ava })).appearance, style);
  assert.equal((await gives(200, account)).appearance, undefined);
  assert.equal((await gives(200, account, null, { admin: true })).appearance, undefined);
  assert.equal((await gives(200, account, null, { cookie: wrong })).appearance, undefined);
  const sharedRoster = await gives(200, '/api/data');
  assert.deepEqual(sharedRoster.players.find(p => p.id === 1).appearance, { avatar: 'initials', font: 'classic', color: 'garnet' });
  assert.ok(!JSON.stringify(sharedRoster).includes(image));
  assert.ok(!JSON.stringify(sharedRoster).includes('user_ava'));
  assert.equal((await req('/api/player-avatar?player=1')).status, 404);
  // A legacy/private photo never becomes public by upgrading. Sharing is an
  // explicit owner choice, with a separately requested image and no roster bytes.
  await gives(200, profile, { ...update, appearance: { ...style, sharePhoto: true } }, { cookie: ava });
  const shared = (await gives(200, '/api/data')).players.find(p => p.id === 1).appearance;
  assert.equal(shared.avatar, 'photo');
  assert.ok(Number.isSafeInteger(shared.photoRevision));
  assert.equal(shared.photo, undefined);
  assert.equal((await gives(200, account, null, { cookie: ava })).appearance.sharePhoto, true);
  const art = await req('/api/player-avatar?player=1');
  assert.equal(art.status, 200);
  assert.equal(art.headers.get('content-type'), 'image/jpeg');
  assert.equal(art.headers.get('cache-control'), 'no-store');
  assert.equal(Buffer.from(await art.arrayBuffer()).toString('base64'), image.split(',')[1]);
  assert.equal((await req('/api/player-avatar?player=2')).status, 404);
  // Animated uploads use the existing bounded storage, retain both frames,
  // and obey the same owner consent and deletion rules as ordinary photos.
  const { GIFEncoder } = await import('../public/vendor/avatar-gif-codecs.js');
  const { inspectGif, gifURL } = await import('../public/avatar-gif.js');
  const animation = GIFEncoder(), palette = [[255,0,0],[0,255,0]];
  animation.writeFrame(new Uint8Array(64),8,8,{palette,delay:200,colorDepth:2});
  animation.writeFrame(new Uint8Array(64).fill(1),8,8,{delay:200,colorDepth:2});
  animation.finish();
  const gif = gifURL(animation.bytes());
  const animationStyle = {...style,photo:gif};
  const malformed = animation.bytes(); malformed[6] = 0xff; malformed[7] = 0xff;
  await gives(400,profile,{...update,appearance:{...animationStyle,photo:gifURL(malformed)}},{cookie:ava});
  await gives(400,profile,{...update,appearance:{...animationStyle,photo:gifURL(animation.bytes().subarray(0,-1))}},{cookie:ava});
  await gives(200,profile,{...update,appearance:animationStyle},{cookie:ava});
  assert.equal((await gives(200,account,null,{cookie:ava})).appearance.photo,gif);
  assert.equal((await req('/api/player-avatar?player=1')).status,404);
  assert.equal((await req('/api/player-avatar?player=1&still=1')).status,404);
  await gives(200,profile,{...update,appearance:{...animationStyle,sharePhoto:true}},{cookie:ava});
  assert.ok(!JSON.stringify(await gives(200,'/api/data')).includes(gif));
  const moving = await req('/api/player-avatar?player=1'), still = await req('/api/player-avatar?player=1&still=1');
  assert.equal(moving.headers.get('content-type'),'image/gif');
  assert.equal(still.headers.get('content-type'),'image/gif');
  assert.equal(inspectGif(new Uint8Array(await moving.arrayBuffer()),{avatar:true}).frames,2);
  assert.equal(inspectGif(new Uint8Array(await still.arrayBuffer()),{avatar:true}).frames,1);
  // Deletion is owner-only, immediate, and scoped to the saved photo. A
  // forged target cannot touch another account, and public access is revoked.
  await gives(401, profile, { action: 'delete-photo' });
  await gives(403, profile, { action: 'delete-photo', id: 1 }, { cookie: wrong });
  await gives(403, profile, { action: 'delete-photo' }, { cookie: ava, origin: 'https://other.example' });
  sqlite.prepare('INSERT INTO player_profile_styles(workos_user_id,player_id,avatar,font,color,photo,updated_at) VALUES(?,?,?,?,?,?,?)')
    .run('user_ava', 1, legacy.avatar, legacy.font, legacy.color, legacy.photo, Date.now());
  const deletedPhoto = await gives(200, profile, { action: 'delete-photo', id: 2 }, { cookie: ava });
  assert.deepEqual(deletedPhoto.player, { id: 1, name: 'Ava Champion' });
  assert.deepEqual(deletedPhoto.appearance, { avatar: 'initials', font: 'classic', color: 'garnet', photo: null });
  for (const table of ['player_profile_styles', 'player_profile_styles_v2']) {
    assert.equal(sqlite.prepare('SELECT photo FROM ' + table + ' WHERE workos_user_id=?').get('user_ava').photo, null);
  }
  assert.equal(sqlite.prepare('SELECT 1 FROM player_profile_photo_sharing WHERE workos_user_id=?').get('user_ava'), undefined);
  assert.equal((await req('/api/player-avatar?player=1')).status, 404);
  assert.deepEqual((await gives(200, profile, { action: 'delete-photo' }, { cookie: ava })).appearance, deletedPhoto.appearance);
  await gives(200, profile, update, { cookie: ava });
  assert.equal((await req('/api/player-avatar?player=1')).status, 404);
  assert.equal((await gives(200, '/api/data')).players.find(p => p.id === 1).appearance.avatar, 'initials');
  assert.ok(!JSON.stringify(await gives(200, roster, null, { admin: true })).includes(image));
  assert.ok(!JSON.stringify(sqlite.prepare('SELECT * FROM audit').all()).includes(image));
  const otherSession = await login('user_ava', 'AVA@example.net');
  assert.deepEqual((await gives(200, account, null, { cookie: otherSession })).appearance, style);
  // New palette storage extends (rather than recreates) the v2 schema.
  const accentMigration = readFileSync(join(__dirname, '../migrations/0012_profile_accent_colors.sql'), 'utf8');
  sqlite.exec(accentMigration);sqlite.exec(accentMigration);
  const accents = {teal:'mint',indigo:'plum',orange:'gold',lime:'mint',rose:'coral'};
  await gives(400, profile, {...update,appearance:{...style,color:'unlisted'}},{cookie:ava});
  await gives(403, profile, {...update,appearance:{...style,color:'rose'}},{cookie:wrong});
  for(const [color,fallback] of Object.entries(accents)){
    const appearance={...style,color,sharePhoto:true};
    await gives(200,profile,{...update,appearance},{cookie:ava});
    assert.deepEqual((await gives(200,account,null,{cookie:otherSession})).appearance,appearance);
    const publicStyle=(await gives(200,'/api/data')).players.find(p=>p.id===1).appearance;
    assert.equal(publicStyle.color,color);assert.equal(publicStyle.avatar,'photo');assert.equal(publicStyle.photo,undefined);
    assert.equal(sqlite.prepare('SELECT color FROM player_profile_styles_v2 WHERE workos_user_id=?').get('user_ava').color,fallback);
    assert.equal(sqlite.prepare('SELECT color FROM player_profile_accent_colors WHERE workos_user_id=?').get('user_ava').color,color);
  }
  const deletedWithAccent=await gives(200,profile,{action:'delete-photo'},{cookie:ava});
  assert.equal(deletedWithAccent.appearance.color,'rose');
  assert.equal(deletedWithAccent.appearance.photo,null);
  assert.equal((await req('/api/player-avatar?player=1')).status,404);
  await gives(200,profile,update,{cookie:ava});
  assert.equal(sqlite.prepare('SELECT color FROM player_profile_accent_colors WHERE workos_user_id=?').get('user_ava'),undefined);
  assert.deepEqual((await gives(200,account,null,{cookie:ava})).appearance,style);
  const withoutPhoto = { avatar: 'ball', font: 'sport', color: 'blue', photo: null };
  const combined = await gives(200, profile, { action: 'update', name: 'Ava Ace', appearance: withoutPhoto }, { cookie: ava });
  assert.equal(combined.player.name, 'Ava Ace');
  assert.deepEqual(combined.appearance, withoutPhoto);
  assert.equal(sqlite.prepare('SELECT photo FROM player_profile_styles_v2 WHERE workos_user_id=?').get('user_ava').photo, null);
  assert.deepEqual((await gives(200, '/api/data')).players.find(p => p.id === 1).appearance, { avatar: 'ball', font: 'sport', color: 'blue' });
  await gives(200, profile, update, { cookie: ava });
  const renamedReport = await gives(200, '/api/league/report?player=1');
  assert.equal(renamedReport.name, 'Ava Champion');
  assert.deepEqual(renamedReport.history, leagueBefore.history);
  assert.deepEqual({ ...renamedReport.player, name: leagueBefore.player.name }, leagueBefore.player);
  // Stable ID and game/rating values survive renaming; restore the display name
  // before the original complete output comparison at the end of the test.
  assert.equal((await gives(200, '/api/data')).games.find(g=>g.id===game.id).winner, 'a');
  assert.equal((await gives(200, account, null, { cookie: ava })).player.name, 'Ava Champion');
  await gives(200, '/api/admin/player/rename', { id: 1, name: 'Ava' }, { admin: true });
  assert.equal((await gives(200, account, null, { cookie: wrong })).pending, null);
  await gives(409, profile, request, { cookie: wrong });
  const made = await gives(200, profile, create, { cookie: wrong });
  assert.deepEqual((await gives(200, account, null, { cookie: wrong })).player, made.player);
  assert.deepEqual((await gives(200, account, null, { cookie: wrong })).appearance, originalAppearance);
  const newRoster = await gives(200, '/api/data');
  const newPlayer = newRoster.players.find(p => p.id === made.player.id);
  assert.equal(newPlayer.name, 'New player');
  assert.equal(Boolean(newPlayer.nameLocked), true);
  assert.equal(newRoster.games.some(g => [...g.a, ...g.b].some(p => p.id === made.player.id)), false);
  assert.equal((await gives(200, '/api/league/report?player=' + made.player.id)).player, null);
  await gives(409, profile, { ...create, name: 'Second' }, { cookie: wrong });
  assert.equal(sqlite.prepare("SELECT count(*) n FROM players WHERE name_key='second'").get().n, 0);

  // Account-based administrator capability is granted only by a password
  // administrator, follows the exact authenticated account link across devices,
  // and is checked against the database on each protected request.
  const grant = { action: 'grant-admin', playerId: 1, linkedAt: await linkedAt(1) };
  await gives(401, roster, grant, { cookie: ava });
  await gives(403, roster, grant, { admin: true, origin: 'https://other.example' });
  await gives(409, roster, { action:'grant-admin', playerId: 2 }, { admin: true });
  await gives(409, roster, { ...grant, linkedAt: grant.linkedAt - 1 }, { admin: true });
  await gives(409, roster, { action: 'grant-admin', playerId: 1 }, { admin: true });
  await gives(200, roster, grant, { admin: true });
  await gives(409, roster, grant, { admin: true });
  assert.equal((await gives(200, account, null, { cookie: ava })).administrator, true);
  assert.equal((await gives(200, account, null, { cookie: otherSession })).administrator, true);
  const welcome = account + '/admin-welcome';
  assert.deepEqual(await gives(200,welcome,null,{admin:true}),{administrator:false,grant:null});
  assert.deepEqual(await gives(200,welcome,null,{cookie:wrong}),{administrator:false,grant:null});
  const firstWelcome = await gives(200,welcome,null,{cookie:ava});
  assert.equal(firstWelcome.administrator,true);
  assert.match(firstWelcome.grant,/^[a-f0-9]{64}$/);
  assert.deepEqual(await gives(200,welcome,null,{cookie:otherSession}),firstWelcome);
  await gives(401,welcome,{grant:firstWelcome.grant},{admin:true});
  await gives(403,welcome,{grant:firstWelcome.grant},{cookie:wrong});
  await gives(403,welcome,{grant:firstWelcome.grant},{cookie:ava,origin:'https://other.example'});
  await gives(200,welcome,{grant:firstWelcome.grant},{cookie:ava});
  await gives(200,welcome,{grant:firstWelcome.grant},{cookie:otherSession});
  assert.equal(sqlite.prepare("SELECT count(*) n FROM audit WHERE action='admin-welcome-dismissed'").get().n,1);
  assert.deepEqual(await gives(200,welcome,null,{cookie:otherSession}),{administrator:true,grant:null});
  await gives(200,roster,{...grant,action:'revoke-admin'},{admin:true});
  assert.deepEqual(await gives(200,welcome,null,{cookie:ava}),{administrator:false,grant:null});
  await gives(403,welcome,{grant:firstWelcome.grant},{cookie:ava});
  await gives(200,roster,grant,{admin:true});
  const secondWelcome = await gives(200,welcome,null,{cookie:otherSession});
  assert.ok(secondWelcome.grant && secondWelcome.grant!==firstWelcome.grant);
  await gives(409,welcome,{grant:firstWelcome.grant},{cookie:ava});
  assert.deepEqual(await gives(200,welcome,null,{cookie:otherSession}),secondWelcome);
  await gives(200,welcome,{grant:secondWelcome.grant},{cookie:otherSession});
  assert.deepEqual(await gives(200,welcome,null,{cookie:ava}),{administrator:true,grant:null});
  assert.equal(sqlite.prepare("SELECT count(*) n FROM audit WHERE action='admin-welcome-dismissed'").get().n,2);

  const flags = await gives(200, '/api/data', null, { cookie: ava });
  assert.equal(flags.admin,true); assert.equal(flags.playerAdmin,true); assert.equal(flags.passwordAdmin,false);
  assert.equal((await gives(200, '/api/data')).admin,false);
  assert.equal((await gives(200, roster, null, { cookie: ava })).canManageAdmins,false);
  assert.equal((await gives(200, roster, null, { admin: true })).canManageAdmins,true);
  await gives(200, '/api/admin/audit', null, { cookie: ava });
  await gives(200, '/api/admin/tickets', null, { cookie: ava });
  await gives(200, '/api/admin/player/rename', { id:2, name:'Bo' }, { cookie: ava });
  // A role cannot grant another role or revoke/erase a protected administrator.
  await gives(403, roster, { action:'grant-admin', playerId:made.player.id }, { cookie:ava });
  const newGrant = { action:'grant-admin', playerId:made.player.id, linkedAt:await linkedAt(made.player.id) };
  await gives(200, roster, newGrant, { admin:true });
  await gives(403, roster, { ...newGrant, action:'unlink' }, { cookie:ava });
  await gives(403, '/api/admin/player/delete', { id:made.player.id }, { cookie:ava });
  await gives(403, roster, { action:'revoke-admin', playerId:made.player.id }, { cookie:ava });
  await gives(409, roster, { ...newGrant, action:'revoke-admin', linkedAt: newGrant.linkedAt-1 }, { admin:true });
  await gives(200, roster, { ...newGrant, action:'revoke-admin' }, { admin:true });
  await gives(401, '/api/admin/audit', null, { cookie:wrong });
  await gives(200, roster, { action:'set-registration', trusted:true }, { cookie:ava });
  assert.equal((await gives(200, roster, null, { cookie:ava })).trustedRegistration,true);

  const exit = await req(account + '/sign-out', {}, { cookie: ava });
  assert.equal(exit.status, 200);
  assert.match(exit.headers.getSetCookie()[0], /Max-Age=0/);
  const logout = new URL((await exit.json()).next);
  assert.equal(logout.origin + logout.pathname, 'https://api.workos.com/user_management/sessions/logout');
  assert.equal(logout.searchParams.get('session_id'), 'session_synthetic');
  assert.equal(logout.searchParams.get('return_to'), origin + '/');
  assert.equal((await gives(200, account, null, { cookie: ava })).signedIn, false);
  await gives(401, '/api/admin/audit', null, { cookie:ava });
  assert.equal((await gives(200, '/api/data', null, { cookie:otherSession })).playerAdmin,true);
  await gives(401, profile, { action: 'rename', name: 'After logout' }, { cookie: ava });
  assert.doesNotMatch(JSON.stringify(sqlite.prepare('SELECT * FROM player_account_sessions').all()), /do-not-store-this|other@example/);
  assert.deepEqual(await gives(200, '/api/league/report?player=1'), leagueBefore);
  assert.equal((await gives(200, '/api/data')).games.find(g => g.id === game.id).winner, 'a');
  // No stale styles or administrator grants from an unlinked account may survive.
  await gives(200, roster, { action: 'unlink', playerId: 1, linkedAt: await linkedAt(1) }, { admin: true });
  assert.equal(sqlite.prepare('SELECT 1 FROM player_account_admins WHERE player_id=1').get(), undefined);
  await gives(401, '/api/admin/audit', null, { cookie:otherSession });
  assert.equal((await gives(200, '/api/data')).players.find(p => p.id === 1).appearance, undefined);
  assert.equal((await req('/api/player-avatar?player=1')).status, 404);
  await t.test('stale and simultaneous unlink confirmations cannot revoke replacement consent or privileges', async sub => {
    const fixed = Date.now();
    sub.mock.method(Date, 'now', () => fixed);
    await gives(200, profile, { ...instant, playerId: 1 }, { cookie: otherSession });
    const prior = { action: 'unlink', playerId: 1, linkedAt: await linkedAt(1) };
    await gives(200, roster, prior, { admin: true });
    const replacement = { cookie: await login('user_next', 'next@example.net') };
    await gives(200, profile, { ...instant, playerId: 1 }, replacement);
    const share = { ...update, name: 'Ava', appearance: { ...animationStyle, sharePhoto: true } };
    await gives(200, profile, share, replacement);
    const current = { action: 'unlink', playerId: 1, linkedAt: await linkedAt(1) };
    await gives(200, roster, { ...current, action: 'grant-admin' }, { admin: true });
    assert.notEqual(current.linkedAt, prior.linkedAt);
    for (const stamp of [prior.linkedAt, undefined, null, String(current.linkedAt), grant.linkedAt]) {
      const conflict = await gives(409, roster, { ...current, linkedAt: stamp }, { admin: true });
      assert.equal(conflict.code, 'LINK_CHANGED');
      await gives(200, '/api/admin/audit', null, replacement);
      assert.equal((await req('/api/player-avatar?player=1')).status, 200);
    }
    const replies = await Promise.all([1,2].map(() => req(roster, current, { admin: true })));
    assert.deepEqual(replies.map(r => r.status).sort(), [200,409]);
    await gives(401, '/api/admin/audit', null, replacement);
    assert.equal((await req('/api/player-avatar?player=1')).status, 404);
    assert.equal(sqlite.prepare('SELECT 1 FROM player_profile_photo_sharing WHERE player_id=1').get(), undefined);
  });

  await t.test('deleting a linked admin frees the account and restores only the roster history', async sub => {
    const owner = { cookie: otherSession };
    await gives(200, profile, { ...instant, playerId: 1 }, owner);
    await gives(200, profile, { ...update, name: 'Ava', appearance: { ...animationStyle, sharePhoto: true } }, owner);
    await gives(200, roster, { ...grant, linkedAt: await linkedAt(1) }, { admin: true });
    const remove = '/api/admin/player/delete';
    await gives(403, remove, { id: 1 }, owner);
    assert.equal((await req('/api/player-avatar?player=1')).status, 200);
    sqlite.exec(`CREATE TRIGGER abort_cleanup BEFORE DELETE ON player_account_links
      BEGIN SELECT RAISE(ABORT, 'simulated failure'); END;`);
    const log = sub.mock.method(console, 'error', () => {});
    const failed = await req(remove, { id: 1 }, { admin: true });
    log.mock.restore();
    assert.match(log.mock.calls[0].arguments[0].message, /simulated failure/);
    assert.equal(failed.status, 500);
    sqlite.exec('DROP TRIGGER abort_cleanup');
    await gives(200, '/api/admin/audit', null, owner);
    assert.equal((await req('/api/player-avatar?player=1')).status, 200);
    await gives(200, remove, { id: 1 }, { admin: true });
    await gives(401, '/api/admin/audit', null, owner);
    for (const table of ['player_account_links','player_requests','player_account_admins','player_profile_photo_sharing']) {
      assert.equal(sqlite.prepare('SELECT 1 FROM ' + table + ' WHERE player_id=1').get(), undefined, table);
    }
    assert.equal((await req('/api/player-avatar?player=1')).status, 404);
    const fresh = await gives(200, profile, { ...create, name: 'Replacement' }, owner);
    assert.notEqual(fresh.player.id, 1);
    assert.equal((await gives(200, '/api/players', { name: 'Ava' })).player.id, 1);
    assert.equal(await linkedAt(1), null);
    assert.equal((await req('/api/player-avatar?player=1&still=1')).status, 404);
    assert.deepEqual(await gives(200, '/api/league/report?player=1'), leagueBefore);
    await gives(200, remove, { id: fresh.player.id }, { admin: true });
    await gives(200, profile, { ...instant, playerId: 1 }, owner);
    await gives(401, '/api/admin/audit', null, owner);
    assert.equal((await req('/api/player-avatar?player=1')).status, 404);
    // Simulate a record deleted by the old Worker with an active link and consent.
    await gives(200, profile, { ...update, name: 'Ava', appearance: { ...animationStyle, sharePhoto: true } }, owner);
    sqlite.exec('UPDATE players SET deleted_at=1 WHERE id=1');
    await gives(200, '/api/players', { name: 'Ava' });
    assert.equal((await gives(200, account, null, owner)).player, null);
    assert.equal((await req('/api/player-avatar?player=1')).status, 404);
  });

  await t.test('deleting a reserved player cancels requests and invitations across guest restoration', async () => {
    await gives(200, roster, { action: 'set-registration', trusted: false }, { admin: true });
    await gives(200, profile, request, { cookie: otherSession });
    const reserved = await makeInvite(1);
    await gives(200, '/api/admin/player/delete', { id: 1 }, { admin: true });
    assert.equal((await gives(200, account, null, { cookie: otherSession })).pending, null);
    await gives(200, '/api/players', { name: 'Ava' });
    await gives(404, account + '/claim', { token: reserved, confirm: true }, { cookie: otherSession });
  });

});

test('default avatar IDs are allowlisted and do not retain uploaded photos', async () => {
  const { validateAppearance } = await import('../src/profile-style.js');
  const need = (ok, message) => { if (!ok) throw new Error(message); };
  const sample = { avatar: 'preset:club-mascot', font: 'classic', color: 'garnet', photo: 'not stored' };
  assert.throws(() => validateAppearance(sample, need), /supported/);
  const catalog = new Set(['club-mascot']);
  assert.deepEqual(validateAppearance(sample, need, catalog), { ...sample, photo: null });
  for (const avatar of ['preset:../secret','preset:https://evil.example/image','preset:unknown','https://evil.example/image']) {
    assert.throws(() => validateAppearance({ ...sample, avatar }, need, catalog), /supported/);
  }
});

test('the illustrated-avatar catalog contains unique valid IDs and all required local art and posters', () => {
  const { existsSync, statSync } = require('node:fs');
  const folder = join(__dirname, '../public/images/avatars');
  const catalog = JSON.parse(readFileSync(join(folder, 'catalog.json'), 'utf8'));
  assert.ok(Array.isArray(catalog));
  const seen = new Set();
  for (const item of catalog) {
    assert.match(item.id, /^[a-z0-9][a-z0-9-]{0,39}$/);
    assert.equal(seen.has(item.id), false);
    seen.add(item.id);
    assert.ok(typeof item.label === 'string' && item.label.trim() && item.label.length <= 40);
    assert.ok(item.format === undefined || ['gif', 'webp'].includes(item.format));
    const animated = item.animated === true || item.format === 'gif';
    const paths = [item.id + '.' + (item.format || 'webp')];
    if (animated) paths.push(item.id + '-still.webp');
    for (const name of paths) {
      const asset = join(folder, name);
      assert.ok(existsSync(asset) && statSync(asset).size > 0, 'Missing avatar artwork: ' + name);
    }
  }
});
