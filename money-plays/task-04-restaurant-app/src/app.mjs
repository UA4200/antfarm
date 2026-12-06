// HTTP app: static front end + JSON API. Zero dependencies (node:http only).
import { readFileSync, existsSync } from "node:fs";
import { join, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { timingSafeEqual } from "node:crypto";
import { priceOrder, validateCustomer, normPhone, pointsEarned, availability, checkBooking, localNow, UserError, fmt } from "./domain.mjs";
import { mutex, newId } from "./store.mjs";
import { verifyStripeSignature } from "./payments.mjs";

const pub = join(dirname(fileURLToPath(import.meta.url)), "..", "public");
const TYPES = { ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon" };
const esc = (s = "") => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export function publicConfig(cfg, payments, store) {
  return {
    name: cfg.name, tagline: cfg.tagline, timezone: cfg.timezone || "UTC", phoneE164: cfg.phoneE164, address: cfg.address, currency: cfg.currency, taxRate: cfg.taxRate,
    brand: cfg.brand, demo: cfg.demo?.enabled !== false ? { preparedFor: cfg.demo.preparedFor } : null,
    ordering: cfg.ordering?.enabled ? { modes: cfg.ordering.modes, minOrderCents: cfg.ordering.minOrderCents, prepMinutes: cfg.ordering.prepMinutes } : null,
    booking: cfg.booking?.enabled ? { maxPartySize: cfg.booking.maxPartySize, daysAhead: cfg.booking.daysAhead, today: localNow(cfg.timezone || "UTC").date } : null,
    loyalty: cfg.loyalty?.enabled ? { pointsPerDollar: cfg.loyalty.pointsPerDollar, signupBonus: cfg.loyalty.signupBonus || 0, rewards: cfg.loyalty.rewards } : null,
    menu: cfg.menu,
    backends: { payments: payments.kind, paymentsTestMode: payments.testMode, store: store.kind },
  };
}

function renderIndex(cfg) {
  const demo = cfg.demo?.enabled !== false;
  const a = cfg.address;
  const ld = {
    "@context": "https://schema.org", "@type": "Restaurant", name: cfg.name, description: cfg.tagline, telephone: cfg.phoneE164,
    address: { "@type": "PostalAddress", streetAddress: a.street, addressLocality: a.city, addressRegion: a.region, postalCode: a.postal, addressCountry: a.country },
    acceptsReservations: !!cfg.booking?.enabled,
    hasMenu: { "@type": "Menu", hasMenuSection: cfg.menu.map(c => ({ "@type": "MenuSection", name: c.category, hasMenuItem: (c.items || []).map(i => ({ "@type": "MenuItem", name: i.name, description: i.desc, offers: { "@type": "Offer", price: (i.priceCents / 100).toFixed(2), priceCurrency: cfg.currency.toUpperCase() } })) })) },
  };
  return readFileSync(join(pub, "index.html"), "utf8")
    .replaceAll("{{NAME}}", esc(cfg.name))
    .replaceAll("{{TAGLINE}}", esc(cfg.tagline || ""))
    .replace("{{ROBOTS}}", demo ? '<meta name="robots" content="noindex, nofollow">' : "")
    .replace("{{JSONLD}}", `<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, "\\u003c")}</script>`)
    .replace("{{DEMO}}", demo ? `<div class="demo-banner" role="note">Demo preview prepared for ${esc(cfg.demo.preparedFor)}. This is not ${esc(cfg.name)}'s official ordering site. No real orders, bookings, or payments are taken.</div>` : "");
}

export function createApp(cfg, { store, payments, baseUrl, adminPassword = process.env.ADMIN_PASSWORD, webhookSecret = process.env.STRIPE_WEBHOOK_SECRET, now = () => new Date(), postsPerMinute = 30 }) {
  const lock = mutex();
  const indexHtml = renderIndex(cfg);
  const hits = new Map(); // simple per-IP limiter for POSTs

  const send = (res, status, body, headers = {}) => {
    const isJson = typeof body !== "string";
    res.writeHead(status, {
      "Content-Type": isJson ? "application/json; charset=utf-8" : "text/html; charset=utf-8",
      "X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin", "X-Frame-Options": "DENY",
      "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; form-action 'self' https://checkout.stripe.com; frame-ancestors 'none'",
      ...(cfg.demo?.enabled !== false ? { "X-Robots-Tag": "noindex, nofollow" } : {}),
      ...headers,
    });
    res.end(isJson ? JSON.stringify(body) : body);
  };
  const readRaw = req => new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", c => { size += c.length; if (size > 32 * 1024) { reject(new UserError("Request too large.", 413)); req.destroy(); } else chunks.push(c); });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
  const readBody = async req => {
    const raw = await readRaw(req);
    if ((req.headers["content-type"] || "").includes("application/x-www-form-urlencoded")) return Object.fromEntries(new URLSearchParams(raw));
    try { return raw ? JSON.parse(raw) : {}; } catch { throw new UserError("Body must be JSON."); }
  };
  const limited = req => {
    const ip = req.socket.remoteAddress || "?"; const t = Date.now();
    const arr = (hits.get(ip) || []).filter(x => t - x < 60_000); arr.push(t); hits.set(ip, arr);
    return arr.length > postsPerMinute;
  };
  const adminOk = req => {
    if (!adminPassword) return false;
    const m = /^Basic (.+)$/.exec(req.headers.authorization || "");
    if (!m) return false;
    const pass = Buffer.from(m[1], "base64").toString().split(":").slice(1).join(":");
    const x = Buffer.from(pass), y = Buffer.from(adminPassword);
    return x.length === y.length && timingSafeEqual(x, y);
  };

  // Reward points: an order that redeems a reward holds the points when it is created (ledger entry
  // pt_<order>_hold), so two orders can't spend the same points. Paying keeps the hold as the spend;
  // cancelling or failing releases it (pt_<order>_release). Earned points are pt_<order>_earn. Fixed
  // ids make every step idempotent: replays and retries after a failure never move points twice.
  const holdEntry = o => ({ id: `pt_${o.id}_hold`, phone: o.customer.phone, name: o.customer.name, delta: -o.reward.points, reason: `redeem ${o.reward.id}`, ref: o.id });
  const releaseEntry = o => ({ id: `pt_${o.id}_release`, requires: `pt_${o.id}_hold`, phone: o.customer.phone, name: o.customer.name, delta: o.reward.points, reason: `release ${o.reward.id}`, ref: o.id });

  // Settle a paid order exactly once, as one store transition: status, hold (if not already written)
  // and earned points together. `proof` is how we know it's paid: "checkout" (ask the payment
  // provider), "webhook" (signature already verified) or "staff" (pay-at-pickup orders only).
  const settle = (orderId, sessionId, proof = "checkout") => lock(async () => {
    const o = await store.getOrder(orderId);
    if (!o) throw new UserError("Order not found.", 404);
    if (proof === "staff" && o.payment !== "pickup") throw new UserError("Staff can only mark pay-at-pickup orders paid. Card orders are paid through checkout.", 409);
    if (o.status !== "pending_payment") return o;
    if (proof === "checkout" && (!sessionId || o.sessionId !== sessionId || !(await payments.isPaid(sessionId, o)))) return o;
    if (proof === "webhook" && o.sessionId !== sessionId) return o;
    const earned = pointsEarned(cfg, o);
    const entries = [
      ...(o.reward ? [holdEntry(o)] : []),
      ...(earned > 0 ? [{ id: `pt_${o.id}_earn`, phone: o.customer.phone, name: o.customer.name, delta: earned, reason: "order", ref: o.id }] : []),
    ];
    const ready = o.readyAt || new Date(now().getTime() + (cfg.ordering.prepMinutes || 20) * 60_000).toISOString();
    return store.transition(o.id, "pending_payment", { status: "paid", paidVia: proof, pointsEarned: earned, readyAt: ready }, entries);
  });

  // Cancel an unpaid order and give back any held reward points. Idempotent.
  const cancel = (orderId, status = "cancelled", sessionId = null) => lock(async () => {
    const o = await store.getOrder(orderId);
    if (!o) throw new UserError("Order not found.", 404);
    if (o.status !== "pending_payment" || (sessionId && o.sessionId !== sessionId)) return o;
    return store.transition(o.id, "pending_payment", { status }, o.reward ? [releaseEntry(o)] : []);
  });

  const routes = {
    "GET /health": async () => ({ ok: true, store: store.kind, payments: payments.kind }),
    "GET /api/config": async () => publicConfig(cfg, payments, store),
    "GET /brand.css": async (req, url, res) => {
      const b = cfg.brand; // validated hex colours only
      send(res, 200, `:root{--primary:${b.primary};--accent:${b.accent};--ink:${b.ink};--paper:${b.paper}}`, { "Content-Type": "text/css; charset=utf-8" });
    },

    "GET /api/availability": async (req, url) => ({ date: url.searchParams.get("date"), slots: availability(cfg, url.searchParams.get("date"), await store.listBookings(url.searchParams.get("date")), now()) }),

    "POST /api/bookings": async req => {
      const body = await readBody(req);
      return lock(async () => {
        const b = checkBooking(cfg, body, await store.listBookings(body.date), now());
        const r = await store.createBooking(b);
        return [201, { id: r.id, date: r.date, time: r.time, partySize: r.partySize, name: r.name, status: r.status }];
      });
    },

    "POST /api/orders/quote": async req => {
      const body = await readBody(req);
      const member = body.rewardId && body.phone ? await store.getMember(normPhone(body.phone)) : null;
      return priceOrder(cfg, body.lines, { rewardId: body.rewardId, points: member?.points || 0 });
    },

    "POST /api/orders": async req => {
      const body = await readBody(req);
      const customer = validateCustomer(body.customer);
      // Price and hold reward points under the lock, so two orders can't redeem the same points.
      let draftId;
      const o = await lock(async () => {
        const member = body.rewardId ? await store.getMember(customer.phone) : null;
        const priced = priceOrder(cfg, body.lines, { rewardId: body.rewardId, points: member?.points || 0 });
        // Pay-at-pickup orders go to the kitchen now; card orders once paid.
        const readyAt = payments.kind === "pickup" ? new Date(now().getTime() + (cfg.ordering.prepMinutes || 20) * 60_000).toISOString() : undefined;
        const draft = { id: (draftId = newId("ord")), status: "pending_payment", mode: "pickup", payment: payments.kind, customer, ...priced, ...(readyAt ? { readyAt } : {}) };
        return store.createOrder(draft, draft.reward ? [holdEntry(draft)] : []);
      }).catch(async e => {
        // A store write failed part-way (possible with Airtable): if the order was saved, fail it and release any hold.
        if (draftId && e.status !== 409) await cancel(draftId, "failed").catch(() => {});
        throw e;
      });
      let sessionId, url;
      try { ({ sessionId, url } = await payments.createCheckout(o, baseUrl)); }
      catch (e) { await cancel(o.id, "failed"); throw e; } // checkout never opened: release the held points
      if (sessionId) await store.updateOrder(o.id, { sessionId });
      return [201, { orderId: o.id, totalCents: o.totalCents, checkoutUrl: url, paymentsMode: payments.kind }];
    },

    "GET /api/orders/status": async (req, url) => {
      const o = await store.getOrder(url.searchParams.get("id") || "");
      if (!o) throw new UserError("Order not found.", 404);
      return { id: o.id, status: o.status, payment: o.payment || "mock", totalCents: o.totalCents, items: o.items, readyAt: o.readyAt || null, pointsEarned: o.pointsEarned || 0, firstName: o.customer.name.split(" ")[0] };
    },

    "GET /order/return": async (req, url, res) => {
      const id = url.searchParams.get("order") || "";
      await settle(id, url.searchParams.get("session") || "");
      res.writeHead(303, { Location: `/?order=${encodeURIComponent(id)}#status` }); res.end();
    },

    "GET /pay/mock": async (req, url) => {
      if (payments.kind !== "mock") throw new UserError("Not found.", 404);
      const o = await store.getOrder(url.searchParams.get("order") || "");
      if (!o) throw new UserError("Order not found.", 404);
      return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Mock checkout</title><link rel="stylesheet" href="/styles.css">
<main class="mockpay"><p class="pill">Mock checkout. No card, no money, no Stripe call.</p><h1>${esc(cfg.name)}</h1><p>Order ${esc(o.id)}</p>
<ul>${o.items.map(i => `<li>${i.qty} × ${esc(i.name)} <span>${fmt(i.lineCents, cfg.currency)}</span></li>`).join("")}</ul>
<p class="total">Total ${fmt(o.totalCents, cfg.currency)}</p>
<form method="post" action="/pay/mock"><input type="hidden" name="order" value="${esc(o.id)}"><input type="hidden" name="session" value="${esc(o.sessionId)}"><button class="btn" type="submit">Pay ${fmt(o.totalCents, cfg.currency)} (mock)</button></form>
<p><a href="/#order">Cancel</a></p></main>`;
    },
    "POST /pay/mock": async (req, url, res) => {
      if (payments.kind !== "mock") throw new UserError("Not found.", 404);
      const body = await readBody(req);
      payments.markPaid(String(body.session || ""));
      res.writeHead(303, { Location: `/order/return?order=${encodeURIComponent(body.order || "")}&session=${encodeURIComponent(body.session || "")}` }); res.end();
    },

    "GET /api/loyalty": async (req, url) => {
      const m = await store.getMember(normPhone(url.searchParams.get("phone")));
      // Return only what a guest needs: no name, no history.
      return { member: !!m, points: m?.points || 0, rewards: (cfg.loyalty?.rewards || []).map(r => ({ ...r, unlocked: (m?.points || 0) >= r.points })) };
    },
    "POST /api/loyalty/join": async req => {
      if (!cfg.loyalty?.enabled) throw new UserError("Loyalty is off.", 403);
      const body = await readBody(req);
      const c = validateCustomer(body);
      return lock(async () => {
        const existing = await store.getMember(c.phone);
        if (existing) return { joined: false, points: existing.points };
        const m = await store.addPoints(c.phone, c.name, cfg.loyalty.signupBonus || 0, "signup bonus", null);
        return [201, { joined: true, points: m.points }];
      });
    },

    // Stripe webhook (optional). Needs STRIPE_WEBHOOK_SECRET; verifies the signature on the raw body, 5-minute window.
    "POST /api/stripe/webhook": async req => {
      const raw = await readRaw(req);
      if (payments.kind !== "stripe" || !verifyStripeSignature(raw, req.headers["stripe-signature"], webhookSecret)) throw new UserError("Bad signature.", 400);
      const ev = JSON.parse(raw);
      const s = ev?.data?.object;
      if (ev.type === "checkout.session.completed" && s?.payment_status === "paid" && s.livemode === false) {
        const o = await store.getOrder(s.client_reference_id || s.metadata?.order_id || "");
        if (o && s.amount_total === o.totalCents) await settle(o.id, s.id, "webhook");
      }
      // An abandoned Stripe checkout expires (24h by default): cancel the order and release held points.
      if (ev.type === "checkout.session.expired" && s?.livemode === false) {
        const o = await store.getOrder(s.client_reference_id || s.metadata?.order_id || "");
        if (o) await cancel(o.id, "cancelled", s.id);
      }
      return { received: true };
    },

    // Staff mark a pay-at-pickup order paid at the counter (Basic auth, ADMIN_PASSWORD). Awards points once.
    "POST /api/admin/orders/paid": async (req, url, res) => {
      if (!adminOk(req)) { res.writeHead(adminPassword ? 401 : 404, adminPassword ? { "WWW-Authenticate": 'Basic realm="staff"' } : {}); return res.end(); }
      const o = await settle(url.searchParams.get("id") || "", null, "staff");
      return { id: o.id, status: o.status, pointsEarned: o.pointsEarned || 0 };
    },

    // Staff cancel an unpaid order (no-show, or a card order the guest abandoned). Releases held points.
    "POST /api/admin/orders/cancel": async (req, url, res) => {
      if (!adminOk(req)) { res.writeHead(adminPassword ? 401 : 404, adminPassword ? { "WWW-Authenticate": 'Basic realm="staff"' } : {}); return res.end(); }
      const o = await cancel(url.searchParams.get("id") || "");
      return { id: o.id, status: o.status };
    },

    "GET /api/admin/day": async (req, url, res) => {
      if (!adminOk(req)) { res.writeHead(adminPassword ? 401 : 404, adminPassword ? { "WWW-Authenticate": 'Basic realm="staff"' } : {}); return res.end(); }
      const date = url.searchParams.get("date") || localNow(cfg.timezone || "UTC", now()).date;
      return { date, orders: await store.listOrders(date), bookings: await store.listBookings(date) };
    },
  };

  return async function handler(req, res) {
    const url = new URL(req.url, "http://x");
    const key = `${req.method} ${url.pathname}`;
    try {
      if (req.method === "POST" && limited(req)) throw new UserError("Too many requests. Wait a minute.", 429);
      if (routes[key]) {
        const out = await routes[key](req, url, res);
        if (res.writableEnded) return;
        const [status, body] = Array.isArray(out) ? out : [200, out];
        return send(res, status, body);
      }
      if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) return send(res, 200, indexHtml);
      if (req.method === "GET" && url.pathname === "/robots.txt")
        return send(res, 200, cfg.demo?.enabled !== false ? "User-agent: *\nDisallow: /\n" : "User-agent: *\nAllow: /\nDisallow: /api/\n", { "Content-Type": "text/plain; charset=utf-8" });
      const f = join(pub, url.pathname.replace(/^\/+/, ""));
      if (req.method === "GET" && /^\/[a-z0-9._-]+$/i.test(url.pathname) && TYPES[extname(f)] && existsSync(f))
        return send(res, 200, readFileSync(f, "utf8"), { "Content-Type": TYPES[extname(f)], "Cache-Control": "public, max-age=300" });
      throw new UserError("Not found.", 404);
    } catch (e) {
      const status = e.status || 500;
      if (status >= 500) console.error(`[task-04] ${key} -> ${e.message}`);
      if (!res.headersSent) send(res, status, { error: status >= 500 ? "Something went wrong. Please call the restaurant." : e.message });
    }
  };
}
