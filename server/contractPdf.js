// Signed contract PDF: frozen wording, filled details, initials, signatures, Pacific timestamps, signing record.
import zlib from "node:zlib";
import { decodePng } from "./pngDecode.js";

const W = 612;
const H = 792;
const M = 48;
const ascii = (s) => String(s ?? "")
  .replace(/[–—]/g, "-").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/·/g, "-").replace(/…/g, "...")
  .replace(/[^\x20-\x7e]/g, "?").replace(/[\\()]/g, (c) => `\\${c}`);

function wrap(text, size, maxW, bold = false) {
  const per = size * (bold ? 0.56 : 0.50);
  const maxChars = Math.max(12, Math.floor(maxW / per));
  const out = [];
  for (const para of String(text ?? "").split("\n")) {
    if (!para.trim()) { out.push(""); continue; }
    const words = para.split(/\s+/);
    let cur = "";
    for (const word of words) {
      const next = cur ? `${cur} ${word}` : word;
      if (next.length > maxChars && cur) { out.push(cur); cur = word; }
      else cur = next;
    }
    if (cur) out.push(cur);
  }
  return out;
}

function pacificStamp(iso, tz = "America/Los_Angeles") {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: tz, year: "numeric", month: "short", day: "numeric",
    hour: "numeric", minute: "2-digit", timeZoneName: "short",
  }).format(d);
}

function pacificDay(iso, tz = "America/Los_Angeles") {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: tz, year: "numeric", month: "short", day: "numeric",
  }).format(d);
}

function fillWording(wording, packet, { partial = false, tz = "America/Los_Angeles" } = {}) {
  let text = String(wording || "");
  const c11 = packet.customerInitials11 || "";
  const co11 = packet.companyInitials11 || (partial ? "waiting" : "");
  const c12 = packet.customerInitials12 || "";
  text = text.replace(
    /Customer initials: _{2,}\s+Company initials: _{2,}/,
    `Customer initials: ${c11}          Company initials: ${co11}`,
  );
  text = text.replace(/Customer initials: _{2,}/, `Customer initials: ${c12}`);
  const custDate = packet.customerSignedAt ? pacificDay(packet.customerSignedAt, tz) : "";
  const coDate = packet.companySignedAt ? pacificDay(packet.companySignedAt, tz) : (partial ? "waiting" : "");
  const custName = [packet.customerPrintedName, packet.customerTitle].filter(Boolean).join(", ");
  const coName = [packet.companyPrintedName, packet.companyTitle].filter(Boolean).join(", ");
  text = text.replace(
    /Customer signature: _{2,}\s+Date: _{2,}/,
    `Customer signature: signed          Date: ${custDate}`,
  );
  text = text.replace(
    /Printed name and title: _{2,}/,
    `Printed name and title: ${custName}`,
  );
  text = text.replace(
    /Haul It All Pros LLC: _{2,}\s+Date: _{2,}/,
    `Haul It All Pros LLC: ${partial ? "waiting for company signature" : "signed"}    Date: ${coDate}`,
  );
  text = text.replace(
    /Printed name and title: _{2,}/,
    `Printed name and title: ${partial ? "waiting for company signature" : coName}`,
  );
  return text;
}

export function buildContractPdf(packet, { tz = "America/Los_Angeles", partial = false } = {}) {
  const pages = [];
  const images = [];
  let ops = [];
  let y = 0;
  const newPage = () => {
    if (ops.length) pages.push(ops);
    ops = [];
    y = H - M;
  };
  const need = (h) => { if (y - h < M + 20) newPage(); };
  const line = (text, { size = 10, bold = false, x = M } = {}) => {
    ops.push(`BT /${bold ? "F2" : "F1"} ${size} Tf ${x.toFixed(1)} ${(y - size).toFixed(1)} Td (${ascii(text)}) Tj ET`);
  };
  const writeLines = (text, opts = {}) => {
    const size = opts.size || 10;
    const leading = opts.leading || size + 3;
    for (const ln of wrap(text, size, W - 2 * M, !!opts.bold)) {
      need(leading);
      if (ln) line(ln, opts);
      y -= leading;
    }
  };

  newPage();
  if (partial) {
    writeLines("WAITING FOR THE COMPANY'S SIGNATURE", { size: 12, bold: true, leading: 16 });
    writeLines("The customer has signed. This copy is not complete until Haul It All Pros LLC signs.", { size: 10, leading: 13 });
    y -= 8;
  }
  const wording = fillWording(packet.wording, packet, { partial, tz });
  const blocks = wording.split("\n");
  // Title
  writeLines(blocks[0] || "MASTER DUMPSTER SERVICE AGREEMENT", { size: 14, bold: true, leading: 18 });
  y -= 4;
  if (blocks[1]) writeLines(blocks[1], { size: 10, leading: 14 });
  y -= 8;

  writeLines("Customer details", { size: 12, bold: true, leading: 16 });
  const details = [
    ["Customer / company name", packet.customerName],
    ["Contact name", packet.contactName],
    ["Phone", packet.phone],
    ["Email", packet.email],
    ["Billing address", packet.billingAddress],
    ["Project address", packet.projectAddress],
  ];
  for (const [label, value] of details) {
    need(28);
    line(label, { size: 8, bold: true });
    y -= 12;
    writeLines(value || " ", { size: 10, leading: 13 });
    y -= 2;
  }
  y -= 6;

  for (let i = 2; i < blocks.length; i += 1) {
    const raw = blocks[i];
    const heading = /^\d+\.\s/.test(raw) || raw === "Signatures";
    writeLines(raw, { size: heading ? 11 : 10, bold: heading, leading: heading ? 15 : 13 });
    if (heading) y -= 2;
  }

  // Signature images
  const addSig = (label, fileBuf, nameLine, when) => {
    need(90);
    y -= 8;
    writeLines(label, { size: 10, bold: true, leading: 14 });
    if (fileBuf) {
      try {
        const png = decodePng(fileBuf);
        const maxW = 220;
        const maxH = 56;
        const scale = Math.min(maxW / png.width, maxH / png.height, 1);
        const dw = png.width * scale;
        const dh = png.height * scale;
        const imgId = images.length;
        images.push(png);
        need(dh + 8);
        ops.push(`q ${dw.toFixed(1)} 0 0 ${dh.toFixed(1)} ${M} ${(y - dh).toFixed(1)} cm /Im${imgId} Do Q`);
        y -= dh + 6;
      } catch {
        writeLines("[signature image]", { size: 9, leading: 12 });
      }
    } else {
      writeLines(partial ? "(not signed yet)" : "(missing)", { size: 9, leading: 12 });
    }
    if (nameLine) writeLines(nameLine, { size: 10, leading: 13 });
    if (when) writeLines(when, { size: 9, leading: 12 });
  };

  y -= 8;
  addSig(
    "Customer signature",
    packet.customerSignaturePng,
    [packet.customerPrintedName, packet.customerTitle].filter(Boolean).join(", "),
    packet.customerSignedAt ? `Signed ${pacificStamp(packet.customerSignedAt, tz)}` : "",
  );
  addSig(
    "Haul It All Pros LLC",
    packet.companySignaturePng,
    [packet.companyPrintedName, packet.companyTitle].filter(Boolean).join(", "),
    packet.companySignedAt ? `Signed ${pacificStamp(packet.companySignedAt, tz)}` : "",
  );

  // Signing record
  newPage();
  writeLines("Signing record", { size: 14, bold: true, leading: 18 });
  y -= 6;
  const rows = [
    ["Contract", packet.id || ""],
    ["Customer", packet.customerName || ""],
    ["Customer type", packet.customerKind === "contractor" ? "Contractor (yearly)" : packet.customerKind === "homeowner" ? "Homeowner (this job)" : ""],
    ["Wording version", packet.versionNumber != null ? String(packet.versionNumber) : ""],
    ["Customer signed", packet.customerSignedAt ? pacificStamp(packet.customerSignedAt, tz) : ""],
    ["Customer signed by", packet.customerSignedVia === "in_person" ? "In person on the company phone" : packet.customerSignedVia === "link" ? "Private signing link" : ""],
    ["Electronic signature agreed", packet.customerEsignAt ? pacificStamp(packet.customerEsignAt, tz) : ""],
    ["Company signed", packet.companySignedAt ? pacificStamp(packet.companySignedAt, tz) : partial ? "Waiting" : ""],
    ["Both signed", packet.signedAt ? pacificStamp(packet.signedAt, tz) : ""],
    ["Pacific date both signed", packet.signedAt ? pacificDay(packet.signedAt, tz) : ""],
    ["Yearly coverage until", packet.expiresOn || (packet.customerKind === "homeowner" ? "This job only" : "")],
    ["Customer initials, section 11", packet.customerInitials11 || ""],
    ["Customer initials, section 12", packet.customerInitials12 || ""],
    ["Company initials, section 11", packet.companyInitials11 || ""],
  ];
  for (const [k, v] of rows) {
    if (!v) continue;
    need(28);
    line(k, { size: 8, bold: true });
    y -= 12;
    writeLines(String(v), { size: 10, leading: 13 });
    y -= 3;
  }
  y -= 8;
  writeLines("This copy keeps the exact wording that was signed. Later edits to the office contract do not change this file. Dates and times are Pacific.", { size: 9, leading: 12 });

  pages.push(ops);
  pages.forEach((p, i) => p.push(`BT /F1 8 Tf ${W - M - 70} 28 Td (Page ${i + 1} of ${pages.length}) Tj ET`));

  const objs = [];
  const add = (body) => { objs.push(body); return objs.length; };
  const catalog = add(null);
  const pagesId = add(null);
  const f1 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  const f2 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
  const imgIds = images.map((png) => {
    const compressed = zlib.deflateSync(png.rgb);
    return add({
      dict: `<< /Type /XObject /Subtype /Image /Width ${png.width} /Height ${png.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${compressed.length} >>`,
      stream: compressed,
    });
  });
  const xobjects = imgIds.length ? `/XObject << ${imgIds.map((id, i) => `/Im${i} ${id} 0 R`).join(" ")} >>` : "";
  const kids = [];
  for (const p of pages) {
    const stream = p.join("\n");
    const cid = add(`<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> ${xobjects} >> /Contents ${cid} 0 R >>`));
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objs[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;
  let out = Buffer.from("%PDF-1.4\n", "latin1");
  const offsets = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    if (o && typeof o === "object" && o.dict) {
      out = Buffer.concat([out, Buffer.from(`${i + 1} 0 obj\n${o.dict}\nstream\n`, "latin1"), o.stream, Buffer.from("\nendstream\nendobj\n", "latin1")]);
    } else {
      out = Buffer.concat([out, Buffer.from(`${i + 1} 0 obj\n${o}\nendobj\n`, "latin1")]);
    }
  });
  const xref = out.length;
  let tail = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  tail += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.concat([out, Buffer.from(tail, "latin1")]);
}
