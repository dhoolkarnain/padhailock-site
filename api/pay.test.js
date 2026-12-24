// Run: node --test api/pay.test.js   (in-memory store, no Razorpay or Google calls, no keys)
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");
const crypto = require("crypto");

const mem = new Map();
const reports = [];
const stub = (file, exports) => { const p = path.join(__dirname, file); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
stub("_store.js", {
  configured: () => true,
  validDevice: (d) => typeof d === "string" && /^[a-f0-9-]{16,64}$/.test(d),
  put: async (k, v) => { mem.set(k, v); },
  getJson: async (k) => (mem.has(k) ? JSON.parse(mem.get(k)) : null),
});
stub("_license.js", {
  issue: ({ ref, days }) => ({ code: "CODE-" + ref, expires: "in " + days + " days" }),
  seatsFor: () => 25, minimumAmount: () => 100,
});
stub("_google.js", { reportExternalTransaction: async (x) => { reports.push(x.orderId); return "reported"; } });

// verify-payment reads the order from Razorpay: answer from memory instead.
const rz = require("./_razorpay.js");
const fakeOrders = new Map();
rz.keys = () => ({ id: "rzp_test_x", secret: "secret-x" });
rz.client = () => ({ orders: { fetch: async (id) => fakeOrders.get(id) } });
const verify = require("./verify-payment.js");
const webhook = require("./razorpay-webhook.js");
const payStatus = require("./pay-status.js");

const SECRET = "test-webhook-secret";
const dev = (n) => String(n).padStart(32, "b");
async function call(handler, req) {
  let out;
  const res = { setHeader() {}, status(c) { this.code = c; return this; }, json(j) { out = { code: this.code || 200, j }; return this; }, end() { return this; } };
  await handler(req, res);
  return out;
}
const sign = (raw) => crypto.createHmac("sha256", SECRET).update(raw).digest("hex");
const paid = (id, notes, extra) => JSON.stringify({ event: "order.paid", payload: { order: { entity: { id, status: "paid", amount: 79900, amount_paid: 79900, currency: "INR", notes, ...extra } } } });
const hook = (raw, sig) => call(webhook, { method: "POST", headers: { "x-razorpay-signature": sig === undefined ? sign(raw) : sig }, body: raw });
const status = (device) => call(payStatus, { method: "GET", query: { device } });

test("webhook refuses everything until a secret is set, and anything unsigned", async () => {
  delete process.env.RAZORPAY_WEBHOOK_SECRET;
  assert.equal((await hook(paid("order_1", {}))).code, 503);
  process.env.RAZORPAY_WEBHOOK_SECRET = SECRET;
  assert.equal((await hook(paid("order_1", {}), "deadbeef")).code, 400);
  assert.equal((await hook(paid("order_1", {}), "")).code, 400);
  const tampered = paid("order_1", { plan: "family_yearly", device: dev(1) });
  assert.equal((await hook(tampered, sign(tampered + " "))).code, 400);
  assert.equal((await webhook.signatureOk("x", sign("x"), SECRET)), true);
});

test("a paid Family plan reaches the phone without the browser, and Google hears of it once", async () => {
  mem.clear(); reports.length = 0; process.env.RAZORPAY_WEBHOOK_SECRET = SECRET;
  assert.deepEqual((await status(dev(1))).j, { paid: false });
  const raw = paid("order_AAA", { plan: "family_yearly", device: dev(1), ut0: "token" });
  const r = await hook(raw);
  assert.equal(r.code, 200); assert.equal(r.j.status, "issued");
  const s = (await status(dev(1))).j;
  assert.equal(s.paid, true); assert.equal(s.code, `CODE-fam:${dev(1)}:order_AAA`); assert.equal(s.order, "order_AAA"); assert.equal(s.plan, "family_yearly");
  assert.equal((await hook(raw)).code, 200);            // Razorpay may send it again
  assert.deepEqual(reports, ["order_AAA"]);             // reported to Google one time only
  assert.equal((await status(dev(2))).j.paid, false);   // another phone sees nothing
});

test("other events, unpaid orders and Institute orders leave no phone record", async () => {
  mem.clear(); reports.length = 0; process.env.RAZORPAY_WEBHOOK_SECRET = SECRET;
  const other = JSON.stringify({ event: "payment.failed", payload: {} });
  assert.deepEqual((await hook(other)).j, { ignored: "payment.failed" });
  const unpaid = paid("order_B", { plan: "family_yearly", device: dev(3) }, { status: "created" });
  assert.equal((await hook(unpaid)).code, 200);
  assert.equal((await status(dev(3))).j.paid, false);
  const inst = paid("order_C", { plan: "institute", institute: "ABC Coaching" });
  assert.equal((await hook(inst)).j.status, "issued");
  assert.equal(mem.size, 0);
  assert.deepEqual(reports, []);
});

test("pay-status wants a real install id and only GET", async () => {
  assert.equal((await status("nope")).code, 400);
  assert.equal((await call(payStatus, { method: "POST", query: {} })).code, 405);
});

test("the pay page's own confirmation still issues the code, and the phone can then fetch it", async () => {
  mem.clear(); reports.length = 0;
  fakeOrders.set("order_V", { id: "order_V", status: "paid", amount: 24900, amount_paid: 24900, currency: "INR", notes: { plan: "family_quarterly", device: dev(4) } });
  const sig = crypto.createHmac("sha256", "secret-x").update("order_V|pay_V").digest("hex");
  const ask = (signature) => call(verify, { method: "POST", headers: {}, body: JSON.stringify({ razorpay_order_id: "order_V", razorpay_payment_id: "pay_V", razorpay_signature: signature }) });
  assert.equal((await ask("0".repeat(64))).code, 400);
  const r = await ask(sig);
  assert.equal(r.j.verified, true); assert.equal(r.j.license_status, "issued"); assert.equal(r.j.license.code, `CODE-fam:${dev(4)}:order_V`);
  assert.equal((await status(dev(4))).j.code, r.j.license.code);
  process.env.RAZORPAY_WEBHOOK_SECRET = SECRET;
  const again = paid("order_V", { plan: "family_quarterly", device: dev(4) }, { amount: 24900, amount_paid: 24900 });
  assert.equal((await hook(again)).code, 200);
  assert.deepEqual(reports, ["order_V"]);               // the webhook after the page: no second report
  fakeOrders.set("order_W", { id: "order_W", status: "paid", amount: 1000, currency: "INR", notes: { plan: "institute", institute: "XYZ" } });
  const sig2 = crypto.createHmac("sha256", "secret-x").update("order_W|pay_W").digest("hex");
  const inst = await call(verify, { method: "POST", headers: {}, body: JSON.stringify({ razorpay_order_id: "order_W", razorpay_payment_id: "pay_W", razorpay_signature: sig2 }) });
  assert.equal(inst.j.license_status, "issued"); assert.equal(inst.j.license.code, "CODE-order_W");
});
