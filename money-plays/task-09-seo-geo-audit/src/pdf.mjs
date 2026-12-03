// Minimal, dependency-free PDF 1.4 writer: Helvetica text, filled rectangles, multi-page, word wrap.
// Text is limited to WinAnsi; other characters are transliterated or replaced with '?'.
const W = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,
  1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,
  333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
const MAP = { '–': '-', '—': '-', '‘': "'", '’': "'", '“': '"', '”': '"', '…': '...', ' ': ' ', '•': '-', '→': '->', '·': '-', '≤': '<=', '≥': '>=' };
export const clean = (s) => String(s ?? '').replace(/[^\x20-\x7e]/g, (c) => MAP[c] ?? '?');
const esc = (s) => clean(s).replace(/[\\()]/g, '\\$&');
export const textWidth = (s, size, bold = false) => [...clean(s)].reduce((w, c) => w + (W[c.charCodeAt(0) - 32] ?? 556), 0) * size / 1000 * (bold ? 1.06 : 1);
const rgb = (hex) => { const n = parseInt(hex.replace('#', ''), 16); return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255].map((v) => v.toFixed(3)).join(' '); };

export class Pdf {
  constructor({ width = 612, height = 792, margin = 50 } = {}) {
    Object.assign(this, { width, height, margin, pages: [] });
    this.addPage();
  }
  addPage() { this.ops = []; this.pages.push(this.ops); this.y = this.height - this.margin; return this; }
  ensure(h) { if (this.y - h < this.margin) this.addPage(); return this; }
  rect(x, y, w, h, color) { this.ops.push(`${rgb(color)} rg ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`); return this; }
  text(x, y, s, { size = 10, bold = false, color = '#1a1a1a' } = {}) {
    this.ops.push(`BT ${rgb(color)} rg /${bold ? 'F2' : 'F1'} ${size} Tf ${x.toFixed(2)} ${y.toFixed(2)} Td (${esc(s)}) Tj ET`); return this;
  }
  wrap(s, maxW, size, bold) {
    const lines = []; let line = '';
    for (const word of clean(s).split(/\s+/).filter(Boolean)) {
      const t = line ? `${line} ${word}` : word;
      if (textWidth(t, size, bold) <= maxW || !line) line = t; else { lines.push(line); line = word; }
    }
    if (line) lines.push(line);
    return lines;
  }
  /** Flowing paragraph at the cursor. */
  para(s, { x = this.margin, width = this.width - 2 * this.margin, size = 10, bold = false, color, lead = 1.35, after = 4 } = {}) {
    for (const line of this.wrap(s, width, size, bold)) { this.ensure(size * lead); this.y -= size * lead; this.text(x, this.y, line, { size, bold, color }); }
    this.y -= after; return this;
  }
  toBuffer() {
    const objs = [];
    const add = (s) => { objs.push(s); return objs.length; };
    add('<< /Type /Catalog /Pages 2 0 R >>');
    add(null); // pages placeholder
    const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    const kids = this.pages.map((ops, i) => {
      const footer = `BT 0.5 0.5 0.5 rg /F1 8 Tf ${this.margin} 25 Td (Page ${i + 1} of ${this.pages.length}) Tj ET`;
      const stream = [...ops, footer].join('\n');
      const c = add(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`);
      return add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${this.width} ${this.height}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${c} 0 R >>`);
    });
    objs[1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
    let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n'; const offsets = [];
    objs.forEach((o, i) => { offsets.push(Buffer.byteLength(out, 'latin1')); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
    const xref = Buffer.byteLength(out, 'latin1');
    out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
    out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(out, 'latin1');
  }
}
