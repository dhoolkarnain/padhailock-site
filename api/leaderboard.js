// Live weekly leaderboard (opt-in).
//   GET  /api/leaderboard?device=<install id>   -> { week, endsAt, total, top: [{rank,nick,cc,minutes}], me: {rank,minutes,nick} | null }
//   POST /api/leaderboard { device, nick, cc, minutes }   (join or update; minutes = focus minutes this week)
//   POST /api/leaderboard { device, leave: true }          (remove me)
// Only a nickname, a country code and this week's minutes are kept. The install id is never stored: a one-way
// hash of it is. Each entry is one file whose NAME holds the data, so the board is a single cheap listing:
//   lb/<week>/<minutes, 5 digits>~<hash>~<nick>~<cc>
const crypto = require("crypto");
const { put, list, del } = require("@vercel/blob");
const { cors, body } = require("./_razorpay");
const { configured, validDevice } = require("./_store");

const MAX_WEEK_MIN = 7 * 16 * 60;   // nobody studies more than 16 h a day

/** ISO week key like "2026-W51" and when it ends (Monday 00:00 UTC). */
function weekOf(now = new Date()) {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const day = d.getUTCDay() || 7;
  const monday = new Date(d); monday.setUTCDate(d.getUTCDate() - day + 1);
  const thursday = new Date(monday); thursday.setUTCDate(monday.getUTCDate() + 3);
  const year = thursday.getUTCFullYear();
  const jan1 = new Date(Date.UTC(year, 0, 1));
  const week = Math.ceil(((thursday - jan1) / 86_400_000 + 1) / 7);
  const ends = new Date(monday); ends.setUTCDate(monday.getUTCDate() + 7);
  return { key: `${year}-W${String(week).padStart(2, "0")}`, endsAt: ends.toISOString(), daysSoFar: day };
}

const hashOf = (device) => crypto.createHash("sha256").update("padhailock-lb:" + device).digest("hex").slice(0, 16);

const BAD = /(fuck|shit|bitch|cunt|dick|porn|sex|nazi|rape|asshole|bastard|slut|whore|madarchod|bhosd|chutiya|gand|lund|randi|harami)/i;
/** 2–16 letters, digits, spaces, _ or - ; nothing rude. Returns the clean nickname or null. */
function cleanNick(s) {
  const n = String(s || "").trim().replace(/\s+/g, " ");
  if (!/^[A-Za-z0-9 _-]{2,16}$/.test(n) || BAD.test(n.replace(/[ _-]/g, ""))) return null;
  return n;
}
const cleanCc = (s) => (/^[A-Za-z]{2}$/.test(String(s || "")) ? String(s).toUpperCase() : "XX");

/** Parse "lb/<week>/<min>~<hash>~<nick>~<cc>" into an entry. */
function parse(pathname) {
  const f = pathname.split("/").pop().replace(/\.json$/, "");
  const [min, hash, nick, cc] = f.split("~");
  if (!/^\d{5}$/.test(min || "") || !hash || !nick) return null;
  return { minutes: parseInt(min, 10), hash, nick: nick.replace(/_/g, " "), cc: cc || "XX", pathname };
}

async function entries(week) {
  const out = [];
  let cursor;
  do {
    const r = await list({ prefix: `lb/${week}/`, cursor, limit: 1000 });
    for (const b of r.blobs) { const e = parse(b.pathname); if (e) out.push({ ...e, url: b.url }); }
    cursor = r.hasMore ? r.cursor : undefined;
  } while (cursor && out.length < 20000);
  // Highest minutes first; earlier finisher wins a tie (name order is stable enough).
  out.sort((a, b) => b.minutes - a.minutes || (a.pathname < b.pathname ? -1 : 1));
  return out;
}

function view(all, hash, week) {
  const top = all.slice(0, 50).map((e, i) => ({ rank: i + 1, nick: e.nick, cc: e.cc, minutes: e.minutes, me: e.hash === hash }));
  const i = all.findIndex((e) => e.hash === hash);
  return { week: week.key, endsAt: week.endsAt, total: all.length, top, me: i < 0 ? null : { rank: i + 1, minutes: all[i].minutes, nick: all[i].nick } };
}

module.exports = async (req, res) => {
  if (cors(req, res)) return;
  if (!configured()) return res.status(503).json({ error: "The leaderboard isn't available right now." });
  const week = weekOf();
  try {
    if (req.method === "GET") {
      const device = String(req.query.device || "");
      const hash = validDevice(device) ? hashOf(device) : "";
      res.setHeader("Cache-Control", "no-store");
      return res.status(200).json(view(await entries(week.key), hash, week));
    }
    if (req.method !== "POST") return res.status(405).json({ error: "Use GET or POST" });
    const b = body(req);
    if (!validDevice(b.device)) return res.status(400).json({ error: "Bad request" });
    const hash = hashOf(b.device);
    let all = await entries(week.key);
    const mine = all.filter((e) => e.hash === hash);
    if (b.leave) {
      if (mine.length) await del(mine.map((e) => e.url));
      return res.status(200).json(view(all.filter((e) => e.hash !== hash), hash, week));
    }
    const nick = cleanNick(b.nick);
    if (!nick) return res.status(400).json({ error: "Nickname: 2–16 letters or digits, nothing rude." });
    // Believable minutes only: at most 16 h a day for the days of this week so far, never less than before.
    const cap = Math.min(MAX_WEEK_MIN, week.daysSoFar * 16 * 60);
    let minutes = Math.max(0, Math.min(cap, Math.floor(Number(b.minutes) || 0)));
    const before = mine.reduce((m, e) => Math.max(m, e.minutes), 0);
    minutes = Math.max(minutes, before);
    const path = `lb/${week.key}/${String(minutes).padStart(5, "0")}~${hash}~${nick.replace(/ /g, "_")}~${cleanCc(b.cc)}`;
    await put(path, "1", { access: "public", addRandomSuffix: false, allowOverwrite: true, contentType: "text/plain" });
    const stale = mine.filter((e) => e.pathname !== path).map((e) => e.url);
    if (stale.length) await del(stale);
    all = await entries(week.key);
    return res.status(200).json(view(all, hash, week));
  } catch (e) {
    console.error("leaderboard failed:", e.message);
    return res.status(500).json({ error: "The leaderboard couldn't load. Please try again." });
  }
};
module.exports.weekOf = weekOf; module.exports.cleanNick = cleanNick; module.exports.parse = parse;
