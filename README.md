# PadhaiLock website

Public landing page for PadhaiLock — फ़ोन वही, ध्यान पूरा.

Live: https://padhailock.com/

Contact: padhailock@yahoo.com

## Payments setup (Razorpay) — settings only, no secrets in this repo

Set these in Netlify → Site configuration → Environment variables (never commit them):

| Name | What it is |
| --- | --- |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | Live keys from the Razorpay dashboard (API keys) |
| `RAZORPAY_WEBHOOK_SECRET` | A secret you choose; the same text goes into the webhook below |
| `LICENSE_PRIVATE_KEY` | Signs plan codes |
| `GOOGLE_SERVICE_ACCOUNT`, `ANDROID_PACKAGE` | Reports choice-screen sales to Google Play |

Real-time confirmation: in the Razorpay dashboard add a webhook (Settings → Webhooks) with URL
`https://padhailock.com/api/razorpay-webhook`, the secret above, and the event `order.paid`.
When a payment lands, the server issues the plan code and records it for that phone; the app checks
`/api/pay-status` every few seconds after the pay page opens and switches the plan on by itself.

Tests: `node --test api/*.test.js`
