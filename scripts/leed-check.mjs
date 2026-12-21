// Checks for LEED facility diversion rates, certificates, job site LEED tagging, LEED report math, CSV/PDF exports, auth, and safe DB migration.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "haul-leed-"));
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
    const type = res.headers.get("content-type") || "";
    const buf = Buffer.from(await res.arrayBuffer());
    const data = type.includes("json") && buf.length ? JSON.parse(buf.toString()) : { raw: buf };
    if (opts.raw) return { status: res.status, data, buf, type };
    if (!res.ok) { const e = new Error(`${opts.method || "GET"} ${pathname} -> ${res.status} ${data?.error || ""}`); e.status = res.status; throw e; }
    return data;
  };
}
function assert(c, m) { if (!c) throw new Error(m); }

try {
  const anon = client();
  const driver = client();
  const admin = client();
  await driver("/api/auth/login", { method: "POST", body: { driverId: "driver-maria", pin: "1234" } });
  await admin("/api/auth/login", { method: "POST", body: { username: "admin", password: process.env.ADMIN_PASSWORD || "dispatch" } });

  // 1. Auth checks: unauthenticated -> 401, regular driver -> 403
  for (const ep of ["/api/reports/leed", "/api/reports/leed.csv", "/api/reports/leed.pdf", "/api/facilities/fac-north/certificate"]) {
    assert((await anon(ep, { raw: true })).status === 401, `anon ${ep} -> 401`);
    assert((await driver(ep, { raw: true })).status === 403, `driver ${ep} -> 403`);
  }
  assert((await anon("/api/facilities/fac-north/certificate", { method: "POST", body: {}, raw: true })).status === 401, "anon cert POST -> 401");
  assert((await driver("/api/facilities/fac-north/certificate", { method: "POST", body: {}, raw: true })).status === 403, "driver cert POST -> 403");

  // 2. Facilities: LEED fields + per-material diversion % + certificate upload/download/delete
  const st0 = await admin("/api/state");
  const commingled = st0.materials.find((m) => m.name === "Commingled");
  const wood = st0.materials.find((m) => m.name === "Clean Wood");
  assert(commingled && wood, "materials exist");

  const { facility: facLf } = await admin("/api/facilities", {
    method: "POST",
    body: {
      name: "Test Landfill", address: "100 LF Rd, Tacoma, WA", lat: 47.2, lng: -122.4,
      leedCertified: false, facilityType: "landfill", defaultDiversionPct: 0, certNumber: "WA-LF-01",
      materialRates: { [wood.id]: { diversionPct: 100 } },
    },
  });
  assert(facLf.facilityType === "landfill" && facLf.defaultDiversionPct === 0 && facLf.materialRates[wood.id]?.diversionPct === 100, "saves landfill + clean wood 100% diversion override");

  const { facility: facMrf } = await admin("/api/facilities", {
    method: "POST",
    body: {
      name: "Test C&D MRF", address: "200 MRF Ave, Puyallup, WA", lat: 47.19, lng: -122.29,
      leedCertified: true, facilityType: "mrf", defaultDiversionPct: 75, certNumber: "RCI-7788", certExpires: "2028-06-30",
    },
  });
  assert(facMrf.leedCertified === true && facMrf.defaultDiversionPct === 75 && facMrf.certNumber === "RCI-7788", "saves MRF LEED fields");

  const { facility: facUnrated } = await admin("/api/facilities", {
    method: "POST",
    body: { name: "Unrated Dump", address: "300 Unrated Way, Auburn, WA", lat: 47.3, lng: -122.2 },
  });
  assert(facUnrated.defaultDiversionPct === null, "unrated facility diversion stays null");

  // Upload, download, and delete a tiny valid PDF certificate
  const tinyPdf = "data:application/pdf;base64," + Buffer.from("%PDF-1.4\n1 0 obj <<>> endobj\n%%EOF\n").toString("base64");
  const { facility: facWithCert } = await admin(`/api/facilities/${facMrf.id}/certificate`, { method: "POST", body: { file: tinyPdf, name: "rci-cert-2026.pdf" } });
  assert(facWithCert.hasCertificate === true && facWithCert.certName === "rci-cert-2026.pdf", "certificate uploaded");
  const dl = await admin(`/api/facilities/${facMrf.id}/certificate`, { raw: true });
  assert(dl.status === 200 && dl.type.includes("application/pdf") && dl.buf.toString("latin1").startsWith("%PDF-"), "certificate downloads cleanly");
  const { facility: facNoCert } = await admin(`/api/facilities/${facMrf.id}/certificate`, { method: "DELETE" });
  assert(facNoCert.hasCertificate === false, "certificate deleted");
  assert((await admin(`/api/facilities/${facMrf.id}/certificate`, { raw: true })).status === 404, "deleted certificate returns 404");
  // Re-upload so PDF report shows "On file"
  await admin(`/api/facilities/${facMrf.id}/certificate`, { method: "POST", body: { file: tinyPdf, name: "rci-cert-2026.pdf" } });

  // 3. Customer & LEED job site tagging
  const { customer: cust } = await admin("/api/customers", {
    method: "POST",
    body: { name: "Apex GC", company: "Apex Builders" },
  });
  const { site } = await admin(`/api/customers/${cust.id}/sites`, {
    method: "POST",
    body: {
      label: "Civic Library Reno",
      address: "500 Civic Way, Puyallup, WA",
      leedProject: true,
      leedProjectName: "Puyallup Civic Library LEED Gold",
      leedProjectNumber: "USGBC-998877",
      leedTargetPct: 75,
    },
  });
  assert(site.leedProject === true && site.leedProjectNumber === "USGBC-998877" && site.leedTargetPct === 75, "saves LEED site fields");

  // 4. Create 3 jobs + dump trips for exact math check:
  //    Load 1: 2.00t Commingled -> Landfill (0%) => 0.00t div, 2.00t LF
  //    Load 2: 4.00t Commingled -> MRF (75%)     => 3.00t div, 1.00t LF
  //    Load 3: 2.00t Clean Wood -> Landfill (100% wood override!) => 2.00t div, 0.00t LF
  //    Total: 8.00t, Diverted: 5.00t, Landfilled: 3.00t => 62.5%
  const day = st0.today;
  const mkJob = async (materialId, facilityId) => {
    const { job } = await admin("/api/jobs", {
      method: "POST",
      body: {
        customerId: cust.id, customerName: cust.name, siteId: site.id, siteLabel: site.label, address: site.address,
        jobType: "straight_pickup", sizeId: "size-20", scheduledDate: day, facilityId,
      },
    });
    await admin(`/api/jobs/${job.id}/material`, { method: "PATCH", body: { materialId } });
    return job;
  };
  const j1 = await mkJob(commingled.id, facLf.id);
  const j2 = await mkJob(commingled.id, facMrf.id);
  const j3 = await mkJob(wood.id, facLf.id);

  await admin("/api/dump-trips", { method: "POST", body: { tripDate: day, facilityId: facLf.id, jobId: j1.id, tonnage: 2.0, materialId: commingled.id } });
  await admin("/api/dump-trips", { method: "POST", body: { tripDate: day, facilityId: facMrf.id, jobId: j2.id, tonnage: 4.0, materialId: commingled.id } });
  await admin("/api/dump-trips", { method: "POST", body: { tripDate: day, facilityId: facLf.id, jobId: j3.id, tonnage: 2.0, materialId: wood.id } });

  const rep = (await admin(`/api/reports/leed?siteId=${site.id}&period=all`)).report;
  assert(rep.summary.loads === 3, `expected 3 loads (got ${rep.summary.loads})`);
  assert(rep.summary.totalTons === 8, `totalTons 8 (got ${rep.summary.totalTons})`);
  assert(rep.summary.divertedTons === 5, `divertedTons 5 (got ${rep.summary.divertedTons})`);
  assert(rep.summary.landfilledTons === 3, `landfilledTons 3 (got ${rep.summary.landfilledTons})`);
  assert(rep.summary.diversionPct === 62.5, `diversionPct 62.5 (got ${rep.summary.diversionPct})`);
  assert(rep.summary.targetPct === 75 && rep.summary.targetMet === false, "62.5% < 75% target -> targetMet false");

  // Update target to 60% -> targetMet true
  await admin(`/api/sites/${site.id}`, { method: "PATCH", body: { leedTargetPct: 60 } });
  const rep2 = (await admin(`/api/reports/leed?siteId=${site.id}&period=all`)).report;
  assert(rep2.summary.targetMet === true, "62.5% >= 60% target -> targetMet true");

  // Unrated facility load flags rateMissing
  const j4 = await mkJob(commingled.id, facUnrated.id);
  await admin("/api/dump-trips", { method: "POST", body: { tripDate: day, facilityId: facUnrated.id, jobId: j4.id, tonnage: 2.0, materialId: commingled.id } });
  const rep3 = (await admin(`/api/reports/leed?siteId=${site.id}&period=all`)).report;
  assert(rep3.summary.unratedLoads === 1 && rep3.summary.totalTons === 10 && rep3.summary.divertedTons === 5 && rep3.summary.diversionPct === 50, "unrated facility flagged and counted as 0% diverted");

  // 5. CSV & PDF exports (no billing, valid PDF, Puyallup city only)
  const csvRes = await admin(`/api/reports/leed.csv?siteId=${site.id}&period=all`, { raw: true });
  const csvText = csvRes.buf.toString("utf8");
  assert(csvRes.status === 200 && csvText.includes("LEED Construction & Demolition Waste Management Report"), "CSV header present");
  assert(csvText.includes("USGBC-998877") && csvText.includes("50.0%") && !csvText.includes("$"), "CSV has project #, diversion %, and zero dollar billing");

  const pdfRes = await admin(`/api/reports/leed.pdf?siteId=${site.id}&period=all`, { raw: true });
  const pdfText = pdfRes.buf.toString("latin1");
  assert(pdfRes.status === 200 && pdfText.startsWith("%PDF-") && pdfRes.buf.length > 1000, "valid non-empty PDF");
  assert(pdfText.includes("Haul It All Pros - Puyallup, WA") && pdfText.includes("USGBC-998877") && !pdfText.includes("$"), "PDF has Puyallup city-only header, project #, and zero dollar billing");

  // 6. Safe DB migration on an existing live-like database (no LEED columns, no sample facilities)
  const migDir = fs.mkdtempSync(path.join(os.tmpdir(), "haul-leed-mig-"));
  const legacy = new DatabaseSync(path.join(migDir, "haul.db"));
  legacy.exec(`
    CREATE TABLE trucks (id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'available', notes TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1, sample INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL);
    CREATE TABLE facilities (id TEXT PRIMARY KEY, name TEXT NOT NULL, address TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '', hours TEXT NOT NULL DEFAULT '', materials TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '', lat REAL, lng REAL, active INTEGER NOT NULL DEFAULT 1, sample INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL);
    CREATE TABLE customers (id TEXT PRIMARY KEY, name TEXT NOT NULL, company TEXT NOT NULL DEFAULT '', contact TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '', mobile TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', billing_address TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '', sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE customer_sites (id TEXT PRIMARY KEY, customer_id TEXT NOT NULL, label TEXT NOT NULL DEFAULT '', address TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    INSERT INTO trucks VALUES ('t1', 'Unit 1', 'Roll-off', 'available', '', 1, 0, '2026-01-01T00:00:00Z');
    INSERT INTO facilities VALUES ('live-f1', 'Pierce Transfer', '100 Main St, Tacoma, WA', '', '', '', '', 47.25, -122.44, 1, 0, '2026-01-01T00:00:00Z');
    INSERT INTO customers VALUES ('live-c1', 'Live GC', '', '', '', '', '', '', '', 0, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
    INSERT INTO customer_sites VALUES ('live-s1', 'live-c1', 'Main Site', '200 Oak St, Tacoma, WA', '', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
  `);
  legacy.close();
  const migChild = spawn(process.execPath, ["-e", `
    import("./server/db.js").then(async () => {
      const { listFacilities } = await import("./server/store.js");
      const { listCustomers } = await import("./server/customers.js");
      console.log(JSON.stringify({ facs: listFacilities(), custs: listCustomers() }));
    });
  `], {
    cwd: root,
    env: { ...process.env, DATA_DIR: migDir, NODE_ENV: "production", SEED_SAMPLE_DATA: "0", ADMIN_PASSWORD: "live-migration-check-password" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let migOut = "", migErr = "";
  migChild.stdout.on("data", (b) => { migOut += b; });
  migChild.stderr.on("data", (b) => { migErr += b; });
  const migCode = await new Promise((r) => migChild.on("exit", r));
  fs.rmSync(migDir, { recursive: true, force: true });
  assert(migCode === 0, `migration failed: ${migErr}`);
  const mig = JSON.parse(migOut.trim().split("\n").pop());
  assert(mig.facs.length === 1 && mig.facs[0].defaultDiversionPct === null && mig.facs[0].leedCertified === false, "live facility preserved unrated");
  assert(mig.custs[0].sites[0].leedProject === false && mig.custs[0].sites[0].leedTargetPct === null, "live site preserved without LEED tag");

  console.log("leed-check ok");
} finally {
  child.kill();
  fs.rmSync(dir, { recursive: true, force: true });
}
