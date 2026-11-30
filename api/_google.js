// Google Play "User Choice Billing": every purchase a user makes through Razorpay inside the app must be
// reported to Google within 24 hours (Play Developer API → externalTransactions.create).
// Needs GOOGLE_SERVICE_ACCOUNT (the service-account JSON, raw or base64) with Play Console access,
// and ANDROID_PACKAGE (default com.padhailock.app). Without them, reporting is skipped and logged.
const crypto = require("crypto");

const PKG = () => process.env.ANDROID_PACKAGE || "com.padhailock.app";
const b64u = (b) => Buffer.from(b).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function serviceAccount() {
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT;
  if (!raw) return null;
  const text = raw.trim().startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8");
  return JSON.parse(text);
}

async function accessToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64u(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64u(JSON.stringify({
    iss: sa.client_email, scope: "https://www.googleapis.com/auth/androidpublisher",
    aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600,
  }));
  const sig = b64u(crypto.sign("RSA-SHA256", Buffer.from(`${header}.${claims}`), sa.private_key));
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${header}.${claims}.${sig}` }),
  });
  const j = await r.json();
  if (!j.access_token) throw new Error("Google auth failed: " + (j.error_description || j.error || r.status));
  return j.access_token;
}

/**
 * Reports one Razorpay sale made through Google's choice screen.
 * amountPaise is what the user paid (GST included); GST_RATE (e.g. 0.18) splits out the tax if you charge GST.
 * Returns "reported" | "already reported" | "skipped: …" | "failed: …" — never throws.
 */
async function reportExternalTransaction({ externalTransactionToken, orderId, amountPaise, paidAt }) {
  if (!externalTransactionToken) return "skipped: no Google choice token (bought outside the choice screen)";
  let sa;
  try { sa = serviceAccount(); } catch { return "failed: GOOGLE_SERVICE_ACCOUNT is not valid JSON"; }
  if (!sa) return "skipped: GOOGLE_SERVICE_ACCOUNT not set";
  try {
    const rate = Number(process.env.GST_RATE || 0);
    const totalMicros = BigInt(amountPaise) * 10_000n;                       // paise → micros (1 ₹ = 1,000,000 micros)
    const preTax = rate > 0 ? BigInt(Math.round(Number(totalMicros) / (1 + rate))) : totalMicros;
    const body = {
      originalPreTaxAmount: { priceMicros: preTax.toString(), currency: "INR" },
      originalTaxAmount: { priceMicros: (totalMicros - preTax).toString(), currency: "INR" },
      transactionTime: new Date(paidAt || Date.now()).toISOString(),
      oneTimeTransaction: { externalTransactionToken },
      userTaxAddress: { regionCode: "IN" },
    };
    const url = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PKG()}` +
      `/externalTransactions?externalTransactionId=${encodeURIComponent(orderId)}`;
    const r = await fetch(url, {
      method: "POST", headers: { Authorization: `Bearer ${await accessToken(sa)}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (r.ok) return "reported";
    if (r.status === 409) return "already reported";
    return `failed: Google answered ${r.status}`;
  } catch (e) {
    return "failed: " + e.message;
  }
}

module.exports = { reportExternalTransaction };
