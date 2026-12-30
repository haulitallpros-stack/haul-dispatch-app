// Customer paperwork: photos and PDFs filed on the customer. Office only.
// Replacing or removing a file keeps the older copy, because it may have covered past sales.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { db, uploadDir } from "./db.js";
import { safeUploadPath } from "./files.js";
import { httpError, nowIso, text, assertDate } from "./util.js";
import { docLabel } from "./contracts.js";

export const DOC_TYPES = [
  "reseller_permit",
  "certificate_of_insurance",
  "contractor_license",
  "tax_exemption",
  "w9",
  "signed_quote",
  "other",
];

const MIME_EXT = {
  "application/pdf": "pdf",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};
const MAX_BYTES = 8_000_000;

function decodeUpload(dataUrl) {
  const match = /^data:(application\/pdf|image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(String(dataUrl || ""));
  if (!match) {
    if (/^data:image\/hei[cf]/i.test(String(dataUrl || ""))) {
      throw httpError(400, "HEIC photos can't be shown in the app. Take the photo with the camera button, or set iPhone Settings > Camera > Formats to Most Compatible.");
    }
    throw httpError(400, "Upload a PDF or a photo (JPEG, PNG, or WebP).");
  }
  const mime = match[1];
  const buf = Buffer.from(match[2].replace(/\s/g, ""), "base64");
  if (!buf.length) throw httpError(400, "That file was empty.");
  if (buf.length > MAX_BYTES) throw httpError(400, "That file is over 8 MB. Use a smaller photo or PDF.");
  if (mime === "application/pdf" && buf.subarray(0, 4).toString() !== "%PDF") throw httpError(400, "That file is not a PDF.");
  return { mime, buf };
}

function customerOk(id) {
  if (!db.prepare("SELECT id FROM customers WHERE id = ?").get(id)) throw httpError(404, "Customer not found.");
}

function mapDoc(row, { includeHistory = false } = {}) {
  const w9 = row.doc_type === "w9";
  return {
    id: row.id,
    customerId: row.customer_id,
    docType: row.doc_type,
    docTypeLabel: docLabel(row.doc_type),
    docNumber: w9 ? "" : (row.doc_number || ""),
    expiresOn: row.expires_on || "",
    lastVerifiedOn: row.last_verified_on || "",
    notes: w9 ? "" : (row.notes || ""),
    originalName: w9 ? "W-9 on file" : (row.original_name || ""),
    mime: row.mime,
    byteSize: row.byte_size || 0,
    createdAt: row.created_at,
    createdBy: row.created_by || "",
    supersededAt: row.superseded_at || null,
    removedAt: row.removed_at || null,
    replacedBy: row.replaced_by || null,
    current: !row.superseded_at && !row.removed_at,
    fileUrl: `/api/customer-documents/${row.id}/file`,
    hideContents: w9,
    history: includeHistory ? undefined : undefined,
  };
}

export function listDocuments(customerId, { history = false } = {}) {
  customerOk(customerId);
  const rows = history
    ? db.prepare("SELECT * FROM customer_documents WHERE customer_id = ? ORDER BY created_at DESC").all(customerId)
    : db.prepare("SELECT * FROM customer_documents WHERE customer_id = ? AND superseded_at IS NULL AND removed_at IS NULL ORDER BY created_at DESC").all(customerId);
  return rows.map((r) => mapDoc(r));
}

export function addDocument(customerId, input, user) {
  customerOk(customerId);
  const docType = String(input.docType || "");
  if (!DOC_TYPES.includes(docType)) throw httpError(400, "Pick a document type.");
  const { mime, buf } = decodeUpload(input.file);
  const ext = MIME_EXT[mime];
  const filename = `cdoc-${randomUUID()}.${ext}`;
  fs.writeFileSync(path.join(uploadDir, filename), buf);
  const expiresOn = input.expiresOn ? assertDate(input.expiresOn, "Expiration date") : "";
  const lastVerifiedOn = input.lastVerifiedOn ? assertDate(input.lastVerifiedOn, "Last verified") : "";
  const originalName = String(input.originalName || "").replace(/[^a-zA-Z0-9._ -]/g, "").trim().slice(0, 120) || `document.${ext}`;
  const id = randomUUID();
  db.prepare(
    `INSERT INTO customer_documents (
      id, customer_id, doc_type, doc_number, expires_on, last_verified_on, notes,
      filename, original_name, mime, byte_size, created_by, created_at, sample
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
  ).run(
    id, customerId, docType,
    text(input.docNumber, 80, { label: "Number" }),
    expiresOn, lastVerifiedOn,
    text(input.notes, 500, { label: "Note" }),
    filename, originalName, mime, buf.length, user?.name || "Office", nowIso(),
  );
  return mapDoc(db.prepare("SELECT * FROM customer_documents WHERE id = ?").get(id));
}

export function updateDocument(id, input) {
  const row = db.prepare("SELECT * FROM customer_documents WHERE id = ?").get(id);
  if (!row) throw httpError(404, "Document not found.");
  const expiresOn = input.expiresOn !== undefined ? (input.expiresOn ? assertDate(input.expiresOn, "Expiration date") : "") : (row.expires_on || "");
  const lastVerifiedOn = input.lastVerifiedOn !== undefined ? (input.lastVerifiedOn ? assertDate(input.lastVerifiedOn, "Last verified") : "") : (row.last_verified_on || "");
  db.prepare(
    `UPDATE customer_documents SET doc_number=?, expires_on=?, last_verified_on=?, notes=? WHERE id=?`,
  ).run(
    input.docNumber !== undefined ? text(input.docNumber, 80, { label: "Number" }) : row.doc_number,
    expiresOn,
    lastVerifiedOn,
    input.notes !== undefined ? text(input.notes, 500, { label: "Note" }) : row.notes,
    id,
  );
  return mapDoc(db.prepare("SELECT * FROM customer_documents WHERE id = ?").get(id));
}

export function replaceDocument(id, input, user) {
  const row = db.prepare("SELECT * FROM customer_documents WHERE id = ?").get(id);
  if (!row) throw httpError(404, "Document not found.");
  if (row.superseded_at || row.removed_at) throw httpError(409, "That copy is already kept as history.");
  const created = addDocument(row.customer_id, {
    docType: input.docType || row.doc_type,
    docNumber: input.docNumber !== undefined ? input.docNumber : row.doc_number,
    expiresOn: input.expiresOn !== undefined ? input.expiresOn : row.expires_on,
    lastVerifiedOn: input.lastVerifiedOn !== undefined ? input.lastVerifiedOn : row.last_verified_on,
    notes: input.notes !== undefined ? input.notes : row.notes,
    file: input.file,
    originalName: input.originalName,
  }, user);
  db.prepare("UPDATE customer_documents SET superseded_at = ?, replaced_by = ? WHERE id = ?").run(nowIso(), created.id, id);
  return { document: created, previousId: id };
}

export function removeDocument(id) {
  const row = db.prepare("SELECT * FROM customer_documents WHERE id = ?").get(id);
  if (!row) throw httpError(404, "Document not found.");
  if (row.removed_at) return { ok: true };
  db.prepare("UPDATE customer_documents SET removed_at = ? WHERE id = ?").run(nowIso(), id);
  return { ok: true, kept: true };
}

export function documentFile(id) {
  const row = db.prepare("SELECT * FROM customer_documents WHERE id = ?").get(id);
  if (!row) throw httpError(404, "Document not found.");
  const full = safeUploadPath(row.filename);
  if (!full) throw httpError(404, "File missing.");
  return { filePath: full, mime: row.mime, filename: row.doc_type === "w9" ? "w9-on-file" : (row.original_name || "document"), w9: row.doc_type === "w9" };
}

export function resellerHint(docNumber) {
  const digits = String(docNumber || "").replace(/\D/g, "");
  const year = digits.length >= 2 ? digits.slice(-2) : "";
  return {
    yearHint: year ? `The last two digits of a Washington reseller permit number are the year it expires (${year}).` : "The last two digits of a Washington reseller permit number are the year it expires.",
    duration: "Washington permits generally last four years, or two years for contractors.",
    keep: "Keep the paperwork for five years after the sale.",
    verify: "Verify permits at least once a year.",
    verifyUrl: "https://dor.wa.gov/taxes-rates/retail-sales-tax/reseller-permits/how-verify-reseller-permits",
  };
}
