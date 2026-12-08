(function () {
  'use strict';
  var P = window.PB.store, rules = window.DinkTournamentRules;
  var key = 'dink-tournament-v1', maxPlayers = 32;
  var panel = document.getElementById('tournament');
  var casual = document.getElementById('casual-play');
  var toggle = document.getElementById('tournament-toggle');
  var content = document.getElementById('tournament-content');
  var status = document.getElementById('tournament-status');
  var state = load(), roundIndex = 0;

  function blank() { return { players: [], teams: [], rounds: null, courts: 1 }; }
  function load() {
    try {
      var saved = JSON.parse(localStorage.getItem(key));
      if (saved && Array.isArray(saved.players) && Array.isArray(saved.teams)) return saved;
    } catch (e) {}
    return blank();
  }
  function say(message, error) {
    status.textContent = message;
    status.className = 'status' + (error ? ' error' : '');
  }
  function update(change, message, focusId) {
    var next = JSON.parse(JSON.stringify(state));
    change(next);
    try { localStorage.setItem(key, JSON.stringify(next)); }
    catch (e) { say('Could not save on this device. Check browser storage and try again.', true); return; }
    state = next;
    render();
    if (focusId) {
      var target = document.getElementById(focusId);
      if (target && !target.disabled) target.focus();
      else document.getElementById('tournament-title').focus();
    }
    say(message || '');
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
        var li = el('li', 'tp-line', p.name);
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
    pairBox.appendChild(el('h3', '', '2. Set your teams'));
    pairBox.appendChild(paragraph('Add known pairs first, then shuffle the solo players. All teams stay together for the tournament.'));
    if (state.teams.length) {
      var teams = el('ul', 'tp-list');
      state.teams.forEach(function (team, i) {
        var li = el('li', 'tp-line', teamName(i));
        var undo = button('Unpair', function () {
          update(function (next) { next.teams.splice(i, 1); }, 'Pair removed. Both players are available again.', 'tp-first');
        }, 'small ghost');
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
      if (!a || !b || a === b) { say('Choose two different players.', true); (!a ? first.select : second.select).focus(); return; }
      var ids = [a, b].map(function (value) { return waiting.find(function (p) { return String(p.id) === value; }).id; });
      update(function (next) { next.teams.push({ ids: ids, shuffled: false }); }, 'Fixed team added.', 'tp-first');
    });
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
    startBox.appendChild(el('h3', '', '3. Start the round robin'));
    var courtsWrap = el('div', 'field'), courts = el('select'), courtsLabel = el('label', '', 'Courts available');
    courtsLabel.htmlFor = courts.id = 'tp-courts';
    courtsWrap.appendChild(courtsLabel);
    for (var count = 1; count <= P.MAX_COURTS; count++) {
      var option = el('option', '', String(count)); option.value = String(count); courts.appendChild(option);
    }
    courts.value = String(state.courts);
    courtsWrap.appendChild(courts); startBox.appendChild(courtsWrap);
    var start = button('Start tournament', function () {
      var courtsAvailable = Number(courts.value);
      update(function (next) {
        next.courts = courtsAvailable;
        next.rounds = rules.schedule(next.teams.length, courtsAvailable);
      }, 'Tournament started.', 'tp-round-title');
    }, 'primary');
    start.disabled = state.teams.length < 2 || waiting.length > 0;
    startBox.appendChild(paragraph(waiting.length ? 'Pair or remove anyone still waiting before you start.' : 'Each team plays every other team once. You need at least two teams.'));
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
      var tr = el('tr'), team = el('th', '', teamName(entry.team));
      team.scope = 'row';
      tr.appendChild(el('td', '', entry.rank)); tr.appendChild(team);
      tr.appendChild(el('td', '', entry.wins)); tr.appendChild(el('td', '', entry.losses));
      tr.appendChild(el('td', '', (entry.diff > 0 ? '+' : '') + entry.diff));
      body.appendChild(tr);
    });
    table.appendChild(body); box.appendChild(table); content.appendChild(box);
  }

  function matchCard(match, matchIndex) {
    var card = el('form', 'tp-match'), label = 'Court ' + match.court;
    if (state.rounds[roundIndex].matches.length > state.courts) label = 'Wave ' + match.wave + ' · ' + label;
    card.appendChild(el('h4', '', label));
    var fields = el('div', 'tp-fields');
    function scoreInput(team, score) {
      var wrap = el('label', 'tp-score', teamName(team)), input = el('input');
      input.type = 'text'; input.inputMode = 'numeric'; input.maxLength = 2;
      input.autocomplete = 'off'; input.placeholder = 'Score';
      if (score != null) input.value = String(score);
      wrap.appendChild(input); fields.appendChild(wrap); return input;
    }
    var a = scoreInput(match.a, match.score && match.score[0]), b = scoreInput(match.b, match.score && match.score[1]);
    card.appendChild(fields);
    var formActions = el('div', 'row'), id = 'tp-save-' + matchIndex;
    var save = el('button', 'btn small ' + (match.score ? '' : 'primary'), match.score ? 'Update score' : 'Save score');
    save.type = 'submit'; save.id = id;
    formActions.appendChild(save);
    if (match.score) formActions.appendChild(el('span', 'muted hint', 'Saved: ' + match.score.join('–')));
    card.appendChild(formActions);
    card.addEventListener('submit', function (event) {
      event.preventDefault();
      var score = rules.scorePair(a.value.trim(), b.value.trim());
      if (!score) {
        say('Enter two different whole-number scores from 0 to 99.', true);
        (!/^\d{1,2}$/.test(a.value.trim()) ? a : b).focus();
        return;
      }
      update(function (next) { next.rounds[roundIndex].matches[matchIndex].score = score; }, 'Score saved: ' + score.join('–') + '.', id);
    });
    return card;
  }

  function active() {
    var all = 0, scored = 0;
    state.rounds.forEach(function (round) { round.matches.forEach(function (m) { all++; if (m.score) scored++; }); });
    var box = el('section', 'panel tp-panel');
    var title = el('h3', '', 'Round ' + (roundIndex + 1) + ' of ' + state.rounds.length);
    title.id = 'tp-round-title'; title.tabIndex = -1; box.appendChild(title);
    box.appendChild(paragraph(scored + ' of ' + all + ' matches scored.'));
    var round = state.rounds[roundIndex];
    if (round.bye !== null) box.appendChild(paragraph('Bye this round: ' + teamName(round.bye) + '.'));
    round.matches.forEach(function (m, i) { box.appendChild(matchCard(m, i)); });
    var nav = el('div', 'row');
    function move(by) { roundIndex += by; render(); document.getElementById('tp-round-title').focus(); say(''); }
    var previous = button('Previous round', function () { move(-1); }, 'small');
    var next = button('Next round', function () { move(1); }, 'small');
    previous.disabled = roundIndex === 0; next.disabled = roundIndex === state.rounds.length - 1;
    nav.appendChild(previous); nav.appendChild(next); box.appendChild(nav); content.appendChild(box);
    standings(scored === all);
    content.appendChild(button(scored === all ? 'New tournament' : 'Reset tournament', function () {
      if (!window.confirm('Clear this tournament and its scores from this device?')) return;
      update(function (fresh) { Object.assign(fresh, blank()); }, 'Tournament cleared.', 'tp-today');
    }, 'small ghost'));
  }

  function render() {
    content.textContent = '';
    if (!state.rounds) { roundIndex = 0; setup(); }
    else active();
  }
  toggle.addEventListener('click', function () {
    var opening = panel.hidden;
    panel.hidden = !opening;
    casual.hidden = opening;
    toggle.setAttribute('aria-expanded', String(opening));
    toggle.textContent = opening ? 'Back to casual play' : 'Tournament mode';
    if (opening) {
      render(); say('');
      document.getElementById('tournament-title').focus();
      // The main app can finish loading its roster after the tournament is opened.
      if (!P.state().players.length) P.refresh().then(function () {
        if (!panel.hidden && !state.rounds && !content.contains(document.activeElement)) render();
      });
    }
  });
})();
