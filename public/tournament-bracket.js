(function (root) {
  'use strict';
  var rules = root.DinkTournamentRules;
  var svgNS = 'http://www.w3.org/2000/svg';
  var lanes = [['upper', 'Winners'], ['lower', 'Second chance'], ['finals', 'Finals']];

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function laneFor(round) {
    return round.type === 'lower' ? 'lower' : round.type === 'grand' || round.type === 'reset' ? 'finals' : 'upper';
  }

  function card(options, round, index, match, feeds, columnByRound) {
    var ready = !match.bye && match.a !== null && match.b !== null;
    var tile = el(ready ? 'button' : 'div', 'tp-br-card');
    var id = rules.matchLabel(options.rounds, round, index);
    var label = match.bye ? 'Bye' : match.score ? 'Final' : ready ? 'Play / score' : 'Waiting';
    var heading = el('span', 'tp-br-card-head');
    heading.appendChild(el('span', '', id));
    heading.appendChild(el('span', ready && !match.score ? 'tp-br-ready' : '', label));
    tile.appendChild(heading);
    if (ready) {
      tile.type = 'button';
      tile.addEventListener('click', function () { options.openMatch(round, index); });
    }
    ['a', 'b'].forEach(function (side, i) {
      var entrant = match[side], feed = feeds[i];
      var winner = entrant !== null && entrant === rules.winnerOf(match);
      var row = el('span', 'tp-br-team' + (winner ? ' tp-br-win' : ''));
      var text = el('span', 'tp-br-team-text');
      var source = feed ? (feed[2] === 'l' ? 'Loser of ' : 'Winner of ') +
        rules.matchLabel(options.rounds, feed[0], feed[1]) : '';
      var name = el('span', 'tp-br-name', entrant !== null ? options.teamName(entrant) :
        match.bye ? 'Bye' : source || 'TBD');
      if (entrant !== null && options.teamIdentity) name.replaceChildren(options.teamIdentity(entrant));
      if (winner) {
        var check = el('span', '', '✓ ');
        check.setAttribute('aria-hidden', 'true');
        name.insertBefore(check, name.firstChild);
      }
      text.appendChild(name);
      if (entrant !== null && source && columnByRound[feed[0]] !== columnByRound[round] - 1) {
        text.appendChild(el('small', '', source));
      }
      row.appendChild(text);
      if (winner) row.appendChild(el('span', 'sr-only', match.bye ? 'Advances' : 'Winner'));
      if (match.score) row.appendChild(el('strong', '', match.score[i]));
      tile.appendChild(row);
    });
    return tile;
  }

  function render(options) {
    var box = el('section', 'panel tp-panel tp-bracket');
    var heading = el('h3', '', options.double ? 'Double-elimination bracket' : 'Single-elimination bracket');
    heading.id = 'tp-bracket-title'; heading.tabIndex = -1;
    box.appendChild(heading);
    var available = options.rounds.map(function (round, r) { return r; }).filter(function (r) {
      return rules.isRoundAvailable(options.rounds[r]);
    });
    var lane = options.lane;
    if (options.double) {
      var choices = el('div', 'tp-br-lanes');
      choices.setAttribute('role', 'group');
      choices.setAttribute('aria-label', 'Bracket section');
      lanes.forEach(function (entry) {
        if (!available.some(function (r) { return laneFor(options.rounds[r]) === entry[0]; })) return;
        var button = el('button', 'btn small', entry[1]);
        button.type = 'button';
        button.id = 'tp-br-lane-' + entry[0];
        button.setAttribute('aria-pressed', String(lane === entry[0]));
        button.addEventListener('click', function () { options.selectLane(entry[0]); });
        choices.appendChild(button);
      });
      box.appendChild(choices);
      available = available.filter(function (r) { return laneFor(options.rounds[r]) === lane; });
    }
    var tip = el('p', 'muted hint', available.length > 1 ?
      'Swipe across rounds, or jump directly to one. Tap a ready or scored match to open it.' :
      'Tap a ready or scored match to open it.');
    box.appendChild(tip);
    var viewport = el('div', 'tp-br-scroll');
    viewport.tabIndex = 0;
    viewport.setAttribute('role', 'region');
    viewport.setAttribute('aria-label', 'Scrollable tournament bracket');
    var board = el('div', 'tp-br-board');
    var svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', 'tp-br-lines');
    board.appendChild(svg);
    var columns = [], tiles = {}, columnByRound = {};
    available.forEach(function (r, col) { columnByRound[r] = col; });
    available.forEach(function (r) {
      var section = el('section', 'tp-br-column');
      section.appendChild(el('h4', '', options.roundName(r)));
      var stack = el('div', 'tp-br-stack');
      options.rounds[r].matches.forEach(function (match, i) {
        var feeds = rules.matchFeeds(options.rounds, r, i);
        var tile = card(options, r, i, match, feeds, columnByRound);
        tiles[r + '-' + i] = { tile: tile, feeds: feeds, r: r };
        stack.appendChild(tile);
      });
      section.appendChild(stack);
      columns.push(section);
      board.appendChild(section);
    });

    function leftFor(i) { return columns[i].offsetLeft - columns[0].offsetLeft; }
    var initial = Math.max(0, available.indexOf(options.round));
    if (available.length > 1) {
      var wrap = el('div', 'field tp-br-jump'), label = el('label', '', 'Jump to round'), select = el('select');
      select.id = label.htmlFor = 'tp-br-jump';
      available.forEach(function (r, i) {
        var option = el('option', '', options.roundName(r)); option.value = String(i); select.appendChild(option);
      });
      select.value = String(initial);
      select.addEventListener('change', function () {
        viewport.scrollTo({ left: leftFor(Number(select.value)), behavior: options.smooth ? 'smooth' : 'auto' });
      });
      viewport.addEventListener('scroll', function () {
        var nearest = columns.reduce(function (best, _, i) {
          return Math.abs(leftFor(i) - viewport.scrollLeft) < Math.abs(leftFor(best) - viewport.scrollLeft) ? i : best;
        }, 0);
        if (viewport.scrollLeft >= viewport.scrollWidth - viewport.clientWidth - 2) nearest = columns.length - 1;
        select.value = String(nearest);
      }, { passive: true });
      wrap.appendChild(label);
      wrap.appendChild(select);
      box.appendChild(wrap);
    }

    viewport.appendChild(board);
    box.appendChild(viewport);

    function drawLines() {
      var bounds = board.getBoundingClientRect();
      svg.textContent = '';
      if (!bounds.width) return;
      Object.keys(tiles).forEach(function (id) {
        var to = tiles[id], rows = to.tile.querySelectorAll('.tp-br-team');
        to.feeds.forEach(function (feed, i) {
          var from = tiles[feed[0] + '-' + feed[1]];
          // Nonadjacent or cross-lane feeds are shown by match ID instead.
          if (!from || columnByRound[to.r] - columnByRound[from.r] !== 1) return;
          var a = from.tile.getBoundingClientRect(), b = rows[i].getBoundingClientRect();
          var x1 = a.right - bounds.left, y1 = a.top + a.height / 2 - bounds.top;
          var x2 = b.left - bounds.left, y2 = b.top + b.height / 2 - bounds.top, mid = (x1 + x2) / 2;
          var path = document.createElementNS(svgNS, 'path');
          path.setAttribute('d', 'M ' + x1 + ',' + y1 + ' H ' + mid + ' V ' + y2 + ' H ' + x2);
          svg.appendChild(path);
        });
      });
    }
    var observer = typeof ResizeObserver === 'function' ? new ResizeObserver(drawLines) : null;
    var frame = requestAnimationFrame(function () {
      drawLines();
      if (initial && columns[initial]) viewport.scrollLeft = leftFor(initial);
      if (observer) {
        observer.observe(board);
        Object.keys(tiles).forEach(function (id) { observer.observe(tiles[id].tile); });
      } else window.addEventListener('resize', drawLines);
    });
    box.dispose = function () {
      cancelAnimationFrame(frame);
      if (observer) observer.disconnect();
      else window.removeEventListener('resize', drawLines);
    };
    return box;
  }

  root.DinkBracket = { render: render, laneFor: laneFor };
})(window);
