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
  const notes = { plan: b.plan };
  if (amount === null) {
    amount = Number(b.amount);
    const name = String(b.name || "").trim().slice(0, 100);
    if (!Number.isInteger(amount) || amount < 100) return res.status(400).json({ error: "Amount must be at least 100 paise (₹1)" });
    if (amount > 50_00_000_00) return res.status(400).json({ error: "Amount too large" });   // ₹50 lakh safety cap
    if (!name) return res.status(400).json({ error: "Institute name is required" });
    notes.institute = name;
  }

  try {
    const { id: keyId } = keys();
    const order = await client().orders.create({
      amount,
      currency: "INR",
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
    const msg = status === 401 ? "Payment service authentication failed" : "Could not create the order";
    console.error("create-order failed:", e.statusCode, e.error?.description || e.message);
    return res.status(status).json({ error: msg });
  }
};
