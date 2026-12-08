const { test } = require('node:test');
const assert = require('node:assert/strict');
const { pairPlayers, schedule, scorePair, standings } = require('../public/tournament-rules.js');

test('solo pairing preserves inputs, avoids duplicate players and returns an odd leftover', () => {
  const ids = [1, 2, 3, 4, 5];
  const result = pairPlayers(ids, () => 0);
  assert.deepEqual(ids, [1, 2, 3, 4, 5]);
  assert.equal(result.pairs.length, 2);
  assert.deepEqual(result.pairs.flat().concat(result.leftover).sort(), ids);
  assert.deepEqual(pairPlayers([], () => 0), { pairs: [], leftover: null });
  assert.equal(pairPlayers([1, 2], () => 0).leftover, null);
});

test('all supported team and court counts schedule each pairing once, no double bookings', () => {
  for (let count = 2; count <= 16; count++) {
    for (let courts = 1; courts <= 12; courts++) {
      const rounds = schedule(count, courts);
      const matchups = new Set(), byes = new Set();
      assert.equal(rounds.length, count % 2 ? count : count - 1);
      for (const round of rounds) {
        const teams = new Set(), slots = new Set();
        if (round.bye !== null) {
          assert.ok(!byes.has(round.bye));
          byes.add(round.bye); teams.add(round.bye);
        }
        for (const { a, b, court, wave, score } of round.matches) {
          assert.ok(a !== b && !teams.has(a) && !teams.has(b));
          assert.ok(court >= 1 && court <= courts);
          assert.ok(!slots.has(wave + ':' + court));
          assert.equal(score, null);
          const key = [a, b].sort().join(':');
          assert.ok(!matchups.has(key));
          matchups.add(key); teams.add(a); teams.add(b); slots.add(wave + ':' + court);
        }
        assert.equal(teams.size, count);
      }
      assert.equal(matchups.size, count * (count - 1) / 2);
      assert.equal(byes.size, count % 2 ? count : 0);
    }
  }
  assert.deepEqual(schedule(1, 1), []);
  assert.deepEqual(schedule(2, 0), []);
});

test('scores reject ties, blanks and invalid numbers', () => {
  assert.deepEqual(scorePair('0', '11'), [0, 11]);
  for (const pair of [['11','11'], ['','11'], ['-1','11'], ['1.2','11'], ['100','11'], ['2e0','11']]) {
    assert.equal(scorePair(...pair), null);
  }
});

test('standings ignore unscored matches, recalculate edits and share exact ranks', () => {
  const rounds = schedule(3, 1);
  assert.deepEqual(standings(3, rounds).map(r => r.rank), [1, 1, 1]);
  const results = { '0:1': [11, 8], '0:2': [8, 11], '1:2': [11, 8] };
  rounds.forEach(round => round.matches.forEach(match => {
    const [a, b] = [match.a, match.b].sort();
    const score = results[a + ':' + b];
    match.score = match.a === a ? score : score.slice().reverse();
  }));
  assert.deepEqual(standings(3, rounds).map(r => [r.rank, r.wins, r.losses, r.diff]), [[1,1,1,0],[1,1,1,0],[1,1,1,0]]);
  const edited = rounds.find(r => r.matches.some(m => [m.a, m.b].includes(0) && [m.a, m.b].includes(1))).matches[0];
  edited.score = edited.a === 0 ? [11, 2] : [2, 11];
  assert.deepEqual(standings(3, rounds).map(r => [r.team, r.rank, r.diff]), [[0,1,6],[2,2,0],[1,3,-6]]);
});
