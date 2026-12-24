// Tiny storage for feedback, special-subscription requests, the owner's decisions and the leaderboard
// (Netlify Blobs). Records have unique names and start with the time, so the newest sort first by name.
const crypto = require("crypto");
const { getStore } = require("@netlify/blobs");

const store = () => getStore({ name: "padhailock", consistency: "strong" });
// Netlify sets this inside its functions; without it there is nowhere to keep records.
const configured = () => !!(process.env.NETLIFY_BLOBS_CONTEXT || globalThis.netlifyBlobsContext);

const put = (path, data) => store().set(path, data);
const list = async (prefix) => (await store().list({ prefix })).blobs.map((b) => b.key);
const del = (keys) => Promise.all(keys.map((k) => store().delete(k)));
/** One JSON record by its exact name, or null when there is none. */
const getJson = async (key) => { try { return await store().get(key, { type: "json" }); } catch { return null; } };

async function save(prefix, data) {
  await put(`${prefix}/${Date.now()}-${crypto.randomBytes(6).toString("hex")}.json`, JSON.stringify({ ...data, at: new Date().toISOString() }));
}

const timeOf = (key) => Number(key.split("/").pop().split("-")[0]) || 0;

/** All records under a prefix, newest first. */
async function load(prefix, limit = 200) {
  const keys = (await list(prefix + "/")).sort((a, b) => timeOf(b) - timeOf(a)).slice(0, limit);
  const items = await Promise.all(keys.map(async (key) => {
    try { const v = await store().get(key, { type: "json" }); return v && { ...v, _path: key }; } catch { return null; }
  }));
  return items.filter(Boolean);
}

/** Install ids are random UUIDs made by the app. */
const validDevice = (d) => typeof d === "string" && /^[a-f0-9-]{16,64}$/.test(d);

/** The owner's latest decision for this phone, or null. */
async function latestDecision(device) {
  const d = await load(`decisions/${device}`, 1);
  return d[0] || null;
}

function isAdmin(req) {
  const t = process.env.ADMIN_TOKEN;
  const given = req.headers["x-admin-token"] || "";
  if (!t || given.length !== t.length) return false;
  return require("crypto").timingSafeEqual(Buffer.from(given), Buffer.from(t));
}

module.exports = { configured, put, list, del, getJson, save, load, validDevice, latestDecision, isAdmin };
