// Live leaderboard (opt-in) for the last hour, last 24 hours, last 7 days and last 30 days.
//   GET  /api/leaderboard?device=<install id>&period=h|d|w|m
//        -> { period, endsAt, total, top: [{rank,nick,cc,minutes,me}], me: {rank,minutes,nick} | null }
//   POST /api/leaderboard { device, nick, cc, h, d, w, m, period }   (join or update; h/d/w/m = focus minutes in those windows)
//   POST /api/leaderboard { device, nick, cc, minutes }               (older app versions: minutes since Monday, counted as 7 days)
//   POST /api/leaderboard { device, leave: true }                     (remove me)
// Only a nickname, a country code and four minute totals are kept. The install id is never stored: a one-way
// hash of it is. Each student is one file whose NAME holds the data, so the board is a single cheap listing:
//   lb2/<hash>~<nick>~<cc>~<h>~<d>~<w>~<m>~<time of last update, ms>
// A total only counts while its window is still open: a student who last reported 3 hours ago has 0 in "1 hour".
const crypto = require("crypto");
const { cors, body } = require("./_razorpay");
const { configured, validDevice, put, list, del } = require("./_store");

const HOUR = 3_600_000;
/** period key -> window length and the most anyone can believably study in it (16 h a day). */
const PERIODS = {
  h: { ms: HOUR, cap: 60 },
  d: { ms: 24 * HOUR, cap: 16 * 60 },
  w: { ms: 7 * 24 * HOUR, cap: 7 * 16 * 60 },
  m: { ms: 30 * 24 * HOUR, cap: 30 * 16 * 60 },
};
const ORDER = ["h", "d", "w", "m"];
const KEEP_MS = 35 * 24 * HOUR;   // an entry nobody updated for this long is dropped

const hashOf = (device) => crypto.createHash("sha256").update("padhailock-lb:" + device).digest("hex").slice(0, 16);

const BAD = /(fuck|shit|bitch|cunt|dick|porn|sex|nazi|rape|asshole|bastard|slut|whore|madarchod|bhosd|chutiya|gand|lund|randi|harami)/i;
/** 2–16 letters, digits, spaces, _ or - ; nothing rude. Returns the clean nickname or null. */
function cleanNick(s) {
  const n = String(s || "").trim().replace(/\s+/g, " ");
  if (!/^[A-Za-z0-9 _-]{2,16}$/.test(n) || BAD.test(n.replace(/[ _-]/g, ""))) return null;
  return n;
}
const cleanCc = (s) => (/^[A-Za-z]{2}$/.test(String(s || "")) ? String(s).toUpperCase() : "XX");
const periodOf = (s) => (PERIODS[s] ? s : "w");

/** Parse "lb2/<hash>~<nick>~<cc>~<h>~<d>~<w>~<m>~<at>" into an entry. */
function parse(pathname) {
  const f = pathname.split("/").pop().replace(/\.json$/, "");
  const [hash, nick, cc, h, d, w, m, at] = f.split("~");
  const nums = [h, d, w, m, at].map((x) => (/^\d{1,14}$/.test(x || "") ? parseInt(x, 10) : NaN));
  if (!hash || !nick || nums.some(Number.isNaN)) return null;
  return { hash, nick: nick.replace(/_/g, " "), cc: cc || "XX", h: nums[0], d: nums[1], w: nums[2], m: nums[3], at: nums[4], pathname };
}

/** Minutes a student has in a window right now: 0 once the window has fully passed since their last update. */
const minutesIn = (e, key, now) => (now - e.at >= PERIODS[key].ms ? 0 : e[key]);

/** Monday 00:00 UTC of an ISO week key like "2026-W51". */
function mondayOf(weekKey) {
  const m = /^(\d{4})-W(\d{2})$/.exec(weekKey || "");
  if (!m) return null;
  const jan4 = new Date(Date.UTC(+m[1], 0, 4));
  const mon = new Date(jan4); mon.setUTCDate(jan4.getUTCDate() - ((jan4.getUTCDay() || 7) - 1) + (+m[2] - 1) * 7);
  return mon.getTime();
}

/**
 * Entries from the first, weekly-only leaderboard ("lb/<week>/<minutes>~<hash>~<nick>~<cc>"). Older app versions
 * still send only "minutes since Monday", and students who haven't updated yet keep their old score: it counts as
 * their 7-day and 30-day total, measured from the Monday that week began, until their phone reports again.
 */
function parseLegacy(pathname) {
  const parts = pathname.split("/");
  const at = mondayOf(parts[1]);
  const [min, hash, nick, cc] = (parts[2] || "").replace(/\.json$/, "").split("~");
  if (at === null || !/^\d{5}$/.test(min || "") || !hash || !nick) return null;
  const w = Math.min(PERIODS.w.cap, parseInt(min, 10));
  return { hash, nick: nick.replace(/_/g, " "), cc: cc || "XX", h: 0, d: 0, w, m: w, at, pathname, legacy: true };
}

async function legacyEntries() {
  const newest = new Map();   // one per student: the most recent week
  (await list("lb/")).forEach((k) => {
    const e = parseLegacy(k);
    if (e && (!newest.has(e.hash) || e.at > newest.get(e.hash).at)) newest.set(e.hash, e);
  });
  return [...newest.values()];
}

async function entries() {
  const current = (await list("lb2/")).map(parse).filter(Boolean);
  const have = new Set(current.map((e) => e.hash));
  return current.concat((await legacyEntries()).filter((e) => !have.has(e.hash)));
}

/** The board for one period: students with minutes, most first; ties go to whoever reported first. */
function view(all, hash, period, now = Date.now()) {
  const rows = all.map((e) => ({ e, minutes: minutesIn(e, period, now) }));
  const ranked = rows.filter((r) => r.minutes > 0).sort((a, b) => b.minutes - a.minutes || a.e.at - b.e.at || (a.e.hash < b.e.hash ? -1 : 1));
  const top = ranked.slice(0, 50).map((r, i) => ({ rank: i + 1, nick: r.e.nick, cc: r.e.cc, minutes: r.minutes, me: r.e.hash === hash }));
  const i = ranked.findIndex((r) => r.e.hash === hash);
  const mine = rows.find((r) => r.e.hash === hash);
  return {
    period,
    endsAt: new Date(now + PERIODS[period].ms).toISOString(),
    total: all.length,
    top,
    me: mine ? { rank: i < 0 ? null : i + 1, minutes: mine.minutes, nick: mine.e.nick } : null,
  };
}

/** Clean up what a phone sent: whole minutes, never more than the window allows, never less than a shorter window. */
function totals(b) {
  const given = {};
  ORDER.forEach((k) => { if (b[k] !== undefined) given[k] = Math.floor(Number(b[k]) || 0); });
  if (!Object.keys(given).length) {
    // Older app: only "minutes since Monday". Count it as 7 days (and so as 30 days).
    const old = Math.floor(Number(b.minutes) || 0);
    given.w = old; given.m = old; given.h = 0; given.d = 0;
  }
  const out = {};
  let floor = 0;
  ORDER.forEach((k) => { out[k] = Math.max(floor, Math.max(0, Math.min(PERIODS[k].cap, given[k] || 0))); floor = out[k]; });
  return out;
}

module.exports = async (req, res) => {
  if (cors(req, res)) return;
  if (!configured()) return res.status(503).json({ error: "The leaderboard isn't available right now." });
  try {
    if (req.method === "GET") {
      const device = String(req.query.device || "");
      const hash = validDevice(device) ? hashOf(device) : "";
      res.setHeader("Cache-Control", "no-store");
      return res.status(200).json(view(await entries(), hash, periodOf(String(req.query.period || ""))));
    }
    if (req.method !== "POST") return res.status(405).json({ error: "Use GET or POST" });
    const b = body(req);
    if (!validDevice(b.device)) return res.status(400).json({ error: "Bad request" });
    const hash = hashOf(b.device);
    const period = periodOf(String(b.period || ""));
    const now = Date.now();
    let all = await entries();
    const mine = all.filter((e) => e.hash === hash);
    if (b.leave) {
      // Remove every file of mine, including old weekly ones the list may not show because a newer file hides them.
      const old = (await list("lb/")).filter((k) => (k.split("/")[2] || "").split("~")[1] === hash);
      if (mine.length || old.length) await del(mine.map((e) => e.pathname).concat(old));
      return res.status(200).json(view(all.filter((e) => e.hash !== hash), hash, period, now));
    }
    const nick = cleanNick(b.nick);
    if (!nick) return res.status(400).json({ error: "Nickname: 2–16 letters or digits, nothing rude." });
    const t = totals(b);
    const path = `lb2/${hash}~${nick.replace(/ /g, "_")}~${cleanCc(b.cc)}~${t.h}~${t.d}~${t.w}~${t.m}~${now}`;
    await put(path, "1");
    // Drop my older file, and anyone nobody has updated for over a month.
    // (this also retires my old weekly file, now that my totals are in the new format)
    const stale = all.filter((e) => e.hash === hash || now - e.at > KEEP_MS).map((e) => e.pathname).filter((p) => p !== path);
    (await list("lb/")).forEach((k) => { if ((k.split("/")[2] || "").split("~")[1] === hash && !stale.includes(k)) stale.push(k); });
    if (stale.length) await del(stale);
    all = all.filter((e) => !stale.includes(e.pathname)).concat(parse(path));
    return res.status(200).json(view(all, hash, period, now));
  } catch (e) {
    console.error("leaderboard failed:", e.message);
    return res.status(500).json({ error: "The leaderboard couldn't load. Please try again." });
  }
};
module.exports.parseLegacy = parseLegacy; module.exports.mondayOf = mondayOf; module.exports.cleanNick = cleanNick; module.exports.parse = parse; module.exports.view = view; module.exports.totals = totals;
