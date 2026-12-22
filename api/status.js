// Vercel serverless function: GET /api/status   (public, no sign-in)
// The health report for the status page on the website and the banner inside the app. Always answers 200 with JSON.
// Cached for 15 seconds at Vercel's edge, so heavy traffic on the status page costs the database almost nothing.
import { serviceClient } from '../server/billing.js'
import { healthReport } from '../server/health.js'

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*')            // the website (a different address) reads this
  res.setHeader('Cache-Control', 'public, s-maxage=15, stale-while-revalidate=15')
  if (req.method === 'OPTIONS') return res.status(204).end()
  try {
    return res.status(200).json(await healthReport(serviceClient()))
  } catch (e) {
    console.error(e)
    return res.status(200).json({
      overall: 'outage',
      components: [
        { id: 'app', name: 'App and website', status: 'operational', detail: 'Responding' },
        { id: 'database', name: 'Database', status: 'outage', detail: 'Not responding' },
      ],
      liveStats: { state: 'unknown' },
      checkedAt: new Date().toISOString(),
    })
  }
}
