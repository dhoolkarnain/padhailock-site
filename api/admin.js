// Owner-only (header x-admin-token = ADMIN_TOKEN).
//   GET  /api/admin                                   → { requests: [...with latest decision], feedback: [...] }
//   POST /api/admin { device, percent, decision, note } → decide a special request
//        decision "approved" with percent 1–99 → the app shows the discounted Family plan price
//        decision "approved" with percent 100  → a free 1-year Family plan code for that phone (applied automatically)
//        decision "declined"
//   POST /api/admin { action: "reviewer" }             → a 90-day licence code for Google Play's app reviewers
//        (not tied to a phone, so share it only in Play Console's "Sign in details")
const { cors, body } = require("./_razorpay");
const { configured, save, load, validDevice, latestDecision, isAdmin } = require("./_store");
const { issue } = require("./_license");

module.exports = async (req, res) => {
  if (cors(req, res)) return;
  if (!isAdmin(req)) return res.status(401).json({ error: "Wrong or missing admin token" });
  if (!configured()) return res.status(503).json({ error: "Blob storage is not connected (BLOB_READ_WRITE_TOKEN)" });

  try {
    if (req.method === "GET") {
      const all = await load("requests", 300);
      const byDevice = new Map();
      for (const r of all) if (!byDevice.has(r.device)) byDevice.set(r.device, r);   // newest per phone
      const requests = await Promise.all([...byDevice.values()].map(async (r) => {
        const d = await latestDecision(r.device);
        return { device: r.device, message: r.message, at: r.at, decision: d && new Date(d.at) >= new Date(r.at) ? d : null };
      }));
      const feedback = (await load("feedback", 300)).map((f) => ({ message: f.message, at: f.at }));
      return res.status(200).json({ requests, feedback });
    }

    if (req.method !== "POST") return res.status(405).json({ error: "Use GET or POST" });
    const b = body(req);
    if (b.action === "reviewer") {
      const l = issue({ institute: "Play review", seats: 1, days: 90, ref: `review:${Date.now()}` });
      return res.status(200).json({ ok: true, code: l.code, expires: l.expires });
    }
    const device = String(b.device || "");
    if (!validDevice(device)) return res.status(400).json({ error: "Bad device" });
    const decision = b.decision === "declined" ? "declined" : "approved";
    const percent = decision === "approved" ? Math.round(Number(b.percent)) : 0;
    if (decision === "approved" && !(percent >= 1 && percent <= 100)) return res.status(400).json({ error: "Discount must be 1–100%" });
    const note = String(b.note || "").slice(0, 300);
    let license = null;
    if (percent === 100) {
      license = issue({ institute: "Family plan", seats: 1, days: 365, ref: `fam:${device}:gift${Date.now()}` }).code;
    }
    await save(`decisions/${device}`, { device, decision, percent, note, license });
    return res.status(200).json({ ok: true, decision, percent, licenseIssued: !!license });
  } catch (e) {
    console.error("admin failed:", e.message);
    return res.status(500).json({ error: "Server error: " + e.message });
  }
};
