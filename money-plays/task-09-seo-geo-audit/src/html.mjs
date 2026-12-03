// Dependency-free HTML signal extraction. Regex-based on purpose: we only need head tags,
// headings, links, images, scripts, and JSON-LD, which are reliable to pull this way.
const decode = (s) => String(s ?? '')
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
  .replace(/\s+/g, ' ').trim();
const strip = (s) => decode(String(s).replace(/<[^>]+>/g, ' '));

function attrs(tag) {
  const out = {};
  for (const m of tag.matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*(?:=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
    out[m[1].toLowerCase()] = decode(m[3] ?? m[4] ?? m[5] ?? '');
  }
  return out;
}
const tags = (html, name) => [...html.matchAll(new RegExp(`<${name}\\b[^>]*>`, 'gi'))].map((m) => attrs(m[0].slice(name.length + 1, -1)));

function flattenLd(node, out = []) {
  if (Array.isArray(node)) { node.forEach((n) => flattenLd(n, out)); return out; }
  if (node && typeof node === 'object') {
    if (node['@type']) out.push(node);
    if (node['@graph']) flattenLd(node['@graph'], out);
  }
  return out;
}

export function extract(html) {
  const body = html.replace(/<script\b[\s\S]*?<\/script>/gi, ' ').replace(/<style\b[\s\S]*?<\/style>/gi, ' ');
  const metas = tags(html, 'meta');
  const meta = (k) => metas.find((m) => (m.name ?? m.property ?? '').toLowerCase() === k)?.content;
  const links = tags(html, 'link');
  const anchors = [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)].map((m) => ({ ...attrs(m[1]), text: strip(m[2]) }));
  const imgs = tags(html, 'img');
  const scripts = tags(html, 'script');

  const ld = [], ldErrors = [];
  for (const m of html.matchAll(/<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    try { flattenLd(JSON.parse(m[1].trim()), ld); } catch (e) { ldErrors.push(e.message); }
  }
  const microdata = /itemtype\s*=\s*["']https?:\/\/schema\.org\//i.test(html);
  const text = strip(body.replace(/<(nav|footer|header)\b[\s\S]*?<\/\1>/gi, ' '));

  return {
    lang: (html.match(/<html\b[^>]*\blang\s*=\s*["']?([\w-]+)/i) ?? [])[1] ?? '',
    title: strip((html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i) ?? [])[1] ?? ''),
    description: meta('description') ?? '',
    robotsMeta: (meta('robots') ?? '').toLowerCase(),
    viewport: meta('viewport') ?? '',
    og: { title: meta('og:title'), description: meta('og:description'), image: meta('og:image') },
    canonical: links.find((l) => (l.rel ?? '').toLowerCase().split(/\s+/).includes('canonical'))?.href ?? '',
    stylesheets: links.filter((l) => (l.rel ?? '').toLowerCase() === 'stylesheet' && !/print/.test(l.media ?? '')).length,
    h1: [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)].map((m) => strip(m[1])),
    h2Count: (html.match(/<h2\b/gi) ?? []).length,
    images: { total: imgs.length, missingAlt: imgs.filter((i) => !('alt' in i)).length,
      lazy: imgs.filter((i) => (i.loading ?? '').toLowerCase() === 'lazy').length },
    scripts: { total: scripts.length, external: scripts.filter((s) => s.src).length,
      blocking: scripts.filter((s) => s.src && !('async' in s) && !('defer' in s) && (s.type ?? '') !== 'module').length },
    anchors,
    telLinks: anchors.filter((a) => /^tel:/i.test(a.href ?? '')).map((a) => a.href),
    mapLinks: anchors.filter((a) => /(google\.[a-z.]+\/maps|maps\.google|goo\.gl\/maps|maps\.app\.goo\.gl|maps\.apple\.com)/i.test(a.href ?? '')).map((a) => a.href),
    mapEmbed: /<iframe\b[^>]*src\s*=\s*["'][^"']*(google\.[a-z.]+\/maps|maps\.google)/i.test(html),
    jsonLd: ld, jsonLdErrors: ldErrors, microdata,
    wordCount: text ? text.split(/\s+/).length : 0,
    phonesInText: [...new Set((text.match(/(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/g) ?? []).map((p) => p.replace(/\D/g, '').slice(-10)))],
    questionHeadings: [...html.matchAll(/<h[2-4]\b[^>]*>([\s\S]*?)<\/h[2-4]>/gi)].map((m) => strip(m[1])).filter((t) => t.endsWith('?')).length,
  };
}

/** robots.txt: is a given user-agent allowed to fetch "/"? Simple group-matching per RFC 9309. */
export function robotsAllows(robotsTxt, agent, path = '/') {
  if (!robotsTxt) return true;
  const groups = []; let cur = null, lastWasAgent = false;
  for (const raw of robotsTxt.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = line.match(/^([\w-]+)\s*:\s*(.*)$/); if (!m) continue;
    const key = m[1].toLowerCase(), val = m[2].trim();
    if (key === 'user-agent') {
      if (!lastWasAgent) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(val.toLowerCase()); lastWasAgent = true;
    } else {
      lastWasAgent = false;
      if (cur && (key === 'allow' || key === 'disallow')) cur.rules.push({ allow: key === 'allow', path: val });
    }
  }
  const a = agent.toLowerCase();
  const group = groups.find((g) => g.agents.includes(a)) ?? groups.find((g) => g.agents.includes('*'));
  if (!group) return true;
  let best = null;
  for (const r of group.rules) {
    if (r.path === '') continue;
    const re = new RegExp('^' + r.path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$'));
    if (re.test(path) && (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))) best = r;
  }
  return best ? best.allow : true;
}
