# Fantasy Football (private league)

Everything runs on Vercel + Supabase. You never install anything or run a command: it's all browser clicks and file uploads.

```
index.html, src/, package.json, vite.config.js   the website (React + Vite + Tailwind)
api/poll-nfl-stats.js                            the live-stats poller (a Vercel function, same project)
api/admin.js                                     commissioner NFL data tools (load players, schedule, pull a week)
server/espn.js, poll.js, sync.js                 ESPN parsing and the shared poller / loader logic
database/00_grants.sql                           lets the website reach the tables (run first)
database/01_schema.sql                           tables, scoring, lineup lock, security
database/03_rules_and_commissioner.sql           your keeper rules, draft order, commissioner tools
database/04_scoring_schedule_draft.sql           team defense and kicker scoring, schedule, standings, draft room
database/05_sacks_taken.sql                      points for a QB being sacked
database/06_edit_draft_pick.sql                  commissioner can change a pick made by mistake
database/07_draft_clock_and_reset.sql            exact pause/resume clock, shared server time, End and reset draft
database/08_rush_attempts.sql                    points per rushing attempt (carry)
database/09_profile_photos.sql                   profile photos (storage) and GM team renaming
database/10_playoffs.sql                         two playoff brackets, re-seeding, consolation draft order
database/11_lineups_and_calendar.sql             NFL week/lock calendar, weekly lineups, playoffs moved to weeks 15-17
database/12_free_agents_and_waivers.sql          free agency, optional blind bids and budget, moves
database/13_trades.sql                           trades (players and picks) with commissioner approval
database/14_weekly_schedule.sql                  weekly rollover job (run LAST, once, like 02)
database/15_player_stats_and_open_claims.sql     player game logs, All/Available/Stats list, free adds after the weekly bid run
database/16_ir_toggle_missed_xp_injuries_past_lineups.sql   IR on/off switch, missed extra points, injury and bye flags, Players search, past-lineup edits
database/17_trade_expiry_and_alerts.sql   trades expire automatically (2 days by default, see 25), alerts for trades waiting on a GM
database/18_counter_offers_and_player_profile.sql   trade counter-offers, player bye week and owner header, player news cache
database/19_two_point_conversions.sql   two-point conversion scoring item
database/20_completions_and_returns.sql   completions, incomplete passes, kickoff and punt return yards
database/21_import_rosters.sql   commissioner roster import from a CSV
database/22_guillotine_mode.sql   optional guillotine league mode
database/24_dynasty.sql         optional Dynasty mode (run after 23)
database/25_playoff_and_trade_settings.sql   customizable playoffs (1 or 2 brackets, 2 to 8 teams each) and a customizable trade deadline
database/26_draft_modes.sql   offline drafts and auction drafts
database/27_dynasty_options.sql   dynasty salary scales, minimum contract length and salary, rookie-only offseason drafts, franchise tags
database/28_idp.sql   IDP: defensive players (DL, LB, DB), their stats and scoring, and the DL / LB / DB / IDP flex lineup slots
database/29_trade_deadline.sql   a real trade deadline (separate from the approval duration)
database/30_divisions.sql   divisions: commissioner-assigned, extra division games in the schedule, standings grouped by division with tie-breakers, optional guaranteed playoff spots for division winners
database/31_billing.sql   free-to-build, pay-to-play: free for 8 teams and standard scoring, an Upgrade (one payment per league per season) for more teams, custom scoring or IDP ($39 early bird through July 31, 2027, then $49). Needs the Stripe setup in docs/PAYMENTS_SETUP.md
database/32_stats_health.sql   live-stats freshness check, delay alerts to your phone, and less realtime traffic. See docs/MONITORING.md
database/23_start_em_once.sql  optional Start 'em once mode (run after 22)
database/02_cron_and_realtime.sql                the 30-second stats schedule and draft pick clock (run LAST)
```

## Setup (about 20 minutes)

**1. Supabase project.** supabase.com → New project (don't reuse the Survivor one: both define a `profiles` table).
Then Project Settings → API and keep this tab open. You need three values: **Project URL**, **anon public key**, and the **service_role secret key**.

**2. Create the tables.** Supabase → SQL Editor → New query. Paste all of `database/01_schema.sql`, Run.
New query again, paste `database/03_rules_and_commissioner.sql`, Run. Then the same for `database/04_scoring_schedule_draft.sql`, then 05 through 13 and 15 through 22 in number order. Run `14` last (it needs the same pg_cron extension as `02`).
Run `database/00_grants.sql` first (it lets the website read the tables; its last query should return no rows), then the rest in this order: 01, 03, 04, 05 to 13, then 15 to 22, in order. **Don't run `02` yet**: it comes after the website is deployed (step 7). Each should say "Success". If not, send me the error.

**3. Put the code on GitHub.** Create a new private repository. Unzip this package, then on the repo page choose
Add file → Upload files and drag in everything inside the folder (including the `api`, `server`, `src` and `database` folders),
then Commit. If your browser won't take folders by drag-and-drop, create each folder by typing `src/App.jsx` (for example) as the file name when adding a file.

**4. Deploy on Vercel.** vercel.com → Add New → Project → import that repo. Vercel detects Vite on its own.
Before clicking Deploy, open Environment Variables and add these four (names exactly as shown):

| Name | Value |
|---|---|
| `VITE_SUPABASE_URL` | your Project URL |
| `VITE_SUPABASE_ANON_KEY` | the anon public key |
| `SUPABASE_SERVICE_ROLE_KEY` | the service_role secret key (mark it Sensitive) |
| `STRIPE_SECRET_KEY` | your Stripe secret key (only needed for paid leagues; mark it Sensitive). See docs/PAYMENTS_SETUP.md |
| `STRIPE_WEBHOOK_SECRET` | the signing secret of your Stripe webhook (mark it Sensitive) |
| `APP_URL` | this app's address, for example https://unlocked.vercel.app |
| `MARKETING_URL` | your marketing website's address |
| `POLL_SECRET` | any long random string you make up; write it down |

The service_role key bypasses all security, which is why it has no `VITE_` prefix. Anything starting with `VITE_` ends up in the public website code.
Click Deploy. If you change an environment variable later, redeploy for it to take effect.

**5. Tell Supabase your website address.** Supabase → Authentication → URL Configuration → set **Site URL** to your Vercel address
(e.g. `https://your-app.vercel.app`). Otherwise confirmation emails link to the wrong place. If you'd rather skip email confirmation for a friends league,
turn off "Confirm email" under Authentication → Sign In / Providers → Email.

**6. Load the NFL data (from the website).** Open your Vercel address, register, **Start a new league**, then go to
**Commissioner tools → NFL data** and do these in order:
1. **Load the player pool.** Fills in the players you can draft, plus a D/ST for each team.
2. **Load the NFL schedule** for the season.
3. **Pull stats for a week.** Test this on a *finished* week (for example season 2026, week 12). Read any warnings it shows:
   ESPN's data format has only been tested against sample data, so defense stats and kicker distances are the first thing to double-check.
   Then look at Supabase → Table Editor → `players` and `player_game_stats`; both should be filled.
(An error about a missing key means the Vercel variables weren't saved or you didn't redeploy. A "Only a league commissioner" error means you're not signed in as the commissioner.)
Optionally paste player rankings in the same screen so the draft room sorts by rank.

**7. Turn on the schedules (run `02` last).** Open `database/02_cron_and_realtime.sql`, replace the two `<<< EDIT >>>` values (your Vercel address ending in `/api/poll-nfl-stats`, and the same POLL_SECRET), paste into SQL Editor, Run.
It calls your site every 30 seconds, but only while games are live, about to start, or waiting on final stats. It also runs the draft pick clock's auto-pick.

**8. Use it.** Open **Commissioner tools** to set rules, build the schedule, set the draft order and build the draft board. Everyone else joins with the invite code.

To change anything later, edit the file on GitHub (pencil icon) and commit; Vercel redeploys automatically.

## Your keeper rules (already the defaults; editable in Commissioner tools → Keepers)

- Max **2** keepers per team; only players drafted in **round 4 or later**.
- A player can be kept at most **2 times**, not counting the year he was drafted.
- 1st keep costs **1 round earlier** than drafted; 2nd keep costs **2 rounds earlier**.
- Free agent pickups cost a **round 16** pick (flat, every time).
- Two keepers can't cost the same round, so a team can keep one free agent. There's a toggle if your league handles that differently.

Season flow: commissioner opens **Keeper selection** → owners pick on the **Keepers** tab → deadline passes → commissioner clicks **Finalize**
(releases non-keepers, advances the season, places keepers on the draft board) → set **Draft order** → **Build draft board**.

## Commissioner tools

Settings (name, season, teams, rounds, snake/linear, regular-season weeks, pick clock, invite code) · Scoring (reception and yardage values, sacks taken, team defense, kicker distance, a live sample-score check) · Lineup slots ·
Keepers (rules, selection window, finalize) · Schedule (build and edit weekly matchups) · Draft order (reorder, randomize, build board) · Team rosters (edit draft round and times kept,
move players between teams, drop, add) · NFL data (load players and schedule, pull a week, import rankings) · Members (rename teams, promote, remove) · Activity (every commissioner change, visible to all members).

## Draft room

Draft tab: on-the-clock card with countdown, board (keepers highlighted), searchable available players, a personal queue that feeds auto-pick,
a **My team** section (picks by position with counters, keepers included; you can switch to look at another team), and recent picks. Each section collapses and can be reordered (drag the grip, or use the arrows; saved per browser). The commissioner can start, pause, resume, undo, auto-pick, and change any made pick (click it on the board or use the pencil in Recent picks). Only the commissioner can pause, at any time. Updates arrive live. Flow: build the board → **Start draft**.

## Playoffs (Playoffs tab)

Commissioner tools > **Playoffs & trades** sets the format: one championship bracket or two (consolation on or off), and 2 to 8 teams in each. The default is
two brackets of 6, where the top 2 seeds in each get a bye. When a bracket is not a power of 2 the top seeds get byes (3 teams: seed 1 has a bye; 5 teams: seeds 1 to 3).
Teams that miss both brackets do not play. The championship is always NFL week 17 and earlier rounds are the weeks before it (3 rounds play weeks 15 to 17, 2 rounds
play weeks 16 and 17). After the regular season: **Build playoffs** (commissioner). Each bracket is re-seeded every round (best remaining seed plays the worst).
When a round is final, press **Advance to next round**. A tie goes to the better regular-season seed. Standings count regular-season games only.
If you change the format after the playoffs were built, press **Rebuild playoffs**.
With a consolation bracket, its winner picks 1st next year. **Use as the next draft order** fills the Draft order screen: consolation bracket first (winner, runner-up,
and so on), then teams that missed the playoffs (worse finish first), then the championship bracket (champion last). You can still edit the order afterward.
The trade deadline (how long a GM has to answer, and the commissioner to approve) is set on the same screen, 2 days by default.

## Team and Matchup

**Team** tab: your roster for any week. Pick a slot for each player and Save. **Matchup** tab: any week's head-to-head, starters on top and bench below.
A player is **locked** from his game's kickoff until **Tuesday 12:00 AM Eastern**, when the NFL week turns over. Locked players can't be moved in a lineup,
dropped, bid on, or traded. Lineups copy forward to each new week automatically. Roster size = the total of every slot on the Lineup slots screen (make it 16).

## Free agents and waivers

Commissioner tools -> **Waivers**: turn **blind bidding** on or off, set the budget (default 100 per GM per season) and the max picks a team can hold (16).
- **A player locks** when his game kicks off and opens again at the next **Tuesday 12:00 AM Eastern**. Locked players can't be added, dropped or traded.
- **Blind bidding off:** any unlocked free agent can be added right away, first come, first served.
- **Blind bidding on:** GMs can bid in secret on any free agent, locked players included. Bids settle Tuesday 12:00 AM Eastern (highest bid wins, a tie goes to the earlier bid).
  Once that run has finished, any free agent who is not locked can be added right away for free for the rest of the week. For a few minutes after the new week starts, direct adds pause until the bids are settled.
- Standings shows **Budget** (when bidding is on) and **Moves** (every add/drop and trade counts as a move).
- The Free agents list has a filter: **All Players**, **All Available**, or **Sort by Stats** (season points, highest first). Click any player to see his week-by-week stats.
- GMs can't add or drop players any other way, so locks, limits and moves can't be bypassed.

## Player stats window

Click a player's name (Free agents, Team, Matchup, Draft) for a week-by-week log: opponent (home/away), final score, fantasy points under your league's scoring, and the stat columns for his position.
"Proj" is the average of his earlier games this season. There is no outside projection feed.

## Trades

Trades tab: a GM offers players and/or draft picks, the other GM accepts, then the commissioner approves. Nothing moves until approval.
After a trade neither team may be over the roster limit or hold more than the max draft picks for the upcoming draft. Traded picks show on the draft board as "-> new owner".
If a team trades a pick and later keeps a player in that same round, the keeper takes that slot. Check the board.

## History

The Standings and Playoffs tabs have a season dropdown listing every season that has games saved, so past standings, scores and brackets stay viewable.

## Profile

Profile tab: upload a profile photo (cropped square, stored in Supabase Storage), change your name, and rename your team any time.

## Scoring notes

- Scoring includes points per carry, per reception, and for a QB being sacked (negative number to dock points).
- Fractional points everywhere. A 47-yard field goal can score 4.7 (flat 0 plus 0.1 per yard).
- Points allowed counts only the opponent's offensive points. Their defensive and special-teams scores and safeties don't count against your defense.

## Start 'em once (optional)
Commissioner tools, Format. No draft or rosters: GMs fill the starting slots each week, using each player only once per season (playoffs included). Two GMs can use the same player. Picks lock and become visible at kickoff.
Formats: season points (default, then the usual playoffs), head-to-head, or guillotine.
The format can't move between Standard and Start 'em once after the season's lineups have started playing.

## Draft types
Commissioner tools, **Draft type**. Pick one before the draft starts (it is locked while a draft is running).
- **Live draft room** (default): everyone picks in the app, with a pick clock, queue and auto-pick.
- **Offline draft**: the draft is held in person or on a call. No pick clock and no auto-pick. Only the commissioner can enter picks, either by pasting the
  results (one player name per line, in pick order) or one at a time from Available players. Picks before a name that is not found are kept, and the box
  keeps the rest starting at the line to fix. Any made pick can still be changed from the board.
- **Auction**: every team gets a budget (default 200, minimum bid 1). Teams take turns nominating in the draft order (a full roster is skipped), everyone bids,
  and the bid clock (default 20 seconds, restarts on each bid) decides the winner. The most a team can bid is its budget left minus the minimum bid for each of its
  other empty roster spots. A nomination clock (default 45 seconds, 0 for none) puts up the best available player at the minimum bid if a team stalls.
  The roster spots are the draft rounds. Keepers are not charged against the budget. In a Dynasty league the winning bid becomes the salary.
  The result is settled by the app the moment a clock hits zero, and by the 10-second timer as a backup. The commissioner can pause, cancel a nomination,
  undo the last win, or reset the draft.

## IDP (individual defensive players, optional)
Commissioner tools, **Lineup slots**: turn on IDP. It adds three positions: **DL** (ESPN's DE, DT, NT), **LB** (OLB, ILB, MLB) and **DB** (CB, S). It also adds lineup slots DL, LB, DB and an **IDP flex** (any DL, LB or DB). Leave the slot counts at 0 to skip any of them.
Then open **Scoring** and tap **Fill in IDP starter values** (solo tackle 1, assist 0.5, tackle for loss 1, sack 3, QB hit 0.5, pass defensed 1, interception 3, fumble recovery 2, defensive touchdown 6, return yards 0), and change whatever you like.
Every IDP value is 0 until set, and a league that leaves IDP off is unchanged. Run **Load all NFL players** once so the defenders are in your player list, then pull the weeks you want scored (Re-pull every finished week).
Stats come from ESPN's box score: solo and assisted tackles (assists are total minus solo), tackles for loss, sacks, QB hits, passes defensed, interceptions and return yards, fumble recoveries and defensive touchdowns.
**Not scored:** forced fumbles, safeties and blocked kicks by a player. ESPN's box score does not report them per player. IDP players come out of the pool when IDP is off, and IDP cannot be turned off while defenders are on rosters.

## Dynasty (optional)
Commissioner tools, Dynasty. Players stay from season to season on salary contracts under a cap.
- **Cap and contracts:** salary cap (default 200), shortest and longest contract (default 1 to 4 seasons), minimum salary (default 1), dead money (default 50% of the salary stays on the books when a player is dropped), extension raise (default 20%).
- **Draft salaries:** pay by draft round is a list of percentages of the cap, one list for the startup draft and one for offseason drafts. Rounds past the list cost the minimum salary. In an auction draft the winning bid is the salary.
- **Rookie-only offseason drafts:** optional. Uses each player's years of experience, which "Load all NFL players" fills in. Team defenses are always allowed. The startup draft is never limited.
- **Franchise tags:** optional (0 tags per team means off). In the extension window, a team can tag an expiring player: a 1-season contract at a bigger raise (default 50%) than a normal extension. A tagged player cannot also be extended, and a tag can be removed before the window closes.
Offseason: set the next draft order (Playoffs tab), open extensions, close them, Start next season, then build the draft board.

## Android app
The site is installable (manifest, icons, service worker). Build the APK at pwabuilder.com from your live URL, then add the
assetlinks.json it gives you as public/assetlinks.json. Keep signing.keystore and its passwords somewhere safe and out of GitHub.
Site updates reach the app automatically; rebuild the APK only to change its name, icon or package settings.

## Not built yet

- Playoffs, waivers and owner-to-owner trades
- Nothing has run against a live Supabase project yet, so expect to report a few first-run issues
