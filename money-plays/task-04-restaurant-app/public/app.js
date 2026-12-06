// TASK-04 front end. No framework. All prices are re-computed on the server.
(() => {
  const $ = s => document.querySelector(s);
  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) k === "class" ? (n.className = v) : k.startsWith("on") ? n.addEventListener(k.slice(2), v) : n.setAttribute(k, v);
    kids.flat().forEach(k => n.append(k instanceof Node ? k : document.createTextNode(k)));
    return n;
  };
  const api = async (path, body) => {
    const r = await fetch(path, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {});
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `Error ${r.status}`);
    return j;
  };
  const store = { get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} } };

  let cfg, money, cart = store.get("t04-cart", {}), rewardId = "", memberPoints = 0;

  const saveCart = () => { store.set("t04-cart", cart); renderCart(); };
  const items = () => new Map(cfg.menu.flatMap(c => c.items).map(i => [i.id, i]));

  function renderMenu() {
    const root = $("#menu"); root.textContent = "";
    for (const c of cfg.menu) {
      root.append(el("h3", { class: "cat" }, c.category));
      const ul = el("ul", { class: "dishes" });
      for (const it of c.items) {
        ul.append(el("li", { class: "dish" + (it.soldOut ? " soldout" : "") },
          el("div", {}, el("h4", {}, it.name), el("p", { class: "muted small" }, it.desc || ""), (it.tags || []).length ? el("p", { class: "tags" }, it.tags.map(t => el("span", {}, t))) : ""),
          el("div", { class: "buy" }, el("span", { class: "price" }, money(it.priceCents)),
            it.soldOut || !cfg.ordering ? el("span", { class: "muted small" }, it.soldOut ? "Sold out" : "")
              : el("button", { class: "btn small", type: "button", "aria-label": `Add ${it.name}`, onclick: () => { cart[it.id] = (cart[it.id] || 0) + 1; saveCart(); } }, "Add"))));
      }
      root.append(ul);
    }
  }

  async function renderCart() {
    const lines = $("#cart-lines"), idx = items(); lines.textContent = "";
    for (const id of Object.keys(cart)) if (!idx.has(id) || idx.get(id).soldOut || cart[id] < 1) delete cart[id];
    const ids = Object.keys(cart);
    $("#checkout").hidden = !ids.length;
    const n = ids.reduce((t, id) => t + cart[id], 0), bar = $("#cartbar");
    bar.hidden = !n; document.body.classList.toggle("has-cart", !!n);
    bar.textContent = n ? `View order · ${n} item${n > 1 ? "s" : ""} · ${money(ids.reduce((t, id) => t + idx.get(id).priceCents * cart[id], 0))}` : "";
    if (!ids.length) { lines.append(el("li", { class: "muted" }, "Nothing yet. Tap Add on a dish.")); $("#cart-totals").textContent = ""; $("#cart-reward").textContent = ""; return; }
    for (const id of ids) {
      const it = idx.get(id);
      lines.append(el("li", { class: "line" }, el("span", {}, it.name),
        el("span", { class: "qty" },
          el("button", { type: "button", class: "q", "aria-label": `One less ${it.name}`, onclick: () => { cart[id]--; saveCart(); } }, "−"),
          el("span", {}, String(cart[id])),
          el("button", { type: "button", class: "q", "aria-label": `One more ${it.name}`, onclick: () => { cart[id]++; saveCart(); } }, "+")),
        el("span", { class: "price" }, money(it.priceCents * cart[id]))));
    }
    renderRewardPicker();
    const phone = $("#checkout [name=phone]").value;
    try {
      const q = await api("/api/orders/quote", { lines: ids.map(id => ({ id, qty: cart[id] })), rewardId: rewardId || undefined, phone: phone || undefined });
      const dl = $("#cart-totals"); dl.textContent = "";
      const row = (k, v, cls = "") => dl.append(el("dt", { class: cls }, k), el("dd", { class: cls }, v));
      row("Subtotal", money(q.subtotalCents));
      if (q.discountCents) row(q.reward.name, "−" + money(q.discountCents));
      else if (q.reward) row(q.reward.name, "applied");
      row("Tax", money(q.taxCents));
      row("Total", money(q.totalCents), "total");
      $("#checkout .err").textContent = "";
    } catch (e) { $("#cart-totals").textContent = ""; $("#checkout .err").textContent = e.message; }
  }

  function renderRewardPicker() {
    const box = $("#cart-reward"); box.textContent = "";
    if (!cfg.loyalty) return;
    const open = cfg.loyalty.rewards.filter(r => r.points <= memberPoints);
    if (!open.length) { box.append(el("p", { class: "muted small" }, memberPoints ? `You have ${memberPoints} points.` : "Enter your mobile below to use reward points.")); return; }
    const sel = el("select", { "aria-label": "Use a reward", onchange: e => { rewardId = e.target.value; renderCart(); } },
      el("option", { value: "" }, `Use a reward (${memberPoints} pts)`), open.map(r => { const o = el("option", { value: r.id }, `${r.name} · ${r.points} pts`); if (r.id === rewardId) o.selected = true; return o; }));
    box.append(sel);
  }

  async function lookupPoints(phone) {
    if (!cfg.loyalty || !phone) return;
    try { const r = await api(`/api/loyalty?phone=${encodeURIComponent(phone)}`); memberPoints = r.points; } catch { memberPoints = 0; }
    if (!cfg.loyalty.rewards.some(r => r.id === rewardId && r.points <= memberPoints)) rewardId = "";
    renderCart();
  }

  async function checkout(e) {
    e.preventDefault();
    const f = new FormData(e.target), btn = e.target.querySelector("button"), err = e.target.querySelector(".err");
    btn.disabled = true; err.textContent = "";
    try {
      const r = await api("/api/orders", { lines: Object.keys(cart).map(id => ({ id, qty: cart[id] })), rewardId: rewardId || undefined, customer: { name: f.get("name"), phone: f.get("phone"), email: f.get("email") } });
      cart = {}; store.set("t04-cart", cart);
      location.href = r.checkoutUrl || `/?order=${encodeURIComponent(r.orderId)}#status`;
    } catch (x) { err.textContent = x.message; btn.disabled = false; }
  }

  async function showStatus(id) {
    const box = $("#status");
    try {
      const o = await api(`/api/orders/status?id=${encodeURIComponent(id)}`);
      box.hidden = false; box.textContent = "";
      const paid = o.status === "paid", closed = o.status === "cancelled" || o.status === "failed";
      const atCounter = o.payment === "pickup" && !paid && !closed;
      const when = o.readyAt ? new Date(o.readyAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: cfg.timezone }) : "";
      if (closed) {
        box.append(el("h2", {}, "This order was cancelled"), el("p", {}, "You were not charged, and any reward points held for it are back in your balance."), el("p", { class: "muted small" }, `Order ${o.id}`));
        return box.scrollIntoView();
      }
      box.append(el("h2", {}, paid || atCounter ? `Thanks, ${o.firstName}. Your order is in.` : "Payment not completed"),
        el("p", {}, paid ? `Ready for pickup around ${when}. Total ${money(o.totalCents)}.`
          : atCounter ? `Ready for pickup around ${when}. Pay ${money(o.totalCents)} at the counter. Reward points are added when you pay.`
          : "Your card was not charged. Any reward points held for this order are released if checkout expires or staff cancel it."),
        paid && o.pointsEarned ? el("p", { class: "ok" }, `You earned ${o.pointsEarned} reward points.`) : "",
        el("p", { class: "muted small" }, `Order ${o.id}`));
      box.scrollIntoView();
    } catch (x) { box.hidden = false; box.textContent = x.message; }
  }

  // ---------- booking ----------
  async function loadSlots() {
    const f = $("#booking"), date = f.date.value, party = Number(f.partySize.value), box = $("#slots");
    box.textContent = ""; if (!date) return;
    try {
      const r = await api(`/api/availability?date=${date}`);
      const ok = r.slots.filter(s => s.coversLeft >= party);
      if (!ok.length) { box.append(el("p", { class: "muted small" }, "No open times that day for that party size. Try another date or call us.")); return; }
      ok.forEach((s, i) => box.append(el("label", { class: "slot" }, el("input", { type: "radio", name: "time", value: s.time, required: "" }), el("span", {}, fmtTime(s.time)))));
    } catch (x) { box.append(el("p", { class: "err" }, x.message)); }
  }
  const fmtTime = t => { const [h, m] = t.split(":").map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };
  async function book(e) {
    e.preventDefault();
    const f = e.target, err = f.querySelector(".err"), ok = f.querySelector(".ok"), btn = f.querySelector("button[type=submit]");
    err.textContent = ok.textContent = ""; btn.disabled = true;
    try {
      const d = Object.fromEntries(new FormData(f));
      const r = await api("/api/bookings", { ...d, partySize: Number(d.partySize) });
      ok.textContent = `Booked: ${r.partySize} on ${r.date} at ${fmtTime(r.time)} for ${r.name}. Reference ${r.id}.`;
      f.reset(); $("#slots").textContent = "";
    } catch (x) { err.textContent = x.message; loadSlots(); }
    btn.disabled = false;
  }

  // ---------- loyalty ----------
  async function loyalty(e) {
    e.preventDefault();
    const f = e.target, action = e.submitter?.value || "check", out = $("#loyalty-out"), err = $("#loyalty-err");
    out.textContent = err.textContent = "";
    try {
      if (action === "join") {
        const r = await api("/api/loyalty/join", { phone: f.phone.value, name: f.name.value });
        out.textContent = r.joined ? `Welcome! You start with ${r.points} points.` : `You're already a member with ${r.points} points.`;
      } else {
        const r = await api(`/api/loyalty?phone=${encodeURIComponent(f.phone.value)}`);
        out.textContent = r.member ? `You have ${r.points} points. ${r.rewards.filter(x => x.unlocked).map(x => x.name).join(", ") || "Keep going!"}` : "Not a member yet. Add your name and tap Join.";
      }
    } catch (x) { err.textContent = x.message; }
  }

  async function init() {
    cfg = await api("/api/config");
    const fmt = new Intl.NumberFormat("en-US", { style: "currency", currency: cfg.currency.toUpperCase() });
    money = c => fmt.format(c / 100);
    const tel = `tel:${cfg.phoneE164}`;
    for (const id of ["#call-top", "#callbar", "#call-foot"]) $(id).href = tel;
    $("#call-foot").textContent = cfg.phoneE164.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, "($1) $2-$3");
    const a = cfg.address; $("#addr").textContent = `${a.street}, ${a.city}, ${a.region} ${a.postal}`;
    const be = cfg.backends;
    $("#backend-note").textContent = be.payments === "mock" ? "Template mode: payments are simulated and nothing is charged." : be.payments === "stripe" ? "Stripe test mode: use card 4242 4242 4242 4242. Nothing is charged." : "Order ahead, pay at the counter.";
    if (be.payments === "pickup") $("#checkout button[type=submit]").textContent = "Place order (pay at pickup)";

    if (cfg.ordering) { $("#prep").textContent = cfg.ordering.prepMinutes; $("#checkout").addEventListener("submit", checkout); $("#checkout [name=phone]").addEventListener("change", e => lookupPoints(e.target.value)); }
    else $("#cart").hidden = true;
    renderMenu(); renderCart();

    if (cfg.booking) {
      const f = $("#booking");
      for (let n = 1; n <= cfg.booking.maxPartySize; n++) f.partySize.append(el("option", { value: String(n) }, `${n} ${n === 1 ? "guest" : "guests"}`));
      f.partySize.value = "2";
      f.date.min = cfg.booking.today;
      const max = new Date(cfg.booking.today + "T12:00:00Z"); max.setUTCDate(max.getUTCDate() + cfg.booking.daysAhead); f.date.max = max.toISOString().slice(0, 10);
      f.date.addEventListener("change", loadSlots); f.partySize.addEventListener("change", loadSlots); f.addEventListener("submit", book);
    } else $("#book").hidden = true;

    if (cfg.loyalty) {
      $("#rewards-intro").textContent = `Earn ${cfg.loyalty.pointsPerDollar} point per $1 on pickup orders${cfg.loyalty.signupBonus ? `, plus ${cfg.loyalty.signupBonus} points when you join` : ""}.`;
      $("#reward-list").append(...cfg.loyalty.rewards.map(r => el("li", {}, el("strong", {}, `${r.points} pts`), el("span", {}, r.name))));
      $("#loyalty").addEventListener("submit", loyalty);
    } else $("#rewards").hidden = true;

    const id = new URLSearchParams(location.search).get("order");
    if (id) showStatus(id);
  }
  init().catch(e => { $("#menu").textContent = `Could not load the menu: ${e.message}`; });
})();
