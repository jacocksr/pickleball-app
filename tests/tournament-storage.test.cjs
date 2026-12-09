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
  const env = { DB: d1(sqlite) }, origin = 'https://dink.example';
  const owner = '1'.repeat(48), spectator = '2'.repeat(48);
  async function req(path, body, token = owner) {
    const headers = { Origin: origin, 'Content-Type': 'application/json', 'X-Client-Token': token };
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
  assert.equal((await req(path, payload))[0], 503);
  const migration = readFileSync(join(__dirname, '../migrations/0002_tournament_results.sql'), 'utf8');
  sqlite.exec(migration);
  sqlite.exec(migration);
  assert.equal((await req('/api/data'))[1].tournamentAvailable, true);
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
  sqlite.close();
});
