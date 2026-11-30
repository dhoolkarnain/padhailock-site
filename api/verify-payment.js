// POST /api/verify-payment  { razorpay_order_id, razorpay_payment_id, razorpay_signature }
// Success only if HMAC-SHA256(order_id + "|" + payment_id, KEY_SECRET) equals the signature.
const crypto = require("crypto");
const { cors, keys, body } = require("./_razorpay");

module.exports = async (req, res) => {
  if (cors(req, res)) return;
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST" });

  const { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: signature } = body(req);
  if (!orderId || !paymentId || !signature) return res.status(400).json({ verified: false, error: "Missing payment fields" });

  let secret;
  try { secret = keys().secret; } catch (e) { return res.status(500).json({ verified: false, error: "Payment service not configured" }); }

  const expected = crypto.createHmac("sha256", secret).update(`${orderId}|${paymentId}`).digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(String(signature), "utf8");
  const ok = a.length === b.length && crypto.timingSafeEqual(a, b);   // constant-time compare

  if (!ok) return res.status(400).json({ verified: false, error: "Signature mismatch — payment not confirmed" });
  return res.status(200).json({ verified: true, order_id: orderId, payment_id: paymentId });
};
