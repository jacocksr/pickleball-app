(function () {
  'use strict';
  var P = window.PB.store, rules = window.DinkTournamentRules;
  var key = 'dink-tournament-v1', maxPlayers = 32;
  var panel = document.getElementById('view-tournament');
  var content = document.getElementById('tournament-content');
  var status = document.getElementById('tournament-status');
  var state = load(), roundIndex = state.rounds ? rules.resumeRound(state.rounds) : 0, openScore = null, statusTimer = null, statusExit = null;
  var activeView = 'games', bracketLane = 'upper';
  var sharing = false, shareError = '', retryAfter = 0;
  var calm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)');
  var ease = 'cubic-bezier(.22,.68,.24,1)';

  function motionOK() { return typeof content.animate === 'function' && !(calm && calm.matches); }
  function enter(node, y, x) {
    if (node && motionOK()) node.animate([
      { opacity: .35, transform: 'translate(' + (x || 0) + 'px,' + y + 'px)' },
      { opacity: 1, transform: 'none' }
    ], { duration: 175, easing: ease });
  }
  function resizeFrom(node, from) {
    if (!motionOK()) return;
    var to = node.getBoundingClientRect().height;
    if (Math.abs(to - from) < 2) return;
    node.classList.add('tp-resizing');
    var effect = node.animate([{ height: from + 'px' }, { height: to + 'px' }], { duration: 210, easing: ease });
    node.tpResize = effect;
    effect.onfinish = effect.oncancel = function () {
      if (node.tpResize !== effect) return;
      node.tpResize = null;
      node.classList.remove('tp-resizing');
    };
  }
  function stopResize(node) {
    if (!node.tpResize) return;
    node.tpResize.cancel();
    node.tpResize = null;
    node.classList.remove('tp-resizing');
  }
  function focusTarget(id, reveal) {
    var target = document.getElementById(id);
    if (!target || target.disabled) target = document.getElementById('tournament-title');
    target.focus({ preventScroll: true });
    if (!reveal) return;
    var rect = target.getBoundingClientRect();
    var height = window.visualViewport ? window.visualViewport.height : window.innerHeight;
    if (rect.top < 80 || rect.bottom > height - 120) {
      target.scrollIntoView({ block: 'center', behavior: motionOK() ? 'smooth' : 'auto' });
    }
  }

  function blank() { return { players: [], teams: [], rounds: null, courts: 1, format: 'round-robin', shared: null }; }
  function elimination() { return state.elimination === 'double' ? 'double' : 'single'; }
  function lastRound() {
    var last = state.rounds.length - 1;
    return rules.isRoundAvailable(state.rounds[last]) ? last : last - 1;
  }

  function load() {
    try {
      var saved = JSON.parse(localStorage.getItem(key));
      if (saved && Array.isArray(saved.players) && Array.isArray(saved.teams)) return saved;
    } catch (e) {}
    return blank();
  }
  function say(message, error) {
    clearTimeout(statusTimer);
    if (statusExit) { statusExit.cancel(); statusExit = null; }
    var changed = status.textContent !== message;
    status.textContent = message;
    status.className = 'status' + (error ? ' error' : '');
    if (!message) return;
    if (changed) enter(status, 5);
    statusTimer = setTimeout(function () {
      if (!motionOK()) { status.textContent = ''; return; }
      statusExit = status.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 150 });
      statusExit.onfinish = function () { status.textContent = ''; statusExit = null; };
    }, error ? 4800 : 2800);
  }
  function update(change, message, focusId, keepView, paint) {
    var next = JSON.parse(JSON.stringify(state));
    change(next);
    try { localStorage.setItem(key, JSON.stringify(next)); }
    catch (e) { say('Could not save on this device. Check browser storage and try again.', true); return false; }
    var changedPhase = Boolean(state.rounds) !== Boolean(next.rounds);
    state = next;
    if (paint) paint();
    else if (!keepView) render(changedPhase ? 'phase' : 'setup');
    if (focusId) focusTarget(focusId, changedPhase);
    say(message || '');
    return true;
  }
  function needsShare() {
    return state.shared && state.shared.revision > state.shared.ack;
  }

  function newShare() { return { id: P.newTournamentId(), revision: 0, ack: 0 }; }

  function scoredGames(tournament) {
    var out = [];
    tournament.rounds.forEach(function (round, r) {
      round.matches.forEach(function (match, m) {
        if (!match.score || match.bye || match.a === null || match.b === null) return;
        out.push({
          id: 'r' + r + '-m' + m, ts: match.recordedAt,
          a: tournament.teams[match.a].ids, b: tournament.teams[match.b].ids,
          winner: match.score[0] > match.score[1] ? 'a' : 'b',
          score_a: match.score[0], score_b: match.score[1]
        });
      });
    });
    return out;
  }

  var sharingAdmin = P.isAdmin();

  function paintShare() {
    var node = document.getElementById('tp-share-status'), btn = document.getElementById('tp-share-retry');
    var box = document.getElementById('tp-share');
    if (!box || !node || !btn) return;
    var count = totals().scored;
    box.hidden = !count;
    var admin = P.isAdmin();
    var text = !state.shared ? (admin ? 'These scores are saved on this device only. Share them to include them in Stats.' :
      'Scores are saved on this device. An administrator can sign in under Menu → More to share them.') :
      sharing ? 'Sharing scores…' : needsShare() ?
        (admin ? shareError || 'Scores saved here, waiting to sync.' :
          'Latest scores are saved on this device. Sign in as an administrator under Menu → More to finish sharing.') :
        'Scores saved to shared Stats.';
    node.textContent = count ? text : '';
    btn.hidden = !admin || !count || Boolean(state.shared) && (sharing || !needsShare());
    btn.textContent = state.shared ? 'Retry sharing' : 'Share saved results';
  }

  function syncResults(manual) {
    if (!P.isAdmin() || sharing || !needsShare() || (!manual && Date.now() < retryAfter)) return;
    var batch = { id: state.shared.id, revision: state.shared.revision, games: scoredGames(state) };
    sharing = true;
    shareError = '';
    paintShare();
    P.shareTournament(batch).then(function (result) {
      if (!result.ok || result.revision !== batch.revision) throw new Error('The server didn’t confirm the scores.');
      var next = JSON.parse(JSON.stringify(state));
      if (next.shared && next.shared.id === batch.id) {
        next.shared.ack = Math.max(next.shared.ack, batch.revision);
        localStorage.setItem(key, JSON.stringify(next));
        state = next;
      }
      sharing = false;
      retryAfter = 0;
      paintShare();
      if (needsShare()) syncResults();
      else if (window.PB.refreshStats) window.PB.refreshStats();
    }).catch(function (error) {
      sharing = false;
      retryAfter = Date.now() + (error.status === 429 ? 60000 : 30000);
      if (error.status >= 400 && error.status < 500 && error.status !== 429 && error.status !== 404) retryAfter = Infinity;
      shareError = 'Scores saved on this device, not shared. ' +
        (error.status === 404 ? 'Shared tournament stats aren’t available on this server yet.' : error.message);
      paintShare();
    });
  }

  function shareOldResults() {
    if (!P.isAdmin()) return;
    if (state.shared) { syncResults(true); return; }
    if (!window.confirm('Share these tournament scores with everyone who uses DINK Teams?')) return;
    var changed = update(function (next) {
      next.shared = newShare();
      next.shared.revision = 1;
      var recorded = Date.now() - totals().scored;
      next.rounds.forEach(function (round) {
        round.matches.forEach(function (m) { if (m.score && !m.recordedAt) m.recordedAt = ++recorded; });
      });
    }, '', null, true);
    if (changed) syncResults(true);
  }

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }
  function button(text, fn, cls, id) {
    var b = el('button', 'btn ' + (cls || ''), text);
    b.type = 'button';
    if (id) b.id = id;
    b.addEventListener('click', fn);
    return b;
  }
  function paragraph(text) { return el('p', 'muted hint', text); }
  function playerName(id) {
    var p = state.players.find(function (item) { return item.id === id; });
    return p ? p.name : 'Player';
  }
  function teamIdentity(index) {
    return window.PB.identity.team(state.teams[index].ids.map(function (id) { return { id: id, name: playerName(id) }; }), ' + ', { compact: true });
  }
  function teamName(index) { return state.teams[index].ids.map(playerName).join(' + '); }
  function unpaired() {
    var used = state.teams.reduce(function (ids, team) { return ids.concat(team.ids); }, []);
    return state.players.filter(function (p) { return used.indexOf(p.id) === -1; });
  }
  function selectPlayer(id, label, players) {
    var wrap = el('div', 'field'), select = el('select'), caption = el('label', '', label);
    caption.htmlFor = select.id = id;
    wrap.appendChild(caption);
    var initial = el('option', '', 'Choose a player');
    initial.value = '';
    select.appendChild(initial);
    players.forEach(function (p) {
      var o = el('option', '', p.name); o.value = String(p.id); select.appendChild(o);
    });
    wrap.appendChild(select);
    select.disabled = !players.length;
    return { wrap: wrap, select: select };
  }
  function addPlayers(players) {
    var additions = players.filter(function (p) { return !state.players.some(function (x) { return x.id === p.id; }); });
    if (!additions.length) { say('No new players to add.'); return; }
    if (state.players.length + additions.length > maxPlayers) { say('A tournament supports up to 32 players.', true); return; }
    update(function (next) {
      additions.forEach(function (p) { next.players.push({ id: p.id, name: p.name }); });
    }, additions.length + (additions.length === 1 ? ' player added.' : ' players added.'), 'tp-add');
  }

  function setup() {
    var roster = el('section', 'panel tp-panel');
    roster.dataset.setup = 'players';
    roster.appendChild(el('h3', '', '1. Pick your players'));
    var fromRoster = selectPlayer('tp-roster-player', 'Add from the roster', P.state().players.filter(function (p) {
      return !state.players.some(function (x) { return x.id === p.id; });
    }));
    var add = button('Add player', function () {
      var p = P.state().players.find(function (item) { return String(item.id) === fromRoster.select.value; });
      if (!p) { say('Choose a player first.', true); fromRoster.select.focus(); return; }
      addPlayers([p]);
    }, '', 'tp-add');
    add.disabled = fromRoster.select.disabled;
    var rosterActions = el('div', 'row');
    var today = button('Use today’s lineup', function () { addPlayers(P.here()); }, '', 'tp-today');
    today.disabled = !P.here().some(function (p) { return !state.players.some(function (x) { return x.id === p.id; }); });
    rosterActions.appendChild(add);
    rosterActions.appendChild(today);
    roster.appendChild(fromRoster.wrap);
    roster.appendChild(rosterActions);
    var waiting = unpaired(), list = el('ul', 'tp-list');
    if (!waiting.length) roster.appendChild(paragraph(state.players.length ? 'Everyone has a partner.' :
      P.state().players.length ? 'Add at least four players to get started.' : 'Add people on the Players tab, then come back here.'));
    else {
      roster.appendChild(paragraph(waiting.length + (waiting.length === 1 ? ' player needs a partner.' : ' players need partners.')));
      waiting.forEach(function (p) {
        var li = el('li', 'tp-line'); li.appendChild(window.PB.identity.node(p));
        li.dataset.entry = 'player-' + p.id;
        var remove = button('Remove', function () {
          update(function (next) { next.players = next.players.filter(function (x) { return x.id !== p.id; }); }, p.name + ' removed.', 'tp-add');
        }, 'small ghost');
        remove.setAttribute('aria-label', 'Remove ' + p.name + ' from tournament');
        li.appendChild(remove);
        list.appendChild(li);
      });
      roster.appendChild(list);
    }
    content.appendChild(roster);

    var pairBox = el('section', 'panel tp-panel');
    pairBox.dataset.setup = 'teams';
    var pairTitle = el('h3', '', '2. Set your teams');
    pairTitle.id = 'tp-pair-title'; pairTitle.tabIndex = -1; pairBox.appendChild(pairTitle);
    pairBox.appendChild(paragraph('Add known pairs first, then shuffle the solo players. All teams stay together for the tournament.'));
    if (state.teams.length) {
      var teams = el('ul', 'tp-list');
      state.teams.forEach(function (team, i) {
        var li = el('li', 'tp-line'); li.appendChild(teamIdentity(i));
        li.dataset.entry = 'team-' + team.ids.slice().sort().join('-');
        var undo = button('Unpair', function () {
          update(function (next) { next.teams.splice(i, 1); }, 'Pair removed. Both players are available again.', 'tp-first');
        }, 'small ghost tp-unpair');
        undo.setAttribute('aria-label', 'Unpair ' + teamName(i));
        li.appendChild(undo); teams.appendChild(li);
      });
      pairBox.appendChild(teams);
    }
    var first = selectPlayer('tp-first', 'Player 1', waiting), second = selectPlayer('tp-second', 'Player 2', waiting), pairFields = el('div', 'tp-fields');
    first.select.addEventListener('change', function () {
      Array.prototype.forEach.call(second.select.options, function (o) { o.disabled = Boolean(o.value && o.value === first.select.value); });
      if (second.select.value === first.select.value) second.select.value = '';
    });
    pairFields.appendChild(first.wrap); pairFields.appendChild(second.wrap); pairBox.appendChild(pairFields);
    var pairActions = el('div', 'row');
    var manual = button('Add fixed team', function () {
      var a = first.select.value, b = second.select.value;
      if (!a || !b || a === b) { say('Choose two different players.', true); return; }
      var ids = [a, b].map(function (value) { return waiting.find(function (p) { return String(p.id) === value; }).id; });
      update(function (next) { next.teams.push({ ids: ids, shuffled: false }); }, 'Fixed team added.', waiting.length > 2 ? 'tp-add-fixed' : 'tp-pair-title');
    }, '', 'tp-add-fixed');
    manual.disabled = waiting.length < 2;
    var shuffledTeams = state.teams.filter(function (team) { return team.shuffled; });
    var shuffle = button(shuffledTeams.length ? 'Reshuffle solo players' : 'Shuffle solo players', function () {
      var pool = waiting.map(function (p) { return p.id; });
      shuffledTeams.forEach(function (team) { pool = pool.concat(team.ids); });
      var result = rules.pairPlayers(pool);
      update(function (next) {
        next.teams = next.teams.filter(function (team) { return !team.shuffled; }).concat(result.pairs.map(function (ids) {
          return { ids: ids, shuffled: true };
        }));
      }, result.leftover === null ? 'Solo players paired.' : playerName(result.leftover) + ' still needs a partner.', 'tp-shuffle');
    }, '', 'tp-shuffle');
    shuffle.disabled = waiting.length + shuffledTeams.length * 2 < 2;
    pairActions.appendChild(manual); pairActions.appendChild(shuffle); pairBox.appendChild(pairActions);
    content.appendChild(pairBox);

    var startBox = el('section', 'panel tp-panel');
    startBox.appendChild(el('h3', '', '3. Choose a format'));
    var formatWrap = el('div', 'field'), format = el('select'), formatLabel = el('label', '', 'Tournament format');
    formatLabel.htmlFor = format.id = 'tp-format';
    [['round-robin', 'Round robin'], ['knockout', 'Knockout bracket']].forEach(function (entry) {
      var option = el('option', '', entry[1]); option.value = entry[0]; format.appendChild(option);
    });
    format.value = state.format === 'knockout' ? 'knockout' : 'round-robin';
    formatWrap.appendChild(formatLabel); formatWrap.appendChild(format); startBox.appendChild(formatWrap);
    var eliminationWrap = el('div', 'field tp-elimination'), eliminationChoice = el('select');
    var eliminationLabel = el('label', '', 'Elimination type');
    eliminationLabel.htmlFor = eliminationChoice.id = 'tp-elimination';
    [['single', 'Single elimination'], ['double', 'Double elimination']].forEach(function (entry) {
      var option = el('option', '', entry[1]); option.value = entry[0]; eliminationChoice.appendChild(option);
    });
    eliminationChoice.value = elimination();
    eliminationWrap.appendChild(eliminationLabel); eliminationWrap.appendChild(eliminationChoice);
    startBox.appendChild(eliminationWrap);
    var formatHint = paragraph('');
    function describeFormat() {
      eliminationWrap.hidden = format.value !== 'knockout';
      formatHint.textContent = eliminationWrap.hidden ? 'Every team plays every other team once.' :
        eliminationChoice.value === 'double' ?
          'First loss sends a team to the second-chance bracket. A second loss knocks them out.' :
          'One loss and you’re out. Bracket spots are drawn at random.';
    }
    format.addEventListener('change', function () {
      if (!update(function (next) { next.format = format.value; }, '', null, true)) format.value = state.format || 'round-robin';
      var from = startBox.getBoundingClientRect().height;
      stopResize(startBox);
      describeFormat();
      resizeFrom(startBox, from);
      if (!eliminationWrap.hidden) enter(eliminationWrap, 4);
      enter(formatHint, 3);
    });
    eliminationChoice.addEventListener('change', function () {
      if (!update(function (next) { next.elimination = eliminationChoice.value; }, '', null, true)) eliminationChoice.value = elimination();
      describeFormat();
      enter(formatHint, 3);
    });
    describeFormat();
    startBox.appendChild(formatHint);
    var courtsWrap = el('div', 'field'), courts = el('select'), courtsLabel = el('label', '', 'Courts available');
    courtsLabel.htmlFor = courts.id = 'tp-courts';
    courtsWrap.appendChild(courtsLabel);
    for (var count = 1; count <= P.MAX_COURTS; count++) {
      var option = el('option', '', String(count)); option.value = String(count); courts.appendChild(option);
    }
    courts.value = String(state.courts);
    courts.addEventListener('change', function () {
      if (!update(function (next) { next.courts = Number(courts.value); }, '', null, true)) courts.value = String(state.courts);
    });
    courtsWrap.appendChild(courts); startBox.appendChild(courtsWrap);
    var start = button('Start tournament', function () {
      var courtsAvailable = Number(courts.value);
      update(function (next) {
        next.courts = courtsAvailable;
        next.format = format.value;
        next.elimination = eliminationChoice.value;
        var schedule = next.format !== 'knockout' ? rules.schedule :
          next.elimination === 'double' ? rules.doubleKnockout : rules.knockout;
        next.rounds = schedule(next.teams.length, courtsAvailable);
        next.shared = P.isAdmin() ? newShare() : null;
      }, 'Tournament started.', 'tp-round-title');
    }, 'primary');
    start.disabled = state.teams.length < 2 || waiting.length > 0;
    startBox.appendChild(paragraph(waiting.length ? 'Pair or remove anyone still waiting before you start.' : 'You need at least two teams.'));
    startBox.appendChild(start);
    content.appendChild(startBox);
  }

  function standings(complete) {
    var box = el('section', 'panel tp-panel');
    box.appendChild(el('h3', '', complete ? 'Final standings' : 'Standings'));
    box.appendChild(paragraph('Ranked by wins, then point differential. Exact ties share a place.'));
    var table = el('table', 'tp-standings'), head = el('thead'), row = el('tr');
    ['#', 'Team', 'W', 'L', '+/−'].forEach(function (text, i) {
      var th = el('th', '', text); th.scope = 'col';
      if (i > 1) th.setAttribute('aria-label', ['Wins', 'Losses', 'Point differential'][i - 2]);
      row.appendChild(th);
    });
    head.appendChild(row); table.appendChild(head);
    var body = el('tbody');
    rules.standings(state.teams.length, state.rounds).forEach(function (entry) {
      var tr = el('tr'), team = el('th'); team.appendChild(teamIdentity(entry.team));
      team.scope = 'row';
      tr.dataset.team = entry.team;
      tr.appendChild(el('td', '', entry.rank)); tr.appendChild(team);
      tr.appendChild(el('td', '', entry.wins)); tr.appendChild(el('td', '', entry.losses));
      tr.appendChild(el('td', '', (entry.diff > 0 ? '+' : '') + entry.diff));
      body.appendChild(tr);
    });
    table.appendChild(body); box.appendChild(table); return box;
  }

  function saveScore(matchIndex, winner, low) {
    var score = rules.scoreFor(winner, low);
    if (!score) return;
    var proposed = JSON.parse(JSON.stringify(state.rounds));
    var match = proposed[roundIndex].matches[matchIndex];
    if (!match.score || !match.recordedAt) match.recordedAt = Date.now();
    match.score = score;
    var cleared = state.format === 'knockout' ? rules.syncBracket(proposed) : 0;
    if (cleared && !window.confirm('Changing the winner will clear ' + cleared +
      (cleared === 1 ? ' later result that depends on this match.' : ' later results that depend on this match.') + ' Continue?')) return;
    var champion = rules.champion(state.teams.length, proposed, state.format);
    var crowned = champion !== null && champion !== rules.champion(state.teams.length, state.rounds, state.format);
    var editing = openScore;
    openScore = null;
    if (!update(function (next) {
      next.rounds = proposed;
      if (next.shared) next.shared.revision++;
    },
      (crowned ? 'Champion: ' + teamName(champion) + '.' : 'Final: ' + Math.max.apply(null, score) + '–' + low + '.') +
        (cleared ? ' Dependent results cleared.' : ''),
      'tp-edit-' + matchIndex, true, function () {
        repaintMatch(matchIndex, 'saved');
        repaintResults(champion);
        paintShare();
        if (state.shared) { retryAfter = 0; syncResults(); }
        if (window.DinkEaster) {
          if (crowned) window.DinkEaster.celebrateChampion();
          else if (champion === null) window.DinkEaster.stopChampion();
        }
      })) openScore = editing;
  }

  function losingScore(match, matchIndex, winner) {
    var loser = winner === 'a' ? 'b' : 'a';
    var current = rules.winnerOf(match) === match[winner] ? match.score[loser === 'a' ? 0 : 1] : null;
    var box = el('div', 'tp-score-picker');
    var hint = el('p', 'muted hint', 'What did ' + teamName(match[loser]) + ' score?');
    hint.id = 'tp-losing-' + matchIndex;
    hint.tabIndex = -1;
    box.appendChild(hint);
    var chips = el('div', 'scchips');
    chips.setAttribute('role', 'group');
    chips.setAttribute('aria-labelledby', hint.id);
    var more = el('div', 'scmore'), low = current >= 10 ? Math.min(current, rules.MAX_LOSING_SCORE) : 10;
    var amount = el('output', 'scval', low), note = el('p', 'muted');
    note.setAttribute('aria-live', 'polite');
    more.hidden = !(current >= 10);
    function refresh() {
      amount.textContent = String(low);
      note.textContent = teamName(match[winner]) + ' win ' + rules.winnerPoints(low) + '–' + low + '.';
      minus.disabled = low === 10;
      plus.disabled = low === rules.MAX_LOSING_SCORE;
    }
    function chip(n) {
      // Use the dedicated score-chip styles, not the generic dark-mode button fill.
      var b = el('button', '', n === 10 ? '10+' : String(n));
      b.type = 'button';
      b.addEventListener('click', function () {
        if (n < 10) { saveScore(matchIndex, winner, n); return; }
        var slot = document.getElementById('tp-match-' + matchIndex);
        var from = slot.getBoundingClientRect().height;
        stopResize(slot);
        var opening = more.hidden;
        more.hidden = false;
        b.setAttribute('aria-expanded', 'true');
        refresh();
        resizeFrom(slot, from);
        if (opening) enter(more, 5);
        focusTarget(save.id, true);
      });
      b.setAttribute('aria-pressed', String(n === 10 ? current >= 10 : current === n));
      if (n === 10) {
        b.setAttribute('aria-label', '10 or more');
        b.setAttribute('aria-expanded', String(!more.hidden));
        more.id = 'tp-deuce-' + matchIndex;
        b.setAttribute('aria-controls', more.id);
      }
      return b;
    }
    for (var i = 0; i <= 10; i++) chips.appendChild(chip(i));
    box.appendChild(chips);
    var minus = button('−', function () { low = Math.max(10, low - 1); refresh(); enter(amount, -3); }, 'small');
    minus.setAttribute('aria-label', 'One less');
    var plus = button('+', function () { low = Math.min(rules.MAX_LOSING_SCORE, low + 1); refresh(); enter(amount, 3); }, 'small');
    plus.setAttribute('aria-label', 'One more');
    var save = button('Save score', function () { saveScore(matchIndex, winner, low); }, 'small primary', 'tp-save-' + matchIndex);
    more.appendChild(minus); more.appendChild(amount); more.appendChild(plus);
    more.appendChild(save); more.appendChild(note);
    refresh();
    box.appendChild(more);
    return box;
  }

  function winnerCheck() {
    var mark = el('span', 'tp-winner-check', '✓');
    mark.setAttribute('aria-hidden', 'true');
    return mark;
  }

  function matchCard(match, matchIndex, needsWaves) {
    var card = el('section', 'tp-match');
    if (match.bye) {
      card.appendChild(el('h4', '', 'Bye'));
      card.appendChild(paragraph(teamName(rules.winnerOf(match)) + ' advance automatically.'));
      return card;
    }
    var label = 'Court ' + match.court;
    if (needsWaves) label = 'Wave ' + match.wave + ' · ' + label;
    if (state.format === 'knockout') label = rules.matchLabel(state.rounds, roundIndex, matchIndex) + ' · ' + label;
    card.appendChild(el('h4', '', label));
    if (match.a === null || match.b === null) {
      card.appendChild(paragraph(matchup(match)));
      card.appendChild(paragraph('Waiting for earlier results.'));
      return card;
    }
    var opened = openScore && openScore.match === matchIndex;
    if (match.score) {
      var final = el('p', 'tp-final', teamName(rules.winnerOf(match)) + ' win ' +
        Math.max.apply(null, match.score) + '–' + Math.min.apply(null, match.score));
      if (!opened) final.appendChild(winnerCheck());
      card.appendChild(final);
    }
    if (match.score && !opened) {
      card.appendChild(paragraph(matchup(match)));
      card.appendChild(button('Edit score', function () {
        setEditor(matchIndex, match.score[0] > match.score[1] ? 'a' : 'b');
      }, 'small', 'tp-edit-' + matchIndex));
      return card;
    }
    var prompt = el('p', 'muted hint', 'Tap the winning team.');
    prompt.tabIndex = -1;
    prompt.id = 'tp-winner-' + matchIndex;
    card.appendChild(prompt);
    var options = el('div', 'tp-fields');
    options.setAttribute('role', 'group');
    options.setAttribute('aria-labelledby', prompt.id);
    ['a', 'b'].forEach(function (side) {
      var selected = opened && openScore.winner === side;
      var choice = button(teamName(match[side]), function () {
        setEditor(matchIndex, side);
      }, 'tp-team ' + (selected ? 'primary' : ''), 'tp-team-' + matchIndex + '-' + side);
      choice.replaceChildren(teamIdentity(match[side]));
      choice.setAttribute('aria-pressed', String(Boolean(selected)));
      if (selected) choice.appendChild(winnerCheck());
      options.appendChild(choice);
    });
    card.appendChild(options);
    if (opened) {
      card.appendChild(losingScore(match, matchIndex, openScore.winner));
      card.appendChild(button('Cancel', function () {
        var winner = openScore.winner;
        openScore = null;
        repaintMatch(matchIndex, 'close');
        focusTarget((match.score ? 'tp-edit-' : 'tp-team-') + matchIndex + (match.score ? '' : '-' + winner), false);
      }, 'small ghost'));
    }
    return card;
  }

  function repaintMatch(index, kind) {
    var round = state.rounds[roundIndex], slot = document.getElementById('tp-match-' + index);
    var from = slot.getBoundingClientRect().height;
    stopResize(slot);
    var card = matchCard(round.matches[index], index, round.matches.some(function (m) { return m.wave > 1; }));
    slot.replaceChild(card, slot.firstChild);
    resizeFrom(slot, from);
    if (kind === 'edit') {
      enter(card.querySelector('.tp-team[aria-pressed=true]'), 0);
      enter(card.querySelector('.tp-score-picker'), 5);
    }
    if (kind === 'saved') enter(card.querySelector('.tp-final'), 4);
  }

  function setEditor(index, winner) {
    var previous = openScore;
    if (previous && previous.match === index && previous.winner === winner) return;
    openScore = { match: index, winner: winner };
    if (previous && previous.match !== index) repaintMatch(previous.match, 'close');
    repaintMatch(index, 'edit');
    focusTarget('tp-losing-' + index, true);
  }

  function roundName(index) {
    if (state.rounds[index].name) return state.rounds[index].name;
    var remaining = state.rounds.length - index;
    if (state.format !== 'knockout') return 'Round ' + (index + 1) + ' of ' + state.rounds.length;
    return remaining === 1 ? 'Final' : remaining === 2 ? 'Semifinals' :
      remaining === 3 ? 'Quarterfinals' : 'Round of ' + (state.rounds[index].matches.length * 2);
  }

  function matchup(match) {
    return (match.a === null ? 'TBD' : teamName(match.a)) + ' vs. ' +
      (match.b === null ? 'TBD' : teamName(match.b));
  }

  function teamRecords(complete) {
    var box = el('section', 'panel tp-panel');
    box.appendChild(el('h3', '', complete ? 'Final team records' : 'Team records'));
    box.appendChild(paragraph('See each team’s wins, losses, and bracket status.'));
    var table = el('table', 'tp-standings tp-records'), head = el('thead'), row = el('tr');
    ['Team', 'W', 'L', 'Status'].forEach(function (text, i) {
      var th = el('th', '', text); th.scope = 'col';
      if (i === 1 || i === 2) th.setAttribute('aria-label', i === 1 ? 'Wins' : 'Losses');
      row.appendChild(th);
    });
    head.appendChild(row); table.appendChild(head);
    var body = el('tbody'), champion = rules.champion(state.teams.length, state.rounds, state.format);
    var limit = elimination() === 'double' ? 2 : 1;
    var entries = rules.standings(state.teams.length, state.rounds);
    entries.sort(function (a, b) {
      function group(entry) { return entry.team === champion ? 0 : entry.losses >= limit ? 3 : entry.losses ? 2 : 1; }
      return group(a) - group(b) || b.wins - a.wins || a.team - b.team;
    });
    entries.forEach(function (entry) {
      var tr = el('tr'), team = el('th'); team.appendChild(teamIdentity(entry.team));
      team.scope = 'row'; tr.appendChild(team);
      tr.appendChild(el('td', '', entry.wins)); tr.appendChild(el('td', '', entry.losses));
      var status = entry.team === champion ? 'Champion' : entry.losses >= limit ? 'Eliminated' :
        entry.losses ? 'Second chance' : 'Undefeated';
      tr.appendChild(el('td', entry.team === champion ? 'tp-record-champ' : '', status));
      body.appendChild(tr);
    });
    table.appendChild(body); box.appendChild(table);
    return box;
  }

  function openBracketMatch(index, matchIndex) {
    roundIndex = index;
    activeView = 'games';
    openScore = null;
    render('phase');
    focusTarget(state.rounds[index].matches[matchIndex].score ? 'tp-edit-' + matchIndex : 'tp-winner-' + matchIndex, true);
  }

  function redrawBracket() {
    if (totals().scored) return;
    var proposed = rules.redrawKnockout(state.teams.length, state.courts, elimination() === 'double', state.rounds);
    if (!proposed) return;
    update(function (next) { next.rounds = proposed; }, 'Bracket redrawn. Teams and courts stayed the same.', null, true, function () {
      roundIndex = 0;
      bracketLane = 'upper';
      openScore = null;
      render('phase');
      focusTarget('tp-redraw', false);
    });
  }

  function totals() {
    var all = 0, scored = 0;
    state.rounds.forEach(function (round) {
      if (!rules.isRoundAvailable(round)) return;
      round.matches.forEach(function (m) { if (!m.bye) { all++; if (m.score) scored++; } });
    });
    return { all: all, scored: scored };
  }
  function resetButton(complete) {
    return button(complete ? 'New tournament' : 'Reset tournament', function () {
      if (sharing) {
        say('Wait for the current share to finish before starting over.', true);
        return;
      }
      var prompt = complete ? 'Start a new tournament?' : 'Reset this tournament?';
      prompt += state.shared && state.shared.ack ?
        ' This clears the bracket on this device. Already shared scores stay in Stats.' :
        ' This clears the bracket and any scores saved only on this device.';
      if (needsShare()) prompt += ' Unshared score changes on this device will be lost.';
      if (!window.confirm(prompt)) return;
      openScore = null;
      var changed = update(function (fresh) { Object.assign(fresh, blank()); }, 'Tournament cleared.', 'tp-today');
      if (changed && window.DinkEaster) window.DinkEaster.stopChampion();
    }, complete ? 'small tp-new' : 'small danger tp-reset', 'tp-reset');
  }
  function showChampion(banner, champion) {
    banner.hidden = champion === null;
    banner.textContent = '';
    if (banner.hidden) return;
    var trophy = el('span', 'tp-champion-icon', '🏆');
    trophy.setAttribute('aria-hidden', 'true');
    var words = el('span', 'tp-champion-body');
    words.appendChild(el('span', 'tp-champion-label', 'Tournament champions'));
    var championName = el('strong', 'tp-champion-name'); championName.appendChild(teamIdentity(champion)); words.appendChild(championName);
    banner.appendChild(trophy);
    banner.appendChild(words);
  }

  function repaintResults(champion) {
    var count = totals(), complete = count.scored === count.all;
    document.getElementById('tp-progress').textContent = count.scored + ' of ' + count.all + ' matches scored.';
    var banner = document.getElementById('tp-champion');
    var wasHidden = banner.hidden;
    showChampion(banner, champion);
    if (wasHidden && !banner.hidden) enter(banner, 8);
    var summary = document.getElementById('tp-summary'), positions = {};
    if (summary && motionOK()) {
      var oldTop = summary.getBoundingClientRect().top;
      Array.prototype.forEach.call(summary.querySelectorAll('[data-team]'), function (row) {
        positions[row.dataset.team] = row.getBoundingClientRect().top - oldTop;
      });
    }
    if (summary) {
      var nextSummary = standings(complete);
      nextSummary.id = summary.id;
      summary.parentNode.replaceChild(nextSummary, summary);
    }
    if (summary && motionOK()) {
      var newTop = nextSummary.getBoundingClientRect().top;
      Array.prototype.forEach.call(nextSummary.querySelectorAll('[data-team]'), function (row) {
        var distance = positions[row.dataset.team] - (row.getBoundingClientRect().top - newTop);
        if (Math.abs(distance) > 1) row.animate([
          { transform: 'translateY(' + Math.max(-120, Math.min(120, distance)) + 'px)' },
          { transform: 'none' }
        ], { duration: 200, easing: ease });
      });
    }
    document.getElementById('tp-next-round').disabled = roundIndex >= lastRound();
    var reset = document.getElementById('tp-reset');
    if (reset.classList.contains('tp-reset') === complete) reset.parentNode.replaceChild(resetButton(complete), reset);
  }

  function switchTournamentView(view, focusId) {
    if (activeView === view) return;
    activeView = view;
    if (view === 'bracket') bracketLane = window.DinkBracket.laneFor(state.rounds[roundIndex]);
    openScore = null;
    render('phase');
    focusTarget(focusId || 'tp-view-' + view, Boolean(focusId));
  }

  function active() {
    var count = totals(), complete = count.scored === count.all, isKnockout = state.format === 'knockout';
    var views = el('div', 'tp-br-lanes tp-view-switch');
    views.setAttribute('role', 'group');
    views.setAttribute('aria-label', 'Tournament view');
    var availableViews = isKnockout ? [['games', 'Games'], ['bracket', 'Bracket'], ['standings', 'Standings']] :
      [['games', 'Games'], ['standings', 'Standings']];
    availableViews.forEach(function (entry) {
      var choice = button(entry[1], function () {
        switchTournamentView(entry[0]);
      }, 'small', 'tp-view-' + entry[0]);
      choice.setAttribute('aria-pressed', String(activeView === entry[0]));
      views.appendChild(choice);
    });
    content.appendChild(views);
    var banner = el('button', 'tp-champion');
    banner.type = 'button';
    banner.id = 'tp-champion';
    banner.title = 'Replay trophy celebration';
    banner.addEventListener('click', function () {
      if (window.DinkEaster) window.DinkEaster.celebrateChampion();
    });
    showChampion(banner, rules.champion(state.teams.length, state.rounds, state.format));
    content.appendChild(banner);
    if (activeView === 'bracket') {
      var graphic = window.DinkBracket.render({
        rounds: state.rounds, round: roundIndex, roundName: roundName, teamName: teamName, teamIdentity: teamIdentity,
        double: elimination() === 'double', lane: bracketLane, smooth: motionOK(), openMatch: openBracketMatch,
        selectLane: function (lane) {
          if (bracketLane === lane) return;
          bracketLane = lane;
          render('phase');
          focusTarget('tp-br-lane-' + lane, false);
        }
      });
      var controls = el('div', 'tp-br-controls');
      if (!count.scored && state.teams.length > 2) {
        controls.appendChild(button('Redraw bracket', redrawBracket, 'small', 'tp-redraw'));
        controls.appendChild(paragraph('Keeps teams and courts. Available before scoring.'));
      } else if (count.scored) controls.appendChild(paragraph('The draw locks once a score is entered.'));
      else controls.appendChild(paragraph('With two teams there’s only one possible matchup.'));
      graphic.insertBefore(controls, graphic.children[1]);
      content.appendChild(graphic);
    } else if (activeView === 'standings') {
      content.appendChild(isKnockout ? teamRecords(complete) : standings(complete));
    } else {
      renderGames(count, complete, isKnockout);
    }
    var shared = el('section', 'tp-share');
    shared.id = 'tp-share';
    var note = paragraph('');
    note.id = 'tp-share-status'; note.setAttribute('role', 'status');
    shared.appendChild(note);
    shared.appendChild(button('Share saved results', shareOldResults, 'small', 'tp-share-retry'));
    content.appendChild(shared);
    paintShare();
    content.appendChild(resetButton(complete));
  }

  function renderGames(count, complete, isKnockout) {
    var box = el('section', 'panel tp-panel');
    var title = el('h3', '', roundName(roundIndex));
    title.id = 'tp-round-title'; title.tabIndex = -1; box.appendChild(title);
    var progress = paragraph(count.scored + ' of ' + count.all + ' matches scored.');
    progress.id = 'tp-progress';
    box.appendChild(progress);
    var round = state.rounds[roundIndex];
    if (round.type === 'grand') box.appendChild(paragraph('The undefeated team needs one win. If the second-chance team wins this game, both teams play a deciding rematch.'));
    if (round.type === 'reset') box.appendChild(paragraph('Both teams now have one loss. The winner of this game is the champion.'));
    if (round.bye !== null) box.appendChild(paragraph('Bye this round: ' + teamName(round.bye) + '.'));
    var needsWaves = round.matches.some(function (match) { return match.wave > 1; });
    round.matches.forEach(function (m, i) {
      var slot = el('div', 'tp-match-slot');
      slot.id = 'tp-match-' + i;
      slot.appendChild(matchCard(m, i, needsWaves));
      box.appendChild(slot);
    });
    var nav = el('div', 'row');
    function move(by) {
      var destination = roundIndex + by;
      if (destination < 0 || destination > lastRound()) return;
      roundIndex = destination;
      openScore = null;
      render(by > 0 ? 'next' : 'previous');
      focusTarget('tp-round-title', true);
      say('');
    }
    var previous = button('Previous round', function () { move(-1); }, 'small');
    var next = button('Next round', function () { move(1); }, 'small', 'tp-next-round');
    previous.disabled = roundIndex === 0; next.disabled = roundIndex >= lastRound();
    nav.appendChild(previous); nav.appendChild(next);
    if (isKnockout) nav.appendChild(button('View bracket', function () {
      switchTournamentView('bracket', 'tp-bracket-title');
    }, 'small ghost'));
    box.appendChild(nav); content.appendChild(box);
    if (!isKnockout) {
      var summary = standings(complete);
      summary.id = 'tp-summary';
      content.appendChild(summary);
    }
  }

  function render(reason) {
    var heights = {}, oldEntries = {};
    if (reason === 'setup' && motionOK()) {
      Array.prototype.forEach.call(content.querySelectorAll('[data-setup]'), function (p) {
        heights[p.dataset.setup] = p.getBoundingClientRect().height;
      });
      Array.prototype.forEach.call(content.querySelectorAll('[data-entry]'), function (row) { oldEntries[row.dataset.entry] = true; });
    }
    var graphic = content.querySelector('.tp-bracket');
    if (graphic) graphic.dispose();
    content.textContent = '';
    if (!state.rounds) { roundIndex = 0; activeView = 'games'; setup(); }
    else active();
    if (reason === 'setup') {
      Array.prototype.forEach.call(content.querySelectorAll('[data-setup]'), function (p) {
        if (heights[p.dataset.setup]) resizeFrom(p, heights[p.dataset.setup]);
      });
      Array.prototype.forEach.call(content.querySelectorAll('[data-entry]'), function (row) {
        if (!oldEntries[row.dataset.entry]) enter(row, 4);
      });
    } else if (reason) {
      enter(content.querySelector('.tp-panel'), reason === 'phase' ? 6 : 0,
        reason === 'next' ? 10 : reason === 'previous' ? -10 : 0);
    }
  }
  window.PB.tournament = {
    open: function (focus) {
      render();
      say('');
      syncResults();
      if (focus) document.getElementById('tournament-title').focus({ preventScroll: true });
    },
    refreshAccess: function () {
      var admin = P.isAdmin(), justSignedIn = admin && !sharingAdmin;
      sharingAdmin = admin;
      paintShare();
      if (justSignedIn) { retryAfter = 0; syncResults(); }
    },
    refreshRoster: function () {
      if (!panel.hidden && !state.rounds && !content.contains(document.activeElement)) render();
    }
  };
  if (!panel.hidden) window.PB.tournament.open(false);
  else syncResults();
  window.addEventListener('online', function () { syncResults(true); });
  document.addEventListener('visibilitychange', function () { if (!document.hidden) syncResults(); });
  setInterval(function () { if (!document.hidden) syncResults(); }, 45000);
})();
