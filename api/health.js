// Vercel serverless function: GET /api/health   (for uptime monitors such as UptimeRobot or Better Stack)
// Same report as /api/status, but the HTTP code tells the story: 200 when everything is fine, 503 when live stats are
// delayed or anything is down. Point a monitor at it and you get a text or email when it turns 503.
import { serviceClient } from '../server/billing.js'
import { healthReport } from '../server/health.js'

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store')
  try {
    const report = await healthReport(serviceClient())
    return res.status(report.overall === 'operational' ? 200 : 503).json(report)
  } catch (e) {
    console.error(e)
    return res.status(503).json({ overall: 'outage', error: 'Health check could not run' })
  }
}
