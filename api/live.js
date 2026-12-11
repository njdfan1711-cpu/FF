// Vercel serverless function: /api/live  (public NFL game clock data, no sign-in or database needed)
// Cached for 10 seconds at Vercel's edge, so ESPN is asked at most about once per 10 seconds however many people watch.
import { getJson } from '../server/espn.js'
import { parseLive } from '../server/live.js'

const URL = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?limit=100'

export default async function handler(req, res) {
  try {
    const games = parseLive(await getJson(URL))
    res.setHeader('Cache-Control', 'public, s-maxage=10, stale-while-revalidate=5')
    return res.status(200).json({ games })
  } catch (e) {
    console.error(e)
    return res.status(502).json({ error: 'Live game data is unavailable' })
  }
}
