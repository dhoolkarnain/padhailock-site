// GET /api/pay-status?device=<install id> → { paid: false } or { paid: true, code, expires, order, plan, at }
// The plan this phone just paid for (written by the Razorpay webhook or the pay page). The app asks every few seconds
// after it opens the pay page, so the plan unlocks as soon as the money arrives, with or without the browser.
const { configured, getJson, validDevice } = require("./_store");

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") return res.status(405).json({ error: "Use GET" });
  const device = String((req.query || {}).device || "");
  if (!validDevice(device)) return res.status(400).json({ error: "Missing device" });
  if (!configured()) return res.status(200).json({ paid: false });
  const rec = await getJson(`paid/${device}`);
  if (!rec || !rec.license || !rec.license.code) return res.status(200).json({ paid: false });
  return res.status(200).json({ paid: true, code: rec.license.code, expires: rec.license.expires, order: rec.order, plan: rec.plan, at: rec.at });
};
