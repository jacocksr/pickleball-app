(function () {
  'use strict';
  var P = window.PB.store;
  var dialog = document.getElementById('eloReport');
  var title = document.getElementById('eloReportTitle');
  var status = document.getElementById('eloReportStatus');
  var content = document.getElementById('eloReportContent');
  var date = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric' });
  var serial = 0, launchButton, reportPageSize = 10;

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function svg(tag, attr, parent) {
    var e = document.createElementNS('http://www.w3.org/2000/svg', tag);
    Object.keys(attr).forEach(function (k) { e.setAttribute(k, attr[k]); });
    if (parent) parent.appendChild(e);
    return e;
  }
  function fmt(n) { return n.toLocaleString(); }
  function signed(n) { return n < 0 ? '−' + fmt(-n) : n > 0 ? '+' + fmt(n) : '0'; }
  function tone(n) { return n < 0 ? ' elo-down' : n > 0 ? ' elo-up' : ''; }
  function metric(list, label, value) {
    var item = el('div', 'elo-metric');
    item.append(el('dt', null, label), el('dd', null, value));
    list.appendChild(item);
  }

  function trend(data, latest) {
    var history = data.history, first = data.startingElo;
    var bounds = history.reduce(function (b, g) { return [Math.min(b[0], g.elo), Math.max(b[1], g.elo)]; }, [first, first]);
    var rough = Math.max((bounds[1] - bounds[0] + 12) / 4, 5);
    var pow = Math.pow(10, Math.floor(Math.log10(rough)));
    var step = [1, 2, 2.5, 5, 10].map(function (n) { return n * pow; }).find(function (n) { return n >= rough; });
    var bottom = Math.floor((bounds[0] - 4) / step) * step;
    var top = Math.ceil((bounds[1] + 4) / step) * step;
    var y = function (n) { return (top - n) / (top - bottom) * 100; };

    var card = el('figure', 'elo-trend');
    var cap = el('figcaption', 'elo-trend-cap');
    var startDay = date.format(history[0].ts), endDay = date.format(latest.ts);
    cap.append(el('h3', null, 'Rating trend'), el('p', 'muted', startDay === endDay ? startDay : startDay + ' to ' + endDay));
    var chart = el('div', 'elo-chart');
    var description = 'Elo (ranking) began at ' + fmt(first) + ' and ended at ' + fmt(latest.elo) + ' after ' + history.length + ' rated ' + (history.length === 1 ? 'game.' : 'games.');
    chart.setAttribute('role', 'img');
    chart.setAttribute('aria-label', description);
    var axes = el('div', 'elo-chart-axis');
    axes.setAttribute('aria-hidden', 'true');
    var canvas = svg('svg', { viewBox: '0 0 400 100', preserveAspectRatio: 'none', 'aria-hidden': 'true' });
    var defs = svg('defs', {}, canvas);
    var gradient = svg('linearGradient', { id: 'elo-trend-shade', x1: '0', x2: '0', y1: '0', y2: '1' }, defs);
    svg('stop', { offset: '0%', class: 'elo-shade' }, gradient);
    svg('stop', { offset: '100%', class: 'elo-shade elo-shade-end' }, gradient);
    for (var v = top; v >= bottom; v -= step) {
      var level = y(v);
      var tick = el('span', null, fmt(v));
      tick.style.top = level + '%';
      axes.appendChild(tick);
      svg('line', { x1: 0, y1: level, x2: 400, y2: level, class: 'elo-gridline' }, canvas);
    }
    var points = [[4, y(first)]].concat(history.map(function (g, i) {
      return [4 + 392 * (i + 1) / history.length, y(g.elo)];
    })).map(function (p) { return p.map(function (n) { return n.toFixed(2); }).join(','); }).join(' ');
    svg('polygon', { points: '4,100 ' + points + ' 396,100', fill: 'url(#elo-trend-shade)' }, canvas);
    svg('line', { x1: 0, y1: y(first), x2: 400, y2: y(first), class: 'elo-baseline' }, canvas);
    svg('polyline', { points: points, class: 'elo-trend-line' }, canvas);
    var plot = el('div', 'elo-plot');
    var dot = el('span', 'elo-latest-dot');
    dot.style.top = y(latest.elo) + '%';
    dot.setAttribute('aria-hidden', 'true');
    plot.append(canvas, dot);
    chart.append(axes, plot);
    var labels = el('div', 'elo-chart-labels');
    labels.append(el('span', null, 'Start'), el('span', null, 'Game ' + fmt(history.length)));
    var key = el('p', 'elo-chart-key', fmt(first) + ' starting Elo (ranking)');
    card.append(cap, chart, labels, key);
    return card;
  }

  function gameLog(games) {
    var history = el('details', 'elo-game-log');
    history.appendChild(el('summary', null, 'Game-by-game history · ' + fmt(games.length)));
    var table = el('table', 'elo-log-table');
    table.setAttribute('aria-label', 'Rated games, latest first. Scores are shown from this player’s side.');
    var head = el('thead');
    var header = el('tr');
    ['Date (ET)', 'Result', 'Elo (ranking) +/−', 'Elo (ranking)'].forEach(function (label) {
      var th = el('th', null, label);
      th.scope = 'col';
      header.appendChild(th);
    });
    head.appendChild(header);
    var rows = el('tbody');
    table.append(head, rows);
    history.appendChild(table);
    var page = 0, pages = Math.ceil(games.length / reportPageSize), pager = el('div', 'elo-log-pager');
    var previous = el('button', 'btn small', '‹ Newer'), next = el('button', 'btn small', 'Older ›');
    var range = el('span', null);
    previous.type = next.type = 'button';
    range.setAttribute('aria-live', 'polite');
    function showPage() {
      var start = page * reportPageSize, end = Math.min(start + reportPageSize, games.length), fragment = document.createDocumentFragment();
      for (var i = start; i < end; ++i) {
        var g = games[games.length - 1 - i], tr = el('tr'), outcome = el('td');
        outcome.append(el('strong', g.won ? 'elo-up' : 'elo-down', g.won ? 'W' : 'L'), document.createTextNode(' ' + g.scored + '–' + g.conceded));
        tr.append(el('td', null, date.format(g.ts)), outcome, el('td', tone(g.change).trim(), signed(g.change)), el('td', null, fmt(g.elo)));
        fragment.appendChild(tr);
      }
      rows.replaceChildren(fragment);
      previous.disabled = page === 0;
      next.disabled = page + 1 === pages;
      range.textContent = fmt(start + 1) + '–' + fmt(end) + ' of ' + fmt(games.length);
    }
    previous.addEventListener('click', function () { --page; showPage(); if (previous.disabled) next.focus(); });
    next.addEventListener('click', function () { ++page; showPage(); if (next.disabled) previous.focus(); });
    if (pages > 1) {
      pager.append(previous, range, next);
      history.appendChild(pager);
    }
    history.addEventListener('toggle', function () { if (history.open && !rows.children.length) showPage(); });
    return history;
  }

  function render(data, id) {
    title.replaceChildren(window.PB.identity.node({ id: id, name: data.name }));
    var p = data.player;
    if (!p) {
      content.appendChild(el('p', 'elo-no-games', 'No rated games yet. Your Elo (ranking) and chart will appear after an administrator adds a scored pickup doubles game to League ratings.'));
      return;
    }
    var latest = data.history[data.history.length - 1];
    var peak = data.history.reduce(function (best, g) { return Math.max(best, g.elo); }, data.history[0].elo);
    var net = p.elo - data.startingElo;
    var hero = el('section', 'elo-scorecard elo-gold');
    hero.id = 'elo-current-scorecard';
    var summary = el('div', 'elo-score-main');
    var rating = el('div', null);
    rating.append(el('p', 'stat-report-kicker', 'Current Elo (ranking)'), el('strong', 'elo-score', fmt(p.elo)));
    var tags = el('div', 'elo-tags');
    if (p.provisional) tags.appendChild(el('span', 'elo-tag', 'Provisional'));
    tags.appendChild(el('span', 'elo-tag' + tone(net), signed(net) + ' since start'));
    summary.append(rating, tags);
    var metrics = el('dl', 'elo-metrics');
    metric(metrics, 'Rated games', fmt(p.games));
    metric(metrics, 'Rated record', p.wins + ' W · ' + p.losses + ' L');
    metric(metrics, 'Win rate', Math.round(100 * p.wins / p.games) + '%');
    metric(metrics, 'Peak Elo (ranking)', fmt(peak));
    hero.append(makeFoil(), summary, metrics);
    var note = p.provisional
      ? 'Provisional until 10 rated games across 3 play dates with 3 partners. So far: ' + p.games + ' games, ' + p.sessions + ' dates, ' + p.partners + ' partners.'
      : p.sessions + ' play dates · ' + p.partners + ' different partners.';
    var notes = el('footer', 'elo-report-note');
    notes.append(el('p', null, note), el('p', null, 'Approved pickup doubles only. This is a Dink Teams rating, not DUPR.'));
    content.append(hero, trend(data, latest), gameLog(data.history), notes);
    watchGold(hero, true);
  }

  function load(id) {
    var run = ++serial;
    content.replaceChildren();
    status.textContent = 'Loading the latest ratings…';
    P.leagueReport(id).then(function (data) {
      if (run !== serial || !dialog.open) return;
      if (!data || typeof data.name !== 'string' || !Array.isArray(data.history)) throw new Error('Report is unavailable.');
      status.textContent = '';
      render(data, id);
    }).catch(function () {
      if (run !== serial || !dialog.open) return;
      status.textContent = 'Couldn’t load this report.';
      var retry = el('button', 'btn small', 'Try again');
      retry.type = 'button';
      retry.addEventListener('click', function () { load(id); dialog.querySelector('button').focus(); });
      content.replaceChildren(retry);
    });
  }

  // Watch real viewport visibility, including rows expanded below the fold.
  var motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  var gold = new Map();
  var threshold = .6;
  var goldObserver = window.IntersectionObserver && new IntersectionObserver(function (entries) {
    entries.forEach(function (entry) {
      var target = gold.get(entry.target.id);
      if (!target || target.el !== entry.target) return;
      target.visible = entry.isIntersecting && entry.intersectionRatio >= threshold;
      if (!target.card && (!entry.isIntersecting || entry.intersectionRatio < .2)) target.swept = false;
      scheduleSweep(target);
      scheduleStar(target);
    });
  }, { threshold: [0, .2, threshold], rootMargin: '0px 0px -66px 0px' }); // Leave room for the dock.

  function canGlint(target) {
    return target.visible && target.el.isConnected && !document.hidden && !motion.matches &&
      (target.card ? dialog.open : !document.querySelector('dialog[open]'));
  }

  function scheduleSweep(target) {
    if (!canGlint(target)) {
      clearTimeout(target.timer);
      target.timer = null;
      target.el.classList.remove('elo-sweeping');
      if (motion.matches || document.hidden) target.replayUntil = 0;
      return;
    }
    var replay = performance.now() < target.replayUntil;
    if (target.timer !== null || (!replay && (target.swept || target.summary))) return;
    target.timer = setTimeout(function () {
      target.timer = null;
      target.replayUntil = 0;
      if (!canGlint(target)) return;
      target.swept = true;
      target.el.classList.add('elo-sweeping');
    }, replay || target.card ? 90 : 500);
  }

  function cancelSweep(target) {
    clearTimeout(target.timer);
    target.timer = null;
    target.replayUntil = 0;
    target.el.classList.remove('elo-sweeping');
  }

  function replaySweep(el) {
    var target = el && gold.get(el.id);
    if (!target || target.el !== el || motion.matches) return;
    // Allow newly revealed content a moment to reach the observer's visible threshold.
    cancelSweep(target);
    target.replayUntil = performance.now() + 450;
    scheduleSweep(target);
  }

  function stopStar(target) {
    clearTimeout(target.starTimer);
    target.starTimer = null;
    if (target.star) target.star.remove();
    target.star = null;
  }

  // Every visible surface gets an independent, randomized cadence.
  function scheduleStar(target, afterGlint) {
    if (target.summary || !canGlint(target)) { stopStar(target); return; }
    if (target.star || target.starTimer !== null) return;
    var delay = (afterGlint ? 2100 : 1400) + Math.random() * (afterGlint ? 1600 : 1200);
    target.starTimer = setTimeout(function () {
      target.starTimer = null;
      if (!canGlint(target)) return;
      var side = Math.floor(Math.random() * 4);
      var along = (19 + Math.random() * 62).toFixed(1) + '%';
      var star = svg('svg', { viewBox: '0 0 20 20', class: 'elo-edge-star', 'aria-hidden': 'true', focusable: 'false' });
      star.style.left = side < 2 ? along : side === 2 ? '2px' : 'calc(100% - 2px)';
      star.style.top = side > 1 ? along : side === 0 ? '2px' : 'calc(100% - 2px)';
      star.style.setProperty('--elo-star-size', (10 + Math.random() * 3).toFixed(1) + 'px');
      svg('path', { d: 'M10 0.8 12.2 7.8 19.2 10 12.2 12.2 10 19.2 7.8 12.2 0.8 10 7.8 7.8Z' }, star);
      target.star = star;
      star.addEventListener('animationend', function () {
        if (target.star !== star) return;
        stopStar(target);
        scheduleStar(target, true);
      }, { once: true });
      target.el.appendChild(star);
    }, delay);
  }

  function watchGold(el, card, summary) {
    if (!goldObserver) return;
    var target = gold.get(el.id);
    if (target) {
      // A stats refresh can replace an element without revealing a new pill.
      goldObserver.unobserve(target.el);
      clearTimeout(target.timer);
      target.timer = null;
      target.replayUntil = 0;
      stopStar(target);
      target.el = el;
      if (card) target.swept = false;
    } else {
      target = { el: el, card: card, summary: summary, visible: false, swept: false,
        replayUntil: 0, timer: null, starTimer: null, star: null };
      gold.set(el.id, target);
    }
    goldObserver.observe(el);
    el.addEventListener('animationend', function (event) {
      if (event.animationName === 'eloMetalSweep') el.classList.remove('elo-sweeping');
    });
  }

  function syncGold() {
    gold.forEach(function (target) {
      scheduleSweep(target);
      scheduleStar(target);
    });
  }
  if (goldObserver) {
    var cleanup = new MutationObserver(function () {
      gold.forEach(function (target, id) {
        if (target.el.isConnected) return;
        clearTimeout(target.timer);
        stopStar(target);
        goldObserver.unobserve(target.el);
        gold.delete(id);
      });
    });
    cleanup.observe(document.querySelector('main'), { childList: true, subtree: true });
    cleanup.observe(content, { childList: true, subtree: true });
    document.addEventListener('visibilitychange', syncGold);
    document.addEventListener('close', syncGold, true);
    if (motion.addEventListener) motion.addEventListener('change', syncGold);
  }

  function makeFoil() {
    var foil = el('span', 'elo-foil');
    foil.setAttribute('aria-hidden', 'true');
    return foil;
  }

  function bindDisclosure(details, summary, button) {
    summary.id = button.id + '-summary';
    summary.classList.add('elo-disclosure-glint');
    summary.prepend(makeFoil());
    watchGold(summary, false, true);
    var open = details.open;
    details.addEventListener('toggle', function () {
      if (details.open === open) return;
      open = details.open;
      var leaving = gold.get((open ? summary : button).id);
      if (leaving) cancelSweep(leaving);
      replaySweep(open ? button : summary);
    });
  }

  function reportButton(id, name, source) {
    var button = el('button', 'elo-report-open elo-gold');
    var icon = el('span', 'elo-report-icon', '📈');
    var label = el('span', 'elo-report-open-label');
    var scope = el('small', 'elo-report-scope', 'All-time doubles');
    var arrow = el('span', 'elo-report-arrow');
    button.id = 'elo-report-entry-' + source + '-' + id;
    scope.id = button.id + '-scope';
    button.type = 'button';
    icon.setAttribute('aria-hidden', 'true');
    arrow.setAttribute('aria-hidden', 'true');
    button.setAttribute('aria-label', 'View Elo (ranking) report');
    button.setAttribute('aria-describedby', scope.id);
    button.setAttribute('aria-haspopup', 'dialog');
    label.append(el('strong', null, 'View Elo (ranking) report'), scope);
    button.append(makeFoil(), icon, label, arrow);
    button.addEventListener('click', function () {
      launchButton = button.id;
      title.replaceChildren(window.PB.identity.node({ id: id, name: name }));
      dialog.showModal();
      syncGold();
      dialog.scrollTop = 0;
      load(id);
    });
    watchGold(button, false);
    return button;
  }

  dialog.addEventListener('close', function () {
    ++serial;
    var target = document.getElementById(launchButton);
    if (target) {
      target.focus({ preventScroll: true });
      replaySweep(target);
    }
    launchButton = null;
  });
  window.PB.eloReport = { button: reportButton, bindDisclosure: bindDisclosure };
})();
