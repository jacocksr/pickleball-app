# DINK Teams socials — Phase 1

Game reactions, post-game comments and comment reactions share one thread across the Feed (pickup
match history) and the Recent games sections of player Stats and My Profile.
The Feed replaces More on the dock; Menu → More retains app utilities.
Legacy #history links work. No milestones, general posts, notifications, or
ranking changes are included in this phase.

- Guests can read reactions, authors and comments. Only signed-in, linked
  players can add a reaction or comment. One active reaction per account per
  game; tapping the same reaction again removes it. The five themed choices
  remain, and the + picker accepts one standard Unicode emoji, including skin
  tones, flags and joined emoji. Custom reactions group by emoji and appear
  alongside the original reaction counts. Each comment has the same five
  choices, custom picker, counts, and reactor list. Comment reactions are
  independent of match reactions and other comments; a player may react once
  to each comment, change it, or tap it again to remove it. The custom entry
  placeholder fades away on focus and returns on blur (instant with Reduce
  Motion). Matches and comments show a compact reaction summary by default:
  up to three active reaction types, the total count, and an ellipsis. Tap to
  reveal the themed choices, additional emoji, and custom input. When reactions
  exist, a separate See who reacted pill beside the summary opens the reactor
  list directly.
  The reactor list stays open when the picker opens or a reaction changes.
  The picker stays open after saving so users can change or remove a reaction,
  and closes with Hide picker, the summary pill or Escape. The twelve additional
  quick picks have named taglines shown in the picker selection and reactor list.
  The reactor list closes on demand or when the last reaction is removed.
  Tapping a new or changed reaction immediately launches 5–10 same-size emoji
  particles, using the Easter egg collision and bounce mechanics. The floor
  releases after 1.7 seconds; particles fall out of view without blocking taps.
  Counts remain server-confirmed; unsuccessful writes cancel the burst. Neither
  removing a reaction nor Reduced Motion triggers the effect.
  Mobile touch-action manipulation disables double-tap zoom while preserving
  normal scrolling and pinch-to-zoom.
- Empty comment threads invite friendly pickleball banter with 25 shuffled
  messages. Each match gets a stable invitation per page session; the prompts
  cycle without repeats until the deck is exhausted and disappear when comments
  are present.
- The Feed displays winning and losing teams in compact score rows. Match
  actions are behind an inline three-dot button visible only to authorized
  editors; score, switch winner, deletion confirmation, and Elo controls
  remain available. While a score saves, conflicting match actions are disabled.
  Comment edit/delete or moderator removal also live inside
  a small actions disclosure.
- Players can edit/delete their own comments. Both password administrators and
  currently delegated account administrators may remove inappropriate comments
  but cannot edit another player's words. Removal is confirmed inline.
- Comments are plain text (1–500 characters, up to 20 new comments per account
  per hour). A client-generated ID makes retries safe. Recent comments load in
  pages of 30; older comments can be loaded explicitly and reacted to without
  losing the loaded page. Match reactions, reactor-list refreshes, reopening and
  periodic refreshes also retain the loaded range. The client re-reads older
  pages so edits and removals are reflected without reviving stale comments.
  Comment counts are exact; up to 50 recent reactors
  per comment appear in the names list. Deleted comments cannot be reacted to.
- Author identity is bound to the account's roster link, not merely a display
  name. After a link is removed the old content is labeled Former player, and
  the replacement owner cannot edit it. Shared avatars follow the existing
  roster privacy rules; private photos and WorkOS IDs never enter social reads.
- Pickup threads reference immutable game IDs. Tournament threads incorporate
  the played match's timestamp and participant IDs in addition to the bracket
  slot. Score corrections retain threads; reassigning a slot starts a different
  thread. Removed games and tournaments are not accessible via social endpoints.
- All social writes are isolated from game scores, player records and Elo.

## Database and rollout

Migration `0009_social.sql` adds `social_posts`, `social_comments`,
`social_reactions` and their indexes. It is idempotent and does not modify
existing rows or account settings. Migration `0010_custom_reactions.sql`
adds the custom emoji table and indexes without rebuilding the original
reaction table; a guarded batch keeps one reaction per account and game.
Migration `0011_comment_reactions.sql` adds an independent table keyed by
comment and account, supporting themed and custom emoji. All are additive.
The Worker uses the same CREATE IF NOT
EXISTS bootstrap for these tables as the existing app schema, so preview
databases can initialize automatically on the first API request. For production,
apply the additive migration in the correct D1 environment as part of the
approved release process (after backing up the database); do not replay prior
manual migrations. No additional secrets or WorkOS changes are required.

Future Feed content can reuse `social_posts.target_type` / `target_key` and
the same comment/reaction tables for milestones, tournament victories, or
other content. Phase 1 only accepts the game target type. Post rows are created
only on interaction, not for every historical game.

## Verify

`node --test tests/*.test.cjs` exercises the Worker against disposable SQLite.
The compact Feed regression is `node tests/profile-browser-smoke.cjs --quiet-only`. The focused social browser suite is
`node tests/profile-browser-smoke.cjs --social-only` (use `--webkit` for
WebKit). It uses synthetic player sessions and no live accounts or databases.
Before announcing the feature on main, verify with two real linked accounts on
the production site and check Feed match history, Stats and Elo behaviors.
