(function () {
  'use strict';
  var P = window.PB.store;
  var panel = document.getElementById('tp-admin');
  var select = document.getElementById('tp-admin-event');
  var wrap = document.getElementById('tp-admin-select-wrap');
  var status = document.getElementById('tp-admin-status');
  var list = document.getElementById('tp-admin-games');
  var older = document.getElementById('tp-admin-older'), newer = document.getElementById('tp-admin-newer');
  var page = 0, request = 0, saving = false, editor = null, editorButton = null;
  var date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function button(text, fn, cls) {
    var b = el('button', 'btn small ' + (cls || ''), text);
    b.type = 'button';
    b.addEventListener('click', fn);
    return b;
  }

  function say(text, error) {
    status.textContent = text;
    status.classList.toggle('tp-admin-error', Boolean(error));
  }

  function showError(error) {
    say(error.message || 'Could not load shared results.', true);
  }

  function closeEditor(restoreFocus) {
    if (!editor) return;
    editor.remove();
    editor = null;
    editorButton.setAttribute('aria-expanded', 'false');
    if (restoreFocus) editorButton.focus({ preventScroll: true });
    editorButton = null;
  }

  function team(players) {
    return players.map(function (p) { return p.name; }).join(' + ');
  }

  function label(game) {
    var m = /^r([0-9]+)-m([0-9]+)$/.exec(game.id);
    return 'Round ' + (Number(m[1]) + 1) + ' · Match ' + (Number(m[2]) + 1);
  }

  function controlState() {
    select.disabled = saving;
    document.getElementById('tp-admin-refresh').disabled = saving;
    older.disabled = saving; newer.disabled = saving;
    Array.prototype.forEach.call(list.querySelectorAll('button,input'), function (node) { node.disabled = saving; });
  }

  function change(game, action, scores) {
    if (saving || !P.isAdmin()) return;
    var id = select.value;
    if (action === 'remove' && !window.confirm('Remove this game from shared Stats? You can restore it here later.')) return;
    if (action === 'score' && (scores[0] > scores[1] ? 'a' : 'b') !== game.winner &&
        !window.confirm('Change the winning team in shared Stats? The organizer’s bracket won’t be changed.')) return;
    var payload = {
      id: id, match: game.id, match_key: game.match_key, version: game.version,
      source_revision: game.source_revision, action: action
    };
    if (scores) { payload.score_a = scores[0]; payload.score_b = scores[1]; }
    saveChange(payload, action === 'remove' ? 'Game removed from Stats.' :
      action === 'restore' ? 'Game restored to Stats.' : 'Score updated in shared Stats.', game.id);
  }

  function changeVisibility(id, visibility) {
    if (saving || !P.isAdmin()) return;
    var restore = visibility.removed;
    if (!window.confirm(restore ? 'Restore this tournament to shared Stats? Individually removed games stay removed.' :
      'Remove this entire tournament from shared Stats? You can restore it here later.')) return;
    saveChange({ id: id, version: visibility.version, source_revision: visibility.source_revision,
      action: restore ? 'restore-tournament' : 'remove-tournament' },
      restore ? 'Tournament restored to Stats.' : 'Tournament removed from Stats.', 'tournament');
  }

  function saveChange(payload, notice, returnTo) {
    var id = payload.id, expected = request;
    saving = true;
    controlState();
    say('Saving…');
    P.adminTournamentChange(payload).then(function () {
      if (window.PB.refreshStats) window.PB.refreshStats();
      if (expected !== request || !P.isAdmin()) return;
      saving = false;
      controlState();
      loadGames(id, notice, returnTo);
    }).catch(function (error) {
      if (expected !== request || !P.isAdmin()) return;
      saving = false;
      controlState();
      if (error.code === 'TOURNAMENT_CHANGED') loadGames(id, error.message);
      else showError(error);
    });
  }

  function scoreField(name, value) {
    var field = el('label', 'field', name);
    var input = el('input');
    input.type = 'number'; input.inputMode = 'numeric';
    input.min = '0'; input.max = '42'; input.step = '1'; input.required = true;
    input.value = String(value);
    field.appendChild(input);
    return { field: field, input: input };
  }

  function edit(game, tile, editButton) {
    if (saving) return;
    if (editorButton === editButton) { closeEditor(true); return; }
    closeEditor(false);
    editorButton = editButton;
    editButton.setAttribute('aria-expanded', 'true');
    editor = el('form', 'tp-admin-editor');
    var a = scoreField(team(game.a), game.score_a), b = scoreField(team(game.b), game.score_b);
    var grid = el('div', 'tp-fields');
    grid.appendChild(a.field); grid.appendChild(b.field);
    editor.appendChild(grid);
    var actions = el('div', 'row');
    var save = el('button', 'btn small primary', 'Save correction');
    save.type = 'submit';
    actions.appendChild(save);
    actions.appendChild(button('Swap scores', function () {
      var score = a.input.value; a.input.value = b.input.value; b.input.value = score;
    }));
    actions.appendChild(button('Cancel', function () { closeEditor(true); }, 'ghost'));
    editor.appendChild(actions);
    editor.addEventListener('submit', function (e) {
      e.preventDefault();
      var scores = [a.input.valueAsNumber, b.input.valueAsNumber];
      if (scores[0] === scores[1]) { say('The score can’t end in a tie.', true); return; }
      change(game, 'score', scores);
    });
    tile.appendChild(editor);
    save.focus({ preventScroll: true });
  }

  function loadGames(id, notice, returnTo) {
    var stamp = ++request;
    closeEditor(false);
    list.textContent = '';
    if (!id) { say(notice || 'No shared tournaments yet.'); return; }
    say(notice || 'Loading results…');
    P.adminTournamentGames(id).then(function (data) {
      if (stamp !== request || !P.isAdmin()) return;
      say(notice || '');
      var visibility = data.visibility;
      if (visibility) {
        var option = select.options[select.selectedIndex];
        if (option) option.textContent = option.dataset.label + (visibility.removed ? ' · Removed' : '');
        var eventActions = el('div', 'row');
        var eventButton = button(visibility.removed ? 'Restore tournament' : 'Remove tournament',
          function () { changeVisibility(id, visibility); }, visibility.removed ? '' : 'tp-reset');
        eventActions.appendChild(eventButton);
        if (visibility.removed) eventActions.appendChild(el('span', 'muted hint', 'All games hidden from shared Stats'));
        list.appendChild(eventActions);
        if (returnTo === 'tournament') eventButton.focus({ preventScroll: true });
      }
      data.games.forEach(function (g) {
        var tile = el('section', 'tp-match tp-admin-match');
        tile.appendChild(el('h4', '', label(g)));
        var scores = el('div', 'tp-admin-score');
        scores.appendChild(el('span', g.winner === 'a' ? 'tp-admin-got-win' : '', team(g.a) + ' · ' + g.score_a));
        scores.appendChild(el('span', g.winner === 'b' ? 'tp-admin-got-win' : '', team(g.b) + ' · ' + g.score_b));
        tile.appendChild(scores);
        if (g.removed || g.version) tile.appendChild(el('p', 'muted hint', g.removed ? 'Removed from Stats' : 'Admin corrected'));
        var row = el('div', 'row'), focus;
        if (g.removed) {
          focus = button('Restore game', function () { change(g, 'restore'); });
          row.appendChild(focus);
        } else {
          focus = button('Edit score', function () { edit(g, tile, focus); });
          focus.setAttribute('aria-expanded', 'false');
          row.appendChild(focus);
          row.appendChild(button('Remove game', function () { change(g, 'remove'); }, 'tp-reset'));
        }
        tile.appendChild(row);
        list.appendChild(tile);
        if (returnTo === g.id) focus.focus({ preventScroll: true });
      });
    }).catch(function (error) { if (stamp === request && P.isAdmin()) showError(error); });
  }

  function loadPage(target) {
    if (saving || !P.isAdmin()) return;
    var stamp = ++request, previous = select.value;
    say('Loading tournaments…');
    closeEditor(false);
    list.textContent = '';
    select.disabled = true;
    older.disabled = true; newer.disabled = true;
    P.adminTournaments(target * 20).then(function (data) {
      if (stamp !== request || !P.isAdmin()) return;
      page = target;
      select.textContent = '';
      data.tournaments.forEach(function (event) {
        var sample = event.first_a && event.first_b ? ' · ' + event.first_a + ' / ' + event.first_b : '';
        var o = el('option', '', date.format(event.created_at) + ' · ' + event.games + ' ' +
          (event.games === 1 ? 'game' : 'games') + sample);
        o.value = event.id;
        o.dataset.label = o.textContent;
        if (event.removed) o.textContent += ' · Removed';
        select.appendChild(o);
      });
      if (data.tournaments.some(function (event) { return event.id === previous; })) select.value = previous;
      wrap.hidden = !data.tournaments.length;
      older.hidden = !data.hasMore;
      newer.hidden = page === 0;
      controlState();
      loadGames(select.value);
    }).catch(function (error) {
      if (stamp !== request || !P.isAdmin()) return;
      controlState();
      showError(error);
    });
  }

  function refreshAccess() {
    var allowed = P.isAdmin();
    if (!allowed && !panel.hidden) {
      ++request;
      saving = false; page = 0;
      panel.open = false;
      closeEditor(false);
      select.textContent = ''; list.textContent = ''; say('');
      older.hidden = true; newer.hidden = true; wrap.hidden = true;
      controlState();
    }
    panel.hidden = !allowed;
  }

  panel.addEventListener('toggle', function () { if (panel.open) loadPage(page); });
  select.addEventListener('change', function () { loadGames(select.value); });
  older.addEventListener('click', function () { loadPage(page + 1); });
  newer.addEventListener('click', function () { loadPage(Math.max(0, page - 1)); });
  document.getElementById('tp-admin-refresh').addEventListener('click', function () { loadPage(page); });
  window.PB.tournamentAdmin = { refreshAccess: refreshAccess };
  refreshAccess();
})();
