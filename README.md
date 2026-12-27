# DINK TEAMS

A phone-friendly website for pickleball groups. It sorts the players who showed up into doubles and singles matches, logs who won, and keeps win/loss stats that everyone in the group shares. It needs at least 3 players and has no upper limit.

Live site: https://dink-teams.jacocksr.workers.dev/

It runs on a Cloudflare Worker with a D1 (SQLite) database. The website is plain HTML, CSS and JavaScript with no build step and no framework.

## Tabs

| Tab | What it does |
|---|---|
| Profile | Sign in, link or create your player, customize your avatar and view personal stats. |
| Stats | Win / Loss Stats from every logged game. Filter by doubles or singles. |
| Play (center, default) | Add today's players, set how many courts are free, shuffle teams, swap players by hand, tap the winning side. |
| League (trophy) | View shared doubles Elo standings or open Tournament. |
| Feed | Pickup match history, scores, errors, reactions and comments. Old #history links still work. |

Each match in the Feed has its own card with inline reactions, reactor names, comments and eligible match actions. Cards grow and shrink with their disclosures without changing the match result.

Open the gear (Menu) → **More** for the shared Players roster, feedback, backups, administrator tools, device reset and About.

See [Player account setup](docs/player-accounts.md) to enable the optional WorkOS pilot on the separate preview database.

## Match rules

- Groups of 4 play doubles (2 vs 2).
- 2 left over play singles.
- 1 left over waits.
- 3 players: 1 singles match, 1 waiting.

### 2 vs 1 option

With 3, 7, 11... players (any count that leaves 3 over after the doubles matches), a switch on the Play tab, **Play 2 vs 1 so no one waits**, turns the singles match and the waiting player into one match of 2 vs 1, so everyone plays. It is off by default and only appears when it would change the plan. When courts are limited it needs one more court than the doubles matches use. Who plays alone is random.

2 vs 1 matches are for fun. They have no winner buttons and are not saved to stats, because the server only accepts 1 v 1 and 2 v 2 games. If you flip the switch while a shuffle is on screen, it takes effect on the next **Re-deal teams**.

### Courts and waiting

- The **Courts available** stepper is No limit, or 1 to 12. A shuffle makes at most one match per court. Everyone else goes on a waiting list in queue order, and match cards show court numbers.
- Who plays first: the longest wait in a row, then the most waits today, then place in line, then luck.
- Before a result is logged, the main button is **Re-deal teams**, which plans the round again from the counts before it. After a result is logged it becomes **Next round**. Use the small **Next round** button if you played without logging scores.
- Singles turns go to players who have played the fewest singles games in today's lineup. The shuffle remembers actual partners and opponents for the entire local play session, including manual swaps, singles and 2 vs 1. It favors new pairings, then the least-used pairings and avoids recent repeats where possible. Some repeats are unavoidable with small groups or court limits. Re-dealing an unplayed lineup does not consume turns or pairings; choose **Next round** after playing without scores (even if attendance changes).
- **Elo-balanced shuffle** is optional and off by default. It uses fresh League doubles Elo (ranking) to minimize differences between team averages while still encouraging varied opponents and partners; players without eligible games start at 1,000. Singles and waiting priorities still apply. Rankings are not changed and games are not automatically rated. If live rankings cannot be loaded, retry or switch back to variety-first shuffle.
- **Log a result**: tap the winning team. The losing-score picker opens underneath the existing matchup, with no repeated team cards. Pick 0–9 for an 11-point win or **10+** for a win-by-two finish. Saving folds the picker back to the final score; **Skip** keeps the win unscored. Use **Edit score** or **Add score** to revisit it, or tap the winning team again to undo the result.
- **Edit teams**: tap one player, then another, to swap them. A waiting player can swap onto a court. Swaps are blocked once that match has a result.
- **Clear today** empties today's lineup, the partner/opponent rotation and waiting counts, and the shuffle on screen. **Reset today's lineup** (Menu → More) does the same on this device.

## League standings

**League → Standings** shows each player’s Dink Teams doubles Elo, rated win/loss record, and expanded stats. Ratings start at 1,000 and use team-average Elo with a 24-point update factor; score margins do not change the update. Ratings are provisional until 10 games across three Eastern-time play dates and three different partners. Provisional ratings are visible but not ranked. Singles, unscored games, and tournaments are not rated.

In **Players**, **Stats**, or **League → Standings**, open a player and choose **View Elo report** for their current rating, rated record, peak, trend and game-by-game changes. Reports replay the current approved results, so a correction or removal appears the next time you open the report.

After signing in, an administrator can go to **Feed** and choose **Add to Elo** or **Remove from Elo** on an eligible result. The game counts once for all four players, and removing it from Elo keeps it in normal pickup stats. For several games at once, use **League → Standings → Manage rated games** to review and select results by date. Nothing is backfilled automatically. Once approved, only administrators can edit or remove a game as a pickup result. League recalculates from the approved games, so edits and removals are reflected without a second entry. The Worker creates the league approval table automatically; no SQL to run.

## Tournament mode

Tap **League** (the trophy in the dock), then **Tournament**. Add players from the roster or use today's lineup. Set any known doubles teams first, then **Shuffle solo players**. You can reshuffle without changing your manually paired teams. If one player is left, add a partner or remove that player from the tournament before starting.

Choose the number of courts and either **Round robin** or **Knockout bracket**. Round robin plays every matchup once; standings use wins, then point differential. For knockout, choose **Single elimination** or **Double elimination**. A double-elimination team moves to the second-chance bracket after its first loss; a second loss eliminates it. If the second-chance finalist beats the undefeated finalist, one deciding rematch follows. Knockout bracket spots are random, with first-round byes as needed, and teams advance automatically. In both formats, rounds that need more courts run in waves.

Tap the winning team and pick the losing score. For 0–9, the winner scores 11. Tap **10+** for a win-by-two finish (for example, 12–10 or 15–13). You can edit results. In a knockout, changing a winner clears any recorded later result that depends on that match, after confirmation.

Open **Bracket** during knockout play to follow the matchups, swipe between rounds, or tap a match to open scoring. Double elimination has separate Winners, Second chance, and Finals views. **Standings** shows team records and who is still in the running. **Redraw bracket** reshuffles the matchups before the first score without changing the teams or courts.

Anyone can run a bracket locally. Only a signed-in administrator can add or update shared tournament results. Tournaments started while signed in share scored games automatically. For a local-only tournament, sign in under **Menu → More** on the organizer’s device, then use **Share saved results**. The bracket survives reload and resumes at the next playable round, or the final round when scoring is done. If sharing fails, leave the bracket intact and use **Retry sharing**. **New tournament** clears the local bracket and warns about unshared changes; scores that already reached Stats stay there. The API limits new shared tournaments to 12 per hour across all devices. Existing tournaments can still receive score updates when that limit is reached.

In **Stats**, choose **Pickup**, **Tournament**, or **All**. Open the date control to pick one day or an inclusive date range in your device’s time zone. Choose **All time** to clear the period. **Quick report** summarizes the active filters, game and player counts, logged errors, and the players with the most wins. The separate Singles/Doubles filter still applies; tournament matches are doubles. Error counts come from the existing standalone error log and are not shown for tournament-only stats. Pickup match history is in Feed. Once a game is rated, only an administrator can edit or delete it. The app displays the latest 3,000 shared games per source; older D1 records are not deleted by that display limit.

Before deploying this version, apply [the tournament-results migration](migrations/0002_tournament_results.sql) to the D1 database that deployment uses. Existing entries in `games` are pickup games and do not need a backfill; tournament results use their own table. To apply the versioned migrations on the live database from a checkout, use `npx wrangler d1 migrations apply dink-teams-db --remote` after confirming any earlier migration has already been recorded. If the score columns were added manually and migration 0001 is not recorded, run only 0002 in the D1 console instead of re-running 0001. Use the preview database for preview testing.

### Administrator corrections

Sign in under **Menu → More**, then open **League → Tournament → Manage shared tournament results**. Correct a score or change the winner, remove or restore a single game, or remove or restore the entire tournament in one action. Whole-tournament removal hides its scores from shared Stats and blocks further sync until restored. Restoring a tournament retains score corrections and leaves individually removed games hidden. Changes are audited and do not change the organizer’s local bracket. To correct advancement, edit the active bracket’s score from **Games** on the organizer’s device. No additional manual SQL is needed after the tournament-results migration: the Worker creates the correction and visibility tables at startup. Set the Worker’s `ADMIN_PASSWORD` secret in any environment where administrators need to sign in and publish.

## Who can do what

| Action | Anyone | The device that logged the game | Administrator |
|---|---|---|---|
| View players, history, stats and League standings | Yes | Yes | Yes |
| Approve or remove games from League ratings | No | No | Yes |
| Add a player | Yes | Yes | Yes |
| Log a pickup game or run a local tournament | Yes | Yes | Yes |
| Publish or update shared tournament results | No | No | Yes, on the original tournament device |
| Correct, remove, or restore shared tournament results | No | No | Yes |
| Fix a typo in a player's name | Yes (small fixes only) | Yes | Any change |
| Ask for a player to be deleted | Yes | Yes | Not needed |
| Switch the winner or delete a game | No | Only its most recent unrated game, for 120 minutes | Any game |
| Delete a player, add a backup file | No | No | Yes |
| Read and close feedback reports | No | No | Yes |

A "small fix" for a name means changing the capital letters, finishing a name ("Al" to "Alex"), or correcting a few letters. A bigger change is turned down with a message to ask the administrator. A device can make 10 name changes per hour, and two players can never share a name.

Pickup game and roster changes are recorded in an audit table, and deleted pickup games and players are hidden, not erased. "Device" means a random token kept in the browser. Clearing browser data gives up that device's edit rights, and an administrator can still fix pickup results. Renaming a player also updates the name shown on past games, and stats follow the player's ID, so records are never split.

## Feedback

Anyone can send a bug report, idea or other note from Menu → More. The administrator gets an email alert and can mark each report done and delete it. A "Request delete" swipe in the Players roster uses the same system.

## What is shared and what stays on your device

- Shared: players, logged games, stats and feedback reports.
- On your device only: who is here today, the current shuffle, waiting counts, the court count, the 2 vs 1 and Elo-balanced shuffle settings, the theme and your edit token.
- If the server cannot be reached, the app shows the last copy it saved and tells you when saving is not possible.

## Project layout

- `public/`: the website
  - `index.html`, `styles.css`, `sync.css`, `site.webmanifest`, `images/`
  - `theme.js`: light, dark and auto theme
  - `store.js`: all data, the shuffle and waiting rules, and every call to the server
  - `app.js`: screens, tabs, the settings menu and the ball bounce
  - `roster.js`: swipe-to-delete, the Edit pill and name changes in the Players roster
  - `feedback.js`: the feedback form and the administrator inbox
  - `easter.js`: a hidden surprise. Part of the fun is finding it.
- `src/entry.js`: sends each request to the right file
- `src/worker.js`: the main API, the database setup and the file server
- `src/tickets.js`: feedback reports and email alerts
- `src/players.js`: player renames
- `wrangler.jsonc`: Cloudflare settings (worker name, D1 database, edit window)

## API

Everything lives under `/api/`. Anyone: `GET /api/data`, `POST /api/players`, `/api/games`, `/api/games/update`, `/api/games/delete`, `/api/players/rename`, `/api/tickets`. Administrator only: `/api/admin/login`, `/api/admin/import`, `/api/admin/player/delete`, `/api/admin/player/rename`, `GET /api/admin/audit` and the `/api/admin/tickets` routes. Every write must come from the site's own origin as JSON.

## Run it on your own computer

You need Node.js. No install step is needed beyond Wrangler.

1. Copy the project (see [CONTRIBUTING.md](CONTRIBUTING.md)).
2. Create a file named `.dev.vars` in the project folder with one line, for example `ADMIN_PASSWORD=pick-something-local`. This file is already ignored by Git. Never commit it.
3. Run `npx wrangler dev`. Wrangler uses a local copy of the database by default, so nothing you do here touches the real stats.
4. Open the address it prints. The tables are created on the first request.

Do not run `npx wrangler dev --remote` or `npx wrangler deploy`. Those talk to the real Cloudflare account and are for the owner only.

## Set up your own copy on Cloudflare (owner)

1. Create a D1 database named `dink-teams-db` and paste its ID into `wrangler.jsonc`. The ID names the database. It is not a password, and nobody can use it without the owner's Cloudflare login.
2. Add a secret named `ADMIN_PASSWORD` to the worker (Settings > Variables and Secrets). Use a long passphrase.
3. For email alerts, add `RESEND_API_KEY` and `ALERT_EMAIL` as secrets. `ALERT_FROM` is optional.
4. Put the image files in `public/images/`: `favicon.ico`, `favicon-16x16.png`, `favicon-32x32.png`, `apple-touch-icon.png`, `android-chrome-192x192.png`, `android-chrome-512x512.png` and `og-image.png` (1200 x 630, solid background).
5. Deploy (connect the repo in Cloudflare, or run `npx wrangler deploy`).
6. Sign in under Menu > More > Administrator.

The edit window is the `EDIT_WINDOW_MINUTES` value in `wrangler.jsonc`.

## Contributing

The repository owner reviews and merges every change. Friends are welcome to suggest ideas or send fixes. Read [CONTRIBUTING.md](CONTRIBUTING.md) first. In short: copy the project to your own GitHub account (a fork), make your change on a branch, test it on your computer, and open a pull request.

## License

No license has been chosen yet. Until one is added, please ask the owner before reusing the code outside this group.
