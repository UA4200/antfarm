// Restaurant app front end. Plain JS, no build step. Prices shown here are display-only; the server re-prices every order.
(async () => {
  const $ = s => document.querySelector(s);
  const money = c => `$${(c / 100).toFixed(2)}`;
  const api = async (path, opts = {}) => {
    const r = await fetch(path, { ...opts, headers: { "content-type": "application/json" } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `Error ${r.status}`);
    return j;
  };
  const cfg = await api("/api/config");
  const root = document.documentElement.style;
  root.setProperty("--primary", cfg.brand.primary); root.setProperty("--accent", cfg.brand.accent); root.setProperty("--ink", cfg.brand.ink);
  document.title = `${cfg.name} | Order, book, rewards`;
  $("#name").textContent = cfg.name;
  $("#tagline").textContent = cfg.tagline;
  $("#addr").textContent = cfg.address;
  $("#call").href = `tel:${cfg.phoneE164}`; $("#call").textContent = `Call ${cfg.phoneDisplay}`;
  $("#hours").textContent = cfg.hours.map(h => `${h.days} ${h.open}–${h.close}`).join(" · ") + ` · ${cfg.address}`;
  $("#modeNote").textContent = cfg.mode.payments === "stripe" ? "Secure card payment at checkout." : "Pay at pickup.";
  $("#rewardRule").textContent = `Earn ${cfg.loyalty.pointsPerDollar} point per $1. ${cfg.loyalty.rewardAtPoints} points = ${money(cfg.loyalty.rewardValueCents)} off.`;
  $("#party").max = cfg.maxPartySize;
  $("#slots").innerHTML = cfg.slots.map(s => `<option>${s}</option>`).join("");
  $('#booking [name="date"]').min = new Date().toISOString().slice(0, 10);

  // menu
  const cats = [...new Set(cfg.menu.map(m => m.category))];
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  $("#menuList").innerHTML = cats.map(c => `<h3>${esc(c)}</h3><ul class="items">${cfg.menu.filter(m => m.category === c).map(m => `
    <li class="item"><div><strong>${esc(m.name)}</strong><p class="muted">${esc(m.desc)}</p></div>
    <div class="buy"><span>${money(m.priceCents)}</span><button class="btn sm" data-add="${esc(m.id)}" aria-label="Add ${esc(m.name)}">Add</button></div></li>`).join("")}</ul>`).join("");

  // cart
  const cart = new Map();
  const render = () => {
    const lines = [...cart].map(([id, qty]) => ({ m: cfg.menu.find(x => x.id === id), qty }));
    $("#cartLines").innerHTML = lines.length ? lines.map(({ m, qty }) => `<li><span>${qty} × ${esc(m.name)}</span>
      <span><button class="link" data-dec="${esc(m.id)}" aria-label="Remove one">−</button> ${money(m.priceCents * qty)}</span></li>`).join("") : '<li class="muted">Nothing yet.</li>';
    $("#subtotal").textContent = money(lines.reduce((s, l) => s + l.m.priceCents * l.qty, 0));
  };
  document.addEventListener("click", e => {
    const add = e.target.dataset?.add, dec = e.target.dataset?.dec;
    if (add) { cart.set(add, Math.min(20, (cart.get(add) || 0) + 1)); render(); }
    if (dec) { const q = (cart.get(dec) || 0) - 1; q > 0 ? cart.set(dec, q) : cart.delete(dec); render(); }
  });

  $("#checkout").addEventListener("submit", async e => {
    e.preventDefault();
    const f = new FormData(e.target);
    $("#orderMsg").textContent = "Placing order…";
    try {
      const r = await api("/api/orders", { method: "POST", body: JSON.stringify({ name: f.get("name"), phone: f.get("phone"), redeem: f.get("redeem") === "on",
        items: [...cart].map(([id, qty]) => ({ id, qty })) }) });
      if (r.checkoutUrl) { window.location.href = r.checkoutUrl; return; }
      cart.clear(); render();
      $("#orderMsg").textContent = `${r.message} Order ${r.order.id}.${r.order.discountCents ? ` Reward applied: −${money(r.order.discountCents)}.` : ""}`;
    } catch (err) { $("#orderMsg").textContent = err.message; }
  });

  $("#booking").addEventListener("submit", async e => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    try {
      const r = await api("/api/bookings", { method: "POST", body: JSON.stringify({ ...f, party: Number(f.party) }) });
      $("#bookMsg").textContent = `Booked: ${r.booking.party} on ${r.booking.date} at ${r.booking.time}. See you then.`;
      e.target.reset();
    } catch (err) { $("#bookMsg").textContent = err.message; }
  });

  $("#loyalty").addEventListener("submit", async e => {
    e.preventDefault();
    try {
      const r = await api(`/api/loyalty?phone=${encodeURIComponent(new FormData(e.target).get("phone"))}`);
      $("#loyaltyMsg").textContent = `${r.points} points.${r.canRedeem ? " You have a reward ready." : ` ${r.rewardAtPoints - r.points} to your next reward.`}`;
    } catch (err) { $("#loyaltyMsg").textContent = err.message; }
  });

  const qs = new URLSearchParams(location.search);
  if (qs.get("paid")) $("#orderMsg").textContent = "Payment received. Thanks, see you at pickup!";
  if (qs.get("cancelled")) $("#orderMsg").textContent = "Payment cancelled. Your cart is still here if you want to try again.";
})();
