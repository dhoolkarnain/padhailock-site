// Institute licence codes: "PL1.<payload>.<signature>", signed with ECDSA P-256 (SHA-256).
// The app checks the signature with the matching public key, so codes can't be invented or edited.
// LICENSE_PRIVATE_KEY = base64 of the PKCS#8 DER private key (host settings / .env only — never in the repo).
const crypto = require("crypto");

const PRICE_PER_SEAT = 49900;       // Institute: ₹499 per student per year, in paise
const ENTERPRISE_SEAT = 39900;      // Enterprise (200+ students): ₹399 per student per year
const ENTERPRISE_MIN = 200;
const INSTITUTE_MIN = 20;
// International (USD, in cents): deliberately higher than India. Institute $15, Enterprise $12 per student per year.
const PRICE_PER_SEAT_USD = 1500;
const ENTERPRISE_SEAT_USD = 1200;
const DAY_MS = 86_400_000;

const b64u = (buf) => Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function privateKey() {
  const k = process.env.LICENSE_PRIVATE_KEY;
  if (!k) throw Object.assign(new Error("Licence key not configured"), { statusCode: 500 });
  return crypto.createPrivateKey({ key: Buffer.from(k, "base64"), format: "der", type: "pkcs8" });
}

/** institute name, number of students, valid for `days` from now; ref = Razorpay order id. */
function issue({ institute, seats, days = 365, ref = "" }) {
  const clean = String(institute).replace(/[|\r\n]/g, " ").trim().slice(0, 80);
  const expiryDay = Math.floor((Date.now() + days * DAY_MS) / DAY_MS);   // days since 1970-01-01 (UTC)
  const payload = Buffer.from(["v1", clean, expiryDay, seats, ref].join("|"), "utf8");
  const sig = crypto.sign("sha256", payload, privateKey());             // DER-encoded ECDSA signature
  return { code: `PL1.${b64u(payload)}.${b64u(sig)}`, institute: clean, seats, expires: new Date(expiryDay * DAY_MS).toISOString().slice(0, 10) };
}

/** Students covered by an invoice amount: Enterprise rate once it reaches 200 students at ₹399, else Institute rate. */
const seatsFor = (amount, currency = "INR") => {
  const usd = currency === "USD";
  const ent = Math.floor(amount / (usd ? ENTERPRISE_SEAT_USD : ENTERPRISE_SEAT));
  return ent >= ENTERPRISE_MIN ? ent : Math.max(1, Math.floor(amount / (usd ? PRICE_PER_SEAT_USD : PRICE_PER_SEAT)));
};

/** Smallest invoice accepted: the minimum of 20 students at the Institute rate. */
const minimumAmount = (currency = "INR") => INSTITUTE_MIN * (currency === "USD" ? PRICE_PER_SEAT_USD : PRICE_PER_SEAT);

module.exports = { issue, seatsFor, minimumAmount, PRICE_PER_SEAT };
