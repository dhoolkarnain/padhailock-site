// POST /api/create-order  { plan: "family_yearly" }  or  { plan: "institute", amount: <paise>, name: "<institute>" }
// → { order_id, amount, currency, key_id, label }
const { PLANS, cors, keys, client, body } = require("./_razorpay");

module.exports = async (req, res) => {
  if (cors(req, res)) return;
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST" });

  const b = body(req);
  const plan = PLANS[b.plan];
  if (!plan) return res.status(400).json({ error: "Unknown plan" });

  let amount = plan.amount;
  let currency = "INR";
  const notes = { plan: b.plan };
  if (amount === null) {
    amount = Number(b.amount);
    currency = b.currency === "USD" ? "USD" : "INR";            // international buyers pay in US dollars
    const name = String(b.name || "").trim().slice(0, 100);
    const { minimumAmount } = require("./_license");
    const sym = currency === "USD" ? "$" : "₹";
    if (!Number.isInteger(amount) || amount < minimumAmount(currency))
      return res.status(400).json({ error: `The minimum invoice is ${sym}${minimumAmount(currency) / 100} (20 students)` });
    if (amount > (currency === "USD" ? 10_000_000 : 50_00_000_00)) return res.status(400).json({ error: "Amount too large" });   // $100,000 / ₹50 lakh safety cap
    if (!name) return res.status(400).json({ error: "Institute name is required" });
    notes.institute = name;
  }
  if (b.plan.startsWith("family_") || b.plan.startsWith("solo_")) {
    // The phone's install id (the licence works only there) and Google's choice-screen token (for reporting).
    const device = String(b.device || "");
    if (!/^[a-f0-9-]{16,64}$/.test(device)) return res.status(400).json({ error: "Open this page from the PadhaiLock app" });
    notes.device = device;
    // Owner-approved special discount for this phone (decided on the admin page). 100% gifts never reach payment.
    try {
      const { configured, latestDecision } = require("./_store");
      if (configured()) {
        const d = await latestDecision(device);
        if (d && d.decision === "approved" && d.percent > 0 && d.percent < 100) {
          amount = Math.max(100, Math.round(amount * (100 - d.percent) / 100));
          notes.discount = String(d.percent);
        }
      }
    } catch (e) { console.error("discount lookup failed:", e.message); }
    const token = String(b.utoken || "").slice(0, 1020);                  // Razorpay notes: max 256 chars each
    for (let i = 0; i * 255 < token.length; i++) notes["ut" + i] = token.slice(i * 255, (i + 1) * 255);
  }

  try {
    const { id: keyId } = keys();
    const order = await client().orders.create({
      amount,
      currency,
      receipt: `pl_${Date.now()}`,
      notes,
    });
    return res.status(200).json({
      order_id: order.id, amount: order.amount, currency: order.currency,
      key_id: keyId,                         // public key id only — the secret never leaves the server
      label: plan.label,
    });
  } catch (e) {
    const status = e.statusCode === 401 ? 401 : 500;
    const intl = currency === "USD" && /international|currency/i.test(e.error?.description || "");
    const msg = status === 401 ? "Payment service authentication failed"
      : intl ? "International (USD) payments are not switched on yet. Please write to padhailock@yahoo.com." : "Could not create the order";
    console.error("create-order failed:", e.statusCode, e.error?.description || e.message);
    return res.status(status).json({ error: msg });
  }
};
