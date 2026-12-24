// What a PAID Razorpay order is worth: the licence code, and the report Google wants for choice-screen sales.
// Used by verify-payment (the pay page, right after paying) and by the Razorpay webhook (the browser may be closed),
// so whichever comes first does the work and the other finds it done.
const { PLANS } = require("./_razorpay");
const { issue, seatsFor } = require("./_license");
const { reportExternalTransaction } = require("./_google");
const store = require("./_store");

const isPhonePlan = (n) => !!(n && PLANS[n.plan] && /^(family|solo)_/.test(n.plan));

/** Returns { status, license?, google? }. Throws if the licence key is missing or wrong (callers say which). */
async function fulfil(order) {
  const n = order.notes || {};
  if (order.status !== "paid") return { status: "not an institute payment" };
  if (n.plan === "institute")
    return { status: "issued", license: issue({ institute: n.institute || "Institute", seats: seatsFor(order.amount_paid || order.amount, order.currency), ref: order.id }) };
  if (!isPhonePlan(n)) return { status: "not an institute payment" };

  // Family / Solo plan bought in the app: a code that works only on the buyer's phone.
  const keep = store.configured() && store.validDevice(n.device);
  if (keep) {
    const prior = await store.getJson(`paid/${n.device}`);
    if (prior && prior.order === order.id && prior.license) return { status: "issued", license: prior.license, google: "already reported" };
  }
  const license = issue({ institute: n.plan.startsWith("solo_") ? "Solo plan" : "Family plan", seats: 1, days: PLANS[n.plan].days, ref: `fam:${n.device}:${order.id}` });
  const utoken = [0, 1, 2, 3].map((i) => n["ut" + i] || "").join("");
  const google = await reportExternalTransaction({ externalTransactionToken: utoken, orderId: order.id, amountPaise: order.amount_paid || order.amount });
  if (google.startsWith("failed")) console.error("google report:", google, order.id);
  // Kept for the phone, so the app can pick the plan up by itself (pay-status) without the browser.
  if (keep) await store.put(`paid/${n.device}`, JSON.stringify({ order: order.id, plan: n.plan, license, at: Date.now() }));
  return { status: "issued", license, google };
}

module.exports = { fulfil, isPhonePlan };
