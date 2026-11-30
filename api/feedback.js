// POST /api/feedback { message } — anonymous: only the message (and the time) is kept.
// No name, phone, device id or IP address is stored.
const { cors, body } = require("./_razorpay");
const { configured, save } = require("./_store");

module.exports = async (req, res) => {
  if (cors(req, res)) return;
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST" });
  const message = String(body(req).message || "").trim();
  if (message.length < 3) return res.status(400).json({ error: "Please write a little more." });
  if (message.length > 2000) return res.status(400).json({ error: "Please keep it under 2000 characters." });
  if (!configured()) return res.status(503).json({ error: "Feedback isn't available right now." });
  try {
    await save("feedback", { message });
    return res.status(200).json({ ok: true });
  } catch (e) {
    console.error("feedback save failed:", e.message);
    return res.status(500).json({ error: "Couldn't send right now. Please try again later." });
  }
};
