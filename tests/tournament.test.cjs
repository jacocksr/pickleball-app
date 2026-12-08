const { test } = require('node:test');
const assert = require('node:assert/strict');
const { pairPlayers, schedule, knockout, syncBracket, winnerOf, scoreFor, standings } = require('../public/tournament-rules.js');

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

test('winner-first scores match regular Play, including deuce', () => {
  assert.deepEqual(scoreFor('a', 0), [11, 0]);
  assert.deepEqual(scoreFor('b', 9), [9, 11]);
  assert.deepEqual(scoreFor('a', 10), [12, 10]);
  assert.deepEqual(scoreFor('b', 13), [13, 15]);
  assert.deepEqual(scoreFor('a', 40), [42, 40]);
  for (const low of [null, '', '5', -1, 1.2, 41]) assert.equal(scoreFor('a', low), null);
  assert.equal(scoreFor('none', 9), null);
});

test('each supported knockout size advances byes and winners without court conflicts', () => {
  for (let count = 2; count <= 16; count++) {
    for (let courts = 1; courts <= 12; courts++) {
      const rounds = knockout(count, courts, () => 0);
      const opening = rounds[0].matches;
      assert.equal(opening.filter(m => m.bye).length, 2 * opening.length - count);
      const seeds = opening.flatMap(m => [m.a, m.b]).filter(n => n !== null);
      assert.equal(new Set(seeds).size, count);
      let matches = 0;
      for (const round of rounds) {
        const slots = new Set();
        for (const m of round.matches) {
          if (m.bye) {
            assert.notEqual(winnerOf(m), null);
            assert.equal(m.court, null);
            continue;
          }
          assert.ok(Number.isInteger(m.a) && Number.isInteger(m.b));
          assert.notEqual(m.a, m.b);
          assert.ok(m.court >= 1 && m.court <= courts);
          assert.ok(!slots.has(m.wave + ':' + m.court));
          slots.add(m.wave + ':' + m.court);
          m.score = scoreFor('a', 9);
          matches++;
        }
        assert.equal(syncBracket(rounds), 0);
      }
      assert.equal(matches, count - 1);
      assert.ok(Number.isInteger(winnerOf(rounds.at(-1).matches[0])));
    }
  }
  assert.deepEqual(knockout(1, 1), []);
});

test('knockout score corrections invalidate only downstream matches with a changed entrant', () => {
  const rounds = knockout(8, 2, () => 0);
  rounds.forEach(r => {
    r.matches.forEach(m => { m.score = scoreFor('a', 9); });
    syncBracket(rounds);
  });
  const q1 = rounds[0].matches[0];
  q1.score = scoreFor('a', 13);
  assert.equal(syncBracket(rounds), 0);
  q1.score = scoreFor('b', 9);
  assert.equal(syncBracket(rounds), 2);
  assert.equal(rounds[1].matches[0].a, q1.b);
  assert.equal(rounds[1].matches[0].score, null);
  assert.deepEqual(rounds[1].matches[1].score, [11, 9]);
  assert.equal(rounds[2].matches[0].a, null);
  assert.equal(rounds[2].matches[0].score, null);
  assert.equal(winnerOf(rounds[2].matches[0]), null);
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
