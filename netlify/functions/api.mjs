// One Netlify function serving /api/<name>, giving each handler in api/ the (req, res) shape it expects.
// Imported here as well so Netlify packs these into the function (the handlers only require() them).
import "razorpay";
import "@netlify/blobs";
import admin from "../../api/admin.js";
import createOrder from "../../api/create-order.js";
import feedback from "../../api/feedback.js";
import leaderboard from "../../api/leaderboard.js";
import payStatus from "../../api/pay-status.js";
import razorpayWebhook from "../../api/razorpay-webhook.js";
import recover from "../../api/recover.js";
import request from "../../api/request.js";
import verifyPayment from "../../api/verify-payment.js";

const ROUTES = { admin, "create-order": createOrder, feedback, leaderboard, "pay-status": payStatus, "razorpay-webhook": razorpayWebhook, recover, request, "verify-payment": verifyPayment };

export default async function (event) {
  const url = new URL(event.url);
  const handler = ROUTES[url.pathname.replace(/^\/api\//, "").replace(/\/$/, "")];
  if (!handler) return Response.json({ error: "Not found" }, { status: 404 });
  const req = {
    method: event.method, url: url.pathname + url.search,
    headers: Object.fromEntries(event.headers), query: Object.fromEntries(url.searchParams),
    body: event.method === "POST" ? await event.text() : "",
  };
  let status = 200, payload = null;
  const headers = new Headers();
  const res = {
    setHeader(k, v) { headers.set(k, v); return res; },
    status(s) { status = s; return res; },
    json(o) { headers.set("Content-Type", "application/json"); payload = JSON.stringify(o); return res; },
    end() { return res; },
  };
  await handler(req, res);
  return new Response(payload, { status, headers });
}

export const config = { path: "/api/*" };
