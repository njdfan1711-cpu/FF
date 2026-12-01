// ESPN provider adapter.
//
// This file is the ONLY place that knows about ESPN's response shapes. If ESPN
// changes (or you move to SportsDataIO / Goalserve later), rewrite this file so
// it still returns the same normalized objects and nothing else needs to change.
//
// NOTE: these are ESPN's unofficial, undocumented public endpoints. Fine for a
// private hobby league; not something to build a commercial product on.

const BASE = "https://site.api.espn.com/apis/site/v2/sports/football/nfl";

export const STAT_KEYS = [
  "pass_yds", "pass_td", "pass_int",
  "rush_yds", "rush_td",
  "rec", "rec_yds", "rec_td",
  "fum_lost",
  "fg_made", "fg_att", "xp_made",
];

// ---------------------------------------------------------------- fetching

async function getJson(url) {
  const res = await fetch(url, {
    headers: { "Accept": "application/json" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`ESPN ${res.status} for ${url}`);
  return await res.json();
}

/** No options = ESPN's "current week". Pass year/seasontype/week to fetch a specific week. */
export async function fetchScoreboard(opts = {}) {
  const q = new URLSearchParams();
  if (opts.week) {
    if (opts.year) q.set("dates", String(opts.year));
    q.set("seasontype", String(opts.seasontype ?? 2));
    q.set("week", String(opts.week));
  }
  q.set("limit", "100");
  return parseScoreboard(await getJson(`${BASE}/scoreboard?${q}`));
}

export async function fetchGameStats(gameId) {
  return parseBoxscore(await getJson(`${BASE}/summary?event=${gameId}`));
}

// ----------------------------------------------------------------- parsing

const num = (v) => {
  const x = parseInt(String(v ?? "").replace(/[^0-9-]/g, ""), 10);
  return Number.isFinite(x) ? x : 0;
};

/** "18/27" -> [18, 27] */
const frac = (v) => {
  const [a, b] = String(v ?? "").split("/");
  return [num(a), num(b)];
};

export function parseScoreboard(json) {
  const out = [];
  for (const ev of json?.events ?? []) {
    const comp = ev?.competitions?.[0];
    if (!comp) continue;
    const home = comp.competitors?.find((c) => c.homeAway === "home");
    const away = comp.competitors?.find((c) => c.homeAway === "away");
    if (!home || !away) continue;

    const st = ev.status ?? comp.status ?? {};
    const state = st?.type?.state;
    out.push({
      id: String(ev.id),
      season: num(ev.season?.year ?? json?.season?.year),
      season_type: num(ev.season?.type ?? json?.season?.type) || 2,
      week: num(ev.week?.number ?? json?.week?.number),
      kickoff_time: new Date(ev.date).toISOString(),
      status: state === "in" || state === "post" ? state : "pre",
      status_detail: st?.type?.detail ?? st?.type?.shortDetail ?? null,
      period: typeof st?.period === "number" ? st.period : null,
      clock: st?.displayClock ?? null,
      home_abbr: home.team?.abbreviation,
      away_abbr: away.team?.abbreviation,
      home_score: num(home.score),
      away_score: num(away.score),
    });
  }
  return out;
}

const blank = (player_id) => ({
  player_id,
  pass_yds: 0, pass_td: 0, pass_int: 0,
  rush_yds: 0, rush_td: 0,
  rec: 0, rec_yds: 0, rec_td: 0,
  fum_lost: 0,
  fg_made: 0, fg_att: 0, xp_made: 0,
});

/**
 * Parses ESPN's /summary boxscore. Columns are looked up by LABEL (not position),
 * so a re-ordered column doesn't silently corrupt stats.
 * v1 covers QB/RB/WR/TE/K. Team defense (DST) and 2-pt conversions are not in
 * the player box score and are left for a later iteration.
 */
export function parseBoxscore(json) {
  const players = new Map();
  const stats = new Map();

  for (const teamBlock of json?.boxscore?.players ?? []) {
    const abbr = teamBlock?.team?.abbreviation ?? null;

    for (const cat of teamBlock?.statistics ?? []) {
      const labels = cat?.labels ?? [];
      const col = (name) => labels.indexOf(name);

      for (const row of cat?.athletes ?? []) {
        const a = row?.athlete;
        if (!a?.id) continue;
        const id = String(a.id);
        const vals = row.stats ?? [];
        const get = (name) => {
          const i = col(name);
          return i >= 0 ? vals[i] : undefined;
        };

        if (!players.has(id)) {
          players.set(id, {
            id,
            full_name: a.displayName ?? a.fullName ?? "Unknown",
            position: a.position?.abbreviation ?? null,
            nfl_team: abbr,
          });
        }
        const s = stats.get(id) ?? blank(id);

        switch (cat.name) {
          case "passing":
            s.pass_yds = num(get("YDS"));
            s.pass_td = num(get("TD"));
            s.pass_int = num(get("INT"));
            break;
          case "rushing":
            s.rush_yds = num(get("YDS"));
            s.rush_td = num(get("TD"));
            break;
          case "receiving":
            s.rec = num(get("REC"));
            s.rec_yds = num(get("YDS"));
            s.rec_td = num(get("TD"));
            break;
          case "fumbles":
            s.fum_lost = num(get("LOST"));
            break;
          case "kicking": {
            const [fgm, fga] = frac(get("FG"));
            s.fg_made = fgm;
            s.fg_att = fga;
            s.xp_made = frac(get("XP"))[0];
            break;
          }
          default:
            continue; // defense, returns, punting etc. aren't scored in v1
        }
        stats.set(id, s);
      }
    }
  }
  return { players: [...players.values()], stats: [...stats.values()] };
}
