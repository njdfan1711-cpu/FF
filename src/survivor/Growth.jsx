import { useEffect, useState } from 'react'
import { supabase, unwrap } from '../lib/supabase'
import { Card, Empty, Notice, Spinner, Stack } from '../ui'

const pct = (n, of) => (of ? `${Math.round((n / of) * 1000) / 10}%` : '0%')

/** Platform owner only (the database refuses everyone else). */
export default function Growth() {
  const [r, setR] = useState(null)
  const [error, setError] = useState('')
  const [mock, setMock] = useState(null)
  useEffect(() => {
    supabase.rpc('growth_report').then((res) => { try { setR(unwrap(res)) } catch (e) { setError(e.message) } })
    supabase.rpc('mock_report').then(({ data }) => setMock(data))
  }, [])
  if (error) return <Notice tone="error">{error}</Notice>
  if (!r) return <Spinner />
  const steps = [
    ['Played Survivor', r.players],
    ['Tapped the fantasy invite', r.clicked],
    ['Joined someone’s league', r.joined],
    ['Started a league', r.created],
    ['Paid for an upgrade', r.paid],
  ]
  return (
    <Stack>
      <Card title={`${pct(r.paid, r.players)} of Survivor players became paying customers`}
        subtitle={`$${(r.revenue_cents / 100).toFixed(2)} in upgrades. ${r.existing} existing fantasy users are left out.`}>
        <ul className="divide-y divide-line">
          {steps.map(([label, n]) => (
            <li key={label} className="flex justify-between gap-3 py-2 text-sm">
              <span>{label}</span><span className="font-medium">{n} <span className="text-muted">({pct(n, r.players)})</span></span>
            </li>
          ))}
        </ul>
      </Card>
      {mock && (
        <Card title="Mock drafts" subtitle="Players who were not already in a league">
          <p className="text-sm">{mock.paid} paid of {mock.players} ({pct(mock.paid, mock.players)})</p>
        </Card>
      )}
      <Card title="By the month they first played">
        {r.months.length === 0 ? <Empty>Numbers appear after the first player joins a pool.</Empty> : (
          <ul className="divide-y divide-line">
            {r.months.map((m) => (
              <li key={m.month} className="flex justify-between gap-3 py-2 text-sm">
                <span>{m.month}</span><span>{m.paid} paid of {m.players} ({pct(m.paid, m.players)})</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </Stack>
  )
}
