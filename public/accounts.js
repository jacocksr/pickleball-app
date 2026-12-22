(function () {
  'use strict';
  var P = window.PB.store;
  var pendingKey = 'dink-pending-player-invite';
  var invite = '', data = null, verified = null, revision = 0, statsPlayer = null, accountBusy = false;
  var adminRows = [], adminRevision = 0, adminBusy = false, adminLastLoad = 0, reviewSignature = null, reviewLoadError = false;
  function $(id) { return document.getElementById(id); }
  function show(id, value) { $(id).hidden = !value; }
  function status(id, message, error) {
    var el = $(id);
    el.textContent = message;
    el.classList.toggle('error', !!error);
    el.hidden = !message;
  }
  function readInvite() {
    var match = /^#claim=([a-f0-9]{64})$/.exec(location.hash);
    if (match) {
      invite = match[1];
      try { sessionStorage.setItem(pendingKey, invite); } catch (e) {}
      history.replaceState(null, '', '#account');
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
    if ($('more-my-stats').hidden) return;
    var p = data && data.player;
    if (!p) {
      statsPlayer = null;
      $('account-stats-detail').textContent = '';
      show('account-stats-detail', false);
      $('account-stats-loading').textContent = !data ? 'Checking your player account…' :
        data.unavailable ? 'Could not check your account. Try refreshing.' :
        data.signedIn ? 'Link a roster player before opening My Stats.' : 'Sign in and link your player to see My Stats.';
      show('account-stats-loading', true);
      return;
    }
    var focused = document.activeElement;
    if (statsPlayer === p.id && $('account-stats-detail').contains(focused)) return;
    var ok = window.PB.renderAccountStats(p.id);
    if (ok) statsPlayer = p.id;
    show('account-stats-detail', ok);
    show('account-stats-loading', !ok);
    if (!ok) $('account-stats-loading').textContent = 'Waiting for the shared stats…';
  }
  function render() {
    var enabled = data && data.enabled, signed = enabled && data.signedIn, player = signed && data.player;
    show('account-card', enabled || (location.hash.indexOf('#account') === 0 && data));
    $('account-email').textContent = signed && data.email ? ': ' + data.email : '';
    show('account-sign-in', enabled && !signed);
    show('account-sign-out', signed);
    var choosing = signed && !player && !invite;
    show('profile-options', choosing && !data.pending);
    show('profile-pending', choosing && data.pending);
    var select = $('profile-player'), prev = select.value;
    select.replaceChildren(new Option('Choose your name', ''));
    if (choosing && !data.pending) {
      data.roster.forEach(function (p) { select.add(new Option(p.name, p.id)); });
      select.value = prev;
      show('profile-request', data.roster.length > 0);
    }
    show('account-open-stats', player);
    show('account-stats-link', player);
    $('account-description').textContent = !enabled ?
      (data && data.unavailable ? 'Could not check your account. Try refreshing.' : 'Player sign-in is not available here yet.') :
      player ? 'Linked as ' + player.name + '. Your existing record and Elo follow you.' :
      signed && invite ? 'Review your invitation below.' :
      signed && data.pending ? 'Awaiting approval for ' + (data.pending.name || 'an unavailable player') + '. Give your administrator request ' + data.pending.id.slice(0, 8) + ' and confirm your sign-in email privately.' :
      signed ? 'Request your existing player record or create a new profile.' :
      invite ? 'Sign in with the email your invite was sent to, then confirm your player.' :
      'Create an account or sign in to access your stats from any device.';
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
      data = result;
      render();
      if (!$('more-home').hidden && !$('view-more').hidden) readClaim();
    }).catch(function () {
      if (request !== revision) return;
      data = { unavailable: true };
      render();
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
      history.replaceState(null, '', '#account');
      status('account-status', Object.hasOwn(reasons, reason) ?
        reasons[reason] + ' Try again, or share this reference with an administrator: ' + reason + '.' :
        'Sign-in didn’t finish. Try again.', true);
    }
    if (location.hash === '#account' || location.hash === '#my-stats' || location.hash === '#more' || location.hash === '#stats') {
      render();
      refresh();
    }
  }
  function setBusy(value) {
    accountBusy = value;
    $('account-confirm').disabled = value;
    $('account-dismiss').disabled = value;
    $('account-sign-out').disabled = value;
  }
  $('account-dismiss').addEventListener('click', function () { clearInvite(); render(); status('account-status', 'Invite closed. You can reopen the original link.'); $('account-title').focus(); });
  $('account-confirm').addEventListener('click', function () {
    if (accountBusy || !verified || !invite) return;
    setBusy(true);
    ++revision;
    P.accountClaim(invite, true).then(function (r) {
      data.player = r.player;
      clearInvite();
      status('account-status', 'Player linked. Your existing stats are ready.');
      render();
      $('account-open-stats').focus();
    }).catch(function (err) { status('account-status', err.message, true); }).finally(function () { setBusy(false); });
  });
  $('account-sign-out').addEventListener('click', function () {
    if (accountBusy) return;
    setBusy(true);
    ++revision;
    P.accountSignOut().then(function (r) {
      clearInvite();
      data = { enabled: true, signedIn: false };
      render();
      location.assign(r.next);
    }).catch(function (err) {
      status('account-status', err.message, true);
    }).finally(function () { setBusy(false); });
  });

  function profileAction(payload) {
    if (accountBusy) return;
    setBusy(true);
    ++revision;
    status('account-status', '');
    P.accountProfile(payload).then(function (result) {
      if (result.player) {
        $('profile-name').value = '';
        status('account-status', 'Profile created.');
        P.refresh().catch(function () { status('account-status', 'Refresh to load the new roster.'); });
      }
    }).catch(function (err) {
      status('account-status', err.message, true);
    }).finally(function () { setBusy(false); refresh(); refreshAdmin(true); });
  }
  $('profile-request').onsubmit = function (event) {
    event.preventDefault();
    profileAction({ action: 'request', playerId: Number($('profile-player').value) });
  };
  $('profile-create').onsubmit = function (event) {
    event.preventDefault();
    profileAction({ action: 'create', name: $('profile-name').value });
  };
  $('profile-cancel').onclick = function () { profileAction({ action: 'cancel', id: data.pending.id }); };
  $('profile-refresh').onclick = refresh;

  function reviewRequests(requests) {
    var panel = $('profile-review');
    var signature = JSON.stringify(requests);
    var count = $('profile-review-count');
    count.textContent = String(requests.length);
    show('profile-review-count', requests.length > 0);
    $('profile-review-state').textContent = requests.length ?
      'Verify the player and their sign-in email before approving a request.' : 'No pending player requests.';
    if (reviewSignature === signature) return;
    reviewSignature = signature;
    panel.replaceChildren();
    requests.forEach(function (request) {
      var box = document.createElement('div');
      box.className = 'account-review-row';
      var label = document.createElement('strong');
      label.textContent = request.name;
      var detail = document.createElement('p');
      detail.className = 'muted hint';
      detail.textContent = 'Request ' + request.id.slice(0, 8) + ' · ' + new Date(request.created_at).toLocaleString();
      box.append(label, detail);
      var actions = document.createElement('div');
      actions.className = 'row';
      ['approve', 'deny'].forEach(function (action) {
        var button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn small ' + (action === 'approve' ? 'primary' : 'danger');
        button.textContent = action === 'approve' ? 'Verify and approve' : 'Decline';
        button.onclick = function () {
          if (adminBusy || !P.isAdmin()) return;
          var addr;
          if (action === 'approve') {
            addr = prompt('Confirm the identity of ' + request.name + ' independently. Enter their known sign-in email to approve this link.');
            if (!addr) return;
          } else if (!confirm('Decline this request for ' + request.name + '?')) return;
          adminBusy = true;
          ++adminRevision;
          Array.prototype.forEach.call(panel.querySelectorAll('button'), function (b) { b.disabled = true; });
          reviewLoadError = false;
          status('profile-review-status', '');
          P.accountAdmin({ action: action, email: addr, requestId: request.id, playerId: request.playerId }).then(function () {
            if (!P.isAdmin()) return;
            status('profile-review-status', action === 'approve' ? 'Player linked.' : 'Request declined.');
            refresh();
            return loadAdmin();
          }).catch(function (err) {
            if (P.isAdmin()) status('profile-review-status', err.message, true);
          }).finally(function () {
            adminBusy = false;
            $('profile-review-refresh').disabled = false;
            Array.prototype.forEach.call(panel.querySelectorAll('button'), function (b) { b.disabled = false; });
          });
        };
        actions.append(button);
      });
      box.append(actions);
      panel.append(box);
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
    show('account-admin-unlink', row && row.status === 'linked');
    return row;
  }
  function loadAdmin() {
    var request = ++adminRevision;
    adminLastLoad = Date.now();
    $('profile-review-refresh').disabled = true;
    return P.accountAdmin().then(function (result) {
      if (request !== adminRevision || !P.isAdmin()) return;
      reviewRequests(result.requests || []);
      if (reviewLoadError) status('profile-review-status', '');
      reviewLoadError = false;
      if (JSON.stringify(adminRows) !== JSON.stringify(result.players)) {
        adminRows = result.players;
        var select = $('account-admin-player'), prev = select.value;
        select.replaceChildren(new Option('Choose a player', ''));
        adminRows.forEach(function (p) {
          select.add(new Option(p.name + (p.status === 'linked' ? ' · Linked' : p.status === 'pending' ? ' · Invite pending' : ''), p.id));
        });
        select.value = prev;
        adminSelection();
      }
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
      var first = panel.hidden;
      panel.hidden = false;
      if (!adminBusy && (first || force || Date.now() - adminLastLoad >= 30000)) loadAdmin();
      return;
    }
    if (panel.hidden) return;
    panel.hidden = true;
    ++adminRevision;
    adminLastLoad = 0;
    $('account-invites').open = false;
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
    else { clearShare(); $('account-admin-email').value = ''; status('account-admin-status', ''); }
  });
  $('account-admin-player').addEventListener('change', function () {
    clearShare();
    $('account-admin-email').value = '';
    status('account-admin-status', '');
    adminSelection();
  });
  function adminAction(action) {
    var row = adminSelection();
    if (adminBusy || !row || !P.isAdmin()) return;
    var addr = $('account-admin-email').value;
    var buttons = ['account-admin-create', 'account-admin-revoke', 'account-admin-unlink'];
    adminBusy = true;
    buttons.forEach(function (id) { $(id).disabled = true; });
    $('account-admin-player').disabled = true;
    clearShare();
    status('account-admin-status', '');
    return P.accountAdmin({ action: action, playerId: row.id, email: action === 'invite' ? addr : undefined }).then(function (r) {
      if (!P.isAdmin() || !$('account-invites').open) return;
      $('account-admin-player').disabled = false;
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
    }).finally(function () {
      adminBusy = false;
      buttons.forEach(function (id) { $(id).disabled = false; });
      $('account-admin-player').disabled = false;
    });
  }
  $('account-admin-form').addEventListener('submit', function (e) {
    e.preventDefault();
    if (!$('account-admin-invite').hidden) adminAction('invite');
  });
  $('account-admin-revoke').addEventListener('click', function () {
    if (confirm('Revoke this player’s pending invite?')) adminAction('revoke');
  });
  $('account-admin-unlink').addEventListener('click', function () {
    if (confirm('Unlink this account? The player’s games and Elo will stay as they are.')) adminAction('unlink');
  });
  $('account-admin-copy').addEventListener('click', function () {
    var el = $('account-admin-url');
    function select() { el.focus(); el.select(); status('account-admin-status', 'Copy the selected link and share it privately.'); }
    if (!navigator.clipboard) return select();
    navigator.clipboard.writeText(el.value).then(function () {
      status('account-admin-status', 'Invite link copied. Share it privately.');
    }).catch(select);
  });

  window.PB.accounts = { renderStats: renderStats, refreshAdmin: refreshAdmin };
  window.addEventListener('hashchange', function () {
    route();
    if (location.hash === '#more' || location.hash === '#account') refreshAdmin(true);
  });
  setInterval(function () {
    if (!document.hidden && !$('view-more').hidden && !$('more-home').hidden) refreshAdmin();
  }, 30000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) refresh(); });
  readInvite();
  if (/^#account-error(?:=|$)/.test(location.hash)) route();
  else refresh();
})();
