// Special subscription requests ("I'm a special person to the owner — can I get a discount?").
//   POST /api/request { device, message }      → saves the request
//   GET  /api/request?device=<id>              → latest status: none | pending | approved (percent, licence) | declined
const { cors, body } = require("./_razorpay");
const { configured, save, load, validDevice, latestDecision } = require("./_store");

module.exports = async (req, res) => {
  if (cors(req, res)) return;
  if (!configured()) return res.status(503).json({ error: "Requests aren't available right now." });

  if (req.method === "GET") {
    const device = String((req.query && req.query.device) || new URL(req.url, "http://x").searchParams.get("device") || "");
    if (!validDevice(device)) return res.status(400).json({ error: "Open this from the PadhaiLock app" });
    try {
      const [reqs, decision] = await Promise.all([load(`requests/${device}`, 1), latestDecision(device)]);
      const last = reqs[0];
      if (!last) return res.status(200).json({ status: "none" });
      // A decision only answers the request made before it.
      if (!decision || new Date(decision.at) < new Date(last.at)) return res.status(200).json({ status: "pending", at: last.at });
      return res.status(200).json({
        status: decision.decision, percent: decision.percent || 0, license: decision.license || null, note: decision.note || "",
      });
    } catch (e) {
      console.error("request status failed:", e.message);
      return res.status(500).json({ error: "Couldn't check right now." });
    }
  }

  if (req.method !== "POST") return res.status(405).json({ error: "Use GET or POST" });
  const b = body(req);
  const device = String(b.device || "");
  const message = String(b.message || "").trim();
  if (!validDevice(device)) return res.status(400).json({ error: "Open this from the PadhaiLock app" });
  if (message.length < 3 || message.length > 1000) return res.status(400).json({ error: "Please write 3–1000 characters." });
  try {
    const earlier = await load(`requests/${device}`, 10);
    const today = earlier.filter((r) => Date.now() - new Date(r.at) < 86_400_000).length;
    if (today >= 3) return res.status(429).json({ error: "You've sent 3 requests today. Please wait for an answer." });
    await save(`requests/${device}`, { device, message });
    return res.status(200).json({ ok: true, status: "pending" });
  } catch (e) {
    console.error("request save failed:", e.message);
    return res.status(500).json({ error: "Couldn't send right now. Please try again later." });
  }
};
