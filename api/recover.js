// POST /api/recover  { device: "<install id>" }
// Re-issues the code of a Family/Solo plan that was paid through Razorpay from this phone, for the time
// that is left (e.g. the browser was closed before the code reached the app). Codes only work on that phone.
const { cors, client, body, PLANS } = require("./_razorpay");
const { issue } = require("./_license");
const { reportExternalTransaction } = require("./_google");

const DAY_MS = 86_400_000;

/** The paid order for this phone with the latest end date, or null. Exported for tests. */
function pick(orders, device, now = Date.now()) {
  let best = null;
  for (const o of orders) {
    const plan = o.notes && PLANS[o.notes.plan];
    if (!plan || !plan.days || o.status !== "paid" || o.notes.device !== device) continue;
    const ends = o.created_at * 1000 + plan.days * DAY_MS;
    if (ends > now && (!best || ends > best.ends)) best = { order: o, ends };
  }
  return best;
}

/**
 * This phone's orders where money was authorised but never captured (the browser closed before the pay page
 * could confirm): capture it now, so the buyer gets the plan instead of losing the payment.
 */
async function settle(rzp, orders, device) {
  const open = orders.filter((o) => o.status === "attempted" && o.notes && o.notes.device === device && PLANS[o.notes.plan]);
  for (const o of open.slice(0, 5)) {
    try {
      const p = (await rzp.orders.fetchPayments(o.id)).items.find((x) => x.status === "authorized" && x.amount === o.amount);
      if (!p) continue;
      await rzp.payments.capture(p.id, p.amount, p.currency);
      o.status = "paid";
    } catch (e) { console.error("capture failed:", o.id, e.error?.description || e.message); }
  }
}

const MAX_PHONES = 3;   // one paid plan can be restored on up to 3 different phones (new phone, reinstall)

/**
 * Restore a Razorpay-paid Family/Solo plan on a NEW phone or after reinstalling, using the payment ID from the
 * receipt ("pay_…"). The plan keeps its original end date; the code is tied to this phone.
 */
async function restoreByPayment(rzp, paymentId, device, res) {
  if (!/^pay_[A-Za-z0-9]{8,30}$/.test(paymentId)) return res.status(400).json({ error: "Payment ID looks like pay_AbC123… (see your receipt)" });
  let pay, o;
  try { pay = await rzp.payments.fetch(paymentId); o = await rzp.orders.fetch(pay.order_id); }
  catch { return res.status(404).json({ error: "We could not find that payment" }); }
  const plan = o.notes && PLANS[o.notes.plan];
  if (!plan || !plan.days || !/^(family|solo)_/.test(o.notes.plan) || !["captured", "authorized"].includes(pay.status))
    return res.status(404).json({ error: "That payment is not a paid Family or Solo plan" });
  const ends = o.created_at * 1000 + plan.days * DAY_MS;
  if (ends <= Date.now()) return res.status(410).json({ error: "That plan period has ended" });
  const { configured, load, save } = require("./_store");
  if (configured()) {
    const done = (await load("restores", 500)).filter((r) => r.order === o.id);
    const phones = new Set(done.map((r) => r.device));
    const all = new Set([...phones, o.notes.device].filter(Boolean));
    if (!all.has(device) && all.size >= MAX_PHONES)
      return res.status(429).json({ error: "This plan was already restored on 3 phones. Write to padhailock@yahoo.com." });
    if (!phones.has(device) && o.notes.device !== device) await save("restores", { order: o.id, device });
  }
  const license = issue({ institute: o.notes.plan.startsWith("solo_") ? "Solo plan" : "Family plan", seats: 1,
    days: Math.max(1, Math.ceil((ends - Date.now()) / DAY_MS)), ref: `fam:${device}:${o.id}` });
  return res.status(200).json({ code: license.code, expires: license.expires });
}

module.exports = async (req, res) => {
  if (cors(req, res)) return;
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST" });
  const device = String(body(req).device || "");
  if (!/^[a-f0-9-]{16,64}$/.test(device)) return res.status(400).json({ error: "Missing device" });
  try {
    const rzp = client();
    const paymentId = String(body(req).payment_id || "").trim();
    if (paymentId) return await restoreByPayment(rzp, paymentId, device, res);
    const orders = [];
    for (let skip = 0; skip < 500; skip += 100) {   // newest first
      const page = await rzp.orders.all({ count: 100, skip });
      orders.push(...page.items);
      if (page.items.length < 100) break;
    }
    await settle(rzp, orders, device);
    const best = pick(orders, device);
    if (!best) return res.status(404).json({ error: "No paid plan found for this phone" });
    const o = best.order;
    const license = issue({ institute: o.notes.plan.startsWith("solo_") ? "Solo plan" : "Family plan", seats: 1,
      days: Math.max(1, Math.ceil((best.ends - Date.now()) / DAY_MS)), ref: `fam:${device}:${o.id}` });
    // Google must hear of choice-screen sales even if the pay page never confirmed; a repeat is ignored.
    const utoken = [0, 1, 2, 3].map((i) => o.notes["ut" + i] || "").join("");
    if (utoken) {
      const google = await reportExternalTransaction({ externalTransactionToken: utoken, orderId: o.id, amountPaise: o.amount, paidAt: o.created_at * 1000 });
      if (google.startsWith("failed")) console.error("google report:", google, o.id);
    }
    return res.status(200).json({ code: license.code, expires: license.expires });
  } catch (e) {
    console.error("recover failed:", e.statusCode, e.error?.description || e.message);
    return res.status(500).json({ error: "Could not check payments right now" });
  }
};
module.exports.pick = pick;
module.exports.settle = settle;
