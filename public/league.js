(function () {
  'use strict';
  var P = window.PB.store;
  var $ = function (id) { return document.getElementById(id); };
  var status = $('league-status'), summary = $('league-summary'), list = $('league-rows'), retry = $('league-retry');
  var admin = $('league-admin'), date = $('league-review-date'), reviewStatus = $('league-review-status');
  var selections = $('league-review-list'), actions = $('league-review-actions');
  var games = [], reviewRun = 0, busy = false, request, last = '';
  function node(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function stat(label, value) {
    var e = node('span');
    e.append(node('strong', '', value), document.createTextNode(' ' + label));
    return e;
  }
  function fmt(n) { return n.toLocaleString(); }
  function count(n, unit) { return stat(unit + (n === 1 ? '' : 's'), fmt(n)); }
  function render(data) {
    status.hidden = data.rows.length > 0;
    status.textContent = data.ratedGames
      ? 'No active players in the standings.'
      : 'No rated games yet. Standings will appear once the first league results are approved.';
    summary.hidden = !data.rows.length;
    $('league-provisional-note').hidden = !data.rows.some(function (p) { return p.provisional; });
    summary.replaceChildren(count(data.ratedGames, 'rated game'), count(data.rows.length, 'player'));
    var key = JSON.stringify(data.rows) + JSON.stringify(P.state().players.map(function (p) { return [p.id, p.appearance]; }));
    if (key === last) return;
    last = key;
    var open = new Set(Array.from(list.querySelectorAll('details[open]'), function (el) { return el.dataset.player; }));
    var active = document.activeElement;
    var activeCard = active.closest && active.closest('.league-player');
    var activeId = activeCard && list.contains(activeCard) ? activeCard.dataset.player : null;
    var focusTarget = active.classList.contains('elo-report-open') ? '.elo-report-open' : 'summary';
    var rank = 0, prev = null, frag = document.createDocumentFragment();
    data.rows.forEach(function (p, i) {
      var card = node('details', 'league-player');
      card.dataset.player = p.id;
      card.open = open.has(String(p.id));
      if (!p.provisional && p.elo !== prev) { rank = i + 1; prev = p.elo; }
      var bar = node('summary');
      bar.addEventListener('click', function () {
        card.classList.toggle('league-reveal', !card.open);
      });
      var name = node('span', 'league-name');
      var ident = window.PB.identity.node(p), copy = node('span', 'league-identity-copy');
      var line = node('span', 'league-identity-top');
      if (!p.provisional) line.appendChild(document.createTextNode(rank + '. '));
      line.appendChild(ident.querySelector('.profile-name'));
      copy.append(line, node('span', 'league-sub', p.wins + ' W · ' + p.losses + ' L'));
      ident.appendChild(copy); name.appendChild(ident);
      var elo = node('span', 'league-elo');
      elo.append(node('strong', '', fmt(p.elo)), node('span', '', p.provisional ? 'Provisional' : 'Elo (ranking)'));
      bar.append(name, elo);
      var detail = node('div', 'league-player-content');
      detail.append(stat('win rate', Math.round(100 * p.wins / p.games) + '%'),
        count(p.games, 'rated game'), count(p.sessions, 'play date'), count(p.partners, 'partner'));
      var expanded = node('div', 'league-player-expanded');
      var report = window.PB.eloReport.button(p.id, p.name, 'league');
      // Include the player in the button name when several standings cards are open.
      report.setAttribute('aria-label', 'View Elo (ranking) report for ' + p.name);
      window.PB.eloReport.bindDisclosure(card, bar, report);
      expanded.append(detail, report);
      card.append(bar, expanded);
      frag.append(card);
    });
    list.replaceChildren(frag);
    if (activeId) {
      var previous = list.querySelector('[data-player="' + activeId + '"] ' + focusTarget);
      if (previous) previous.focus({ preventScroll: true });
    }
  }
  function refresh() {
    if (request) return request;
    request = P.league().then(function (data) {
      retry.hidden = true;
      render(data);
    }).catch(function () {
      status.hidden = false;
      status.textContent = list.children.length ? 'Couldn’t refresh. Showing the last loaded standings.' : 'Couldn’t load the league standings.';
      retry.hidden = false;
    }).finally(function () { request = null; });
    return request;
  }
  function refreshAccess() {
    if (P.isAdmin()) { admin.hidden = false; return; }
    if (!admin.hidden) {
      admin.hidden = true;
      admin.open = false;
      clearReview();
      reviewStatus.textContent = '';
    }
  }

  function dayKey(d) {
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function names(side) { return side.map(function (p) { return p.name; }).join(' + '); }
  function picked() {
    return Array.from(selections.querySelectorAll('input:checked'), function (x) { return games[Number(x.value)]; }).filter(Boolean);
  }
  function updateActions() {
    var chosen = picked();
    $('league-check-new').disabled = busy || !games.some(function (g) { return !g.rated; });
    $('league-approve').disabled = busy || !chosen.some(function (g) { return !g.rated; });
    $('league-remove').disabled = busy || !chosen.some(function (g) { return !!g.rated; });
  }
  function clearReview() {
    ++reviewRun;
    games = [];
    actions.hidden = true;
    selections.replaceChildren();
  }
  function loadReview(doneMessage) {
    var range = P.statsRange(date.value);
    if (!range || !P.isAdmin()) return Promise.resolve();
    clearReview();
    var run = reviewRun;
    reviewStatus.textContent = 'Finding games…';
    return P.leagueReview(range).then(function (data) {
      if (run !== reviewRun || !P.isAdmin()) return;
      games = data.games;
      var label = games.length ? games.length + ' games found.' : 'No eligible pickup doubles on this date.';
      reviewStatus.textContent = (doneMessage ? doneMessage + ' ' : '') + label + (data.limited ? ' Showing up to 100 games.' : '');
      var rows = node('div', 'league-review-games');
      games.forEach(function (g, i) {
        var row = node('label', 'league-review-game');
        var check = node('input');
        check.type = 'checkbox';
        check.value = i;
        var text = node('span'); text.append(window.PB.identity.team(g.a, ' + '), document.createTextNode(' vs '), window.PB.identity.team(g.b, ' + '));
        text.append(node('span', 'league-sub', (g.score_a == null || g.score_b == null ? 'No final score' : g.score_a + '–' + g.score_b) +
          ' · ' + (g.rated ? 'Approved' : 'Not rated')));
        row.append(check, text);
        rows.append(row);
      });
      selections.replaceChildren(rows);
      actions.hidden = !games.length;
      updateActions();
    }).catch(function (err) {
      if (run === reviewRun) reviewStatus.textContent = err.message || 'Couldn’t find games.';
    });
  }
  function change(include) {
    if (busy || !P.isAdmin()) return;
    var selected = picked().filter(function (g) { return include !== Boolean(g.rated); });
    if (!selected.length) return;
    var n = selected.length, gamesLabel = n + (n === 1 ? ' game' : ' games');
    if (!window.confirm((include ? 'Add ' + gamesLabel + ' to' : 'Remove ' + gamesLabel + ' from') + ' the public League ratings?')) return;
    var run = reviewRun;
    busy = true;
    updateActions();
    P.leagueChange({
      include: include,
      games: selected.map(function (g) { return { id: g.id, revision: g.revision }; })
    }).then(function () {
      refresh();
      if (window.PB.refreshStats) window.PB.refreshStats();
      if (run === reviewRun) return loadReview(gamesLabel + (include ? ' added.' : ' removed.'));
    }).catch(function (err) {
      if (run === reviewRun) reviewStatus.textContent = err.message || 'Couldn’t update ratings.';
    }).finally(function () {
      busy = false;
      updateActions();
    });
  }

  retry.addEventListener('click', refresh);
  date.value = dayKey(new Date());
  date.addEventListener('change', function () { clearReview(); reviewStatus.textContent = ''; });
  $('league-review-form').addEventListener('submit', function (e) { e.preventDefault(); loadReview(); });
  selections.addEventListener('change', updateActions);
  $('league-check-new').addEventListener('click', function () {
    Array.from(selections.querySelectorAll('input')).forEach(function (x) { x.checked = !games[Number(x.value)].rated; });
    updateActions();
  });
  $('league-approve').addEventListener('click', function () { change(true); });
  $('league-remove').addEventListener('click', function () { change(false); });
  function ratingsChanged() {
    // A request started before the approval may still return the previous ratings.
    if (request) request.then(refresh);
    else refresh();
    if (admin.open && P.isAdmin() && (games.length || reviewStatus.textContent)) loadReview();
  }

  window.PB.league = { ratingsChanged: ratingsChanged, refresh: refresh, refreshAccess: refreshAccess, open: function () { refreshAccess(); refresh(); } };
  refreshAccess();
  if (!$('view-league').hidden && !$('league-standings').hidden) refresh();
})();
