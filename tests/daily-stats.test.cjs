const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

process.env.TZ = 'America/New_York';
const script = readFileSync(join(__dirname, '../public/store.js'), 'utf8');
const local = (day, hour = 0) => new Date(2026, 10, day, hour).getTime();

test('daily stats compose with type and source across local midnight and DST', () => {
  const players = ['Ava', 'Bo', 'Cam', 'Drew', 'Em'].map((name, i) => ({ id: i + 1, name }));
  const game = (id, ts, type, winner = 'a') => ({
    id, ts, type, winner, score_a: winner === 'a' ? 11 : 7, score_b: winner === 'a' ? 7 : 11,
    a: type === 'singles' ? [players[0]] : players.slice(0, 2),
    b: type === 'singles' ? [players[2]] : players.slice(2, 4)
  });
  const error = (ts, player) => ({ ts, player_id: player.id, name: player.name, type: 'net' });
  const data = {
    players,
    games: [
      game('before', local(1) - 1, 'singles'),
      game('start', local(1), 'singles', 'b'),
      game('late', local(2) - 1, 'doubles'),
      game('after', local(2), 'singles')
    ],
    tournamentGames: [{ ...game('event', local(1, 15), 'doubles'), source: 'tournament' }],
    errors: [error(local(1) - 1, players[0]), error(local(1), players[0]),
      error(local(2) - 1, players[4]), error(local(2), players[0])]
  };
  const window = { crypto: require('node:crypto').webcrypto };
  vm.runInNewContext(script, { window, localStorage: { getItem: () => JSON.stringify(data) } });
  const p = window.PB.store, day = p.statsRange('2026-11-01');
  assert.equal(day.start, local(1));
  assert.equal(day.end, local(2));
  assert.equal(day.end - day.start, 25 * 3600000);
  assert.equal(p.statsRange('2026-03-08').end - p.statsRange('2026-03-08').start, 23 * 3600000);
  assert.equal(p.statsRange(''), null);
  assert.equal(p.statsRange('2026-02-30'), null);
  assert.equal(p.statsRange('2026-11-02', '2026-11-01'), null);
  const range = p.statsRange('2026-11-01', '2026-11-02');
  assert.equal(range.last, local(2));
  assert.equal(range.end, local(3));
  assert.equal(range.end - range.start, 49 * 3600000);
  assert.equal(p.statsRange('2026-11-01', '2026-11-01').end, day.end);
  assert.deepEqual(Array.from(p.statsGames('all', 'all', range), g => g.id), ['start', 'late', 'after', 'event']);
  assert.equal(p.statsErrors('all', range).length, 3);
  assert.equal(p.statsGames('all', 'all').length, 5);
  assert.deepEqual(Array.from(p.statsGames('all', 'all', day), g => g.id), ['start', 'late', 'event']);
  assert.equal(p.statsGames('singles', 'pickup', day).length, 1);
  assert.equal(p.statsGames('singles', 'tournament', day).length, 0);
  assert.equal(p.statsGames('doubles', 'tournament', day).length, 1);
  assert.equal(p.statsGames('all', 'all', p.statsRange('2026-11-03')).length, 0);
  const row = p.stats('all', 'all', day).find(r => r.id === 1);
  assert.deepEqual([row.w, row.l, row.streak, row.e], [2, 1, 2, 1]);
  assert.equal(p.stats('all', 'all', day).find(r => r.id === 5).e, 1);
  assert.equal(p.stats('doubles', 'tournament', day).find(r => r.id === 1).e, 0);
  const detail = p.playerStats(1, 'all', 'all', day);
  assert.deepEqual([detail.g, detail.w, detail.l, detail.pf, detail.pa, detail.recent.length, detail.e], [3, 2, 1, 29, 25, 3, 1]);
  assert.equal(p.statsErrors('all', day).length, 2);
  assert.equal(p.playerStats(1).g, 4); // Players tab remains all-time pickup.
});
