(function () {
  'use strict';
  var P = window.PB.store, catalog = null, request = null;
  var avatars = ['initials','ball','trophy','player','photo'];
  var fonts = ['dink','sport','classic'], colors = ['mint','blue','gold','plum','coral','slate','garnet','teal','indigo','orange','lime','rose'];
  function isPreset(value) { return typeof value === 'string' && /^preset:[a-z0-9][a-z0-9-]{0,39}$/.test(value); }
  function appearanceOf(value, privatePhoto) {
    value = value || {};
    var avatar = avatars.includes(value.avatar) || isPreset(value.avatar) ? value.avatar : 'initials';
    var photo = privatePhoto && typeof value.photo === 'string' && /^data:image\/(jpeg|gif);base64,/.test(value.photo) && value.photo.length <= 80000 ? value.photo : null;
    var revision = !privatePhoto && Number.isSafeInteger(value.photoRevision) && value.photoRevision > 0 ? value.photoRevision : null;
    if (avatar === 'photo' && !photo && !revision) avatar = 'initials';
    return { avatar: avatar, font: fonts.includes(value.font) ? value.font : 'dink',
      color: colors.includes(value.color) ? value.color : 'mint', photo: avatar === 'photo' ? photo : null,
      ...(avatar === 'photo' && revision ? { photoRevision: revision } : {}),
      ...(avatar === 'photo' && photo && value.sharePhoto === true ? { sharePhoto: true } : {}) };
  }
  function initials(name) {
    var words = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!words.length) return '?';
    return (words.length > 1 ? Array.from(words[0])[0] + Array.from(words[words.length - 1])[0] : Array.from(words[0]).slice(0, 2).join('')).toUpperCase();
  }
  function loadCatalog() {
    if (catalog) return Promise.resolve(catalog);
    if (request) return request;
    request = fetch('/images/avatars/catalog.json', { cache: 'no-store' }).then(function (res) {
      if (!res.ok) throw new Error('Catalog unavailable');
      return res.json();
    }).then(function (entries) {
      var seen = new Set();
      catalog = (Array.isArray(entries) ? entries : []).filter(function (entry) {
        if (!entry || !isPreset('preset:' + entry.id) || typeof entry.id !== 'string' ||
            typeof entry.label !== 'string' || !entry.label.trim() || entry.label.length > 40 || seen.has(entry.id)) return false;
        seen.add(entry.id);
        return true;
      }).map(function (entry) {
        return { id: entry.id, label: entry.label, format: entry.format === 'gif' ? 'gif' : 'webp', animated: entry.animated === true || entry.format === 'gif' };
      });
      return catalog;
    }).finally(function () { request = null; });
    return request;
  }
  // Animated presets carry a still WebP poster. The browser itself selects
  // the motion source, including when the system's Reduce Motion changes.
  function presetArt(entry, fallback, stillOnly) {
    var img = document.createElement('img');
    img.alt = ''; img.loading = 'lazy'; img.decoding = 'async';
    var base = '/images/avatars/' + entry.id;
    img.onerror = fallback;
    if (!entry.animated || stillOnly) {
      img.src = base + (entry.animated ? '-still.webp' : '.webp');
      return img;
    }
    var picture = document.createElement('picture'), source = document.createElement('source');
    source.media = '(prefers-reduced-motion: no-preference)';
    source.srcset = base + '.' + entry.format;
    // A failed motion asset should still show its static portrait.
    img.onerror = function () {
      if (source.parentNode && img.currentSrc.endsWith(base + '.' + entry.format)) {
        source.remove();
        img.onerror = fallback;
        img.src = base + '-still.webp';
      } else fallback();
    };
    img.src = base + '-still.webp';
    picture.append(source, img);
    return picture;
  }
  // Public photos use the same explicit opt-in endpoint for either format.
  // GIFs have a first-frame-only version for reduced motion (including
  // uploads that are private and never sent to that public endpoint).
  function photoArt(photo, publicURL, fallback) {
    var img = document.createElement('img');
    img.alt = ''; img.loading = 'lazy'; img.decoding = 'async';
    if (typeof publicURL === 'function') { fallback = publicURL; publicURL = null; }
    img.onerror = fallback || null;
    if (photo && !photo.startsWith('data:image/gif;base64,')) { img.src = photo; return img; }
    var picture = document.createElement('picture'), source = document.createElement('source');
    source.media = '(prefers-reduced-motion: no-preference)';
    picture.append(source,img);
    function configure(motion,still) {
      source.srcset = motion; img.src = still;
      img.onerror = function () {
        if (source.parentNode && img.currentSrc === new URL(motion, location.href).href) {
          source.remove(); img.onerror = fallback || null; img.src = still;
        } else if (fallback) fallback();
      };
    }
    if (publicURL) configure(publicURL,publicURL + '&still=1');
    else import('./avatar-gif.js').then(function (gif) {
      var bytes = gif.gifBytes(photo);
      if (!bytes) throw new Error('Invalid GIF');
      configure(photo,gif.gifURL(gif.stillGif(bytes)));
    }).catch(function () { if (fallback) fallback(); });
    return picture;
  }
  function animateChange(el) {
    if (!el.isConnected || !el.animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (el.identityMotion) el.identityMotion.cancel();
    var effect = el.animate([{ opacity: .5, transform: 'scale(.96)' }, { opacity: 1, transform: 'none' }],
      { duration: 220, easing: 'cubic-bezier(.22,.68,.24,1)' });
    el.identityMotion = effect;
    effect.onfinish = effect.oncancel = function () { if (el.identityMotion === effect) el.identityMotion = null; };
  }
  function paintAvatar(avatarEl, name, appearance, playerId) {
    var key = appearance.avatar === 'photo' ? appearance.photo || 'photo:' + playerId + ':' + appearance.photoRevision : appearance.avatar + ':' + initials(name);
    if (avatarEl.profileKey === key) return;
    var interactive = avatarEl.id === 'profile-preview-avatar' || avatarEl.id === 'profile-avatar';
    var changed = avatarEl.profileKey != null;
    avatarEl.profileKey = key;
    avatarEl.replaceChildren();
    if (interactive && changed) animateChange(avatarEl);
    function fallback() { if (avatarEl.profileKey === key) avatarEl.textContent = initials(name); }
    if (appearance.avatar === 'photo' && (appearance.photo || appearance.photoRevision)) {
      var art = photoArt(appearance.photo, appearance.photo ? null : '/api/player-avatar?player=' + encodeURIComponent(playerId) + '&v=' + appearance.photoRevision, fallback);
      avatarEl.appendChild(art);
    } else if (isPreset(appearance.avatar)) {
      fallback();
      function show(entries) {
        if (avatarEl.profileKey !== key) return;
        var entry = entries.find(function (e) { return 'preset:' + e.id === appearance.avatar; });
        if (entry) {
          var art = presetArt(entry, fallback);
          avatarEl.replaceChildren(art);
          if (interactive && changed) {
            var img = art.tagName === 'IMG' ? art : art.querySelector('img');
            img.addEventListener('load', function () {
              if (avatarEl.profileKey === key) animateChange(avatarEl);
            }, { once: true });
          }
        }
      }
      if (catalog) show(catalog);
      else loadCatalog().then(show).catch(function () {
        if (avatarEl.profileKey === key) { fallback(); avatarEl.profileKey = null; }
      });
    } else if (appearance.avatar === 'initials') fallback();
    else {
      var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'ico'); svg.setAttribute('aria-hidden', 'true');
      var use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
      use.setAttribute('href', '#' + ({ ball: 'i-ball', trophy: 'i-trophy', player: 'i-user' }[appearance.avatar]));
      svg.appendChild(use); avatarEl.appendChild(svg);
    }
  }
  function paintIdentity(root, nameEl, avatarEl, name, appearance, playerId) {
    var fontChanged = root.dataset.font && root.dataset.font !== appearance.font;
    root.dataset.color = appearance.color;
    root.dataset.font = appearance.font;
    // Stack roster names without changing stored names or accessible labels.
    if (root.classList.contains('identity-stacked-name')) {
      if (nameEl.stackedName !== name) {
        var parts = name.split(/\s+/), first = document.createElement('span');
        first.className = 'profile-name-first'; first.textContent = parts.shift();
        nameEl.replaceChildren(first);
        if (parts.length) {
          var rest = document.createElement('span');
          rest.className = 'profile-name-rest';
          rest.textContent = parts.join(' ');
          if (parts.some(function (part) { return part.length > 10; })) rest.classList.add('long');
          nameEl.append(document.createTextNode('\n'), rest);
        }
        nameEl.stackedName = name;
      }
    } else nameEl.textContent = name;
    if (fontChanged && root.id === 'profile-preview') animateChange(nameEl);
    paintAvatar(avatarEl, name, appearance, playerId);
  }
  // Resolve by stable ID against the current roster, never by a historical
  // snapshot's name. No account/session data is available to shared cards.
  function node(player, options) {
    options = options || {};
    var entry = P.state().players.find(function (p) { return p.id === player.id; });
    var appearance = appearanceOf(entry && entry.appearance, false);
    var root = document.createElement('span'), avatar = document.createElement('span'), name = document.createElement('span');
    root.className = 'profile-identity player-identity' + (entry && entry.appearance ? ' identity-customized' : '') + (options.compact ? ' identity-compact' : '') + (options.card ? ' identity-card' : '') + (options.stackedName ? ' identity-stacked-name' : '');
    avatar.className = 'profile-avatar'; avatar.setAttribute('aria-hidden', 'true');
    name.className = 'profile-name';
    // Never change the historical display name or scores; only its styling.
    root.dataset.identityPlayer = String(player.id);
    root.identityName = player.name;
    root.append(avatar, name);
    paintIdentity(root, name, avatar, player.name, appearance, player.id);
    return root;
  }
  function team(players, separator, options) {
    var result = document.createElement('span'); result.className = 'identity-team';
    players.forEach(function (p, i) {
      if (i && separator) result.append(document.createTextNode(separator));
      result.append(node(p, options || { compact: true }));
    });
    return result;
  }
  function refresh() {
    var roster = new Map(P.state().players.map(function (p) { return [String(p.id), p]; }));
    document.querySelectorAll('.player-identity[data-identity-player]').forEach(function (root) {
      var entry = roster.get(root.dataset.identityPlayer);
      var appearance = appearanceOf(entry && entry.appearance, false);
      root.classList.toggle('identity-customized', !!(entry && entry.appearance));
      paintIdentity(root, root.querySelector('.profile-name'), root.querySelector('.profile-avatar'), root.identityName, appearance, root.dataset.identityPlayer);
    });
  }
  window.PB.identity = { refresh: refresh, node: node, team: team, appearanceOf: appearanceOf, paint: paintIdentity, loadCatalog: loadCatalog, presetArt: presetArt, photoArt: photoArt };
})();
