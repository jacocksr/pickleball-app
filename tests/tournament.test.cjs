const { test } = require('node:test');
const assert = require('node:assert/strict');
const { pairPlayers, schedule, knockout, doubleKnockout, isRoundAvailable, champion, redrawKnockout, matchFeeds, matchLabel, resumeRound, syncBracket, winnerOf, scoreFor, standings } = require('../public/tournament-rules.js');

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

test('double elimination works for all supported team and court counts, with and without a reset', () => {
  for (let count = 2; count <= 16; count++) {
    for (let courts = 1; courts <= 12; courts++) {
      for (const reset of [false, true]) {
        const rounds = doubleKnockout(count, courts, () => .4);
        const losses = Array(count).fill(0);
        let matches = 0, champion;
        assert.equal(isRoundAvailable(rounds.at(-1)), false);
        for (const round of rounds) {
          if (!isRoundAvailable(round)) continue;
          const teams = new Set(), slots = new Set();
          for (const m of round.matches) {
            if (m.bye) {
              assert.notEqual(winnerOf(m), null);
              assert.equal(m.court, null);
              continue;
            }
            for (const team of [m.a, m.b]) {
              assert.ok(Number.isInteger(team) && !teams.has(team));
              teams.add(team);
            }
            assert.ok(m.court >= 1 && m.court <= courts);
            assert.ok(!slots.has(m.wave + ':' + m.court));
            slots.add(m.wave + ':' + m.court);
            if (round.type === 'grand') assert.deepEqual([losses[m.a], losses[m.b]], [0, 1]);
            else if (round.type === 'lower' || round.type === 'reset') assert.deepEqual([losses[m.a], losses[m.b]], [1, 1]);
            else assert.deepEqual([losses[m.a], losses[m.b]], [0, 0]);
            const bWins = round.type === 'grand' ? reset : (++matches + courts) % 3 === 0;
            if (round.type === 'grand') matches++;
            m.score = scoreFor(bWins ? 'b' : 'a', 10);
            losses[bWins ? m.a : m.b]++;
            champion = winnerOf(m);
          }
          assert.equal(syncBracket(rounds), 0);
        }
        assert.equal(isRoundAvailable(rounds.at(-1)), reset);
        assert.equal(matches, count * 2 - (reset ? 1 : 2));
        assert.deepEqual(losses.filter((_, i) => i !== champion), Array(count - 1).fill(2));
        assert.equal(losses[champion], reset ? 1 : 0);
      }
    }
  }
  assert.deepEqual(doubleKnockout(1, 1), []);
  assert.deepEqual(doubleKnockout(2, 0), []);
});

test('editing a double-elimination result repairs both feeds without rewriting unrelated scores', () => {
  const rounds = doubleKnockout(8, 2, () => 0);
  for (const round of rounds) {
    for (const m of round.matches) m.score = scoreFor(round.type === 'grand' ? 'b' : 'a', 9);
    syncBracket(rounds);
  }
  const opening = rounds[0].matches[0];
  opening.score = scoreFor('a', 13);
  assert.equal(syncBracket(rounds), 0);
  opening.score = scoreFor('b', 13);
  assert.ok(syncBracket(rounds) >= 4);
  assert.equal(rounds[1].matches[0].a, opening.a);
  assert.equal(rounds[2].matches[0].a, opening.b);
  assert.equal(rounds[1].matches[0].score, null);
  assert.equal(rounds[2].matches[0].score, null);
  assert.deepEqual(rounds[1].matches[1].score, [11, 9]);
  assert.deepEqual(rounds[2].matches[1].score, [11, 9]);
  assert.equal(rounds.at(-1).matches[0].score, null);
  assert.equal(isRoundAvailable(rounds.at(-1)), false);
});

test('a grand-final edit can remove a completed reset without affecting other games', () => {
  const rounds = doubleKnockout(2, 1, () => 0);
  const [opening, grand, rematch] = rounds.map(r => r.matches[0]);
  opening.score = scoreFor('a', 4);
  syncBracket(rounds);
  grand.score = scoreFor('b', 6);
  syncBracket(rounds);
  rematch.score = scoreFor('b', 7);
  assert.equal(syncBracket(rounds), 0);
  grand.score = scoreFor('a', 8);
  assert.equal(syncBracket(rounds), 1);
  assert.equal(isRoundAvailable(rounds.at(-1)), false);
  assert.equal(rematch.score, null);
  assert.deepEqual(opening.score, [11, 4]);
  assert.equal(winnerOf(grand), winnerOf(opening));
});

test('a champion is only crowned after all required scores, including a double-elimination rematch', () => {
  const rounds = doubleKnockout(2, 1, () => 0);
  const [opening, grand, rematch] = rounds.map(r => r.matches[0]);
  opening.score = scoreFor('a', 6);
  syncBracket(rounds);
  assert.equal(champion(2, rounds, 'knockout'), null);
  grand.score = scoreFor('a', 3);
  syncBracket(rounds);
  assert.equal(champion(2, rounds, 'knockout'), grand.a);
  grand.score = scoreFor('b', 3);
  syncBracket(rounds);
  assert.equal(champion(2, rounds, 'knockout'), null);
  rematch.score = scoreFor('b', 6);
  assert.equal(champion(2, rounds, 'knockout'), rematch.b);
});

test('round robin crowns the sole top-ranked team and does not break exact ties', () => {
  const rounds = schedule(3, 1);
  const byPair = new Map([[0, 1], [1, 2], [2, 0]]);
  assert.equal(champion(3, rounds, 'round-robin'), null);
  for (const r of rounds) {
    const m = r.matches[0];
    m.score = scoreFor(byPair.get(m.a) === m.b ? 'a' : 'b', 9);
  }
  assert.equal(champion(3, rounds, 'round-robin'), null);
  const m = rounds.find(r => r.matches[0].a === 0 && r.matches[0].b === 1).matches[0];
  m.score = scoreFor('a', 6);
  assert.equal(champion(3, rounds, 'round-robin'), 0);
});

test('redrawing keeps entrants, byes and court slots, guarantees a different draw, and refuses scored brackets', () => {
  for (const double of [false, true]) {
    for (let count = 2; count <= 16; count++) {
      const old = (double ? doubleKnockout : knockout)(count, 2, () => 0);
      const fresh = redrawKnockout(count, 2, double, old, () => 0);
      const slots = draw => draw[0].matches.flatMap(m => [m.a, m.b]);
      assert.notDeepEqual(slots(fresh), slots(old));
      assert.deepEqual(slots(fresh).filter(x => x !== null).sort((a, b) => a - b), Array.from({length:count}, (_, i) => i));
      const shape = draw => draw.map(r => r.matches.map(m => [m.bye, m.court, m.wave]));
      assert.deepEqual(shape(fresh), shape(old));
      fresh[0].matches.find(m => !m.bye).score = scoreFor('a', 0);
      assert.equal(redrawKnockout(count, 2, double, fresh, () => 0), null);
    }
  }
});

test('each bracket feed points back to a uniquely numbered real match', () => {
  for (const draw of [knockout, doubleKnockout]) {
    for (let count = 2; count <= 16; count++) {
      const rounds = draw(count, 2, () => .4);
      const labels = new Set();
      rounds.forEach((r, ri) => r.matches.forEach((m, mi) => {
        const id = matchLabel(rounds, ri, mi);
        assert.ok(!labels.has(id));
        labels.add(id);
        for (const [source, match, side] of matchFeeds(rounds, ri, mi)) {
          assert.ok(source < ri && rounds[source].matches[match]);
          assert.ok(side === 'w' || side === 'l');
          assert.ok(side !== 'l' || !rounds[source].matches[match].bye);
        }
      }));
    }
  }
});

test('resume finds the next playable round and the conditional finals rematch', () => {
  const rr = schedule(6, 2);
  rr.slice(0, 3).forEach(r => r.matches.forEach(m => { m.score = scoreFor('a', 5); }));
  assert.equal(resumeRound(rr), 3);
  rr.slice(3).forEach(r => r.matches.forEach(m => { m.score = scoreFor('a', 5); }));
  assert.equal(resumeRound(rr), 4);
  const de = doubleKnockout(2, 1, () => .5);
  assert.equal(resumeRound(de), 0);
  de[0].matches[0].score = scoreFor('a', 5); syncBracket(de);
  assert.equal(resumeRound(de), 1);
  de[1].matches[0].score = scoreFor('b', 5); syncBracket(de);
  assert.equal(resumeRound(de), 2);
  de[2].matches[0].score = scoreFor('b', 5); syncBracket(de);
  assert.equal(resumeRound(de), 2);
});
