// Tiny storage for feedback, special-subscription requests and the owner's decisions (Vercel Blob).
// Every record is a new, write-once JSON file with a random name, so nothing is ever overwritten and
// reads (via list) are always fresh. Needs BLOB_READ_WRITE_TOKEN (added by Vercel when you create a Blob store).
const { put, list } = require("@vercel/blob");

const configured = () => !!process.env.BLOB_READ_WRITE_TOKEN;

async function save(prefix, data) {
  await put(`${prefix}/${Date.now()}.json`, JSON.stringify({ ...data, at: new Date().toISOString() }), {
    access: "public", addRandomSuffix: true, contentType: "application/json",
  });
}

/** All records under a prefix, newest first. */
async function load(prefix, limit = 200) {
  const out = [];
  let cursor;
  do {
    const r = await list({ prefix: prefix + "/", cursor, limit: 1000 });
    out.push(...r.blobs);
    cursor = r.hasMore ? r.cursor : undefined;
  } while (cursor && out.length < 5000);
  out.sort((a, b) => new Date(b.uploadedAt) - new Date(a.uploadedAt));
  const items = await Promise.all(out.slice(0, limit).map(async (b) => {
    try { return { ...(await (await fetch(b.url, { cache: "no-store" })).json()), _path: b.pathname }; } catch { return null; }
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

module.exports = { configured, save, load, validDevice, latestDecision, isAdmin };
