(function () {
  'use strict';
  var dock = document.querySelector('.dock');
  if (!dock) return;
  var NEED = 5, WINDOW = 2000, COUNT = 30, MAX_SETS = 10, SPAWN = 1000, CALM_MS = 1500, FLOOR_MAX = 7000, HARD_STOP = 16000;
  var G = 3800, E_BALL = 0.7, E_WALL = 0.7, E_FLOOR = 0.65, MU = 0.35, INERTIA = 2 / 3, KF = 1 + 1 / INERTIA;
  var BOUNCE_MIN = 40, STEP = 1 / 240, ITER = 5, SLOP = 0.2, PUSH = 0.8;
  var REST_V = 50, REST_W = 40, ROLL_K = 4, ROLL_DEC = 280, SPIN_K = 4;
  var WAKE_V = 80, SWIPE_R = 16, MAX_V = 2200, MIN_SWIPE = 150;
  var BTN_DELAY = 1000, HOLD_MS = 1500, BLAST = 3400, LIFT = 1200, MAXB = 3600;
  var BOMB_R = 26, BOMB_M = 60, BOMB_GRAV = 6000, BOMB_V = 2000, UPBIAS = 0.3;
  var PALETTE = [
    { body: '#f7d117', ink: '#6b5500' },
    { body: '#f58a1f', ink: '#6e3300' },
    { body: '#4cb944', ink: '#1f5a1a' }
  ];
  var CHAMPION_COOLDOWN = 5000, TROPHY_SPIKE_SCALE = 0.8;
  var taps = [], show = null, lastChampionAt = -Infinity, reactionBursts = [];
  var reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)');

  window.DinkEaster = {
    reactionBurst: startReactionBurst,
    celebrateChampion: function () {
      var now = performance.now();
      if (now - lastChampionAt < CHAMPION_COOLDOWN || (reducedMotion && reducedMotion.matches)) return;
      if (show) show.stop();
      start('trophies');
      if (show) lastChampionAt = now;
    },
    stopChampion: function () {
      if (show && show.kind === 'trophies') show.stop();
    }
  };

  dock.addEventListener('click', function (e) {
    var a = e.target && e.target.closest ? e.target.closest('a[data-tab="play"]') : null;
    if (!a) return;
    var now = Date.now();
    taps.push(now);
    taps = taps.filter(function (t) { return now - t <= WINDOW; });
    if (taps.length >= NEED) {
      taps = [];
      if (show && show.kind === 'trophies') show.stop();
      if (!show) start('pickleballs');
      else if (show.sets < MAX_SETS) show.add();
    }
  }, true);

  function bounce(e, v) {
    var s = (v - BOUNCE_MIN) / 300;
    return s <= 0 ? 0 : Math.min(e, e * s);
  }
  function wake(b) { if (b.sleep) { b.sleep = false; b.rest = 0; } }
  function collide(p, q) {
    var dx = q.x - p.x, dy = q.y - p.y, min = p.r + q.r, d2 = dx * dx + dy * dy;
    if (d2 >= min * min || d2 === 0) return;
    var d = Math.sqrt(d2), nx = dx / d, ny = dy / d;
    var vn = (q.vx - p.vx) * nx + (q.vy - p.vy) * ny;
    if (vn < -WAKE_V || p.bomb || q.bomb) { wake(p); wake(q); }
    var ip = p.sleep ? 0 : 1 / p.m, iq = q.sleep ? 0 : 1 / q.m, sum = ip + iq;
    if (sum === 0) return;
    var pen = min - d - SLOP;
    if (pen > 0) {
      var c = (PUSH * pen) / sum;
      p.x -= nx * c * ip; p.y -= ny * c * ip;
      q.x += nx * c * iq; q.y += ny * c * iq;
    }
    p.touch = true; q.touch = true;
    var jn = 0;
    if (vn < 0) {
      jn = (-(1 + bounce(E_BALL, -vn)) * vn) / sum;
      p.vx -= jn * ip * nx; p.vy -= jn * ip * ny;
      q.vx += jn * iq * nx; q.vy += jn * iq * ny;
    }
    var tx = -ny, ty = nx;
    var vt = (p.vx - q.vx) * tx + (p.vy - q.vy) * ty + p.w * p.r + q.w * q.r;
    var jt = -vt / (KF * sum), lim = MU * jn;
    if (jt > lim) jt = lim; else if (jt < -lim) jt = -lim;
    p.vx += jt * ip * tx; p.vy += jt * ip * ty;
    q.vx -= jt * iq * tx; q.vy -= jt * iq * ty;
    if (!p.sleep) p.w += jt / (INERTIA * p.m * p.r);
    if (!q.sleep) q.w += jt / (INERTIA * q.m * q.r);
  }

  function segDist(px, py, ax, ay, bx, by) {
    var dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    var t = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  }
  function stop(a) { if (a) { try { a.cancel(); } catch (e) {} } }

  // A short, non-interactive version of the Easter egg physics. Each native
  // emoji is a small ball using the same collision solver and restitution.
  function startReactionBurst(emoji, origin) {
    if (!emoji || !origin || (reducedMotion && reducedMotion.matches) || document.hidden) return;
    if (!Number.isFinite(origin.x) || !Number.isFinite(origin.y) || !Number.isFinite(origin.size) || origin.size <= 0) return;
    // A few quick taps may overlap naturally without growing unbounded.
    if (reactionBursts.length >= 3) reactionBursts[0]();
    var layer = document.createElement('div');
    layer.className = 'reaction-burst';
    layer.setAttribute('aria-hidden', 'true');
    layer.style.cssText = 'position:fixed;inset:0;overflow:hidden;pointer-events:none;z-index:59;user-select:none;contain:strict';
    var r = origin.size * 0.52, size = origin.size, balls = [];
    var count = 5 + Math.floor(Math.random() * 6), phase = Math.random() * Math.PI * 2;
    var start = performance.now(), last = start, acc = 0, raf = 0, finished = false;
    var RELEASE = 1700, LIMIT = 3100;
    function viewport() {
      var v = window.visualViewport;
      return v ? { left: v.offsetLeft, top: v.offsetTop, right: v.offsetLeft + v.width, bottom: v.offsetTop + v.height } :
        { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
    }
    function clamp(value, low, high) { return Math.max(low, Math.min(high, value)); }
    var view = viewport();
    var x = clamp(origin.x, view.left + r, view.right - r), y = clamp(origin.y, view.top + r, view.bottom - r);
    for (var i = 0; i < count; i++) {
      var angle = phase + (i + (Math.random() - .5) * .45) * Math.PI * 2 / count;
      var speed = 235 + Math.random() * 175, cx = Math.cos(angle), cy = Math.sin(angle);
      var glyph = document.createElement('span');
      glyph.className = 'reaction-particle';
      glyph.textContent = emoji;
      glyph.style.cssText = 'position:absolute;left:0;top:0;display:block;line-height:1;white-space:nowrap;transform-origin:center;will-change:transform';
      glyph.style.fontSize = size + 'px';
      glyph.style.fontFamily = origin.font || 'inherit';
      layer.appendChild(glyph);
      balls.push({ el: glyph, x: x + cx * r * .65, y: y + cy * r * .65, vx: cx * speed,
        vy: cy * speed - 75, r: r, m: r * r, a: 0, w: (Math.random() - .5) * 4, sleep: false, touch: false, gone: false });
    }
    document.body.appendChild(layer);
    reactionBursts.push(finish);
    function finish() {
      if (finished) return;
      finished = true;
      cancelAnimationFrame(raf);
      layer.remove();
      reactionBursts = reactionBursts.filter(function (f) { return f !== finish; });
      window.removeEventListener('hashchange', finish);
      document.removeEventListener('visibilitychange', onVisibility);
      if (reducedMotion && reducedMotion.removeEventListener) reducedMotion.removeEventListener('change', onMotionChange);
    }
    function onVisibility() { if (document.hidden) finish(); }
    function onMotionChange(e) { if (e.matches) finish(); }
    function bounds(b, floor, v) {
      if (b.x < v.left + r) { b.x = v.left + r; if (b.vx < 0) b.vx = -b.vx * bounce(E_WALL, -b.vx); }
      if (b.x > v.right - r) { b.x = v.right - r; if (b.vx > 0) b.vx = -b.vx * bounce(E_WALL, b.vx); }
      if (b.y < v.top + r) { b.y = v.top + r; if (b.vy < 0) b.vy = -b.vy * bounce(E_WALL, -b.vy); }
      if (floor && b.y > v.bottom - r) {
        b.y = v.bottom - r;
        if (b.vy > 0) {
          var jn = (1 + bounce(E_FLOOR, b.vy)) * b.vy * b.m;
          b.vy = -b.vy * bounce(E_FLOOR, b.vy);
          var jt = clamp(-(b.vx - b.w * b.r) * b.m / KF, -MU * jn, MU * jn);
          b.vx += jt / b.m;
          b.w -= jt / (INERTIA * b.m * b.r);
        }
      }
    }
    function step(h, floor, v) {
      balls.forEach(function (b) {
        if (b.gone) return;
        b.vy += G * (floor ? .46 : 1) * h;
        b.vx *= 1 - .28 * h; b.w *= 1 - .35 * h;
        b.x += b.vx * h; b.y += b.vy * h; b.a += b.w * h;
        b.touch = false;
      });
      for (var it = 0; it < ITER; it++) {
        for (var k = 0; k < balls.length; k++) {
          if (balls[k].gone) continue;
          for (var m = k + 1; m < balls.length; m++) if (!balls[m].gone) collide(balls[k], balls[m]);
          bounds(balls[k], floor, v);
        }
      }
    }
    function draw() {
      balls.forEach(function (b) {
        if (!b.gone) b.el.style.transform = 'translate3d(' + b.x + 'px,' + b.y + 'px,0) translate(-50%,-50%) rotate(' + b.a + 'rad)';
      });
    }
    function frame(now) {
      var elapsed = now - start, v = viewport(), floor = elapsed < RELEASE;
      acc += Math.min((now - last) / 1000, .05); last = now;
      while (acc >= STEP) { step(STEP, floor, v); acc -= STEP; }
      var alive = 0;
      balls.forEach(function (b) {
        if (!floor && !b.gone && b.y > v.bottom + size * 2) { b.gone = true; b.el.remove(); }
        if (!b.gone) alive++;
      });
      draw();
      if (!alive || elapsed >= LIMIT) { finish(); return; }
      raf = requestAnimationFrame(frame);
    }
    window.addEventListener('hashchange', finish);
    document.addEventListener('visibilitychange', onVisibility);
    if (reducedMotion && reducedMotion.addEventListener) reducedMotion.addEventListener('change', onMotionChange);
    draw(); raf = requestAnimationFrame(frame);
    return finish; // Let an unsuccessful save cancel its own visual feedback.
  }

  // Both celebrations share the ball simulation, palette, and Spike controls.
  function start(kind) {
    if (reducedMotion && reducedMotion.matches) return;
    var trophies = kind === 'trophies';
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var W = window.innerWidth, H = window.innerHeight;
    var cv = document.createElement('canvas');
    cv.setAttribute('aria-hidden', 'true');
    cv.dataset.easter = kind;
    cv.style.cssText = 'position:fixed;left:0;top:0;width:100%;height:100%;pointer-events:none;z-index:60';
    cv.width = Math.round(W * dpr);
    cv.height = Math.round(H * dpr);
    var ctx = cv.getContext('2d');
    if (!ctx) return;
    document.body.appendChild(cv);
    var dots = [[12, 7.2], [7.6, 10], [16.4, 10], [12, 12], [8.4, 15], [15.6, 15], [12, 16.8]];
    var prevTouch = document.documentElement.style.touchAction;
    document.documentElement.style.touchAction = 'none';

    var balls = [], bombs = [], fxs = [], btns = [], leaving = [], box = null, btnArmed = true, ceilOn = false;
    var t0 = performance.now(), last = t0, floorOn = true, calm = 0, acc = 0, raf = 0, lp = null, simT = 0, setAt = 0, holdUntil = 0;

    // Cup coordinates are in design units, with the origin at its base.
    var bowl = [[-89,-174],[-81,-145],[-67,-123],[-49,-109],[-26,-100],
      [26,-100],[49,-109],[67,-123],[81,-145],[89,-174]];
    var unit = Math.min(1.55, W / 244, H / 390);
    var cupCenter = 90 * unit;
    // A rotation-proof envelope for the full artwork, including handles and stroke.
    var cupExitRadius = Math.hypot(124, 100) * unit;
    var cup = trophies ? { x: W / 2, y: -12, vx: 0, vy: 120, a: 0, w: 0,
      landed: false, loose: false, gone: false } : null;

    function spawnSet(base) {
      for (var i = 0; i < COUNT; i++) {
        // Use smaller otherwise identical balls so all 30 fit in the cup.
        var r = cup ? (6 + Math.random() * 2.6) * unit : 13 + Math.random() * 8;
        var c = PALETTE[Math.floor(Math.random() * PALETTE.length)];
        balls.push({
          x: cup ? cup.x + (Math.random() - 0.5) * 92 * unit : r + Math.random() * Math.max(1, W - 2 * r),
          y: -r - Math.random() * 60,
          vx: (Math.random() - 0.5) * (cup ? 44 * unit : 240), vy: Math.random() * 200,
          r: r, m: r * r, a: Math.random() * 6.28, w: (Math.random() - 0.5) * 6,
          at: base + (i * SPAWN) / COUNT + Math.random() * 40,
          body: c.body, ink: c.ink,
          live: false, gone: false, floor: false, touch: false, sleep: false, rest: 0, freed: false, bomb: false
        });
      }
    }
    if (!cup) spawnSet(0);
    show = {
      kind: kind,
      stop: finish,
      sets: 1,
      add: function () {
        var el = performance.now() - t0;
        show.sets++;
        setAt = el; calm = 0; btnArmed = true; ceilOn = false; holdUntil = 0;
        spawnSet(el);
        if (!floorOn) {
          floorOn = true;
          balls.forEach(function (b) {
            if (!b.live || b.gone) return;
            if (b.y > H - b.r) b.gone = true;
            else if (b.x > b.r && b.x < W - b.r) b.freed = false;
          });
        }
      }
    };


    function moveCup(h, el) {
      if (cup.gone) return;
      if (!(floorOn && !cup.loose && cup.landed && cup.vy === 0)) {
        cup.vy += G * h;
        cup.y += cup.vy * h;
      }
      if (cup.loose) {
        cup.x += cup.vx * h;
        cup.a += cup.w * h;
        // The floor ends at the screen edge. A partly hidden trophy keeps
        // its momentum instead of repeatedly hitting an invisible floor.
        if (floorOn && cup.x >= 0 && cup.x <= W && cup.vy > 0) {
          var extent = unit * (90 * Math.abs(Math.cos(cup.a)) + 112 * Math.abs(Math.sin(cup.a)));
          if (cup.y - cupCenter + extent > H) {
            cup.y = H + cupCenter - extent;
            cup.vy *= -0.3;
          }
        }
      } else if (floorOn && cup.y >= H) {
        cup.y = H;
        // A wide base and low restitution keep the heavy trophy upright.
        cup.vy = cup.vy > 135 ? -cup.vy * 0.12 : 0;
        if (!cup.landed) {
          cup.landed = true;
          setAt = el;
          spawnSet(el + 100);
        }
      }
      if (cup.y - cupCenter - cupExitRadius > H ||
        cup.x + cupExitRadius < 0 || cup.x - cupExitRadius > W) cup.gone = true;
    }

    function cupBounds(b) {
      if (!cup.landed || cup.loose || !floorOn || b.bomb || (b.sleep && cup.vy === 0)) return;
      var x = (b.x - cup.x) / unit, y = (b.y - cup.y) / unit, r = b.r / unit;
      if (y < -174 - r || y > -100 + r || Math.abs(x) > 89 + r) return;
      for (var i = 1; i < bowl.length; i++) {
        var a = bowl[i - 1], z = bowl[i], dx = z[0] - a[0], dy = z[1] - a[1];
        var t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy)));
        var nx = x - a[0] - dx * t, ny = y - a[1] - dy * t;
        var dd = nx * nx + ny * ny;
        if (dd >= r * r || !dd) continue;
        var d = Math.sqrt(dd);
        nx /= d; ny /= d;
        var push = r - d;
        x += nx * push; y += ny * push;
        b.x = cup.x + x * unit; b.y = cup.y + y * unit;
        b.touch = true;
        var vn = b.vx * nx + (b.vy - cup.vy) * ny;
        if (vn < 0) {
          if (vn < -WAKE_V) wake(b);
          var j = -(1 + bounce(0.17, -vn)) * vn;
          b.vx += nx * j; b.vy += ny * j;
        }
      }
    }

    function bounds() {
      for (var k = 0; k < balls.length; k++) {
        var b = balls[k];
        if (!b.live || b.gone) continue;
        if (cup) cupBounds(b);
        if (b.sleep) continue;
        if (!b.freed) {
          if (b.x < b.r) { b.x = b.r; if (b.vx < 0) b.vx = -b.vx * bounce(E_WALL, -b.vx); }
          else if (b.x > W - b.r) { b.x = W - b.r; if (b.vx > 0) b.vx = -b.vx * bounce(E_WALL, b.vx); }
        }
        if (ceilOn && b.y < b.r) { b.y = b.r; if (b.vy < 0) b.vy = -b.vy * bounce(E_WALL, -b.vy); }
        if (floorOn && b.y > H - b.r) {
          b.y = H - b.r;
          var jn = 0;
          if (b.vy > 0) {
            var e = b.bomb ? 0 : bounce(E_FLOOR, b.vy);
            if (b.bomb && b.hitAt === null) b.hitAt = simT;
            jn = (1 + e) * b.vy * b.m;
            b.vy = -e * b.vy;
          }
          var vs = b.vx - b.w * b.r;
          var jt = (-vs * b.m) / KF, lim = MU * jn;
          if (jt > lim) jt = lim; else if (jt < -lim) jt = -lim;
          b.vx += jt / b.m;
          b.w -= jt / (INERTIA * b.m * b.r);
          b.floor = true;
        }
      }
    }

    function step(h, el) {
      var k, m, b, it, dv, dw;
      simT += h;
      if (cup) moveCup(h, el);
      for (k = 0; k < balls.length; k++) {
        b = balls[k];
        if (b.gone || b.sleep) continue;
        if (!b.live) { if (el >= b.at) b.live = true; else continue; }
        b.vy += (b.bomb ? BOMB_GRAV : G) * h;
        b.vx *= 1 - 0.1 * h;
        b.w *= 1 - 0.1 * h;
        if (b.floor) {
          b.vx *= 1 - ROLL_K * h;
          b.w *= 1 - ROLL_K * h;
        }
        if (!b.bomb && (b.floor || b.touch)) {
          dv = ROLL_DEC * h;
          dw = dv / b.r;
          b.vx = b.vx > dv ? b.vx - dv : (b.vx < -dv ? b.vx + dv : 0);
          b.w = b.w > dw ? b.w - dw : (b.w < -dw ? b.w + dw : 0);
        }
        if (b.touch && !b.bomb) b.w *= 1 - SPIN_K * h;
        if (!b.bomb && (!cup || floorOn)) {
          if ((b.floor || b.touch) && b.vx * b.vx + b.vy * b.vy < REST_V * REST_V && Math.abs(b.w * b.r) < REST_W) b.rest += h;
          else b.rest = 0;
          if (b.rest > 0.25) { b.sleep = true; b.vx = 0; b.vy = 0; b.w = 0; }
        }
        b.floor = false; b.touch = false;
        if (b.sleep) continue;
        b.x += b.vx * h; b.y += b.vy * h; b.a += b.w * h;
      }
      for (it = 0; it < ITER; it++) {
        for (k = 0; k < balls.length; k++) {
          if (!balls[k].live || balls[k].gone) continue;
          for (m = k + 1; m < balls.length; m++) {
            if (balls[m].live && !balls[m].gone) collide(balls[k], balls[m]);
          }
        }
        bounds();
      }
    }

    function hit(ax, ay, px, py, pvx, pvy) {
      for (var k = 0; k < balls.length; k++) {
        var b = balls[k];
        if (!b.live || b.gone || b.bomb) continue;
        if (segDist(b.x, b.y, ax, ay, px, py) > b.r + SWIPE_R) continue;
        wake(b);
        b.vx += (pvx * 0.8 - b.vx) * 0.6;
        b.vy += (pvy * 0.8 - b.vy) * 0.6;
        var sp = Math.hypot(b.vx, b.vy);
        if (sp > MAX_V) { b.vx *= MAX_V / sp; b.vy *= MAX_V / sp; sp = MAX_V; }
        b.w += (((px - b.x) * pvy - (py - b.y) * pvx) / (b.r * b.r)) * 0.3;
        if (sp > 500) b.freed = true;
      }
    }
    function onDown(e) { lp = { x: e.clientX, y: e.clientY, t: performance.now() }; }
    function onMove(e) {
      var now = performance.now(), x = e.clientX, y = e.clientY;
      if (lp && now > lp.t) {
        var dt = Math.max(now - lp.t, 8) / 1000;
        var vx = (x - lp.x) / dt, vy = (y - lp.y) / dt;
        if (Math.hypot(vx, vy) > MIN_SWIPE) hit(lp.x, lp.y, x, y, vx, vy);
      }
      lp = { x: x, y: y, t: now };
    }
    function onEnd() { lp = null; }
    window.addEventListener('pointerdown', onDown, { passive: true });
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerup', onEnd, { passive: true });
    window.addEventListener('pointercancel', onEnd, { passive: true });

    function openFloor() {
      floorOn = false;
      ceilOn = false;
      balls.forEach(function (b) {
        if (b.gone) return;
        wake(b);
        b.vx += (Math.random() - 0.5) * 120;
      });
    }

    /* The button count follows the trigger count: trigger 1 shows 1, trigger 2 shows 2, and so on up to 10.
       A new trigger tops up the buttons already on screen instead of waiting for them to clear.
       The stack is anchored 25% of the screen height above the bottom and grows upward, then wraps left.
       Each button sits in a slot. Slots take part in the layout and slide to close gaps; the button inside
       runs the entrance and exit animations, so the two never fight over the same transform. */
    function hideBtns(slide) {
      var list = btns, wrap = box;
      btns = [];
      box = null;
      list.forEach(function (el, i) {
        el.style.pointerEvents = 'none';
        if (!el.animate) return;
        if (slide) el.animate([{ transform: 'translateX(0)', opacity: 1 }, { transform: 'translateX(170%)', opacity: 1 }], { duration: 380, delay: i * 30, easing: 'cubic-bezier(.5,0,.9,.4)', fill: 'forwards' });
        else el.animate([{ opacity: 1, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(0.6)' }], { duration: 180, fill: 'forwards' });
      });
      setTimeout(function () { if (wrap && wrap.parentNode) wrap.parentNode.removeChild(wrap); }, slide ? 440 + list.length * 30 : 220);
    }
    function dropLeaving(slot) {
      if (slot.parentNode) slot.parentNode.removeChild(slot);
      leaving = leaving.filter(function (l) { return l.el !== slot; });
    }
    function pressBtn(el) {
      var at = btns.indexOf(el);
      if (at < 0) return;
      var slot = el._slot, can = !!el.animate, first = [], i, pr, cs, fromT = 'none', fromO = '1', dx, dy, r, rects;
      btns.splice(at, 1);
      el.style.pointerEvents = 'none';
      /* First: where everything is on screen right now, including any slide still in progress. */
      for (i = 0; i < btns.length; i++) first.push(btns[i]._slot.getBoundingClientRect());
      pr = slot.getBoundingClientRect();
      if (can) { cs = getComputedStyle(el); fromT = cs.transform; fromO = cs.opacity; }
      stop(el._in);
      stop(slot._flip);
      /* The pressed slot leaves the layout immediately and plays its exit where it stands. */
      slot.style.cssText = 'position:fixed;left:' + pr.left + 'px;top:' + pr.top + 'px;width:' + pr.width + 'px;height:' + pr.height + 'px;margin:0;display:flex;z-index:61;pointer-events:none';
      document.body.appendChild(slot);
      if (can) {
        el.animate([{ transform: fromT, opacity: fromO }, { transform: 'scale(0.6)', opacity: 0 }], { duration: 180, fill: 'forwards' });
        leaving.push({ el: slot, t: setTimeout(function () { dropLeaving(slot); }, 200) });
      } else if (slot.parentNode) {
        slot.parentNode.removeChild(slot);
      }
      /* Last: where each survivor belongs now. Slide from the first position to the last one. */
      for (i = 0; i < btns.length; i++) stop(btns[i]._slot._flip);
      rects = [];
      for (i = 0; i < btns.length; i++) rects.push(btns[i]._slot.getBoundingClientRect());
      if (can) {
        for (i = 0; i < btns.length; i++) {
          r = rects[i];
          dx = first[i].left - r.left;
          dy = first[i].top - r.top;
          if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
          btns[i]._slot._flip = btns[i]._slot.animate([{ transform: 'translate(' + dx + 'px,' + dy + 'px)' }, { transform: 'translate(0px,0px)' }], { duration: 240, easing: 'cubic-bezier(.22,.61,.36,1)' });
        }
      }
      if (!btns.length && box) {
        var wrap = box;
        box = null;
        if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
      }
      dropBomb();
    }
    function showBtns() {
      var n = Math.max(1, Math.min(show ? show.sets : 1, MAX_SETS));
      var add = n - btns.length, i, el, slot;
      btnArmed = false;
      if (add <= 0) return;
      if (!box) {
        box = document.createElement('div');
        box.style.cssText = 'position:fixed;right:12px;bottom:25%;z-index:61;display:flex;flex-direction:column-reverse;flex-wrap:wrap-reverse;align-items:flex-end;gap:8px;max-height:calc(75vh - 12px);pointer-events:none';
        document.body.appendChild(box);
      }
      for (i = 0; i < add; i++) {
        slot = document.createElement('div');
        slot.style.cssText = 'display:flex;flex:none';
        el = document.createElement('button');
        el.type = 'button';
        el.textContent = 'Spike';
        el.setAttribute('aria-label', trophies ? 'Spike the trophy' : 'Spike a pickleball bomb');
        el.style.cssText = 'flex:none;padding:.6rem 1.05rem;border-radius:999px;border:2px solid #fff;background:#d92d20;color:#fff;font-family:inherit;font-weight:800;font-size:1rem;letter-spacing:.06em;box-shadow:0 6px 18px rgba(217,45,32,.5);cursor:pointer;touch-action:manipulation;pointer-events:auto';
        el.addEventListener('click', pressBtn.bind(null, el));
        el._slot = slot;
        slot.appendChild(el);
        box.appendChild(slot);
        btns.push(el);
        if (el.animate) el._in = el.animate([{ transform: 'scale(0) rotate(-12deg)', opacity: 0 }, { transform: 'scale(1.15) rotate(3deg)', opacity: 1, offset: 0.7 }, { transform: 'scale(1) rotate(0deg)', opacity: 1 }], { duration: 420, delay: i * 60, easing: 'cubic-bezier(.3,1.4,.5,1)', fill: 'both' });
      }
    }

    // The projectile uses the original floor impact, even when it passes through the bowl.
    function dropBomb() {
      var r = BOMB_R;
      var color = trophies ? PALETTE[Math.floor(Math.random() * PALETTE.length)] : null;
      var b = {
        x: cup ? cup.x + (Math.random() - 0.5) * 70 * unit : W * 0.2 + Math.random() * W * 0.6,
        y: -r - 10, vx: (Math.random() - 0.5) * 160, vy: BOMB_V,
        r: r, m: BOMB_M * r * r, a: 0, w: 0, at: 0, live: true, gone: false, floor: false, touch: false,
        sleep: false, rest: 0, freed: false, bomb: true, hitAt: null, color: color
      };
      bombs.push(b);
      balls.push(b);
    }

    /* Each bomb explodes on its own at impact. The floor stays for HOLD_MS after the last impact so more spikes
       and triggers can land, then it opens. */
    function explode(b, now) {
      var bx = b.x, by = b.y, reach = Math.max(W, H) * 0.9;
      var at = bombs.indexOf(b);
      if (at >= 0) bombs.splice(at, 1);
      b.gone = true;
      calm = 0;
      ceilOn = true;
      holdUntil = (now - t0) + HOLD_MS;
      setAt = (now - t0) - SPAWN;
      balls.forEach(function (o) {
        if (o.gone || !o.live || o.bomb) return;
        wake(o);
        var dx = o.x - bx, dy = o.y - by, d = Math.hypot(dx, dy) || 1;
        var f = Math.max(0.3, 1 - d / reach);
        var ux = dx / d, uy = dy / d - UPBIAS, un = Math.hypot(ux, uy) || 1;
        ux /= un; uy /= un;
        o.vx += ux * BLAST * f;
        o.vy += uy * BLAST * f - LIFT * f;
        var sp = Math.hypot(o.vx, o.vy);
        if (sp > MAXB) { o.vx *= MAXB / sp; o.vy *= MAXB / sp; }
        o.w += (Math.random() - 0.5) * 20;
        o.freed = false;
      });
      if (cup && !cup.loose) {
        var side = bx < cup.x ? 1 : -1;
        cup.loose = true;
        cup.vx = side * 490;
        cup.vy = -1420;
        cup.w = side * 5.0;
      }
      fxs.push({ x: bx, y: by, t: now });
      if (navigator.vibrate) { try { navigator.vibrate(80); } catch (e) {} }
    }

    function goldGradient() {
      var g = ctx.createLinearGradient(-92, 0, 92, 0);
      g.addColorStop(0, '#a35a0b');
      g.addColorStop(0.27, '#ffd878');
      g.addColorStop(0.52, '#ffe9a6');
      g.addColorStop(0.77, '#e7a637');
      g.addColorStop(1, '#91500c');
      return g;
    }

    function bowlPath() {
      ctx.beginPath();
      ctx.moveTo(bowl[0][0], bowl[0][1]);
      for (var i = 1; i < bowl.length; i++) ctx.lineTo(bowl[i][0], bowl[i][1]);
      ctx.closePath();
    }

    function drawCup(front) {
      ctx.save();
      ctx.translate(cup.x, cup.y - cupCenter);
      ctx.rotate(cup.a);
      ctx.scale(unit, unit);
      ctx.translate(0, 90);
      var gold = goldGradient();
      ctx.lineJoin = 'round';
      if (!front) {
        for (var side = -1; side <= 1; side += 2) {
          ctx.beginPath();
          ctx.moveTo(side * 82, -166);
          ctx.bezierCurveTo(side * 128, -182, side * 116, -126, side * 67, -127);
          ctx.lineWidth = 10;
          ctx.strokeStyle = '#874609';
          ctx.stroke();
          ctx.lineWidth = 6;
          ctx.strokeStyle = gold;
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.moveTo(-26, -104);
        ctx.bezierCurveTo(-9, -76, -18, -40, -44, -32);
        ctx.lineTo(-55, -30); ctx.lineTo(-65, -10); ctx.lineTo(-65, -2);
        ctx.lineTo(65, -2); ctx.lineTo(65, -10); ctx.lineTo(55, -30); ctx.lineTo(44, -32);
        ctx.bezierCurveTo(18, -40, 9, -76, 26, -104);
        ctx.closePath();
        ctx.fillStyle = gold; ctx.fill();
        ctx.lineWidth = 4; ctx.strokeStyle = '#874609'; ctx.stroke();
        ctx.fillStyle = '#a35a0b'; ctx.fillRect(-52, -17, 104, 6);
        ctx.beginPath();
        ctx.ellipse(0, -174, 89, 12, 0, 0, Math.PI * 2);
        ctx.fillStyle = '#603819'; ctx.fill();
        ctx.lineWidth = 4; ctx.strokeStyle = '#f9ca60'; ctx.stroke();
        bowlPath();
        ctx.fillStyle = '#755021'; ctx.fill();
      } else {
        // A translucent gold front keeps the colored pile visible inside.
        bowlPath();
        ctx.globalAlpha = 0.25;
        ctx.fillStyle = gold; ctx.fill();
        ctx.globalAlpha = 1;
        ctx.lineWidth = 5; ctx.strokeStyle = gold; ctx.stroke();
        ctx.beginPath();
        ctx.ellipse(0, -174, 89, 12, 0, 0, Math.PI);
        ctx.lineWidth = 5; ctx.strokeStyle = '#ffd878'; ctx.stroke();
      }
      ctx.restore();
    }

    function draw(b) {
      var s = b.r / 9;
      ctx.save();
      ctx.translate(b.x, b.y);
      ctx.rotate(b.a);
      ctx.scale(s, s);
      ctx.translate(-12, -12);
      ctx.beginPath();
      ctx.arc(12, 12, 9, 0, 6.2832);
      ctx.fillStyle = b.body;
      ctx.fill();
      ctx.lineWidth = 1.7;
      ctx.strokeStyle = b.ink;
      ctx.stroke();
      ctx.fillStyle = b.ink;
      dots.forEach(function (p) { ctx.beginPath(); ctx.arc(p[0], p[1], 1.3, 0, 6.2832); ctx.fill(); });
      ctx.restore();
    }

    function drawBomb(b) {
      // Change the artwork only; retain the original collision and explosion behavior.
      var radius = trophies ? b.r * TROPHY_SPIKE_SCALE : b.r;
      var sp = Math.hypot(b.vx, b.vy), len = Math.min(sp * 0.05, 140);
      if (len > 8) {
        var tx = b.x - (b.vx / sp) * len, ty = b.y - (b.vy / sp) * len;
        var g = ctx.createLinearGradient(b.x, b.y, tx, ty);
        g.addColorStop(0, 'rgba(255,140,30,0.85)');
        g.addColorStop(1, 'rgba(255,140,30,0)');
        ctx.strokeStyle = g;
        ctx.lineWidth = radius * 1.4;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(b.x, b.y);
        ctx.lineTo(tx, ty);
        ctx.stroke();
      }
      var s = radius / 9;
      ctx.save();
      ctx.translate(b.x, b.y);
      ctx.rotate(b.a);
      ctx.scale(s, s);
      ctx.translate(-12, -12);
      ctx.beginPath();
      ctx.arc(12, 12, 9, 0, 6.2832);
      ctx.fillStyle = b.color ? b.color.body : '#1d2b45';
      ctx.fill();
      ctx.lineWidth = 1.7;
      ctx.strokeStyle = b.color ? b.color.ink : '#0b1220';
      ctx.stroke();
      ctx.fillStyle = b.color ? b.color.ink : '#7f8fa8';
      dots.forEach(function (p) { ctx.beginPath(); ctx.arc(p[0], p[1], 1.3, 0, 6.2832); ctx.fill(); });
      ctx.restore();
    }

    function drawFx(f, now) {
      var p = (now - f.t) / 600;
      if (p >= 1) return false;
      var rad = p * Math.max(W, H) * 0.7 + 1;
      var g = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, rad);
      g.addColorStop(0, 'rgba(255,255,255,' + 0.9 * (1 - p) + ')');
      g.addColorStop(0.35, 'rgba(255,170,40,' + 0.6 * (1 - p) + ')');
      g.addColorStop(1, 'rgba(255,90,20,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = 'rgba(255,220,150,' + 0.8 * (1 - p) + ')';
      ctx.lineWidth = 6 * (1 - p) + 1;
      ctx.beginPath();
      ctx.arc(f.x, f.y, rad * 0.9, 0, 6.2832);
      ctx.stroke();
      return true;
    }

    function onMotionChange(e) { if (e.matches) finish(); }

    function finish() {
      cancelAnimationFrame(raf);
      if (trophies) window.removeEventListener('hashchange', finish);
      if (reducedMotion && reducedMotion.removeEventListener) reducedMotion.removeEventListener('change', onMotionChange);
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
      document.documentElement.style.touchAction = prevTouch;
      if (box && box.parentNode) box.parentNode.removeChild(box);
      box = null;
      btns = [];
      leaving.forEach(function (l) {
        clearTimeout(l.t);
        if (l.el.parentNode) l.el.parentNode.removeChild(l.el);
      });
      leaving = [];
      if (cv.parentNode) cv.parentNode.removeChild(cv);
      show = null;
    }

    function frame(now) {
      var dt = Math.min((now - last) / 1000, 0.05), k, b;
      last = now;
      var el = now - t0;
      acc += dt;
      while (acc >= STEP) { step(STEP, el); acc -= STEP; }
      bombs.slice().forEach(function (o) {
        if (o.gone) { var i = bombs.indexOf(o); if (i >= 0) bombs.splice(i, 1); return; }
        if (o.hitAt !== null) explode(o, now);
      });
      // Wait until the final wave can reach the cup before offering Spike.
      if (floorOn && btnArmed && (cup ? cup.landed && el - setAt > SPAWN + 1050 :
        btns.length || el - setAt > BTN_DELAY)) showBtns();
      if (btns.length && !floorOn) hideBtns(true);
      if (floorOn && !bombs.length) {
        if (holdUntil) {
          if (el >= holdUntil) openFloor();
        } else if (el - setAt > FLOOR_MAX) openFloor();
        else if (!cup && el > setAt + SPAWN + 300) {
          var busy = false;
          for (k = 0; k < balls.length; k++) {
            b = balls[k];
            if (b.live && !b.gone && !b.sleep) { busy = true; break; }
          }
          calm = busy ? 0 : calm + dt * 1000;
          if (calm > CALM_MS) openFloor();
        }
      }
      for (k = 0; k < balls.length; k++) {
        b = balls[k];
        if (!b.live || b.gone) continue;
        if (b.x < -b.r - 30 || b.x > W + b.r + 30 || b.y < -H * 3 || (!floorOn && !b.bomb && b.y > H + b.r + 20)) b.gone = true;
      }
      if (balls.length > 40) balls = balls.filter(function (x) { return !x.gone; });
      var alive = cup && !cup.gone ? 1 : 0;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      fxs = fxs.filter(function (f) { return drawFx(f, now); });
      if (cup && !cup.gone) drawCup(false);
      for (k = 0; k < balls.length; k++) {
        b = balls[k];
        if (b.gone) continue;
        alive++;
        if (b.live && !b.bomb) draw(b);
        else if (b.live && !cup) drawBomb(b);
      }
      if (cup) {
        if (!cup.gone) drawCup(true);
        bombs.forEach(function (o) { if (o.live && !o.gone) drawBomb(o); });
      }
      if ((alive === 0 && !fxs.length) || (el - setAt > HARD_STOP && (!cup || cup.gone))) { finish(); return; }
      raf = requestAnimationFrame(frame);
    }
    if (trophies) window.addEventListener('hashchange', finish);
    if (reducedMotion && reducedMotion.addEventListener) reducedMotion.addEventListener('change', onMotionChange);
    raf = requestAnimationFrame(frame);
  }
})();
