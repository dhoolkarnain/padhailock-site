// Shared helpers for the Razorpay serverless functions (Vercel).
// Keys come only from environment variables (Vercel → Settings → Environment Variables, or .env locally).
const Razorpay = require("razorpay");

/**
 * What can be bought on the website. Amounts live on the server so the browser can't change the price.
 * "institute" is the coaching-institute plan, invoiced per agreement: the amount comes from the invoice
 * (validated below) together with the institute name.
 */
const PLANS = {
  // Family plan bought inside the app when the user picks Razorpay on Google's choice screen
  // (User Choice Billing). Prepaid periods, not auto-renewing; the code is tied to the buyer's phone.
  family_monthly: { amount: 9900, days: 30, label: "PadhaiLock Family plan — 1 month" },
  family_quarterly: { amount: 24900, days: 90, label: "PadhaiLock Family plan — 3 months" },
  family_yearly: { amount: 79900, days: 365, label: "PadhaiLock Family plan — 1 year" },
  // Solo plan: one 18+ student studying on their own.
  solo_monthly: { amount: 6900, days: 30, label: "PadhaiLock Solo plan — 1 month" },
  solo_quarterly: { amount: 17900, days: 90, label: "PadhaiLock Solo plan — 3 months" },
  solo_yearly: { amount: 54900, days: 365, label: "PadhaiLock Solo plan — 1 year" },
  institute: { amount: null, label: "PadhaiLock Institute plan" },
};

// Pages allowed to call this API from another site (GitHub Pages). Same-site calls on Vercel need no CORS.
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS ||
  "https://padhailock.com,https://www.padhailock.com,https://padhailock-site.vercel.app,https://dhoolkarnain.github.io")
  .split(",").map((s) => s.trim()).filter(Boolean);

function cors(req, res) {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, x-admin-token");
  }
  if (req.method === "OPTIONS") { res.status(204).end(); return true; }
  return false;
}

function keys() {
  const id = process.env.RAZORPAY_KEY_ID;
  const secret = process.env.RAZORPAY_KEY_SECRET;
  if (!id || !secret) throw Object.assign(new Error("Razorpay keys are not configured"), { statusCode: 500 });
  return { id, secret };
}

function client() {
  const { id, secret } = keys();
  return new Razorpay({ key_id: id, key_secret: secret });
}

/** Vercel parses JSON bodies; this also copes with a raw string body (local tests). */
function body(req) {
  if (!req.body) return {};
  if (typeof req.body === "string") { try { return JSON.parse(req.body); } catch { return {}; } }
  return req.body;
}

module.exports = { PLANS, cors, keys, client, body };
