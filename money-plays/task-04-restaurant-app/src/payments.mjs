// Payment adapters. Same interface: createCheckout(order, baseUrl) -> { url, sessionId }, isPaid(sessionId) -> boolean
// "mock" (default): a fake pay page inside this app. No account, no network, $0.
// "stripe": Stripe Checkout in TEST MODE ONLY. Used when PAYMENTS=stripe and STRIPE_SECRET_KEY is set
// in the environment. Live keys (sk_live_ / rk_live_) are refused, so this template cannot take real money.
// Going live is a deliberate code change after a client signs, not a config flip.
// No webhook secret is needed: on return, the server asks Stripe for the session's payment_status.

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
      // One line per item plus a tax line. Stripe line items can't be negative, so an order with a
      // loyalty discount is sent as a single line for the already-discounted total.
      if (order.discountCents > 0) {
        f["line_items[0][price_data][currency]"] = order.currency;
        f["line_items[0][price_data][product_data][name]"] = `Order ${order.id} (incl. ${order.reward?.name || "reward"} and tax)`;
        f["line_items[0][price_data][unit_amount]"] = String(order.totalCents);
        f["line_items[0][quantity]"] = "1";
      } else {
        const lines = [...order.items.map(i => ({ name: i.name, cents: i.unitCents, qty: i.qty })), ...(order.taxCents ? [{ name: "Sales tax", cents: order.taxCents, qty: 1 }] : [])];
        lines.forEach((l, n) => {
          f[`line_items[${n}][price_data][currency]`] = order.currency;
          f[`line_items[${n}][price_data][product_data][name]`] = l.name;
          f[`line_items[${n}][price_data][unit_amount]`] = String(l.cents);
          f[`line_items[${n}][quantity]`] = String(l.qty);
        });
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
  return env.PAYMENTS === "stripe" ? stripePayments() : mockPayments();
}
