// Player news, practice and injury notes for the "Info" tab of the player window.
// ESPN has no single documented endpoint for this, so several are tried and whatever comes back is merged.
// Every source can fail or change shape without breaking the others.
import { getJson } from './espn.js'

const COMMON = 'https://site.web.api.espn.com/apis/common/v3/sports/football/nfl'
const CORE = 'https://sports.core.api.espn.com/v2/sports/football/leagues/nfl'

const strip = (x) => String(x ?? '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&rsquo;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim()
const clip = (x, n) => { const t = strip(x); return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t }

/** Finds news-like records anywhere in a response: objects with a headline/title and some body text. */
export function collectNews(json) {
  const out = []
  const visit = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > 7) return
    if (Array.isArray(node)) { for (const n of node) visit(n, depth + 1); return }
    const headline = node.headline ?? node.title
    const body = node.description ?? node.story ?? node.text ?? node.body ?? node.summary ?? node.analysis ?? node.note
    if (typeof headline === 'string' && headline.trim() && (typeof body === 'string' || node.published || node.date || node.lastModified)) {
      out.push({
        headline: clip(headline, 160),
        summary: clip(body, 700),
        date: node.published ?? node.lastModified ?? node.date ?? null,
        source: strip(node.source?.name ?? node.source ?? node.byline ?? '') || null,
      })
      return
    }
    for (const v of Object.values(node)) visit(v, depth + 1)
  }
  visit(json, 0)
  const seen = new Set()
  return out.filter((n) => (seen.has(n.headline) ? false : (seen.add(n.headline), true)))
    .sort((a, b) => Date.parse(b.date ?? 0) - Date.parse(a.date ?? 0))
}

/** Pulls the sentences that talk about practice from any text (injury comments, news). */
export function practiceNotes(texts) {
  const out = []
  const seen = new Set()
  for (const { text, date } of texts) {
    for (const sentence of strip(text).split(/(?<=[.!?])\s+/)) {
      if (!/\b(practice[sd]?|DNP|did not participate|limited|full participant|full participation|walkthrough|day-to-day)\b/i.test(sentence)) continue
      const key = sentence.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ text: clip(sentence, 300), date: date ?? null })
    }
  }
  return out.sort((a, b) => Date.parse(b.date ?? 0) - Date.parse(a.date ?? 0)).slice(0, 5)
}

/** Height, weight, age, college and experience from the athlete profile response. */
export function parseBio(json) {
  const a = json?.athlete ?? json
  if (!a || typeof a !== 'object') return null
  const bio = {
    height: a.displayHeight ?? null,
    weight: a.displayWeight ?? null,
    age: a.age ?? null,
    college: a.college?.name ?? a.college?.shortName ?? null,
    experience: a.experience?.years ?? null,
    jersey: a.jersey ?? null,
  }
  return Object.values(bio).some((v) => v !== null && v !== undefined) ? bio : null
}

/** Injury entries on the athlete profile: [{ status, date, text }]. */
export function parseProfileInjuries(json) {
  const a = json?.athlete ?? json
  return (Array.isArray(a?.injuries) ? a.injuries : []).map((i) => ({
    status: strip(i?.status?.name ?? i?.status ?? ''),
    date: i?.date ?? null,
    text: clip([i?.longComment, i?.shortComment, i?.details?.detail, i?.details?.type].find((x) => typeof x === 'string' && x.trim()) ?? '', 700),
  })).filter((i) => i.status || i.text)
}

export async function fetchPlayerInfo(id, season, ourInjuryComment = null) {
  const warnings = []
  const worked = []
  const get = async (label, url) => {
    try { const j = await getJson(url); worked.push(label); return j } catch (e) { warnings.push(`${label}: ${String(e.message).replace(/ for https?:.*/, '')}`); return null }
  }
  const [overview, profile, news, notes] = await Promise.all([
    get('overview', `${COMMON}/athletes/${id}/overview`),
    get('profile', `${COMMON}/athletes/${id}`),
    get('news', `${COMMON}/athletes/${id}/news`),
    get('notes', `${CORE}/seasons/${season}/athletes/${id}/notes`),
  ])

  const items = [...collectNews(overview), ...collectNews(news), ...collectNews(notes)]
  const seen = new Set()
  const merged = items.filter((n) => (seen.has(n.headline) ? false : (seen.add(n.headline), true)))
    .sort((a, b) => Date.parse(b.date ?? 0) - Date.parse(a.date ?? 0)).slice(0, 6)

  const injuries = parseProfileInjuries(profile)
  const texts = [
    ...(ourInjuryComment ? [{ text: ourInjuryComment, date: null }] : []),
    ...injuries.map((i) => ({ text: i.text, date: i.date })),
    ...merged.map((n) => ({ text: `${n.headline}. ${n.summary}`, date: n.date })),
  ]
  return {
    news: merged,
    injuries,
    practice: practiceNotes(texts),
    bio: parseBio(profile),
    sourcesWorked: worked,
    warnings,
  }
}
