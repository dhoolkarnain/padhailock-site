// POST /api/razorpay-webhook — Razorpay tells us a payment went through, even if the buyer closed the browser.
// Set up once in the Razorpay dashboard: Settings → Webhooks → add this URL (https://padhailock.com/api/razorpay-webhook),
// a secret of your own choosing (also saved here as RAZORPAY_WEBHOOK_SECRET), and the event "order.paid".
// The signature is checked on the exact bytes Razorpay sent; anything unsigned is refused.
const crypto = require("crypto");
const { fulfil } = require("./_fulfil");

function signatureOk(raw, given, secret) {
  const expected = crypto.createHmac("sha256", secret).update(raw).digest("hex");
  const a = Buffer.from(expected, "utf8"), b = Buffer.from(String(given || ""), "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST" });
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!secret) return res.status(503).json({ error: "Webhook not configured" });
  const raw = typeof req.body === "string" ? req.body : JSON.stringify(req.body || {});
  if (!signatureOk(raw, req.headers["x-razorpay-signature"], secret)) return res.status(400).json({ error: "Bad signature" });

  let evt;
  try { evt = JSON.parse(raw); } catch { return res.status(400).json({ error: "Bad body" }); }
  if (evt.event !== "order.paid") return res.status(200).json({ ignored: evt.event || true });
  const order = evt.payload && evt.payload.order && evt.payload.order.entity;
  if (!order || !order.id) return res.status(400).json({ error: "No order" });
  try {
    const r = await fulfil(order);
    return res.status(200).json({ ok: true, status: r.status });
  } catch (e) {
    console.error("webhook fulfil failed:", e.message);
    return res.status(500).json({ error: "Could not process" });   // Razorpay tries again later
  }
};
module.exports.signatureOk = signatureOk;
