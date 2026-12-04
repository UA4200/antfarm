// Payment adapters. Same interface: createCheckout(order, baseUrl) -> { url, sessionId } | { url: null },
// isPaid(sessionId, order) -> boolean.
// "pickup" (default): pay at the counter. No checkout; staff mark the order paid (POST /api/admin/orders/paid). $0.
// "mock": a fake pay page inside this app, for demos. No account, no network, $0.
// "stripe": Stripe Checkout in TEST MODE ONLY. Used when PAYMENTS=stripe and STRIPE_SECRET_KEY is set
// in the environment. Live keys (sk_live_ / rk_live_) are refused, so this template cannot take real money.
// Going live is a deliberate code change after a client signs, not a config flip.
// Payment is confirmed two ways: on return, the server asks Stripe for the session (works with no webhook), and,
// if STRIPE_WEBHOOK_SECRET is set, a signed checkout.session.completed webhook (verifyStripeSignature).
import { createHmac, timingSafeEqual } from "node:crypto";

export function pickupPayments() {
  return {
    kind: "pickup",
    testMode: true,
    async createCheckout() { return { sessionId: null, url: null }; },
    async isPaid() { return false; }, // only staff (admin endpoint) can mark a pickup order paid
  };
}

// Stripe webhook signature: header "t=<ts>,v1=<hex>[,v1=...]", HMAC-SHA256 of `${t}.${rawBody}` with the endpoint secret.
export function verifyStripeSignature(rawBody, header, secret, toleranceSec = 300, now = Math.floor(Date.now() / 1000)) {
  if (!header || !secret) return false;
  const parts = String(header).split(",").map(x => x.trim());
  const t = Number((parts.find(x => x.startsWith("t=")) || "").slice(2));
  const sigs = parts.filter(x => x.startsWith("v1=")).map(x => x.slice(3));
  if (!t || !sigs.length || Math.abs(now - t) > toleranceSec) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${rawBody}`).digest();
  return sigs.some(h => { const b = Buffer.from(h, "hex"); return b.length === expected.length && timingSafeEqual(b, expected); });
}

export function mockPayments() {
  const paid = new Set();
  return {
    kind: "mock",
    testMode: true,
    async createCheckout(order, baseUrl) {
      const sessionId = `mock_cs_${order.id}`;
      return { sessionId, url: `${baseUrl}/pay/mock?order=${encodeURIComponent(order.id)}&session=${sessionId}` };
    },
    markPaid(sessionId) { paid.add(sessionId); },
    async isPaid(sessionId, order) { return paid.has(sessionId) && sessionId === `mock_cs_${order.id}`; },
  };
}

export function assertTestKey(key) {
  if (!key) throw new Error("PAYMENTS=stripe needs STRIPE_SECRET_KEY in the environment (a test-mode key)");
  if (/^(sk|rk)_live_/.test(key)) throw new Error("Refusing a LIVE Stripe key. This template runs in Stripe test mode only.");
  if (!/^(sk|rk)_test_/.test(key)) throw new Error("STRIPE_SECRET_KEY must be a test-mode key (sk_test_ or rk_test_)");
}

export function stripePayments({ fetchImpl = globalThis.fetch } = {}) {
  assertTestKey(process.env.STRIPE_SECRET_KEY);
  const call = async (method, path, form) => {
    const res = await fetchImpl(`https://api.stripe.com/v1/${path}`, {
      method,
      headers: { Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`, ...(form ? { "Content-Type": "application/x-www-form-urlencoded" } : {}) },
      body: form ? new URLSearchParams(form).toString() : undefined,
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Stripe ${path.split("/")[0]} failed: ${res.status} ${j?.error?.code || j?.error?.type || ""}`);
    return j;
  };
  return {
    kind: "stripe",
    testMode: true,
    async createCheckout(order, baseUrl) {
      const f = {
        mode: "payment",
        success_url: `${baseUrl}/order/return?order=${encodeURIComponent(order.id)}&session={CHECKOUT_SESSION_ID}`,
        cancel_url: `${baseUrl}/?cancelled=${encodeURIComponent(order.id)}#order`,
        client_reference_id: order.id,
        "metadata[order_id]": order.id,
      };
      // One line per item plus a tax line, so the receipt matches the order. Stripe line items can't be
      // negative, so a loyalty reward goes on as a one-off coupon for the exact discount.
      const lines = [...order.items.map(i => ({ name: i.name, cents: i.unitCents, qty: i.qty })), ...(order.taxCents ? [{ name: "Sales tax", cents: order.taxCents, qty: 1 }] : [])];
      lines.forEach((l, n) => {
        f[`line_items[${n}][price_data][currency]`] = order.currency;
        f[`line_items[${n}][price_data][product_data][name]`] = l.name;
        f[`line_items[${n}][price_data][unit_amount]`] = String(l.cents);
        f[`line_items[${n}][quantity]`] = String(l.qty);
      });
      if (order.discountCents > 0) {
        const c = await call("POST", "coupons", { amount_off: String(order.discountCents), currency: order.currency, duration: "once", name: order.reward?.name || "Loyalty reward" });
        f["discounts[0][coupon]"] = c.id;
      }
      const s = await call("POST", "checkout/sessions", f);
      if (s.livemode) throw new Error("Stripe returned a live-mode session. Stopping.");
      return { sessionId: s.id, url: s.url };
    },
    async isPaid(sessionId, order) {
      if (!/^cs_test_[A-Za-z0-9]+$/.test(sessionId || "")) return false;
      const s = await call("GET", `checkout/sessions/${sessionId}`);
      // Paid, test mode, for this order, for the full amount.
      return s.payment_status === "paid" && s.livemode === false && s.client_reference_id === order.id && s.amount_total === order.totalCents;
    },
  };
}

export function makePayments(env = process.env) {
  if (env.PAYMENTS === "stripe") return stripePayments();
  if (env.PAYMENTS === "mock") return mockPayments();
  if (env.PAYMENTS && env.PAYMENTS !== "pickup") throw new Error("PAYMENTS must be pickup (default), mock, or stripe");
  return pickupPayments();
}
