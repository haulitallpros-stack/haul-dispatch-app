// Checks for LEED paperwork: office-only access, scan matching, upload/list/file/delete, report inclusion, and validation.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "haul-leeddocs-"));
const child = spawn(process.execPath, ["server/index.js"], {
  cwd: root,
  env: { ...process.env, DATA_DIR: dir, PORT: "0", GEOCODE_DISABLED: "1", ROUTING_DISABLED: "1", NODE_ENV: "test", SEED_SAMPLE_DATA: "1" },
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
child.stdout.on("data", (b) => { logs += b; });
child.stderr.on("data", (b) => { logs += b; });
const port = await new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error("server did not start\n" + logs)), 15000);
  child.stdout.on("data", () => { const m = logs.match(/LISTENING (\d+)/); if (m) { clearTimeout(t); resolve(m[1]); } });
  child.on("exit", (c) => reject(new Error("server exited " + c + "\n" + logs)));
});
const base = `http://127.0.0.1:${port}`;
function client() {
  let cookie = "";
  return async (pathname, opts = {}) => {
    const res = await fetch(base + pathname, {
      method: opts.method || "GET",
      headers: { ...(opts.body ? { "Content-Type": "application/json" } : {}), ...(cookie ? { Cookie: cookie } : {}) },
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

function makePdf(lines) {
  const esc = (s) => s.replace(/[\\()]/g, (c) => `\\${c}`);
  const stream = `BT /F1 14 Tf 72 720 Td ${lines.map((l, i) => `${i ? "0 -22 Td " : ""}(${esc(l)}) Tj`).join(" ")} ET`;
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(Buffer.byteLength(out)); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
const dataUrl = (mime, buf) => `data:${mime};base64,${buf.toString("base64")}`;
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

try {
  const anon = client();
  const driver = client();
  const admin = client();
  await driver("/api/auth/login", { method: "POST", body: { driverId: "driver-maria", pin: "1234" } });
  const login = await admin("/api/auth/login", { method: "POST", body: { username: "admin", password: process.env.ADMIN_PASSWORD || "dispatch" } });
  assert(login.status === 200, "office login");

  // Auth
  const routes = [
    ["GET", "/api/leed/documents"], ["POST", "/api/leed/documents/scan"], ["POST", "/api/leed/documents"],
    ["GET", "/api/leed/documents/leeddoc-sample-plan/file"], ["DELETE", "/api/leed/documents/leeddoc-sample-plan"],
  ];
  for (const [method, ep] of routes) {
    assert((await anon(ep, { method, body: method === "POST" ? {} : undefined })).status === 401, `anon ${method} ${ep} -> 401`);
    assert((await driver(ep, { method, body: method === "POST" ? {} : undefined })).status === 403, `driver ${method} ${ep} -> 403`);
  }

  // Sample docs seeded in sample mode
  const list0 = await admin("/api/leed/documents");
  assert(list0.status === 200 && list0.data.documents.length === 2, "sample LEED paperwork seeded (2 docs)");
  const siteId = list0.data.documents[0].siteId;
  assert(list0.data.documents[0].projectNumber === "USGBC-10042819" && list0.data.documents[0].projectName === "Capitol Hill LEED Remodel", "list includes project name and number");

  // Scan matching
  const pdf = makePdf(["Construction Waste Management Plan", "Project: Capitol Hill LEED Remodel", "LEED Project #: USGBC-10042819", "Date: 11/15/2026"]);
  const scan = await admin("/api/leed/documents/scan", { method: "POST", body: { file: dataUrl("application/pdf", pdf), name: "plan.pdf" } });
  assert(scan.status === 200, "scan PDF -> 200");
  assert(/USGBC-10042819/.test(scan.data.extractedText), "PDF text extracted");
  assert(scan.data.suggestedSiteId === siteId, "scan matches LEED project by number/name");
  assert(/Matched from scan/.test(scan.data.suggestedReason), "scan gives match reason: " + scan.data.suggestedReason);
  assert(scan.data.suggestedDocType === "waste_plan", "scan suggests waste plan type");
  assert(scan.data.suggestedDate === "2026-11-15", "scan suggests date: " + scan.data.suggestedDate);
  const none = await admin("/api/leed/documents/scan", { method: "POST", body: { file: dataUrl("application/pdf", makePdf(["Random memo", "Nothing about any project"])), name: "memo.pdf" } });
  assert(none.status === 200 && none.data.suggestedSiteId === null, "scan with no match returns empty suggestion");
  const img = await admin("/api/leed/documents/scan", { method: "POST", body: { file: dataUrl("image/png", png), name: "photo.png" } });
  assert(img.status === 200 && "suggestedSiteId" in img.data, "image scan never fails");
  const byName = await admin("/api/leed/documents/scan", { method: "POST", body: { file: dataUrl("image/png", png), name: "USGBC-10042819 diversion summary.png" } });
  assert(byName.data.suggestedSiteId === siteId, "filename project number can match when image text is blank");

  // Upload PDF + image
  const upPdf = await admin("/api/leed/documents", { method: "POST", body: { file: dataUrl("application/pdf", pdf), name: "plan.pdf", siteId, title: "Waste Plan Rev B", docType: "waste_plan", docDate: "2026-11-15", notes: "From GC", extractedText: scan.data.extractedText } });
  assert(upPdf.status === 201 && upPdf.data.document.siteId === siteId, "upload PDF linked to LEED project");
  const upImg = await admin("/api/leed/documents", { method: "POST", body: { file: dataUrl("image/png", png), name: "receipt.png", siteId, docType: "ticket_receipt" } });
  assert(upImg.status === 201 && upImg.data.document.mime === "image/png" && upImg.data.document.title === "receipt", "upload image; title defaults from filename");

  const filtered = await admin(`/api/leed/documents?siteId=${encodeURIComponent(siteId)}`);
  assert(filtered.data.documents.length === 4, "list filtered by siteId includes uploads (4)");
  const other = await admin("/api/leed/documents?siteId=site-none");
  assert(other.data.documents.length === 0, "siteId filter excludes other sites");

  const file = await admin(`/api/leed/documents/${upPdf.data.document.id}/file`, { buffer: true });
  assert(file.status === 200 && file.headers.get("content-type") === "application/pdf" && file.buf.subarray(0, 4).toString() === "%PDF", "PDF file served inline with application/pdf");
  assert(/inline/.test(file.headers.get("content-disposition") || "") && file.headers.get("x-content-type-options") === "nosniff", "file has inline disposition and nosniff");
  const imgFile = await admin(`/api/leed/documents/${upImg.data.document.id}/file`, { buffer: true });
  assert(imgFile.status === 200 && imgFile.headers.get("content-type") === "image/png", "image file served with image/png");

  const report = await admin(`/api/reports/leed?siteId=${encodeURIComponent(siteId)}`);
  assert(report.data.report.documents?.some((d) => d.title === "Waste Plan Rev B"), "paperwork appears in /api/reports/leed");
  const all = await admin("/api/reports/leed");
  assert(all.data.report.documents?.length === 4, "all-projects report lists LEED paperwork");
  const pdfOut = await admin(`/api/reports/leed.pdf?siteId=${encodeURIComponent(siteId)}`, { buffer: true });
  const tmpPdf = path.join(dir, "report.pdf");
  fs.writeFileSync(tmpPdf, pdfOut.buf);
  let pdfText = "";
  try {
    const { execFileSync } = await import("node:child_process");
    pdfText = execFileSync("pdftotext", [tmpPdf, "-"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    // Render and this environment have no pdftotext; use the same scan path the app uses.
    const scanned = await admin("/api/leed/documents/scan", { method: "POST", body: { file: dataUrl("application/pdf", pdfOut.buf), name: "leed-report.pdf" } });
    pdfText = scanned.data?.extractedText || "";
  }
  assert(/Supporting LEED Paperwork/.test(pdfText) && /Waste Plan Rev B/.test(pdfText), "LEED PDF export lists Supporting LEED Paperwork");

  // Validation
  assert((await admin("/api/leed/documents", { method: "POST", body: { file: dataUrl("application/pdf", pdf) } })).status === 400, "missing siteId -> 400");
  assert((await admin("/api/leed/documents", { method: "POST", body: { file: dataUrl("application/pdf", pdf), siteId: "nope" } })).status === 400, "unknown siteId -> 400");
  assert((await admin("/api/leed/documents", { method: "POST", body: { file: dataUrl("text/plain", Buffer.from("hi")), siteId } })).status === 400, "bad MIME -> 400");
  assert((await admin("/api/leed/documents/scan", { method: "POST", body: { file: dataUrl("application/zip", Buffer.from("hi")) } })).status === 400, "scan bad MIME -> 400");

  // Delete removes row and file
  const stored = fs.readdirSync(path.join(dir, "uploads")).filter((f) => f.startsWith("leed-doc-"));
  assert(stored.length === 2, "uploaded files stored in uploads/");
  const del = await admin(`/api/leed/documents/${upPdf.data.document.id}`, { method: "DELETE" });
  assert(del.status === 200, "delete -> 200");
  assert((await admin(`/api/leed/documents/${upPdf.data.document.id}/file`, { buffer: true })).status === 404, "deleted file route -> 404");
  assert(fs.readdirSync(path.join(dir, "uploads")).filter((f) => f.startsWith("leed-doc-")).length === 1, "deleted file removed from disk");
  assert((await admin("/api/leed/documents/missing", { method: "DELETE" })).status === 404, "delete missing -> 404");

  console.log(`leed-docs-check: ${passed} checks passed`);
} catch (err) {
  console.error(err.message);
  console.error(logs.slice(-2000));
  process.exitCode = 1;
} finally {
  child.kill();
  fs.rmSync(dir, { recursive: true, force: true });
}
