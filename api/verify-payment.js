// POST /api/verify-payment  { razorpay_order_id, razorpay_payment_id, razorpay_signature }
// Success only if HMAC-SHA256(order_id + "|" + payment_id, KEY_SECRET) equals the signature.
const crypto = require("crypto");
const { cors, keys, client, body } = require("./_razorpay");
const { issue, seatsFor } = require("./_license");
const { PLANS } = require("./_razorpay");
const { reportExternalTransaction } = require("./_google");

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
  // Paid Institute plan: issue the licence code the institute enters in PadhaiLock (Parent → Plan).
  // Amount and name are read back from Razorpay, not from the browser.
  let license = null, licenseStatus = "not an institute payment", google;
  try {
    const rzp = client();
    let order = await rzp.orders.fetch(orderId);
    // If the account doesn't auto-capture, take the authorised money now; otherwise no licence could be issued.
    if (order.status !== "paid") {
      const p = await rzp.payments.fetch(paymentId);
      if (p.order_id === orderId && p.status === "authorized") {
        await rzp.payments.capture(paymentId, p.amount, p.currency);
        order = await rzp.orders.fetch(orderId);
      }
    }
    if (order.notes && order.notes.plan === "institute" && order.status === "paid") {
      licenseStatus = "issued";
      license = issue({ institute: order.notes.institute || "Institute", seats: seatsFor(order.amount_paid || order.amount, order.currency), ref: orderId });
    } else if (order.notes && PLANS[order.notes.plan] && /^(family|solo)_/.test(order.notes.plan) && order.status === "paid") {
      // Family plan bought in the app: a code that works only on the buyer's phone, plus Google's report.
      licenseStatus = "issued";
      license = issue({ institute: order.notes.plan.startsWith("solo_") ? "Solo plan" : "Family plan", seats: 1, days: PLANS[order.notes.plan].days, ref: `fam:${order.notes.device}:${orderId}` });
      const utoken = [0, 1, 2, 3].map((i) => order.notes["ut" + i] || "").join("");
      google = await reportExternalTransaction({ externalTransactionToken: utoken, orderId, amountPaise: order.amount_paid || order.amount });
      if (google.startsWith("failed")) console.error("google report:", google, orderId);
    }
  } catch (e) {
    console.error("licence issue failed:", e.message);
    // Tell the admin which setting is wrong (never the key itself).
    licenseStatus = /not configured/.test(e.message) ? "LICENSE_PRIVATE_KEY missing on server"
      : /DECODER|asn1|key/i.test(e.message) ? "LICENSE_PRIVATE_KEY is not a valid key (check it was pasted exactly)"
      : "could not read the order from Razorpay";   // payment is still confirmed; licence can be issued by email
  }
  return res.status(200).json({ verified: true, order_id: orderId, payment_id: paymentId, license, license_status: licenseStatus, google_report: google });
};
