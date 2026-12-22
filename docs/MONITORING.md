# Monitoring, alerts and the status page

Three layers watch the live stats. Each one covers a gap in the others.

| Layer | What it does | Works if Vercel or Supabase is down? |
| --- | --- | --- |
| **Banner in the app** | Players see "live stats are running behind" when the feed is late | No (the app itself would be down) |
| **Database watchdog** | Checks every minute and sends YOU one message when the state changes (delayed, down, recovered) | It catches a dead stats feed. If the whole database is down it cannot send |
| **Outside monitor** | A free service from outside checks `/api/health` every few minutes and texts or emails you | **Yes**. This is the one that catches a full outage |

Set up all three. They take about 15 minutes.

## What the states mean

The stats feed is only "expected" while a game is live, about to start (10 minutes before kickoff) or finished and waiting for final stats. Outside those times the state is **idle** and nothing alerts.

- **ok**: the scoreboard was refreshed within the last 2.5 minutes.
- **delayed**: 2.5 to 10 minutes since the last refresh. Players see the banner, you get one message.
- **down**: more than 10 minutes. You get one more message.
- When it recovers you get a "recovered" message. You are never sent repeats while it stays in the same state.

## 1. Run the database file

Supabase, SQL Editor: paste all of `database/32_stats_health.sql` and Run. It also turns off the realtime feed of stat changes (nothing listens to it any more).

## 2. Phone alerts from the database (ntfy, free)

1. Install the **ntfy** app (iPhone or Android).
2. In the app, subscribe to a topic with a long random name nobody could guess, for example `unlocked-alerts-k7q2x9m4pz`. Anyone who knows a topic name can read it, so keep it private.
3. In the Supabase SQL Editor run (with your topic):
   `select vault.create_secret('https://ntfy.sh/unlocked-alerts-k7q2x9m4pz', 'alert_webhook_url');`
4. Test the delivery path right now:
   `select net.http_post(url := 'https://ntfy.sh', body := jsonb_build_object('topic', 'unlocked-alerts-k7q2x9m4pz', 'title', 'Unlocked test', 'message', 'If you can read this, alerts work.'), headers := jsonb_build_object('Content-Type', 'application/json'));`
   Your phone should buzz within a few seconds.

To change the address later: `delete from vault.secrets where name = 'alert_webhook_url';` and create it again.
Discord and Slack work too. Create an incoming webhook in your server or workspace and use its address in step 3. The watchdog recognizes them and formats the message.

## 3. Outside monitor (catches full outages)

1. Make a free account at UptimeRobot (or Better Stack).
2. Add a monitor: type **HTTP(s)**, URL `https://YOUR-APP-ADDRESS/api/health`, check every 5 minutes (the free plan interval).
3. Add yourself as the alert contact (email, and the phone app or SMS if offered).

`/api/health` answers 200 when everything is fine and **503** when live stats are delayed or anything is down, so the monitor alerts you in both cases. Because it runs outside your hosting, it still reaches you when Vercel or Supabase themselves are having trouble.

## 4. The status page on the website

1. WordPress, **Appearance, Customize**: set **App address** (for example `https://unlocked.vercel.app`). If you already set the checkout address, it is derived from that.
2. Upload the new theme. The page **System status** is created automatically at `/status/` and linked in the footer.

The page reads `/api/status` (cached for 15 seconds at Vercel's edge, so heavy traffic on it costs almost nothing) and refreshes itself every minute.

## How the app refreshes now

- **Standings** count only finished weeks, so they have no live updates and no timers. They load when you open the page, and again if you come back to a tab that was in the background for 10 minutes or more.
- **Matchup, Scoreboard and the open team views** refresh every 15 to 30 seconds during the week.
- **My Team** refreshes its points every 30 seconds only while one of your players' games is on, and never overwrites a lineup change you have not saved yet.
- **Players and Free Agents** do not refresh by themselves. They load when you open them or search.
- **Every timer** now waits the interval plus or minus 20% at random, so browsers that opened at the same moment drift apart instead of all asking together. Tabs in the background stop refreshing and catch up when you return.
