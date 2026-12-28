(function () {
  'use strict';
  var P = window.PB.store;
  var TABS = ['profile', 'players', 'stats', 'play', 'league', 'feed', 'more'];
  var TIMES = String.fromCharCode(215);
  var FLIP = String.fromCharCode(0x21C4);
  var MEDALS = [0x1F947, 0x1F948, 0x1F949].map(function (c) { return String.fromCodePoint(c); });
  var statFilter = 'all', statSource = 'all', statPeriod = null, statFx = [];
  var seen = {};
  var current = 'play';
  var toastTimer;
  var busy = false;
  var roundLoading = false;
  var lastSig = '';
  var editing = false;
  var errMode = false;
  var errPick = null;
  var errAnim = false;
  var errBusy = false;
  var lastErr = null;
  var statPlayer = null;
  var picked = null;
  var scoreOpen = null;
  var scoreIn = false;
  var scoreFresh = null;
  var scoreBusy = false;
  var histScore = null;
  var histIn = false;
  var calm = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

  function $(id) { return document.getElementById(id); }
  function h(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function identity(p, compact, stackedName) { return window.PB.identity.node(p, { compact: !!compact, stackedName: !!stackedName }); }
  function identityTeam(list, sep) { return window.PB.identity.team(list, sep, { compact: true }); }
  function rosterTint(root, identityNode) {
    root.classList.add('profile-identity', 'identity-roster-chip');
    root.dataset.color = identityNode.dataset.color;
  }
  function names(list) { return list.map(function (p) { return p.name; }).join(' & '); }
  function count(n, one, many) { return n + ' ' + (n === 1 ? one : many); }

  /* ---------- Ball bounce ---------- */
  function fold(a, L) {
    var m = ((a % (2 * L)) + 2 * L) % (2 * L);
    return m <= L ? m : 2 * L - m;
  }

  /* A closed path that leaves the rest point, bounces off the walls of a box with true reflections,
     and arrives back at the rest point. Built by unfolding the box into a straight line.
     Top and bottom walls always get more hits than left and right. */
  function loop(shape, x, y) {
    var W = shape.x1 - shape.x0, H = shape.y1 - shape.y0;
    var u = Math.min(Math.max(x - shape.x0, 0), W), v = Math.min(Math.max(y - shape.y0, 0), H);
    var an = Math.random() < 0.1 ? 4 : 2;
    var ni = an * (Math.random() < 0.5 ? -1 : 1);
    var nj = (an + 2 + 2 * Math.floor(Math.random() * 3)) * (Math.random() < 0.5 ? -1 : 1);
    var ts = [], m, k;
    for (m = 0; m < Math.abs(ni); m++) {
      k = ni > 0 ? m + 1 : -m;
      ts.push((k * W - u) / (ni * W));
    }
    for (m = 0; m < Math.abs(nj); m++) {
      k = nj > 0 ? m + 1 : -m;
      ts.push((k * H - v) / (nj * H));
    }
    ts.sort(function (a, b) { return a - b; });
    var pts = [{ x: x, y: y }];
    ts.forEach(function (t) {
      if (t <= 0 || t >= 1) return;
      pts.push({
        x: shape.x0 + fold(u + t * ni * W, W),
        y: shape.y0 + fold(v + t * nj * H, H)
      });
    });
    pts.push({ x: x, y: y });
    return pts;
  }

  /* Plays one random bounce inside the host element, then the ball glides back to rest. */
  function launch(host, mode) {
    if (!host || !host.animate || (calm && calm.matches)) return;
    var icon = host.querySelector('.ico');
    if (!icon) return;
    if (icon._ball) icon._ball.cancel();
    var ir = icon.getBoundingClientRect(), hr = host.getBoundingClientRect();
    var x = ir.left + ir.width / 2, y = ir.top + ir.height / 2;
    var dockMode = mode === 'dock';
    var pts, ballR, v0, minMs;
    if (dockMode) {
      /* Round button: run the same box bounce on a unit square, then bend the square into the circle
         so every wall hit lands on the rim and the ball still ends exactly at the center. */
      var R = hr.width / 2 - 16;
      var flip = Math.random() < 0.5;
      pts = loop({ x0: -1, x1: 1, y0: -1, y1: 1 }, 0, 0).map(function (p) {
        var sx = flip ? p.y : p.x, sy = flip ? p.x : p.y;
        return {
          x: x + sx * Math.sqrt(1 - sy * sy / 2) * R,
          y: y + sy * Math.sqrt(1 - sx * sx / 2) * R
        };
      });
      ballR = 11; v0 = 0.42 + Math.random() * 0.08; minMs = 400;
    } else {
      var m = 12;
      pts = loop({ x0: hr.left + m, x1: hr.right - m, y0: hr.top + m, y1: hr.bottom - m }, x, y);
      ballR = 9; v0 = 0.8 + Math.random() * 0.2; minMs = 700;
    }
    var cum = [0], total = 0, i;
    for (i = 1; i < pts.length; i++) {
      total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
      cum.push(total);
    }
    if (total < 1) return;
    var turns = Math.min(3, Math.max(1, Math.round(total / (2 * Math.PI * ballR) * 0.7))) * (Math.random() < 0.5 ? -1 : 1);
    var lastSeg = pts.length - 2;
    var tcum = [0], T = 0;
    /* Each bounce costs the ball some speed, and the last leg is a long ease-out glide home. */
    for (i = 0; i <= lastSeg; i++) {
      var seg = cum[i + 1] - cum[i];
      T += (i === lastSeg ? 1.7 : 1) * seg / (v0 * Math.pow(0.94, i));
      tcum.push(T);
    }
    var frames = pts.map(function (p, k) {
      return {
        transform: 'translate(' + (p.x - x).toFixed(1) + 'px,' + (p.y - y).toFixed(1) + 'px) rotate(' + (turns * 360 * cum[k] / total).toFixed(1) + 'deg)',
        offset: tcum[k] / T,
        easing: 'linear'
      };
    });
    frames[lastSeg].easing = 'ease-out';
    icon._ball = icon.animate(frames, { duration: Math.min(1700, Math.max(minMs, T)), fill: 'none' });
  }

  function toast(msg, err) {
    var t = $('toast');
    t.textContent = msg;
    t.className = 'toast show' + (err ? ' error' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.className = 'toast'; }, 2600);
  }

  function status(el, msg, ok) {
    el.textContent = msg;
    el.className = 'status' + (msg ? (ok ? ' ok' : ' error') : '');
  }

  function shake(input) {
    input.classList.remove('shake');
    void input.offsetWidth;
    input.classList.add('shake');
  }

  /* ---------- Play ---------- */
  function renderPlay() {
    var here = P.here();
    var n = here.length;
    $('count').textContent = count(n, 'player', 'players');
    renderCourts();
    renderTwoOne();
    renderRanked();

    var list = $('chips');
    list.innerHTML = '';
    var next = {};
    here.forEach(function (p) {
      var li = h('li', 'chip' + (seen[p.id] ? '' : ' new'));
      var ident = identity(p, false, true); rosterTint(li, ident); li.appendChild(ident);
      var b = h('button', null, TIMES);
      b.type = 'button';
      b.setAttribute('aria-label', 'Remove ' + p.name + ' from today');
      b.addEventListener('click', function () {
        li.classList.add('leaving');
        setTimeout(function () { P.setHere(p.id, false); renderPlay(); renderRoster(); }, 200);
      });
      li.appendChild(b);
      list.appendChild(li);
      next[p.id] = 1;
    });
    seen = next;
    $('empty').hidden = n > 0;
    $('clearToday').disabled = n === 0;

    var away = P.away();
    $('regWrap').hidden = away.length === 0;
    var regs = $('regulars');
    regs.innerHTML = '';
    away.forEach(function (p) {
      var b = h('button', 'reg'); var ident = identity(p, true, true); rosterTint(b, ident);
      var plus = h('span', 'reg-add-mark', '+'); plus.setAttribute('aria-hidden', 'true');
      b.append(plus, ident); b.setAttribute('aria-label', 'Add ' + p.name + ' to today');
      b.type = 'button';
      b.addEventListener('click', function () {
        var r = P.setHere(p.id, true);
        if (!r.ok) toast(r.msg, true);
        renderPlay(); renderRoster();
      });
      regs.appendChild(b);
    });
    var dl = $('awayList');
    dl.innerHTML = '';
    away.forEach(function (p) { var o = document.createElement('option'); o.value = p.name; dl.appendChild(o); });

    $('shuffle').disabled = n < P.MIN || roundLoading;
    if ($('staleHint')) updateShuffleUi();
    var pv = $('preview');
    if (n < P.MIN) {
      pv.textContent = 'Add ' + count(P.MIN - n, 'more player', 'more players') + ' to start.';
    } else {
      var pl = P.plan(n, P.courts()), parts = [];
      if (pl.doubles) parts.push(count(pl.doubles, 'doubles match', 'doubles matches'));
      if (pl.twoOne) parts.push('1 match of 2 vs 1');
      if (pl.singles) parts.push('1 singles match');
      if (pl.waiting) parts.push(pl.waiting + ' waiting');
      pv.textContent = parts.join(' \u00b7 ');
    }
  }

  /* ---------- Courts and rounds ---------- */
  function buildCourts() {
    var box = h('div', 'courts row');
    box.appendChild(h('span', 'muted', 'Courts available'));
    var down = h('button', 'btn small', '\u2212');
    down.type = 'button';
    down.id = 'courtsDown';
    down.setAttribute('aria-label', 'Fewer courts');
    var val = h('span', 'pill');
    val.id = 'courtsVal';
    val.setAttribute('aria-live', 'polite');
    var up = h('button', 'btn small', '+');
    up.type = 'button';
    up.id = 'courtsUp';
    up.setAttribute('aria-label', 'More courts');
    down.addEventListener('click', function () { P.setCourts(P.courts() - 1); renderPlay(); });
    up.addEventListener('click', function () { P.setCourts(P.courts() + 1); renderPlay(); });
    box.appendChild(down);
    box.appendChild(val);
    box.appendChild(up);
    var pv = $('preview');
    pv.parentNode.insertBefore(box, pv);
  }

  function renderCourts() {
    var c = P.courts();
    $('courtsVal').textContent = c ? count(c, 'court', 'courts') : 'No limit';
    $('courtsDown').disabled = c <= 0;
    $('courtsUp').disabled = c >= P.MAX_COURTS;
  }

  /* With 3, 7, 11... players, a switch turns "singles plus one waiting" into one match of 2 vs 1 so
     everyone plays. It only shows when it would change the plan. */
  function buildTwoOne() {
    var box = h('div', 'courts row');
    box.id = 'twoOneRow';
    box.appendChild(h('span', 'muted', 'Play 2 vs 1 so no one waits'));
    var sw = h('label', 'switch');
    var cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.id = 'twoOneCb';
    cb.setAttribute('aria-label', 'Play one match of 2 vs 1 so no one waits, instead of singles with one player waiting');
    cb.addEventListener('change', function () {
      P.setTwoOne(cb.checked);
      renderPlay();
      var r = P.state().round;
      if (r && !P.hasResults()) toast('Tap Re-deal teams to use this.');
    });
    sw.appendChild(cb);
    sw.appendChild(h('span', 'slider'));
    box.appendChild(sw);
    var pv = $('preview');
    pv.parentNode.insertBefore(box, pv);
  }

  function renderTwoOne() {
    var ok = P.canTwoOne(P.here().length, P.courts());
    $('twoOneRow').style.display = ok ? '' : 'none';
    $('twoOneCb').checked = P.twoOne();
  }

  function buildRanked() {
    var card = h('label', 'ranked-shuffle');
    card.id = 'rankedShuffle';
    var content = h('span', 'ranked-copy');
    var title = h('strong', 'ranked-title');
    title.innerHTML = '<svg class="ico" aria-hidden="true"><use href="#i-trophy"/></svg>';
    title.appendChild(document.createTextNode('Elo-balanced shuffle'));
    var hint = h('span', 'muted ranked-hint');
    hint.id = 'rankedHint';
    content.append(title, hint);
    var sw = h('span', 'switch'), cb = h('input');
    cb.type = 'checkbox';
    cb.id = 'rankedCb';
    cb.setAttribute('aria-label', 'Elo-balanced shuffle');
    cb.setAttribute('aria-describedby', 'rankedHint');
    cb.addEventListener('change', function () {
      P.setRanked(cb.checked);
      renderRanked();
      updateShuffleUi();
    });
    sw.append(cb, h('span', 'slider'));
    card.append(content, sw);
    var pv = $('preview');
    pv.parentNode.insertBefore(card, pv);
    var message = h('p', 'muted hint ranked-status');
    message.id = 'rankedStatus';
    message.setAttribute('role', 'status');
    message.hidden = true;
    pv.parentNode.insertBefore(message, pv.nextSibling);
  }

  function renderRanked() {
    var on = P.ranked();
    $('rankedCb').checked = on;
    $('rankedCb').disabled = roundLoading;
    $('rankedShuffle').classList.toggle('on', on);
    $('rankedHint').textContent = on
      ? 'Mix players and balance doubles by Elo (ranking). New players start at 1,000.'
      : 'Variety first: rotate partners and opponents.';
    var r = P.state().round;
    if (!roundLoading) {
      $('rankedStatus').hidden = !r || !!r.ranked === on;
      $('rankedStatus').textContent = 'Applies to the next shuffle.';
    }
  }

  function buildSkip() {
    var b = h('button', 'btn small ghost', 'Next round');
    b.type = 'button';
    b.id = 'skipRound';
    b.style.display = 'none';
    b.setAttribute('aria-label', 'Next round without logging a result');
    b.addEventListener('click', function () { runRound('next'); });
    $('shuffle').parentNode.appendChild(b);
    var e = h('button', 'btn small ghost', 'Edit teams');
    e.type = 'button';
    e.id = 'editTeams';
    e.style.display = 'none';
    e.addEventListener('click', function () {
      editing = !editing;
      errMode = false;
      errPick = null;
      picked = null;
      renderResults(false);
    });
    $('shuffle').parentNode.appendChild(e);
    var x = h('button', 'btn small errpill', 'Errors');
    x.type = 'button';
    x.id = 'errBtn';
    x.style.display = 'none';
    x.setAttribute('aria-pressed', 'false');
    x.addEventListener('click', function () {
      errMode = !errMode;
      errPick = null;
      errAnim = false;
      lastErr = null;
      editing = false;
      picked = null;
      renderResults(false);
    });
    $('shuffle').parentNode.appendChild(x);
    var restart = h('button', 'btn small rotation-restart', '↻ Restart rotation');
    restart.id = 'restartRotation';
    restart.type = 'button';
    restart.hidden = true;
    restart.setAttribute('aria-controls', 'rotationConfirm');
    restart.setAttribute('aria-expanded', 'false');
    var wrap = h('div', 'account-inline rotation-confirm');
    wrap.id = 'rotationConfirm';
    wrap.inert = true;
    wrap.setAttribute('aria-hidden', 'true');
    var inner = h('div', 'account-inline-inner');
    var panel = h('div', 'account-inline-panel');
    panel.appendChild(h('p', 'muted hint', "Start a new pairing cycle? Current matchups will be replaced and any unlogged games will not be saved. Today's players, recorded results, scores and Elo (ranking) stay intact."));
    var actions = h('div', 'row');
    var yes = h('button', 'btn primary small', 'Start fresh');
    yes.id = 'restartRotationYes';
    yes.type = 'button';
    var no = h('button', 'btn small', 'Cancel');
    no.id = 'restartRotationNo';
    no.type = 'button';
    actions.append(yes, no);
    panel.appendChild(actions);
    inner.appendChild(panel);
    wrap.appendChild(inner);
    restart.addEventListener('click', function () { showRestart(!wrap.classList.contains('open')); });
    no.addEventListener('click', function () { showRestart(false); restart.focus(); });
    yes.addEventListener('click', function () { runRound('restart'); });
    $('shuffle').parentNode.append(restart, wrap);
    var s = h('p', 'muted hint', 'Lineup changed. Re-deal if unplayed, or choose Next round if you played.');
    s.id = 'staleHint';
    s.hidden = true;
    s.setAttribute('role', 'status');
    $('results').parentNode.insertBefore(s, $('results'));
  }

  function showRestart(open) {
    var panel = $('rotationConfirm');
    panel.classList.toggle('open', open);
    panel.inert = !open;
    panel.setAttribute('aria-hidden', String(!open));
    $('restartRotation').setAttribute('aria-expanded', String(open));
  }

  function updateShuffleUi() {
    var r = P.state().round;
    var can = !!r && !P.hasResults();
    var lbl = 'Shuffle teams';
    if (r) lbl = P.hasResults() ? 'Next round' : 'Re-deal teams';
    $('shuffleLbl').textContent = roundLoading ? 'Checking rankings…' : lbl;
    $('shuffle').disabled = P.here().length < P.MIN || roundLoading;
    $('skipRound').style.display = can ? '' : 'none';
    $('skipRound').disabled = roundLoading || P.here().length < P.MIN;
    $('editTeams').disabled = roundLoading;
    $('errBtn').disabled = roundLoading;
    var restart = $('restartRotation');
    restart.hidden = !r;
    restart.disabled = roundLoading || P.here().length < P.MIN;
    $('restartRotationYes').disabled = restart.disabled;
    $('restartRotationNo').disabled = roundLoading;
    if (!r || P.here().length < P.MIN) showRestart(false);
    var eb = $('editTeams');
    eb.style.display = can ? '' : 'none';
    eb.textContent = editing ? 'Done editing' : 'Edit teams';
    eb.setAttribute('aria-pressed', String(editing));
    $('staleHint').hidden = !P.stale();
    var xb = $('errBtn');
    xb.style.display = r ? '' : 'none';
    xb.textContent = errMode ? 'Done with errors' : 'Errors';
    xb.setAttribute('aria-pressed', errMode ? 'true' : 'false');
  }

  function runRound(kind) {
    if (busy || scoreBusy || errBusy || roundLoading || P.here().length < P.MIN) return;
    var r = P.state().round;
    if (kind !== 'restart') showRestart(false);
    if (kind === 'redeal' && r && r.edited && !window.confirm('Re-deal will replace the changes you made by hand. Continue?')) return;
    function apply(ratings) {
      var round = kind === 'restart' ? P.restartRotation(ratings) : kind === 'redeal' ? P.redeal(ratings) : P.nextRound(false, ratings);
      if (!round) return;
      var restoreRestartFocus = kind === 'restart' && $('rotationConfirm').contains(document.activeElement);
      showRestart(false);
      if (kind === 'restart') {
        if (restoreRestartFocus) $('shuffle').focus({ preventScroll: true });
        toast('Fresh rotation started.');
      }
      editing = false;
      errMode = false;
      errPick = null;
      picked = null;
      scoreOpen = null;
      renderRanked();
      launch($('shuffle'), 'pill');
      renderResults(true);
      var first = $('results').firstChild;
      if (first && first.scrollIntoView) first.scrollIntoView({ behavior: calm && calm.matches ? 'auto' : 'smooth', block: 'start' });
    }
    if (!P.ranked()) { apply(); return; }
    // Get authoritative current doubles Elo before every ranked deal. Failed
    // requests must not consume a round or masquerade as a balanced shuffle.
    function lineupKey() {
      return JSON.stringify([P.here().map(function (p) { return p.id; }), P.courts(), P.twoOne(), P.state().round]);
    }
    var expected = lineupKey();
    roundLoading = true;
    renderRanked();
    updateShuffleUi();
    $('rankedStatus').hidden = false;
    $('rankedStatus').textContent = 'Getting the latest League Elo (ranking)…';
    var timer;
    Promise.race([P.league(), new Promise(function (_, reject) {
      timer = setTimeout(function () { reject(new Error('Rankings timed out.')); }, 8000);
    })]).then(function (data) {
      if (!data || !Array.isArray(data.rows)) throw new Error('Rankings unavailable.');
      if (expected !== lineupKey() || busy || scoreBusy || errBusy) throw new Error('Lineup changed.');
      var ratings = Object.create(null);
      data.rows.forEach(function (p) { if (Number.isFinite(p.elo)) ratings[p.id] = p.elo; });
      roundLoading = false;
      apply(ratings);
    }).catch(function (e) {
      roundLoading = false;
      renderRanked();
      updateShuffleUi();
      $('rankedStatus').hidden = false;
      $('rankedStatus').textContent = e.message === 'Lineup changed.'
        ? 'Lineup changed. Tap shuffle again.'
        : 'Could not load rankings. Try again or turn off Elo balancing.';
    }).finally(function () { clearTimeout(timer); });
  }

  function matchTitle(r, m, i, dn) {
    var kind = m.type === 'doubles' ? 'Doubles' : (m.type === 'twoone' ? '2 vs 1' : 'Singles');
    if (r.courts > 0) return 'Court ' + (i + 1) + ' \u00b7 ' + kind;
    return m.type === 'doubles' ? 'Doubles ' + dn : kind;
  }

  function pickBtn(p) {
    var on = picked === p.id;
    var b = h('button', 'btn small ' + (on ? 'primary' : 'ghost')); b.appendChild(identity(p, true));
    b.type = 'button';
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    b.addEventListener('click', function () {
      if (!picked) { picked = p.id; }
      else if (picked === p.id) { picked = null; }
      else {
        var res = P.swap(picked, p.id);
        picked = null;
        if (!res.ok) toast(res.msg, true);
        else toast('Players swapped');
      }
      renderResults(false);
    });
    return b;
  }

  function renderEdit() {
    var box = $('results');
    box.innerHTML = '';
    var r = P.state().round;
    if (!r) return;
    box.appendChild(h('p', 'muted hint', picked ? 'Now tap the player to swap with.' : 'Tap one player, then tap another to swap them. Waiting players can swap onto a court. Tap Done editing when finished.'));
    var dn = 0;
    r.matches.forEach(function (m, i) {
      if (m.type === 'doubles') dn++;
      var card = h('article', 'match');
      card.appendChild(h('h3', null, matchTitle(r, m, i, dn)));
      var sides = h('div', 'sides');
      ['a', 'b'].forEach(function (side, k) {
        var col = h('div', 'side ' + side);
        m[side].forEach(function (p) { col.appendChild(pickBtn(p)); });
        sides.appendChild(col);
        if (k === 0) sides.appendChild(h('div', 'vs', 'vs'));
      });
      card.appendChild(sides);
      box.appendChild(card);
    });
    if (r.waiting.length) {
      var c = h('article', 'match sitcard');
      c.appendChild(h('h3', null, 'Waiting'));
      var row = h('div', 'row');
      r.waiting.forEach(function (p) { row.appendChild(pickBtn(p)); });
      c.appendChild(row);
      box.appendChild(c);
    }
  }

  /* ---------- Scores (optional) ---------- */
  function gameById(id) { return P.state().games.filter(function (g) { return g.id === id; })[0] || null; }

  /* Pops each element in with a small overshoot, one after another. */
  function popIn(list) {
    if (calm && calm.matches) return;
    list.forEach(function (el, i) {
      if (!el.animate) return;
      el.animate([
        { transform: 'scale(0.6)', opacity: 0 },
        { transform: 'scale(1.08)', opacity: 1, offset: 0.7 },
        { transform: 'scale(1)', opacity: 1 }
      ], { duration: 380, delay: i * 70, easing: 'cubic-bezier(.22,.61,.36,1)', fill: 'backwards' });
    });
  }

  function popNum(el) {
    if (!el || !el.animate || (calm && calm.matches)) return;
    el.animate([{ transform: 'scale(1.35)' }, { transform: 'scale(1)' }], { duration: 260, easing: 'cubic-bezier(.22,.61,.36,1)' });
  }

  /* The score box for one finished game. The winner's points follow from the losing score, so that is all you pick:
     the winner has 11, or two more than the loser once the loser reaches 10. */
  function scorePanel(g, onClose, onSaved, scope) {
    scope=scope||'play';
    var box = h('div', 'score score-compact');
    box.dataset.scoreGame = g.id;
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', 'Final score');
    var loser = g.winner === 'a' ? 'b' : 'a';
    var cur = g['score_' + loser], scored = cur != null && g['score_' + g.winner] != null;
    var closing = false, saving = false, restoreFocus = false, adjacentControls = new Map();
    var top = h('div', 'sctop');
    var title = h('b', null, 'Final score');
    var preview = h('span', 'scpreview', scored ? g['score_' + g.winner] + '–' + cur : '');
    preview.hidden = !scored;
    preview.setAttribute('aria-live', 'polite');
    preview.setAttribute('aria-label', scored ? 'Current final score ' + preview.textContent : 'Final score');
    var done = h('button', 'dpill score-done', scored ? 'Done' : 'Skip');
    done.type = 'button';
    done.setAttribute('aria-label', scored ? 'Done editing score' : 'Skip score');
    function close() {
      if (closing || saving) return;
      closing = true;
      var focus=restoreFocus||box.contains(document.activeElement);
      // A fast tap should not compete with the opening animation.
      if(box.getAnimations)box.getAnimations().forEach(a=>a.cancel());
      box.style.overflow='';
      if(!box.isConnected){onClose(false);return;}
      slide(box,false,function(){onClose(focus);});
    }
    done.addEventListener('click', close);
    top.append(title, preview, done);
    box.appendChild(top);

    var prompt=h('p','muted hint score-prompt','What did ' + names(g[loser]) + ' score?');
    prompt.id=scope+'-score-losing-'+g.id;prompt.tabIndex=-1;
    box.appendChild(prompt);
    var chips = h('div', 'scchips');
    chips.setAttribute('role', 'group');
    chips.setAttribute('aria-labelledby', prompt.id);
    var more = h('div', 'scmore');
    more.id=scope+'-score-more-'+g.id;
    var val = cur != null && cur >= 10 ? cur : 10;
    var out = h('output', 'scval', String(val));
    var note = h('span', 'muted', '');
    note.setAttribute('aria-live','polite');

    function mark(low) {
      Array.prototype.forEach.call(chips.querySelectorAll('button'), function (b) {
        var n = Number(b.getAttribute('data-low'));
        b.setAttribute('aria-pressed', (n === 10 ? low >= 10 : n === low) ? 'true' : 'false');
      });
    }
    function showStep() {
      out.textContent = String(val);
      note.textContent = 'Final: ' + P.winnerPoints(val) + '–' + val + ' · Win by 2';
      minus.disabled = saving || val === 10;
      plus.disabled = saving || val === 40;
    }
    function setSaving(value) {
      saving=value;
      box.setAttribute('aria-busy',String(value));
      box.querySelectorAll('button').forEach(b=>b.disabled=value);
      // Feed score entry shares a card with winner, removal and Elo actions.
      // Keep those mutations from racing the score request.
      if(value&&scope==='feed'){
        var actions=box.closest('.history-actions');
        if(actions)actions.querySelectorAll('button').forEach(function(b){
          if(!box.contains(b)){adjacentControls.set(b,b.disabled);b.disabled=true;}
        });
      }else if(!value){
        adjacentControls.forEach((disabled,b)=>{b.disabled=disabled;});adjacentControls.clear();
      }
      showStep();
    }
    function choose(low) {
      if (busy || scoreBusy || closing) return;
      restoreFocus=box.contains(document.activeElement);scoreBusy = true;setSaving(true);
      P.setScore(g.id, low).then(function (res) {
        scoreBusy = false;setSaving(false);
        if (!res.ok) { toast(res.msg, true); return; }
        preview.hidden=false;
        preview.textContent=String(res[g.winner])+'–'+String(res[loser]);
        preview.setAttribute('aria-label','Final score '+preview.textContent);
        popNum(preview);mark(low);
        if(onSaved)onSaved(res);
        // Saving a losing score completes the interaction, just like Tournament.
        // Briefly show the selected chip and the calculated result before folding up.
        box.querySelectorAll('button').forEach(b=>b.disabled=true);
        if(calm && calm.matches)close();else setTimeout(close,120);
      });
    }
    function chip(n) {
      var b = h('button', null, n === 10 ? '10+' : String(n));
      b.type = 'button';
      b.setAttribute('data-low', String(n));
      b.setAttribute('aria-pressed', 'false');
      b.setAttribute('aria-label', n === 10 ? 'Ten or more' : names(g[loser]) + ' scored ' + n);
      if(n===10){b.setAttribute('aria-controls',more.id);b.setAttribute('aria-expanded',String(cur!=null&&cur>=10));}
      b.addEventListener('click', function () {
        if (scoreBusy||closing) return;
        if (n < 10) { choose(n); return; }
        if (more.hidden) { more.hidden = false; b.setAttribute('aria-expanded','true'); slide(more, true, function () {}); }
        showStep();
      });
      chips.appendChild(b);
    }
    for (var n = 0; n <= 10; n++) chip(n);
    box.appendChild(chips);

    var minus = h('button', 'btn small', '−');
    minus.type = 'button';
    minus.setAttribute('aria-label', 'One less');
    minus.addEventListener('click', function () { val = Math.max(10, val - 1); showStep(); });
    var plus = h('button', 'btn small', '+');
    plus.type = 'button';
    plus.setAttribute('aria-label', 'One more');
    plus.addEventListener('click', function () { val = Math.min(40, val + 1); showStep(); });
    var set = h('button', 'dpill primary', 'Save');
    set.type = 'button';
    set.addEventListener('click', function () { choose(val); });
    more.append(minus, out, plus, set, note);
    more.hidden = !(cur != null && cur >= 10);
    showStep();
    mark(cur == null ? -1 : cur);
    box.appendChild(more);
    return box;
  }

  /* On the Play tab: the open score box, or a single line with the final score and a button to change it. */
  function scoreBox(g) {
    var el = scorePanel(g, function (hadFocus) {
      var game=gameById(g.id);
      if(scoreOpen!==g.id||!game||game.winner!==g.winner)return;
      scoreOpen=null;renderResults(false);
      if(hadFocus){var next=$('results').querySelector('.scline[data-score-game="'+CSS.escape(g.id)+'"] button');if(next)next.focus({preventScroll:true});}
    },function(){renderStats();renderHistory();});
    if (scoreIn) { scoreFresh = el; scoreIn = false; }
    return el;
  }

  function scoreLine(g) {
    var row = h('div', 'scline');
    row.dataset.scoreGame=g.id;
    var scored = g.score_a != null && g.score_b != null;
    var wp = g['score_' + g.winner], lp = g['score_' + (g.winner === 'a' ? 'b' : 'a')];
    row.appendChild(h('span', scored ? 'scfinal' : 'muted', scored ? 'Final ' + wp + '\u2013' + lp : 'No score'));
    if (P.canEdit(g.id)) {
      var b = h('button', 'dpill', scored ? 'Edit score' : 'Add score');
      b.type = 'button';
      b.addEventListener('click', function () { scoreOpen = g.id; scoreIn = true; renderResults(false); });
      row.appendChild(b);
    }
    return row;
  }

  /* ---------- Error tracker ---------- */
  function logError(p, type) {
    if (errBusy) return;
    errBusy = true;
    P.addError(p.id, type).then(function (res) {
      errBusy = false;
      if (!res.ok) { toast(res.msg, true); return; }
      lastErr = { id: res.id, name: p.name, type: type };
      errPick = null;
      errAnim = false;
      toast(P.errorType(type).label + ' logged for ' + p.name);
      renderResults(false); renderStats(); renderHistory();
    });
  }

  function errChooser(p) {
    var box = h('div', 'errpick' + (errAnim ? ' enter' : ''));
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', 'Error type for ' + p.name);
    box.appendChild(h('p', 'muted hint', 'What was the error for ' + p.name + '?'));
    var grid = h('div', 'errtypes');
    P.errorTypes.forEach(function (t) {
      var b = h('button', 'btn small errtype', t.label);
      b.type = 'button';
      b.addEventListener('click', function () { logError(p, t.id); });
      grid.appendChild(b);
    });
    box.appendChild(grid);
    var c = h('button', 'btn small ghost', 'Cancel');
    c.type = 'button';
    c.addEventListener('click', function () { errPick = null; errAnim = false; renderResults(false); });
    box.appendChild(c);
    return box;
  }

  function errPlayerBtn(p, today) {
    var n = today[p.id] || 0, open = errPick === p.id;
    var b = h('button', 'btn small errp' + (open ? ' on' : '')); b.appendChild(identity(p, true));
    b.type = 'button';
    b.setAttribute('aria-expanded', open ? 'true' : 'false');
    b.setAttribute('aria-label', 'Log an error for ' + p.name + (n ? '. ' + count(n, 'error', 'errors') + ' today.' : '.'));
    if (n) b.appendChild(h('span', 'errn', String(n)));
    b.addEventListener('click', function () {
      errPick = open ? null : p.id;
      errAnim = !open;
      renderResults(false);
    });
    return b;
  }

  function renderErrMode() {
    var box = $('results');
    box.innerHTML = '';
    var r = P.state().round;
    if (!r) return;
    var today = P.errorsToday();
    box.appendChild(h('p', 'muted hint', 'Tap a player, then pick the type of error. Tap Done with errors when finished.'));
    if (lastErr) {
      var undo = h('p', 'errlast');
      undo.appendChild(document.createTextNode('Logged ' + P.errorType(lastErr.type).label + ' for ' + lastErr.name + '. '));
      var ub = h('button', 'btn small ghost', 'Undo');
      ub.type = 'button';
      ub.addEventListener('click', function () {
        var id = lastErr.id;
        lastErr = null;
        P.deleteError(id).then(function (res) {
          if (!res.ok) toast(res.msg, true); else toast('Error removed');
          renderResults(false); renderStats(); renderHistory();
        });
      });
      undo.appendChild(ub);
      box.appendChild(undo);
    }
    var dn = 0;
    r.matches.forEach(function (m, i) {
      if (m.type === 'doubles') dn++;
      var card = h('article', 'match');
      card.appendChild(h('h3', null, matchTitle(r, m, i, dn)));
      var sides = h('div', 'sides');
      ['a', 'b'].forEach(function (side, k) {
        var col = h('div', 'side ' + side);
        m[side].forEach(function (p) { col.appendChild(errPlayerBtn(p, today)); });
        sides.appendChild(col);
        if (k === 0) sides.appendChild(h('div', 'vs', 'vs'));
      });
      card.appendChild(sides);
      m.a.concat(m.b).forEach(function (p) { if (errPick === p.id) card.appendChild(errChooser(p)); });
      box.appendChild(card);
    });
    if (r.waiting.length) {
      var c = h('article', 'match sitcard');
      c.appendChild(h('h3', null, 'Waiting'));
      var row = h('div', 'row');
      r.waiting.forEach(function (p) { row.appendChild(errPlayerBtn(p, today)); });
      c.appendChild(row);
      r.waiting.forEach(function (p) { if (errPick === p.id) c.appendChild(errChooser(p)); });
      box.appendChild(c);
    }
    if (errPick && errAnim) {
      var f = box.querySelector('.errtype');
      if (f) f.focus();
    }
    errAnim = false;
  }

  function renderResults(animate) {
    if (editing && (!P.state().round || P.hasResults())) { editing = false; picked = null; }
    if (errMode && !P.state().round) { errMode = false; errPick = null; lastErr = null; }
    updateShuffleUi();
    if (editing) { renderEdit(); return; }
    if (errMode) { renderErrMode(); return; }
    var box = $('results');
    box.innerHTML = '';
    var r = P.state().round;
    if (!r) return;
    var intro = h('header', 'matchups-head');
    intro.appendChild(h('h2', null, 'Matchups'));
    if (r.matches.some(function (m) { return m.type !== 'twoone'; })) {
      intro.appendChild(h('p', 'muted hint', 'Tap the winner, then pick the losing score. Tap the winner again to undo.'));
    }
    box.appendChild(intro);
    var dn = 0;
    r.matches.forEach(function (m, i) {
      var card = h('article', 'match' + (animate ? ' enter' : ''));
      if (animate) card.style.animationDelay = Math.min(i, 12) * 90 + 'ms';
      if (m.type === 'doubles') dn++;
      card.appendChild(h('h3', null, matchTitle(r, m, i, dn)));
      var sides = h('div', 'sides');
      ['a', 'b'].forEach(function (side, k) {
        if (m.type === 'twoone') {
          var col = h('div', 'side ' + side);
          m[side].forEach(function (p) { col.appendChild(identity(p, true)); });
          sides.appendChild(col);
          if (k === 0) sides.appendChild(h('div', 'vs', 'vs'));
          return;
        }
        var cls = 'side ' + side + (m.winner === side ? ' win' : '') + (m.winner && m.winner !== side ? ' lose' : '');
        var b = h('button', cls);
        b.type = 'button';
        b.id = 'play-match-' + i + '-' + side;
        b.setAttribute('aria-pressed', m.winner === side ? 'true' : 'false');
        b.setAttribute('aria-label', names(m[side]) + (m.winner === side ? ', winner. Tap to undo.' : '. Tap if they won.'));
        m[side].forEach(function (p) { b.appendChild(identity(p, true)); });
        if (m.winner === side) b.appendChild(h('span', 'tag', '✓ Winner'));
        b.addEventListener('click', function (e) {
          var keyboard = e.detail === 0;
          if (busy || scoreBusy || roundLoading) return;
          busy = true;
          P.setWinner(m.id, side).then(function (res) {
            busy = false;
            if (!res.ok) { toast(res.msg, true); return; }
            // The selected Winner badge and automatic score picker already
            // acknowledge the result. Don't cover the score chips with a toast.
            if(res.winner){clearTimeout(toastTimer);$('toast').className='toast';$('toast').textContent='';}
            else toast('Result cleared');
            if (res.winner) { scoreOpen = m.id; scoreIn = true; } else if (scoreOpen === m.id) scoreOpen = null;
            var restoreFocus = keyboard && document.activeElement === b;
            renderResults(false);
            if (restoreFocus) {
              var scorePrompt=res.winner&&$('play-score-losing-'+m.id);
              if(scorePrompt)scorePrompt.focus({preventScroll:true});
              else if($(b.id))$(b.id).focus({preventScroll:true});
            }
            renderStats(); renderHistory();
          });
        });
        sides.appendChild(b);
        if (k === 0) sides.appendChild(h('div', 'vs', 'vs'));
      });
      card.appendChild(sides);
      if (m.type === 'twoone') card.appendChild(h('p', 'muted hint', 'Just for fun. 2 vs 1 games are not added to stats.'));
      else if (m.winner) {
        var sg = gameById(m.id);
        if (sg) card.appendChild(scoreOpen === m.id ? scoreBox(sg) : scoreLine(sg));
      }
      box.appendChild(card);
    });
    if (r.waiting.length) {
      var c = h('article', 'match sitcard' + (animate ? ' enter' : ''));
      if (animate) c.style.animationDelay = Math.min(r.matches.length, 12) * 90 + 'ms';
      var one = r.waiting.length === 1;
      c.appendChild(h('h3', null, r.courts > 0 ? 'Waiting' : 'Sitting out'));
      var waiting = h('p');
      if (one) waiting.append(identity(r.waiting[0], true), document.createTextNode(r.courts > 0 ? ' waits this round and plays next.' : ' rests this round.'));
      else waiting.append(document.createTextNode('In line, first up first: '), identityTeam(r.waiting, ', '), document.createTextNode('.'));
      c.appendChild(waiting);
      box.appendChild(c);
    }
    if (scoreFresh) {
      var fp = scoreFresh;
      scoreFresh = null;
      slide(fp,true,function(){
        if(fp.isConnected&&current==='play'&&fp.getBoundingClientRect().bottom>dock.getBoundingClientRect().top)
          fp.scrollIntoView({block:'nearest',behavior:calm&&calm.matches?'auto':'smooth'});
      });
    }
  }

  /* ---------- Players ---------- */
  function renderRoster() {
    var all = {};
    P.stats('all').forEach(function (r) { all[r.id] = r; });
    var ul = $('roster');
    ul.innerHTML = '';
    var players = P.state().players.slice().sort(function (a, b) { return a.name.localeCompare(b.name); });
    $('rosterEmpty').hidden = players.length > 0;
    players.forEach(function (p) {
      var li = h('li');
      var sw = h('label', 'switch');
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = p.here;
      cb.setAttribute('aria-label', p.name + ' is here today');
      cb.addEventListener('change', function () {
        var r = P.setHere(p.id, cb.checked);
        if (!r.ok) { toast(r.msg, true); cb.checked = false; }
        renderPlay();
      });
      sw.appendChild(cb);
      sw.appendChild(h('span', 'slider'));
      li.appendChild(sw);
      var nm = h('div', 'rname'); nm.appendChild(identity(p));
      nm.setAttribute('role', 'button');
      nm.tabIndex = 0;
      nm.setAttribute('data-pid', String(p.id));
      nm.setAttribute('aria-label', 'View stats for ' + p.name);
      nm.addEventListener('click', function () { openRosterCard(p.id); });
      nm.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openRosterCard(p.id); } });
      var rec = all[p.id];
      nm.appendChild(h('small', null, rec ? rec.w + ' W \u00b7 ' + rec.l + ' L' : 'No games yet'));
      li.appendChild(nm);
      if (P.isAdmin()) {
        var del = h('button', 'btn small ghost', 'Delete');
        del.type = 'button';
        del.addEventListener('click', function () {
          if (!window.confirm('Delete ' + p.name + ' from the shared list? Their past games stay in Feed.')) return;
          P.removePlayer(p.id).then(function (res) {
            if (!res.ok) { toast(res.msg, true); return; }
            renderAll();
            toast(p.name + ' deleted');
          });
        });
        li.appendChild(del);
      }
      ul.appendChild(li);
    });
    renderPCard();
  }

  /* ---------- Stats ---------- */
  function setStatsChrome(show) {
    $('stats-all-players').hidden = show;
    var tiles = document.querySelector('#view-stats .tiles');
    [$('statFilters'), tiles, $('sortBy').parentNode, $('statHint')].forEach(function (el) { if (el) el.style.display = show ? '' : 'none'; });
  }

  function detailTile(val, lbl) {
    var t = h('div', 'tile');
    t.appendChild(h('b', null, val));
    t.appendChild(h('span', null, lbl));
    return t;
  }

  function dline(label, value) {
    var r = h('div', 'dline');
    r.appendChild(h('span', 'muted', label));
    r.appendChild(h('b', null, value));
    return r;
  }

  function pctText(w, l) { return w + l ? Math.round(w / (w + l) * 100) + '%' : '-'; }

  /* Opens or closes a block by animating its height, so everything below slides instead of jumping. */
  function slide(el, open, done) {
    if (!el.animate || (calm && calm.matches)) { done(); return; }
    el.style.overflow = 'hidden';
    var hgt = el.scrollHeight;
    var a = el.animate(open ? [{ height: '0px', opacity: 0 }, { height: hgt + 'px', opacity: 1 }] : [{ height: hgt + 'px', opacity: 1 }, { height: '0px', opacity: 0 }], {
      duration: open ? 260 : 200,
      easing: open ? 'cubic-bezier(.22,.61,.36,1)' : 'cubic-bezier(.4,0,.2,1)',
      fill: open ? 'none' : 'forwards'
    });
    a.onfinish = function () { el.style.overflow = ''; done(); a.cancel(); };
  }

  /* The Edit button on a player page: the name is the one field that can be changed. */
  function editName(head, ed, d) {
    var wrap = h('div', 'dwrap');
    var inner = h('div', 'dwin');
    var form = h('form', 'dform');
    form.autocomplete = 'off';
    var inp = document.createElement('input');
    inp.type = 'text';
    inp.maxLength = 20;
    inp.value = d.name;
    inp.setAttribute('aria-label', 'Name for ' + d.name);
    inp.setAttribute('autocapitalize', 'words');
    inp.setAttribute('enterkeyhint', 'done');
    var save = h('button', 'dpill primary', 'Save');
    save.type = 'submit';
    var cancel = h('button', 'dpill', 'Cancel');
    cancel.type = 'button';
    var err = h('div', 'derr');
    err.setAttribute('role', 'alert');
    form.appendChild(inp);
    form.appendChild(save);
    form.appendChild(cancel);
    form.appendChild(err);
    inner.appendChild(form);
    wrap.appendChild(inner);
    var box = head.parentNode;
    var closing = false;
    function stop(after) {
      if (closing) return;
      closing = true;
      head.classList.remove('editing');
      var lg = box.querySelector('.dlog');
      if (lg && !lg.hidden) slide(lg, false, function () { lg.hidden = true; });
      slide(wrap, false, function () {
        wrap.remove();
        ed.focus({ preventScroll: true });
        if (after) after();
        else if (errDirty) {
          errDirty = false;
          renderStats(); renderPCard();
          var e3 = box.querySelector('.dedit');
          if (e3) e3.focus({ preventScroll: true });
        }
      });
    }
    cancel.addEventListener('click', function () { stop(); });
    form.addEventListener('keydown', function (e) { if (e.key === 'Escape') stop(); });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (closing) return;
      var v = inp.value.split(' ').filter(Boolean).join(' ');
      if (!v) { err.textContent = 'Type a name first.'; return; }
      if (v === d.name) { stop(); return; }
      save.disabled = true;
      err.textContent = '';
      P.renamePlayer(d.id, v).then(function (res) {
        if (!res.ok) { err.textContent = res.msg; save.disabled = false; return; }
        toast('Renamed to ' + v);
        stop(function () {
          errDirty = false;
          renderAll(); renderResults(false);
          var e2 = box.querySelector('.dedit');
          if (e2) e2.focus({ preventScroll: true });
        });
      });
    });
    errDirty = false;
    head.classList.add('editing');
    head.parentNode.insertBefore(wrap, head.nextSibling);
    slide(wrap, true, function () {});
    var lg0 = box.querySelector('.dlog');
    if (lg0) { lg0.hidden = false; slide(lg0, true, function () {}); }
    inp.focus({ preventScroll: true });
    inp.select();
  }

  /* The error bars for one player. The list of individual errors only shows while the name is being edited. */
  function fillErrs(c, d, id, showLog, day, omitHeading) {
    c.innerHTML = '';
    if (!omitHeading) c.appendChild(h('div', 'dsec', 'Errors'));
    if (!d.e) {
      c.appendChild(h('p', 'muted', 'No errors logged.'));
      return;
    }
    P.errorTypes.forEach(function (t) {
      var n = d.et[t.id] || 0;
      var row = h('div', 'ebar');
      row.appendChild(h('span', null, t.label));
      var tr = h('span', 'tr'), fill = document.createElement('i');
      fill.style.width = Math.round(n / d.e * 100) + '%';
      tr.appendChild(fill);
      row.appendChild(tr);
      row.appendChild(h('b', null, String(n)));
      c.appendChild(row);
    });
    c.appendChild(dline('Errors per game', d.g ? d.epg.toFixed(2) : '-'));
    var log = h('div', 'dlog');
    log.hidden = !showLog;
    var mine = P.statsErrors(null, day).filter(function (e) { return e.player_id === id; }).sort(function (x, y) { return y.ts - x.ts; });
    var shown = mine.slice(0, 10);
    log.appendChild(h('div', 'dsec', 'Logged errors'));
    shown.forEach(function (e) { log.appendChild(errRow(e, true)); });
    if (mine.length > shown.length) log.appendChild(h('p', 'muted hint', 'Showing the latest ' + shown.length + '. See Feed for pickup game history.'));
    log.appendChild(h('p', 'muted hint', (P.errorsOpen() || P.isAdmin()) ? 'Anyone can change the type or remove an entry.' : 'Only the person who logged an entry, or an administrator, can change it.'));
    c.appendChild(log);
  }

  // Personal stats use page scrolling rather than the compact shared-stat list.
  // Keep disclosure choices across data refreshes, but use fresh defaults for a
  // different linked player (or a full page reload).
  var profileSectionOwner = null, profileSectionPrefs = {};
  function profileStatSection(box, key, label, defaultOpen, total) {
    var section = h('section', 'profile-stat-section');
    section.dataset.section = key;
    var heading = h('h3', 'profile-stat-heading');
    var button = h('button', 'profile-stat-toggle');
    var title = h('span', 'profile-stat-label', label);
    button.type = 'button';
    button.append(title);
    if (total !== undefined) {
      var badge = h('span', 'profile-stat-count', String(total));
      badge.setAttribute('aria-label', count(total, key === 'errors' ? 'error' : 'recent game', key === 'errors' ? 'errors' : 'recent games'));
      button.appendChild(badge);
    }
    var icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('aria-hidden', 'true');
    icon.setAttribute('class', 'ico profile-stat-chevron');
    var path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'm6 9 6 6 6-6');
    icon.appendChild(path);
    button.appendChild(icon);
    heading.appendChild(button);
    var body = h('div', 'profile-stat-body');
    body.id = 'profile-stats-' + key;
    var inner = h('div', 'profile-stat-inner');
    var content = h('div', 'profile-stat-content');
    inner.appendChild(content);
    body.appendChild(inner);
    button.setAttribute('aria-controls', body.id);
    var opened = Object.hasOwn(profileSectionPrefs, key) ? profileSectionPrefs[key] : defaultOpen;
    function setOpen(value) {
      opened = value;
      profileSectionPrefs[key] = opened;
      section.classList.toggle('open', opened);
      button.setAttribute('aria-expanded', String(opened));
      body.setAttribute('aria-hidden', String(!opened));
      body.inert = !opened;
    }
    setOpen(opened);
    button.addEventListener('click', function () { setOpen(!opened); });
    section.append(heading, body);
    box.appendChild(section);
    return content;
  }

  /* One player's page, shown in place of the table. Returns false when there is nothing to show. */
  function renderDetail(box, id, onBack, force, mine) {
    var scoped = box.id === 'board';
    var showErrors = !scoped || statSource !== 'tournament';
    var day = scoped ? statPeriod : null;
    var d = P.playerStats(id, scoped ? statFilter : null, scoped ? statSource : (mine ? 'all' : null), day);
    if (!d.has && !force) return false;
    if (box.querySelector('.dform')) {
      var live = box.querySelector('.derrs');
      if (live) fillErrs(live, d, id, true, day);
      return true;
    }
    box.innerHTML = '';
    box.className = mine ? 'detail profile-stats-detail' : 'scroll detail';
    if (mine && profileSectionOwner !== id) {
      profileSectionOwner = id;
      profileSectionPrefs = {};
    }
    var head = h('div', 'dhead');
    var back = h('button', 'btn small', '\u2039 All players');
    back.type = 'button';
    back.addEventListener('click', onBack);
    var title = h('h2', null, mine ? 'Your stats' : null); if (!mine) title.appendChild(identity({ id: id, name: d.name }));
    title.tabIndex = -1;
    title.id = mine ? 'my-player-title' : 'playerTitle';
    if (!mine && !scoped) head.appendChild(back);
    head.appendChild(title);
    var ed = h('button', 'dpill dedit', 'Edit');
    ed.type = 'button';
    ed.setAttribute('aria-label', 'Edit name for ' + d.name);
    ed.addEventListener('click', function () { editName(head, ed, d); });
    var rosterEntry = P.state().players.find(function (p) { return p.id === id; });
    if (!mine && (P.isAdmin() || !rosterEntry || !rosterEntry.nameLocked)) head.appendChild(ed);
    box.appendChild(head);
    box.appendChild(window.PB.eloReport.button(id, d.name, box.id));
    if (day) box.appendChild(h('p', 'muted hint', statsPeriodLabel(day)));

    var overview = mine ? profileStatSection(box, 'overview', 'Overview', true) : box;
    var tiles = h('div', 'tiles');
    tiles.appendChild(detailTile(d.w + ' - ' + d.l, 'Record'));
    tiles.appendChild(detailTile(d.g ? Math.round(d.pct * 100) + '%' : '-', 'Win %'));
    tiles.appendChild(detailTile(String(d.g), 'Games'));
    overview.appendChild(tiles);
    var tiles2 = h('div', 'tiles');
    tiles2.appendChild(detailTile(d.streak > 0 ? 'W' + d.streak : (d.streak < 0 ? 'L' + (-d.streak) : '-'), 'Streak'));
    tiles2.appendChild(detailTile(d.bestWin ? 'W' + d.bestWin : '-', 'Best streak'));
    if (showErrors) tiles2.appendChild(detailTile(String(d.e), 'Errors'));
    overview.appendChild(tiles2);

    if (mine) {
      var sources = profileStatSection(box, 'source', 'By game source', true);
      ['pickup', 'tournament'].forEach(function (source) {
        var line = P.playerStats(id, null, source);
        sources.appendChild(dline(source === 'pickup' ? 'Pickup' : 'Tournament', line.w + ' W · ' + line.l + ' L · ' + pctText(line.w, line.l)));
      });
    }

    var types = mine ? profileStatSection(box, 'type', 'By game type', true) : box;
    if (!mine) types.appendChild(h('div', 'dsec', 'By game type'));
    ['doubles', 'singles'].forEach(function (k) {
      var t = d.byType[k];
      types.appendChild(dline(k === 'doubles' ? 'Doubles' : 'Singles', t.w + ' W \u00b7 ' + t.l + ' L \u00b7 ' + pctText(t.w, t.l)));
    });

    if (d.sc || mine) {
      var points = mine ? profileStatSection(box, 'points', 'Points & margins', true) : box;
      if (d.sc) {
        var mg = (d.pf - d.pa) / d.sc;
        points.appendChild(dline('Points \u00b7 ' + count(d.sc, 'scored game', 'scored games'), d.pf + ' for \u00b7 ' + d.pa + ' against'));
        points.appendChild(dline('Average margin', (mg > 0 ? '+' : '') + mg.toFixed(1)));
      } else points.appendChild(h('p', 'muted', 'No scored games yet.'));
    }

    if (showErrors) {
      var errBox = h('div', 'derrs');
      fillErrs(errBox, d, id, false, day, mine);
      var errors = mine ? profileStatSection(box, 'errors', 'Errors', false, d.e) : box;
      errors.appendChild(errBox);
    }

    var recent = mine ? profileStatSection(box, 'recent', 'Recent games', false, d.recent.length) : box;
    if (!mine) recent.appendChild(h('div', 'dsec', 'Recent games'));
    if (!d.recent.length) {
      recent.appendChild(h('p', 'muted', 'No games yet.'));
    } else {
      d.recent.forEach(function (g) {
        var row = h('div', 'game');
        var txt = h('div', 'txt');
        txt.appendChild(h('span', g.won ? 'w' : 'cold', g.won ? 'Won' : 'Lost'));
        if (g.partners && g.partners.length) txt.append(document.createTextNode(' with '), identityTeam(g.partners, ' & '));
        txt.append(document.createTextNode(' vs '), identityTeam(g.opponents || [], ' & '));
        txt.appendChild(h('small', null, (g.type === 'doubles' ? 'Doubles' : 'Singles') + (scoped || mine ? ' \u00b7 ' + (g.source === 'tournament' ? 'Tournament' : 'Pickup') : '') + ' \u00b7 ' + new Date(g.ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })));
        row.appendChild(txt);
        recent.appendChild(window.PB.social ? window.PB.social.wrap(row,g) : row);
      });
    }
    return true;
  }

  /* The player page grows out of the table from the top and folds back up when closed. */
  var detailBusy = false, detailMotion = null;
  function cancelDetailTransition() {
    if (detailMotion) { detailMotion.cancel(); detailMotion = null; }
    detailBusy = false;
  }
  function reveal(box, open, done) {
    if (!box.animate || (calm && calm.matches)) { done(); return; }
    var from = { clipPath: 'inset(0 0 100% 0 round 16px)', opacity: 0, transform: 'translateY(-8px)' };
    var to = { clipPath: 'inset(0 0 0 0 round 16px)', opacity: 1, transform: 'none' };
    detailBusy = true;
    var a = box.animate(open ? [from, to] : [to, from], {
      duration: open ? 320 : 240,
      easing: open ? 'cubic-bezier(.22,.61,.36,1)' : 'cubic-bezier(.55,.06,.68,.19)',
      fill: open ? 'none' : 'forwards'
    });
    detailMotion = a;
    a.onfinish = function () {
      if (detailMotion !== a) return;
      detailMotion = null; detailBusy = false; done(); a.cancel();
    };
  }

  function openPlayer(id) {
    if (detailBusy) return;
    statPlayer = id;
    renderStats();
    if (statPlayer == null) return;
    var t = $('playerTitle');
    if (t) t.focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: calm && calm.matches ? 'auto' : 'smooth' });
    reveal($('board'), true, function () {});
  }

  function closePlayer(fromDock) {
    if (statPlayer == null) return;
    // A back or dock tap should work even during the opening transition.
    cancelDetailTransition();
    var id = statPlayer;
    reveal($('board'), false, function () {
      statPlayer = null;
      renderStats();
      var b = $('board');
      if (b.animate && !(calm && calm.matches)) b.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' });
      var again = document.querySelector('#board [data-pid="' + id + '"]');
      if (fromDock === true) window.scrollTo(0, 0);
      else if (again) again.focus({ preventScroll: true });
    });
  }

  /* The same player page on the Players tab, shown in place of the list. */
  var rosterPlayer = null;
  function setRosterChrome(show) {
    var pc = $('pcard');
    if (!pc) return;
    Array.prototype.forEach.call(pc.parentNode.children, function (el) { if (el !== pc) el.style.display = show ? '' : 'none'; });
    pc.hidden = show;
  }

  function renderPCard() {
    if (rosterPlayer == null) return;
    var here = P.state().players.some(function (p) { return p.id === rosterPlayer; });
    if (!here) { rosterPlayer = null; $('pcard').innerHTML = ''; setRosterChrome(true); return; }
    renderDetail($('pcard'), rosterPlayer, closeRosterCard, true);
  }

  function openRosterCard(id) {
    if (detailBusy) return;
    rosterPlayer = id;
    setRosterChrome(false);
    renderPCard();
    var t = $('pcard').querySelector('h2');
    if (t) t.focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: calm && calm.matches ? 'auto' : 'smooth' });
    reveal($('pcard'), true, function () {});
  }

  function closeRosterCard() {
    if (detailBusy || rosterPlayer == null) return;
    var id = rosterPlayer;
    reveal($('pcard'), false, function () {
      rosterPlayer = null;
      $('pcard').innerHTML = '';
      setRosterChrome(true);
      var r = $('roster');
      if (r.animate && !(calm && calm.matches)) r.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' });
      var again = document.querySelector('#roster [data-pid="' + id + '"]');
      if (again) again.focus({ preventScroll: true });
    });
  }

  /* The Leader tile has little room, so it shows a first name. When another player shares that first name,
     it adds the start of the last name, such as Chris J. */
  function shortName(p) {
    var parts = p.name.split(' ').filter(Boolean);
    var first = parts[0] || p.name;
    var last = parts.slice(1).join(' ');
    var key = first.toLowerCase();
    var twins = P.state().players.filter(function (q) { return q.id !== p.id && q.name.split(' ')[0].toLowerCase() === key; });
    if (!twins.length || !last) return first;
    var n, mine;
    for (n = 1; n < last.length; n++) {
      mine = last.slice(0, n).toLowerCase();
      if (!twins.some(function (q) { return q.name.split(' ').slice(1).join(' ').slice(0, n).toLowerCase() === mine; })) break;
    }
    return first + ' ' + last.slice(0, n) + (n < last.length ? '.' : '');
  }

  /* Shrinks the Leader text a step at a time until it fits inside its tile. */
  function fitLeader() {
    var el = $('tLeader');
    el.style.fontSize = '';
    if (!el.clientWidth) return;
    var size = parseFloat(getComputedStyle(el).fontSize);
    while (el.scrollWidth > el.clientWidth && size > 10) {
      size -= 0.5;
      el.style.fontSize = size + 'px';
    }
  }

  function statsPeriodLabel(period, compact) {
    if (!period) return 'All time';
    var from = new Date(period.start), through = new Date(period.last);
    var options = { month: 'short', day: 'numeric' };
    if (!compact || from.getFullYear() !== through.getFullYear() ||
        from.getFullYear() !== new Date().getFullYear()) options.year = 'numeric';
    var fmt = new Intl.DateTimeFormat(undefined, options);
    if (period.start === period.last) return fmt.format(from);
    return fmt.formatRange ? fmt.formatRange(from, through) : fmt.format(from) + ' – ' + fmt.format(through);
  }

  function openStatsReport() {
    var dialog = $('statReport'), content = $('statReportContent');
    var games = P.statsGames(statFilter, statSource, statPeriod);
    var players = P.stats(statFilter, statSource, statPeriod).filter(function (p) { return p.g > 0; });
    var source = statSource === 'all' ? 'All sources' : statSource === 'pickup' ? 'Pickup' : 'Tournament';
    var type = statFilter === 'all' ? 'All game types' : statFilter === 'doubles' ? 'Doubles' : 'Singles';
    content.textContent = '';
    var intro = h('div');
    intro.appendChild(h('p', 'stat-report-period', statsPeriodLabel(statPeriod)));
    intro.appendChild(h('p', 'muted hint stat-report-filters', source + ' · ' + type));
    content.appendChild(intro);

    var metrics = h('div', 'tiles');
    metrics.appendChild(detailTile(String(games.length), 'Games'));
    metrics.appendChild(detailTile(String(players.length), 'Players'));
    if (statSource !== 'tournament') metrics.appendChild(detailTile(String(P.statsErrors(statSource, statPeriod).length), 'Logged errors'));
    content.appendChild(metrics);

    if (games.length) {
      if (statSource === 'all') {
        var tournament = games.filter(function (g) { return g.source === 'tournament'; }).length;
        content.appendChild(h('p', 'muted hint stat-report-note', (games.length - tournament) + ' pickup · ' + tournament + ' tournament'));
      }
      var leaders = h('section');
      leaders.appendChild(h('h3', null, 'Most wins'));
      var list = h('ul', 'stat-report-list');
      players.sort(function (a, b) { return b.w - a.w || b.pct - a.pct || a.name.localeCompare(b.name); });
      players.filter(function (p) { return p.w > 0; }).slice(0, 3).forEach(function (p) {
        var item = h('li', 'stat-report-entry');
        item.appendChild(identity(p));
        item.appendChild(h('span', null, p.w + ' W · ' + p.l + ' L'));
        list.appendChild(item);
      });
      leaders.appendChild(list);
      content.appendChild(leaders);
    } else {
      content.appendChild(h('p', 'muted stat-report-note', 'No games match this period and these filters.'));
    }
    if (statSource !== 'tournament') content.appendChild(h('p', 'muted hint stat-report-note', 'Errors are counted separately from games.'));
    dialog.showModal();
    dialog.scrollTop = 0;
  }

  function renderStats() {
    if (statPlayer != null) {
      if (renderDetail($('board'), statPlayer, closePlayer, false)) { setStatsChrome(false); return; }
      statPlayer = null;
    }
    setStatsChrome(true);
    $('board').className = 'scroll';
    var isTournament = statSource === 'tournament';
    var rows = P.stats(statFilter, statSource, statPeriod);
    var sort = $('sortBy');
    sort.querySelector('[value=errmost]').disabled = isTournament;
    sort.querySelector('[value=errfew]').disabled = isTournament;
    if (isTournament && /^(errmost|errfew)$/.test(sort.value)) sort.value = 'wins';
    var by = sort.value;
    $('statHint').textContent = isTournament ? 'Shared tournament results. Doubles wins count for both partners.' :
      'Doubles wins count for both partners. Err is not linked to individual games.';
    if (statPeriod) $('statHint').textContent = statsPeriodLabel(statPeriod) + ' · ' + $('statHint').textContent;
    rows.sort(function (a, b) {
      if (by === 'pct') return b.pct - a.pct || b.w - a.w || b.g - a.g;
      if (by === 'games') return b.g - a.g || b.w - a.w;
      if (by === 'errmost') return b.e - a.e || b.g - a.g;
      if (by === 'errfew') return a.e - b.e || b.g - a.g;
      return b.w - a.w || b.pct - a.pct || a.g - b.g;
    });
    var games = P.statsGames(statFilter, statSource, statPeriod);
    $('tGames').textContent = games.length;
    $('tPlayers').textContent = rows.length;
    $('tLeader').textContent = rows.length ? shortName(rows[0]) : '-';
    $('tLeader').title = rows.length ? rows[0].name : '';
    fitLeader();

    var box = $('board');
    box.innerHTML = '';
    if (!rows.length) {
      var empty = isTournament ?
        (statFilter === 'singles' ? 'Tournament games are doubles only.' :
          !P.state().tournamentAvailable ? 'Shared tournament stats aren’t set up yet.' : 'No shared tournament scores yet.') :
        statSource === 'pickup' ? 'No pickup results yet. Log a winner on the Play tab.' : 'No results for these filters yet.';
      if (statPeriod && !(isTournament && (statFilter === 'singles' || !P.state().tournamentAvailable))) {
        empty = 'No results for these filters ' + (statPeriod.start === statPeriod.last ? 'on ' : 'from ') + statsPeriodLabel(statPeriod) + '.';
      }
      box.appendChild(h('p', 'muted empty', empty));
      return;
    }
    var t = document.createElement('table');
    var hr = document.createElement('tr');
    var headers = ['#', 'Player', 'W', 'L', 'Win %', 'Streak'];
    if (!isTournament) headers.push('Err');
    headers.forEach(function (x) { hr.appendChild(h('th', null, x)); });
    var thead = document.createElement('thead'); thead.appendChild(hr); t.appendChild(thead);
    var tb = document.createElement('tbody');
    rows.forEach(function (r, i) {
      var tr = document.createElement('tr');
      tr.className = 'prow';
      tr.style.animationDelay = Math.min(i, 12) * 30 + 'ms';
      tr.addEventListener('click', function () { openPlayer(r.id); });
      tr.appendChild(h('td', null, MEDALS[i] && by !== 'games' && by !== 'errmost' ? MEDALS[i] : String(i + 1)));
      var nm = h('td', 'name');
      var pl = h('button', 'plink');
      var ident = identity(r, true), copy = h('span', 'stats-identity-copy');
      ident.classList.add('stats-identity');
      copy.appendChild(ident.querySelector('.profile-name'));
      ident.appendChild(copy); pl.appendChild(ident);
      pl.type = 'button';
      pl.setAttribute('data-pid', String(r.id));
      pl.setAttribute('aria-label', 'View stats for ' + r.name);
      nm.appendChild(pl);
      var bar = h('span', 'bar'); var fill = document.createElement('i'); fill.style.width = Math.round(r.pct * 100) + '%'; bar.appendChild(fill); copy.appendChild(bar);
      if (r.e) {
        var parts = [];
        P.errorTypes.forEach(function (t) { if (r.et[t.id]) parts.push(t.short + ' ' + r.et[t.id]); });
        copy.appendChild(h('small', 'errsum', parts.join(' \u00b7 ')));
      }
      tr.appendChild(nm);
      tr.appendChild(h('td', null, String(r.w)));
      tr.appendChild(h('td', null, String(r.l)));
      tr.appendChild(h('td', null, Math.round(r.pct * 100) + '%'));
      var s = r.streak;
      tr.appendChild(h('td', s >= 3 ? 'hot' : (s <= -3 ? 'cold' : ''), s > 0 ? 'W' + s : (s < 0 ? 'L' + (-s) : '-')));
      if (!isTournament) tr.appendChild(h('td', null, String(r.e)));
      tb.appendChild(tr);
    });
    t.appendChild(tb);
    box.appendChild(t);
  }

  /* ---------- History ---------- */
  var closeHistoryElo = null, historyActionGame = null, closeHistoryActions = null;
  function rateHistoryGame(g) {
    var include = !g.rated;
    return P.leagueChange({ include: include, games: [{ id: g.id, revision: g.revision }] }).then(function () {
      toast(include ? 'Game added to League Elo (ranking)' : 'Game removed from League Elo (ranking)');
      if (window.PB.league) window.PB.league.ratingsChanged();
      return sync();
    }, function (err) {
      toast(err.message || 'Couldn’t update ratings.', true);
      return sync();
    });
  }

  function historyEloControls(g) {
    var rating = h('div', 'history-rating');
    var rate = h('button', 'history-rate', g.rated ? 'Remove from Elo (ranking)' : 'Add to Elo (ranking)');
    var panel = h('div', 'history-elo-confirm');
    var confirm = h('button', 'history-rate history-elo-apply', 'Confirm');
    var cancel = h('button', 'history-rate history-elo-cancel');
    var cancelIcon = h('span', 'history-elo-cancel-icon', TIMES);
    cancelIcon.setAttribute('aria-hidden', 'true');
    cancel.setAttribute('aria-label', 'Cancel');
    cancel.append(h('span', 'history-elo-cancel-label', 'Cancel'), cancelIcon);
    var matchup = names(g.a) + ' vs ' + names(g.b);
    var pending = false;
    panel.id = 'history-elo-' + g.id;
    panel.inert = true;
    if (g.rated) rating.classList.add('is-rated');
    rate.type = confirm.type = cancel.type = 'button';
    rate.dataset.eloGame = g.id;
    rate.setAttribute('aria-label', rate.textContent + ': ' + matchup);
    rate.setAttribute('aria-controls', panel.id);
    rate.setAttribute('aria-expanded', 'false');
    confirm.setAttribute('aria-label', (g.rated ? 'Confirm removing from Elo (ranking): ' : 'Confirm adding to Elo (ranking): ') + matchup);
    panel.append(confirm, cancel);
    rating.append(rate, panel);

    function close(restoreFocus) {
      if (restoreFocus) rate.focus({ preventScroll: true });
      rating.classList.remove('confirming');
      rate.setAttribute('aria-expanded', 'false');
      panel.inert = true;
      if (closeHistoryElo === close) closeHistoryElo = null;
    }
    rate.addEventListener('click', function () {
      if (busy || !P.isAdmin()) return;
      if (closeHistoryElo === close) { close(true); return; }
      if (closeHistoryElo) closeHistoryElo(false);
      closeHistoryElo = close;
      rating.classList.add('confirming');
      rate.setAttribute('aria-expanded', 'true');
      panel.inert = false;
      confirm.focus({ preventScroll: true });
    });
    cancel.addEventListener('click', function () { if (!pending) close(true); });
    rating.addEventListener('keydown', function (ev) {
      if (ev.key !== 'Escape' || closeHistoryElo !== close || pending) return;
      ev.preventDefault();
      close(true);
    });
    confirm.addEventListener('click', function () {
      if (busy || scoreBusy || !P.isAdmin() || closeHistoryElo !== close) return;
      var restoreFocus = document.activeElement === confirm;
      pending = busy = true;
      confirm.textContent = 'Saving…';
      confirm.disabled = cancel.disabled = rate.disabled = true;
      rateHistoryGame(g).finally(function () {
        pending = busy = false;
        confirm.textContent = 'Confirm';
        confirm.disabled = cancel.disabled = rate.disabled = false;
        close(false);
        if (restoreFocus && !$('view-feed').hidden && (document.activeElement === document.body || rating.contains(document.activeElement))) {
          var next = $('histList').querySelector('[data-elo-game="' + CSS.escape(g.id) + '"]');
          if (next) next.focus({ preventScroll: true });
        }
      });
    });
    return rating;
  }

  function historyTeam(g,side,won,scored){
    var team=h('div','feed-team'+(won?' feed-team-winner':''));team.dataset.side=side;
    var head=h('div','feed-team-head'), label=h('span','feed-team-label',won?'Won':'Lost');
    head.appendChild(label);
    if(scored)head.appendChild(h('strong','feed-team-score',String(g['score_'+side])));
    var group=h('div','feed-team-players'+(g[side].length===1?' feed-singles':''));
    g[side].forEach(function(p){group.appendChild(identity(p,true));});
    team.append(head,group);return team;
  }

  // An inline actions panel replaces the three competing game buttons.
  function historyActions(g,scored,canRate,canEdit){
    var trigger=h('button','history-action-toggle','···'), panel=h('div','history-actions'), content=h('div','history-actions-inner');
    trigger.type='button';trigger.setAttribute('aria-label','Match actions');trigger.title='Match actions';
    panel.id='history-actions-'+g.id;trigger.setAttribute('aria-controls',panel.id);
    var opened=historyActionGame===g.id;
    panel.hidden=!opened;panel.inert=!opened;
    trigger.setAttribute('aria-expanded',String(opened));
    panel.appendChild(content);
    function setOpen(value,animate){
      if(panel.motion){panel.motion.cancel();panel.motion=null;}
      var oldHeight=panel.getBoundingClientRect().height;
      opened=value;panel.inert=!value;trigger.setAttribute('aria-expanded',String(value));trigger.classList.toggle('active',value);
      if(value)panel.hidden=false;
      if(animate&&!calm.matches&&panel.animate&&!panel.hidden){
        panel.style.overflow='hidden';
        var a=panel.animate([{height:oldHeight+'px',opacity:value?0:1},{height:(value?panel.scrollHeight:0)+'px',opacity:value?1:0}],{duration:value?250:210,easing:'cubic-bezier(.22,.61,.36,1)'});
        panel.motion=a;a.onfinish=function(){if(panel.motion!==a)return;panel.hidden=!opened;panel.style.overflow='';panel.motion=null;};
      }else {panel.hidden=!value;panel.style.overflow='';}
    }
    function close(focus){
      if(focus||panel.contains(document.activeElement))trigger.focus({preventScroll:true});
      if(closeHistoryElo)closeHistoryElo(false);
      setOpen(false,true);
      if(historyActionGame===g.id)historyActionGame=null;
      if(closeHistoryActions===close)closeHistoryActions=null;
    }
    trigger.classList.toggle('active',opened);
    if(opened)closeHistoryActions=close;
    trigger.addEventListener('click',function(){
      if(scoreBusy)return;
      if(opened){close(true);return;}
      if(closeHistoryActions)closeHistoryActions(false);
      historyActionGame=g.id;closeHistoryActions=close;setOpen(true,true);
    });
    panel.addEventListener('keydown',function(e){
      if(e.key==='Escape'&&!e.defaultPrevented){e.preventDefault();close(true);}
    });
    if(canEdit){
      var controls=h('div','history-action-row');
      var score=h('button','scbtn',scored?'Edit score':'Add score');
      score.type='button';score.setAttribute('aria-expanded',String(histScore===g.id));score.setAttribute('aria-label',(scored?'Change':'Add')+' the score for this game');
      score.addEventListener('click',function(){if(busy||scoreBusy)return;histScore=histScore===g.id?null:g.id;histIn=histScore===g.id;historyActionGame=g.id;renderHistory();var next=$('histList').querySelector('#'+CSS.escape(panel.id)+' .scbtn');if(next)next.focus({preventScroll:true});});
      var flip=h('button','history-action','Switch winner');flip.type='button';flip.setAttribute('aria-label','Switch the winner of this game');
      flip.addEventListener('click',function(){
        if(busy||scoreBusy||!P.canEdit(g.id))return;
        busy=true;flip.disabled=true;
        P.flipGame(g.id).then(function(res){
          busy=false;flip.disabled=false;
          if(!res.ok){toast(res.msg,true);return;}
          toast('Winner switched');renderAll();renderResults(false);
        });
      });
      var del=h('button','history-action history-action-danger','Remove');del.type='button';del.setAttribute('aria-label','Delete this game');del.setAttribute('aria-expanded','false');
      var confirmation=h('div','history-delete-confirm');confirmation.hidden=true;confirmation.inert=true;
      confirmation.appendChild(h('p',null,'Remove this game from match history and stats?'));
      var yes=h('button','history-action history-action-danger','Confirm removal'),no=h('button','history-action','Cancel');
      yes.type=no.type='button';confirmation.append(yes,no);
      function showDelete(value){
        confirmation.hidden=!value;confirmation.inert=!value;del.setAttribute('aria-expanded',String(value));
        if(value&&!calm.matches&&confirmation.animate)confirmation.animate([{opacity:0,transform:'translateY(-5px)'},{opacity:1,transform:'none'}],{duration:200,easing:'ease-out'});
      }
      del.addEventListener('click',function(){if(!busy&&!scoreBusy&&P.canEdit(g.id)){showDelete(confirmation.hidden);if(!confirmation.hidden)no.focus({preventScroll:true});}});
      no.addEventListener('click',function(){showDelete(false);del.focus({preventScroll:true});});
      yes.addEventListener('click',function(){
        if(busy||scoreBusy||!P.canEdit(g.id))return;
        busy=true;yes.disabled=no.disabled=del.disabled=true;
        P.deleteGame(g.id).then(function(res){
          busy=false;yes.disabled=no.disabled=del.disabled=false;
          if(!res.ok){toast(res.msg,true);return;}
          historyActionGame=null;histScore=null;toast('Game deleted');renderAll();renderResults(false);
        });
      });
      controls.append(score,flip,del);content.append(controls,confirmation);
      if(histScore===g.id){
        var hp=scorePanel(g,function(hadFocus){
          if(histScore===g.id){histScore=null;renderHistory();
            if(hadFocus){var next=$('histList').querySelector('#'+CSS.escape(panel.id)+' .scbtn');if(next)next.focus({preventScroll:true});}
          }
        },function(res){
          renderStats();
          var row=trigger.closest('.feed-match');
          if(!row)return;
          row.querySelectorAll('.feed-team').forEach(function(team){
            var number=team.querySelector('.feed-team-score');
            if(!number){number=h('strong','feed-team-score');team.querySelector('.feed-team-head').appendChild(number);}
            number.textContent=String(res[team.dataset.side]);
          });
          score.textContent='Edit score';score.setAttribute('aria-label','Change the score for this game');
        },'feed');content.appendChild(hp);
        if(histIn){histIn=false;requestAnimationFrame(function(){if(hp.isConnected){slide(hp,true,function(){});}});}
      }
    }
    if(canRate)content.appendChild(historyEloControls(g));
    return {trigger:trigger,panel:panel};
  }

  function renderHistory() {
    var games = P.state().games.slice().sort(function (a, b) { return b.ts - a.ts; });
    var box = $('histList');
    if (closeHistoryElo) closeHistoryElo(false);
    closeHistoryActions=null;
    box.innerHTML = '';
    $('histEmpty').hidden = games.length > 0;
    $('histHint').textContent = P.isAdmin()
      ? 'Administrator mode: open Match actions to edit results or manage League Elo (ranking).'
      : 'Open Match actions to edit your most recent game for ' + P.editMinutes() + ' minutes. Older results need an administrator.';
    var lastDay = '';
    games.forEach(function (g) {
      var d = new Date(g.ts);
      var day = d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
      if (day !== lastDay) { box.appendChild(h('div', 'day', day)); lastDay = day; }
      var win = g.winner, lose = win === 'a' ? 'b' : 'a';
      var scored = g['score_'+win] != null && g['score_'+lose] != null;
      var row=h('div','game feed-match'),txt=h('div','txt'),metaRow=h('div','feed-match-meta');
      var meta=h('small',null,(g.type==='doubles'?'Doubles':'Singles')+' · '+d.toLocaleTimeString([],{hour:'numeric',minute:'2-digit'}));
      var canRate=P.isAdmin()&&Number.isSafeInteger(g.revision)&&(g.canRate||g.rated),canEdit=P.canEdit(g.id);
      if(g.rated)meta.append(document.createTextNode(' · '),h('span','history-rated','✓ Rated'));
      metaRow.appendChild(meta);
      var controls=(canEdit||canRate)?historyActions(g,scored,canRate,canEdit):null;
      if(controls)metaRow.appendChild(controls.trigger);
      txt.append(metaRow,historyTeam(g,win,true,scored),historyTeam(g,lose,false,scored));
      if(controls)txt.appendChild(controls.panel);
      row.appendChild(txt);
      // One self-contained card owns the result and every inline disclosure.
      var card=h('article','feed-match-card');
      card.setAttribute('aria-label',(g.type==='doubles'?'Doubles':'Singles')+' match · '+day+' · '+d.toLocaleTimeString([],{hour:'numeric',minute:'2-digit'}));
      card.appendChild(window.PB.social?window.PB.social.wrap(row,g):row);
      box.appendChild(card);
    });
    if(!closeHistoryActions)historyActionGame=null;
    renderErrList();
  }

  /* One logged error, with a type picker and a delete button when edits are open. Used in History and on the player page. */
  function errRow(e, compact) {
    var d = new Date(e.ts);
    var time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    var open = P.errorsOpen() || P.isAdmin();
    var row = h('div', 'game');
    var txt = h('div', 'txt');
    if (compact) txt.appendChild(document.createTextNode(d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }))); else txt.appendChild(identity({ id: e.player_id, name: e.name }, true));
    txt.appendChild(h('small', null, time));
    row.appendChild(txt);
    if (open) {
      var sel = document.createElement('select');
      sel.className = 'errsel';
      sel.setAttribute('aria-label', 'Error type for ' + e.name + ' at ' + time);
      P.errorTypes.forEach(function (t) {
        var o = document.createElement('option');
        o.value = t.id; o.textContent = t.label; o.selected = t.id === e.type;
        sel.appendChild(o);
      });
      sel.addEventListener('change', function () {
        if (busy) return;
        busy = true;
        P.setErrorType(e.id, sel.value).then(function (res) {
          busy = false;
          if (!res.ok) { toast(res.msg, true); errChanged(); return; }
          toast('Error type changed');
          errChanged();
        });
      });
      row.appendChild(sel);
      var del = h('button', null, TIMES);
      del.type = 'button';
      del.setAttribute('aria-label', 'Delete this error for ' + e.name);
      del.addEventListener('click', function () {
        if (busy) return;
        if (!window.confirm('Delete this error?')) return;
        busy = true;
        P.deleteError(e.id).then(function (res) {
          busy = false;
          if (!res.ok) { toast(res.msg, true); return; }
          toast('Error deleted');
          errChanged();
        });
      });
      row.appendChild(del);
    } else {
      row.appendChild(h('span', 'muted', P.errorType(e.type).label));
    }
    return row;
  }

  /* After an error is changed or removed, refresh every place that shows it. */
  var errDirty = false;
  function errChanged() { errDirty = true; renderStats(); renderErrList(); renderPCard(); renderResults(false); }

  function renderErrList() {
    var box = $('errList');
    if (!box) return;
    var all = P.errors().slice().sort(function (x, y) { return y.ts - x.ts; });
    var list = all.slice(0, 50);
    box.innerHTML = '';
    $('errEmpty').hidden = all.length > 0;
    var open = P.errorsOpen() || P.isAdmin();
    $('errHint').textContent = (open ? 'Anyone can change the type or remove an entry.' : 'Only the person who logged an entry, or an administrator, can change it.') + (all.length > list.length ? ' Showing the latest ' + list.length + '.' : '');
    var lastDay = '';
    list.forEach(function (e) {
      var day = new Date(e.ts).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
      if (day !== lastDay) { box.appendChild(h('div', 'day', day)); lastDay = day; }
      box.appendChild(errRow(e, false));
    });
  }

  var showAdminPassword = false;
  function renderAdmin() {
    var on = P.isAdmin(), password = P.isPasswordAdmin(), account = P.isPlayerAdmin();
    $('adminIn').hidden = password;
    $('adminOut').hidden = !on;
    $('admin-in-copy').textContent = account ? 'Your player account has administrator access. Use the password only to manage administrator permissions.' : 'Administrators can fix or delete any result and manage players.';
    $('admin-password-toggle').hidden = !account || password;
    $('admin-password-toggle').setAttribute('aria-expanded', String(showAdminPassword));
    $('adminForm').hidden = !!(account && !showAdminPassword);
    $('admin-state-copy').textContent = account ? 'Administrator access is linked to your player account.' : 'Administrator mode is on. You can change any result and delete players.';
    $('adminLogout').textContent = password ? (account ? 'Exit password mode' : 'Sign out') : 'Sign out of player account';
    if (window.PB.tournament) window.PB.tournament.refreshAccess();
    if (window.PB.tournamentAdmin) window.PB.tournamentAdmin.refreshAccess();
    if (window.PB.league) window.PB.league.refreshAccess();
    if (window.PB.accounts) window.PB.accounts.refreshAdmin();
  }

  function renderAll() { renderPlay(); renderRoster(); renderStats(); renderHistory(); renderAdmin(); }

  /* ---------- Router and dock ---------- */
  var dock = document.querySelector('.dock');
  var ind = $('dockInd');
  function moveInd(animate) {
    var a = dock.querySelector('[aria-current=page]');
    if (!a) { ind.classList.remove('on'); return; }
    var d = dock.getBoundingClientRect(), r = a.getBoundingClientRect();
    ind.style.width = r.width + 'px';
    ind.style.height = r.height + 'px';
    ind.style.transform = 'translate(' + (r.left - d.left) + 'px,' + (r.top - d.top) + 'px)';
    ind.classList.add('on');
    ind.classList.toggle('anim', !!animate);
  }

  function show(tab, animate) {
    // Legacy History URLs still land on the same game records and social threads.
    var wasFeed = current === 'feed', wasRoster = current === 'players';
    if (tab === 'history') tab = 'feed';
    var account = tab === 'account' || tab === 'my-stats' || /^account-error(?:=|$)/.test(tab) || /^claim=/.test(tab);
    if (account) tab = 'profile';
    var tournament = tab === 'tournament';
    if (tournament) tab = 'league';
    if (TABS.indexOf(tab) < 0) tab = 'play';
    if (wasFeed && tab !== 'feed' && closeHistoryElo) closeHistoryElo(false);
    if (wasFeed && tab !== 'feed') { histScore = null; historyActionGame=null; closeHistoryActions=null; }
    setPop(false);
    var leagueSwitch = animate && current === 'league' && tab === 'league' && $('view-tournament').hidden === tournament;
    if (current !== tab) cancelDetailTransition();
    current = tab;
    if (tab !== 'stats') statPlayer = null;
    if (tab !== 'players' && rosterPlayer != null) { rosterPlayer = null; $('pcard').innerHTML = ''; setRosterChrome(true); }
    TABS.forEach(function (t) { $('view-' + t).hidden = t !== tab; });
    Array.prototype.forEach.call(dock.querySelectorAll('a'), function (a) {
      if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    if (tab === 'stats') { renderStats(); fitLeader(); }
    var utility = tab === 'more' || tab === 'players';
    gear.classList.toggle('settings-active', utility);
    if (tab === 'more') $('settings-more-link').setAttribute('aria-current', 'page');
    else $('settings-more-link').removeAttribute('aria-current');
    if (tab === 'feed') {
      renderHistory();
      if (animate) $('feed-title').focus({ preventScroll: true });
    } else if (tab === 'more' && animate) {
      $(wasRoster ? 'more-players-link' : 'more-title').focus({ preventScroll: true });
    }
    if (tab === 'league') {
      $('view-league').classList.toggle('league-switch', leagueSwitch);
      $('view-league').classList.toggle('league-tournament-active', tournament);
      $('league-standings').hidden = tournament;
      $('view-tournament').hidden = !tournament;
      ['league-standings-link', 'league-tournament-link'].forEach(function (id, i) {
        if ((i === 1) === tournament) $(id).setAttribute('aria-current', 'page');
        else $(id).removeAttribute('aria-current');
      });
      if (tournament && window.PB.tournament) window.PB.tournament.open(animate && !leagueSwitch);
      if (!tournament && window.PB.league) window.PB.league.open(animate);
    } else $('view-tournament').hidden = true;
    if (tab === 'players') renderRoster();
    moveInd(animate);
    window.scrollTo(0, 0);
  }

  // Hash navigation does not emit hashchange when the selected tab is
  // tapped again. Explicitly handle that gesture without resetting live
  // matchups, unsaved profile changes, filters, or comment drafts.
  dock.addEventListener('click', function (event) {
    var link = event.target.closest('a[data-tab]');
    if (!link || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || link.dataset.tab !== current) return;
    if (location.hash !== link.hash) return; // e.g. Tournament -> League standings
    event.preventDefault();
    setPop(false);
    if (current === 'stats' && statPlayer != null) {
      closePlayer(true);
      return;
    }
    window.scrollTo({ top: 0, behavior: calm && calm.matches ? 'auto' : 'smooth' });
  });
  $('stats-all-players').addEventListener('click', function () { closePlayer(false); });
  window.addEventListener('hashchange', function () { show(location.hash.slice(1), true); });
  window.addEventListener('resize', function () { moveInd(false); fitLeader(); });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { moveInd(false); fitLeader(); });
  dock.querySelector('.play').addEventListener('click', function () { launch(dock.querySelector('.bubble'), 'dock'); });

  /* ---------- Settings ---------- */
  var gear = $('gear'), pop = $('settings'), popAnim = null;
  function setPop(open) {
    gear.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      if (popAnim) { popAnim.cancel(); popAnim = null; }
      pop.hidden = false;
      pop.inert = false;
      return;
    }
    if (pop.hidden || popAnim) return;
    if (pop.contains(document.activeElement)) gear.focus({ preventScroll: true });
    pop.inert = true;
    if (!pop.animate || (calm && calm.matches)) { pop.hidden = true; return; }
    /* The pop-in played backwards: same length, mirrored easing, same top-right corner. */
    var a = pop.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(0.9)' }], { duration: 220, easing: 'cubic-bezier(.8,0,.6,.9)', fill: 'forwards' });
    popAnim = a;
    a.onfinish = function () {
      if (popAnim !== a) return;
      popAnim = null;
      pop.hidden = true;
      a.cancel();
    };
  }
  $('settings-more-link').addEventListener('click', function () {
    if (current === 'more') { setPop(false); $('more-title').focus({ preventScroll: true }); window.scrollTo(0, 0); }
  });
  gear.addEventListener('click', function (e) { e.stopPropagation(); setPop(pop.hidden || !!popAnim); });
  document.addEventListener('click', function (e) { if (!pop.hidden && !pop.contains(e.target)) setPop(false); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') setPop(false); });
  function markTheme() {
    Array.prototype.forEach.call(pop.querySelectorAll('[data-theme-choice]'), function (b) {
      b.classList.toggle('on', b.dataset.themeChoice === window.PickleTheme.get());
    });
  }
  Array.prototype.forEach.call(pop.querySelectorAll('[data-theme-choice]'), function (b) {
    b.addEventListener('click', function () { window.PickleTheme.set(b.dataset.themeChoice); markTheme(); });
  });
  markTheme();

  /* ---------- Events ---------- */
  function submitPlayer(inputId, msgId) {
    var inp = $(inputId);
    P.addPlayer(inp.value).then(function (r) {
      status($(msgId), r.msg, r.ok);
      if (r.ok) { inp.value = ''; } else { shake(inp); }
      renderPlay(); renderRoster(); renderStats();
      if (inputId === 'nameInput') inp.focus();
    });
  }
  $('addForm').addEventListener('submit', function (e) { e.preventDefault(); submitPlayer('nameInput', 'msg'); });
  $('pForm').addEventListener('submit', function (e) { e.preventDefault(); submitPlayer('pName', 'pMsg'); });

  /* Clear also wipes the shuffle on screen, so old matches can never come back. */
  $('clearToday').addEventListener('click', function () {
    P.clearToday();
    editing = false;
    errMode = false;
    errPick = null;
    picked = null;
    status($('msg'), '', true);
    renderPlay(); renderRoster(); renderResults(false);
  });

  $('shuffle').addEventListener('click', function () {
    var r = P.state().round;
    runRound(r && !P.hasResults() ? 'redeal' : 'next');
  });

  function bindStatSegment(id, choose) {
    var segment = $(id);
    segment.addEventListener('click', function (e) {
      var b = e.target.closest('button');
      if (!b || b.classList.contains('on')) return;
      choose(b.dataset.f);
      Array.prototype.forEach.call(segment.querySelectorAll('button'), function (x) {
        x.classList.toggle('on', x === b);
        x.setAttribute('aria-pressed', String(x === b));
      });
      refreshStatFilters();
    });
  }

  function refreshStatFilters() {
    statFx.forEach(function (a) { a.cancel(); });
    statFx = [];
    renderStats();
    if (calm && calm.matches) return;
    [document.querySelector('#view-stats .tiles'), $('board')].forEach(function (node) {
      if (node.animate) statFx.push(node.animate([
        { opacity: .6, transform: 'translateY(5px)' }, { opacity: 1, transform: 'none' }
      ], { duration: 180, easing: 'cubic-bezier(.22,.61,.36,1)' }));
    });
  }

  function applyStatPeriod(period) {
    statPeriod = period;
    $('statPeriodText').textContent = statsPeriodLabel(period, true);
    var toggle = $('statPeriodToggle');
    toggle.setAttribute('aria-label', 'Dates: ' + statsPeriodLabel(period));
    toggle.setAttribute('aria-expanded', 'false');
    $('statPeriodForm').hidden = true;
    toggle.focus({ preventScroll: true });
    refreshStatFilters();
  }

  $('statPeriodToggle').addEventListener('click', function () {
    var form = $('statPeriodForm'), open = form.hidden;
    if (open) {
      $('statFrom').value = statPeriod ? statPeriod.from : '';
      $('statThrough').value = statPeriod ? statPeriod.through : '';
      $('statThrough').setCustomValidity('');
    }
    form.hidden = !open;
    this.setAttribute('aria-expanded', String(open));
  });
  ['statFrom', 'statThrough'].forEach(function (id) {
    $(id).addEventListener('input', function () { $('statThrough').setCustomValidity(''); });
    $(id).addEventListener('change', function () { $('statThrough').setCustomValidity(''); });
  });
  $('statPeriodForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var end = $('statThrough'), period = P.statsRange($('statFrom').value, end.value);
    if (!period) {
      end.setCustomValidity('Choose an end date on or after the start date.');
      end.reportValidity();
      return;
    }
    applyStatPeriod(period);
  });
  $('statAllTime').addEventListener('click', function () { applyStatPeriod(null); });
  $('statReportOpen').addEventListener('click', openStatsReport);
  bindStatSegment('statSeg', function (value) { statFilter = value; });
  bindStatSegment('statSource', function (value) { statSource = value; });
  $('sortBy').addEventListener('change', renderStats);

  $('exportBtn').addEventListener('click', function () {
    var blob = new Blob([P.exportJSON()], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'dink-teams-backup-' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    status($('dataMsg'), 'Copy downloaded.', true);
  });

  $('admin-password-toggle').addEventListener('click', function () {
    showAdminPassword = !showAdminPassword; renderAdmin();
  });
  $('adminForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var inp = $('adminPass');
    P.adminLogin(inp.value).then(function (r) {
      status($('adminMsg'), r.ok ? 'Signed in as administrator.' : r.msg, r.ok);
      if (r.ok) { inp.value = ''; showAdminPassword = false; }
      renderAll(); renderResults(false);
    });
  });
  $('adminLogout').addEventListener('click', function () {
    if (!P.isPasswordAdmin() && P.isPlayerAdmin()) {
      // End the account session, not just a cosmetic admin flag.
      P.accountSignOut().then(function (r) {
        try { sessionStorage.setItem('dink-return-profile', '1'); } catch (e) {}
        location.assign(r.next === '/#account' ? '/#profile' : r.next);
      }).catch(function (err) { status($('adminMsg'), err.message, false); });
      return;
    }
    P.adminLogout().then(function () {
      status($('adminMsg'), P.isPlayerAdmin() ? 'Password mode ended. Your player account still has administrator access.' : 'Signed out.', true);
      renderAll(); renderResults(false);
    });
  });
  $('importBtn').addEventListener('click', function () { $('importFile').click(); });
  $('importFile').addEventListener('change', function (e) {
    var f = e.target.files[0];
    if (!f) return;
    var rd = new FileReader();
    rd.onload = function () {
      if (!window.confirm('Add the players and games in this file to the shared stats? Games already saved are skipped.')) return;
      P.importBackup(String(rd.result)).then(function (r) {
        status($('adminMsg'), r.msg, r.ok);
        if (r.ok) { renderAll(); renderResults(false); }
      });
    };
    rd.readAsText(f);
    e.target.value = '';
  });
  $('importLocalBtn').addEventListener('click', function () {
    if (!window.confirm('Add the games saved in this browser by the old version to the shared stats? Games already saved are skipped.')) return;
    P.importLocalOld().then(function (r) {
      status($('adminMsg'), r.msg, r.ok);
      if (r.ok) { renderAll(); renderResults(false); }
    });
  });
  $('resetLocal').addEventListener('click', function () {
    if (!window.confirm('Clear who is here today and the current shuffle on this device?')) return;
    P.resetLocal();
    seen = {};
    editing = false;
    errMode = false;
    errPick = null;
    picked = null;
    renderAll(); renderResults(false);
    toast('Lineup reset');
  });

  /* ---------- Start and sync ---------- */
  function afterRefresh(res) {
    if (!res.ok) {
      if (res.first) toast("Can't reach the server. Showing the last saved stats.", true);
      return;
    }
    if (current === 'league' && !$('league-standings').hidden && window.PB.league) window.PB.league.refresh();
    var s = P.sig();
    if (s !== lastSig) {
      lastSig = s;
      renderAll();
      renderResults(false);
      if (window.PB.tournament) window.PB.tournament.refreshRoster();
      window.PB.identity.refresh();
      if (window.PB.accounts) { window.PB.accounts.renderStats(); window.PB.accounts.checkWelcome(); }
    }
  }
  function sync() { return P.refresh().then(afterRefresh); }
  window.PB.refreshStats = sync;
  window.PB.renderAccountStats = function (id) {
    var box = $('account-stats-detail');
    if (P.state().players.some(function (p) { return p.id === id; })) {
      renderDetail(box, id, function () {}, true, true);
      return true;
    }
    return false;
  };

  buildCourts();
  buildTwoOne();
  buildRanked();
  buildSkip();
  var pcard = h('div', 'scroll detail');
  pcard.id = 'pcard';
  pcard.hidden = true;
  $('roster').parentNode.insertBefore(pcard, $('pForm'));
  renderAll();
  renderResults(false);
  try {
    if (sessionStorage.getItem('dink-return-profile')) {
      sessionStorage.removeItem('dink-return-profile');
      if (!location.hash) history.replaceState(null, '', '#profile');
    }
  } catch (e) {}
  show(location.hash.slice(1), false);
  sync();
  setInterval(function () { if (!document.hidden) sync(); }, 45000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) sync(); });
})();
