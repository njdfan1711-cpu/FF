# Payments setup (Stripe)

This guide connects Unlocked to your own Stripe account so that league payments land in your bank account.
Do everything in **test mode** first. No real money moves until the last section.

## How the pricing works

- **Free:** up to 8 teams, standard scoring, no IDP. Nothing to pay, nothing to set up.
- **Upgrade (paid):** more than 8 teams, your own scoring values, or IDP. One payment per league per season: **$39 through July 31, 2027** (Eastern time), **$49 after**.
- Building the league, inviting teams and drafting are always free. A league that needs the upgrade cannot build its regular-season schedule (or start guillotine cuts) until it is upgraded. Playoffs are never locked: a league that already has its schedule can always finish its season. A free league can also upgrade ahead of time.
- To change what is free or paid, edit `league_paid_reasons()` in `database/31_billing.sql` and run the file again. To change prices or the cutoff date, edit `unlocked_price_cents()` there and the matching numbers in the website theme (`lm_paid_price()` in `functions.php`).

## How someone becomes "paid" (authentication)

There are two separate questions:

1. **Who are you?** That is the normal Unlocked sign-in (Supabase). Nothing new.
2. **Has this league upgraded?** That is a row in the `league_entitlements` table. Only the server can write that table. Browsers cannot, and neither can commissioners.

A row is created in exactly three ways:

- **Pay inside the app.** The commissioner taps "Upgrade for $39". The server checks they are the commissioner, picks the price itself, and opens a Stripe Checkout page that carries the league id and season. When Stripe confirms the payment, it calls your webhook (`/api/stripe-webhook`). The webhook checks Stripe's signature, then writes the row.
- **Pay on the website.** The Buy button on your site sends the buyer to Stripe Checkout (no account needed). Afterwards they see a one-time upgrade code on `/thanks.html`. In the app, the commissioner pastes it under Commissioner tools, Upgrade. The code can be used once, for one league and one season.
- **You grant it** from the Supabase SQL Editor: `select grant_comp('<league id>', null, 'note');` (`null` means every season).

The page Stripe sends people back to is never trusted. Only the signed webhook (or the Stripe lookup behind the code page) unlocks anything.

## 1. Create your Stripe account

1. Go to stripe.com and choose **Start now**. Sign up with your email and turn on two-factor authentication.
2. In the Dashboard choose **Activate payments** and fill in: business type (individual/sole proprietor, or your company if you form one), legal name, address, date of birth, last four digits of your SSN (or your EIN for a company), a short business description ("Fantasy football league management software"), your website, and a customer support email and phone.
3. Add your **bank account** (routing and account number). This is where your money is paid out. Find it later under **Settings, Business, Bank accounts and currencies** (the labels move around, so search the Dashboard for "payouts").
4. Set a **statement descriptor** such as `UNLOCKED` (what customers see on their card statement).

You can finish all of the steps below in **test mode** while Stripe reviews your account. Use the Test mode switch at the top of the Dashboard.

## 2. Get your keys

Dashboard, **Developers, API keys**. Copy the **Secret key** (`sk_test_...` in test mode). Never put it in the website, in GitHub, or in a chat. It goes only into Vercel.

## 3. Add environment variables in Vercel

Vercel project, **Settings, Environment Variables**. Add these (Production):

| Name | Value |
| --- | --- |
| `STRIPE_SECRET_KEY` | your `sk_test_...` key |
| `STRIPE_WEBHOOK_SECRET` | the `whsec_...` value from step 4 |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase, Project settings, API, `service_role` key (you may already have this for the admin page) |
| `APP_URL` | your app's address, for example `https://unlocked.vercel.app` (no trailing slash) |
| `MARKETING_URL` | your website's address (where "cancel" sends people back from the Buy button) |

Then **redeploy** (Deployments, the three dots, Redeploy) so the new values load.

## 4. Create the webhook

1. Stripe Dashboard, **Developers, Webhooks, Add endpoint**.
2. Endpoint URL: `https://YOUR-APP-ADDRESS/api/stripe-webhook`
3. Select these events: `checkout.session.completed` and `checkout.session.async_payment_succeeded`.
4. Save, then open the endpoint and **reveal the Signing secret** (`whsec_...`). Put it in Vercel as `STRIPE_WEBHOOK_SECRET`, then redeploy.

## 5. Run the database file

Supabase, SQL Editor: paste all of `database/31_billing.sql` and Run. Every league that exists at that moment gets a complimentary pass so nothing locks unexpectedly. To bill one of them, delete its row:
`delete from league_entitlements where league_id = '<league id>';`

## 6. Connect the website

WordPress, **Appearance, Customize, Unlocked** (the theme's settings): set **Checkout address** to `https://YOUR-APP-ADDRESS/api/buy`. Until that is filled in, the Buy button shows "Buying opens soon".

## 7. Test everything (test mode)

Use Stripe's test card: number `4242 4242 4242 4242`, any future expiry, any CVC, any ZIP.

1. **In-app:** make a league with 9 or more teams, open Commissioner tools, Upgrade, pay. You should land back in the app and the "needs an upgrade" banner should disappear within a few seconds.
2. **Website:** press Buy on the site, pay with the test card, and check that `/thanks.html` shows a code. Make another 9-team league and redeem the code.
3. In Stripe, **Developers, Webhooks, your endpoint**: deliveries should show `200`. A red delivery lists the error. Stripe retries failed ones automatically.
4. Try building a schedule in an unpaid 9-team league. It should be refused with a message to upgrade.

## 8. Go live

1. Finish **Activate payments** in Stripe, then switch the Dashboard to live mode.
2. Copy the **live** secret key (`sk_live_...`). Create a **second webhook endpoint** in live mode (same URL, same two events) and copy its **live** signing secret.
3. In Vercel replace `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` with the live values and redeploy.
4. Buy once yourself with a real card, check the payout path, then refund it (Stripe, Payments, the payment, Refund).

## Money, fees and taxes

- Stripe's standard US card price is about **2.9% + 30 cents** per charge when I checked. On $39 that is about $1.43 in fees (you keep about $37.57). On $49 it is about $1.72 (you keep about $47.28). Check stripe.com/pricing for the current rate.
- Stripe pays out to your bank on a schedule (new accounts often start with a delay of several days). See Settings, Payouts.
- **Sales tax:** software sold online can be taxable in some states, and the rules differ by state. Stripe Tax can calculate and collect it for an extra fee, and some people use a "merchant of record" service (for example Paddle, roughly 5% + 50 cents per sale when I checked) that handles sales tax for you. An accountant can tell you what applies to you.
- **Business setup:** many people start as a sole proprietor and form an LLC when sales grow. A short call with an accountant or attorney settles this.
- You will want a **terms of service, privacy policy and refund policy** on the website before taking real payments.

## Refunds and problems

- **Refund:** refund in the Stripe Dashboard, then remove the league's access:
  `delete from league_entitlements where stripe_session_id = '<cs_... id from Stripe>';`
  (For a code that was already redeemed, use the league id instead.)
- **Someone paid and the league did not unlock:** check Developers, Webhooks for a failed delivery and press Resend. Resending is safe; the same payment can never unlock twice.
- **Lost upgrade code:** the buyer can reopen the `/thanks.html?session_id=...` link from their receipt. You can also look it up: `select code, email from license_codes order by created_at desc;`

## Known limits of this first version

- The paywall is enforced in the database for building the regular-season schedule and guillotine cuts. Playoffs are not blocked. A commissioner could build a schedule while on the free plan and then switch to custom scoring mid-season; that is allowed for now, and the next season's schedule needs the upgrade. A "Start 'em once" league that uses season points (no schedule) is not locked yet.
- Upgrade codes are shown on the thanks page and are not emailed. Add an email service (for example Resend) later if you want that.
- Refunds are manual (see above).
- Apple and Google rules about selling digital goods apply if you later put the app in their stores. This web-first checkout does not involve the stores.
