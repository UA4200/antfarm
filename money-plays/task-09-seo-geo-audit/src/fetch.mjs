// Network layer. Free, keyless sources only.
const UA = 'Mozilla/5.0 (compatible; SEO-GEO-Audit/0.1; +on-site audit)';

async function get(url, timeoutMs = 20000) {
  const t0 = performance.now();
  const res = await fetch(url, { redirect: 'follow', headers: { 'user-agent': UA, accept: 'text/html,*/*' }, signal: AbortSignal.timeout(timeoutMs) });
  const ttfbMs = Math.round(performance.now() - t0);
  const buf = Buffer.from(await res.arrayBuffer());
  return { status: res.status, finalUrl: res.url || url, headers: Object.fromEntries(res.headers), body: buf.toString('utf8'),
    bytes: Number(res.headers.get('content-length')) || buf.length, ttfbMs, totalMs: Math.round(performance.now() - t0) };
}
async function optionalText(url) {
  try { const r = await get(url, 10000); return r.status === 200 && r.body.trim() && !/<html/i.test(r.body.slice(0, 500)) ? r.body : null; }
  catch { return null; }
}

/** Google PageSpeed Insights (free; works without a key at low volume). Returns null on any failure. */
export async function pageSpeed(url) {
  try {
    const api = `https://www.googleapis.com/pagespeedonline/v5/runPagespeed?strategy=mobile&category=performance&url=${encodeURIComponent(url)}`;
    const r = await get(api, 90000);
    if (r.status !== 200) return { error: `PSI HTTP ${r.status}` };
    const j = JSON.parse(r.body), lh = j.lighthouseResult;
    return { performance: Math.round((lh.categories.performance.score ?? 0) * 100),
      lcp: lh.audits['largest-contentful-paint']?.displayValue, cls: lh.audits['cumulative-layout-shift']?.displayValue };
  } catch (e) { return { error: e.message }; }
}

export async function fetchSite(url, { psi = false } = {}) {
  const page = await get(url);
  const origin = new URL(page.finalUrl).origin;
  const [robotsTxt, llmsTxt] = await Promise.all([optionalText(`${origin}/robots.txt`), optionalText(`${origin}/llms.txt`)]);
  let sitemap = /^\s*sitemap\s*:/im.test(robotsTxt ?? '');
  if (!sitemap) { try { const s = await get(`${origin}/sitemap.xml`, 10000); sitemap = s.status === 200 && /<(urlset|sitemapindex)\b/i.test(s.body); } catch { /* none */ } }
  const psiResult = psi ? await pageSpeed(page.finalUrl) : null;
  return { ...page, robotsTxt, llmsTxt, sitemap, psi: psiResult && !psiResult.error ? psiResult : null, psiError: psiResult?.error ?? null };
}
