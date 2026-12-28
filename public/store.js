(function () {
  'use strict';
  var KEY = 'pickleball-data-v3';
  var OLD = 'pickleball-data-v2';
  var MIN = 3;
  var MAX_COURTS = 12;
  var failing = false;
  var ERROR_TYPES = [
    { id: 'net', short: 'Net', label: 'Net Fault' },
    { id: 'out', short: 'Out', label: 'Out-of-Bounds Fault' },
    { id: 'two', short: '2-Bounce', label: 'Two-Bounce Rule Violation' },
    { id: 'other', short: 'Other', label: 'Other' }
  ];

  function rid(n) {
    var a = new Uint8Array(n), i;
    if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(a);
    else for (i = 0; i < n; i++) a[i] = Math.floor(Math.random() * 256);
    return Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  }

  function blankRotation() { return { singles: {}, lastSingles: [], lastPartners: {}, partners: {}, opponents: {}, lastOpponents: {} }; }

  function blank() {
    return { token: rid(24), here: {}, sits: {}, streak: {}, rank: {}, snap: null, rotation: blankRotation(), courts: 0, twoOne: false, ranked: false, round: null, players: [], games: [], tournamentGames: [], tournamentAvailable: false, errors: [], errorsOpen: true, admin: null, adminOn: false, passwordAdmin: false, playerAdmin: false, editId: null, windowMin: 120 };
  }

  function load() {
    var s = blank();
    try {
      var d = JSON.parse(localStorage.getItem(KEY));
      if (d && typeof d === 'object') {
        if (/^[0-9a-f]{32,64}$/.test(d.token || '')) s.token = d.token;
        s.here = d.here || {};
        s.sits = d.sits || {};
        s.streak = d.streak || {};
        s.rank = d.rank || {};
        s.snap = d.snap || null;
        if (d.rotation) {
          s.rotation.singles = d.rotation.singles || {};
          s.rotation.lastSingles = Array.isArray(d.rotation.lastSingles) ? d.rotation.lastSingles : [];
          s.rotation.lastPartners = d.rotation.lastPartners || {};
          s.rotation.partners = d.rotation.partners || {};
          s.rotation.opponents = d.rotation.opponents || {};
          s.rotation.lastOpponents = d.rotation.lastOpponents || {};
          // Upgrade a device from the old last-partner-only rotation.
          if (!d.rotation.partners) Object.keys(s.rotation.lastPartners).forEach(function (id) {
            s.rotation.partners[pairKey(id, s.rotation.lastPartners[id])] = 1;
          });
        }
        s.courts = d.courts >= 0 && d.courts <= MAX_COURTS ? Math.floor(d.courts) : 0;
        s.twoOne = !!d.twoOne;
        s.ranked = d.ranked === true;
        s.round = d.round || null;
        if (s.round && !s.round.waiting) s.round.waiting = s.round.sitting || [];
        if (s.round && !(s.round.courts >= 0)) s.round.courts = 0;
        s.players = Array.isArray(d.players) ? d.players : [];
        s.games = Array.isArray(d.games) ? d.games : [];
        s.tournamentGames = Array.isArray(d.tournamentGames) ? d.tournamentGames : [];
        s.tournamentAvailable = d.tournamentAvailable === true;
        s.errors = Array.isArray(d.errors) ? d.errors : [];
        s.admin = d.admin && d.admin.expires > Date.now() ? d.admin : null;
      }
    } catch (e) {}
    return s;
  }

  var S = load();
  applyHere();

  function save() {
    try {
      localStorage.setItem(KEY, JSON.stringify({ token: S.token, here: S.here, sits: S.sits, streak: S.streak, rank: S.rank, snap: S.snap, rotation: S.rotation, courts: S.courts, twoOne: S.twoOne, ranked: S.ranked, round: S.round, players: S.players, games: S.games, tournamentGames: S.tournamentGames, tournamentAvailable: S.tournamentAvailable, errors: S.errors, admin: S.admin }));
    } catch (e) {}
  }

  function applyHere() { S.players.forEach(function (p) { p.here = !!S.here[p.id]; }); }
  function byName(a, b) { return a.name.localeCompare(b.name); }
  function ids(list) { return list.map(function (p) { return p.id; }); }
  function fail(e) { return { ok: false, msg: e && e.message ? e.message : 'Something went wrong.' }; }
  function copy(o) { var r = {}; Object.keys(o || {}).forEach(function (k) { r[k] = o[k]; }); return r; }

  /* ---------- Server calls ---------- */
  function api(path, body) {
    var opts = { headers: { 'X-Client-Token': S.token }, cache: 'no-store' };
    if (S.admin) opts.headers.Authorization = 'Bearer ' + S.admin.token;
    if (body !== undefined) {
      opts.method = 'POST';
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    return fetch(path, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) {
          var e = new Error(j.error || 'Request failed (' + r.status + ').');
          e.code = j.code; e.status = r.status;
          throw e;
        }
        return j;
      });
    }).catch(function (e) {
      if (e && e.status) throw e;
      var n = new Error("Can't reach the server. Check your connection and try again.");
      n.network = true;
      throw n;
    });
  }

  function reconcile() {
    if (!S.round) return;
    var byId = {};
    S.games.forEach(function (g) { byId[g.id] = g; });
    S.round.matches.forEach(function (m) { m.winner = byId[m.id] ? byId[m.id].winner : null; });
  }

  function refresh() {
    return api('/api/data').then(function (d) {
      var live = {};
      S.players = d.players.map(function (p) { live[p.id] = 1; return { id: p.id, name: p.name, nameLocked: !!p.nameLocked, appearance: p.appearance || null, here: !!S.here[p.id] }; });
      Object.keys(S.here).forEach(function (k) { if (!live[k]) delete S.here[k]; });
      S.games = d.games;
      S.tournamentGames = Array.isArray(d.tournamentGames) ? d.tournamentGames : [];
      S.tournamentAvailable = d.tournamentAvailable === true;
      S.errors = d.errors || [];
      S.errorsOpen = d.errorsOpen !== false;
      S.editId = d.canEdit || null;
      S.windowMin = d.editWindowMinutes || 120;
      S.adminOn = !!d.admin;
      S.passwordAdmin = d.passwordAdmin === true || (d.passwordAdmin === undefined && !!S.admin && !!d.admin);
      S.playerAdmin = d.playerAdmin === true;
      if (S.admin && !S.passwordAdmin) S.admin = null;
      reconcile();
      save();
      failing = false;
      return { ok: true };
    }).catch(function (e) {
      var first = !failing;
      failing = true;
      return { ok: false, first: first, msg: e.message };
    });
  }

  function sig() {
    function gameKey(g) { return g.id + ':' + g.winner + ':' + g.score_a + '-' + g.score_b + ':' +
      g.a.concat(g.b).map(function (p) { return p.id + ':' + p.name; }).join(',') +
      ':' + g.revision + ':' + g.rated + ':' + g.canRate + ':' + (g.socialKey || ''); }
    return S.players.map(function (p) { return p.id + ':' + p.name + ':' + !!p.nameLocked + ':' + JSON.stringify(p.appearance || null); }).join(',') + '|' +
      S.games.map(gameKey).join('|') + '|' + S.tournamentGames.map(gameKey).join('|') + '|' +
      S.tournamentAvailable + '|' + S.errors.map(function (e) { return e.id + e.type; }).join(',') +
      '|' + S.adminOn + '|' + S.passwordAdmin + '|' + S.playerAdmin + '|' + S.editId;
  }

  function shareTournament(payload) {
    save();
    return api('/api/tournaments/results', payload);
  }

  /* ---------- Today's lineup (stays on this device) ---------- */
  function here() { return S.players.filter(function (p) { return p.here; }); }
  function away() { return S.players.filter(function (p) { return !p.here; }).sort(byName); }
  function setHere(id, val) {
    if (val) S.here[id] = true; else delete S.here[id];
    applyHere(); save();
    return { ok: true, msg: '' };
  }
  function clearWaits() { S.sits = {}; S.streak = {}; S.rank = {}; S.snap = null; S.rotation = blankRotation(); }
  /* Clearing the lineup also drops the shuffle on screen, so an old round can never be re-dealt later. */
  function clearToday() { S.here = {}; S.round = null; clearWaits(); applyHere(); save(); }
  function resetLocal() { S.here = {}; S.round = null; clearWaits(); applyHere(); save(); }

  function addPlayer(name) {
    name = String(name || '').trim().split(' ').filter(Boolean).join(' ');
    if (!name) return Promise.resolve({ ok: false, msg: 'Type a name first.' });
    var low = name.toLowerCase();
    var ex = S.players.filter(function (p) { return p.name.toLowerCase() === low; })[0];
    if (ex) {
      if (ex.here) return Promise.resolve({ ok: false, msg: ex.name + ' is already here.' });
      setHere(ex.id, true);
      return Promise.resolve({ ok: true, msg: 'Welcome back, ' + ex.name + '.' });
    }
    return api('/api/players', { name: name }).then(function (r) {
      var p = r.player;
      if (!S.players.some(function (x) { return x.id === p.id; })) S.players.push({ id: p.id, name: p.name, here: false });
      S.players.sort(byName);
      S.here[p.id] = true;
      applyHere(); save();
      return { ok: true, msg: 'Added ' + p.name + '.' };
    }).catch(fail);
  }

  function removePlayer(id) {
    return api('/api/admin/player/delete', { id: id }).then(function () { return refresh(); }).then(function () { return { ok: true }; }).catch(fail);
  }

  function renamePlayer(id, name) {
    return api('/api/players/rename', { id: id, name: name }).then(function () { return refresh(); }).then(function () { return { ok: true }; }).catch(fail);
  }

  /* ---------- Courts and shuffle ---------- */
  function shuffle(arr) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  function courts() { return S.courts; }
  function setCourts(n) {
    n = Math.round(Number(n));
    if (!(n >= 0)) n = 0;
    if (n > MAX_COURTS) n = MAX_COURTS;
    S.courts = n;
    save();
    return n;
  }

  /* The 2 vs 1 option. With 3, 7, 11... players the usual plan is doubles, one singles match and one person
     waiting. The option turns that singles match and the waiter into one 2 vs 1 match so everyone plays.
     It needs one more court than the doubles matches use, when courts are limited. */
  function canTwoOne(n, c) { return n % 4 === 3 && (!(c > 0) || c >= Math.floor(n / 4) + 1); }
  function ranked() { return S.ranked; }
  function setRanked(v) { S.ranked = !!v; save(); return S.ranked; }
  function twoOne() { return !!S.twoOne; }
  function setTwoOne(v) { S.twoOne = !!v; save(); return S.twoOne; }

  /* How many play, given the head count and the courts. 0 courts means no limit. */
  function plan(n, c, t) {
    if (t === undefined) t = S.twoOne;
    if (t && canTwoOne(n, c)) return { play: n, doubles: Math.floor(n / 4), singles: 0, twoOne: 1, waiting: 0 };
    var cap = c > 0 ? c * 4 : Infinity;
    var p = n > cap ? cap : n - (n % 2);
    return { play: p, doubles: Math.floor(p / 4), singles: p % 4 >= 2 ? 1 : 0, twoOne: 0, waiting: n - p };
  }

  /* Who plays first: longest wait in a row, then most waits today, then place in line, then luck. */
  function order(list) {
    var keyed = shuffle(list).map(function (p, i) { return { p: p, i: i }; });
    keyed.sort(function (a, b) {
      var sa = S.streak[a.p.id] || 0, sb = S.streak[b.p.id] || 0;
      if (sa !== sb) return sb - sa;
      var ta = S.sits[a.p.id] || 0, tb = S.sits[b.p.id] || 0;
      if (ta !== tb) return tb - ta;
      var ra = S.rank[a.p.id] == null ? Infinity : S.rank[a.p.id];
      var rb = S.rank[b.p.id] == null ? Infinity : S.rank[b.p.id];
      if (ra !== rb) return ra < rb ? -1 : 1;
      return a.i - b.i;
    });
    return keyed.map(function (k) { return k.p; });
  }

  // Use stable roster IDs, never display names (a profile can be renamed).
  function pairKey(a, b) { return JSON.stringify([String(a), String(b)].sort()); }
  function addPair(map, key) { map[key] = (map[key] || 0) + 1; }

  /* Count the actual final lineup when advancing, including manual swaps, singles
     and unscored games. Re-dealing only previews a different assignment. */
  function recordRotation(round) {
    if (!round) return;
    var rot = S.rotation;
    rot.lastSingles = [];
    rot.lastPartners = {};
    rot.lastOpponents = {};
    round.matches.forEach(function (m) {
      if (m.type === 'singles') {
        m.a.concat(m.b).forEach(function (p) {
          rot.singles[p.id] = (rot.singles[p.id] || 0) + 1;
          rot.lastSingles.push(p.id);
        });
      }
      [m.a, m.b].forEach(function (side) {
        if (side.length !== 2) return;
        rot.lastPartners[side[0].id] = side[1].id;
        rot.lastPartners[side[1].id] = side[0].id;
        addPair(rot.partners, pairKey(side[0].id, side[1].id));
      });
      m.a.forEach(function (a) {
        m.b.forEach(function (b) {
          var key = pairKey(a.id, b.id);
          addPair(rot.opponents, key);
          rot.lastOpponents[key] = true;
        });
      });
    });
  }

  function opponentCost(a, b) {
    var key = pairKey(a.id, b.id), rot = S.rotation, n = rot.opponents[key] || 0;
    return n + (n ? 2 : 0) + (rot.lastOpponents[key] ? 2 : 0);
  }

  function pickSingles(all, required) {
    var rot = S.rotation;
    // Preserve fair singles turns even if a more novel opponent is available.
    function priority(p) {
      return 2 * (rot.singles[p.id] || 0) + Number(rot.lastSingles.indexOf(p.id) !== -1);
    }
    var pool = shuffle(all).filter(function (p) { return p !== required; });
    pool.sort(function (a, b) { return priority(a) - priority(b); });
    var first = required || pool[0], second = null, best = Infinity;
    var cutoff = priority(pool[required ? 0 : 1]);
    // Among equally deserving singles players, favor the least familiar opponent.
    var firsts = required ? [required] : pool.filter(function (p) { return priority(p) === priority(first); });
    firsts.forEach(function (a) {
      pool.forEach(function (b) {
        if (a === b || priority(b) > cutoff) return;
        var cost = opponentCost(a, b);
        if (cost < best) { best = cost; first = a; second = b; }
      });
    });
    return [first, second];
  }

  /* Search complete court assignments, not just partners. The two role-specific
     histories reward new partners/opponents first, then the least-used pairings.
     An opponent is counted twice as often as a partner in normal doubles, so
     partner costs carry twice the base weight. Recent pairings cost extra.
     Ranked mode adds a soft team-average Elo gap penalty (not a rating update).
     Equal-cost choices remain random; exact search for small groups, bounded
     multi-start local improvement for larger groups keeps phone taps responsive. */
  function deal(playing, three, singles, ratings) {
    var pool = shuffle(playing.filter(function (p) { return singles.indexOf(p) === -1; }));
    var n = pool.length, rot = S.rotation, ranked = S.ranked;
    var partner = [], opponent = [], elo = [];
    pool.forEach(function (a) {
      elo.push(ratings && Number.isFinite(ratings[a.id]) ? ratings[a.id] : 1000);
      var pc = [], oc = [];
      pool.forEach(function (b) {
        var count = rot.partners[pairKey(a.id, b.id)] || 0;
        pc.push(2 * count + (count ? 4 : 0) + (String(rot.lastPartners[a.id]) === String(b.id) ? (ranked ? 10 : 10000) : 0));
        oc.push(opponentCost(a, b));
      });
      partner.push(pc); opponent.push(oc);
    });
    var doubles = Math.floor(n / 4), ends = doubles * 4;
    function courtCost(p, offset) {
      var a = p[offset], b = p[offset+1], c = p[offset+2];
      var value = partner[a][b] + opponent[a][c] + opponent[b][c];
      if (offset === ends) return value; // 2 vs 1: no comparable doubles Elo.
      var d = p[offset+3];
      value += partner[c][d] + opponent[a][d] + opponent[b][d];
      if (ranked) {
        var gap = Math.abs(elo[a]+elo[b]-elo[c]-elo[d])/2;
        value += gap/12 + Math.pow(gap/65, 2);
      }
      return value;
    }
    function cost(p) {
      var total = 0;
      for (var i = 0; i < p.length; i += 4) total += courtCost(p, i);
      return total;
    }
    var best = null, bestCost = Infinity;
    function consider(p, v) {
      if (v < bestCost - 1e-9) { bestCost = v; best = p.slice(); }
    }
    var indices = pool.map(function (_, i) { return i; });
    if (n <= 8) {
      // Anchor one participant per doubles court; enumerate the three team
      // partitions and every remaining court grouping without permutations
      // of identical court/side order. The shuffled input breaks ties.
      function exact(left, prefix, tail) {
        if (!left.length) { var p = prefix.concat(tail); consider(p, cost(p)); return; }
        var a = left[0];
        for (var i=1;i<left.length;i++) for (var j=i+1;j<left.length;j++) for (var k=j+1;k<left.length;k++) {
          var b=left[i], c=left[j], d=left[k], rest=left.filter(function (_, ix) { return ix!==0&&ix!==i&&ix!==j&&ix!==k; });
          exact(rest,prefix.concat([a,b,c,d]),tail);
          exact(rest,prefix.concat([a,c,b,d]),tail);
          exact(rest,prefix.concat([a,d,b,c]),tail);
        }
      }
      if (three) {
        for (var i=0;i<n;i++) for (var j=i+1;j<n;j++) for (var k=j+1;k<n;k++) {
          var a=indices[i], b=indices[j], c=indices[k], rest=indices.filter(function (_, ix) { return ix!==i&&ix!==j&&ix!==k; });
          exact(rest,[],[a,b,c]); exact(rest,[],[a,c,b]); exact(rest,[],[b,c,a]);
        }
      } else exact(indices,[],[]);
    } else {
      // Best-improvement swaps cover both teammate changes and opponent/court
      // changes. Evaluate only affected courts, with bounded randomized restarts.
      var starts = n <= 24 ? 16 : 8;
      for (var start=0;start<starts;start++) {
        var p=shuffle(indices);
        for (var pass=0;pass<12;pass++) {
          var gain=0, x=-1, y=-1;
          for (var i=0;i<n-1;i++) for (var j=i+1;j<n;j++) {
            var ci=i-i%4, cj=j-j%4;
            if (ci===cj && (i%4<2)===(j%4<2)) continue;
            var before=courtCost(p,ci)+(ci===cj?0:courtCost(p,cj));
            var t=p[i]; p[i]=p[j]; p[j]=t;
            var delta=before-courtCost(p,ci)-(ci===cj?0:courtCost(p,cj));
            t=p[i]; p[i]=p[j]; p[j]=t;
            if (delta>gain+1e-9) { gain=delta; x=i; y=j; }
          }
          if (x<0) break;
          var t=p[x]; p[x]=p[y]; p[y]=t;
        }
        consider(p,cost(p));
      }
    }
    var ordered = (best || indices).map(function (i) { return pool[i]; });
    // Randomize court order and left/right orientation across equally good
    // assignments, without changing any partner or opponent relationships.
    var matches = [], f;
    while (ordered.length >= 4) {
      f = ordered.splice(0, 4);
      var sides = shuffle([shuffle(f.slice(0,2)),shuffle(f.slice(2))]);
      matches.push({ id: rid(12), type: 'doubles', a: sides[0], b: sides[1], winner: null });
    }
    matches = shuffle(matches);
    if (three) matches.push({ id: rid(12), type: 'twoone', a: ordered.slice(0,2), b: ordered.slice(2), winner: null });
    if (singles.length) matches.push({ id: rid(12), type: 'singles', a: [singles[0]], b: [singles[1]], winner: null });
    return matches;
  }

  function nextRound(redo, ratings) {
    var all = here().map(function (p) { return { id: p.id, name: p.name }; });
    if (all.length < MIN) return null;
    if (redo !== true) recordRotation(S.round);
    S.snap = { sits: copy(S.sits), streak: copy(S.streak), rank: copy(S.rank) };
    var pl = plan(all.length, S.courts);
    var sorted = order(all);
    // With just three players, prioritize the person who waited last round in the only match.
    var required = pl.play === 2 && S.streak[sorted[0].id] > 0 ? sorted[0] : null;
    var singles = pl.singles ? pickSingles(sorted, required) : [];
    var others = sorted.filter(function (p) { return singles.indexOf(p) === -1; });
    var otherSlots = pl.play - singles.length;
    var playing = others.slice(0, otherSlots).concat(singles);
    var waiting = others.slice(otherSlots);
    playing.forEach(function (p) { S.streak[p.id] = 0; delete S.rank[p.id]; });
    waiting.forEach(function (p) {
      S.sits[p.id] = (S.sits[p.id] || 0) + 1;
      S.streak[p.id] = (S.streak[p.id] || 0) + 1;
    });
    waiting = order(waiting);
    waiting.forEach(function (p, i) { S.rank[p.id] = i; });
    S.round = { id: rid(12), courts: S.courts, ranked: S.ranked, matches: deal(playing, pl.twoOne > 0, singles, ratings), waiting: waiting };
    save();
    return S.round;
  }

  function hasResults() {
    return !!(S.round && S.round.matches.some(function (m) { return m.winner; }));
  }

  /* True when the round on screen holds exactly the people marked here right now. */
  function sameLineup(r) {
    var inRound = {}, n = 0, h = here();
    r.matches.forEach(function (m) { m.a.concat(m.b).forEach(function (p) { if (!inRound[p.id]) n++; inRound[p.id] = 1; }); });
    r.waiting.forEach(function (p) { if (!inRound[p.id]) n++; inRound[p.id] = 1; });
    return n === h.length && h.every(function (p) { return inRound[p.id]; });
  }

  /* True when the round on screen has no results and no longer matches who is here. */
  function stale() { var r = S.round; return !!(r && !hasResults() && !sameLineup(r)); }

  /* Plan this round again from the counts as they stood before it. Anyone who has to play still plays,
     and the rest of the waiting spots are drawn fresh, so nobody is passed over unfairly. */
  function redeal(ratings) {
    var r = S.round;
    if (!r || hasResults()) return nextRound(false, ratings);
    if (S.snap) {
      S.sits = copy(S.snap.sits); S.streak = copy(S.snap.streak); S.rank = copy(S.snap.rank);
      return nextRound(true, ratings);
    }
    /* No saved counts and the lineup has changed: the old round is stale, so start from who is here now. */
    if (!sameLineup(r)) return nextRound(true, ratings);
    var playing = [], had = r.matches.some(function (m) { return m.type === 'twoone'; });
    r.matches.forEach(function (m) { m.a.concat(m.b).forEach(function (p) { playing.push(p); }); });
    var singles = !had && playing.length % 4 === 2 ? pickSingles(playing, null) : [];
    r.matches = deal(playing, had, singles, ratings);
    r.ranked = S.ranked;
    r.edited = false;
    save();
    return r;
  }

  /* A fresh pairing cycle is independent of today's roster and logged games.
     Undo only provisional waiting counts for an unplayed round, as Re-deal does.
     Do not record the old matchups into the new cycle. */
  function restartRotation(ratings) {
    if (here().length < MIN) return null;
    if (S.round && !hasResults() && S.snap) {
      S.sits = copy(S.snap.sits); S.streak = copy(S.snap.streak); S.rank = copy(S.snap.rank);
    }
    S.rotation = blankRotation();
    S.round = null;
    return nextRound(true, ratings);
  }

  /* ---------- Manual changes ---------- */
  function locate(id) {
    var r = S.round, i, j, s, k, sides = ['a', 'b'];
    if (!r) return null;
    for (i = 0; i < r.matches.length; i++) {
      for (s = 0; s < 2; s++) {
        var list = r.matches[i][sides[s]];
        for (j = 0; j < list.length; j++) {
          if (list[j].id === id) return { list: list, idx: j, m: r.matches[i], wait: false };
        }
      }
    }
    for (k = 0; k < r.waiting.length; k++) {
      if (r.waiting[k].id === id) return { list: r.waiting, idx: k, m: null, wait: true };
    }
    return null;
  }

  /* Swap two players in the current round. Moving someone on or off court keeps the wait counts fair. */
  function swap(aId, bId) {
    var a = locate(aId), b = locate(bId);
    if (!a || !b) return { ok: false, msg: 'That player is not in this round.' };
    if ((a.m && a.m.winner) || (b.m && b.m.winner)) return { ok: false, msg: 'That match already has a result.' };
    var pa = a.list[a.idx], pb = b.list[b.idx];
    a.list[a.idx] = pb;
    b.list[b.idx] = pa;
    if (a.wait !== b.wait) {
      var on = a.wait ? pa : pb, off = a.wait ? pb : pa, sn = S.snap;
      S.sits[on.id] = sn ? (sn.sits[on.id] || 0) : Math.max(0, (S.sits[on.id] || 1) - 1);
      S.streak[on.id] = 0;
      delete S.rank[on.id];
      S.sits[off.id] = (sn ? (sn.sits[off.id] || 0) : (S.sits[off.id] || 0)) + 1;
      S.streak[off.id] = (sn ? (sn.streak[off.id] || 0) : (S.streak[off.id] || 0)) + 1;
    }
    S.round.waiting.forEach(function (p, i) { S.rank[p.id] = i; });
    S.round.edited = true;
    save();
    return { ok: true, msg: '' };
  }

  /* ---------- Games (shared) ---------- */
  function replaceGame(g) {
    if (!g) return;
    S.games = S.games.filter(function (x) { return x.id !== g.id; });
    S.games.unshift(g);
  }

  /* A 2 vs 1 match is played for fun. The shared stats only take 1 v 1 and 2 v 2 games, so it is never logged. */
  function setWinner(matchId, side) {
    var m = S.round && S.round.matches.filter(function (x) { return x.id === matchId; })[0];
    if (!m) return Promise.resolve({ ok: false, msg: 'Match not found.' });
    if (m.type === 'twoone') return Promise.resolve({ ok: false, msg: '2 vs 1 matches are for fun and are not added to stats.' });
    var req;
    if (m.winner === side) {
      req = api('/api/games/delete', { id: m.id }).then(function () {
        S.games = S.games.filter(function (g) { return g.id !== m.id; });
        m.winner = null;
      });
    } else if (m.winner) {
      req = api('/api/games/update', { id: m.id, winner: side }).then(function (r) { replaceGame(r.game); m.winner = side; });
    } else {
      req = api('/api/games', { id: m.id, a: ids(m.a), b: ids(m.b), winner: side }).then(function (r) {
        replaceGame(r.game);
        if (r.canEdit) S.editId = r.canEdit;
        m.winner = side;
      });
    }
    return req.then(function () { save(); return refresh(); }).then(function () { return { ok: true, winner: m.winner }; }).catch(fail);
  }

  function deleteGame(id) {
    return api('/api/games/delete', { id: id }).then(function () { return refresh(); }).then(function () { return { ok: true }; }).catch(fail);
  }
  function flipGame(id) {
    var g = S.games.filter(function (x) { return x.id === id; })[0];
    if (!g) return Promise.resolve({ ok: false, msg: 'Game not found.' });
    return api('/api/games/update', { id: id, winner: g.winner === 'a' ? 'b' : 'a' }).then(function () { return refresh(); }).then(function () { return { ok: true }; }).catch(fail);
  }
  function canEdit(id) { return S.adminOn || S.editId === id; }

  /* ---------- Scores (optional) ---------- */
  /* A game goes to 11. From 10-10 it goes on until one side leads by 2. So when the losing side has 0 to 9 the
     winner has 11, and when the losing side has 10 or more the winner has exactly 2 more. */
  function winnerPoints(low) { return low >= 10 ? low + 2 : 11; }
  function sendScore(id, a, b) {
    return api('/api/games/update', { id: id, score_a: a, score_b: b }).then(function (r) {
      replaceGame(r.game);
      save();
      return refresh();
    }).then(function () { return { ok: true, a: a, b: b }; }).catch(fail);
  }
  function setScore(id, low) {
    var g = S.games.filter(function (x) { return x.id === id; })[0];
    if (!g) return Promise.resolve({ ok: false, msg: 'Log a winner first.' });
    low = Math.floor(Number(low));
    if (!(low >= 0 && low <= 40)) return Promise.resolve({ ok: false, msg: 'Pick a score from 0 to 40.' });
    var hi = winnerPoints(low);
    return sendScore(id, g.winner === 'a' ? hi : low, g.winner === 'a' ? low : hi);
  }
  function clearScore(id) { return sendScore(id, null, null); }

  /* ---------- Errors (shared, just for fun) ---------- */
  function errorType(id) { return ERROR_TYPES.filter(function (t) { return t.id === id; })[0] || ERROR_TYPES[3]; }
  function replaceError(e) {
    if (!e) return;
    S.errors = S.errors.filter(function (x) { return x.id !== e.id; });
    S.errors.unshift(e);
  }
  function addError(playerId, type) {
    var id = rid(12);
    return api('/api/errors', { id: id, player: playerId, type: type }).then(function (r) {
      replaceError(r.entry);
      save();
      return refresh();
    }).then(function () { return { ok: true, id: id }; }).catch(fail);
  }
  function setErrorType(id, type) {
    return api('/api/errors/update', { id: id, type: type }).then(function (r) {
      replaceError(r.entry);
      save();
      return { ok: true };
    }).catch(fail);
  }
  function deleteError(id) {
    return api('/api/errors/delete', { id: id }).then(function () {
      S.errors = S.errors.filter(function (x) { return x.id !== id; });
      save();
      return { ok: true };
    }).catch(fail);
  }
  /* How many errors each player has logged since midnight on this device. */
  function errorsToday() {
    var d = new Date(), t0 = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(), out = {};
    S.errors.forEach(function (e) { if (e.ts >= t0) out[e.player_id] = (out[e.player_id] || 0) + 1; });
    return out;
  }

  /* ---------- Stats ---------- */
  // Native date input values are calendar dates on this device, not UTC.
  function localStatsDate(value) {
    var parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!parts) return null;
    var d = new Date(value + 'T00:00:00');
    return d.getFullYear() === Number(parts[1]) && d.getMonth() + 1 === Number(parts[2]) &&
      d.getDate() === Number(parts[3]) ? d : null;
  }

  function statsRange(from, through) {
    var start = localStatsDate(from), last = localStatsDate(through || from);
    if (!start || !last || last < start) return null;
    var end = new Date(last);
    end.setHours(24, 0, 0, 0);
    return { start: start.getTime(), last: last.getTime(), end: end.getTime(), from: from, through: through || '' };
  }

  function onStatsDay(entry, day) {
    return !day || (entry.ts >= day.start && entry.ts < day.end);
  }

  function statsErrors(source, day) {
    return source === 'tournament' ? [] : S.errors.filter(function (e) { return onStatsDay(e, day); });
  }

  function statsGames(type, source, day) {
    var games = source === 'tournament' ? S.tournamentGames :
      source === 'all' ? S.games.concat(S.tournamentGames) : S.games;
    return games.filter(function (g) { return (!type || type === 'all' || g.type === type) && onStatsDay(g, day); });
  }

  /* Everything the player page shows, worked out from the shared games and errors on this device. */
  function playerStats(id, type, source, day) {
    var out = { id: id, name: '', w: 0, l: 0, g: 0, pct: 0, streak: 0, bestWin: 0, last: 0, e: 0, et: {}, epg: 0, sc: 0, pf: 0, pa: 0, recent: [], byType: { doubles: { w: 0, l: 0 }, singles: { w: 0, l: 0 } } };
    var games = statsGames(type, source, day).sort(function (x, y) { return x.ts - y.ts; });
    games.forEach(function (g) {
      var side = null;
      ['a', 'b'].forEach(function (k) { g[k].forEach(function (p) { if (p.id === id) { side = k; out.name = p.name; } }); });
      if (!side) return;
      var other = side === 'a' ? 'b' : 'a', won = g.winner === side;
      function nm(p) { return p.name; }
      out.g++;
      if (won) { out.w++; out.streak = out.streak > 0 ? out.streak + 1 : 1; if (out.streak > out.bestWin) out.bestWin = out.streak; }
      else { out.l++; out.streak = out.streak < 0 ? out.streak - 1 : -1; }
      if (out.byType[g.type]) out.byType[g.type][won ? 'w' : 'l']++;
      if (g.score_a != null && g.score_b != null) { out.sc++; out.pf += g['score_' + side]; out.pa += g['score_' + other]; }
      out.last = g.ts;
      out.recent.unshift({ id: g.id, socialKey: g.socialKey, ts: g.ts, type: g.type, source: g.source || 'pickup', won: won, partner: g[side].filter(function (p) { return p.id !== id; }).map(nm), vs: g[other].map(nm), partners: g[side].filter(function (p) { return p.id !== id; }), opponents: g[other] });
    });
    out.recent = out.recent.slice(0, 5);
    out.pct = out.g ? out.w / out.g : 0;
    statsErrors(source, day).forEach(function (e) {
      if (e.player_id !== id) return;
      out.e++; out.et[e.type] = (out.et[e.type] || 0) + 1;
      if (!out.name) out.name = e.name;
    });
    out.epg = out.g ? out.e / out.g : 0;
    S.players.forEach(function (p) { if (p.id === id) out.name = p.name; });
    out.has = out.g > 0 || out.e > 0;
    return out;
  }

  function stats(filter, source, day) {
    var map = {};
    var games = statsGames(filter, source, day).sort(function (x, y) { return x.ts - y.ts; });
    games.forEach(function (g) {
      ['a', 'b'].forEach(function (side) {
        var won = g.winner === side;
        g[side].forEach(function (p) {
          var r = map[p.id] || (map[p.id] = { id: p.id, name: p.name, w: 0, l: 0, streak: 0 });
          if (won) { r.w++; r.streak = r.streak > 0 ? r.streak + 1 : 1; }
          else { r.l++; r.streak = r.streak < 0 ? r.streak - 1 : -1; }
        });
      });
    });
    /* Errors are not tied to a game type, so game type does not change the error count for the selected period.
       Players with errors but no games only show up under All. */
    var errs = {};
    statsErrors(source, day).forEach(function (e) {
      var o = errs[e.player_id] || (errs[e.player_id] = { n: e.name, e: 0, et: {} });
      o.e++; o.et[e.type] = (o.et[e.type] || 0) + 1;
    });
    if (!filter || filter === 'all') {
      Object.keys(errs).forEach(function (k) {
        if (!map[k]) map[k] = { id: Number(k), name: errs[k].n, w: 0, l: 0, streak: 0 };
      });
    }
    var cur = {};
    S.players.forEach(function (p) { cur[p.id] = p.name; });
    return Object.keys(map).map(function (k) {
      var r = map[k];
      if (cur[r.id]) r.name = cur[r.id];
      r.e = errs[k] ? errs[k].e : 0;
      r.et = errs[k] ? errs[k].et : {};
      r.g = r.w + r.l;
      r.pct = r.g ? r.w / r.g : 0;
      return r;
    });
  }

  /* ---------- Administrator ---------- */
  function adminLogin(pw) {
    return api('/api/admin/login', { password: pw }).then(function (r) {
      S.admin = { token: r.token, expires: r.expires };
      S.adminOn = true; S.passwordAdmin = true;
      save();
      return refresh();
    }).then(function () { return { ok: true }; }).catch(fail);
  }
  function adminLogout() { S.admin = null; S.passwordAdmin = false; S.adminOn = S.playerAdmin; save(); return refresh(); }

  function sendImport(d) {
    return api('/api/admin/import', { players: d.players || [], games: d.games || [] }).then(function (r) {
      return refresh().then(function () {
        return { ok: true, msg: 'Added ' + r.added + ' games and ' + r.players + ' players (' + r.skipped + ' skipped).' };
      });
    }).catch(fail);
  }
  function importBackup(text) {
    var d;
    try { d = JSON.parse(text); } catch (e) { return Promise.resolve({ ok: false, msg: 'That file is not valid JSON.' }); }
    if (!d || (!Array.isArray(d.players) && !Array.isArray(d.games))) return Promise.resolve({ ok: false, msg: 'This does not look like a backup from this app.' });
    return sendImport(d);
  }
  function importLocalOld() {
    var d = null;
    try { d = JSON.parse(localStorage.getItem(OLD)); } catch (e) {}
    if (!d || !Array.isArray(d.games) || !d.games.length) return Promise.resolve({ ok: false, msg: 'No saved games from the old version were found on this device.' });
    return sendImport(d);
  }
  function exportJSON() {
    return JSON.stringify({ app: 'dink-teams', version: 3, exported: new Date().toISOString(), players: S.players.map(function (p) { return { id: p.id, name: p.name }; }), games: S.games.map(function (g) {
      return { id: g.id, ts: g.ts, type: g.type, winner: g.winner, score_a: g.score_a, score_b: g.score_b, a: g.a, b: g.b };
    }), errors: S.errors }, null, 2);
  }

  window.PB = { store: {
    MIN: MIN, MAX_COURTS: MAX_COURTS, state: function () { return S; }, sig: sig, refresh: refresh,
    here: here, away: away, addPlayer: addPlayer, setHere: setHere, clearToday: clearToday, removePlayer: removePlayer, renamePlayer: renamePlayer, resetLocal: resetLocal,
    courts: courts, setCourts: setCourts, twoOne: twoOne, setTwoOne: setTwoOne, canTwoOne: canTwoOne,
    ranked: ranked, setRanked: setRanked,
    plan: plan, nextRound: nextRound, redeal: redeal, restartRotation: restartRotation, swap: swap, hasResults: hasResults, stale: stale, buildRound: nextRound,
    playerStats: playerStats, errorTypes: ERROR_TYPES, errorType: errorType, errors: function () { return S.errors; }, errorsOpen: function () { return S.errorsOpen; },
    addError: addError, setErrorType: setErrorType, deleteError: deleteError, errorsToday: errorsToday,
    setWinner: setWinner, deleteGame: deleteGame, flipGame: flipGame, canEdit: canEdit, stats: stats, statsGames: statsGames, statsRange: statsRange, statsErrors: statsErrors,
    shareTournament: shareTournament,
    socialSummary: function (keys) { return api('/api/social/summary?keys=' + encodeURIComponent(JSON.stringify(keys))); },
    socialThread: function (key,before) { return api('/api/social?key=' + encodeURIComponent(key) + (before ? '&before=' + before : '')); },
    socialWrite: function (body) { return api('/api/social', body); },
    account: function () { return api('/api/account'); },
    adminWelcome: function (grant) { return api('/api/account/admin-welcome', grant === undefined ? undefined : { grant: grant }); },
    accountProfile: function (payload) { return api('/api/account/profile', payload); },
    accountClaim: function (token, confirm) { return api('/api/account/claim', { token: token, confirm: confirm }); },
    accountSignOut: function () { return api('/api/account/sign-out', {}); },
    accountAdmin: function (payload) { return api('/api/admin/player-accounts', payload); },
    league: function () { return api('/api/league'); },
    leagueReport: function (id) { return api('/api/league/report?player=' + encodeURIComponent(id)); },
    leagueReview: function (range) { return api('/api/admin/league?start=' + range.start + '&end=' + range.end); },
    leagueChange: function (body) { return api('/api/admin/league', body); },
    adminTournaments: function (offset) { return api('/api/admin/tournaments/results?offset=' + offset); },
    adminTournamentGames: function (id) { return api('/api/admin/tournaments/results?id=' + encodeURIComponent(id)); },
    adminTournamentChange: function (payload) { return api('/api/admin/tournaments/results', payload); },
    newTournamentId: function () { return rid(16); },
    winnerPoints: winnerPoints, setScore: setScore, clearScore: clearScore,
    isAdmin: function () { return S.adminOn; }, isPasswordAdmin: function () { return S.passwordAdmin; }, isPlayerAdmin: function () { return S.playerAdmin; }, editMinutes: function () { return S.windowMin; },
    adminLogin: adminLogin, adminLogout: adminLogout, importBackup: importBackup, importLocalOld: importLocalOld, exportJSON: exportJSON
  } };
})();
