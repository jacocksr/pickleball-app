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

test('league only rates approved, valid doubles; public results replay edits and exclude removals', async () => {
  const sqlite = new DatabaseSync(':memory:');
  const { default: worker } = await import('../src/worker.js');
  const env = { DB: d1(sqlite), ADMIN_PASSWORD: 'test-only' }, origin = 'https://dink.example';
  const admin = '/api/admin/league';
  const date = Date.now() - 7 * 86400000, day = admin + '?start=' + (date - 600000) + '&end=' + (date + 600000);
  let token;
  async function req(path, body, signedIn = true) {
    const headers = { Origin: origin, 'Content-Type': 'application/json', 'X-Client-Token': '1'.repeat(48) };
    if (signedIn && token) headers.Authorization = 'Bearer ' + token;
    const r = await worker.fetch(new Request(origin + path, body ? { method: 'POST', headers, body: JSON.stringify(body) } : { headers }), env);
    return [r.status, await r.json()];
  }

  assert.deepEqual(await req('/api/league', null, false), [200, { ratedGames: 0, rows: [] }]);
  assert.equal((await req(day, null, false))[0], 401);
  assert.equal((await req(admin, { include: true, games: [] }, false))[0], 401);
  token = (await req('/api/admin/login', { password: env.ADMIN_PASSWORD }))[1].token;
  for (const name of ['Ava', 'Bo', 'Cam', 'Drew']) assert.equal((await req('/api/players', { name }))[0], 200);
  const report = path => '/api/league/report?player=' + path;
  const reportFor = async id => (await req(report(id), null, false))[1];
  assert.equal((await req(report('1.0'), null, false))[0], 400);
  assert.equal((await req(report('999'), null, false))[0], 404);
  assert.deepEqual(await reportFor(1), { name: 'Ava', startingElo: 1000, player: null, history: [] });
  const base = { id: 'rated-test-123', a: [1, 2], b: [3, 4], winner: 'a' };
  const scored = { ...base, score_a: 11, score_b: 7 };
  for (const g of [
    { ...base, id: 'unscored-test' },
    { ...scored, id: 'singles-test', a: [1], b: [3] },
    scored
  ]) assert.equal((await req('/api/games', g, false))[0], 200);
  sqlite.prepare('UPDATE games SET ts=?').run(date);
  const history = async (signedIn = true) => (await req('/api/data', null, signedIn))[1].games;
  const historyGame = async () => (await history()).find(g => g.id === scored.id);
  const game = await historyGame();
  assert.equal(game.canRate, true);
  assert.equal(game.rated, false);
  assert.ok((await history()).filter(g => g.id !== scored.id).every(g => !g.canRate && !g.rated));
  assert.ok((await history(false)).every(g => !('revision' in g) && !('canRate' in g) && !('rated' in g)));
  const review = (await req(day))[1].games;
  assert.equal(review.length, 1);
  assert.equal(review[0].id, game.id);
  assert.equal(review[0].revision, game.revision);
  const approval = { include: true, games: [{ id: game.id, revision: game.revision }] };
  assert.equal((await req(admin, approval, false))[0], 401);
  assert.equal((await req(admin, { include: true, games: [approval.games[0], { id: 'singles-test', revision: game.revision }] }))[0], 409);
  assert.equal((await req('/api/league'))[1].ratedGames, 0);
  assert.equal((await req(admin, approval))[0], 200);
  assert.equal((await req(admin, approval))[0], 409);
  const ratings = async () => (await req('/api/league', null, false))[1];
  const elo = async () => (await ratings()).rows.find(p => p.id === 1).elo;
  assert.equal((await ratings()).ratedGames, 1);
  assert.equal(await elo(), 1012);
  assert.deepEqual((await ratings()).rows.map(p => p.elo), [1012, 1012, 988, 988]);
  assert.equal((await historyGame()).rated, true);
  const ava = await reportFor(1);
  assert.deepEqual(ava.player, (await ratings()).rows.find(p => p.id === 1));
  assert.deepEqual(ava.history, [{ ts: date, won: true, scored: 11, conceded: 7, elo: 1012, change: 12 }]);
  assert.deepEqual((await reportFor(4)).history, [{ ts: date, won: false, scored: 7, conceded: 11, elo: 988, change: -12 }]);
  assert.ok((await ratings()).rows.every(p => p.provisional && p.games === 1));
  assert.equal((await req('/api/data', null, false))[1].canEdit, null);
  assert.equal((await req('/api/games/update', { id: game.id, winner: 'b' }, false))[0], 403);
  assert.equal((await req('/api/games/delete', { id: game.id }, false))[0], 403);
  assert.equal((await req('/api/games/update', { id: game.id, winner: 'b' }))[0], 200);
  assert.equal(await elo(), 988);
  assert.equal((await reportFor(1)).history[0].won, false);
  assert.equal((await reportFor(1)).history[0].change, -12);
  const revised = await historyGame();
  assert.equal((await req(admin, { ...approval, include: false }))[0], 409);
  assert.equal((await req(admin, { include: false, games: [{ id: revised.id, revision: revised.revision }] }))[0], 200);
  assert.equal((await ratings()).ratedGames, 0);
  assert.equal((await historyGame()).rated, false);
  assert.deepEqual((await reportFor(1)).history, []);
  assert.equal((await req(admin, { include: true, games: [{ id: revised.id, revision: revised.revision }] }))[0], 200);
  assert.equal(await elo(), 988);
  assert.equal((await req('/api/games/delete', { id: game.id }))[0], 200);
  assert.equal((await ratings()).ratedGames, 0);
  assert.equal((await req('/api/games', scored, false))[0], 200);
  assert.equal((await ratings()).ratedGames, 0);
  assert.equal((await req('/api/admin/audit'))[1].rows.filter(r => r.action === 'league-approve').length, 2);
  sqlite.close();
});

test('rating is deterministic, ignores score margin, and requires three play dates and partners', async () => {
  const { leagueStandings } = await import('../src/league.js');
  const names = new Map(Array.from({ length: 6 }, (_, i) => [i + 1, 'Player ' + (i + 1)]));
  const base = Date.parse('2026-12-07T19:00:00Z');
  const sides = [[2, 3, 4], [3, 4, 5], [4, 2, 6]];
  const games = Array.from({ length: 12 }, (_, i) => {
    const [partner, x, y] = sides[i % 3];
    return {
      id: String(i).padStart(3, '0'), ts: base + 86400000 * Math.floor(i / 4),
      a: [{ id: 1 }, { id: partner }], b: [{ id: x }, { id: y }], winner: 'a', score_a: 11, score_b: 0
    };
  });
  const full = leagueStandings(games, names);
  assert.deepEqual(leagueStandings(games.map(g => ({ ...g, score_b: 9 })).reverse(), names), full);
  const top = full.rows[0];
  const report = leagueStandings(games.slice().reverse(), names, 1);
  assert.deepEqual(report.player, top);
  assert.deepEqual(report.history.map(g => g.ts), games.map(g => g.ts));
  assert.equal(report.history[11].elo, top.elo);
  assert.equal(report.history.reduce((elo, g) => elo + g.change, report.startingElo), top.elo);
  assert.equal(top.id, 1);
  assert.equal(top.provisional, false);
  assert.equal(top.elo > 1000, true);
  assert.deepEqual([top.wins, top.losses, top.games, top.sessions, top.partners], [12, 0, 12, 3, 3]);
  assert.equal(leagueStandings(games.slice(0, 9), names).rows[0].provisional, true);
  assert.equal(leagueStandings(games.map(g => ({ ...g, ts: base })), names).rows[0].provisional, true);
});
