// Live leaderboard (opt-in): EVERY student who joined, ranked for the last hour, 24 hours, 7 days or 30 days.
//   GET  /api/leaderboard?device=<install id>&period=h|d|w|m
//        -> { period, now, total, top: [{rank,nick,cc,minutes,me,live,h,d,w,m}], me: {rank,minutes,nick,live,h,d,w,m} | null }
//   POST /api/leaderboard { v:3, device, nick, cc, now, s:[[begin,end],...], live, quiet, period, h,d,w,m,minutes }
//        (join or update. s = finished study sessions of the last 30 days as [begin, end] in ms; live = when the session
//         running right now began, or null; now = the phone's clock, to correct a wrong clock. h/d/w/m/minutes are the
//         older totals, kept so a website that doesn't know "s" yet still works.)
//   POST /api/leaderboard { device, nick, cc, h, d, w, m, period }    (apps that send only four totals)
//   POST /api/leaderboard { device, nick, cc, minutes }               (older app versions: minutes since Monday, counted as 7 days)
//   POST /api/leaderboard { device, leave: true }                     (remove me)
// What is kept per student: a nickname, a country code and the times of the finished study sessions of the last 30 days.
// The install id is never stored: a one-way hash of it is. The server works the four totals out each time the board is
// read, from the session times, so "last hour" really counts down and a session in progress counts while it runs.
//   lb3/<hash>                 JSON { nick, cc, at, s: [[begin,end],...], live: {from, upTo} | null }
// Older formats still read: lb2/<hash>~<nick>~<cc>~<h>~<d>~<w>~<m>~<time> (four totals in the name; a total only counts
// while its window is still open) and lb/<week>/... (the first, weekly board).
const crypto = require("crypto");
const { cors, body } = require("./_razorpay");
const { configured, validDevice, put, list, del, getJson } = require("./_store");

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
const DAY = 24 * HOUR;
const LIVE_MS = 150_000;          // a phone that reported this recently is "studying now"; later, its running session stops counting
const MAX_SESSIONS = 400;         // sessions kept per student (30 days)
const MAX_ROWS = 1000;            // rows sent back: everyone, up to this many

const hashOf = (device) => crypto.createHash("sha256").update("padhailock-lb:" + device).digest("hex").slice(0, 16);

const BAD = /(fuck|shit|bitch|cunt|dick|porn|sex|nazi|rape|asshole|bastard|slut|whore|madarchod|bhosd|chutiya|gand|lund|randi|harami)/i;
/** 2–16 letters, digits, spaces, _ or - ; nothing rude. Returns the clean nickname or null. */
function cleanNick(s) {
  const n = String(s || "").trim().replace(/\s+/g, " ");
  if (!/^[A-Za-z0-9 _-]{2,16}$/.test(n) || BAD.test(n.replace(/[ _-]/g, ""))) return null;
  return n;
}

const NOTE_MAX = 80;              // letters in a note
const NOTE_LIVE_MS = 24 * HOUR;   // a note is shown for this long after it was saved; never while its writer is studying
const BAD_WORDS = /^(fuck\w*|shit\w*|bitch\w*|cunt\w*|dick\w*|porn\w*|sex|sexy|nazi\w*|rape\w*|asshole\w*|bastard\w*|slut\w*|whore\w*|madarchod|bhosd\w*|chutiya\w*|gaand|gand|lund|randi|harami)$/i;
const BAD_RUN = /(fuck|shit|cunt|bitch|madarchod|chutiya|asshole|porn|nazi)/i;
/**
 * A short line shown under the nickname: up to 80 characters, any language, letters, digits, spaces and . , ! ? ' - : ( ) & + only,
 * nothing rude (whole words, so "Gandhi" is fine). "" means no note; null means refused.
 */
function cleanNote(s) {
  if (s === undefined || s === null) return "";
  const n = String(s).normalize("NFC").trim().replace(/\s+/g, " ");
  if (!n) return "";
  if ([...n].length > NOTE_MAX || !/^[\p{L}\p{M}\p{N} .,!?'’:()&+-]+$/u.test(n)) return null;
  const words = n.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (words.some((w) => BAD_WORDS.test(w)) || BAD_RUN.test(n.replace(/[^\p{L}]/gu, ""))) return null;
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

/** A student's record in the exact format: lb3/<hash> */
function parseExact(key, j) {
  const hash = key.split("/").pop();
  if (!hash || !j || typeof j.nick !== "string" || !Array.isArray(j.s)) return null;
  const s = j.s.filter((x) => Array.isArray(x) && Number.isFinite(x[0]) && Number.isFinite(x[1]) && x[1] > x[0]).sort((p, q) => p[0] - q[0]);
  const live = j.live && Number.isFinite(j.live.from) && Number.isFinite(j.live.upTo) ? { from: j.live.from, upTo: j.live.upTo } : null;
  return { hash, nick: j.nick, cc: j.cc || "XX", note: typeof j.note === "string" ? j.note : "", noteAt: Number(j.noteAt) || 0, at: Number(j.at) || 0, exact: true, s, live, pathname: key };
}

let cache = { at: 0, all: null };
const clearCache = () => { cache = { at: 0, all: null }; };

async function entries() {
  if (cache.all && Date.now() - cache.at < 2000) return cache.all.slice();
  const exact = (await Promise.all((await list("lb3/")).map(async (k) => parseExact(k, await getJson(k))))).filter(Boolean);
  const have = new Set(exact.map((e) => e.hash));
  const snaps = (await list("lb2/")).map(parse).filter(Boolean).filter((e) => !have.has(e.hash));
  snaps.forEach((e) => have.add(e.hash));
  const all = exact.concat(snaps, (await legacyEntries()).filter((e) => !have.has(e.hash)));
  cache = { at: Date.now(), all };
  return all.slice();
}

/** Minutes covered by the union of [begin,end] intervals (sorted by begin) inside [from, now]. Overlaps never count twice. */
function unionMinutes(ivs, from, now) {
  let total = 0, curB = null, curE = null;
  for (const [b0, e0] of ivs) {
    const b = Math.max(b0, from), e = Math.min(e0, now);
    if (e <= b) continue;
    if (curE === null || b > curE) { if (curE !== null) total += curE - curB; curB = b; curE = e; }
    else if (e > curE) curE = e;
  }
  if (curE !== null) total += curE - curB;
  return Math.floor(total / 60_000);
}

/** One student's four totals at this moment, and whether they are studying right now. */
function windowsOf(e, now) {
  const out = {};
  if (e.exact) {
    const ivs = e.s.slice();
    const studying = !!e.live && now - e.live.upTo < LIVE_MS && now >= e.live.from;
    // A session in progress counts up to now while its phone keeps reporting; if it stopped reporting, only up to its last report.
    if (e.live) { ivs.push([e.live.from, studying ? now : Math.min(now, e.live.upTo)]); ivs.sort((p, q) => p[0] - q[0]); }
    let floor = 0;
    ORDER.forEach((k) => { out[k] = Math.max(floor, Math.min(PERIODS[k].cap, unionMinutes(ivs, now - PERIODS[k].ms, now))); floor = out[k]; });
    return { ...out, studying };
  }
  ORDER.forEach((k) => { out[k] = minutesIn(e, k, now); });
  return { ...out, studying: false };
}

/**
 * The board for one period: EVERY student, most minutes first. Equal minutes share a rank (1, 2, 2, 4) and are listed
 * by nickname; students with no minutes in this period come last, all on the same rank. Everyone has a number rank.
 */
function view(all, hash, period, now = Date.now()) {
  const rows = all.filter((e) => now - e.at <= KEEP_MS).map((e) => { const w = windowsOf(e, now); return { e, w, minutes: w[period] }; });
  rows.sort((a, b) => b.minutes - a.minutes || (b.w.studying ? 1 : 0) - (a.w.studying ? 1 : 0)
    || a.e.nick.toLowerCase().localeCompare(b.e.nick.toLowerCase()) || (a.e.hash < b.e.hash ? -1 : 1));
  let prev = -1, rank = 0;
  rows.forEach((r, i) => { if (r.minutes !== prev) { rank = i + 1; prev = r.minutes; } r.rank = rank; });
  // A note is shown for 24 hours after it was saved, and not at all while its writer is studying.
  const noteOn = (r) => !!r.e.note && r.e.noteAt > 0 && now - r.e.noteAt < NOTE_LIVE_MS;
  const shape = (r) => ({ rank: r.rank, nick: r.e.nick, cc: r.e.cc, note: noteOn(r) && !r.w.studying ? r.e.note : "", minutes: r.minutes, live: r.w.studying, h: r.w.h, d: r.w.d, w: r.w.w, m: r.w.m });
  const mine = rows.find((r) => r.e.hash === hash);
  return {
    period,
    now,
    endsAt: new Date(now + PERIODS[period].ms).toISOString(),
    total: rows.length,
    top: rows.slice(0, MAX_ROWS).map((r) => ({ ...shape(r), me: r.e.hash === hash })),
    // My own note is always returned to me (so the box can show it), with when it stops being shown.
    me: mine ? { ...shape(mine), noteText: noteOn(mine) ? mine.e.note : "", noteUntil: noteOn(mine) ? mine.e.noteAt + NOTE_LIVE_MS : 0 } : null,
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

/** What the phone sent as session times, made safe: whole ms, shifted to this server's clock, nothing in the future. */
function cleanSessions(b, now) {
  const given = Number(b.now);
  const diff = Number.isFinite(given) && given > 0 ? now - given : 0;
  const skew = Math.abs(diff) >= 60_000 && Math.abs(diff) <= 7 * DAY ? diff : 0;   // a wrong phone clock is corrected; network delay is not
  const oldest = now - 31 * DAY;
  const s = [];
  for (const x of Array.isArray(b.s) ? b.s : []) {
    if (!Array.isArray(x)) continue;
    const bg = Math.floor(Number(x[0])) + skew;
    const en = Math.min(Math.floor(Number(x[1])) + skew, now);
    if (!Number.isFinite(bg) || !Number.isFinite(en) || en <= bg || en - bg > DAY || en < oldest) continue;
    s.push([bg, en]);
  }
  s.sort((p, q) => p[0] - q[0]);
  const lf = Number(b.live);
  let live = null;
  // A phone clock a few seconds ahead of ours must not drop the session that is running (only the first report is affected).
  if (Number.isFinite(lf) && lf > 0) { const f = Math.floor(lf) + skew; if (f <= now + 60_000 && now - f <= DAY) live = { from: Math.min(f, now), upTo: now }; }
  return { s: s.slice(-MAX_SESSIONS), live };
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
    if (b.leave) {
      // Remove every file of mine, including old weekly ones the list may not show because a newer file hides them.
      const all = await entries();
      const mine = all.filter((e) => e.hash === hash);
      const old = (await list("lb/")).filter((k) => (k.split("/")[2] || "").split("~")[1] === hash);
      if (mine.length || old.length) await del(mine.map((e) => e.pathname).concat(old));
      clearCache();
      return res.status(200).json(view(all.filter((e) => e.hash !== hash), hash, period, now));
    }
    const nick = cleanNick(b.nick);
    if (!nick) return res.status(400).json({ error: "Nickname: 2–16 letters or digits, nothing rude." });
    if (Array.isArray(b.s)) {
      // The exact format: the times of the sessions, so every window is counted correctly whenever the board is read.
      const { s, live } = cleanSessions(b, now);
      const path = `lb3/${hash}`;
      const prev = await getJson(path);
      const had = !!prev;
      // Only a phone that is saving a note sends one: it goes live now for 24 hours (even if the words are the same as before).
      // Every other post (a heartbeat, an older app) leaves the note and its time as they were; one that sends "" removes it.
      let note = prev && typeof prev.note === "string" ? prev.note : "";
      let noteAt = prev ? Number(prev.noteAt) || 0 : 0;
      if (b.note !== undefined) {
        const c = cleanNote(b.note);
        if (c === null) return res.status(400).json({ error: "Note: up to 80 letters, nothing rude." });
        note = c; noteAt = c ? now : 0;
      }
      if (note && now - noteAt >= NOTE_LIVE_MS) { note = ""; noteAt = 0; }   // not kept once it has stopped being shown
      await put(path, JSON.stringify({ nick, cc: cleanCc(b.cc), note, noteAt, at: now, s, live }));
      clearCache();
      if (b.quiet && had) return res.status(200).json({ ok: true, now });   // a heartbeat: nothing to draw, nothing to tidy
      // First time in this format (or the page asking for the board): retire my older files and anyone nobody has updated for over a month.
      const all = await entries();
      const stale = all.filter((e) => (e.hash === hash && !e.exact) || now - e.at > KEEP_MS).map((e) => e.pathname);
      (await list("lb/")).forEach((k) => { if ((k.split("/")[2] || "").split("~")[1] === hash && !stale.includes(k)) stale.push(k); });
      (await list("lb2/")).forEach((k) => { if (k.split("/")[1].split("~")[0] === hash && !stale.includes(k)) stale.push(k); });   // snapshots hidden behind my new record
      if (stale.length) { await del(stale); clearCache(); }
      if (b.quiet) return res.status(200).json({ ok: true, now });
      return res.status(200).json(view(all.filter((e) => !stale.includes(e.pathname)), hash, period, now));
    }
    let all = await entries();
    const t = totals(b);
    const path = `lb2/${hash}~${nick.replace(/ /g, "_")}~${cleanCc(b.cc)}~${t.h}~${t.d}~${t.w}~${t.m}~${now}`;
    await put(path, "1");
    clearCache();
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
module.exports.parseLegacy = parseLegacy; module.exports.cleanSessions = cleanSessions; module.exports.windowsOf = windowsOf; module.exports.parseExact = parseExact; module.exports._clearCache = clearCache; module.exports.mondayOf = mondayOf; module.exports.cleanNick = cleanNick; module.exports.cleanNote = cleanNote; module.exports.parse = parse; module.exports.view = view; module.exports.totals = totals;
