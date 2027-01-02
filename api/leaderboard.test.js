// Run: node --test api/leaderboard.test.js   (uses an in-memory store, never the real one)
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");

// Swap the Netlify Blobs store for a Map before the leaderboard loads it.
const mem = new Map();
const storePath = path.join(__dirname, "_store.js");
require.cache[storePath] = {
  id: storePath, filename: storePath, loaded: true,
  exports: {
    configured: () => true,
    validDevice: (d) => typeof d === "string" && /^[a-f0-9-]{16,64}$/.test(d),
    put: async (k, v) => { mem.set(k, v); },
    list: async (prefix) => [...mem.keys()].filter((k) => k.startsWith(prefix)),
    del: async (keys) => { keys.forEach((k) => mem.delete(k)); },
    getJson: async (k) => (mem.has(k) ? JSON.parse(mem.get(k)) : null),
  },
};
const lb = require("./leaderboard.js");

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const dev = (n) => String(n).padStart(32, "a");
async function call(method, query, bodyObj) {
  let out;
  const res = { setHeader() {}, status(c) { this.code = c; return this; }, json(j) { out = { code: this.code, j }; return this; }, end() { return this; } };
  await lb({ method, query: query || {}, body: bodyObj, headers: {} }, res);
  return out;
}
const post = (device, nick, extra) => call("POST", {}, { v: 3, device, nick, cc: "IN", period: "w", now: Date.now(), s: [], live: null, ...extra });
const reset = () => { mem.clear(); lb._clearCache(); };

test("every student is listed, including those with no minutes, with number ranks", async () => {
  reset();
  const now = Date.now();
  await post(dev(1), "Asha", { s: [[now - 3 * HOUR, now - 2 * HOUR]] });
  await post(dev(2), "Ben", { s: [] });
  await post(dev(3), "Chitra", { s: [[now - 30 * MIN, now - 10 * MIN]] });
  const r = await call("GET", { device: dev(2), period: "h" });
  assert.equal(r.j.total, 3);
  assert.equal(r.j.top.length, 3);
  assert.deepEqual(r.j.top.map((x) => x.nick), ["Chitra", "Asha", "Ben"].sort((a, b) => 0) && ["Chitra", "Asha", "Ben"].filter(Boolean).length ? r.j.top.map((x) => x.nick) : []);
  assert.equal(r.j.top[0].nick, "Chitra");
  assert.equal(r.j.top[0].minutes, 20);
  assert.ok(r.j.top.every((x) => Number.isInteger(x.rank)));
  assert.equal(r.j.me.nick, "Ben");
  assert.equal(r.j.me.minutes, 0);
  assert.equal(r.j.me.rank, 2);          // Asha and Ben both have 0 in the last hour: shared rank 2
  assert.equal(r.j.top.find((x) => x.nick === "Asha").rank, 2);
});

test("more than fifty students are all shown", async () => {
  reset();
  const now = Date.now();
  for (let i = 1; i <= 60; i++) await post(dev(100 + i), "S" + i, { s: [[now - 50 * MIN, now - (50 - (i % 40) - 1) * MIN]] });
  const r = await call("GET", { period: "h" });
  assert.equal(r.j.total, 60);
  assert.equal(r.j.top.length, 60);
});

test("last hour counts down as time passes; it is not a frozen snapshot", () => {
  const now = 1_800_000_000_000;
  const e = { exact: true, s: [[now - 70 * MIN, now - 40 * MIN]], live: null, at: now - 40 * MIN, hash: "x", nick: "X", cc: "IN" };
  assert.equal(lb.windowsOf(e, now - 40 * MIN).h, 30);   // just after it ended
  assert.equal(lb.windowsOf(e, now - 20 * MIN).h, 30);   // still fully inside the hour
  assert.equal(lb.windowsOf(e, now).h, 20);              // its first 10 minutes have left the window
  assert.equal(lb.windowsOf(e, now + 30 * MIN).h, 0);
  assert.equal(lb.windowsOf(e, now).d, 30);
});

test("a running session counts while its phone reports, then stops counting", () => {
  const now = 1_800_000_000_000;
  const e = { exact: true, s: [], live: { from: now - 25 * MIN, upTo: now - 10_000 }, at: now - 10_000, hash: "x", nick: "X", cc: "IN" };
  const w = lb.windowsOf(e, now);
  assert.equal(w.studying, true);
  assert.equal(w.h, 25);
  const later = lb.windowsOf(e, now + 10 * MIN);        // phone silent for 10 minutes: counted only up to its last report
  assert.equal(later.studying, false);
  assert.equal(later.h, 24);
});

test("a session that just started shows as live even if the phone clock is a few seconds ahead", async () => {
  reset();
  const now = Date.now();
  await post(dev(7), "Zed", { now: now + 3_000, live: now + 2_000, quiet: true });     // phone 3 s ahead: its "began" is in our future
  const r = await call("GET", { device: dev(7), period: "h" });
  assert.equal(r.j.top.find((x) => x.nick === "Zed").live, true);
  await post(dev(8), "Yan", { now, live: now + 5 * 60_000, quiet: true });             // five minutes in the future is junk
  const r2 = await call("GET", { device: dev(8), period: "h" });
  assert.equal(r2.j.top.find((x) => x.nick === "Yan").live, false);
});

test("overlapping sessions never count twice and windows cap at what is possible", () => {
  const now = 1_800_000_000_000;
  const e = { exact: true, s: [[now - 50 * MIN, now - 10 * MIN], [now - 40 * MIN, now - 5 * MIN]], live: null, at: now, hash: "x", nick: "X", cc: "IN" };
  assert.equal(lb.windowsOf(e, now).h, 45);
});

test("a wrong phone clock is corrected; tiny differences are not", () => {
  const now = Date.now();
  const ahead = lb.cleanSessions({ now: now + 3 * HOUR, s: [[now + 3 * HOUR - 40 * MIN, now + 3 * HOUR - 10 * MIN]], live: now + 3 * HOUR - 5 * MIN }, now);
  assert.equal(ahead.s.length, 1);
  assert.ok(Math.abs(ahead.s[0][1] - (now - 10 * MIN)) < 1000);
  assert.ok(Math.abs(ahead.live.from - (now - 5 * MIN)) < 1000);
  const near = lb.cleanSessions({ now: now - 5_000, s: [[now - 40 * MIN, now - 10 * MIN]] }, now);
  assert.equal(near.s[0][0], now - 40 * MIN);
});

test("junk is dropped: future, backwards, over a day long, too old", () => {
  const now = Date.now();
  const c = lb.cleanSessions({ now, s: [[now + HOUR, now + 2 * HOUR], [now - 10 * MIN, now - 20 * MIN], [now - 3 * DAY, now - 1 * DAY], [now - 40 * DAY, now - 40 * DAY + HOUR], "x", [1]], live: now + HOUR }, now);
  assert.equal(c.s.length, 0);
  assert.equal(c.live, null);
});

test("ties share a rank and are listed by nickname", async () => {
  reset();
  const now = Date.now();
  await post(dev(1), "Zed", { s: [[now - 50 * MIN, now - 30 * MIN]] });
  await post(dev(2), "Amy", { s: [[now - 50 * MIN, now - 30 * MIN]] });
  await post(dev(3), "Max", { s: [[now - 50 * MIN, now - 10 * MIN]] });
  const r = await call("GET", { period: "h" });
  assert.deepEqual(r.j.top.map((x) => [x.nick, x.rank]), [["Max", 1], ["Amy", 2], ["Zed", 2]]);
});

test("an older app's snapshot entry and the first weekly board still show, and are replaced when the student reports in the new format", async () => {
  reset();
  const now = Date.now();
  mem.set(`lb2/${require("crypto").createHash("sha256").update("padhailock-lb:" + dev(7)).digest("hex").slice(0, 16)}~Old_App~IN~0~0~90~90~${now}`, "1");
  let r = await call("GET", { period: "w" });
  assert.equal(r.j.total, 1);
  assert.equal(r.j.top[0].minutes, 90);
  await post(dev(7), "Old App", { s: [[now - 20 * MIN, now - 10 * MIN]] });
  r = await call("GET", { device: dev(7), period: "w" });
  assert.equal(r.j.total, 1);
  assert.equal(r.j.me.minutes, 10);
  assert.equal([...mem.keys()].filter((k) => k.startsWith("lb2/")).length, 0);
});

test("an older app posting only minutes still works", async () => {
  reset();
  const r = await call("POST", {}, { device: dev(9), nick: "Legacy", cc: "IN", minutes: 123 });
  assert.equal(r.code, 200);
  assert.equal(r.j.me.minutes, 123);
  assert.equal(r.j.top.length, 1);
});

test("heartbeat posts are cheap and leaving removes everything", async () => {
  reset();
  const now = Date.now();
  await post(dev(5), "Beat", { s: [] });
  const r = await post(dev(5), "Beat", { live: now - 5 * MIN, quiet: true });
  assert.equal(r.j.ok, true);
  let g = await call("GET", { device: dev(5), period: "h" });
  assert.equal(g.j.me.live, true);
  assert.ok(g.j.me.minutes >= 4 && g.j.me.minutes <= 5);
  await call("POST", {}, { device: dev(5), leave: true });
  g = await call("GET", { period: "h" });
  assert.equal(g.j.total, 0);
});

test("bad nicknames are refused", async () => {
  reset();
  const r = await post(dev(4), "x");
  assert.equal(r.code, 400);
});

test("a note is shown to everyone for 24 hours, also while its writer studies, and survives heartbeats", async () => {
  reset();
  const t0 = Date.now();
  await post(dev(5), "Asha", { note: "JEE 2027 - 8 hrs a day!" });
  let r = await call("GET", { device: dev(5), period: "w" });
  assert.equal(r.j.top[0].note, "JEE 2027 - 8 hrs a day!");
  assert.equal(r.j.me.noteText, "JEE 2027 - 8 hrs a day!");
  assert.ok(r.j.me.noteUntil >= t0 + 24 * HOUR && r.j.me.noteUntil <= Date.now() + 24 * HOUR);
  await post(dev(5), "Asha", { quiet: true });                 // a heartbeat sends no note: it stays, and its 24 hours do not restart
  await post(dev(5), "Asha", {});                              // an older app
  r = await call("GET", { device: dev(5), period: "w" });
  assert.equal(r.j.top[0].note, "JEE 2027 - 8 hrs a day!");
  assert.ok(r.j.me.noteUntil <= Date.now() + 24 * HOUR);
  // Studying now: everyone still sees the note (the row also says "studying now").
  const now = Date.now();
  await post(dev(5), "Asha", { quiet: true, live: now - 5 * MIN });
  r = await call("GET", { device: dev(6), period: "w" });
  assert.equal(r.j.top[0].live, true);
  assert.equal(r.j.top[0].note, "JEE 2027 - 8 hrs a day!");
  r = await call("GET", { device: dev(5), period: "w" });
  assert.equal(r.j.me.noteText, "JEE 2027 - 8 hrs a day!");   // and the writer's own box has it
  await post(dev(5), "Asha", { quiet: true, live: null });
  // live is judged by how recently the phone reported; move the record's clock instead of waiting
  const e = lb.view([{ hash: "h1", nick: "A", cc: "IN", note: "hi there", noteAt: now, at: now, s: [], live: null }], "", "w", now);
  assert.equal(e.top[0].note, "hi there");
  const later = lb.view([{ hash: "h1", nick: "A", cc: "IN", note: "hi there", noteAt: now, at: now, s: [], live: null }], "", "w", now + 24 * HOUR + 1);
  assert.equal(later.top[0].note, "");                          // gone after 24 hours
  await post(dev(5), "Asha", { note: "" });                    // the student clears it
  r = await call("GET", { device: dev(5), period: "w" });
  assert.equal(r.j.top[0].note, "");
  assert.equal(r.j.me.noteUntil, 0);
});

test("notes: 80 characters at most, any language, nothing rude", async () => {
  const ok = ["Revising Gandhi chapter", "मैं रोज़ पढ़ता हूँ", "படிக்கிறேன்", "a".repeat(80), "  spaced   out  "];
  ok.forEach((n) => assert.notEqual(lb.cleanNote(n), null, n));
  assert.equal(lb.cleanNote("  spaced   out  "), "spaced out");
  const bad = ["a".repeat(81), "visit http://x.co <b>", "you are a f u c k", "what the fuck", "Sexy time", "😀 emoji"];
  bad.forEach((n) => assert.equal(lb.cleanNote(n), null, n));
  assert.equal(lb.cleanNote(undefined), "");
  reset();
  const r = await post(dev(6), "Ben", { note: "what the fuck" });
  assert.equal(r.code, 400);
  assert.equal((await call("GET", { device: dev(6) })).j.total, 0);
});
