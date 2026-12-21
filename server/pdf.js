// Tiny PDF writer for report exports: built-in Helvetica, Letter pages, text + simple tables. No dependency.
const W = 612;
const H = 792;
const M = 40;
const ascii = (s) => String(s ?? "")
  .replace(/[–—]/g, "-").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/·/g, "-").replace(/…/g, "...")
  .replace(/[^\x20-\x7e]/g, "?").replace(/[\\()]/g, (c) => `\\${c}`);
// Helvetica average width ≈ 0.52em (bold 0.55).
const width = (s, size, bold) => String(s).length * size * (bold ? 0.56 : 0.52);
function clip(s, maxW, size, bold) {
  s = String(s ?? "");
  const per = size * (bold ? 0.56 : 0.52);
  const n = Math.floor(maxW / per);
  return s.length > n ? `${s.slice(0, Math.max(1, n - 3))}...` : s;
}

export function buildPdf({ title, subtitle, summaryLines = [], sections, footerNote = "" }) {
  const pages = [];
  let ops = [];
  let y = 0;
  const newPage = () => {
    if (ops.length) pages.push(ops);
    ops = [];
    y = H - M;
    ops.push(`BT /F2 16 Tf ${M} ${y - 16} Td (${ascii(title)}) Tj ET`);
    y -= 34;
    if (subtitle) { ops.push(`BT /F1 10 Tf ${M} ${y - 10} Td (${ascii(subtitle)}) Tj ET`); y -= 22; }
    ops.push(`0.5 w ${M} ${y} m ${W - M} ${y} l S`);
    y -= 14;
  };
  const need = (h) => { if (y - h < M + 16) newPage(); };
  const line = (text, { size = 10, bold = false, right = null, x = M } = {}) => {
    const xx = right != null ? right - width(text, size, bold) : x;
    ops.push(`BT /${bold ? "F2" : "F1"} ${size} Tf ${xx.toFixed(1)} ${(y - size).toFixed(1)} Td (${ascii(text)}) Tj ET`);
  };
  newPage();
  if (summaryLines.length) {
    for (const s of summaryLines) {
      need(16);
      if (typeof s === "string") line(s, { size: 10 });
      else line(s.text, { size: s.size || 10, bold: !!s.bold });
      y -= 14;
    }
    y -= 6;
    ops.push(`0.3 w ${M} ${y + 4} m ${W - M} ${y + 4} l S`);
    y -= 8;
  }
  for (const sec of sections) {
    need(50);
    y -= 8;
    line(sec.heading, { size: 12, bold: true });
    y -= 20;
    const cols = sec.columns;
    const total = W - 2 * M;
    const firstW = Math.min(total * 0.46, Math.max(120, total - 70 * (cols.length - 1)));
    const otherW = cols.length > 1 ? (total - firstW) / (cols.length - 1) : 0;
    const xs = cols.map((_, i) => (i === 0 ? M : M + firstW + otherW * (i - 1)));
    const row = (cells, bold) => {
      need(16);
      cells.forEach((c, i) => {
        if (i === 0) line(clip(c, firstW - 6, 9, bold), { size: 9, bold });
        else line(clip(c, otherW - 6, 9, bold), { size: 9, bold, right: xs[i] + otherW - 6 });
      });
      y -= 14;
    };
    row(cols, true);
    ops.push(`0.3 w ${M} ${y + 3} m ${W - M} ${y + 3} l S`);
    if (!sec.rows.length) { line(sec.empty || "No data for this period.", { size: 9 }); y -= 14; }
    for (const r of sec.rows) row(r, false);
    if (sec.footer) row(sec.footer, true);
  }
  if (footerNote) {
    need(36);
    y -= 14;
    ops.push(`0.3 w ${M} ${y + 4} m ${W - M} ${y + 4} l S`);
    y -= 10;
    for (const ln of String(footerNote).split("\n")) {
      need(15);
      line(ln, { size: 9 });
      y -= 13;
    }
  }
  pages.push(ops);
  pages.forEach((p, i) => p.push(`BT /F1 8 Tf ${W - M - 60} ${M - 14} Td (Page ${i + 1} of ${pages.length}) Tj ET`));

  const objs = [];
  const add = (body) => { objs.push(body); return objs.length; };
  const catalog = add(null);
  const pagesId = add(null);
  const f1 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  const f2 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
  const kids = [];
  for (const p of pages) {
    const stream = p.join("\n");
    const cid = add(`<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${cid} 0 R >>`));
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objs[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;
  let out = "%PDF-1.4\n";
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(Buffer.byteLength(out, "latin1")); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n `).join("\n")}\n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
