// POST /api/recover  { device: "<install id>" }
// Re-issues the code of a Family/Solo plan that was paid through Razorpay from this phone, for the time
// that is left (e.g. the browser was closed before the code reached the app). Codes only work on that phone.
const { cors, client, body, PLANS } = require("./_razorpay");
const { issue } = require("./_license");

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

module.exports = async (req, res) => {
  if (cors(req, res)) return;
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST" });
  const device = String(body(req).device || "");
  if (!/^[a-f0-9-]{16,64}$/.test(device)) return res.status(400).json({ error: "Missing device" });
  try {
    const rzp = client();
    const orders = [];
    for (let skip = 0; skip < 500; skip += 100) {   // newest first
      const page = await rzp.orders.all({ count: 100, skip });
      orders.push(...page.items);
      if (page.items.length < 100) break;
    }
    const best = pick(orders, device);
    if (!best) return res.status(404).json({ error: "No paid plan found for this phone" });
    const o = best.order;
    const license = issue({ institute: o.notes.plan.startsWith("solo_") ? "Solo plan" : "Family plan", seats: 1,
      days: Math.max(1, Math.ceil((best.ends - Date.now()) / DAY_MS)), ref: `fam:${device}:${o.id}` });
    return res.status(200).json({ code: license.code, expires: license.expires });
  } catch (e) {
    console.error("recover failed:", e.statusCode, e.error?.description || e.message);
    return res.status(500).json({ error: "Could not check payments right now" });
  }
};
module.exports.pick = pick;
