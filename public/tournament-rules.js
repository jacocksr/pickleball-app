(function (root) {
  'use strict';

  function pairPlayers(ids, random) {
    var shuffled = ids.slice(), pairs = [];
    random = random || Math.random;
    for (var i = shuffled.length - 1; i > 0; i--) {
      var j = Math.floor(random() * (i + 1));
      var tmp = shuffled[i];
      shuffled[i] = shuffled[j];
      shuffled[j] = tmp;
    }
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

  function scorePair(a, b) {
    if (!/^\d{1,2}$/.test(a) || !/^\d{1,2}$/.test(b) || Number(a) === Number(b)) return null;
    return [Number(a), Number(b)];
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

  var rules = { pairPlayers: pairPlayers, schedule: schedule, scorePair: scorePair, standings: standings };
  if (typeof module !== 'undefined' && module.exports) module.exports = rules;
  else root.DinkTournamentRules = rules;
})(typeof window === 'undefined' ? null : window);
