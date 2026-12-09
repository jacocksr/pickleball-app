const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

function d1(sqlite) {
  return {
    prepare(sql) {
      function stmt(args) {
        return {
          bind: (...next) => stmt(next),
          all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
          first: async () => sqlite.prepare(sql).get(...args) || null,
          run: async () => ({ meta: sqlite.prepare(sql).run(...args) })
        };
      }
      return stmt([]);
    },
    async batch(queries) {
      sqlite.exec('BEGIN');
      try {
        const out = [];
        for (const q of queries) out.push(await q.all());
        sqlite.exec('COMMIT');
        return out;
      } catch (e) {
        sqlite.exec('ROLLBACK');
        throw e;
      }
    }
  };
}

test('D1 migration, shared reads, ownership, replay, and atomic bracket corrections', async () => {
  const sqlite = new DatabaseSync(':memory:');
  const { default: worker } = await import('../src/worker.js');
  const env = { DB: d1(sqlite), ADMIN_PASSWORD: 'local-test-only' }, origin = 'https://dink.example';
  let auth;
  const owner = '1'.repeat(48), spectator = '2'.repeat(48);
  async function req(path, body, token = owner, admin = true) {
    const headers = { Origin: origin, 'Content-Type': 'application/json', 'X-Client-Token': token };
    if (admin && auth) headers.Authorization = 'Bearer ' + auth;
    const r = await worker.fetch(new Request(origin + path, body ? { method: 'POST', headers, body: JSON.stringify(body) } : { headers }), env);
    return [r.status, await r.json()];
  }

  assert.equal((await req('/api/data'))[1].tournamentAvailable, false);
  for (const name of ['Ava', 'Bo', 'Cam', 'Drew', 'Em', 'Finn']) assert.equal((await req('/api/players', { name }))[0], 200);
  const path = '/api/tournaments/results', payload = {
    id: 'example-tournament-id', revision: 1, games: [
      { id: 'r0-m0', a: [1, 2], b: [3, 4], winner: 'a', score_a: 12, score_b: 10, ts: Date.now() - 1000 },
      { id: 'r1-m0', a: [1, 2], b: [5, 6], winner: 'a', score_a: 11, score_b: 6, ts: Date.now() }
    ]
  };
  const pickup = { id: 'pickup-test-id', a: [1], b: [3], winner: 'b' };
  const [pickupCode, pickupSaved] = await req('/api/games', pickup);
  assert.equal(pickupCode, 200);
  assert.equal((await req(path, payload))[0], 401);
  auth = (await req('/api/admin/login', { password: env.ADMIN_PASSWORD }))[1].token;
  assert.equal((await req(path, payload))[0], 503);
  const migration = readFileSync(join(__dirname, '../migrations/0002_tournament_results.sql'), 'utf8');
  sqlite.exec(migration);
  sqlite.exec(migration);
  assert.equal((await req('/api/data'))[1].tournamentAvailable, true);
  // An anonymous device token alone never grants tournament publication.
  assert.equal((await req(path, payload, spectator, false))[0], 401);
  assert.equal((await req(path, payload))[0], 200);
  assert.equal((await req(path, payload))[0], 200); // retry did not duplicate results
  const shared = (await req('/api/data', null, spectator))[1];
  assert.equal(shared.games.length, 1);
  assert.equal(shared.games[0].id, pickupSaved.game.id);
  assert.equal(shared.tournamentGames.length, 2);
  assert.ok(shared.tournamentGames.every(g => g.source === 'tournament' && g.type === 'doubles'));
  assert.equal(shared.tournamentGames[1].a[0].name, 'Ava');
  assert.equal((await req('/api/data'))[1].canEdit, pickup.id);

  const revised = { ...payload, revision: 2, games: [{ ...payload.games[0], winner: 'b', score_a: 7, score_b: 11 }] };
  assert.equal((await req(path, revised, owner, false))[0], 401); // ownership alone is not authorization
  assert.equal((await req(path, revised, spectator))[0], 403);
  assert.equal((await req(path, { ...revised, games: [{ ...revised.games[0], score_a: 10 }] }))[0], 400);
  assert.equal((await req('/api/data'))[1].tournamentGames.length, 2);
  assert.equal((await req(path, revised))[0], 200);
  const after = (await req('/api/data'))[1];
  assert.deepEqual(after.tournamentGames.map(g => [g.id, g.winner, g.score_a, g.score_b]), [
    ['example-tournament-id:r0-m0', 'b', 7, 11]
  ]);
  assert.equal((await req(path, payload))[0], 409); // in-flight old versions cannot replace newer ones
  assert.equal((await req(path, { ...revised, games: [{ ...revised.games[0], score_a: 5 }] }))[0], 409);
  assert.equal((await req('/api/data'))[1].games.length, 1);
  // The hourly budget is shared across devices, but existing events can still sync.
  for (let i = 0; i < 11; i++) {
    assert.equal((await req(path, { ...payload, id: 'budget-event-' + i }, String(i % 10).repeat(48)))[0], 200);
  }
  assert.equal((await req(path, { ...payload, id: 'budget-event-extra' }, spectator))[0], 429);
  assert.equal((await req(path, { ...revised, revision: 3 }))[0], 200);
  sqlite.close();
});

test('admin score corrections, removals and restores survive organizer sync and stay scoped to one contest', async () => {
  const sqlite = new DatabaseSync(':memory:');
  const { default: worker } = await import('../src/worker.js?admin');
  const env = { DB: d1(sqlite), ADMIN_PASSWORD: 'local-test-only' }, origin = 'https://dink.example';
  let authorization = '';
  async function req(path, body, admin = false) {
    const headers = { Origin: origin, 'Content-Type': 'application/json', 'X-Client-Token': 'a'.repeat(48) };
    if (admin) headers.Authorization = 'Bearer ' + authorization;
    const r = await worker.fetch(new Request(origin + path, body ? { method: 'POST', headers, body: JSON.stringify(body) } : { headers }), env);
    return { status: r.status, data: await r.json() };
  }
  await req('/api/data');
  sqlite.exec(readFileSync(join(__dirname, '../migrations/0002_tournament_results.sql'), 'utf8'));
  for (const name of ['Ava', 'Bo', 'Cam', 'Drew', 'Em', 'Finn']) await req('/api/players', { name });
  const adminPath = '/api/admin/tournaments/results', writePath = '/api/tournaments/results';
  const id = 'tournament-for-admin', ts = Date.now() - 1000;
  const match = { id: 'r0-m0', ts, a: [1, 2], b: [3, 4], winner: 'a', score_a: 11, score_b: 8 };
  const other = { id: 'r0-m1', ts: ts + 1, a: [3, 4], b: [5, 6], winner: 'a', score_a: 11, score_b: 9 };
  const owner = { id, revision: 1, games: [match, other] };
  assert.equal((await req(writePath, owner)).status, 401);
  assert.equal((await req(adminPath)).status, 401);
  assert.equal((await req(adminPath, { id, match: match.id, action: 'remove' })).status, 401);
  authorization = (await req('/api/admin/login', { password: env.ADMIN_PASSWORD })).data.token;
  assert.equal((await req(writePath, owner, true)).status, 200);
  const results = () => req(adminPath + '?id=' + id, null, true).then(r => r.data.games);
  const stats = () => req('/api/data').then(r => r.data.tournamentGames);
  const row = () => results().then(games => games[0]);
  const change = (r, action, scores = {}) => req(adminPath, {
    id, match: r.id, match_key: r.match_key, version: r.version, source_revision: r.source_revision, action, ...scores
  }, true);
  const initial = await row();
  assert.equal((await req(adminPath, null, true)).data.tournaments.length, 1);
  assert.equal((await change(initial, 'score', { score_a: 10, score_b: 11 })).status, 400);
  assert.equal((await change(initial, 'score', { score_a: 10, score_b: 12 })).status, 200);
  assert.equal((await change(initial, 'remove')).status, 409);
  assert.deepEqual((await stats()).map(g => [g.score_a, g.score_b]), [[11,9],[10,12]]);
  assert.equal((await change(await row(), 'remove')).status, 200);
  assert.equal((await row()).removed, true);
  assert.equal((await stats()).length, 1);
  const newer = { ...owner, revision: 2, games: [{ ...match, score_b: 7 }, other] };
  assert.equal((await req(writePath, newer, true)).status, 200);
  assert.equal((await stats()).length, 1);
  assert.equal((await change(await row(), 'restore')).status, 200);
  assert.deepEqual((await stats()).map(g => [g.score_a, g.score_b]), [[11,9],[10,12]]);
  const replacement = { ...owner, revision: 3, games: [{ ...match, ts: ts + 2, b: [5,6] }, other] };
  assert.equal((await req(writePath, replacement, true)).status, 200);
  assert.equal((await row()).version, 0);
  assert.deepEqual((await stats()).map(g => [g.score_a, g.score_b]), [[11,8],[11,9]]);
  const visibility = () => req(adminPath + '?id=' + id, null, true).then(r => r.data.visibility);
  const whole = (action, v, admin = true) => req(adminPath, {
    id, action, version: v.version, source_revision: v.source_revision
  }, admin);
  const visible = await visibility();
  assert.equal((await whole('remove-tournament', visible, false)).status, 401);
  assert.equal((await whole('remove-tournament', { ...visible, source_revision: 2 })).status, 409);
  // An individually removed game stays removed through a whole-tournament restore.
  assert.equal((await change(await row(), 'remove')).status, 200);
  assert.equal((await whole('remove-tournament', visible)).status, 200);
  assert.deepEqual(await stats(), []);
  assert.equal((await req(adminPath, null, true)).data.tournaments[0].removed, 1);
  assert.equal((await whole('restore-tournament', visible)).status, 409);
  assert.equal((await req(writePath, { ...replacement, revision: 4 }, true)).data.code, 'TOURNAMENT_REMOVED');
  const hidden = await visibility();
  assert.equal(hidden.removed, true);
  assert.equal((await whole('restore-tournament', hidden)).status, 200);
  assert.deepEqual((await stats()).map(g => [g.score_a,g.score_b]), [[11,9]]);
  assert.equal((await req(writePath, { ...replacement, revision: 4 }, true)).status, 200);
  assert.deepEqual(sqlite.prepare("SELECT action FROM audit WHERE action LIKE 'tournament-%' ORDER BY id").all().map(r => r.action),
    ['tournament-score','tournament-remove','tournament-restore','tournament-remove','tournament-remove-all','tournament-restore-all']);
  sqlite.close();
});
