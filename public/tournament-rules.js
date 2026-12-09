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

  // Side feeds reference the winner (w) or loser (l) of an earlier match.
  // A missing opening loser is a structural bye, not a result we're waiting for.
  function doubleKnockout(count, courts, random) {
    var upper = knockout(count, courts, random);
    if (!upper.length) return [];
    var rounds = [upper[0]], lowerNumber = 0;
    rounds[0].name = 'Winners bracket · Round 1';
    function stage(name, type) {
      return { name: name, type: type, matches: [], bye: null };
    }
    function add(round, a, b) {
      if (!a || !b) return a || b;
      var index = round.matches.length;
      round.matches.push({ a: null, b: null, feeds: [a, b], court: index % courts + 1,
        wave: Math.floor(index / courts) + 1, score: null });
      return [rounds.length, index, 'w'];
    }
    function finish(round) { if (round.matches.length) rounds.push(round); }
    function losers(feeds) {
      return feeds.map(function (feed) { return feed ? [feed[0], feed[1], 'l'] : null; });
    }
    function pair(feeds) {
      var round = stage('Second-chance bracket · Round ' + (lowerNumber + 1), 'lower'), next = [];
      for (var i = 0; i < feeds.length; i += 2) next.push(add(round, feeds[i], feeds[i + 1]));
      if (round.matches.length) lowerNumber++;
      finish(round);
      return next;
    }

    var winners = upper[0].matches.map(function (m, i) { return [0, i, 'w']; });
    var lower = losers(winners).map(function (feed, i) { return upper[0].matches[i].bye ? null : feed; });
    if (lower.length > 1) lower = pair(lower);
    for (var r = 1; r < upper.length; r++) {
      var top = stage(r === upper.length - 1 ? 'Winners bracket final' : 'Winners bracket · Round ' + (r + 1), 'upper');
      var next = [];
      for (var j = 0; j < winners.length; j += 2) next.push(add(top, winners[j], winners[j + 1]));
      finish(top);
      winners = next;

      var drops = losers(winners);
      var cross = stage(lower.length === 1 ? 'Second-chance bracket final' :
        'Second-chance bracket · Round ' + (lowerNumber + 1), 'lower');
      lower = lower.map(function (feed, i) {
        // Drop teams into the opposite half where possible to avoid instant rematches.
        return add(cross, feed, drops[lower.length > 1 ? i ^ (lower.length / 2) : i]);
      });
      if (cross.matches.length) lowerNumber++;
      finish(cross);
      if (lower.length > 1) lower = pair(lower);
    }
    var final = stage('Grand final', 'grand');
    var finalFeed = add(final, winners[0], lower[0]);
    finish(final);
    var reset = stage('Grand final rematch', 'reset');
    add(reset, losers([finalFeed])[0], finalFeed);
    finish(reset);
    syncBracket(rounds);
    return rounds;
  }

  function redrawKnockout(count, courts, double, previous, random) {
    if (!previous.length || previous.some(function (round) {
      return round.matches.some(function (match) { return match.score !== null; });
    })) return null;
    var draw = double ? doubleKnockout : knockout;
    function signature(round) {
      return round.matches.map(function (match) {
        return [match.a === null ? -1 : match.a, match.b === null ? -1 : match.b]
          .sort(function (a, b) { return a - b; }).join(':');
      }).join('|');
    }
    var before = signature(previous[0]), rounds;
    for (var attempt = 0; attempt < 6; attempt++) {
      rounds = draw(count, courts, random);
      if (!rounds.length) return null;
      if (signature(rounds[0]) !== before) return rounds;
    }
    // Guarantee a different draw even if the RNG repeats (or only two teams play).
    var a = rounds[0].matches[0], b = rounds[0].matches[1] || a;
    var sideA = a.a === null ? 'b' : 'a', sideB = b === a || b.a === null ? 'b' : 'a';
    if (a === b) {
      a.a = previous[0].matches[0].b;
      a.b = previous[0].matches[0].a;
    } else {
      var team = a[sideA]; a[sideA] = b[sideB]; b[sideB] = team;
    }
    syncBracket(rounds);
    return rounds;
  }

  function matchFeeds(rounds, r, m) {
    var match = rounds[r].matches[m];
    if (match.feeds) return match.feeds;
    return match.from ? match.from.map(function (index) { return [r - 1, index, 'w']; }) : [];
  }

  function matchLabel(rounds, r, m) {
    var number = m + 1;
    for (var i = 0; i < r; i++) number += rounds[i].matches.length;
    return 'M' + number;
  }

  function isRoundAvailable(round) {
    return round.type !== 'reset' || round.matches[0].a !== null;
  }

  function resumeRound(rounds) {
    var latest = 0;
    for (var i = 0; i < rounds.length; i++) {
      if (!isRoundAvailable(rounds[i])) continue;
      latest = i;
      if (rounds[i].matches.some(function (match) {
        return !match.bye && !match.score && match.a !== null && match.b !== null;
      })) return i;
    }
    return latest;
  }

  function winnerOf(match) {
    if (match.bye) return match.a === null ? match.b : match.a;
    if (!match.score || match.a === null || match.b === null) return null;
    return match.score[0] > match.score[1] ? match.a : match.b;
  }

  function resolveFeed(rounds, feed) {
    var match = rounds[feed[0]].matches[feed[1]], winner = winnerOf(match);
    if (feed[2] === 'w') return winner;
    if (winner === null || match.bye) return null;
    return winner === match.a ? match.b : match.a;
  }

  // Replacing an entrant invalidates the old match score, but leaves unrelated
  // results and edits that don't change the advancing team intact.
  function syncBracket(rounds) {
    var cleared = 0;
    for (var r = 1; r < rounds.length; r++) {
      var prev = rounds[r - 1].matches;
      rounds[r].matches.forEach(function (m) {
        var a = null, b = null;
        if (m.feeds) {
          // The rematch exists only if the second-chance finalist wins game one.
          var final = prev[0];
          if (rounds[r].type !== 'reset' || (final.score && winnerOf(final) === final.b)) {
            a = resolveFeed(rounds, m.feeds[0]); b = resolveFeed(rounds, m.feeds[1]);
          }
        } else {
          a = winnerOf(prev[m.from[0]]); b = winnerOf(prev[m.from[1]]);
        }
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

  // No winner before the last required score, or if round-robin leaders
  // still share first after the existing point-differential tiebreaker.
  function champion(count, rounds, format) {
    var played = rounds.filter(isRoundAvailable);
    if (!played.length || played.some(function (round) {
      return round.matches.some(function (match) { return !match.bye && !match.score; });
    })) return null;
    if (format === 'knockout') return winnerOf(played[played.length - 1].matches[0]);
    var rows = standings(count, played);
    return rows.length > 1 && rows[1].rank !== 1 ? rows[0].team : null;
  }

  var rules = { pairPlayers: pairPlayers, schedule: schedule, knockout: knockout, doubleKnockout: doubleKnockout,
    isRoundAvailable: isRoundAvailable, syncBracket: syncBracket, champion: champion,
    redrawKnockout: redrawKnockout, matchFeeds: matchFeeds, matchLabel: matchLabel, resumeRound: resumeRound,
    winnerOf: winnerOf, scoreFor: scoreFor, winnerPoints: winnerPoints, MAX_LOSING_SCORE: MAX_LOSING_SCORE, standings: standings };
  if (typeof module !== 'undefined' && module.exports) module.exports = rules;
  else root.DinkTournamentRules = rules;
})(typeof window === 'undefined' ? null : window);
