// Contract signing, yearly dates, reminders, paperwork, access, and backup of the new files.
import { spawn, spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { APPROVED_CONTRACT_WORDING } from "../shared/contractWording.js";

function addOneYear(isoDate) {
  const [y, m, d] = String(isoDate).split("-").map(Number);
  const nextY = y + 1;
  const last = new Date(Date.UTC(nextY, m, 0)).getUTCDate();
  const day = Math.min(d, last);
  return `${nextY}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

function crc32(buf) {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), 8 + data.length);
  return out;
}
function makePng() {
  const w = 8, h = 8;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y += 1) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x += 1) {
      const i = y * (w * 3 + 1) + 1 + x * 3;
      raw[i] = 20; raw[i + 1] = 20; raw[i + 2] = 20;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
const SIG = `data:image/png;base64,${makePng().toString("base64")}`;
const PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");
const pdfUrl = `data:application/pdf;base64,${PDF.toString("base64")}`;

function startServer(dir, extra = {}) {
  const child = spawn(process.execPath, ["server/index.js"], {
    cwd: root,
    env: { ...process.env, DATA_DIR: dir, PORT: "0", GEOCODE_DISABLED: "1", ROUTING_DISABLED: "1", NODE_ENV: "test", SEED_SAMPLE_DATA: "1", ...extra },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  child.stdout.on("data", (b) => { logs += b; });
  child.stderr.on("data", (b) => { logs += b; });
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("server did not start\n" + logs)), 20000);
    child.stdout.on("data", () => {
      const m = logs.match(/LISTENING (\d+)/);
      if (m) { clearTimeout(t); resolve({ child, port: m[1], logs: () => logs }); }
    });
    child.on("exit", (c) => reject(new Error("server exited " + c + "\n" + logs)));
  });
}

function client(base) {
  let cookie = "";
  return async (pathname, opts = {}) => {
    const res = await fetch(base + pathname, {
      method: opts.method || "GET",
      headers: { ...(opts.body ? { "Content-Type": "application/json" } : {}), ...(cookie ? { Cookie: cookie } : {}), ...(opts.headers || {}) },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    const set = res.headers.getSetCookie?.() || [];
    if (set[0]) cookie = set[0].split(";")[0];
    if (opts.buffer) return { status: res.status, headers: res.headers, buf: Buffer.from(await res.arrayBuffer()) };
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
    return { status: res.status, data, headers: res.headers };
  };
}

let passed = 0;
function assert(c, m) { if (!c) throw new Error("FAIL " + m); passed += 1; console.log("  ok " + m); }

const customerSign = {
  customerName: "Sample Builders LLC",
  contactName: "Alex Sample",
  phone: "253-555-0100",
  email: "alex@example.com",
  billingAddress: "100 Sample St, Tacoma, WA",
  projectAddress: "200 Sample Ave, Puyallup, WA",
  customerInitials11: "AS",
  customerInitials12: "AS",
  printedName: "Alex Sample",
  title: "Owner",
  esignConsent: true,
  signature: SIG,
};
const companySign = { companyInitials11: "HA", printedName: "Harrison Sample", title: "Owner", signature: SIG };

async function readyContractor(admin, customerId) {
  await admin(`/api/customers/${customerId}`, { method: "PATCH", body: { customerKind: "contractor" } });
  const made = await admin("/api/contracts", { method: "POST", body: { customerId, customerKind: "contractor" } });
  assert(made.status === 201, "contractor packet created");
  return made.data.contract;
}

try {
  assert(addOneYear("2028-02-29") === "2029-02-28", "Feb 29 plus one year lands on Feb 28");
  assert(addOneYear("2027-02-28") === "2028-02-28", "Feb 28 plus one year stays Feb 28");
  assert(APPROVED_CONTRACT_WORDING.startsWith("MASTER DUMPSTER SERVICE AGREEMENT"), "approved wording is seeded");
  assert(APPROVED_CONTRACT_WORDING.includes("Haul It All Pros LLC"), "approved wording keeps the company name");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "haul-contracts-"));
  const boot = await startServer(dir, { CONTRACT_NOW: "2028-03-01T07:30:00.000Z" });
  const base = `http://127.0.0.1:${boot.port}`;
  const anon = client(base);
  const driver = client(base);
  const admin = client(base);
  await driver("/api/auth/login", { method: "POST", body: { driverId: "driver-maria", pin: "1234" } });
  const login = await admin("/api/auth/login", { method: "POST", body: { username: "admin", password: process.env.ADMIN_PASSWORD || "dispatch" } });
  assert(login.status === 200, "office login");

  const settings = await admin("/api/contracts/settings");
  assert(settings.data.wording === APPROVED_CONTRACT_WORDING, "settings wording matches the approved contract word for word");
  assert(settings.data.attorneyReviewed === false, "attorney review starts unmarked");

  const state = await admin("/api/state");
  const drop = (state.data.jobs || []).find((j) => j.jobType === "dropoff" && j.customerId);
  assert(drop, "sample drop-off exists");
  const customerId = drop.customerId;
  const before = await admin(`/api/customers`);
  const cust = before.data.customers.find((c) => c.id === customerId);
  assert(cust.customerKind === "not_set", "existing customers start as not set");

  const officeRoutes = [
    ["GET", "/api/contracts/status"],
    ["GET", "/api/contracts/settings"],
    ["POST", "/api/contracts"],
    ["GET", `/api/customers/${customerId}/documents`],
    ["POST", `/api/customers/${customerId}/documents`],
  ];
  for (const [method, ep] of officeRoutes) {
    assert((await anon(ep, { method, body: method === "POST" ? {} : undefined })).status === 401, `signed-out ${method} ${ep} -> 401`);
    assert((await driver(ep, { method, body: method === "POST" ? {} : undefined })).status === 403, `driver ${method} ${ep} -> 403`);
  }

  const route = await driver("/api/my/route");
  const driverJob = (route.data.jobs || []).find((j) => j.id === drop.id) || (route.data.jobs || []).find((j) => j.jobType === "dropoff");
  if (driverJob) {
    assert(driverJob.contractLabel === "Not signed" || driverJob.contractSigned === false, "driver sees signed or not signed");
    assert(!("documents" in (route.data.customers?.[0] || {})), "driver customer list has no paperwork");
  }

  // Guessed / missing links
  assert((await anon("/api/public/contracts/" + "ab".repeat(32))).status === 404, "guessed signing link refused");
  assert((await anon("/api/public/contracts/not-a-token")).status === 404, "short signing link refused");

  const packet = await readyContractor(admin, customerId);
  const linkEarly = await admin(`/api/contracts/${packet.id}/link`, { method: "POST", body: {} });
  const editedEarly = APPROVED_CONTRACT_WORDING + "\nUpdated office wording for the next unsigned copy.";
  await admin("/api/contracts/settings/wording", { method: "POST", body: { wording: editedEarly } });
  const refreshed = await admin("/api/contracts", { method: "POST", body: { customerId, customerKind: "contractor" } });
  assert(refreshed.data.contract.id === packet.id, "unsigned contract is reused");
  assert(refreshed.data.contract.wording === editedEarly, "unsigned contract picks up the latest wording");
  assert(refreshed.data.linkCanceled === true, "an outstanding link is canceled when wording changes");
  assert((await anon(`/api/public/contracts/${linkEarly.data.token}`)).status === 404, "the old link no longer opens");
  await admin("/api/contracts/settings/wording", { method: "POST", body: { wording: APPROVED_CONTRACT_WORDING } });
  const restored = await admin("/api/contracts", { method: "POST", body: { customerId, customerKind: "contractor" } });
  assert(restored.data.contract.wording === APPROVED_CONTRACT_WORDING, "restoring wording updates the unsigned copy again");
  const issued = await admin(`/api/contracts/${packet.id}/link`, { method: "POST", body: {} });
  assert(issued.status === 200 && /^[a-f0-9]{64}$/.test(issued.data.token), "long random signing token");
  const token = issued.data.token;
  const pub = await anon(`/api/public/contracts/${token}`);
  assert(pub.status === 200 && pub.data.packet.wording === APPROVED_CONTRACT_WORDING, "signing link shows the contract");
  assert(!pub.data.packet.jobs && !pub.data.packet.documents && !pub.data.packet.emailList, "signing link does not reveal other records");
  assert(Object.keys(pub.data.packet).sort().join(",") === ["billingAddress", "contactName", "customerKind", "customerName", "email", "expiresAt", "phone", "projectAddress", "status", "wording"].sort().join(","), "signing link returns only signing fields");

  const signed = await anon(`/api/public/contracts/${token}/sign`, { method: "POST", body: customerSign });
  assert(signed.status === 200 && signed.data.copyToken, "customer can sign from the link");
  assert((await anon(`/api/public/contracts/${token}`)).status === 404, "used signing link refused");
  assert((await anon(`/api/public/contracts/${token}/sign`, { method: "POST", body: customerSign })).status === 404, "used signing link cannot sign again");
  const copy = await anon(`/api/public/contracts/copy/${signed.data.copyToken}`, { buffer: true });
  assert(copy.status === 200 && copy.buf.subarray(0, 4).toString() === "%PDF", "customer can download a copy right after signing");
  const copyAgain = await anon(`/api/public/contracts/copy/${signed.data.copyToken}`, { buffer: true });
  assert(copyAgain.status === 200 && copyAgain.buf.subarray(0, 4).toString() === "%PDF", "copy link still works during the 20 minute window");
  assert(copy.buf.toString("latin1").includes("WAITING FOR THE COMPANY"), "customer copy says it is waiting for the company signature");

  const waiting = await admin(`/api/contracts/${packet.id}`);
  assert(waiting.data.contract.status === "needs_company", "after customer signs, company still needs to sign");
  const company = await admin(`/api/contracts/${packet.id}/company-sign`, { method: "POST", body: companySign });
  assert(company.status === 200 && company.data.contract.status === "signed", "company signature finishes the contract");
  assert(company.data.contract.signedOn === "2028-02-29", "Pacific date uses Feb 29 when UTC is already March 1");
  assert(company.data.contract.expiresOn === "2029-02-28", "yearly coverage from Feb 29 ends Feb 28 next year");

  const pdf1 = await admin(`/api/contracts/${packet.id}/pdf`, { buffer: true });
  assert(pdf1.status === 200 && pdf1.buf.subarray(0, 4).toString() === "%PDF", "office can open the signed PDF");
  const pdfText = pdf1.buf.toString("latin1");
  assert(pdfText.includes("MASTER DUMPSTER SERVICE AGREEMENT"), "PDF keeps the signed wording");
  assert(pdfText.includes("Signing record"), "PDF includes a signing record");
  assert(!/Customer signature: _{3,}/.test(pdfText) && !/Printed name and title: _{3,}/.test(pdfText), "signed PDF has no empty signature blanks");
  assert(pdfText.includes("Customer initials: AS") && pdfText.includes("Company initials: HA"), "signed PDF shows initials in sections 11 and 12");
  assert(pdfText.includes("Alex Sample") && pdfText.includes("Harrison Sample"), "signed PDF shows printed names");
  const sha1 = company.data.contract.pdfUrl;

  const edited = APPROVED_CONTRACT_WORDING + "\nOffice note: later wording change.";
  const saved = await admin("/api/contracts/settings/wording", { method: "POST", body: { wording: edited } });
  assert(saved.data.version > 1, "saving wording creates a new version");
  const pdf2 = await admin(`/api/contracts/${packet.id}/pdf`, { buffer: true });
  assert(Buffer.compare(pdf1.buf, pdf2.buf) === 0, "signed PDF stays the same after wording changes");
  const frozen = await admin(`/api/contracts/${packet.id}`);
  assert(frozen.data.contract.wording === APPROVED_CONTRACT_WORDING, "signed packet keeps the wording that was signed");

  // Renewal keeps the earlier copy
  const renew = await admin("/api/contracts", { method: "POST", body: { customerId, customerKind: "contractor" } });
  assert(renew.data.contract.id !== packet.id, "renewal starts a new packet");
  const history = await admin(`/api/customers/${customerId}/contracts`);
  assert(history.data.contracts.some((c) => c.id === packet.id && c.status === "signed"), "renewal keeps the earlier signed copy");

  // In-person path on a homeowner job
  const home = (state.data.jobs || []).find((j) => j.customerId && j.customerId !== customerId && j.jobType === "dropoff")
    || (state.data.jobs || []).find((j) => j.customerId && j.id !== drop.id);
  assert(home?.customerId, "second sample customer/job exists");
  await admin(`/api/customers/${home.customerId}`, { method: "PATCH", body: { customerKind: "homeowner" } });
  const homePacket = await admin("/api/contracts", { method: "POST", body: { customerId: home.customerId, jobId: home.id, customerKind: "homeowner" } });
  assert(homePacket.status === 201, "homeowner packet is tied to the job");
  const inPerson = await admin(`/api/contracts/${homePacket.data.contract.id}/customer-sign`, { method: "POST", body: { ...customerSign, customerName: "Sample Homeowner", title: "" } });
  assert(inPerson.status === 200, "homeowner title is optional");
  assert(inPerson.status === 200 && inPerson.data.contract.status === "needs_company", "in-person customer signing works");
  const homeDone = await admin(`/api/contracts/${homePacket.data.contract.id}/company-sign`, { method: "POST", body: companySign });
  assert(homeDone.data.contract.status === "signed" && !homeDone.data.contract.expiresOn, "homeowner contract covers that job, not a year");

  // Cancel and expire links
  const other = (state.data.customers || []).find((c) => c.id !== customerId && c.id !== home.customerId);
  await admin(`/api/customers/${other.id}`, { method: "PATCH", body: { customerKind: "contractor" } });
  const p3 = await admin("/api/contracts", { method: "POST", body: { customerId: other.id, customerKind: "contractor" } });
  const link3 = await admin(`/api/contracts/${p3.data.contract.id}/link`, { method: "POST", body: {} });
  await admin(`/api/contracts/${p3.data.contract.id}/link/cancel`, { method: "POST", body: {} });
  assert((await anon(`/api/public/contracts/${link3.data.token}`)).status === 404, "canceled signing link refused");

  const p4cust = (state.data.customers || []).find((c) => ![customerId, home.customerId, other.id].includes(c.id));
  await admin(`/api/customers/${p4cust.id}`, { method: "PATCH", body: { customerKind: "contractor" } });
  const p4 = await admin("/api/contracts", { method: "POST", body: { customerId: p4cust.id, customerKind: "contractor" } });
  const link4 = await admin(`/api/contracts/${p4.data.contract.id}/link`, { method: "POST", body: {} });
  const db = new DatabaseSync(path.join(dir, "haul.db"));
  db.prepare("UPDATE contracts SET token_expires_at = ? WHERE id = ?").run("2020-01-01T00:00:00.000Z", p4.data.contract.id);
  db.close();
  assert((await anon(`/api/public/contracts/${link4.data.token}`)).status === 404, "expired signing link refused");

  // Drop-off warning does not block
  const state2 = await admin("/api/state");
  const warned = (state2.data.jobs || []).find((j) => j.id === drop.id);
  assert(!warned.contractWarning, "signed contractor drop-off has no warning");
  const unsignedDrop = (state2.data.jobs || []).find((j) => j.jobType === "dropoff" && j.customerId && j.customerId !== customerId && j.customerId !== home.customerId);
  if (unsignedDrop) assert(unsignedDrop.contractWarning === "No current contract", "unsigned drop-off shows a warning");

  // Documents
  const add = await admin(`/api/customers/${customerId}/documents`, { method: "POST", body: { docType: "reseller_permit", docNumber: "A123456728", expiresOn: "2028-12-31", lastVerifiedOn: "2027-01-01", notes: "Sample permit", file: pdfUrl, originalName: "sample-permit.pdf" } });
  assert(add.status === 201 && add.data.document.docType === "reseller_permit", "reseller permit upload");
  const listed = await admin(`/api/customers/${customerId}/documents`);
  assert(listed.data.documents.length === 1, "document list shows the current permit");
  assert(listed.data.reseller.verifyUrl.includes("dor.wa.gov"), "reseller verify link is present");
  const w9 = await admin(`/api/customers/${customerId}/documents`, { method: "POST", body: { docType: "w9", docNumber: "should-not-list", notes: "secret", file: pdfUrl, originalName: "w9.pdf" } });
  assert(w9.status === 201 && w9.data.document.docNumber === "" && w9.data.document.notes === "" && w9.data.document.hideContents, "W-9 list hides contents");
  const badType = await admin(`/api/customers/${customerId}/documents`, { method: "POST", body: { docType: "other", file: "data:text/plain;base64,aaaa" } });
  assert(badType.status === 400, "document upload rejects other file types");
  const huge = Buffer.alloc(8_000_001, 1);
  const hugeUrl = `data:application/pdf;base64,${Buffer.concat([Buffer.from("%PDF"), huge]).toString("base64")}`;
  const tooBig = await admin(`/api/customers/${customerId}/documents`, { method: "POST", body: { docType: "other", file: hugeUrl } });
  assert(tooBig.status === 400, "document upload rejects files over 8 MB");
  const replaced = await admin(`/api/customer-documents/${add.data.document.id}/replace`, { method: "POST", body: { file: pdfUrl, originalName: "sample-permit-2.pdf", expiresOn: "2030-12-31" } });
  assert(replaced.status === 200 && replaced.data.document.id !== add.data.document.id, "replace keeps a new current file");
  const hist = await admin(`/api/customers/${customerId}/documents?history=1`);
  assert(hist.data.documents.some((d) => d.id === add.data.document.id && !d.current), "replaced permit stays in history");
  await admin(`/api/customer-documents/${replaced.data.document.id}/remove`, { method: "POST", body: {} });
  const afterRemove = await admin(`/api/customers/${customerId}/documents?history=1`);
  assert(afterRemove.data.documents.some((d) => d.id === replaced.data.document.id), "removed paperwork is kept");

  // Reminders do not repeat
  const db2 = new DatabaseSync(path.join(dir, "haul.db"));
  db2.prepare("UPDATE contracts SET expires_on = ? WHERE id = ?").run("2028-03-10", packet.id);
  db2.close();
  const n1 = await admin("/api/notifications");
  const first = n1.data.notifications.filter((n) => n.kind === "contract_expiring" && n.customerId === customerId);
  assert(first.length === 1, "expiring contract creates one reminder");
  const n2 = await admin("/api/notifications");
  const second = n2.data.notifications.filter((n) => n.kind === "contract_expiring" && n.customerId === customerId);
  assert(second.length === 1, "the same contract reminder is not repeated");
  const db3 = new DatabaseSync(path.join(dir, "haul.db"));
  db3.prepare("UPDATE contracts SET expires_on = ? WHERE id = ?").run("2028-02-01", packet.id);
  db3.close();
  const n3 = await admin("/api/notifications");
  assert(n3.data.notifications.filter((n) => n.kind === "contract_expired" && n.customerId === customerId).length === 1, "expired contract creates one reminder");
  const n4 = await admin("/api/notifications");
  assert(n4.data.notifications.filter((n) => n.kind === "contract_expired" && n.customerId === customerId).length === 1, "expired reminder is not repeated");

  // Rate limit
  let limited = false;
  for (let i = 0; i < 35; i += 1) {
    const r = await anon("/api/public/contracts/" + "cd".repeat(32));
    if (r.status === 429) { limited = true; break; }
  }
  assert(limited, "signing link is rate limited");

  // Attention list, search, driver file routes, site notes, and PDF failure
  const lonely = await admin("/api/customers", { method: "POST", body: { name: "Sample No Jobs" } });
  const attention = await admin("/api/contracts/status?filter=attention");
  assert(!attention.data.rows.some((r) => r.customerId === lonely.data.customer.id), "a customer with no upcoming job or can on site stays off Needs attention");
  const all = await admin("/api/contracts/status?filter=all&q=Sample%20No%20Jobs");
  assert(all.data.rows.some((r) => r.customerId === lonely.data.customer.id), "All plus name search still finds that customer");
  const finishedHome = await admin("/api/contracts/status?filter=all");
  assert(!finishedHome.data.rows.some((r) => r.customerKind === "homeowner" && /done|finished/i.test(r.jobLabel || "")), "finished homeowner jobs are not listed as needing a contract");

  await admin(`/api/customers/${customerId}`, { method: "PATCH", body: { siteAccessNotes: "Gate code 2468" } });
  const officeJob = (await admin("/api/state")).data.jobs.find((j) => j.id === drop.id);
  assert(officeJob.siteAccessNotes === "Gate code 2468", "office job carries site access notes");

  const signedPdf = await admin(`/api/contracts/${packet.id}/pdf`, { buffer: true });
  assert(signedPdf.status === 200, "office can still open the signed PDF");
  assert((await driver(`/api/contracts/${packet.id}/pdf`)).status === 403, "driver cannot open a signed contract PDF");
  const docsNow = await admin(`/api/customers/${customerId}/documents?history=1`);
  const docId = docsNow.data.documents[0]?.id;
  assert(docId, "paperwork exists for the access check");
  assert((await driver(`/api/customer-documents/${docId}/file`)).status === 403, "driver cannot open customer paperwork");
  assert((await driver(`/api/files/${packet.id}`)).status === 404, "attachment route does not serve a contract id");
  assert((await anon(`/api/contracts/${packet.id}/pdf`)).status === 401, "signed-out user cannot open a contract PDF");

  // Driver route after a completed pre-trip shows site access notes.
  const mariaRouteLocked = await driver("/api/my/route");
  if (mariaRouteLocked.data.pretripLock?.locked) {
    const checklist = (await driver("/api/checklist")).data.items.filter((i) => i.active !== false);
    const png = SIG;
    await driver("/api/inspections", { method: "POST", body: {
      truckId: "truck-1",
      odometer: 12000,
      signatureName: "Maria Santos",
      signatureImage: png,
      confirmed: true,
      esignConsent: true,
      reviewedDefectIds: (mariaRouteLocked.data.dvirReview?.["truck-1"] || []).map((d) => d.id),
      reviewConfirmed: true,
      reviewSignatureImage: png,
      results: checklist.map((item) => ({ itemId: item.id, result: "pass", note: "" })),
    } });
  }
  const mariaRoute = await driver("/api/my/route");
  assert(!mariaRoute.data.pretripLock?.locked && (mariaRoute.data.jobs || []).length > 0, "driver loads show after the pre-trip");
  const routeJob = (mariaRoute.data.jobs || []).find((j) => j.customerId);
  assert(routeJob, "driver route has a customer job");
  await admin(`/api/customers/${routeJob.customerId}`, { method: "PATCH", body: { siteAccessNotes: "Gate code 2468" } });
  const mariaRoute2 = await driver("/api/my/route");
  const shown = (mariaRoute2.data.jobs || []).find((j) => j.id === routeJob.id);
  assert(shown?.siteAccessNotes === "Gate code 2468", "driver view shows site access notes after the pre-trip");

  const failDir = fs.mkdtempSync(path.join(os.tmpdir(), "haul-contracts-pdf-"));
  const failBoot = await startServer(failDir, { CONTRACT_NOW: "2028-03-01T07:30:00.000Z", CONTRACT_PDF_FAIL: "1" });
  const failAdmin = client(`http://127.0.0.1:${failBoot.port}`);
  await failAdmin("/api/auth/login", { method: "POST", body: { username: "admin", password: process.env.ADMIN_PASSWORD || "dispatch" } });
  const failState = await failAdmin("/api/state");
  const failDrop = failState.data.jobs.find((j) => j.jobType === "dropoff" && j.customerId);
  await failAdmin(`/api/customers/${failDrop.customerId}`, { method: "PATCH", body: { customerKind: "contractor" } });
  const failPacket = await failAdmin("/api/contracts", { method: "POST", body: { customerId: failDrop.customerId, customerKind: "contractor" } });
  await failAdmin(`/api/contracts/${failPacket.data.contract.id}/customer-sign`, { method: "POST", body: customerSign });
  const failSign = await failAdmin(`/api/contracts/${failPacket.data.contract.id}/company-sign`, { method: "POST", body: companySign });
  assert(failSign.status === 500, "PDF failure is reported");
  const failAfter = await failAdmin(`/api/contracts/${failPacket.data.contract.id}`);
  assert(failAfter.data.contract.status === "needs_company" && !failAfter.data.contract.hasPdf, "PDF failure does not mark the contract signed");
  failBoot.child.kill();

  // Repeats: one contract covers the series; paused and canceled jobs do not need one.
  const sizes = (await admin("/api/state")).data.sizes;
  const sizeId = (sizes.find((s) => s.yards === 20) || sizes[0]).id;
  const today = (await admin("/api/state")).data.today;
  const laterJob = (seriesId) => {
    const lookup = new DatabaseSync(path.join(dir, "haul.db"));
    const row = lookup.prepare("SELECT id, scheduled_date FROM jobs WHERE series_id = ? AND scheduled_date > ? AND status = 'scheduled' ORDER BY scheduled_date LIMIT 1").get(seriesId, today);
    lookup.close();
    return row;
  };

  const contractorRepeat = await admin("/api/customers", { method: "POST", body: { name: "Sample Repeat Contractor", customerKind: "contractor" } });
  const contractorJob = (await admin("/api/jobs", { method: "POST", body: {
    customerId: contractorRepeat.data.customer.id,
    customerName: "Sample Repeat Contractor",
    address: "20 Repeat Contractor St, Puyallup, WA",
    jobType: "dropoff",
    sizeId,
    scheduledDate: today,
    repeatFreq: "weekly",
  } })).data.job;
  assert(contractorJob.seriesId, "contractor repeat creates a series");
  const contractorLater = laterJob(contractorJob.seriesId);
  assert(contractorLater, "contractor repeat has a later job");
  const unsignedLaterContractor = (await admin(`/api/jobs/${contractorLater.id}`)).data.job;
  assert(unsignedLaterContractor.contractWarning === "No current contract", "an unsigned contractor repeat still warns on a later job");
  const contractorPacket = await admin("/api/contracts", { method: "POST", body: { customerId: contractorRepeat.data.customer.id, customerKind: "contractor" } });
  await admin(`/api/contracts/${contractorPacket.data.contract.id}/customer-sign`, { method: "POST", body: customerSign });
  await admin(`/api/contracts/${contractorPacket.data.contract.id}/company-sign`, { method: "POST", body: companySign });
  const laterContractorJob = (await admin(`/api/jobs/${contractorLater.id}`)).data.job;
  assert(!laterContractorJob.contractWarning, "a contractor yearly contract covers a later job in the repeat");
  const firstContractorJob = (await admin(`/api/jobs/${contractorJob.id}`)).data.job;
  assert(!firstContractorJob.contractWarning, "a contractor yearly contract covers the first job in the repeat");

  const homeRepeat = await admin("/api/customers", { method: "POST", body: { name: "Sample Repeat Homeowner", customerKind: "homeowner" } });
  const homeJob = (await admin("/api/jobs", { method: "POST", body: {
    customerId: homeRepeat.data.customer.id,
    customerName: "Sample Repeat Homeowner",
    address: "30 Repeat Home St, Puyallup, WA",
    jobType: "dropoff",
    sizeId,
    scheduledDate: today,
    repeatFreq: "weekly",
  } })).data.job;
  assert(homeJob.seriesId, "homeowner repeat creates a series");
  const homeLater = laterJob(homeJob.seriesId);
  assert(homeLater, "homeowner repeat has a later job");
  const unsignedLaterHome = (await admin(`/api/jobs/${homeLater.id}`)).data.job;
  assert(unsignedLaterHome.contractWarning === "No current contract", "an unsigned homeowner repeat warns on a later job");
  const homeRepeatPacket = await admin("/api/contracts", { method: "POST", body: { customerId: homeRepeat.data.customer.id, jobId: homeJob.id, customerKind: "homeowner" } });
  const laterReady = await admin("/api/contracts", { method: "POST", body: { customerId: homeRepeat.data.customer.id, jobId: homeLater.id, customerKind: "homeowner" } });
  assert(laterReady.data.contract.id === homeRepeatPacket.data.contract.id, "getting a later repeat job ready reuses the same homeowner contract");
  await admin(`/api/contracts/${homeRepeatPacket.data.contract.id}/customer-sign`, { method: "POST", body: { ...customerSign, title: "" } });
  await admin(`/api/contracts/${homeRepeatPacket.data.contract.id}/company-sign`, { method: "POST", body: companySign });
  const homeLaterJob = (await admin(`/api/jobs/${homeLater.id}`)).data.job;
  assert(!homeLaterJob.contractWarning, "one homeowner contract covers the whole repeat");
  const homeBoard = await admin("/api/contracts/status?filter=all&q=Sample%20Repeat%20Homeowner");
  assert(homeBoard.data.rows.filter((r) => r.customerId === homeRepeat.data.customer.id).length === 1, "a homeowner repeat shows once, not once a week");
  assert(homeBoard.data.rows.find((r) => r.customerId === homeRepeat.data.customer.id).current, "the repeat shows as covered");
  const reusedSigned = await admin("/api/contracts", { method: "POST", body: { customerId: homeRepeat.data.customer.id, jobId: homeLater.id, customerKind: "homeowner" } });
  assert(reusedSigned.data.contract.id === homeRepeatPacket.data.contract.id && reusedSigned.data.reused, "a signed homeowner repeat does not start a second contract");

  const pausedHome = await admin("/api/customers", { method: "POST", body: { name: "Sample Paused Homeowner", customerKind: "homeowner" } });
  const pausedHomeJob = (await admin("/api/jobs", { method: "POST", body: {
    customerId: pausedHome.data.customer.id,
    customerName: "Sample Paused Homeowner",
    address: "35 Pause Home St, Puyallup, WA",
    jobType: "dropoff",
    sizeId,
    scheduledDate: today,
    repeatFreq: "weekly",
  } })).data.job;
  const pausedHomeLater = laterJob(pausedHomeJob.seriesId);
  assert(pausedHomeLater, "paused homeowner repeat has a later job");
  await admin(`/api/job-series/${pausedHomeJob.seriesId}/pause`, { method: "POST", body: {} });
  const pausedHomeBoard = await admin("/api/contracts/status?filter=attention&q=Sample%20Paused%20Homeowner");
  assert(!pausedHomeBoard.data.rows.some((r) => r.customerId === pausedHome.data.customer.id), "a paused homeowner repeat does not show as needing a contract");
  const pausedHomeLaterJob = (await admin(`/api/jobs/${pausedHomeLater.id}`)).data.job;
  assert(!pausedHomeLaterJob.contractWarning, "a paused homeowner repeat job does not warn that a contract is missing");

  const pausedContractor = await admin("/api/customers", { method: "POST", body: { name: "Sample Paused Contractor", customerKind: "contractor" } });
  const pausedContractorJob = (await admin("/api/jobs", { method: "POST", body: {
    customerId: pausedContractor.data.customer.id,
    customerName: "Sample Paused Contractor",
    address: "36 Pause Contractor St, Puyallup, WA",
    jobType: "dropoff",
    sizeId,
    scheduledDate: today,
    repeatFreq: "weekly",
  } })).data.job;
  await admin(`/api/job-series/${pausedContractorJob.seriesId}/pause`, { method: "POST", body: {} });
  const pausedContractorBoard = await admin("/api/contracts/status?filter=attention&q=Sample%20Paused%20Contractor");
  assert(!pausedContractorBoard.data.rows.some((r) => r.customerId === pausedContractor.data.customer.id), "a paused contractor repeat does not show as needing a contract");
  const pausedContractorLater = laterJob(pausedContractorJob.seriesId);
  assert(pausedContractorLater, "paused contractor repeat has a later job");
  assert(!(await admin(`/api/jobs/${pausedContractorLater.id}`)).data.job.contractWarning, "a paused contractor repeat job does not warn that a contract is missing");

  const cancelCust = await admin("/api/customers", { method: "POST", body: { name: "Sample Canceled Job", customerKind: "homeowner" } });
  const cancelJob = (await admin("/api/jobs", { method: "POST", body: {
    customerId: cancelCust.data.customer.id,
    customerName: "Sample Canceled Job",
    address: "40 Cancel St, Puyallup, WA",
    jobType: "dropoff",
    sizeId,
    scheduledDate: today,
  } })).data.job;
  await admin(`/api/jobs/${cancelJob.id}/cancel`, { method: "POST", body: { reason: "customer called" } });
  const cancelBoard = await admin("/api/contracts/status?filter=attention&q=Sample%20Canceled%20Job");
  assert(!cancelBoard.data.rows.some((r) => r.customerId === cancelCust.data.customer.id), "a canceled job does not show as needing a contract");
  const canceled = (await admin(`/api/jobs/${cancelJob.id}`)).data.job;
  assert(!canceled.contractWarning, "a canceled job does not warn that a contract is missing");

  const cancelRepeat = await admin("/api/customers", { method: "POST", body: { name: "Sample Canceled Repeat Job", customerKind: "homeowner" } });
  const cancelRepeatJob = (await admin("/api/jobs", { method: "POST", body: {
    customerId: cancelRepeat.data.customer.id,
    customerName: "Sample Canceled Repeat Job",
    address: "41 Cancel Repeat St, Puyallup, WA",
    jobType: "dropoff",
    sizeId,
    scheduledDate: today,
    repeatFreq: "weekly",
  } })).data.job;
  const cancelRepeatLater = laterJob(cancelRepeatJob.seriesId);
  assert(cancelRepeatLater, "canceled-occurrence repeat has a later job");
  await admin(`/api/jobs/${cancelRepeatLater.id}/cancel`, { method: "POST", body: { reason: "rain", repeatScope: "this" } });
  assert(!(await admin(`/api/jobs/${cancelRepeatLater.id}`)).data.job.contractWarning, "a canceled job in a repeat does not warn that a contract is missing");
  const stillOpen = (await admin(`/api/jobs/${cancelRepeatJob.id}`)).data.job;
  assert(stillOpen.contractWarning === "No current contract", "the remaining live job in that repeat still needs a contract");

  // Backup includes new files
  const backup = await admin("/api/admin/backup", { buffer: true });
  assert(backup.status === 200, "backup downloads");
  const restoreDir = fs.mkdtempSync(path.join(os.tmpdir(), "haul-contracts-restore-"));
  fs.writeFileSync(path.join(restoreDir, "b.tar.gz"), backup.buf);
  const untar = spawnSync("tar", ["-xzf", "b.tar.gz"], { cwd: restoreDir, encoding: "utf8" });
  assert(untar.status === 0, "backup extracts");
  const uploads = fs.readdirSync(path.join(restoreDir, "uploads"));
  assert(uploads.some((n) => n.startsWith("contract-") && n.endsWith(".pdf")), "backup includes signed contract PDFs");
  assert(uploads.some((n) => n.startsWith("cdoc-")), "backup includes customer paperwork files");
  const restoredDb = new DatabaseSync(path.join(restoreDir, "haul.db"), { readOnly: true });
  assert(restoredDb.prepare("SELECT COUNT(*) AS n FROM contracts WHERE status = 'signed'").get().n >= 2, "backup keeps signed contracts");
  restoredDb.close();
  const target = fs.mkdtempSync(path.join(os.tmpdir(), "haul-contracts-target-"));
  const cli = spawnSync(process.execPath, ["scripts/restore-backup.mjs", path.join(restoreDir, "b.tar.gz"), `--data-dir=${target}`], { cwd: root, encoding: "utf8" });
  assert(cli.status === 0, `restore script: ${cli.stderr}${cli.stdout}`);
  assert(fs.readdirSync(path.join(target, "uploads")).some((n) => n.startsWith("cdoc-")), "restore brings paperwork files back");

  boot.child.kill();
  console.log(`contracts-check: ${passed} passed`);
} catch (err) {
  console.error(err);
  process.exit(1);
}
