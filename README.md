# Fantasy Football (private league)

Everything runs on Vercel + Supabase. You never install anything or run a command: it's all browser clicks and file uploads.

```
index.html, src/, package.json, vite.config.js   the website (React + Vite + Tailwind)
api/poll-nfl-stats.js, server/espn.js            the live-stats poller (a Vercel function, same project)
database/01_schema.sql                           tables, scoring, lineup lock, security
database/03_rules_and_commissioner.sql           your keeper rules, draft order, commissioner tools
database/02_cron_and_realtime.sql                the 30-second schedule (run last)
```

## Setup (about 20 minutes)

**1. Supabase project.** supabase.com → New project (don't reuse the Survivor one: both define a `profiles` table).
Then Project Settings → API and keep this tab open. You need three values: **Project URL**, **anon public key**, and the **service_role secret key**.

**2. Create the tables.** Supabase → SQL Editor → New query. Paste all of `database/01_schema.sql`, Run.
New query again, paste `database/03_rules_and_commissioner.sql`, Run. Each should say "Success". If not, send me the error.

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
| `POLL_SECRET` | any long random string you make up; write it down |

The service_role key bypasses all security, which is why it has no `VITE_` prefix. Anything starting with `VITE_` ends up in the public website code.
Click Deploy. If you change an environment variable later, redeploy for it to take effect.

**5. Tell Supabase your website address.** Supabase → Authentication → URL Configuration → set **Site URL** to your Vercel address
(e.g. `https://your-app.vercel.app`). Otherwise confirmation emails link to the wrong place. If you'd rather skip email confirmation for a friends league,
turn off "Confirm email" under Authentication → Sign In / Providers → Email.

**6. Test the stats poller on a finished week.** Supabase → SQL Editor, replace the two placeholders, Run:
```sql
create extension if not exists pg_net;
select net.http_post(
  url := 'https://YOUR-APP.vercel.app/api/poll-nfl-stats',
  headers := '{"Content-Type":"application/json","x-poll-secret":"YOUR_POLL_SECRET"}'::jsonb,
  body := '{"force": true, "year": 2026, "seasontype": 2, "week": 12}'::jsonb,
  timeout_milliseconds := 60000);
```
Wait about 20 seconds, then run:
```sql
select status_code, left(content::text, 500) as reply from net._http_response order by created desc limit 1;
```
You want status `200` and a reply containing `"errors":[]`. Then Table Editor → `players` and `player_game_stats` should be full.
(401 = POLL_SECRET doesn't match. 500 mentioning a missing key = the Vercel variables weren't saved or you didn't redeploy.
A reply with an ESPN error = send it to me; ESPN's format is the one thing I couldn't test live.)

**7. Turn on the schedule.** Open `database/02_cron_and_realtime.sql`, replace the two `<<< EDIT >>>` values (your Vercel address ending in `/api/poll-nfl-stats`, and the same POLL_SECRET), paste into SQL Editor, Run.
It only calls your site while games are live, about to start, or waiting on final stats.

**8. Use it.** Open your Vercel address, register, **Start a new league**, then open **Commissioner tools**.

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

Settings (name, season, teams, rounds, snake/linear, invite code) · Scoring (PPR presets and a live sample-score check) · Lineup slots ·
Keepers (rules, selection window, finalize) · Draft order (reorder, randomize, build board) · Team rosters (edit draft round and times kept,
move players between teams, drop, add) · Members (rename teams, promote, remove) · Activity (every commissioner change, visible to all members).

## Not built yet

- Draft room and entering draft picks (the board and keeper placement exist)
- Weekly lineup screen, matchups with live points, standings, schedule generation
- Waivers and owner-to-owner trades, team defense scoring, preseason player-pool sync
