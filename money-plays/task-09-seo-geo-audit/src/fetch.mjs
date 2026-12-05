// Network layer. Free, keyless sources only.
const UA = 'Mozilla/5.0 (compatible; SEO-GEO-Audit/0.1; +on-site audit)';

const MAX_REDIRECTS = 5;

/** An audit that must not be scored. retriable=true means try again later (5xx, timeouts). */
export class AuditError extends Error {
  constructor(message, { retriable = false, code, status } = {}) {
    super(message); this.name = 'AuditError'; this.retriable = retriable; this.code = code; this.status = status;
  }
}

const bare = (h) => h.toLowerCase().replace(/^www\./, '');
/** The approved target is the host the caller asked for. Its www./apex twin counts as the same site. */
export const onApprovedHost = (url, approvedHost) => bare(new URL(url).hostname) === bare(approvedHost);

/**
 * GET with redirects followed by hand, one hop at a time, and only inside the approved host.
 * Nothing off-host is ever requested.
 */
async function get(url, { timeoutMs = 20000, approvedHost = new URL(url).hostname } = {}) {
  const t0 = performance.now();
  const signal = AbortSignal.timeout(timeoutMs);
  let current = url;
  const redirects = [];
  for (let hop = 0; ; hop++) {
    const res = await fetch(current, { redirect: 'manual', headers: { 'user-agent': UA, accept: 'text/html,*/*' }, signal });
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      await res.body?.cancel();
      const next = new URL(location, current);
      if (!/^https?:$/.test(next.protocol) || !onApprovedHost(next.href, approvedHost)) {
        throw new AuditError(`Redirect to ${next.protocol}//${next.host} is outside the approved host ${approvedHost}; not followed.`,
          { code: 'OFF_HOST_REDIRECT' });
      }
      if (hop >= MAX_REDIRECTS) throw new AuditError(`More than ${MAX_REDIRECTS} redirects from ${url}.`, { code: 'REDIRECT_LOOP' });
      redirects.push({ status: res.status, to: next.href });
      current = next.href;
      continue;
    }
    const ttfbMs = Math.round(performance.now() - t0);
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, finalUrl: current, redirects, headers: Object.fromEntries(res.headers), body: buf.toString('utf8'),
      bytes: Number(res.headers.get('content-length')) || buf.length, ttfbMs, totalMs: Math.round(performance.now() - t0) };
  }
}
async function optionalText(url, approvedHost) {
  try { const r = await get(url, { timeoutMs: 10000, approvedHost }); return r.status === 200 && r.body.trim() && !/<html/i.test(r.body.slice(0, 500)) ? r.body : null; }
  catch { return null; }
}

/** Google PageSpeed Insights (free; works without a key at low volume). Returns null on any failure. */
export async function pageSpeed(url) {
  try {
    const api = `https://www.googleapis.com/pagespeedonline/v5/runPagespeed?strategy=mobile&category=performance&url=${encodeURIComponent(url)}`;
    const r = await get(api, { timeoutMs: 90000 });
    if (r.status !== 200) return { error: `PSI HTTP ${r.status}` };
    const j = JSON.parse(r.body), lh = j.lighthouseResult;
    return { performance: Math.round((lh.categories.performance.score ?? 0) * 100),
      lcp: lh.audits['largest-contentful-paint']?.displayValue, cls: lh.audits['cumulative-layout-shift']?.displayValue };
  } catch (e) { return { error: e.message }; }
}

export async function fetchSite(url, { psi = false } = {}) {
  const approvedHost = new URL(url).hostname;
  let page;
  try { page = await get(url, { approvedHost }); }
  catch (e) {
    if (e instanceof AuditError) throw e;
    throw new AuditError(`Fetch failed: ${e.cause?.code ?? e.name}: ${e.cause?.message ?? e.message}`, { retriable: true, code: e.cause?.code ?? e.name });
  }
  // Error pages are failures, never scored. 5xx and 429 are worth retrying; other 4xx need a human to check the URL.
  if (page.status < 200 || page.status >= 300) {
    throw new AuditError(`HTTP ${page.status} from ${page.finalUrl}; not scored.`,
      { retriable: page.status >= 500 || page.status === 429, code: 'HTTP_ERROR', status: page.status });
  }
  const origin = new URL(page.finalUrl).origin;
  const [robotsTxt, llmsTxt] = await Promise.all([optionalText(`${origin}/robots.txt`, approvedHost), optionalText(`${origin}/llms.txt`, approvedHost)]);
  let sitemap = /^\s*sitemap\s*:/im.test(robotsTxt ?? '');
  if (!sitemap) { try { const s = await get(`${origin}/sitemap.xml`, { timeoutMs: 10000, approvedHost }); sitemap = s.status === 200 && /<(urlset|sitemapindex)\b/i.test(s.body); } catch { /* none */ } }
  const psiResult = psi ? await pageSpeed(page.finalUrl) : null;
  return { ...page, robotsTxt, llmsTxt, sitemap, psi: psiResult && !psiResult.error ? psiResult : null, psiError: psiResult?.error ?? null };
}
