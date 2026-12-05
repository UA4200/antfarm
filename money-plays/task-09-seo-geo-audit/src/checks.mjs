// Scoring. Each check returns pass (1), warn (0.5), fail (0), or na (excluded).
// Category score = weighted mean x 100. Overall = mean of category scores (equal weights, 20% each).
import { robotsAllows } from './html.mjs';

export const AI_CRAWLERS = ['GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'Claude-SearchBot', 'PerplexityBot', 'Google-Extended', 'Applebot-Extended'];
const LOCAL_TYPES = new Set(['localbusiness', 'dentist', 'medicalbusiness', 'medicalclinic', 'physician', 'optician', 'veterinarycare',
  'restaurant', 'foodestablishment', 'cafeorcoffeeshop', 'bakery', 'barorpub', 'homeandconstructionbusiness', 'plumber', 'electrician',
  'hvacbusiness', 'roofingcontractor', 'generalcontractor', 'housepainter', 'locksmith', 'movingcompany', 'autorepair', 'automotivebusiness',
  'beautysalon', 'hairsalon', 'nailsalon', 'dayspa', 'healthandbeautybusiness', 'legalservice', 'attorney', 'professionalservice',
  'accountingservice', 'financialservice', 'insuranceagency', 'store', 'exercisegym', 'healthclub', 'childcare', 'drycleaningorlaundry',
  'realestateagent', 'lodgingbusiness', 'hotel', 'tattooparlor', 'emergencyservice', 'entertainmentbusiness', 'sportsactivitylocation']);
const LISTING_HOSTS = [
  ['Google Business Profile', /(google\.[a-z.]+\/maps|maps\.google|g\.page|goo\.gl\/maps|maps\.app\.goo\.gl|business\.google)/i],
  ['Yelp', /yelp\./i], ['Facebook', /facebook\.com/i], ['Apple Maps', /maps\.apple\.com/i],
  ['Bing Places', /bing\.com\/maps|bingplaces/i], ['BBB', /bbb\.org/i], ['Nextdoor', /nextdoor\.com/i],
  ['TripAdvisor', /tripadvisor\./i], ['Healthgrades', /healthgrades\.com/i], ['Zocdoc', /zocdoc\.com/i], ['Angi', /angi\.com|angieslist/i],
];

const types = (n) => [].concat(n['@type'] ?? []).map((t) => String(t).toLowerCase());
const check = (id, label, status, detail, fix, weight = 1) => ({ id, label, status, detail, fix, weight });
const between = (n, lo, hi) => n >= lo && n <= hi;

function titles(x) {
  const t = x.title, d = x.description;
  return [
    check('title', 'Title tag', !t ? 'fail' : between(t.length, 30, 60) ? 'pass' : 'warn',
      t ? `"${t}" (${t.length} chars)` : 'Missing', 'Write a 30–60 character title: primary service + city + brand.', 2),
    check('description', 'Meta description', !d ? 'fail' : between(d.length, 70, 160) ? 'pass' : 'warn',
      d ? `${d.length} chars` : 'Missing', 'Add a 70–160 character description with the service, city and a call to action.', 1.5),
    check('h1', 'Single H1', x.h1.length === 1 ? 'pass' : x.h1.length === 0 ? 'fail' : 'warn',
      x.h1.length ? `${x.h1.length} H1: "${x.h1[0].slice(0, 70)}"` : 'No H1', 'Use exactly one H1 that names the main service.'),
    check('canonical', 'Canonical URL', x.canonical ? 'pass' : 'warn', x.canonical || 'Missing', 'Add <link rel="canonical"> to prevent duplicate-URL dilution.'),
    check('indexable', 'Indexable (no noindex)', /noindex/.test(x.robotsMeta) ? 'fail' : 'pass', x.robotsMeta || 'No robots meta', 'Remove noindex from the page.', 2),
    check('lang', 'HTML lang attribute', x.lang ? 'pass' : 'warn', x.lang || 'Missing', 'Set <html lang="en"> (or the right language).', 0.5),
    check('viewport', 'Mobile viewport', /width=device-width/.test(x.viewport) ? 'pass' : 'fail', x.viewport || 'Missing', 'Add <meta name="viewport" content="width=device-width, initial-scale=1">.', 1.5),
    check('og', 'Social preview (Open Graph)', x.og.title && x.og.image ? 'pass' : x.og.title || x.og.image ? 'warn' : 'fail',
      `og:title ${x.og.title ? 'yes' : 'no'}, og:image ${x.og.image ? 'yes' : 'no'}`, 'Add og:title, og:description and og:image so shares look professional.', 0.5),
    check('alt', 'Image alt text', x.images.total === 0 ? 'na' : x.images.missingAlt === 0 ? 'pass' : x.images.missingAlt / x.images.total <= 0.2 ? 'warn' : 'fail',
      `${x.images.missingAlt}/${x.images.total} images missing alt`, 'Describe every meaningful image in its alt attribute.', 0.5),
  ];
}

function schema(x) {
  const local = x.jsonLd.find((n) => types(n).some((t) => LOCAL_TYPES.has(t)));
  const org = local ?? x.jsonLd.find((n) => types(n).includes('organization'));
  const has = (k) => local && local[k] != null && local[k] !== '';
  const addr = local?.address;
  const addrOk = addr && (typeof addr === 'string' || (addr.streetAddress && addr.addressLocality));
  return [
    check('ld_present', 'Structured data present', x.jsonLd.length ? 'pass' : x.microdata ? 'warn' : 'fail',
      x.jsonLd.length ? `${x.jsonLd.length} JSON-LD node(s): ${[...new Set(x.jsonLd.flatMap(types))].slice(0, 6).join(', ')}` : x.microdata ? 'Microdata only' : 'None',
      'Add JSON-LD structured data (LocalBusiness or the right subtype).', 1.5),
    check('ld_valid', 'JSON-LD parses', x.jsonLdErrors.length ? 'fail' : x.jsonLd.length ? 'pass' : 'na',
      x.jsonLdErrors.length ? `${x.jsonLdErrors.length} block(s) failed to parse` : 'OK', 'Fix the JSON syntax in ld+json blocks.'),
    check('ld_local', 'LocalBusiness type', local ? 'pass' : org ? 'warn' : 'fail',
      local ? types(local).join(', ') : org ? 'Organization only' : 'Missing', 'Use the most specific LocalBusiness subtype (e.g., Dentist, Plumber, Restaurant).', 2),
    check('ld_nap', 'Name, address, phone in schema', !local ? 'fail' : has('name') && addrOk && has('telephone') ? 'pass' : 'warn',
      local ? `name ${has('name') ? 'yes' : 'no'}, address ${addrOk ? 'yes' : 'no'}, telephone ${has('telephone') ? 'yes' : 'no'}` : 'No LocalBusiness node',
      'Include name, full PostalAddress and telephone in the LocalBusiness node.', 2),
    check('ld_hours', 'Opening hours', !local ? 'fail' : has('openingHoursSpecification') || has('openingHours') ? 'pass' : 'warn',
      local && (has('openingHoursSpecification') || has('openingHours')) ? 'Present' : 'Missing', 'Add openingHoursSpecification.'),
    check('ld_geo', 'Geo coordinates', !local ? 'fail' : has('geo') ? 'pass' : 'warn', has('geo') ? 'Present' : 'Missing', 'Add geo (latitude/longitude).', 0.5),
    check('ld_sameas', 'sameAs profile links', !org ? 'fail' : [].concat(org.sameAs ?? []).length >= 2 ? 'pass' : [].concat(org.sameAs ?? []).length ? 'warn' : 'fail',
      `${[].concat(org?.sameAs ?? []).length} link(s)`, 'List the Google Business Profile, Yelp, Facebook, etc. in sameAs.'),
    check('ld_reviews', 'Review / rating markup', x.jsonLd.some((n) => n.aggregateRating || n.review || types(n).includes('review')) ? 'pass' : 'warn',
      x.jsonLd.some((n) => n.aggregateRating || n.review || types(n).includes('review')) ? 'Present' : 'None found', 'Mark up genuine, first-party reviews only (Google ignores self-serving LocalBusiness ratings for stars, but AI engines read them).', 0.5),
  ];
}

function speed(x, f) {
  const kb = Math.round(f.bytes / 1024);
  const compressed = /gzip|br|zstd|deflate/i.test(f.headers['content-encoding'] ?? '');
  const out = [
    check('ttfb', 'Server response (TTFB)', f.ttfbMs <= 600 ? 'pass' : f.ttfbMs <= 1500 ? 'warn' : 'fail', `${f.ttfbMs} ms`, 'Cache HTML at the edge or upgrade hosting; target < 600 ms.', 2),
    check('html_size', 'HTML weight', kb <= 100 ? 'pass' : kb <= 300 ? 'warn' : 'fail', `${kb} KB`, 'Trim inline scripts/styles and page-builder bloat.'),
    check('compression', 'Text compression', compressed ? 'pass' : f.bytes < 4096 ? 'na' : 'fail', f.headers['content-encoding'] || 'none', 'Enable gzip or Brotli on the server/CDN.'),
    check('blocking_js', 'Render-blocking scripts', x.scripts.blocking === 0 ? 'pass' : x.scripts.blocking <= 2 ? 'warn' : 'fail', `${x.scripts.blocking} blocking of ${x.scripts.external} external`, 'Add defer/async to non-critical scripts.', 1.5),
    check('css_files', 'Stylesheet count', x.stylesheets <= 3 ? 'pass' : x.stylesheets <= 6 ? 'warn' : 'fail', `${x.stylesheets} stylesheet(s)`, 'Combine CSS and inline the critical path.', 0.5),
    check('lazy_img', 'Lazy-loaded images', x.images.total <= 3 ? 'na' : x.images.lazy >= x.images.total / 2 ? 'pass' : 'warn', `${x.images.lazy}/${x.images.total} lazy`, 'Add loading="lazy" to below-the-fold images.', 0.5),
    check('https', 'HTTPS', f.finalUrl.startsWith('https://') ? 'pass' : 'fail', f.finalUrl, 'Serve the site over HTTPS with a redirect from HTTP.', 2),
  ];
  if (f.psi) {
    const p = f.psi.performance;
    out.push(check('psi', 'Google Lighthouse performance (mobile)', p >= 90 ? 'pass' : p >= 50 ? 'warn' : 'fail',
      `${p}/100, LCP ${f.psi.lcp ?? 'n/a'}`, 'Address the largest Lighthouse opportunities (images, JS, server).', 3));
  }
  return out;
}

function local(x) {
  const local = x.jsonLd.find((n) => types(n).some((t) => LOCAL_TYPES.has(t)));
  const schemaPhone = String(local?.telephone ?? '').replace(/\D/g, '').slice(-10);
  const sameAs = [].concat(local?.sameAs ?? x.jsonLd.find((n) => n.sameAs)?.sameAs ?? []);
  const allLinks = [...x.anchors.map((a) => a.href ?? ''), ...sameAs];
  const listings = LISTING_HOSTS.filter(([, re]) => allLinks.some((h) => re.test(h))).map(([n]) => n);
  return [
    check('click_to_call', 'Click-to-call link', x.telLinks.length ? 'pass' : 'fail', x.telLinks[0] ?? 'No tel: link', 'Make the phone number a tel: link in the header.', 2),
    check('nap_consistent', 'Phone matches schema', !schemaPhone ? 'na' : x.phonesInText.includes(schemaPhone) || x.telLinks.some((t) => t.replace(/\D/g, '').endsWith(schemaPhone)) ? 'pass' : 'fail',
      schemaPhone ? `schema ${schemaPhone}; page shows ${x.phonesInText.slice(0, 3).join(', ') || 'none'}` : 'No schema phone', 'Use one phone number everywhere (site, schema, listings).', 1.5),
    check('map', 'Map / directions', x.mapEmbed || x.mapLinks.length ? 'pass' : 'warn', x.mapEmbed ? 'Embedded map' : x.mapLinks.length ? 'Directions link' : 'None', 'Embed a Google map or link to directions.'),
    check('gbp_link', 'Google Business Profile linked', listings.includes('Google Business Profile') ? 'pass' : 'warn', listings.includes('Google Business Profile') ? 'Linked' : 'Not linked from site',
      'Link your Google Business Profile (reviews link or map link) from the site and sameAs.', 1.5),
    check('listings', 'Directory listings referenced', listings.length >= 3 ? 'pass' : listings.length ? 'warn' : 'fail', listings.join(', ') || 'None',
      'Claim and link Google, Apple Maps, Bing, Yelp and your top industry directory.'),
  ];
}

function geo(x, f) {
  const allowed = AI_CRAWLERS.filter((a) => robotsAllows(f.robotsTxt, a));
  const blocked = AI_CRAWLERS.filter((a) => !allowed.includes(a));
  const faq = x.jsonLd.some((n) => types(n).includes('faqpage'));
  return [
    check('ai_crawlers', 'AI crawlers allowed (robots.txt)', blocked.length === 0 ? 'pass' : allowed.length ? 'warn' : 'fail',
      blocked.length ? `Blocked: ${blocked.join(', ')}` : f.robotsTxt == null ? 'No robots.txt (all allowed)' : 'All allowed',
      'Allow GPTBot/OAI-SearchBot, ClaudeBot, PerplexityBot and Google-Extended unless you have a reason not to.', 2),
    check('llms_txt', 'llms.txt published', f.llmsTxt ? 'pass' : 'warn', f.llmsTxt ? `${f.llmsTxt.length} bytes` : 'Not found',
      'Publish /llms.txt summarizing services, areas served, hours and booking link. (Emerging convention; low cost.)', 0.5),
    check('sitemap', 'XML sitemap', f.sitemap ? 'pass' : 'warn', f.sitemap ? 'Found' : 'Not found at /sitemap.xml or in robots.txt', 'Publish a sitemap and reference it in robots.txt.'),
    check('faq', 'Q&A content (answerable by AI)', faq || x.questionHeadings >= 3 ? 'pass' : x.questionHeadings ? 'warn' : 'fail',
      `${x.questionHeadings} question heading(s)${faq ? ', FAQPage schema' : ''}`, 'Add an FAQ section that answers real customer questions (price, insurance, hours, area).', 1.5),
    check('content_depth', 'Content depth', x.wordCount >= 500 ? 'pass' : x.wordCount >= 250 ? 'warn' : 'fail', `${x.wordCount} words`,
      'AI answers quote specific, factual pages. Add service details, prices/ranges, areas served.', 1.5),
    check('entity_clarity', 'Entity clarity (who/where/what)', x.jsonLd.some((n) => types(n).some((t) => LOCAL_TYPES.has(t))) && x.h1.length && x.title ? 'pass' : 'warn',
      'Schema + title + H1 agree on business and service', 'Make the business name, service and city unambiguous in title, H1 and schema.'),
  ];
}

export const CATEGORIES = [
  { id: 'titles', name: 'Titles & on-page', run: (x) => titles(x) },
  { id: 'schema', name: 'Structured data', run: (x) => schema(x) },
  { id: 'speed', name: 'Speed & technical', run: (x, f) => speed(x, f) },
  { id: 'local', name: 'Local listings', run: (x) => local(x) },
  { id: 'geo', name: 'AI-search readiness', run: (x, f) => geo(x, f) },
];

const VALUE = { pass: 1, warn: 0.5, fail: 0 };
export function grade(score) { return score >= 90 ? 'A' : score >= 80 ? 'B' : score >= 65 ? 'C' : score >= 50 ? 'D' : 'F'; }

export function score(extracted, fetched) {
  const categories = CATEGORIES.map((c) => {
    const checks = c.run(extracted, fetched);
    const scored = checks.filter((k) => k.status !== 'na');
    const w = scored.reduce((s, k) => s + k.weight, 0);
    const pts = scored.reduce((s, k) => s + k.weight * VALUE[k.status], 0);
    const s = w ? Math.round((pts / w) * 100) : 0;
    return { id: c.id, name: c.name, score: s, grade: grade(s), checks };
  });
  const overall = Math.round(categories.reduce((s, c) => s + c.score, 0) / categories.length);
  // Priority fixes: failed/warned checks ordered by points lost.
  const fixes = categories.flatMap((c) => c.checks.filter((k) => k.status === 'fail' || k.status === 'warn')
    .map((k) => ({ category: c.name, label: k.label, fix: k.fix, impact: k.weight * (1 - VALUE[k.status]) })))
    .sort((a, b) => b.impact - a.impact);
  return { overall, grade: grade(overall), categories, fixes };
}
