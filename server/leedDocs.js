// LEED paperwork: imported/scanned PDFs and photos filed under a LEED project (customer_sites row).
// Office-only. Files live in DATA_DIR/uploads, the same place as facility diversion certificates.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import zlib from "node:zlib";
import { db, uploadDir } from "./db.js";
import { removeUpload, safeUploadPath } from "./files.js";
import { httpError } from "./util.js";
import { readTicket } from "./ocr.js";

export const DOC_TYPES = {
  waste_plan: "Waste Management Plan",
  diversion_summary: "Diversion Summary",
  ticket_receipt: "Scale Ticket or Receipt",
  facility_cert: "Facility Certificate",
  other: "Other",
};
const MIME_EXT = {
  "application/pdf": "pdf",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/heif": "heif",
};
const MAX_BYTES = 15_000_000;
const MAX_TEXT = 4000;

function decodeUpload(dataUrl) {
  let s = String(dataUrl || "");
  // Some browsers send HEIC with an empty or generic type; trust the declared type only from the data URL.
  const match = /^data:([a-z]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(s);
  if (!match) throw httpError(400, "Upload a PDF or a photo (JPEG, PNG, WebP, or HEIC).");
  let mime = match[1].toLowerCase();
  if (mime === "image/jpg") mime = "image/jpeg";
  if (!MIME_EXT[mime]) throw httpError(400, "Upload a PDF or a photo (JPEG, PNG, WebP, or HEIC).");
  const buf = Buffer.from(match[2].replace(/\s/g, ""), "base64");
  if (!buf.length) throw httpError(400, "That file was empty.");
  if (buf.length > MAX_BYTES) throw httpError(400, "That file is over 15 MB.");
  return { mime, buf };
}

function siteRow(siteId) {
  if (!siteId) return null;
  return db.prepare(`SELECT s.id, s.label, s.address, s.leed_project, s.leed_project_name, s.leed_project_number, c.name AS customer_name
    FROM customer_sites s JOIN customers c ON c.id = s.customer_id WHERE s.id = ?`).get(siteId) || null;
}

function toDoc(r) {
  return {
    id: r.id,
    siteId: r.site_id,
    siteLabel: r.site_label || r.site_address || "",
    customerName: r.customer_name || "",
    projectName: r.leed_project_name || r.site_label || "",
    projectNumber: r.leed_project_number || "",
    leedProject: !!r.leed_project,
    title: r.title,
    docType: r.doc_type,
    docTypeLabel: DOC_TYPES[r.doc_type] || "Other",
    docDate: r.doc_date || "",
    notes: r.notes || "",
    extractedText: r.extracted_text || "",
    originalName: r.original_name || "",
    mime: r.mime,
    byteSize: r.byte_size || 0,
    createdBy: r.created_by || "",
    createdAt: r.created_at,
    fileUrl: `/api/leed/documents/${r.id}/file`,
  };
}

const SELECT = `SELECT d.*, s.label AS site_label, s.address AS site_address, s.leed_project, s.leed_project_name, s.leed_project_number, c.name AS customer_name
  FROM leed_documents d LEFT JOIN customer_sites s ON s.id = d.site_id LEFT JOIN customers c ON c.id = s.customer_id`;

export function listLeedDocuments({ siteId = null, leedOnly = false } = {}) {
  const where = [];
  const args = [];
  if (siteId) { where.push("d.site_id = ?"); args.push(siteId); }
  else if (leedOnly) where.push("s.leed_project = 1");
  const rows = db.prepare(`${SELECT} ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY COALESCE(NULLIF(d.doc_date, ''), substr(d.created_at, 1, 10)) DESC, d.created_at DESC`).all(...args);
  return rows.map(toDoc);
}

export function saveLeedDocument(input = {}, user = null) {
  const site = siteRow(String(input.siteId || "").trim());
  if (!input.siteId) throw httpError(400, "Select a LEED project for this paperwork.");
  if (!site) throw httpError(400, "That job site was not found.");
  const { mime, buf } = decodeUpload(input.file);
  const docType = DOC_TYPES[input.docType] ? input.docType : "other";
  const originalName = String(input.name || "").replace(/[^a-zA-Z0-9._ -]/g, "").trim().slice(0, 120) || `leed-paperwork.${MIME_EXT[mime]}`;
  const title = String(input.title || "").trim().slice(0, 160) || titleFromName(originalName);
  const docDate = String(input.docDate || "").trim();
  if (docDate && !/^\d{4}-\d{2}-\d{2}$/.test(docDate)) throw httpError(400, "Enter the date as YYYY-MM-DD.");
  const id = `leeddoc-${randomUUID()}`;
  const filename = `leed-doc-${randomUUID()}.${MIME_EXT[mime]}`;
  fs.writeFileSync(path.join(uploadDir, filename), buf);
  try {
    db.prepare(`INSERT INTO leed_documents (id, site_id, title, doc_type, doc_date, notes, extracted_text, filename, original_name, mime, byte_size, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, site.id, title, docType, docDate, String(input.notes || "").trim().slice(0, 2000), String(input.extractedText || "").slice(0, MAX_TEXT),
        filename, originalName, mime, buf.length, user?.name || user?.username || "", new Date().toISOString());
  } catch (err) {
    removeUpload(filename);
    throw err;
  }
  return toDoc(db.prepare(`${SELECT} WHERE d.id = ?`).get(id));
}

export function leedDocumentFile(id) {
  const row = db.prepare("SELECT filename, original_name, mime FROM leed_documents WHERE id = ?").get(id);
  if (!row) throw httpError(404, "LEED paperwork not found.");
  const filePath = safeUploadPath(row.filename);
  if (!filePath) throw httpError(404, "That paperwork file is missing.");
  return { filePath, originalName: row.original_name || row.filename, mime: row.mime };
}

export function deleteLeedDocument(id) {
  const row = db.prepare("SELECT id, filename FROM leed_documents WHERE id = ?").get(id);
  if (!row) throw httpError(404, "LEED paperwork not found.");
  db.prepare("DELETE FROM leed_documents WHERE id = ?").run(id);
  removeUpload(row.filename);
  return { ok: true, id };
}

export function titleFromName(name = "") {
  const base = String(name || "").replace(/\.[a-z0-9]{2,5}$/i, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  return base ? base.slice(0, 160) : "LEED paperwork";
}

function withTimeout(promise, ms) {
  let t;
  return Promise.race([promise, new Promise((resolve) => { t = setTimeout(() => resolve(""), ms); })]).finally(() => clearTimeout(t));
}

const MAX_PDF_STREAMS = 80;
const MAX_INFLATED_STREAM = 2_000_000;
const MAX_PDF_SCAN = 8_000_000;

function pdfText(buf) {
  return new Promise((resolve) => {
    const tmp = path.join(os.tmpdir(), `leed-scan-${randomUUID()}.pdf`);
    const finish = (text) => {
      const cleaned = String(text || "").trim();
      if (cleaned) return resolve(cleaned);
      try { resolve(extractPdfTextJs(buf)); } catch { resolve(""); }
    };
    try { fs.writeFileSync(tmp, buf); } catch { return finish(""); }
    execFile("pdftotext", ["-layout", "-l", "5", tmp, "-"], { timeout: 8000, maxBuffer: 4_000_000 }, (err, stdout) => {
      fs.rm(tmp, { force: true }, () => {});
      finish(err && !stdout ? "" : stdout);
    });
  });
}

function inflatePdfStream(bytes) {
  const opts = { maxOutputLength: MAX_INFLATED_STREAM };
  try { return zlib.inflateSync(bytes, opts); } catch { /* try raw deflate next */ }
  try { return zlib.inflateRawSync(bytes, opts); } catch { return null; }
}

function pdfStreams(latin1) {
  const streams = [];
  const re = /stream\r?\n/g;
  let match;
  while ((match = re.exec(latin1)) && streams.length < MAX_PDF_STREAMS) {
    const dataStart = match.index + match[0].length;
    const dictAt = latin1.lastIndexOf("<<", match.index);
    const dict = dictAt >= 0 && match.index - dictAt < 4000 ? latin1.slice(dictAt, match.index) : "";
    const endMark = latin1.indexOf("endstream", dataStart);
    if (endMark < 0) break;
    let dataEnd = endMark;
    if (latin1[dataEnd - 1] === "\n") dataEnd -= 1;
    if (latin1[dataEnd - 1] === "\r") dataEnd -= 1;
    const len = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict);
    if (len) {
      const n = Number(len[1]);
      if (Number.isFinite(n) && n >= 0 && dataStart + n <= latin1.length) dataEnd = dataStart + n;
    }
    streams.push({ dict, start: dataStart, end: Math.max(dataStart, dataEnd) });
    re.lastIndex = endMark + 9;
  }
  return streams;
}

function skipPdfLiteral(src, start) {
  let i = start + 1;
  let depth = 1;
  while (i < src.length && depth > 0) {
    const c = src[i++];
    if (c === "\\") { if (i < src.length) i += 1; continue; }
    if (c === "(") depth += 1;
    else if (c === ")") depth -= 1;
  }
  return i;
}

function skipPdfHex(src, start) {
  let i = start + 1;
  while (i < src.length && src[i] !== ">") i += 1;
  return i < src.length ? i + 1 : i;
}

function decodePdfLiteral(src, start) {
  let i = start + 1;
  let depth = 1;
  let out = "";
  while (i < src.length && depth > 0) {
    const c = src[i++];
    if (c === "\\") {
      if (i >= src.length) break;
      const e = src[i++];
      if (e === "n") out += "\n";
      else if (e === "r") out += "\r";
      else if (e === "t") out += "\t";
      else if (e === "b") out += "\b";
      else if (e === "f") out += "\f";
      else if (e === "(" || e === ")" || e === "\\") out += e;
      else if (e === "\n") { /* line continuation */ }
      else if (e === "\r") { if (src[i] === "\n") i += 1; }
      else if (e >= "0" && e <= "7") {
        let oct = e;
        if (src[i] >= "0" && src[i] <= "7") oct += src[i++];
        if (src[i] >= "0" && src[i] <= "7") oct += src[i++];
        out += String.fromCharCode(parseInt(oct, 8) & 0xff);
      } else out += e;
      continue;
    }
    if (c === "(") { depth += 1; out += c; continue; }
    if (c === ")") { depth -= 1; if (depth > 0) out += c; continue; }
    out += c;
  }
  return { text: out, end: i };
}

function decodePdfHex(src, start) {
  let i = start + 1;
  let hex = "";
  while (i < src.length && src[i] !== ">") {
    const c = src[i++];
    if (/[0-9A-Fa-f]/.test(c)) hex += c;
  }
  if (src[i] === ">") i += 1;
  if (hex.length % 2) hex += "0";
  const bytes = [];
  for (let k = 0; k < hex.length && bytes.length < 4000; k += 2) bytes.push(parseInt(hex.slice(k, k + 2), 16));
  let text = "";
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    for (let k = 2; k + 1 < bytes.length; k += 2) text += String.fromCharCode((bytes[k] << 8) | bytes[k + 1]);
  } else {
    text = Buffer.from(bytes).toString("latin1");
  }
  return { text, end: i };
}

function pdfTextBlocks(content) {
  const blocks = [];
  let i = 0;
  let inText = false;
  let blockStart = 0;
  while (i < content.length) {
    const c = content[i];
    if (c === "%") { while (i < content.length && content[i] !== "\n") i += 1; continue; }
    if (c === "(") { i = skipPdfLiteral(content, i); continue; }
    if (c === "<" && content[i + 1] !== "<") { i = skipPdfHex(content, i); continue; }
    if (/[A-Za-z]/.test(c)) {
      let j = i + 1;
      while (j < content.length && /[A-Za-z0-9*]/.test(content[j])) j += 1;
      const tok = content.slice(i, j);
      if (tok === "BT" && !inText) { inText = true; blockStart = j; }
      else if (tok === "ET" && inText) { blocks.push(content.slice(blockStart, i)); inText = false; }
      i = j;
      continue;
    }
    i += 1;
  }
  return blocks;
}

function stringsInPdfBlock(block) {
  const parts = [];
  let i = 0;
  while (i < block.length) {
    const c = block[i];
    if (c === "%") { while (i < block.length && block[i] !== "\n") i += 1; continue; }
    if (c === "(") {
      const decoded = decodePdfLiteral(block, i);
      if (decoded.text) parts.push(decoded.text);
      i = decoded.end;
      continue;
    }
    if (c === "<" && block[i + 1] !== "<") {
      const decoded = decodePdfHex(block, i);
      if (decoded.text) parts.push(decoded.text);
      i = decoded.end;
      continue;
    }
    i += 1;
  }
  return parts;
}

function textFromPdfContent(content) {
  const lines = [];
  for (const block of pdfTextBlocks(content)) {
    const joined = stringsInPdfBlock(block).join(" ").replace(/[ \t]+/g, " ").trim();
    if (joined) lines.push(joined);
  }
  return lines.join("\n");
}

function extractPdfTextJs(buf) {
  const latin1 = Buffer.from(buf).toString("latin1").slice(0, MAX_PDF_SCAN);
  const streams = pdfStreams(latin1);
  const compressed = streams.filter((s) => /\/FlateDecode\b/.test(s.dict));
  let raw = latin1;
  // Drop compressed payloads so binary bytes are not mistaken for text operators.
  for (let n = compressed.length - 1; n >= 0; n -= 1) {
    const s = compressed[n];
    raw = raw.slice(0, s.start) + raw.slice(s.end);
  }
  const chunks = [textFromPdfContent(raw)];
  let inflatedTotal = 0;
  for (const s of compressed) {
    if (inflatedTotal >= MAX_PDF_SCAN) break;
    const bytes = Buffer.from(latin1.slice(s.start, s.end), "latin1");
    if (!bytes.length || bytes.length > MAX_INFLATED_STREAM) continue;
    const inflated = inflatePdfStream(bytes);
    if (!inflated || !inflated.length) continue;
    inflatedTotal += inflated.length;
    chunks.push(textFromPdfContent(inflated.toString("latin1")));
  }
  return chunks.filter(Boolean).join("\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, MAX_TEXT);
}

async function imageText(buf, mime) {
  if (process.env.OCR_DISABLED === "1") return "";
  if (mime === "image/heic" || mime === "image/heif") return ""; // tesseract can't read HEIC; Harrison fills details in
  try {
    const r = await withTimeout(readTicket(buf).then((x) => x?.text || ""), 20000);
    return r || "";
  } catch {
    return "";
  }
}

const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const STOP = new Set(["the", "and", "leed", "project", "job", "site", "llc", "inc", "construction", "remodel", "building"]);

export function matchLeedProject(text, sites) {
  const hay = ` ${norm(text)} `;
  if (!hay.trim()) return null;
  let best = null;
  const consider = (site, score, reason) => { if (!best || score > best.score) best = { site, score, reason }; };
  for (const s of sites) {
    const num = norm(s.leed_project_number);
    if (num.length >= 3 && hay.includes(` ${num} `)) consider(s, 100 + num.length, `Project #${s.leed_project_number}`);
    else if (num.length >= 4 && norm(text).replace(/ /g, "").includes(num.replace(/ /g, ""))) consider(s, 95 + num.length, `Project #${s.leed_project_number}`);
    const pname = norm(s.leed_project_name);
    if (pname.length >= 4 && hay.includes(` ${pname} `)) consider(s, 80 + pname.length / 10, `project name "${s.leed_project_name}"`);
    const label = norm(s.label);
    if (label.length >= 5 && !/^job site$/.test(label) && hay.includes(` ${label} `)) consider(s, 50 + label.length / 10, `site "${s.label}"`);
    const cust = norm(s.customer_name);
    if (cust.length >= 4 && hay.includes(` ${cust} `)) consider(s, 40 + cust.length / 10, `customer "${s.customer_name}"`);
    // Partial project-name match: most distinctive words of the project name appear.
    if (pname) {
      const words = pname.split(" ").filter((w) => w.length >= 4 && !STOP.has(w));
      const hits = words.filter((w) => hay.includes(` ${w} `)).length;
      if (words.length && hits >= Math.max(1, Math.ceil(words.length * 0.6)) && hits >= 1) consider(s, 30 + hits, `project name "${s.leed_project_name || s.label}"`);
    }
  }
  return best;
}

export function guessDocType(text, name = "") {
  const t = `${text} ${name}`.toLowerCase();
  if (/waste\s*management\s*plan|c\s*&\s*d\s*plan|construction waste plan/.test(t)) return "waste_plan";
  if (/diversion\s*(summary|report|rate)|recycling\s*report|waste\s*diversion/.test(t)) return "diversion_summary";
  if (/certificate|certification|certified/.test(t)) return "facility_cert";
  if (/ticket|receipt|scale|net\s*(weight|tons)|gross|tare/.test(t)) return "ticket_receipt";
  return "other";
}

export function guessDate(text) {
  const s = String(text || "");
  let m = /\b(20\d{2})-(\d{2})-(\d{2})\b/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /\b(\d{1,2})\/(\d{1,2})\/(20\d{2}|\d{2})\b/.exec(s);
  if (m) {
    const y = m[3].length === 2 ? `20${m[3]}` : m[3];
    const mo = Number(m[1]); const d = Number(m[2]);
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  }
  return "";
}

function guessTitle(text, name) {
  const lines = String(text || "").split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length >= 4 && /[a-z]/i.test(l));
  const heading = lines.find((l) => /plan|summary|report|ticket|receipt|certificate|leed|diversion/i.test(l) && l.length <= 90);
  return heading || titleFromName(name);
}

export async function scanLeedDocument(input = {}) {
  const { mime, buf } = decodeUpload(input.file);
  let text = "";
  try {
    text = mime === "application/pdf" ? await pdfText(buf) : await imageText(buf, mime);
  } catch {
    text = "";
  }
  text = String(text || "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, MAX_TEXT);
  const sites = db.prepare(`SELECT s.id, s.label, s.leed_project, s.leed_project_name, s.leed_project_number, c.name AS customer_name
    FROM customer_sites s JOIN customers c ON c.id = s.customer_id WHERE s.leed_project = 1`).all();
  const match = matchLeedProject(`${text}\n${input.name || ""}`, sites);
  return {
    extractedText: text,
    suggestedSiteId: match?.site.id || null,
    suggestedReason: match ? `Matched from scan: ${match.reason}` : "",
    suggestedTitle: guessTitle(text, input.name || ""),
    suggestedDocType: guessDocType(text, input.name || ""),
    suggestedDate: guessDate(text),
  };
}
