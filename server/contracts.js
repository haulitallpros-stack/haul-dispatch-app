// Contract signing, yearly tracking, and in-app reminders. Office owns the paperwork.
// The public signing token is the only unauthenticated view, and it shows only this packet.
import fs from "node:fs";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { db, uploadDir } from "./db.js";
import { saveDataUrl, safeUploadPath } from "./files.js";
import { httpError, nowIso, text, COMPANY, companyDate, addDays, daysBetween } from "./util.js";
import { APPROVED_CONTRACT_WORDING } from "../shared/contractWording.js";
import { buildContractPdf } from "./contractPdf.js";
import path from "node:path";

const TOKEN_DAYS = 14;
const COPY_MINUTES = 20;
const KINDS = ["not_set", "contractor", "homeowner"];

function hashToken(token) {
  return createHash("sha256").update(String(token)).digest("hex");
}

function newToken() {
  return randomBytes(32).toString("hex");
}

function clockNow() {
  if (process.env.CONTRACT_NOW) {
    const d = new Date(process.env.CONTRACT_NOW);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return new Date();
}

function clockIso() {
  return clockNow().toISOString();
}

function todayPacific() {
  return companyDate(null, clockNow());
}

export function addOneYear(isoDate) {
  const [y, m, d] = String(isoDate).split("-").map(Number);
  const nextY = y + 1;
  const last = new Date(Date.UTC(nextY, m, 0)).getUTCDate();
  const day = Math.min(d, last);
  return `${nextY}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function setting(key) {
  return db.prepare("SELECT value FROM settings WHERE key = ?").get(key)?.value ?? null;
}
function setSetting(key, value) {
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, String(value));
}

export function seedContractWording() {
  if (db.prepare("SELECT id FROM contract_versions LIMIT 1").get()) return;
  const stamp = nowIso();
  db.prepare(
    `INSERT INTO contract_versions (id, version, body, created_at, created_by, attorney_reviewed, reviewed_at, reviewed_by)
     VALUES (?, 1, ?, ?, 'system', 0, NULL, '')`,
  ).run(randomUUID(), APPROVED_CONTRACT_WORDING, stamp);
  setSetting("contract_attorney_reviewed", "0");
}

export function currentVersion() {
  seedContractWording();
  return db.prepare("SELECT * FROM contract_versions ORDER BY version DESC LIMIT 1").get();
}

export function listVersions() {
  seedContractWording();
  return db.prepare("SELECT id, version, created_at, created_by, attorney_reviewed, reviewed_at, reviewed_by, length(body) AS body_length FROM contract_versions ORDER BY version DESC").all()
    .map((r) => ({
      id: r.id,
      version: r.version,
      createdAt: r.created_at,
      createdBy: r.created_by,
      attorneyReviewed: !!r.attorney_reviewed,
      reviewedAt: r.reviewed_at,
      reviewedBy: r.reviewed_by || "",
    }));
}

export function getContractSettings() {
  const ver = currentVersion();
  return {
    wording: ver.body,
    version: ver.version,
    versionId: ver.id,
    attorneyReviewed: setting("contract_attorney_reviewed") === "1",
    versions: listVersions(),
  };
}

export function saveWording(body, user) {
  const wording = String(body || "").replace(/\r\n/g, "\n").trim();
  if (wording.length < 200) throw httpError(400, "The contract wording is too short.");
  if (wording.length > 40000) throw httpError(400, "The contract wording is too long.");
  const current = currentVersion();
  if (current.body === wording) return getContractSettings();
  const next = (current.version || 0) + 1;
  db.prepare(
    `INSERT INTO contract_versions (id, version, body, created_at, created_by, attorney_reviewed, reviewed_at, reviewed_by)
     VALUES (?, ?, ?, ?, ?, 0, NULL, '')`,
  ).run(randomUUID(), next, wording, nowIso(), user?.name || "Office");
  setSetting("contract_attorney_reviewed", "0");
  return getContractSettings();
}

export function markAttorneyReviewed(user) {
  const ver = currentVersion();
  db.prepare("UPDATE contract_versions SET attorney_reviewed = 1, reviewed_at = ?, reviewed_by = ? WHERE id = ?")
    .run(nowIso(), user?.name || "Office", ver.id);
  setSetting("contract_attorney_reviewed", "1");
  return getContractSettings();
}

function customerRow(id) {
  const row = db.prepare("SELECT * FROM customers WHERE id = ?").get(id);
  if (!row) throw httpError(404, "Customer not found.");
  return row;
}

function jobRow(id) {
  if (!id) return null;
  return db.prepare("SELECT * FROM jobs WHERE id = ?").get(id) || null;
}

function packetRow(id) {
  const row = db.prepare("SELECT * FROM contracts WHERE id = ?").get(id);
  if (!row) throw httpError(404, "Contract not found.");
  return row;
}

function tokenAlive(row) {
  if (!row?.token_hash) return false;
  if (row.token_canceled_at) return false;
  if (row.token_used_at) return false;
  if (row.token_expires_at && row.token_expires_at < clockIso()) return false;
  if (row.status === "canceled") return false;
  return true;
}

function findByToken(token) {
  const raw = String(token || "");
  if (!/^[a-f0-9]{64}$/.test(raw)) return null;
  const hash = hashToken(raw);
  const row = db.prepare("SELECT * FROM contracts WHERE token_hash = ?").get(hash);
  if (!row) return null;
  const a = Buffer.from(row.token_hash, "hex");
  const b = Buffer.from(hash, "hex");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return row;
}

function readUpload(filename) {
  const full = filename && safeUploadPath(filename);
  if (!full) return null;
  return fs.readFileSync(full);
}

function mapOffice(row) {
  return {
    id: row.id,
    customerId: row.customer_id,
    jobId: row.job_id || null,
    customerKind: row.customer_kind,
    versionId: row.version_id,
    versionNumber: row.version_number,
    wording: row.wording,
    status: row.status,
    customerName: row.customer_name || "",
    contactName: row.contact_name || "",
    phone: row.phone || "",
    email: row.email || "",
    billingAddress: row.billing_address || "",
    projectAddress: row.project_address || "",
    customerInitials11: row.customer_initials_11 || "",
    customerInitials12: row.customer_initials_12 || "",
    customerPrintedName: row.customer_printed_name || "",
    customerTitle: row.customer_title || "",
    customerSignedAt: row.customer_signed_at || null,
    customerSignedVia: row.customer_signed_via || "",
    customerEsignAt: row.customer_esign_at || null,
    companyInitials11: row.company_initials_11 || "",
    companyPrintedName: row.company_printed_name || "",
    companyTitle: row.company_title || "",
    companySignedAt: row.company_signed_at || null,
    signedAt: row.signed_at || null,
    signedOn: row.signed_on || "",
    expiresOn: row.expires_on || "",
    hasPdf: !!row.pdf_file,
    pdfUrl: row.pdf_file ? `/api/contracts/${row.id}/pdf` : null,
    tokenExpiresAt: row.token_expires_at || null,
    tokenActive: tokenAlive(row),
    createdAt: row.created_at,
    createdBy: row.created_by || "",
    sample: !!row.sample,
  };
}

function publicView(row) {
  return {
    wording: row.wording,
    status: row.status,
    customerKind: row.customer_kind,
    customerName: row.customer_name || "",
    contactName: row.contact_name || "",
    phone: row.phone || "",
    email: row.email || "",
    billingAddress: row.billing_address || "",
    projectAddress: row.project_address || "",
    expiresAt: row.token_expires_at,
  };
}

function fillDefaults(customer, job) {
  return {
    customerName: customer.company || customer.name || "",
    contactName: customer.contact || customer.name || "",
    phone: customer.phone || customer.mobile || "",
    email: customer.email || "",
    billingAddress: customer.billing_address || "",
    projectAddress: job?.address || "",
  };
}

export function createPacket({ customerId, jobId = null, customerKind = null }, user) {
  const customer = customerRow(customerId);
  const kind = customerKind || customer.customer_kind || "not_set";
  if (!["contractor", "homeowner"].includes(kind)) {
    throw httpError(400, "Mark this customer as a contractor or a homeowner first.");
  }
  if (kind !== (customer.customer_kind || "not_set")) {
    db.prepare("UPDATE customers SET customer_kind = ?, updated_at = ? WHERE id = ?").run(kind, nowIso(), customer.id);
  }
  let job = jobRow(jobId);
  if (kind === "homeowner") {
    if (!job) throw httpError(400, "A homeowner contract is for one job. Open the job and get the contract ready from there.");
    if (job.customer_id && job.customer_id !== customer.id) throw httpError(400, "That job belongs to a different customer.");
  }
  if (job && job.customer_id && job.customer_id !== customer.id) throw httpError(400, "That job belongs to a different customer.");
  const seriesId = homeownerSeriesId(job);
  if (kind === "homeowner" && seriesId) {
    const covered = signedHomeownerForJob(job.id);
    if (covered) return { contract: mapOffice(covered), reused: true, wordingUpdated: false, linkCanceled: false, warning: "" };
  }
  const open = kind === "homeowner" && seriesId
    ? db.prepare(
      `SELECT * FROM contracts WHERE customer_id = ? AND customer_kind = 'homeowner' AND status IN ('waiting_customer','needs_company')
       AND (series_id = ? OR job_id = ? OR job_id IN (SELECT id FROM jobs WHERE series_id = ? AND ifnull(series_detached, 0) = 0))
       ORDER BY created_at DESC LIMIT 1`,
    ).get(customer.id, seriesId, job.id, seriesId)
    : db.prepare(
      `SELECT * FROM contracts WHERE customer_id = ? AND status IN ('waiting_customer','needs_company')
       AND ((? = 'contractor' AND customer_kind = 'contractor') OR (job_id IS ? OR job_id = ?))
       ORDER BY created_at DESC LIMIT 1`,
    ).get(customer.id, kind, job?.id || null, job?.id || null);
  if (open) {
    // An unsigned packet picks up the latest wording. A customer signature freezes it.
    if (open.status === "waiting_customer") {
      const ver = currentVersion();
      const wordingChanged = open.wording !== ver.body;
      const linkWasOut = tokenAlive(open);
      if (wordingChanged) {
        db.prepare(
          `UPDATE contracts SET wording = ?, version_id = ?, version_number = ?,
             token_canceled_at = CASE WHEN ? THEN ? ELSE token_canceled_at END
           WHERE id = ? AND status = 'waiting_customer'`,
        ).run(ver.body, ver.id, ver.version, linkWasOut ? 1 : 0, clockIso(), open.id);
      }
      const next = packetRow(open.id);
      return {
        contract: mapOffice(next),
        reused: true,
        wordingUpdated: wordingChanged,
        linkCanceled: wordingChanged && linkWasOut,
        warning: wordingChanged && linkWasOut
          ? "The contract wording changed. The old signing link was canceled. Make a new link."
          : wordingChanged
            ? "The contract wording changed. This unsigned copy now uses the latest wording."
            : "",
      };
    }
    return { contract: mapOffice(open), reused: true, wordingUpdated: false, linkCanceled: false, warning: "" };
  }
  const ver = currentVersion();
  const defaults = fillDefaults(customer, job);
  if (!defaults.projectAddress) {
    const site = db.prepare("SELECT address FROM customer_sites WHERE customer_id = ? AND status != 'closed' ORDER BY created_at LIMIT 1").get(customer.id);
    defaults.projectAddress = site?.address || "";
  }
  const id = randomUUID();
  const stamp = nowIso();
  db.prepare(
    `INSERT INTO contracts (
      id, customer_id, job_id, series_id, customer_kind, version_id, version_number, wording, status,
      customer_name, contact_name, phone, email, billing_address, project_address,
      created_at, created_by, sample
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'waiting_customer', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id, customer.id, job?.id || null, seriesId, kind, ver.id, ver.version, ver.body,
    defaults.customerName, defaults.contactName, defaults.phone, defaults.email, defaults.billingAddress, defaults.projectAddress,
    stamp, user?.name || "Office", customer.sample ? 1 : 0,
  );
  return { contract: mapOffice(packetRow(id)), reused: false };
}

export function issueLink(id) {
  const row = packetRow(id);
  if (row.status !== "waiting_customer") throw httpError(409, "This contract is not waiting on the customer.");
  const token = newToken();
  const expires = new Date(clockNow().getTime() + TOKEN_DAYS * 86400000).toISOString();
  db.prepare(
    `UPDATE contracts SET token_hash = ?, token_expires_at = ?, token_used_at = NULL, token_canceled_at = NULL WHERE id = ?`,
  ).run(hashToken(token), expires, id);
  return { token, urlPath: `/sign/${token}`, expiresAt: expires, contract: mapOffice(packetRow(id)) };
}

export function cancelLink(id) {
  const row = packetRow(id);
  if (!row.token_hash) throw httpError(409, "There is no signing link to cancel.");
  db.prepare("UPDATE contracts SET token_canceled_at = ? WHERE id = ?").run(clockIso(), id);
  return { contract: mapOffice(packetRow(id)) };
}

export function cancelPacket(id) {
  const row = packetRow(id);
  if (row.status === "signed") throw httpError(409, "A signed contract stays on file.");
  db.prepare("UPDATE contracts SET status = 'canceled', token_canceled_at = COALESCE(token_canceled_at, ?) WHERE id = ?").run(clockIso(), id);
  return { contract: mapOffice(packetRow(id)) };
}

function requireInitials(value, label) {
  const s = text(value, 8, { required: true, label });
  if (!/^[A-Za-z]{1,6}$/.test(s)) throw httpError(400, `${label} should be letters only.`);
  return s.toUpperCase();
}

function applyCustomerSign(row, input, via) {
  if (row.status !== "waiting_customer") throw httpError(409, "This contract is not waiting on the customer.");
  if (!input?.esignConsent) throw httpError(400, "Check the box to agree to sign electronically.");
  const customerName = text(input.customerName, 120, { required: true, label: "Customer / company name" });
  const contactName = text(input.contactName, 120, { required: true, label: "Contact name" });
  const phone = text(input.phone, 40, { required: true, label: "Phone" });
  const email = text(input.email, 120, { label: "Email" });
  const billingAddress = text(input.billingAddress, 300, { required: true, label: "Billing address" });
  const projectAddress = text(input.projectAddress, 300, { required: true, label: "Project address" });
  const initials11 = requireInitials(input.customerInitials11, "Customer initials for section 11");
  const initials12 = requireInitials(input.customerInitials12, "Customer initials for section 12");
  const printed = text(input.printedName, 120, { required: true, label: "Printed name" });
  const title = text(input.title, 80, { required: row.customer_kind !== "homeowner", label: "Title" });
  if (!input.signature) throw httpError(400, "Sign with a finger in the box.");
  const saved = saveDataUrl(input.signature, "csign");
  const stamp = clockIso();
  db.prepare(
    `UPDATE contracts SET
      customer_name=?, contact_name=?, phone=?, email=?, billing_address=?, project_address=?,
      customer_initials_11=?, customer_initials_12=?, customer_esign_at=?,
      customer_printed_name=?, customer_title=?, customer_signature_file=?,
      customer_signed_at=?, customer_signed_via=?, status='needs_company',
      token_used_at=CASE WHEN ? = 'link' THEN ? ELSE token_used_at END
     WHERE id=?`,
  ).run(
    customerName, contactName, phone, email, billingAddress, projectAddress,
    initials11, initials12, stamp, printed, title, saved.filename, stamp, via,
    via, stamp, row.id,
  );
}

function makeCopyToken(id) {
  const token = newToken();
  const expires = new Date(clockNow().getTime() + COPY_MINUTES * 60000).toISOString();
  db.prepare("UPDATE contracts SET copy_token_hash = ?, copy_token_expires_at = ?, copy_token_used_at = NULL WHERE id = ?")
    .run(hashToken(token), expires, id);
  return { copyToken: token, copyExpiresAt: expires };
}

function pdfPacket(row, { partial = false } = {}) {
  return {
    id: row.id,
    wording: row.wording,
    customerKind: row.customer_kind,
    versionNumber: row.version_number,
    customerName: row.customer_name,
    contactName: row.contact_name,
    phone: row.phone,
    email: row.email,
    billingAddress: row.billing_address,
    projectAddress: row.project_address,
    customerInitials11: row.customer_initials_11,
    customerInitials12: row.customer_initials_12,
    companyInitials11: row.company_initials_11,
    customerPrintedName: row.customer_printed_name,
    customerTitle: row.customer_title,
    companyPrintedName: row.company_printed_name,
    companyTitle: row.company_title,
    customerSignedAt: row.customer_signed_at,
    companySignedAt: row.company_signed_at,
    customerSignedVia: row.customer_signed_via,
    customerEsignAt: row.customer_esign_at,
    signedAt: row.signed_at,
    expiresOn: row.expires_on,
    customerSignaturePng: readUpload(row.customer_signature_file),
    companySignaturePng: partial ? null : readUpload(row.company_signature_file),
  };
}

function writePdf(row, { partial = false } = {}) {
  const buf = buildContractPdf(pdfPacket(row, { partial }), { tz: COMPANY.tz, partial });
  const filename = `contract-${row.id}${partial ? "-customer" : ""}.pdf`;
  fs.writeFileSync(path.join(uploadDir, filename), buf);
  const sha = createHash("sha256").update(buf).digest("hex");
  return { filename, sha, buf };
}

export function customerSignByToken(token, input) {
  const row = findByToken(token);
  if (!row || !tokenAlive(row)) throw httpError(404, "That signing link is not active.");
  applyCustomerSign(row, input, "link");
  const next = packetRow(row.id);
  const pdf = writePdf(next, { partial: true });
  db.prepare("UPDATE contracts SET customer_pdf_file = ? WHERE id = ?").run(pdf.filename, next.id);
  const copy = makeCopyToken(next.id);
  return { ok: true, copyToken: copy.copyToken, copyExpiresAt: copy.copyExpiresAt };
}

export function customerSignInPerson(id, input) {
  const row = packetRow(id);
  applyCustomerSign(row, input, "in_person");
  if (row.token_hash && !row.token_used_at) {
    db.prepare("UPDATE contracts SET token_canceled_at = ? WHERE id = ?").run(clockIso(), id);
  }
  return { contract: mapOffice(packetRow(id)) };
}

export function companySign(id, input, user) {
  const row = packetRow(id);
  if (row.status !== "needs_company") throw httpError(409, "The customer needs to sign first.");
  const initials11 = requireInitials(input.companyInitials11, "Company initials for section 11");
  const printed = text(input.printedName, 120, { required: true, label: "Printed name" });
  const title = text(input.title, 80, { required: true, label: "Title" });
  if (!input.signature) throw httpError(400, "Sign with a finger in the box.");
  const saved = saveDataUrl(input.signature, "cosign");
  const stamp = clockIso();
  const signedOn = companyDate(stamp, clockNow());
  const expiresOn = row.customer_kind === "contractor" ? addOneYear(signedOn) : "";
  const preview = {
    ...row,
    company_initials_11: initials11,
    company_printed_name: printed,
    company_title: title,
    company_signature_file: saved.filename,
    company_signed_at: stamp,
    signed_at: stamp,
    signed_on: signedOn,
    expires_on: expiresOn,
    status: "signed",
  };
  let pdf;
  try {
    if (process.env.CONTRACT_PDF_FAIL === "1") throw new Error("pdf failed");
    pdf = writePdf(preview, { partial: false });
  } catch (err) {
    throw httpError(500, "The signed PDF could not be saved. The contract was not marked signed.");
  }
  db.prepare(
    `UPDATE contracts SET company_initials_11=?, company_printed_name=?, company_title=?,
      company_signature_file=?, company_signed_at=?, signed_at=?, signed_on=?, expires_on=?, status='signed',
      pdf_file=?, pdf_sha256=?
     WHERE id=? AND status='needs_company'`,
  ).run(initials11, printed, title, saved.filename, stamp, stamp, signedOn, expiresOn, pdf.filename, pdf.sha, id);
  const done = packetRow(id);
  if (done.status !== "signed" || !done.pdf_file) throw httpError(500, "The signed PDF could not be saved. The contract was not marked signed.");
  return { contract: mapOffice(done), signedBy: user?.name || "" };
}

export function publicPacket(token) {
  const row = findByToken(token);
  if (!row) throw httpError(404, "That signing link is not active.");
  if (row.token_canceled_at || row.status === "canceled") throw httpError(404, "That signing link is not active.");
  if (row.token_used_at) throw httpError(404, "That signing link is not active.");
  if (row.token_expires_at && row.token_expires_at < clockIso()) throw httpError(404, "That signing link is not active.");
  if (row.status !== "waiting_customer") throw httpError(404, "That signing link is not active.");
  return publicView(row);
}

export function publicCopy(copyToken) {
  const raw = String(copyToken || "");
  if (!/^[a-f0-9]{64}$/.test(raw)) throw httpError(404, "That copy link is not active.");
  const hash = hashToken(raw);
  const row = db.prepare("SELECT * FROM contracts WHERE copy_token_hash = ?").get(hash);
  if (!row) throw httpError(404, "That copy link is not active.");
  if (row.copy_token_expires_at && row.copy_token_expires_at < clockIso()) throw httpError(404, "That copy link is not active.");
  const file = row.status === "signed" ? row.pdf_file : row.customer_pdf_file;
  const full = file && safeUploadPath(file);
  if (!full) throw httpError(404, "That copy is not ready.");
  return { filePath: full, filename: `haul-it-all-pros-contract.pdf` };
}

export function officePdf(id) {
  const row = packetRow(id);
  const file = row.pdf_file || row.customer_pdf_file;
  const full = file && safeUploadPath(file);
  if (!full) throw httpError(404, "No PDF yet.");
  return { filePath: full, filename: `contract-${(row.customer_name || "customer").replace(/[^a-zA-Z0-9]+/g, "-")}.pdf` };
}

export function getOfficeContract(id) {
  return mapOffice(packetRow(id));
}

export function listCustomerContracts(customerId) {
  customerRow(customerId);
  return db.prepare("SELECT * FROM contracts WHERE customer_id = ? ORDER BY created_at DESC").all(customerId).map(mapOffice);
}

function latestSignedContractor(customerId) {
  return db.prepare(
    `SELECT * FROM contracts WHERE customer_id = ? AND customer_kind = 'contractor' AND status = 'signed'
     ORDER BY signed_at DESC LIMIT 1`,
  ).get(customerId) || null;
}

function homeownerSeriesId(job) {
  if (!job?.id && !job?.series_id) return null;
  const row = job.id ? db.prepare("SELECT series_id, series_detached FROM jobs WHERE id = ?").get(job.id) : job;
  if (!row?.series_id || row.series_detached) return null;
  return row.series_id;
}

function signedHomeownerForJob(jobId) {
  if (!jobId) return null;
  const job = db.prepare("SELECT id, series_id, series_detached FROM jobs WHERE id = ?").get(jobId);
  const seriesId = job?.series_id && !job.series_detached ? job.series_id : null;
  if (seriesId) {
    const seriesHit = db.prepare(
      `SELECT * FROM contracts WHERE customer_kind = 'homeowner' AND status = 'signed'
       AND (series_id = ? OR job_id IN (SELECT id FROM jobs WHERE series_id = ? AND ifnull(series_detached, 0) = 0))
       ORDER BY signed_at DESC LIMIT 1`,
    ).get(seriesId, seriesId);
    if (seriesHit) return seriesHit;
  }
  return db.prepare(
    `SELECT * FROM contracts WHERE job_id = ? AND customer_kind = 'homeowner' AND status = 'signed' ORDER BY signed_at DESC LIMIT 1`,
  ).get(jobId) || null;
}

function openPacket(customerId, jobId, kind) {
  if (kind === "homeowner" && jobId) {
    const seriesId = homeownerSeriesId({ id: jobId });
    if (seriesId) {
      return db.prepare(
        `SELECT * FROM contracts WHERE customer_id = ? AND customer_kind = 'homeowner' AND status IN ('waiting_customer','needs_company')
         AND (series_id = ? OR job_id = ? OR job_id IN (SELECT id FROM jobs WHERE series_id = ? AND ifnull(series_detached, 0) = 0))
         ORDER BY created_at DESC LIMIT 1`,
      ).get(customerId, seriesId, jobId, seriesId) || null;
    }
    return db.prepare(
      `SELECT * FROM contracts WHERE customer_id = ? AND job_id = ? AND status IN ('waiting_customer','needs_company') ORDER BY created_at DESC LIMIT 1`,
    ).get(customerId, jobId) || null;
  }
  return db.prepare(
    `SELECT * FROM contracts WHERE customer_id = ? AND customer_kind = ? AND status IN ('waiting_customer','needs_company') ORDER BY created_at DESC LIMIT 1`,
  ).get(customerId, kind) || null;
}

function signedCoverage(signed, today) {
  if (!signed) return { current: false, code: "not_signed", label: "Not signed" };
  const expires = signed.expires_on;
  if (!expires || today >= expires) return { current: false, code: "expired", label: "Expired", expiresOn: expires, signedOn: signed.signed_on, contractId: signed.id };
  const soon = addDays(today, 30);
  if (expires <= soon) return { current: true, code: "expiring", label: "Expiring soon", expiresOn: expires, signedOn: signed.signed_on, contractId: signed.id, untilLabel: `Signed until ${formatContractDate(expires)}` };
  return { current: true, code: "signed", label: `Signed until ${formatContractDate(expires)}`, expiresOn: expires, signedOn: signed.signed_on, contractId: signed.id };
}

export function contractorStatus(customer, { today = todayPacific() } = {}) {
  const kind = customer.customer_kind || customer.customerKind || "not_set";
  if (kind !== "contractor") return null;
  const signed = latestSignedContractor(customer.id);
  const coverage = signedCoverage(signed, today);
  const open = openPacket(customer.id, null, "contractor");
  if (open?.status === "waiting_customer") {
    const label = coverage.current ? `${coverage.untilLabel || coverage.label} · Waiting on customer` : "Waiting on customer";
    return { ...coverage, code: "waiting_customer", label, contractId: open.id };
  }
  if (open?.status === "needs_company") {
    const label = coverage.current ? `${coverage.untilLabel || coverage.label} · Needs your signature` : "Needs your signature";
    return { ...coverage, code: "needs_company", label, contractId: open.id };
  }
  return coverage;
}

export function jobContractStatus(job) {
  const customerId = job.customer_id || job.customerId;
  if (!customerId) return { code: "not_signed", label: "Not signed", current: false };
  const customer = db.prepare("SELECT * FROM customers WHERE id = ?").get(customerId);
  if (!customer) return { code: "not_signed", label: "Not signed", current: false };
  const kind = customer.customer_kind || "not_set";
  if (kind === "contractor") {
    const st = contractorStatus(customer);
    return { ...st, current: !!st?.current, kind };
  }
  if (kind === "homeowner") {
    const signed = signedHomeownerForJob(job.id);
    if (signed) return { code: "signed", label: "Signed", current: true, kind, contractId: signed.id };
    const open = openPacket(customer.id, job.id, "homeowner");
    if (open?.status === "waiting_customer") return { code: "waiting_customer", label: "Waiting on customer", current: false, kind };
    if (open?.status === "needs_company") return { code: "needs_company", label: "Needs your signature", current: false, kind };
    return { code: "not_signed", label: "Not signed", current: false, kind };
  }
  return { code: "not_set", label: "Not signed", current: false, kind: "not_set" };
}

function jobIsInactive(job) {
  const status = job.status || job.jobStatus;
  if (status === "cancelled" || status === "done") return true;
  const seriesId = job.series_id || job.seriesId;
  if (!seriesId || status !== "scheduled") return false;
  const series = db.prepare("SELECT status FROM job_series WHERE id = ?").get(seriesId);
  return series?.status === "paused" || series?.status === "stopped";
}

export function dropoffWarning(job) {
  const type = job.job_type || job.jobType;
  if (type !== "dropoff") return null;
  if (jobIsInactive(job)) return null;
  const st = jobContractStatus(job);
  if (st.current) return null;
  return { warning: "No current contract", status: st.label, code: st.code };
}

export function driverContractView(job) {
  const warn = dropoffWarning(job);
  const st = jobContractStatus(job);
  const customerId = job.customer_id || job.customerId;
  const customer = customerId ? db.prepare("SELECT site_access_notes FROM customers WHERE id = ?").get(customerId) : null;
  return {
    contractSigned: !!st.current,
    contractLabel: st.current ? "Signed" : "Not signed",
    contractWarning: warn ? warn.warning : "",
    siteAccessNotes: customer?.site_access_notes || "",
  };
}

export function formatContractDate(iso) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso || "";
  const [y, m, d] = iso.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, d)));
}

function customerHasLiveWork(customerId, today) {
  const upcoming = db.prepare(
    `SELECT 1 FROM jobs j WHERE j.customer_id = ? AND j.status IN ('scheduled','en_route') AND j.scheduled_date >= ?
     AND NOT (
       j.status = 'scheduled' AND j.series_id IS NOT NULL
       AND EXISTS (SELECT 1 FROM job_series s WHERE s.id = j.series_id AND s.status IN ('paused','stopped'))
     )
     LIMIT 1`,
  ).get(customerId, today);
  if (upcoming) return true;
  return !!db.prepare(
    `SELECT 1 FROM dumpsters WHERE customer_id = ? AND status = 'on_site' AND retired = 0 LIMIT 1`,
  ).get(customerId);
}

export function statusBoard({ filter = "", q = "" } = {}) {
  const today = todayPacific();
  const customers = db.prepare("SELECT * FROM customers ORDER BY name COLLATE NOCASE").all();
  const rows = [];
  for (const c of customers) {
    const kind = c.customer_kind || "not_set";
    const live = customerHasLiveWork(c.id, today);
    if (kind === "contractor" || kind === "not_set") {
      const st = kind === "contractor" ? contractorStatus(c, { today }) : { code: "not_signed", label: "Not signed", current: false };
      const statusLabel = st.code === "signed" || st.code === "expiring" ? (st.untilLabel || st.label) : st.label;
      rows.push({
        customerId: c.id,
        customerName: c.name,
        customerKind: kind,
        jobId: null,
        jobLabel: "",
        status: st.code,
        statusLabel,
        expiresOn: st.expiresOn || "",
        expiresLabel: formatContractDate(st.expiresOn || ""),
        current: !!st.current,
        liveWork: live,
        contractId: st.contractId || null,
      });
    } else {
      const jobs = db.prepare(
        `SELECT j.id, j.scheduled_date, j.address, j.job_type, j.status, j.series_id, j.series_detached FROM jobs j
         WHERE j.customer_id = ? AND j.status IN ('scheduled','en_route')
         AND NOT (
           j.status = 'scheduled' AND j.series_id IS NOT NULL
           AND EXISTS (SELECT 1 FROM job_series s WHERE s.id = j.series_id AND s.status IN ('paused','stopped'))
         )
         ORDER BY j.scheduled_date`,
      ).all(c.id);
      if (!jobs.length) {
        rows.push({
          customerId: c.id, customerName: c.name, customerKind: kind, jobId: null, jobLabel: live ? "Dumpster on site" : "No open jobs",
          status: "not_signed", statusLabel: "Not signed", expiresOn: "", expiresLabel: "", current: false, liveWork: live, contractId: null,
        });
      }
      const seenSeries = new Set();
      for (const job of jobs) {
        const seriesId = job.series_id && !job.series_detached ? job.series_id : null;
        if (seriesId && seenSeries.has(seriesId)) continue;
        if (seriesId) seenSeries.add(seriesId);
        const st = jobContractStatus({ ...job, customer_id: c.id });
        rows.push({
          customerId: c.id,
          customerName: c.name,
          customerKind: kind,
          jobId: job.id,
          jobLabel: seriesId ? `Repeating job · ${job.address}` : `${formatContractDate(job.scheduled_date)} · ${job.address}`,
          status: st.code,
          statusLabel: st.label,
          expiresOn: "",
          expiresLabel: "",
          current: !!st.current,
          liveWork: true,
          contractId: st.contractId || openPacket(c.id, job.id, "homeowner")?.id || null,
        });
      }
    }
  }
  const needle = String(q || "").trim().toLowerCase();
  const searched = needle ? rows.filter((r) => r.customerName.toLowerCase().includes(needle)) : rows;
  const wanted = String(filter || "");
  const attention = (r) => {
    if (["waiting_customer", "needs_company", "expiring", "expired"].includes(r.status)) return true;
    if (r.current) return false;
    return !!r.liveWork;
  };
  const filtered = !wanted || wanted === "all" ? searched
    : wanted === "attention" ? searched.filter(attention)
    : searched.filter((r) => r.status === wanted);
  return { today, rows: filtered, counts: rows.reduce((acc, r) => { acc[r.status] = (acc[r.status] || 0) + 1; return acc; }, {}) };
}

function alreadyReminded(kind, subjectId, stage) {
  return !!db.prepare("SELECT 1 FROM reminder_log WHERE kind = ? AND subject_id = ? AND stage = ?").get(kind, subjectId, stage);
}

function remember(kind, subjectId, stage) {
  db.prepare("INSERT OR IGNORE INTO reminder_log (id, kind, subject_id, stage, sent_at) VALUES (?, ?, ?, ?, ?)")
    .run(randomUUID(), kind, subjectId, stage, clockIso());
}

function notify({ kind, customerId, customerName, detail }) {
  const stamp = clockIso();
  db.prepare(
    `INSERT INTO notifications (id, kind, created_at, customer_id, customer_name, detail, occurred_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(randomUUID(), kind, stamp, customerId || null, customerName || "", detail || "", stamp);
}

export function ensureReminders() {
  seedContractWording();
  const today = todayPacific();
  const soon = addDays(today, 30);
  const contractors = db.prepare("SELECT * FROM customers WHERE customer_kind = 'contractor'").all();
  for (const c of contractors) {
    const signed = latestSignedContractor(c.id);
    if (!signed?.expires_on) continue;
    if (signed.expires_on <= today) {
      if (!alreadyReminded("contract_expired", signed.id, "expired")) {
        notify({ kind: "contract_expired", customerId: c.id, customerName: c.name, detail: `Yearly contract expired ${signed.expires_on}. Get a new one signed.` });
        remember("contract_expired", signed.id, "expired");
      }
    } else if (signed.expires_on <= soon) {
      if (!alreadyReminded("contract_expiring", signed.id, "30d")) {
        notify({ kind: "contract_expiring", customerId: c.id, customerName: c.name, detail: `Yearly contract ends ${signed.expires_on}. Ask them to sign again.` });
        remember("contract_expiring", signed.id, "30d");
      }
    }
  }
  const docs = db.prepare(
    `SELECT d.*, c.name AS customer_name FROM customer_documents d JOIN customers c ON c.id = d.customer_id
     WHERE d.superseded_at IS NULL AND d.removed_at IS NULL`,
  ).all();
  for (const d of docs) {
    const watch = ["reseller_permit", "certificate_of_insurance", "contractor_license"].includes(d.doc_type);
    if (watch && d.expires_on) {
      if (d.expires_on <= today) {
        if (!alreadyReminded("document_expired", d.id, "expired")) {
          notify({
            kind: "document_expired",
            customerId: d.customer_id,
            customerName: d.customer_name,
            detail: `${docLabel(d.doc_type)} expired ${d.expires_on}.`,
          });
          remember("document_expired", d.id, "expired");
        }
      } else if (d.expires_on <= soon) {
        if (!alreadyReminded("document_expiring", d.id, "30d")) {
          notify({
            kind: "document_expiring",
            customerId: d.customer_id,
            customerName: d.customer_name,
            detail: `${docLabel(d.doc_type)} expires ${d.expires_on}.`,
          });
          remember("document_expiring", d.id, "30d");
        }
      }
    }
    if (d.doc_type === "reseller_permit") {
      const verified = d.last_verified_on || "";
      const due = !verified || daysBetween(verified, today) >= 365;
      const stage = `verify-${today.slice(0, 4)}`;
      if (due && !alreadyReminded("permit_verify", d.id, stage)) {
        notify({
          kind: "permit_verify",
          customerId: d.customer_id,
          customerName: d.customer_name,
          detail: "Verify this reseller permit. Washington asks sellers to check permits at least once a year.",
        });
        remember("permit_verify", d.id, stage);
      }
    }
  }
}

export function docLabel(type) {
  return ({
    reseller_permit: "Reseller permit",
    certificate_of_insurance: "Certificate of insurance",
    contractor_license: "Contractor license",
    tax_exemption: "Tax exemption",
    w9: "W-9",
    signed_quote: "Signed quote or price list",
    other: "Other",
  })[type] || "Document";
}

export function inPersonView(id) {
  const row = packetRow(id);
  if (row.status !== "waiting_customer") throw httpError(409, "This contract is not waiting on the customer.");
  return {
    id: row.id,
    wording: row.wording,
    customerKind: row.customer_kind,
    customerName: row.customer_name || "",
    contactName: row.contact_name || "",
    phone: row.phone || "",
    email: row.email || "",
    billingAddress: row.billing_address || "",
    projectAddress: row.project_address || "",
  };
}

export { KINDS, todayPacific, clockNow };
