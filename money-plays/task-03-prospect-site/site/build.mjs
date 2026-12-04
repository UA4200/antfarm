// TASK-03 prospect-site builder. Zero dependencies: Node 18+ only.
// Usage: node build.mjs [path/to/business.json] [outDir]
// Renders a single static, SEO-ready page (no client-side rendering) into outDir.
import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const cfgPath = resolve(process.argv[2] || join(here, "business.json"));
const outDir = resolve(process.argv[3] || join(here, "dist"));
const b = JSON.parse(readFileSync(cfgPath, "utf8"));

// ---------- validation (fail loudly, never ship a broken page) ----------
const errors = [];
const need = (cond, msg) => { if (!cond) errors.push(msg); };
need(b.name, "name is required");
need(/^\+\d{8,15}$/.test(b.phoneE164 || ""), "phoneE164 must look like +15550100199");
need(b.address?.street && b.address?.city, "address.street and address.city are required");
need(typeof b.geo?.lat === "number" && typeof b.geo?.lng === "number", "geo.lat/geo.lng must be numbers");
need(Array.isArray(b.services) && b.services.length > 0, "at least one service is required");
need(["embed", "request"].includes(b.booking?.mode), "booking.mode must be 'embed' or 'request'");
if (b.booking?.mode === "embed") need(/^https:\/\//.test(b.booking.embedUrl || ""), "booking.embedUrl must be https:// when mode is 'embed'");
for (const k of ["primary", "accent", "ink"]) need(/^#[0-9a-f]{6}$/i.test(b.brand?.[k] || ""), `brand.${k} must be a 6-digit hex colour`);
const demo = b.demo?.enabled !== false; // default ON: safer for unsolicited previews
if (demo) need(b.demo?.preparedFor, "demo.preparedFor is required when demo mode is on");
(b.sameAs || []).forEach((u, i) => need(/^https:\/\//.test(u), `sameAs[${i}] must be an https:// URL`));
if (errors.length) { console.error("business.json invalid:\n - " + errors.join("\n - ")); process.exit(1); }

// ---------- helpers ----------
const esc = (s = "") => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const stars = n => "★".repeat(Math.round(n)) + "☆".repeat(5 - Math.round(n));
const a = b.address;
const fullAddr = [a.street, a.city, [a.region, a.postal].filter(Boolean).join(" ")].filter(Boolean).join(", ");
const telHref = `tel:${b.phoneE164}`;
const waNum = (b.whatsappE164 || "").replace(/\D/g, "");
const { lat, lng } = b.geo;
const d = 0.006;
// OpenStreetMap embed: free, no API key, no account.
const mapSrc = `https://www.openstreetmap.org/export/embed.html?bbox=${lng - d}%2C${lat - d}%2C${lng + d}%2C${lat + d}&layer=mapnik&marker=${lat}%2C${lng}`;
const directions = `https://www.openstreetmap.org/directions?route=%3B${lat}%2C${lng}`;
const gmaps = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(b.name + " " + fullAddr)}`;

// ---------- schema.org JSON-LD (feeds TASK-09 audit + AI search) ----------
const ld = {
  "@context": "https://schema.org",
  "@type": b.schemaType || "LocalBusiness",
  name: b.name,
  description: b.tagline,
  url: b.siteUrl,
  telephone: b.phoneE164,
  ...(b.email ? { email: b.email } : {}),
  ...(b.sameAs?.length ? { sameAs: b.sameAs } : {}),
  ...(b.ogImage ? { image: b.ogImage } : {}),
  address: { "@type": "PostalAddress", streetAddress: a.street, addressLocality: a.city, addressRegion: a.region, postalCode: a.postal, addressCountry: a.country },
  geo: { "@type": "GeoCoordinates", latitude: lat, longitude: lng },
  openingHoursSpecification: (b.hours || []).map(h => ({ "@type": "OpeningHoursSpecification", dayOfWeek: h.schema, opens: h.open, closes: h.close })),
  hasOfferCatalog: { "@type": "OfferCatalog", name: "Services", itemListElement: b.services.map(s => ({ "@type": "Offer", itemOffered: { "@type": "Service", name: s.name, description: s.desc } })) },
  ...(b.reviews?.count > 0 ? { aggregateRating: { "@type": "AggregateRating", ratingValue: b.reviews.rating, reviewCount: b.reviews.count } } : {}),
};
const faqLd = (b.faq || []).length ? { "@context": "https://schema.org", "@type": "FAQPage", mainEntity: b.faq.map(f => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })) } : null;
const ldTag = o => `<script type="application/ld+json">${JSON.stringify(o).replace(/</g, "\\u003c")}</script>`;

// ---------- sections ----------
const servicesHtml = b.services.map(s => `
      <li class="card">
        <h3>${esc(s.name)}</h3>
        <p>${esc(s.desc)}</p>
        ${s.price ? `<p class="price">${esc(s.price)}</p>` : ""}
      </li>`).join("");

const reviewsHtml = (b.reviews?.items || []).map(r => `
      <figure class="card review">
        <div class="stars" aria-label="${r.rating} out of 5 stars">${stars(r.rating)}</div>
        <blockquote>${esc(r.text)}</blockquote>
        <figcaption>${esc(r.author)}</figcaption>
      </figure>`).join("");

const hoursHtml = (b.hours || []).map(h => `<li><span>${esc(h.days)}</span><span>${esc(h.open)}–${esc(h.close)}</span></li>`).join("");

const bookingHtml = b.booking.mode === "embed"
  ? `<iframe class="booking-embed" src="${esc(b.booking.embedUrl)}" title="Book with ${esc(b.name)}" loading="lazy"></iframe>`
  : `<form class="booking-form" id="booking" data-wa="${esc(waNum)}" data-tel="${esc(b.phoneE164)}" data-email="${esc(b.email || "")}" data-biz="${esc(b.name)}">
        <div class="row">
          <label>Name<input name="name" required autocomplete="name"></label>
          <label>Phone<input name="phone" type="tel" required autocomplete="tel"></label>
        </div>
        <div class="row">
          <label>Service<select name="service">${b.services.map(s => `<option>${esc(s.name)}</option>`).join("")}</select></label>
          <label>Preferred day<input name="day" type="date"></label>
        </div>
        <label>Anything we should know?<textarea name="note" rows="3"></textarea></label>
        <div class="actions">
          ${waNum ? `<button type="submit" name="via" value="wa" class="btn">Send via WhatsApp</button>` : ""}
          <button type="submit" name="via" value="sms" class="btn ${waNum ? "ghost" : ""}">Send via text</button>
          ${b.email ? `<button type="submit" name="via" value="email" class="btn ghost">Send via email</button>` : ""}
        </div>
        <p class="fine">This opens a message on your own phone. Nothing is sent until you press send there.</p>
      </form>`;

const faqHtml = (b.faq || []).map(f => `<details><summary>${esc(f.q)}</summary><p>${esc(f.a)}</p></details>`).join("");

const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(b.name)} | ${esc(b.category)} in ${esc(a.city)}</title>
  <meta name="description" content="${esc(b.tagline)}. ${esc(b.category)} in ${esc(a.city)}. Call ${esc(b.phoneDisplay)} or book online.">
  <link rel="canonical" href="${esc(b.siteUrl)}">
  <meta property="og:title" content="${esc(b.name)}">
  <meta property="og:description" content="${esc(b.tagline)}">
  <meta property="og:type" content="website">
  ${b.ogImage ? `<meta property="og:image" content="${esc(b.ogImage)}">` : ""}
  ${demo ? `<meta name="robots" content="noindex, nofollow">` : ""}
  <meta name="theme-color" content="${b.brand.primary}">
  <style>:root{--primary:${b.brand.primary};--accent:${b.brand.accent};--ink:${b.brand.ink}}</style>
  <link rel="stylesheet" href="styles.css">
  ${ldTag(ld)}
  ${faqLd ? ldTag(faqLd) : ""}
</head>
<body>
  ${demo ? `<div class="demo-banner" role="note">Demo preview prepared for ${esc(b.demo.preparedFor)}. This is not ${esc(b.demo.preparedFor)}'s official website.</div>` : ""}
  <header class="top">
    <div class="wrap bar">
      <a class="logo" href="#">${esc(b.name)}</a>
      <nav aria-label="Main"><a href="#services">Services</a><a href="#reviews">Reviews</a><a href="#visit">Visit</a><a href="#book" class="btn sm">${esc(b.booking.ctaLabel)}</a></nav>
    </div>
  </header>

  <main>
    <section class="hero">
      <div class="wrap">
        <p class="eyebrow">${esc(b.category)} · ${esc(a.city)}</p>
        <h1>${esc(b.tagline)}</h1>
        ${b.reviews?.count > 0 ? `<p class="rating"><span class="stars">${stars(b.reviews.rating)}</span> ${b.reviews.rating} from ${b.reviews.count} ${esc(b.reviews.sourceLabel || "")} reviews</p>` : ""}
        <div class="actions">
          <a class="btn" href="${telHref}" data-track="call-hero">Call ${esc(b.phoneDisplay)}</a>
          <a class="btn ghost" href="#book">${esc(b.booking.ctaLabel)}</a>
        </div>
      </div>
    </section>

    ${b.about ? `<section id="about" class="wrap"><h2>About ${esc(b.name)}</h2><p>${esc(b.about)}</p></section>` : ""}

    <section id="services" class="wrap">
      <h2>Services</h2>
      <ul class="grid">${servicesHtml}
      </ul>
    </section>

    <section id="reviews" class="band">
      <div class="wrap">
        <h2>What patients and customers say</h2>
        <div class="grid">${reviewsHtml}
        </div>
        ${b.reviews?.sourceUrl ? `<p><a href="${esc(b.reviews.sourceUrl)}" rel="noopener" target="_blank">Read all reviews on ${esc(b.reviews.sourceLabel)}</a></p>` : ""}
      </div>
    </section>

    <section id="book" class="wrap">
      <h2>${esc(b.booking.ctaLabel)}</h2>
      ${bookingHtml}
    </section>

    <section id="visit" class="wrap visit">
      <div>
        <h2>Visit us</h2>
        <address>${esc(fullAddr)}</address>
        <ul class="hours">${hoursHtml}</ul>
        <p class="actions"><a class="btn" href="${telHref}" data-track="call-visit">Call now</a><a class="btn ghost" href="${gmaps}" rel="noopener" target="_blank">Directions</a></p>
        <p class="fine"><a href="${directions}" rel="noopener" target="_blank">Directions on OpenStreetMap</a></p>
      </div>
      <iframe class="map" title="Map to ${esc(b.name)}" src="${mapSrc}" loading="lazy"></iframe>
    </section>

    ${faqHtml ? `<section id="faq" class="wrap"><h2>Questions</h2>${faqHtml}</section>` : ""}
  </main>

  <footer class="wrap foot">
    <p>© ${new Date().getFullYear()} ${esc(b.name)} · ${esc(fullAddr)} · <a href="${telHref}">${esc(b.phoneDisplay)}</a></p>
  </footer>

  <a class="callbar" href="${telHref}" data-track="call-sticky" aria-label="Call ${esc(b.name)}">📞 Tap to call ${esc(b.phoneDisplay)}</a>
  <script src="app.js" defer></script>
</body>
</html>
`;

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "index.html"), html);
for (const f of ["styles.css", "app.js"]) copyFileSync(join(here, f), join(outDir, f));
writeFileSync(join(outDir, "robots.txt"), demo
  ? `User-agent: *\nDisallow: /\n`
  : `User-agent: *\nAllow: /\nSitemap: ${b.siteUrl.replace(/\/$/, "")}/sitemap.xml\n`);
// llms.txt: plain-language summary for AI search / assistants (llmstxt.org convention)
writeFileSync(join(outDir, "llms.txt"), [
  `# ${b.name}`, "", `> ${b.tagline}. ${b.category} in ${a.city}.`, "",
  ...(demo ? [`Note: demo preview prepared for ${b.demo.preparedFor}; not their official website.`, ""] : []),
  b.about ? b.about + "\n" : "",
  "## Contact", `- Phone: ${b.phoneDisplay}`, `- Address: ${fullAddr}`,
  ...(b.hours || []).map(h => `- Hours: ${h.days} ${h.open}-${h.close}`), "",
  "## Services", ...b.services.map(s => `- ${s.name}: ${s.desc}${s.price ? ` (${s.price})` : ""}`), "",
  ...((b.faq || []).length ? ["## FAQ", ...b.faq.map(f => `- ${f.q} ${f.a}`)] : []),
].join("\n") + "\n");
writeFileSync(join(outDir, "sitemap.xml"), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${esc(b.siteUrl)}</loc></url></urlset>\n`);
writeFileSync(join(outDir, "health"), "ok\n");
console.log(`Built ${b.name} -> ${outDir}${demo ? " [DEMO MODE: banner + noindex]" : ""}`);
