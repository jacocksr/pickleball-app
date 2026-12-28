# DINK Teams player accounts

Player sign-in is optional. It does not make the public roster or stats private,
automatically grant admin rights, or move the device's lineup and edit permissions to an account.
A verified account links to an existing or new player ID, so no games or Elo need to be migrated.

## Registration and roster ownership

Administrators can choose **Instant claims** (the default) or **Approval code**
under Menu → More → Administrator → Player registration. Instant claims allow a verified,
unlinked account to select its own unclaimed roster name and explicitly confirm
the link immediately. Approval code preserves the original private eight-character
request/approval workflow. A pending request is not automatically linked when the
mode changes; it can be canceled and resubmitted. An active invitation, a linked
player, or a linked account cannot be claimed again. New roster players continue
to create unique fresh profiles without administrator approval. Recent registrations
appear in the administrator card; they do not expose email or claim codes.

Allow self-service sign-up in hosted AuthKit. A verified session can access
one player profile. Open the Profile dock tab to sign up, request an existing
roster name, create a profile, sign out, or view your own stats. After verifying email,
choose **I've played before** to request an existing roster name, or **I'm a new player**
to create a new, immediately linked roster record with no game history.
In **Approval code** mode only, share the displayed request reference and eight-character private claim code
with the administrator in person or through a known private contact. Under
Menu → More → Administrator → Player approvals, the admin verifies the player's
identity independently, opens Verify and approve, and enters the code.
The code appears in Profile. It is bound to the exact pending request and its verified WorkOS account;
it is visible only to that requester and becomes invalid when the request is
approved, canceled, or declined. This verifies control of the requesting
account, not ownership of the roster name by itself. The administrator still
needs to recognize the player or use a contact they already trust. Existing
pending requests automatically get codes, without another D1 migration.

Players can cancel or check status directly from Profile. A signed-in player sees their own verified
email in the Player Account heading; it is retrieved from WorkOS, not stored as
plaintext in D1 or included in public stats. Declining removes the request and
allows a fresh request. Successful links close competing requests automatically.

After linking, Profile shows the linked player's complete pickup and tournament
statistics and the existing Elo report. Edit profile allows the linked account
to change its own unique display name (1–20 characters) without changing the
player ID, game results or rating. The server derives the target from the
authenticated session. Guest name corrections are limited to unclaimed players;
administrators can still correct any name. The shared roster remains under
Menu → More → Players, and existing #players, #account, #my-stats and invite links work.
Profile appearance adds preset avatars, name fonts and accent colors, plus an
optional 256px JPEG thumbnail or animated GIF (center-cropped, adaptively compressed,
20-second maximum loop; 80,000-character existing storage limit). Uploads are cropped and re-encoded in the browser
before submission; original files and metadata are not stored. The selected avatar, name font and accent are public player-card preferences;
uploaded photos are private by default and never included in the roster payload.
A linked owner can explicitly enable “Show my photo on player cards” to share
a resized thumbnail publicly through a separate image route. GIFs play in the profile
and shared cards, with a first-frame-only version for reduced-motion preferences. Turning sharing off
or unlinking the account removes public access; changing photos resets consent.
Use Delete photo → Delete now in the personal photo card to remove the saved
image immediately from both the account and shared player cards without saving
other draft edits. Discard photo clears an unsaved replacement instead.
The name and appearance save together; another account cannot inherit a previous
owner’s uploaded photo or sharing permission if it later claims the same roster ID. The worker creates the additive
profile-style table idempotently on startup; the equivalent SQL migration
[0005_player_profile_styles.sql](../migrations/0005_player_profile_styles.sql)
can also be applied explicitly.
[0006_player_profile_style_options.sql](../migrations/0006_player_profile_style_options.sql)
adds the Garnet palette and support for bundled image avatars. Existing styles
and uploaded photos remain readable from v1 until the owner's next save; that
save writes the v2 preference and retires only the redundant v1 row in one
transaction, with no roster or result changes.
[0007_player_profile_photo_sharing.sql](../migrations/0007_player_profile_photo_sharing.sql)
adds a separate opt-in consent table; existing uploads remain private.
[0012_profile_accent_colors.sql](../migrations/0012_profile_accent_colors.sql)
adds five additional accent choices (Teal, Indigo, Orange, Lime, and Rose)
to the seven original choices. The Worker creates the one small additive table
idempotently; it can also be applied explicitly before deploying. Extended
accents are stored beside the existing v2 style in the same guarded update;
v2 retains a compatible color for older builds. No existing style or photo rows
are rewritten during migration. All twelve accents use theme-specific readable
name colors; Garnet retains the Gamecock #73000A swatch and avatar background
with lighter garnet-tinted text in dark mode.


### Animated photo codec maintenance

The browser loads the locally bundled GIF codecs only when a GIF is selected.
Original user files are never transmitted. To rebuild the pinned codec bundle,
install `gifuct-js@2.1.2`, `js-binary-schema-parser@2.0.3`, `gifenc@1.0.3` and
`esbuild` in a temporary directory and run esbuild on
`scripts/avatar-gif-codecs.js` with `--bundle --platform=browser --format=esm
--minify --outfile=public/vendor/avatar-gif-codecs.js` (with NODE_PATH pointing
to that directory's node_modules). License notices are in
`public/vendor/avatar-gif-codecs-LICENSE.txt`. No new D1 migration is required.

## Player-account administrators

The original Cloudflare administrator password remains the role-grant authority.
In the preview, sign into your verified linked player account and then sign in
with the existing administrator password in Menu → More. Under **Administrator accounts**,
select your own linked player (preselected when available), choose **Grant
administrator access** and confirm. Exit password mode to verify that the player
account now has administrator tools independently. No player is promoted solely
by their name, email, or claiming a roster player. A grant is tied to the exact
WorkOS account and active player link, checked server-side on every protected
request. The grant confirmation is bound to the current link; if the linked account changes while the confirmation is open, refresh and confirm again. Password administrators can revoke grants; unlinking or deleting a
player removes their grant, and expired or signed-out sessions lose access.
Account administrators can manage registration, approvals, games, errors, ratings,
tournaments and feedback, but only the password administrator can grant/revoke
roles or remove an administrator's player link.


### Add built-in WebP avatars

Upload square 256–384px WebP images to `public/images/avatars/`, using lowercase
hyphenated filenames, e.g. `club-mascot.webp`. Add a record to
`public/images/avatars/catalog.json`:

```json
[{"id":"club-mascot","label":"Club mascot"}]
```

The ID must match the filename stem exactly. The browser and server use this
curated catalog (no remote links). The gallery stays hidden when empty;
a preset selection stores only its ID, not a separate copy of the image.
Preset art is visible in shared player cards. Illustrated picker tiles show
one portrait per character. Press a paired character to expand its Still and
Animated options inline, with the animated option playing immediately. Only
the open comparison loads its animation; closing it stops the gallery preview.
The chosen style appears in the large live preview and on shared cards after saving. Animated WebP is preferred over
GIF for file size and image quality. Use `club-mascot.webp` for the looping
animation and `club-mascot-still.webp` for a static first frame, with catalog
entry `{"id":"club-mascot","label":"Club mascot","animated":true}`.
For GIF use `club-mascot.gif`, the same still WebP, and include
`"format":"gif","animated":true`. Give the poster its own still entry
(e.g. `{"id":"club-mascot-still","label":"Club mascot"}`) to offer both styles
without a second gallery tile. IDs sharing the base stem (optional
`-animated`, `-still` or `-animated-still` suffix) and label are grouped;
retain existing IDs when adding variants. The still image is selected automatically for
Reduce Motion. Target 256–384px square, 1–3 seconds per seamless cycle, and
ideally less than 200 KB per animation. Avoid flashing/strobing content.

An active invitation reserves the player until revoked or expired. Players
with no existing record can create a unique public name (1–20 characters).
Test creation and approval with separate staging accounts. Check that
a duplicate name cannot inherit stats and that a wrong or previously canceled claim code cannot approve.

A verified linked player sees an administrator welcome when their account has an
unacknowledged grant. Active sessions check during normal data refreshes and on a
lightweight 30-second poll; password-only sessions do not receive the welcome.
The same illustrated permissions guide is permanently available from Menu → More
→ Administrator. Closing the dialog or opening the tools acknowledges that exact
grant across devices via an idempotent audit receipt (no additional migration).
A later revoke/regrant is a new grant, and a dismissal never acknowledges a
replacement role or another account. If the acknowledgement request fails, a local
receipt prevents a repeat on that device and retries when connectivity returns.


## Preview setup for the owner

1. Open the [WorkOS dashboard](https://dashboard.workos.com/), select **Staging**,
   and enable [Magic Auth](https://workos.com/docs/authkit/magic-auth). Use the
   hosted AuthKit sign-in page and its default email delivery for the pilot.
   Leave Google and other optional methods off for the first test.
2. Under **Redirects**, allow the sign-in callback
   `https://dt-update-dink-teams.jacocksr.workers.dev/api/account/callback`.
   Set the sign-out redirect to `https://dt-update-dink-teams.jacocksr.workers.dev/`.
   Match the URLs exactly. The callback is already set in `previews.vars`.
3. In **Cloudflare → D1**, open the **preview** database bound to `dt-update`.
   Its ID in `wrangler.jsonc` starts with `c4dff9eb`, not the production
   database ID. In that database's console, apply
   [0003_player_accounts.sql](../migrations/0003_player_accounts.sql) then
   [0004_player_requests.sql](../migrations/0004_player_requests.sql) and
   [0005_player_profile_styles.sql](../migrations/0005_player_profile_styles.sql) and
   [0006_player_profile_style_options.sql](../migrations/0006_player_profile_style_options.sql) and
   [0007_player_profile_photo_sharing.sql](../migrations/0007_player_profile_photo_sharing.sql) and
   [0008_player_registration_admins.sql](../migrations/0008_player_registration_admins.sql) before
   enabling the new routes. All six are safe to reapply. Do not replay the
   older migrations if their changes were applied by hand.
4. Use the WorkOS **Staging** Client ID (`client_…`) and API key (`sk_test_…`)
   for this preview only, via the
   [Cloudflare preview secret commands](https://developers.cloudflare.com/workers/previews/configuration/#secrets).
   From the repo, while signed into Wrangler:

   ```sh
   npx wrangler preview secret put WORKOS_CLIENT_ID --name dt-update
   npx wrangler preview secret put WORKOS_API_KEY --name dt-update
   ```

   Enter each value at the prompt. Never paste the API key into GitHub or chat.
   If Wrangler has not created the named preview yet, first let the connected
   branch build finish. Leave the production Worker configuration alone.
5. Open the [preview](https://dt-update-dink-teams.jacocksr.workers.dev/#profile) in a separate browser profile.
   Sign up or sign in with email and verify the WorkOS code. Test both choices:
   - **I've played before**: with Instant claims enabled, confirm an unclaimed test roster name and verify the immediate link, stats and Elo. Switch to Approval code and repeat with another account. In Menu → More → Administrator → Player approvals, verify the player independently and enter their private claim code. Check pickup, tournament and Elo against their existing record.
   - **I'm a new player**: enter a unique name, create the player, and verify that the new linked profile has no game history and appears in the shared roster. The new player is not automatically added to today's lineup. Duplicate names must not create another record.
   - Separately test the older invite-link flow: Menu → More → Administrator → Link player accounts, choose a known test player and verified email, and open the private link in the intended account.
6. Test on iPhone Safari and desktop and check delivery to iCloud, Outlook and
   Gmail before inviting the group. WorkOS's shared sender is best-effort.
   Use a fresh private tab for a wrong-email test; it must not claim the player.

Invites expire after 48 hours, work once, and require the intended verified
email. Creating a replacement automatically invalidates the old invite.
Administrators can revoke pending invites or unlink accounts without altering
results. DINK keeps an independent seven-day app session and clears it on
sign-out; changes in the WorkOS admin dashboard do not immediately end an
existing DINK session. An administrator can remove a player's app link immediately.

Production activation is separate: use the production WorkOS environment,
the production callback and sign-out URLs, the six production D1 account migrations (0003–0008, verify which are already applied), and
production Worker bindings. Do not reuse staging IDs or secrets there.

## WorkOS management in Codex

The repo contains the project-only WorkOS MCP endpoint in `.codex/config.toml`.
It contains no credentials and only loads from a trusted checkout. WorkOS MCP is
separate from player OAuth and does not configure the Worker API secret.

From your trusted checkout in your normal host terminal:

```sh
codex mcp get workos
codex mcp login workos
codex mcp list
```

Approve the OAuth prompt using the WorkOS dashboard owner account, then restart
Codex to load the connection. Keep the browser consent and credentials on that
computer. See the [WorkOS MCP setup guide](https://workos.com/docs/mcp).

## Regression checks before release

Run the built-in Node 24 test suite with `node --test tests/*.test.cjs`.
The suite checks the account handshake, access boundaries, migration compatibility,
profile validation, ratings, pickup rotation, and tournament behavior.

For the optional browser smoke test, install Playwright Core without modifying
the app's dependencies and install the two browser engines:

```sh
npm install --no-save --no-package-lock playwright-core
npx playwright-core install chromium webkit
node tests/profile-browser-smoke.cjs
node tests/profile-browser-smoke.cjs --webkit
```

The browser smoke test uses the actual Worker with a disposable SQLite-backed D1
fixture and synthetic WorkOS users. It exercises guest and linked views, both
registration modes, duplicate names, account invitations, avatar styles,
photo consent and deletion, role grants and revocation, pickup and tournament
views, and narrow layouts. It never sends writes or email to real accounts.
Set `DINK_SMOKE_SCREENSHOTS` to a local existing directory to capture a few
fixture screenshots. Native iPhone sign-in and email delivery still require a
real staging check. A passing local run is not authorization to migrate the
production database or activate production WorkOS.
