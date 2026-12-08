(function (root) {
  'use strict';

  function shuffle(ids, random) {
    var shuffled = ids.slice();
    random = random || Math.random;
    for (var i = shuffled.length - 1; i > 0; i--) {
      var j = Math.floor(random() * (i + 1));
      var tmp = shuffled[i];
      shuffled[i] = shuffled[j];
      shuffled[j] = tmp;
    }
    return shuffled;
  }

  function pairPlayers(ids, random) {
    var shuffled = shuffle(ids, random), pairs = [];
    for (var k = 0; k + 1 < shuffled.length; k += 2) pairs.push(shuffled.slice(k, k + 2));
    return { pairs: pairs, leftover: shuffled.length % 2 ? shuffled[shuffled.length - 1] : null };
  }

  // Circle method: every team meets each other exactly once; a null slot is a bye.
  function schedule(count, courts) {
    if (!Number.isInteger(count) || count < 2 || !Number.isInteger(courts) || courts < 1) return [];
    var order = [], rounds = [];
    for (var i = 0; i < count; i++) order.push(i);
    if (count % 2) order.push(null);
    for (var r = 0; r < order.length - 1; r++) {
      var matches = [], bye = null;
      for (var k = 0; k < order.length / 2; k++) {
        var a = order[k], b = order[order.length - 1 - k];
        if (a === null || b === null) { bye = a === null ? b : a; continue; }
        matches.push({ a: a, b: b, court: matches.length % courts + 1, wave: Math.floor(matches.length / courts) + 1, score: null });
      }
      rounds.push({ matches: matches, bye: bye });
      order.splice(1, 0, order.pop());
    }
    return rounds;
  }

  var MAX_LOSING_SCORE = 40;
  function winnerPoints(low) { return low < 10 ? 11 : low + 2; }
  function scoreFor(winner, low) {
    if ((winner !== 'a' && winner !== 'b') || !Number.isInteger(low) || low < 0 || low > MAX_LOSING_SCORE) return null;
    var high = winnerPoints(low);
    return winner === 'a' ? [high, low] : [low, high];
  }

  // Seed into the next power-of-two bracket. Spread the opening byes so nobody
  // advances past the first round without beating a team.
  function knockout(count, courts, random) {
    if (!Number.isInteger(count) || count < 2 || !Number.isInteger(courts) || courts < 1) return [];
    var teams = [], size = 2, positions = [1, 2], rounds = [];
    for (var i = 0; i < count; i++) teams.push(i);
    teams = shuffle(teams, random);
    while (size < count) {
      size *= 2;
      var expanded = [];
      positions.forEach(function (seed) { expanded.push(seed, size + 1 - seed); });
      positions = expanded;
    }
    for (var total = size / 2; total >= 1; total /= 2) {
      var first = !rounds.length, matches = [], assigned = 0;
      for (var m = 0; m < total; m++) {
        var a = first && positions[m * 2] <= count ? teams[positions[m * 2] - 1] : null;
        var b = first && positions[m * 2 + 1] <= count ? teams[positions[m * 2 + 1] - 1] : null;
        var bye = first && (a === null || b === null);
        matches.push({ a: a, b: b, bye: bye, from: first ? null : [m * 2, m * 2 + 1],
          court: bye ? null : assigned % courts + 1, wave: bye ? null : Math.floor(assigned / courts) + 1, score: null });
        if (!bye) assigned++;
      }
      rounds.push({ matches: matches, bye: null });
    }
    syncBracket(rounds);
    return rounds;
  }

  function winnerOf(match) {
    if (match.bye) return match.a === null ? match.b : match.a;
    if (!match.score || match.a === null || match.b === null) return null;
    return match.score[0] > match.score[1] ? match.a : match.b;
  }

  // Replacing an entrant invalidates the old match score, but leaves unrelated
  // results and edits that don't change the advancing team intact.
  function syncBracket(rounds) {
    var cleared = 0;
    for (var r = 1; r < rounds.length; r++) {
      var prev = rounds[r - 1].matches;
      rounds[r].matches.forEach(function (m) {
        var a = winnerOf(prev[m.from[0]]), b = winnerOf(prev[m.from[1]]);
        if (m.score && (m.a !== a || m.b !== b)) { m.score = null; cleared++; }
        m.a = a;
        m.b = b;
      });
    }
    return cleared;
  }

  function standings(count, rounds) {
    var rows = [];
    for (var i = 0; i < count; i++) rows.push({ team: i, wins: 0, losses: 0, diff: 0 });
    rounds.forEach(function (round) {
      round.matches.forEach(function (match) {
        if (!match.score) return;
        var a = rows[match.a], b = rows[match.b], margin = match.score[0] - match.score[1];
        a.diff += margin;
        b.diff -= margin;
        if (margin > 0) { a.wins++; b.losses++; }
        else { b.wins++; a.losses++; }
      });
    });
    rows.sort(function (a, b) { return b.wins - a.wins || b.diff - a.diff || a.team - b.team; });
    rows.forEach(function (row, i) {
      var prev = rows[i - 1];
      row.rank = prev && row.wins === prev.wins && row.diff === prev.diff ? prev.rank : i + 1;
    });
    return rows;
  }

  var rules = { pairPlayers: pairPlayers, schedule: schedule, knockout: knockout, syncBracket: syncBracket,
    winnerOf: winnerOf, scoreFor: scoreFor, winnerPoints: winnerPoints, MAX_LOSING_SCORE: MAX_LOSING_SCORE, standings: standings };
  if (typeof module !== 'undefined' && module.exports) module.exports = rules;
  else root.DinkTournamentRules = rules;
})(typeof window === 'undefined' ? null : window);
