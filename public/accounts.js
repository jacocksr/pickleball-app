(function () {
  'use strict';
  var P = window.PB.store;
  var pendingKey = 'dink-pending-player-invite';
  var invite = '', data = null, verified = null, revision = 0, statsPlayer = null, accountBusy = false, profileEditId = null, draftAppearance = null, photoGeneration = 0, photoLoading = false, presetCatalog = null, presetRequest = null;
  var setupChoice = null, registrationTrusted = null, roleConfirmation = null, canManageAdmins = false;
  var adminRows = [], adminRevision = 0, adminBusy = false, adminLastLoad = 0, reviewSignature = null, reviewLoadError = false, inviteConfirmation = null;
  function $(id) { return document.getElementById(id); }
  function show(id, value) { $(id).hidden = !value; }
  function status(id, message, error) {
    var el = $(id);
    el.textContent = message;
    el.classList.toggle('error', !!error);
    el.hidden = !message;
  }
  /* One welcome per server-verified grant. The acknowledgement lives in D1;
     a local receipt covers reloads during a temporary network failure. */
  var welcome = $('admin-welcome'), welcomeGrant = null, displayedGrant = null;
  var pendingAdminPulse = null, pulseTimer = null;
  var welcomeRequest = null, welcomeRequestPlayer = null, welcomeSeen = new Set(), welcomeSaving = new Set();
  var welcomeTemplate = $('admin-permissions-template');
  $('admin-welcome-list').append(welcomeTemplate.content.cloneNode(true));
  $('admin-permissions-list').append(welcomeTemplate.content.cloneNode(true));
  function receiptKey(grant) { return 'dink-admin-welcome-dismissed:' + grant; }
  function locallySeen(grant) {
    if (welcomeSeen.has(grant)) return true;
    try { return localStorage.getItem(receiptKey(grant)) === '1'; } catch (e) { return false; }
  }
  function saveWelcome(grant) {
    if (!grant || welcomeSaving.has(grant)) return;
    welcomeSaving.add(grant);
    P.adminWelcome(grant).then(function () {
      try { localStorage.removeItem(receiptKey(grant)); } catch (e) {}
      if (welcomeGrant === grant) welcomeGrant = null;
    }).catch(function (err) {
      // Retry on the next status check if the network was interrupted. A
      // stale or revoked grant cannot acknowledge any later grant.
      if (err.status === 403 || err.status === 409) {
        try { localStorage.removeItem(receiptKey(grant)); } catch (e) {}
      }
    }).finally(function () { welcomeSaving.delete(grant); });
  }
  function closeWelcome() {
    displayedGrant = null;
    if (welcome.open) welcome.close();
  }
  // Rather than animate a dashed line, move one radial gradient around the
  // measured pill perimeter. Its opacity falls smoothly to zero in both
  // directions; no hard ends or separate faint leading/trailing segments.
  var haloBadge = $('profile-admin-badge');
  var haloPath = haloBadge.querySelector('.admin-halo-trace');
  var haloLight = $('admin-halo-light');
  var haloMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  var haloFrame = 0, haloLength = 0, haloInView = !window.IntersectionObserver;
  function haloVisible() {
    return haloInView && !haloMotion.matches && !document.hidden &&
      !haloBadge.hidden && !$('view-profile').hidden;
  }
  function haloTick(now) {
    haloFrame = 0;
    if (!haloVisible()) return;
    // A single geometry measurement per size, not a layout read per frame.
    if (!haloLength) haloLength = haloPath.getTotalLength();
    if (haloLength > 0) {
      var point = haloPath.getPointAtLength((now % 5000) / 5000 * haloLength);
      haloLight.setAttribute('cx', point.x.toFixed(2));
      haloLight.setAttribute('cy', point.y.toFixed(2));
    }
    haloFrame = requestAnimationFrame(haloTick);
  }
  function syncAdminHalo() {
    if (haloVisible()) {
      if (!haloFrame) { haloLength = 0; haloFrame = requestAnimationFrame(haloTick); }
    } else if (haloFrame) {
      cancelAnimationFrame(haloFrame);
      haloFrame = 0;
    }
  }
  if (window.IntersectionObserver) new IntersectionObserver(function (entries) {
    haloInView = entries[0].isIntersecting;
    syncAdminHalo();
  }).observe(haloBadge);
  if (window.ResizeObserver) new ResizeObserver(function () {
    haloLength = 0;
    syncAdminHalo();
  }).observe(haloBadge);
  else window.addEventListener('resize', function () { haloLength = 0; syncAdminHalo(); });
  if (haloMotion.addEventListener) haloMotion.addEventListener('change', syncAdminHalo);
  else haloMotion.addListener(syncAdminHalo);
  document.addEventListener('visibilitychange', syncAdminHalo);
  window.addEventListener('hashchange', syncAdminHalo);
  // The grant pulse waits until the Profile badge is actually visible. It
  // is armed by dismissing the verified welcome, never by a periodic refresh.
  function playAdminPulse() {
    var badge = $('profile-admin-badge');
    if (!pendingAdminPulse || !data || !data.signedIn || !data.player ||
      !data.administrator || data.player.id !== pendingAdminPulse.player) return;
    if (badge.hidden || $('view-profile').hidden || document.hidden || document.querySelector('dialog[open]')) return;
    pendingAdminPulse = null;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    clearTimeout(pulseTimer);
    badge.classList.remove('admin-grant-pulse');
    void badge.offsetWidth;
    badge.classList.add('admin-grant-pulse');
    pulseTimer = setTimeout(function () { badge.classList.remove('admin-grant-pulse'); }, 1400);
  }
  function clearAdminPulse() {
    pendingAdminPulse = null;
    clearTimeout(pulseTimer);
    $('profile-admin-badge').classList.remove('admin-grant-pulse');
  }
  function dismissWelcome(deferPulse) {
    var grant = displayedGrant;
    if (!grant) return;
    if (data && data.player && data.administrator) pendingAdminPulse = { grant: grant, player: data.player.id };
    welcomeSeen.add(grant);
    try { localStorage.setItem(receiptKey(grant), '1'); } catch (e) {}
    closeWelcome();
    saveWelcome(grant);
    if (deferPulse !== true) requestAnimationFrame(playAdminPulse);
  }
  function maybeOpenWelcome() {
    if (!welcomeGrant || !data || !data.signedIn || !data.player || !data.administrator || welcome.open || document.hidden || accountBusy) return;
    if (locallySeen(welcomeGrant)) { saveWelcome(welcomeGrant); return; }
    // Never stack modal dialogs or steal focus while the player is typing.
    if (document.querySelector('dialog[open]') || document.activeElement.matches('input,textarea,select,[contenteditable=true]')) return;
    displayedGrant = welcomeGrant;
    welcome.querySelector('.admin-welcome-scroll').scrollTop = 0;
    welcome.showModal();
  }
  function checkWelcome() {
    var player = data && data.signedIn && data.player;
    if (!player) { welcomeGrant = null; closeWelcome(); return; }
    if (document.hidden || accountBusy) return;
    if (welcomeRequest && welcomeRequestPlayer === player.id) return welcomeRequest;
    var id = player.id, request = P.adminWelcome();
    welcomeRequestPlayer = id;
    welcomeRequest = request;
    return request.then(function (result) {
      if (welcomeRequest !== request || !data || !data.signedIn || !data.player || id !== data.player.id) return;
      var administrator = result.administrator === true;
      if (administrator !== !!data.administrator) {
        data.administrator = administrator;
        renderIdentity(data.player);
      }
      // The main app has its separate signed-in access state. Update it now
      // rather than waiting for navigation or the ordinary data sync.
      if (administrator !== P.isPlayerAdmin()) window.PB.refreshStats();
      var grant = administrator && typeof result.grant === 'string' && /^[a-f0-9]{64}$/.test(result.grant) ? result.grant : null;
      welcomeGrant = grant;
      if (displayedGrant && displayedGrant !== grant) closeWelcome();
      if (grant && locallySeen(grant)) { closeWelcome(); saveWelcome(grant); }
      else maybeOpenWelcome();
    }).catch(function () {
      // Guest play and all existing permissions still work if the optional
      // welcome endpoint is temporarily unavailable.
    }).finally(function () {
      if (welcomeRequest === request) { welcomeRequest = null; welcomeRequestPlayer = null; }
    });
  }
  $('admin-welcome-close').onclick = dismissWelcome;
  $('admin-welcome-done').onclick = dismissWelcome;
  welcome.addEventListener('cancel', function (e) { e.preventDefault(); dismissWelcome(); });
  $('admin-welcome-tools').onclick = function () {
    dismissWelcome(true);
    var guide = $('admin-permissions-guide');
    guide.open = true;
    function reveal() {
      if (!$('adminOut').hidden) {
        guide.querySelector('summary').focus({ preventScroll: true });
        guide.scrollIntoView({ block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      }
    }
    if (location.hash !== '#more') {
      window.addEventListener('hashchange', function () { requestAnimationFrame(reveal); }, { once: true });
      location.hash = '#more';
    } else reveal();
    if (!P.isAdmin()) window.PB.refreshStats().then(reveal);
  };
  // If a welcome arrived while entering text or viewing another dialog,
  // show it once the interaction finishes. The regular light poll also
  // handles role grants/revocations while the user stays on the same tab.
  document.addEventListener('focusout', function () { setTimeout(maybeOpenWelcome, 0); });
  document.addEventListener('close', function (event) { if (event.target !== welcome) { setTimeout(maybeOpenWelcome, 0); requestAnimationFrame(playAdminPulse); } }, true);
  setInterval(checkWelcome, 30000);

  function readInvite() {
    var match = /^#claim=([a-f0-9]{64})$/.exec(location.hash);
    if (match) {
      invite = match[1];
      try { sessionStorage.setItem(pendingKey, invite); } catch (e) {}
      history.replaceState(null, '', '#profile');
    } else {
      try { if (!invite) invite = sessionStorage.getItem(pendingKey) || ''; } catch (e) {}
    }
  }
  function clearInvite() {
    invite = '';
    verified = null;
    try { sessionStorage.removeItem(pendingKey); } catch (e) {}
    show('account-claim', false);
  }
  function renderStats() {
    var p = data && data.signedIn && data.player;
    show('account-stats-panel', p);
    if (!p) {
      statsPlayer = null;
      $('account-stats-detail').textContent = '';
      show('account-stats-detail', false);
      return;
    }
    if ($('view-profile').hidden) return;
    var focused = document.activeElement;
    if (statsPlayer === p.id && $('account-stats-detail').contains(focused)) return;
    var ok = window.PB.renderAccountStats(p.id);
    if (ok) statsPlayer = p.id;
    show('account-stats-detail', ok);
    show('account-stats-loading', !ok);
    if (!ok) $('account-stats-loading').textContent = 'Loading your shared stats…';
  }
  function appearanceOf(value) { return window.PB.identity.appearanceOf(value, true); }
  var paintIdentity = window.PB.identity.paint;
  function renderIdentity(player) {
    show('profile-linked', player);
    var administrator = !!(player && data && data.administrator);
    show('profile-admin-badge', administrator);
    syncAdminHalo();
    if (!administrator || (pendingAdminPulse && player.id !== pendingAdminPulse.player)) clearAdminPulse();
    else if (pendingAdminPulse) requestAnimationFrame(playAdminPulse);
    show('profile-edit-toggle', player);
    show('account-header', !player);
    show('account-description', !player);
    $('account-card').classList.toggle('profile-is-linked', !!player);
    $('account-card').setAttribute('aria-labelledby', player ? 'profile-linked-name' : 'account-title');
    if (player) {
      paintIdentity($('profile-linked'), $('profile-linked-name'), $('profile-avatar'), player.name, appearanceOf(data.appearance));
      $('profile-linked-email').textContent = data.email ? 'Player Account: ' + data.email : 'Verified player account';
    } else {
      $('profile-linked-name').textContent = '';
      $('profile-linked-email').textContent = '';
      $('profile-avatar').replaceChildren();
      $('profile-avatar').profileKey = null;
    }
  }

  function paintSetupChoice(choice, scroll) {
    setupChoice = choice;
    var available = !!(data && Array.isArray(data.roster) && data.roster.length);
    $('profile-existing-choice').disabled = accountBusy || !available;
    $('profile-new-choice').disabled = accountBusy;
    show('profile-claim-empty', !available);
    ['existing','new'].forEach(function (kind) {
      var open = choice === kind;
      $('profile-' + kind + '-choice').setAttribute('aria-expanded', String(open));
      toggleInline($('profile-' + kind + '-panel'), open, !scroll);
    });
  }
  function render() {
    var enabled = data && data.enabled, signed = enabled && data.signedIn, player = signed && data.player;
    $('account-card').classList.toggle('profile-signed-out', !!(enabled && !signed));
    show('profile-welcome', enabled && !signed && !invite);
    show('profile-guest-note', data && !signed);
    show('profile-retry', data && data.unavailable);
    renderIdentity(player);
    if (!player || profileEditId !== player.id) closeProfileEdit(false);
    $('account-email').textContent = signed && data.email ? ': ' + data.email : '';
    show('account-sign-in', enabled && !signed);
    show('account-sign-out', signed);
    var choosing = signed && !player && !invite;
    show('profile-options', choosing && !data.pending);
    var pending = choosing && data.pending;
    show('profile-pending', pending);
    var proof = pending && pending.code;
    show('profile-proof', proof);
    $('profile-code').textContent = proof ? proof.slice(0, 4) + '-' + proof.slice(4) : '';
    $('profile-request-ref').textContent = proof ? 'Ref. ' + pending.id.slice(0, 8) : '';
    var select = $('profile-player'), prev = select.value;
    select.replaceChildren(new Option('Choose your name', ''));
    if (choosing && !data.pending) {
      var roster = Array.isArray(data.roster) ? data.roster : [];
      roster.forEach(function (p) { select.add(new Option(p.name, p.id)); });
      select.value = prev;
      // Treat creation as a first-class path, not a hidden disclosure.
      // With no claimable names, open the new-player form automatically.
      paintSetupChoice(roster.length ? setupChoice : 'new', false);
      var instant = data.trustedRegistration === true;
      $('profile-claim-mode-copy').textContent = instant ?
        'Only claim your own name. Your verified account will be linked immediately, including your existing stats and Elo (ranking).' :
        'An administrator will verify your claim so your existing stats and Elo (ranking) stay with you.';
      $('profile-request-submit').textContent = instant ? 'Confirm and link my player' : 'Request my existing stats';
    } else {
      paintSetupChoice(null, false);
    }
    $('account-description').textContent = !data ? 'Checking your player account…' : !enabled ?
      (data.unavailable ? 'Could not check your account. Try again.' : 'Player accounts are not enabled on this site yet.') :
      player ? 'Your stats and Elo (ranking) follow you across devices.' :
      signed && invite ? 'Review your invitation below.' :
      signed && data.pending ? 'Awaiting approval for ' + (data.pending.name || 'an unavailable player') + '.' +
        (data.pending.code ? ' Share your private claim code with your administrator.' : ' Cancel and submit a new request if you cannot see a code.') :
      signed ? 'Your email is verified. Now choose how to set up your player.' :
      invite ? 'Sign in with the email your invite was sent to, then confirm your player.' :
      'You’re not signed in yet.';
    if (!signed || !invite) show('account-claim', false);
    if (!player) {
      statsPlayer = null;
      $('account-stats-detail').textContent = '';
    }
    renderStats();
    refreshAdmin();
  }
  function readClaim() {
    if (!data || !data.signedIn || !invite || accountBusy || verified) return;
    var token = invite;
    show('account-claim', true);
    show('account-confirm', false);
    $('account-claim-player').textContent = 'Checking your invite…';
    P.accountClaim(token, false).then(function (result) {
      if (token !== invite) return;
      verified = result.player;
      $('account-claim-player').textContent = 'Link your account to ' + verified.name + '?';
      show('account-confirm', true);
      status('account-status', '');
    }).catch(function (err) {
      if (token !== invite || verified) return;
      $('account-claim-player').textContent = err.message;
    });
  }
  function refresh() {
    if (accountBusy) return;
    var request = ++revision;
    return P.account().then(function (result) {
      if (request !== revision) return;
      if (!$('profile-retry').hidden) status('account-status', '');
      var previousSocialIdentity = data && (data.signedIn ? (data.player ? String(data.player.id) + ":" + (data.email || "") : "unlinked:" + (data.email || "")) : "guest");
      data = result;
      var nextSocialIdentity = data.signedIn ? (data.player ? String(data.player.id) + ":" + (data.email || "") : "unlinked:" + (data.email || "")) : "guest";
      if (previousSocialIdentity && previousSocialIdentity !== nextSocialIdentity && window.PB.social) window.PB.social.resetViewer();
      render();
      checkWelcome();
      if (!$('view-profile').hidden) readClaim();
    }).catch(function () {
      if (request !== revision) return;
      if (data && data.signedIn) {
        status('account-status', 'Could not refresh your account. Your current edits are kept. Try again.', true);
        show('profile-retry', true);
      } else {
        data = { unavailable: true };
        render();
      }
    });
  }
  function route() {
    readInvite();
    var failure = /^#account-error(?:=([a-z-]+))?$/.exec(location.hash);
    if (failure) {
      var reasons = {
        'flow-cookie': 'Sign-in expired or the browser lost its sign-in cookie.',
        'state': 'Sign-in was interrupted. Start again in the same tab.',
        'provider-return': 'WorkOS did not authorize the sign-in.',
        'code-missing': 'WorkOS did not return a sign-in code.',
        'exchange-client': 'DINK Teams could not authenticate with WorkOS.',
        'exchange-grant': 'WorkOS rejected the sign-in code.',
        'exchange-request': 'WorkOS rejected the sign-in request.',
        'exchange-service': 'WorkOS could not complete sign-in.',
        'exchange-network': 'DINK Teams could not reach WorkOS.',
        'identity': 'WorkOS did not return a verified identity.',
        'session-token': 'WorkOS did not return a usable session.',
        'session-db': 'DINK Teams could not save your session.'
      };
      var reason = failure[1];
      history.replaceState(null, '', '#profile');
      status('account-status', Object.hasOwn(reasons, reason) ?
        reasons[reason] + ' Try again, or share this reference with an administrator: ' + reason + '.' :
        'Sign-in didn’t finish. Try again.', true);
    }
    if (location.hash === '#profile' || location.hash === '#account' || location.hash === '#my-stats' || location.hash === '#more' || location.hash === '#stats' || location.hash === '#feed' || location.hash === '#history') {
      render();
      refresh();
    }
  }
  function setBusy(value) {
    accountBusy = value;
    $('account-confirm').disabled = value;
    $('account-dismiss').disabled = value;
    $('account-sign-out').disabled = value;
    ['profile-edit-toggle', 'profile-refresh', 'profile-cancel'].forEach(function (id) { $(id).disabled = value; });
    Array.prototype.forEach.call($('profile-edit-form').querySelectorAll('input,button'), function (control) { control.disabled = value; });
    Array.prototype.forEach.call($('profile-options').querySelectorAll('input,select,button'), function (control) { control.disabled = value; });
    if (!value) $('profile-existing-choice').disabled = !(data && Array.isArray(data.roster) && data.roster.length);
    updatePhotoControls();
  }
  $('account-dismiss').addEventListener('click', function () { clearInvite(); render(); status('account-status', 'Invite closed. You can reopen the original link.'); $('account-title').focus(); });
  $('account-confirm').addEventListener('click', function () {
    if (accountBusy || !verified || !invite) return;
    setBusy(true);
    ++revision;
    P.accountClaim(invite, true).then(function (r) {
      data.player = r.player;
      data.appearance = null;
      clearInvite();
      status('account-status', 'Player linked. Your existing stats are ready.');
      render();
      $('profile-linked-name').focus({ preventScroll: true });
    }).catch(function (err) { status('account-status', err.message, true); }).finally(function () { setBusy(false); });
  });
  $('account-sign-out').addEventListener('click', function () {
    welcomeGrant = null; closeWelcome(); clearAdminPulse();
    if (accountBusy) return;
    setBusy(true);
    ++revision;
    P.accountSignOut().then(function (r) {
      clearInvite();
      data = { enabled: true, signedIn: false };
      if (window.PB.social) window.PB.social.resetViewer();
      render();
      try { sessionStorage.setItem('dink-return-profile', '1'); } catch (e) {}
      location.assign(r.next === '/#account' ? '/#profile' : r.next);
    }).catch(function (err) {
      status('account-status', err.message, true);
    }).finally(function () { setBusy(false); });
  });

  function profileAction(payload) {
    if (accountBusy) return;
    var statusId = payload.action === 'create' ? 'profile-create-status' : ['request','claim-roster'].includes(payload.action) ? 'profile-request-status' : 'account-status';
    setBusy(true);
    ++revision;
    status('account-status', '');
    status(statusId, '');
    P.accountProfile(payload).then(function (result) {
      if (result.player) {
        $('profile-name').value = '';
        status('account-status', payload.action === 'claim-roster' ? 'Player linked! Your existing stats are ready.' : 'Your new player is on the roster. Welcome to DINK Teams!');
        data.player = result.player;
        data.appearance = null;
        render();
        $('profile-linked-name').focus({ preventScroll: true });
        window.PB.refreshStats().catch(function () { status('account-status', 'Refresh to load the new roster.'); });
      }
    }).catch(function (err) {
      status(statusId, err.message, true);
    }).finally(function () { setBusy(false); refresh(); refreshAdmin(true); });
  }
  $('profile-existing-choice').onclick = function () {
    if (accountBusy || this.disabled) return;
    status('account-status', '');
    status('profile-create-status', ''); status('profile-request-status', '');
    paintSetupChoice(setupChoice === 'existing' ? null : 'existing', true);
  };
  $('profile-new-choice').onclick = function () {
    if (accountBusy) return;
    status('account-status', '');
    status('profile-create-status', ''); status('profile-request-status', '');
    paintSetupChoice(setupChoice === 'new' ? null : 'new', true);
  };
  $('profile-request').onsubmit = function (event) {
    event.preventDefault();
    var instant = !!(data && data.trustedRegistration === true);
    profileAction({ action: instant ? 'claim-roster' : 'request', playerId: Number($('profile-player').value), ...(instant ? { confirm: true } : {}) });
  };
  $('profile-create').onsubmit = function (event) {
    event.preventDefault();
    var name = $('profile-name').value.trim().replace(/\s+/g, ' ');
    if (!name) { status('profile-create-status', 'Enter your player name.', true); return; }
    profileAction({ action: 'create', name: name });
  };
  $('profile-cancel').onclick = function () { profileAction({ action: 'cancel', id: data.pending.id }); };
  $('profile-refresh').onclick = refresh;
  $('profile-retry').onclick = refresh;

  function savedPhoto() {
    return data && data.appearance && data.appearance.avatar === 'photo' ? data.appearance.photo || null : null;
  }
  function closePhotoConfirm() {
    toggleInline($('profile-photo-confirm'), false, true);
    $('profile-remove-photo').setAttribute('aria-expanded', 'false');
  }
  function updatePhotoControls() {
    var hasPhoto = !!(draftAppearance && draftAppearance.photo), persisted = hasPhoto && draftAppearance.photo === savedPhoto();
    $('profile-photo-tile').disabled = accountBusy || photoLoading;
    $('profile-photo-tile').setAttribute('aria-pressed', String(!!(draftAppearance && draftAppearance.avatar === 'photo')));
    $('profile-photo-tile-label').textContent = photoLoading ? 'Preparing…' : hasPhoto ? 'My photo' : 'Add photo';
    $('profile-upload-photo').disabled = accountBusy || photoLoading;
    $('profile-edit-save').disabled = accountBusy || photoLoading;
    show('profile-photo-manager', hasPhoto);
    var thumb = $('profile-photo-thumb');
    if (hasPhoto) {
      if (thumb.photoKey !== draftAppearance.photo) {
        thumb.photoKey = draftAppearance.photo;
        thumb.replaceChildren(window.PB.identity.photoArt(draftAppearance.photo));
      }
    } else {
      thumb.photoKey = null; thumb.replaceChildren();
      closePhotoConfirm();
    }
    $('profile-photo-state').textContent = persisted ? 'Saved to your account' : 'Not saved yet';
    show('profile-photo-replace-note', hasPhoto && draftAppearance.avatar !== 'photo' && !!savedPhoto());
    $('profile-remove-photo').textContent = persisted ? 'Delete photo' : 'Discard photo';
    $('profile-delete-confirm').disabled = accountBusy || photoLoading;
    $('profile-delete-cancel').disabled = accountBusy || photoLoading;
    show('profile-photo-sharing', !!(draftAppearance && draftAppearance.avatar === 'photo' && hasPhoto));
    $('profile-share-photo').checked = !!(draftAppearance && draftAppearance.sharePhoto);
    $('profile-share-photo').disabled = accountBusy || photoLoading;
    $('profile-remove-photo').disabled = accountBusy || photoLoading;
  }
  var presetOpen = null, presetClosing = null;
  function presetTitle(entry) { return entry.label.replace(/\s*\((still|animated)\)$/i, ''); }
  function presetGroups(entries) {
    var groups = new Map();
    entries.forEach(function (entry) {
      // The matching poster and motion file share a stem. Keep different
      // artwork separate even if the display names happen to match.
      var key = entry.id.replace(/(?:-animated-still|-animated|-still)$/, '') + ':' + presetTitle(entry).toLowerCase();
      if (!groups.has(key)) groups.set(key, { key: key, title: presetTitle(entry), entries: [] });
      groups.get(key).entries.push(entry);
    });
    return Array.from(groups.values()).map(function (group) {
      group.entries.sort(function (a, b) { return Number(a.animated) - Number(b.animated); });
      return group;
    });
  }
  function presetArtSlot(entry, fallback, animate) {
    var slot = document.createElement('span');
    slot.className = 'profile-preset-art';
    slot.appendChild(window.PB.identity.presetArt(entry, fallback, true));
    if (animate && entry.animated) {
      var picture = window.PB.identity.presetArt(entry, fallback);
      picture.classList.add('profile-preset-motion');
      var img = picture.querySelector('img');
      function ready() { if (img.naturalWidth) picture.classList.add('ready'); }
      img.addEventListener('load', ready);
      slot.appendChild(picture);
      if (img.complete) ready();
    }
    return slot;
  }
  function presetUnavailable() {
    show('profile-preset-retry', true);
    show('profile-preset-library', true);
  }
  function presetRadio(entry, title, animate) {
    var label = document.createElement('label');
    label.className = 'profile-choice profile-preset-option';
    var radio = document.createElement('input');
    radio.type = 'radio'; radio.name = 'profile-avatar-choice'; radio.value = 'preset:' + entry.id;
    radio.disabled = accountBusy;
    radio.setAttribute('aria-label', title + ', ' + (entry.animated ? 'Animated' : 'Still'));
    var tile = document.createElement('span');
    tile.appendChild(presetArtSlot(entry, presetUnavailable, animate));
    if (!animate) tile.appendChild(document.createTextNode(title));
    var motion = document.createElement('small'); motion.textContent = entry.animated ? 'Animated' : 'Still';
    tile.appendChild(motion);
    label.append(radio, tile);
    return label;
  }
  function renderPresetCatalog(entries) {
    closePresetVariants(false, true);
    var list = $('profile-preset-choices');
    list.replaceChildren();
    presetGroups(entries).forEach(function (group) {
      if (group.entries.length === 1) {
        var label = presetRadio(group.entries[0], group.title, false);
        label.classList.add('profile-preset-group');
        list.appendChild(label);
        return;
      }
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'profile-choice profile-preset-option profile-preset-group profile-preset-trigger';
      button.disabled = accountBusy;
      button.setAttribute('aria-expanded', 'false');
      button.group = group;
      var tile = document.createElement('span');
      tile.append(presetArtSlot(group.entries[0], presetUnavailable, false), document.createTextNode(group.title));
      var caption = document.createElement('small'); caption.className = 'profile-preset-caption';
      caption.textContent = 'Choose style';
      tile.appendChild(caption);
      button.appendChild(tile);
      button.onclick = function (event) {
        if (!draftAppearance || accountBusy) return;
        if (presetOpen && presetOpen.trigger === button) return closePresetVariants(true);
        openPresetVariants(button, event.detail === 0);
      };
      list.appendChild(button);
    });
    show('profile-preset-library', list.children.length > 0);
    syncPresetMotion();
  }
  function placePresetPanel(panel, trigger) {
    var list = $('profile-preset-choices');
    var tiles = Array.from(list.querySelectorAll(':scope > .profile-preset-group'));
    var columns = getComputedStyle(list).gridTemplateColumns.split(' ').filter(Boolean).length || 1;
    var last = tiles[Math.min(tiles.length - 1, (Math.floor(tiles.indexOf(trigger) / columns) + 1) * columns - 1)];
    if (last && last.nextElementSibling !== panel) last.after(panel);
  }
  function closePresetVariants(restoreFocus, immediate) {
    if (presetClosing && immediate) { presetClosing.remove(); presetClosing = null; }
    if (!presetOpen) return;
    var current = presetOpen;
    presetOpen = null;
    current.trigger.setAttribute('aria-expanded', 'false');
    current.trigger.removeAttribute('aria-controls');
    if (restoreFocus) current.trigger.focus({ preventScroll: true });
    current.panel.querySelectorAll('.profile-preset-motion').forEach(function (picture) { picture.remove(); });
    toggleInline(current.panel, false, true);
    if (immediate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) current.panel.remove();
    else {
      presetClosing = current.panel;
      setTimeout(function () { current.panel.remove(); if (presetClosing === current.panel) presetClosing = null; }, 270);
    }
  }
  function openPresetVariants(trigger, keyboard) {
    closePresetVariants(false, true);
    var panel = document.createElement('div');
    panel.id = 'profile-preset-variants';
    panel.className = 'account-inline profile-preset-variants';
    panel.inert = true;
    panel.setAttribute('aria-hidden', 'true');
    var inner = document.createElement('div'); inner.className = 'account-inline-inner';
    var body = document.createElement('div'); body.className = 'profile-preset-variant-card';
    var head = document.createElement('div'); head.className = 'profile-preset-variant-head';
    var title = document.createElement('strong'); title.id = 'profile-preset-variant-title';
    title.textContent = trigger.group.title;
    var close = document.createElement('button'); close.type = 'button'; close.className = 'btn small profile-preset-done';
    close.textContent = 'Done'; close.onclick = function () { closePresetVariants(true); };
    head.append(title, close);
    var choices = document.createElement('div'); choices.className = 'profile-preset-variant-choices';
    choices.setAttribute('role', 'group'); choices.setAttribute('aria-labelledby', title.id);
    trigger.group.entries.forEach(function (entry) { choices.appendChild(presetRadio(entry, trigger.group.title, true)); });
    body.append(head, choices);
    inner.appendChild(body); panel.appendChild(inner);
    placePresetPanel(panel, trigger);
    presetOpen = { trigger: trigger, panel: panel };
    trigger.setAttribute('aria-expanded', 'true');
    trigger.setAttribute('aria-controls', panel.id);
    // Measure the closed grid before starting the existing inline transition.
    panel.getBoundingClientRect();
    renderDraft();
    toggleInline(panel, true);
    if (keyboard) {
      var input = choices.querySelector('input:checked') || choices.querySelector('input');
      if (input) input.focus({ preventScroll: true });
    }
  }
  function syncPresetMotion() {
    var selected = draftAppearance && draftAppearance.avatar;
    $('profile-preset-choices').querySelectorAll('.profile-preset-trigger').forEach(function (trigger) {
      var entry = trigger.group.entries.find(function (e) { return selected === 'preset:' + e.id; });
      trigger.classList.toggle('selected', !!entry);
      trigger.querySelector('.profile-preset-caption').textContent = entry ? (entry.animated ? 'Animated' : 'Still') : 'Choose style';
      trigger.setAttribute('aria-label', trigger.group.title + (entry ? ', ' + (entry.animated ? 'Animated selected' : 'Still selected') : ', choose style'));
    });
  }
  window.addEventListener('resize', function () {
    if (presetOpen) placePresetPanel(presetOpen.panel, presetOpen.trigger);
  });
  function loadPresetCatalog() {
    if (presetCatalog) return;
    if (presetRequest) return;
    show('profile-preset-retry', false);
    presetRequest = window.PB.identity.loadCatalog().then(function (entries) {
      presetCatalog = entries;
      renderPresetCatalog(presetCatalog);
      if (draftAppearance) renderDraft();
    }).catch(function () {
      show('profile-preset-library', true);
      show('profile-preset-retry', true);
    }).finally(function () { presetRequest = null; });
  }

  $('profile-preset-retry').onclick = function () { presetCatalog = null; loadPresetCatalog(); };

  function renderDraft() {
    if (!draftAppearance) return;
    var name = $('profile-edit-name').value.trim() || 'Your name';
    paintIdentity($('profile-preview'), $('profile-preview-name'), $('profile-preview-avatar'), name, appearanceOf(draftAppearance));
    ['avatar','font','color'].forEach(function (kind) {
      Array.prototype.forEach.call(document.querySelectorAll('input[name="profile-' + kind + '-choice"]'), function (input) {
        input.checked = input.value === draftAppearance[kind];
      });
    });
    syncPresetMotion();
    updatePhotoControls();
  }
  function closeProfileEdit(restoreFocus) {
    profileEditId = null;
    draftAppearance = null;
    closePresetVariants(false, true);
    syncPresetMotion();
    ++photoGeneration;
    photoLoading = false;
    toggleInline($('profile-edit-panel'), false);
    $('profile-edit-toggle').setAttribute('aria-expanded', 'false');
    $('profile-edit-toggle').textContent = 'Edit profile';
    $('profile-edit-name').value = '';
    $('profile-photo-file').value = '';
    $('profile-preview-avatar').replaceChildren();
    $('profile-preview-avatar').profileKey = null;
    $('profile-preview-name').textContent = '';
    closePhotoConfirm();
    status('profile-photo-status', '');
    updatePhotoControls();
    status('profile-edit-status', '');
    if (restoreFocus && !$('profile-linked').hidden) $('profile-edit-toggle').focus({ preventScroll: true });
  }
  $('profile-edit-toggle').onclick = function () {
    if (accountBusy || !data || !data.signedIn || !data.player) return;
    if (profileEditId !== null) return closeProfileEdit(true);
    profileEditId = data.player.id;
    draftAppearance = { ...appearanceOf(data.appearance) };
    $('profile-edit-name').value = data.player.name;
    $('profile-edit-toggle').setAttribute('aria-expanded', 'true');
    $('profile-edit-toggle').textContent = 'Close editor';
    status('profile-edit-status', '');
    renderDraft();
    loadPresetCatalog();
    toggleInline($('profile-edit-panel'), true, true);
  };
  $('profile-edit-name').addEventListener('input', renderDraft);
  $('profile-share-photo').addEventListener('change', function () {
    if (!draftAppearance || accountBusy) return;
    draftAppearance.sharePhoto = this.checked;
  });
  $('profile-edit-form').addEventListener('change', function (event) {
    var input = event.target;
    var match = /^profile-(avatar|font|color)-choice$/.exec(input.name || '');
    if (!match || !draftAppearance || accountBusy || !input.checked) return;
    var kind = match[1];
    if (kind === 'avatar' && presetOpen && !presetOpen.panel.contains(input)) closePresetVariants(false);
    draftAppearance[kind] = input.value;
    if (kind === 'avatar' && input.value !== 'photo') draftAppearance.sharePhoto = false;
    renderDraft();
  });
  async function preparePhoto(file, serial) {
    if (!file || !file.size || file.size > 15 * 1024 * 1024) throw new Error('Choose a photo smaller than 15 MB.');
    var magic = String.fromCharCode(...new Uint8Array(await file.slice(0,6).arrayBuffer()));
    if (/^GIF8[79]a$/.test(magic) || file.type === 'image/gif' || /\.gif$/i.test(file.name)) {
      var codec = await import('./avatar-gif-upload.js?v=gif1');
      return codec.prepareGif(file, function () { return serial !== photoGeneration; });
    }
    if (file.type && (!file.type.startsWith('image/') || file.type === 'image/svg+xml')) throw new Error('Choose a JPG, PNG, GIF or other camera image.');
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onerror = function () { reject(new Error('Could not read that photo. Try another image.')); };
      reader.onload = function () {
        var img = new Image();
        img.onerror = function () { reject(new Error('This image format is not supported here. Try a JPG or PNG.')); };
        img.onload = function () {
          try {
            var w = img.naturalWidth, h = img.naturalHeight;
            if (!w || !h || w * h > 64000000) throw new Error('This photo is too large. Choose a smaller image.');
            var crop = Math.min(w, h), canvas = document.createElement('canvas');
            canvas.width = canvas.height = 256;
            var context = canvas.getContext('2d');
            if (!context) throw new Error('Could not prepare that photo.');
            context.fillStyle = '#fff'; context.fillRect(0, 0, 256, 256);
            context.drawImage(img, (w - crop) / 2, (h - crop) / 2, crop, crop, 0, 0, 256, 256);
            var photo = '';
            for (var quality of [.88, .76, .64, .5]) {
              photo = canvas.toDataURL('image/jpeg', quality);
              if (photo.length <= 80000 && photo.startsWith('data:image/jpeg;base64,')) break;
            }
            if (photo.length > 80000 || !photo.startsWith('data:image/jpeg;base64,')) throw new Error('Could not compress this photo. Try a different image.');
            resolve(photo);
          } catch (err) { reject(err); }
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }
  $('profile-photo-tile').onclick = function () {
    if (!draftAppearance || accountBusy || photoLoading) return;
    closePresetVariants(false);
    if (draftAppearance.photo) { draftAppearance.avatar = 'photo'; renderDraft(); }
    else $('profile-photo-file').click();
  };
  $('profile-upload-photo').onclick = function () {
    if (draftAppearance && !accountBusy && !photoLoading) $('profile-photo-file').click();
  };
  $('profile-photo-file').onchange = function () {
    var file = this.files && this.files[0];
    if (!file || !draftAppearance || accountBusy) { this.value = ''; return; }
    closePresetVariants(false);
    var serial = ++photoGeneration;
    photoLoading = true;
    closePhotoConfirm();
    updatePhotoControls();
    status('profile-photo-status', 'Preparing your photo…');
    preparePhoto(file, serial).then(function (photo) {
      if (serial !== photoGeneration || !draftAppearance) return;
      draftAppearance.photo = photo;
      draftAppearance.sharePhoto = false;
      draftAppearance.avatar = 'photo';
      status('profile-photo-status', photo.startsWith('data:image/gif;base64,') ? 'GIF ready. Save your profile to keep it.' : 'Photo ready. Save your profile to keep it.');
    }).catch(function (err) {
      if (serial !== photoGeneration || !draftAppearance) return;
      status('profile-photo-status', err.message, true);
    }).finally(function () {
      if (serial !== photoGeneration || !draftAppearance) return;
      photoLoading = false;
      $('profile-photo-file').value = '';
      renderDraft();
    });
  };
  $('profile-remove-photo').onclick = function () {
    if (!draftAppearance || !draftAppearance.photo || accountBusy || photoLoading) return;
    if (draftAppearance.photo !== savedPhoto()) {
      var old = savedPhoto();
      draftAppearance.photo = old;
      draftAppearance.sharePhoto = !!(old && draftAppearance.avatar === 'photo' && data.appearance.sharePhoto);
      if (!old && draftAppearance.avatar === 'photo') draftAppearance.avatar = 'initials';
      status('profile-photo-status', old ? 'New photo discarded. Your saved photo was kept.' : 'Unsaved photo discarded.');
      renderDraft();
      $('profile-photo-tile').focus({ preventScroll: true });
      return;
    }
    var open = !$('profile-photo-confirm').classList.contains('open');
    toggleInline($('profile-photo-confirm'), open);
    $('profile-remove-photo').setAttribute('aria-expanded', String(open));
    if (open) { status('profile-photo-status', ''); $('profile-delete-confirm').focus({ preventScroll: true }); }
  };
  $('profile-delete-cancel').onclick = function () {
    closePhotoConfirm();
    $('profile-remove-photo').focus({ preventScroll: true });
  };
  $('profile-delete-confirm').onclick = function () {
    if (!draftAppearance || !savedPhoto() || draftAppearance.photo !== savedPhoto() || accountBusy || photoLoading) return;
    setBusy(true);
    ++revision;
    status('profile-photo-status', 'Deleting photo…');
    P.accountProfile({ action: 'delete-photo' }).then(function (result) {
      data.player = result.player;
      data.appearance = result.appearance;
      if (draftAppearance) {
        draftAppearance.photo = null;
        draftAppearance.sharePhoto = false;
        if (draftAppearance.avatar === 'photo') draftAppearance.avatar = 'initials';
      }
      closePhotoConfirm();
      render();
      renderDraft();
      status('profile-photo-status', 'Photo deleted from your account and shared player cards.');
      return window.PB.refreshStats();
    }).catch(function (err) {
      status('profile-photo-status', err.message, true);
    }).finally(function () {
      setBusy(false);
      if (draftAppearance && !draftAppearance.photo) $('profile-photo-tile').focus({ preventScroll: true });
      refresh();
    });
  };
  $('profile-edit-cancel').onclick = function () { if (!accountBusy) closeProfileEdit(true); };
  $('profile-edit-form').addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && !accountBusy) { event.preventDefault(); if (presetOpen) closePresetVariants(true); else closeProfileEdit(true); }
  });
  $('profile-edit-form').addEventListener('submit', function (event) {
    event.preventDefault();
    if (accountBusy || photoLoading || !draftAppearance || !data || !data.signedIn || !data.player || data.player.id !== profileEditId) return;
    var name = $('profile-edit-name').value.trim().replace(/\s+/g, ' ');
    if (!name || name.length > 20) {
      status('profile-edit-status', 'Enter a name between 1 and 20 characters.', true);
      return;
    }
    var appearance = appearanceOf(draftAppearance);
    if (name === data.player.name && JSON.stringify(appearance) === JSON.stringify(appearanceOf(data.appearance))) return closeProfileEdit(true);
    setBusy(true);
    ++revision;
    status('profile-edit-status', '');
    P.accountProfile({ action: 'update', name: name, appearance: appearance }).then(function (result) {
      data.player = result.player;
      data.appearance = result.appearance || appearance;
      closeProfileEdit(false);
      status('account-status', 'Profile updated.');
      render();
      return window.PB.refreshStats();
    }).catch(function (err) {
      status('profile-edit-status', err.message, true);
    }).finally(function () {
      setBusy(false);
      if (profileEditId === null && !$('view-profile').hidden) $('profile-edit-toggle').focus({ preventScroll: true });
      refresh();
    });
  });

  $('profile-copy-code').onclick = function () {
    var value = $('profile-code').textContent;
    if (!value) return;
    function selectCode() {
      var range = document.createRange();
      range.selectNodeContents($('profile-code'));
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
      status('account-status', 'Copy the selected code and share it privately.');
    }
    if (!navigator.clipboard) return selectCode();
    navigator.clipboard.writeText(value).then(function () { status('account-status', 'Claim code copied. Share it privately.'); }).catch(selectCode);
  };

  function toggleInline(panel, open, keepStart) {
    panel.classList.toggle('open', open);
    panel.inert = !open;
    panel.setAttribute('aria-hidden', String(!open));
    if (open && !keepStart) {
      var initialScroll = window.scrollY;
      var reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      setTimeout(function () {
        if (!panel.classList.contains('open') || !panel.isConnected || Math.abs(window.scrollY - initialScroll) > 12) return;
        var dock = document.querySelector('.dock');
        var bottom = dock ? dock.getBoundingClientRect().top - 12 : window.innerHeight - 16;
        var overflow = panel.getBoundingClientRect().bottom - bottom;
        if (overflow > 0) window.scrollBy({ top: overflow, behavior: reduced ? 'auto' : 'smooth' });
      }, reduced ? 0 : 270);
    }
  }

  // Native details retain their keyboard semantics; animate the content in
  // both directions and reverse from the current height on quick taps.
  function animateDetails(details, body) {
    var summary = details.querySelector('summary'), running = null, target = details.open;
    var reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    function reset() {
      if (running) { var old = running; running = null; old.cancel(); }
      body.classList.remove('account-disclosure-moving');
    }
    details.addEventListener('toggle', function () {
      if (!details.open) { reset(); target = false; }
    });
    summary.addEventListener('click', function (event) {
      if (reduced.matches || !body.animate) { reset(); return; }
      event.preventDefault();
      var open = running ? !target : !details.open;
      var from = details.open ? body.getBoundingClientRect().height : 0;
      var opacity = details.open ? Number(getComputedStyle(body).opacity) : 0;
      reset();
      target = open;
      if (!details.open) details.open = true;
      var to = open ? body.getBoundingClientRect().height : 0;
      body.classList.add('account-disclosure-moving');
      var animation = body.animate([{ height: from + 'px', opacity: opacity }, { height: to + 'px', opacity: open ? 1 : 0 }],
        { duration: 260, easing: 'cubic-bezier(.4,.1,.2,1)', fill: 'both' });
      running = animation;
      animation.onfinish = function () {
        if (running !== animation) return;
        if (!target) details.open = false;
        reset();
      };
    });
    reduced.addEventListener('change', function () {
      if (reduced.matches && running) { details.open = target; reset(); }
    });
  }
  animateDetails($('registration-history'), $('registration-history-list'));
  animateDetails($('account-invites'), $('account-invites-body'));

  function reviewRow(request) {
    var box = document.createElement('div');
    box.className = 'account-review-row';
    box.dataset.requestId = request.id;
    var label = document.createElement('strong');
    label.className = 'request-name';
    label.textContent = request.name;
    var detail = document.createElement('p');
    detail.className = 'muted hint request-detail';
    detail.textContent = 'Request ' + request.id.slice(0, 8) + ' · ' + new Date(request.created_at).toLocaleString();
    box.append(label, detail);
    var actions = document.createElement('div');
    actions.className = 'row';
    var approve = document.createElement('button'), decline = document.createElement('button');
    approve.type = decline.type = 'button';
    approve.className = 'btn small primary';
    decline.className = 'btn small danger';
    approve.textContent = 'Verify and approve';
    decline.textContent = 'Decline';
    var panel = document.createElement('div');
    panel.className = 'account-inline';
    panel.id = 'review-' + request.id;
    [approve, decline].forEach(function (button) {
      button.setAttribute('aria-expanded', 'false');
      button.setAttribute('aria-controls', panel.id);
    });
    actions.append(approve, decline);
    var inner = document.createElement('div');
    inner.className = 'account-inline-inner';
    var form = document.createElement('form');
    form.className = 'account-inline-panel';
    form.noValidate = true;
    var info = document.createElement('p');
    info.className = 'muted hint';
    var field = document.createElement('label');
    field.className = 'field claim-code-field';
    field.textContent = 'Private claim code';
    var input = document.createElement('input');
    input.type = 'text';
    input.maxLength = 12;
    input.placeholder = 'ABCD-1234';
    input.autocomplete = 'off';
    input.autocapitalize = 'characters';
    input.spellcheck = false;
    field.append(input);
    var controls = document.createElement('div');
    controls.className = 'row';
    var submit = document.createElement('button'), cancel = document.createElement('button');
    submit.type = 'submit';
    cancel.type = 'button';
    cancel.className = 'btn small';
    cancel.textContent = 'Cancel';
    controls.append(submit, cancel);
    var message = document.createElement('p');
    message.className = 'status error';
    message.hidden = true;
    message.setAttribute('role', 'status');
    form.append(info, field, controls, message);
    inner.append(form);
    panel.append(inner);
    box.append(actions, panel);
    toggleInline(panel, false);

    var mode = '';
    function setMode(action, returnFocus) {
      if (adminBusy) return;
      var old = mode;
      mode = action === mode ? '' : action;
      message.hidden = true;
      message.textContent = '';
      input.value = '';
      input.setCustomValidity('');
      approve.setAttribute('aria-expanded', String(mode === 'approve'));
      decline.setAttribute('aria-expanded', String(mode === 'deny'));
      if (mode) {
        info.textContent = mode === 'approve' ?
          'Ask ' + label.textContent + ' for their Player Account code in person or through a known private contact.' :
          'Decline the claim for ' + label.textContent + '? The player may submit a new request.';
        submit.textContent = mode === 'approve' ? 'Confirm approval' : 'Confirm decline';
        submit.className = 'btn small ' + (mode === 'approve' ? 'primary' : 'danger');
        field.hidden = mode !== 'approve';
        input.required = mode === 'approve';
        input.disabled = mode !== 'approve';
      }
      toggleInline(panel, !!mode);
      if (mode === 'approve' && window.matchMedia('(pointer: fine)').matches) requestAnimationFrame(function () { if (mode === 'approve') input.focus({ preventScroll: true }); });
      if (!mode && returnFocus) (old === 'approve' ? approve : decline).focus({ preventScroll: true });
    }
    approve.onclick = function () { setMode('approve', false); };
    decline.onclick = function () { setMode('deny', false); };
    cancel.onclick = function () { setMode('', true); };
    input.addEventListener('input', function () { input.setCustomValidity(''); message.hidden = true; });
    form.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') { event.preventDefault(); setMode('', true); }
    });
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      if (!mode || adminBusy || !P.isAdmin()) return;
      var action = mode;
      var code = input.value.replace(/[\s-]/g, '').toUpperCase();
      if (action === 'approve' && !/^[A-F0-9]{8}$/.test(code)) {
        message.textContent = 'Enter the eight-character code shown in the player’s account.';
        message.hidden = false;
        input.focus({ preventScroll: true });
        return;
      }
      adminBusy = true;
      ++adminRevision;
      [approve, decline, submit, cancel, input].forEach(function (b) { b.disabled = true; });
      $('profile-review-refresh').disabled = true;
      reviewLoadError = false;
      status('profile-review-status', '');
      message.hidden = true;
      P.accountAdmin({ action: action, code: action === 'approve' ? code : undefined,
        requestId: request.id, playerId: request.playerId }).then(function () {
        if (!P.isAdmin()) return;
        input.value = '';
        status('profile-review-status', action === 'approve' ? 'Player linked.' : 'Request declined.');
        refresh();
        return loadAdmin();
      }).catch(function (err) {
        if (!P.isAdmin()) return;
        message.textContent = err.message;
        message.hidden = false;
      }).finally(function () {
        adminBusy = false;
        $('profile-review-refresh').disabled = false;
        [approve, decline, submit, cancel].forEach(function (b) { b.disabled = false; });
        input.disabled = mode !== 'approve';
      });
    });
    return box;
  }

  function reviewRequests(requests) {
    var panel = $('profile-review');
    var signature = JSON.stringify(requests);
    var count = $('profile-review-count');
    count.textContent = String(requests.length);
    show('profile-review-count', requests.length > 0);
    $('profile-review-state').textContent = requests.length ?
      'Verify the player independently, then enter their private claim code.' : 'No pending player requests.';
    if (reviewSignature === signature) return;
    reviewSignature = signature;
    var existing = new Map(Array.from(panel.children, function (node) { return [node.dataset.requestId, node]; }));
    var live = new Set(requests.map(function (request) { return request.id; }));
    existing.forEach(function (node, id) { if (!live.has(id)) node.remove(); });
    // Preserve open confirmation rows and typed codes during background refresh.
    requests.forEach(function (request) {
      var row = existing.get(request.id);
      if (!row) panel.append(reviewRow(request));
      else row.querySelector('.request-name').textContent = request.name;
    });
  }
  function clearShare() {
    $('account-admin-url').value = '';
    show('account-admin-share', false);
  }
  function adminSelection() {
    var selected = Number($('account-admin-player').value);
    var row = adminRows.find(function (p) { return p.id === selected; });
    var canInvite = !!row && row.status !== 'linked';
    show('account-admin-invite', canInvite);
    $('account-admin-email').required = canInvite;
    show('account-admin-revoke', row && row.status === 'pending');
    show('account-admin-unlink', row && row.status === 'linked' && (!row.administrator || P.isPasswordAdmin()));
    return row;
  }
  function paintRegistration(trusted) {
    registrationTrusted = trusted === true;
    $('registration-trusted').setAttribute('aria-pressed', String(registrationTrusted));
    $('registration-approval').setAttribute('aria-pressed', String(!registrationTrusted));
    $('registration-trusted').disabled = adminBusy;
    $('registration-approval').disabled = adminBusy;
    $('registration-mode-description').textContent = registrationTrusted ?
      'Verified players can confirm their own unclaimed name and link it immediately. Existing links and invitations remain protected.' :
      'Existing players request their name and share a private code. An administrator approves each claim.';
  }
  function changeRegistration(trusted) {
    if (adminBusy || !P.isAdmin() || registrationTrusted === trusted) return;
    adminBusy = true;
    ++adminRevision;
    paintRegistration(registrationTrusted);
    status('registration-status', 'Saving…');
    P.accountAdmin({ action: 'set-registration', trusted: trusted }).then(function (result) {
      paintRegistration(result.trustedRegistration);
      status('registration-status', trusted ? 'Instant self-claims are enabled.' : 'Private-code approval is required.');
      refresh();
    }).catch(function (err) {
      status('registration-status', err.message, true);
    }).finally(function () {
      adminBusy = false;
      paintRegistration(registrationTrusted);
      loadAdmin();
    });
  }
  $('registration-trusted').onclick = function () { changeRegistration(true); };
  $('registration-approval').onclick = function () { changeRegistration(false); };

  function closeRoleConfirm() {
    roleConfirmation = null;
    toggleInline($('admin-role-confirmation'), false, true);
    $('admin-role-action').setAttribute('aria-expanded', 'false');
  }
  function selectedRole() {
    var id = Number($('admin-role-player').value);
    return adminRows.find(function (r) { return r.id === id && r.status === 'linked'; });
  }
  function paintRoleSelection() {
    var row = selectedRole(), btn = $('admin-role-action');
    show('admin-role-action', !!row && canManageAdmins);
    $('admin-role-state').textContent = row ? (row.administrator ? 'This linked account is an administrator.' : 'This linked account is a regular player.') : 'Choose a linked player.';
    btn.textContent = row && row.administrator ? 'Revoke administrator access' : 'Grant administrator access';
    btn.className = 'btn small ' + (row && row.administrator ? 'danger' : 'primary');
    btn.disabled = adminBusy;
    $('admin-role-player').disabled = adminBusy;
    if (roleConfirmation && (!row || row.id !== roleConfirmation.id || row.linkedAt !== roleConfirmation.linkedAt || !!row.administrator !== roleConfirmation.wasAdmin)) {
      closeRoleConfirm();
      status('admin-role-status', 'The linked account or administrator access changed. Review it again.', true);
    }
  }
  function paintAdminRoles(canManage) {
    canManageAdmins = canManage === true && P.isPasswordAdmin();
    show('admin-role-manager', canManageAdmins);
    if (!canManageAdmins) { closeRoleConfirm(); return; }
    var select = $('admin-role-player'), previous = select.value;
    select.replaceChildren(new Option('Choose a linked player', ''));
    adminRows.filter(function (p) { return p.status === 'linked'; }).forEach(function (p) {
      select.add(new Option(p.name + (p.administrator ? ' · Administrator' : ''), p.id));
    });
    if (previous && Array.from(select.options).some(function (o) { return o.value === previous; })) select.value = previous;
    else if (data && data.player && adminRows.some(function (p) { return p.id === data.player.id && p.status === 'linked'; })) select.value = String(data.player.id);
    paintRoleSelection();
  }
  $('admin-role-player').onchange = function () {
    closeRoleConfirm(); status('admin-role-status', ''); paintRoleSelection();
  };
  $('admin-role-action').onclick = function () {
    var row = selectedRole();
    if (!row || adminBusy || !canManageAdmins || !P.isPasswordAdmin()) return;
    if (roleConfirmation) return closeRoleConfirm();
    roleConfirmation = { id: row.id, linkedAt: row.linkedAt, wasAdmin: !!row.administrator };
    $('admin-role-confirm-text').textContent = row.administrator ?
      'Remove administrator access from ' + row.name + '? Their player account, games and stats are unchanged.' :
      'Grant ' + row.name + ' administrator access? This account can manage players, games, tournaments and League ratings whenever signed in.';
    $('admin-role-confirm').textContent = row.administrator ? 'Confirm revoke' : 'Confirm grant';
    $('admin-role-confirm').className = 'btn small ' + (row.administrator ? 'danger' : 'primary');
    $('admin-role-action').setAttribute('aria-expanded', 'true');
    toggleInline($('admin-role-confirmation'), true);
    $('admin-role-confirm').focus({ preventScroll: true });
  };
  $('admin-role-cancel').onclick = function () {
    closeRoleConfirm(); $('admin-role-action').focus({ preventScroll: true });
  };
  $('admin-role-confirm').onclick = function () {
    var row = selectedRole(), confirm = roleConfirmation;
    if (adminBusy || !row || !confirm || confirm.id !== row.id || confirm.linkedAt !== row.linkedAt || !canManageAdmins || !P.isPasswordAdmin()) return;
    adminBusy = true;
    ++adminRevision;
    ['admin-role-player','admin-role-action','admin-role-confirm','admin-role-cancel'].forEach(function (id) { $(id).disabled = true; });
    status('admin-role-status', '');
    P.accountAdmin({ action: confirm.wasAdmin ? 'revoke-admin' : 'grant-admin', playerId: row.id, linkedAt: confirm.linkedAt }).then(function () {
      closeRoleConfirm();
      status('admin-role-status', confirm.wasAdmin ? 'Administrator access removed.' : row.name + ' can now administer DINK Teams when signed in.');
      return window.PB.refreshStats();
    }).catch(function (err) {
      status('admin-role-status', err.message, true);
    }).finally(function () {
      adminBusy = false;
      ['admin-role-player','admin-role-action','admin-role-confirm','admin-role-cancel'].forEach(function (id) { $(id).disabled = false; });
      if (!roleConfirmation && !$('admin-role-manager').hidden) $('admin-role-player').focus({ preventScroll: true });
      refresh(); loadAdmin();
    });
  };
  $('admin-role-confirmation').addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && !adminBusy) { event.preventDefault(); closeRoleConfirm(); $('admin-role-action').focus({ preventScroll: true }); }
  });

  function paintClaimHistory(events) {
    var list = $('registration-history-list');
    var signature = JSON.stringify(events);
    if (list.dataset.signature === signature) return;
    list.dataset.signature = signature;
    list.replaceChildren();
    if (!events.length) { list.appendChild(Object.assign(document.createElement('p'), { className: 'muted hint', textContent: 'No recent registration events.' })); return; }
    var labels = { trusted: 'Instant self-claim', code: 'Private-code approval', invite: 'Private invitation', 'new-player': 'New player' };
    events.forEach(function (event) {
      var row = document.createElement('div');
      row.className = 'registration-history-row';
      var title = document.createElement('strong'); title.textContent = event.name || 'Player #' + event.id;
      var meta = document.createElement('small'); meta.textContent = (labels[event.method] || 'Linked') + ' · ' + new Date(event.ts).toLocaleString();
      row.append(title,meta);
      list.appendChild(row);
    });
  }
  function loadAdmin() {
    var request = ++adminRevision;
    adminLastLoad = Date.now();
    $('profile-review-refresh').disabled = true;
    return P.accountAdmin().then(function (result) {
      if (request !== adminRevision || !P.isAdmin()) return;
      reviewRequests(result.requests || []);
      paintRegistration(result.trustedRegistration);
      paintClaimHistory(result.recentClaims || []);
      if (reviewLoadError) status('profile-review-status', '');
      reviewLoadError = false;
      if (JSON.stringify(adminRows) !== JSON.stringify(result.players)) {
        adminRows = result.players;
        var select = $('account-admin-player'), prev = select.value;
        select.replaceChildren(new Option('Choose a player', ''));
        adminRows.forEach(function (p) {
          select.add(new Option(p.name + (p.status === 'linked' ? (p.administrator ? ' · Administrator' : ' · Linked') : p.status === 'pending' ? ' · Invite pending' : ''), p.id));
        });
        select.value = prev;
        var selected = adminSelection();
        if (inviteConfirmation && inviteConfirmation.action === 'unlink' &&
            (!selected || selected.id !== inviteConfirmation.id || selected.linkedAt !== inviteConfirmation.linkedAt)) {
          closeInviteConfirm();
          status('account-admin-status', 'The account link changed. Review the player and confirm again.', true);
        }
      }
      paintAdminRoles(result.canManageAdmins);
    }).catch(function (err) {
      if (request !== adminRevision || !P.isAdmin()) return;
      reviewLoadError = true;
      $('profile-review-state').textContent = 'Could not load requests. Use Refresh to try again.';
      status('profile-review-status', err.message, true);
    }).finally(function () {
      if (request === adminRevision) $('profile-review-refresh').disabled = false;
    });
  }
  function refreshAdmin(force) {
    var panel = $('account-admin');
    var visible = !!(data && data.enabled && P.isAdmin());
    if (visible) {
      var first = panel.hidden, accessChanged = P.isPasswordAdmin() !== canManageAdmins;
      panel.hidden = false;
      if (!P.isPasswordAdmin()) paintAdminRoles(false);
      if (!adminBusy && (first || force || accessChanged || Date.now() - adminLastLoad >= 30000)) loadAdmin();
      return;
    }
    if (panel.hidden) return;
    panel.hidden = true;
    ++adminRevision;
    adminLastLoad = 0;
    $('account-invites').open = false;
    closeInviteConfirm();
    paintAdminRoles(false);
    $('registration-history').open = false;
    paintClaimHistory([]);
    reviewRequests([]);
    reviewSignature = null;
    reviewLoadError = false;
    $('profile-review-state').textContent = 'Checking for requests…';
    $('profile-review-refresh').disabled = false;
    status('profile-review-status', '');
    adminRows = [];
    $('account-admin-player').replaceChildren(new Option('Choose a player', ''));
    $('account-admin-email').value = '';
    adminSelection();
    clearShare();
    status('account-admin-status', '');
  }
  $('profile-review-refresh').onclick = function () { if (P.isAdmin() && !adminBusy) loadAdmin(); };
  $('account-invites').addEventListener('toggle', function () {
    if (this.open && !$('account-admin').hidden && !adminBusy) loadAdmin();
    else { closeInviteConfirm(); clearShare(); $('account-admin-email').value = ''; status('account-admin-status', ''); }
  });
  $('account-admin-player').addEventListener('change', function () {
    closeInviteConfirm();
    clearShare();
    $('account-admin-email').value = '';
    status('account-admin-status', '');
    adminSelection();
  });
  function adminAction(action, linkedAt) {
    var row = adminSelection();
    if (adminBusy || !row || !P.isAdmin()) return;
    var addr = $('account-admin-email').value;
    var buttons = ['account-admin-create', 'account-admin-revoke', 'account-admin-unlink', 'account-admin-confirm', 'account-admin-cancel'];
    adminBusy = true;
    ++adminRevision;
    buttons.forEach(function (id) { $(id).disabled = true; });
    $('account-admin-player').disabled = true;
    clearShare();
    status('account-admin-status', '');
    return P.accountAdmin({ action: action, playerId: row.id, linkedAt: action === 'unlink' ? linkedAt : undefined, email: action === 'invite' ? addr : undefined }).then(function (r) {
      if (!P.isAdmin() || !$('account-invites').open) return;
      $('account-admin-player').disabled = false;
      closeInviteConfirm();
      if (r.invite) {
        $('account-admin-url').value = r.invite;
        $('account-admin-email').value = '';
        show('account-admin-share', true);
        status('account-admin-status', 'Invite ready. Share it privately with ' + row.name + '. It expires in 48 hours.');
        $('account-admin-copy').focus();
      } else {
        status('account-admin-status', action === 'unlink' ? 'Account unlinked. Player stats are unchanged.' : 'Invite revoked.');
        $('account-admin-player').focus();
      }
      return loadAdmin();
    }).catch(function (err) {
      if (P.isAdmin()) status('account-admin-status', err.message, true);
      if (action === 'unlink' && (err.status === 409 || err.code === 'PASSWORD_ADMIN') && P.isAdmin()) {
        closeInviteConfirm();
        return loadAdmin();
      }
    }).finally(function () {
      adminBusy = false;
      if (P.isAdmin()) {
        paintRegistration(registrationTrusted);
        if (canManageAdmins) paintRoleSelection();
      }
      buttons.forEach(function (id) { $(id).disabled = false; });
      $('account-admin-player').disabled = false;
    });
  }
  $('account-admin-form').addEventListener('submit', function (e) {
    e.preventDefault();
    if (!$('account-admin-invite').hidden) adminAction('invite');
  });
  function closeInviteConfirm() {
    inviteConfirmation = null;
    toggleInline($('account-admin-confirmation'), false);
    $('account-admin-revoke').setAttribute('aria-expanded', 'false');
    $('account-admin-unlink').setAttribute('aria-expanded', 'false');
  }
  function openInviteConfirm(action) {
    var row = adminSelection();
    if (!row || adminBusy || !P.isAdmin()) return;
    if (inviteConfirmation && inviteConfirmation.action === action) return closeInviteConfirm();
    inviteConfirmation = { action: action, id: row.id, linkedAt: row.linkedAt };
    $('account-admin-confirm-text').textContent = action === 'revoke' ?
      'Revoke the pending invite for ' + row.name + '?' :
      'Unlink ' + row.name + ' from their account? Their games and Elo (ranking) stay unchanged.';
    $('account-admin-confirm').textContent = action === 'revoke' ? 'Confirm revoke' : 'Confirm unlink';
    $('account-admin-revoke').setAttribute('aria-expanded', String(action === 'revoke'));
    $('account-admin-unlink').setAttribute('aria-expanded', String(action === 'unlink'));
    toggleInline($('account-admin-confirmation'), true);
  }
  ['revoke', 'unlink'].forEach(function (action) {
    var button = $('account-admin-' + action);
    button.setAttribute('aria-expanded', 'false');
    button.setAttribute('aria-controls', 'account-admin-confirmation');
    button.onclick = function () { openInviteConfirm(action); };
  });
  $('account-admin-confirm').onclick = function () {
    var row = adminSelection(), pending = inviteConfirmation;
    if (!pending || !row || row.id !== pending.id ||
      (pending.action === 'revoke' ? row.status !== 'pending' : row.status !== 'linked')) return closeInviteConfirm();
    if (pending.action === 'unlink' && pending.linkedAt !== row.linkedAt) {
      closeInviteConfirm();
      status('account-admin-status', 'The account link changed. Review the player and confirm again.', true);
      return loadAdmin();
    }
    adminAction(pending.action, pending.linkedAt);
  };
  $('account-admin-cancel').onclick = closeInviteConfirm;
  $('account-admin-confirmation').addEventListener('keydown', function (event) {
    if (event.key === 'Escape') { event.preventDefault(); closeInviteConfirm(); }
  });
  $('account-admin-copy').addEventListener('click', function () {
    var el = $('account-admin-url');
    function select() { el.focus(); el.select(); status('account-admin-status', 'Copy the selected link and share it privately.'); }
    if (!navigator.clipboard) return select();
    navigator.clipboard.writeText(el.value).then(function () {
      status('account-admin-status', 'Invite link copied. Share it privately.');
    }).catch(select);
  });

  window.PB.accounts = { renderStats: renderStats, refreshAdmin: refreshAdmin, checkWelcome: checkWelcome };
  window.addEventListener('hashchange', function () {
    closePresetVariants(false, true);
    route();
    if (location.hash === '#more') refreshAdmin(true);
  });
  setInterval(function () {
    if (!document.hidden && !$('view-more').hidden) refreshAdmin();
  }, 30000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) refresh(); });
  readInvite();
  if (/^#account-error(?:=|$)/.test(location.hash)) route();
  else refresh();
})();
