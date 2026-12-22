import { useState } from 'react'
import { ActionStatus, Badge, Button, Card, Field, Notice, Stack, TextInput, useAction, useLeague } from '../ui'
import { money, redeemCode, startCheckout } from '../lib/billing'

const UPGRADE_PERKS = ['More than 8 teams, up to 20', 'Your own scoring values: fractions, bonuses and tiers', 'IDP defensive players']

export default function Billing() {
  const { league, billing, reloadBilling } = useLeague()
  const [code, setCode] = useState('')
  const pay = useAction()
  const redeem = useAction()

  if (!billing) return <Notice tone="warn">Run database file 31 in Supabase first, then reload.</Notice>

  const price = money(billing.price_cents)
  const nextPrice = money(4900)
  const needsUpgrade = !billing.free_tier && !billing.paid

  return (
    <Stack>
      <Card title="Upgrade your league" subtitle="Build your league, invite everyone and run your draft for free. Small standard leagues stay free all season. Upgrade to unlock more.">
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={billing.paid ? 'alive' : 'neutral'}>{billing.paid ? 'Upgraded' : 'Free plan'}</Badge>
            <span className="text-sm text-muted">{league.name}, {billing.season} season</span>
          </div>

          {billing.paid && (
            <Notice tone="success">
              {billing.paid_source === 'comp' ? 'This league has a complimentary upgrade.' : `This league is upgraded for the ${billing.season} season. Thank you!`}
            </Notice>
          )}

          {!billing.paid && billing.free_tier && (
            <Notice tone="info">
              This league is on the free plan: {billing.free_team_limit} teams or fewer, standard scoring and no IDP, with every other feature included, playoffs too. You can upgrade any time to unlock more.
            </Notice>
          )}

          {needsUpgrade && (
            <Notice tone="warn">
              This league uses features that need the upgrade: {billing.reasons.join(', ')}. Until you upgrade, the schedule cannot be built. You can keep setting up the league and drafting.
            </Notice>
          )}

          {!billing.paid && (
            <>
              <div className="rounded-xl border border-line p-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div>
                    <div className="font-display text-3xl">{price}</div>
                    <div className="text-sm text-muted">one payment per league, per season</div>
                  </div>
                  {billing.early_bird && <Badge tone="gold">Early bird through July 31, then {nextPrice}</Badge>}
                </div>
                <ul className="mt-3 list-disc space-y-1 pl-5 text-sm">
                  {UPGRADE_PERKS.map((p) => <li key={p}>{p}</li>)}
                </ul>
                <p className="mt-2 text-sm text-muted">Everyone in your league plays free. You pay once, on a secure Stripe checkout page. Your card details never touch this app.</p>
                <div className="mt-3">
                  <Button onClick={() => pay.run(() => startCheckout(league.id), 'Opening checkout')} disabled={pay.busy}>Upgrade for {price}</Button>
                </div>
                <ActionStatus error={pay.error} done={pay.done} />
              </div>

              <div className="rounded-xl border border-line p-4">
                <Field label="Have an upgrade code?" hint="You get one when you buy on our website. It works once, for one league and one season.">
                  <div className="flex flex-wrap gap-2">
                    <TextInput aria-label="Upgrade code" placeholder="UNLK-XXXX-XXXX-XXXX-XXXX" value={code} onChange={(e) => setCode(e.target.value)} className="min-w-52 flex-1" />
                    <Button variant="ghost" disabled={redeem.busy || !code.trim()}
                      onClick={() => redeem.run(async () => { await redeemCode(league.id, code); setCode(''); await reloadBilling() }, 'League upgraded')}>
                      Apply code
                    </Button>
                  </div>
                </Field>
                <ActionStatus error={redeem.error} done={redeem.done} />
              </div>
            </>
          )}
        </div>
      </Card>
    </Stack>
  )
}
