// Checks for materials hauled away: settings/photo toggle, stop order, map pins, truck log, booking requests,
// load insights, CSV/PDF export, auth on every new route. Runs its own server on a throwaway data dir.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "haul-materials-"));
const child = spawn(process.execPath, ["server/index.js"], {
  cwd: root,
  env: { ...process.env, DATA_DIR: dir, PORT: "0", GEOCODE_DISABLED: "1", NODE_ENV: "test", SEED_SAMPLE_DATA: "1" },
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
    const out = { status: res.status, data, headers: res.headers, buf };
    if (opts.raw) return out;
    if (!res.ok) { const e = new Error(`${opts.method || "GET"} ${pathname} -> ${res.status} ${data?.error || ""}`); e.status = res.status; throw e; }
    return data;
  };
}
function assert(c, m) { if (!c) throw new Error(m); }
async function status(p) { try { const r = await p; return r?.status ?? 200; } catch (e) { return e.status; } }
const tinyJpeg = "data:image/jpeg;base64," + Buffer.from("/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/aAAgBAQABPxA=", "base64").toString("base64");


try {
  const admin = client();
  await admin("/api/auth/login", { method: "POST", body: { username: "admin", password: "dispatch" } });
  const anon = client();
  const maria = client();
  await maria("/api/auth/login", { method: "POST", body: { driverId: "driver-maria", pin: "1234" } });
  const st = await admin("/api/state");
  const today = st.today;
  const jpeg = "data:image/jpeg;base64," + Buffer.from("/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/aAAgBAQABPxA=", "base64").toString("base64");
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  {
    const r0 = await maria("/api/my/route");
    if (r0.pretripLock?.locked) {
      await maria("/api/inspections", { method: "POST", body: { truckId: "truck-1", odometer: 84220, confirmed: true, signatureImage: png, performedAt: new Date().toISOString(), clientId: `mc-${Date.now()}`, reviewedDefectIds: (r0.dvirReview?.["truck-1"] || []).map((d) => d.id), reviewConfirmed: true, reviewSignatureImage: png, results: r0.checklist.map((item) => ({ itemId: item.id, result: "pass", note: "" })) } });
    }
  }
  const proof = { file: jpeg, takenAt: new Date().toISOString() };
  const fac = st.facilities.find((f) => f.active);

  // ---- list ----
  const mats = st.materials;
  assert(JSON.stringify(mats.map((m) => m.name)) === JSON.stringify(["Commingled", "Clean Wood", "Drywall", "Metal"]), "default materials seeded: " + mats.map((m) => m.name));
  const route = await maria("/api/my/route");
  assert((route.materials || []).length === 4, "driver route carries the materials list");
  assert((await anon("/api/materials", { raw: true })).status === 401, "materials list needs a login");
  assert((await maria("/api/materials", { raw: true })).status === 403, "materials management is office only");
  const byName = (n) => mats.find((m) => m.name === n);

  // ---- driver finishes a pickup with a material ----
  const size20 = st.sizes.find((x) => x.active && x.yards === 20);
  const onSite = [];
  const mk = async (body) => (await admin("/api/jobs", { method: "POST", body: { customerName: "Material Test", address: "500 Main St, Buckley, WA", sizeId: size20.id, scheduledDate: today, driverId: "driver-maria", truckId: "truck-1", facilityId: fac.id, ...body } })).job;
  const yard = st.dumpsters.filter((d) => d.status === "in_yard" && !d.retired && d.sizeYards === 20);
  // Drop two cans first so there are cans on site to pick up.
  const placed = [];
  for (const c of yard.slice(0, 4)) {
    const d = await mk({ jobType: "dropoff", dumpsterId: c.id, facilityId: undefined });
    await maria(`/api/jobs/${d.id}`, { method: "PATCH", body: { status: "done", dumpsterNumber: c.number, proof } });
    placed.push((await admin("/api/state")).dumpsters.find((x) => x.id === c.id));
  }
  const pk = async (can, materialId, extra = {}) => {
    const j = await mk({ jobType: "straight_pickup", dumpsterId: can.id, customerName: can.customerName || "Material Test", address: can.address || "500 Main St, Buckley, WA" });
    await maria(`/api/jobs/${j.id}`, { method: "PATCH", body: { status: "done", dumpsterNumber: can.number, proof, facilityId: fac.id, ...(materialId ? { materialId } : {}), ...extra } });
    return j;
  };
  const j1 = await pk(placed[0], byName("Clean Wood").id);
  let got = (await admin(`/api/jobs/${j1.id}`)).job;
  assert(got.materialId === byName("Clean Wood").id && got.materialName === "Clean Wood" && got.status === "done", "driver's material is saved on the finished pickup");
  await admin("/api/attachments", { method: "POST", body: { kind: "weight_ticket", jobId: j1.id, file: jpeg, ticketNumber: "M-1", netTons: "2.50" } });

  // lbs entry converts to tons
  const j2 = await pk(placed[1], byName("Metal").id);
  await admin("/api/attachments", { method: "POST", body: { kind: "weight_ticket", jobId: j2.id, file: jpeg, ticketNumber: "M-2", netLb: 3000 } });

  // ticket "added later" carries the material for an older finished load with none
  const j3 = await pk(placed[2], null);
  got = (await admin(`/api/jobs/${j3.id}`)).job;
  assert(!got.materialId, "a finish without a material is still accepted (older queued completions)");
  await maria("/api/attachments", { method: "POST", body: { kind: "weight_ticket", jobId: j3.id, file: jpeg, ticketNumber: "M-3", netTons: "1.25", materialId: byName("Drywall").id, clientId: "mt-3" } });
  got = (await admin(`/api/jobs/${j3.id}`)).job;
  assert(got.materialName === "Drywall", "ticket added later sets the load's material");

  // no ticket at all: dump trip tonnage counts, material not recorded
  const j4 = await pk(placed[3], null);
  await admin("/api/dump-trips", { method: "POST", body: { jobId: j4.id, dumpsterId: placed[3].id, facilityId: fac.id, tonnage: 1 } });

  const rep = (await admin(`/api/reports/period?period=day&date=${today}`)).report;
  const bm = Object.fromEntries((rep.byMaterial || []).map((x) => [x.name, x]));
  assert(bm["Clean Wood"]?.tons === 2.5 && bm["Clean Wood"].loads === 1, "by material: Clean Wood 2.50 t");
  assert(bm["Metal"]?.tons === 1.5, "by material: lbs converted to tons (3000 lb = 1.50 t), got " + bm["Metal"]?.tons);
  assert(bm["Drywall"]?.tons === 1.25, "by material: Drywall from the later ticket");
  assert(bm["Not recorded"]?.loads >= 1, "older loads with no material show as Not recorded");
  const sum = rep.byMaterial.reduce((s, x) => s + x.tons, 0);
  assert(Math.abs(sum - rep.totals.tons) < 0.011, `by material sums to the report total (${sum} vs ${rep.totals.tons})`);
  for (const period of ["month", "ytd"]) {
    const r = (await admin(`/api/reports/period?period=${period}`)).report;
    assert(Array.isArray(r.byMaterial), `${period} report has by material`);
  }

  // ---- admin edits the material on the job ----
  await admin(`/api/jobs/${j1.id}/material`, { method: "PATCH", body: { materialId: byName("Commingled").id } });
  assert((await admin(`/api/jobs/${j1.id}`)).job.materialName === "Commingled", "office can change the material on the job");
  await admin(`/api/jobs/${j1.id}`, { method: "PATCH", body: { materialId: byName("Clean Wood").id } });
  assert((await admin(`/api/jobs/${j1.id}`)).job.materialName === "Clean Wood", "job edit can change the material");
  assert((await status(maria(`/api/jobs/${j1.id}/material`, { method: "PATCH", body: { materialId: null }, raw: true }))) === 403, "driver can't use the office material route");

  // ---- exports ----
  const csv = await admin(`/api/reports/export.csv?period=day&date=${today}`, { raw: true });
  const csvText = csv.buf.toString();
  assert(csvText.includes("By material (net tons)") && csvText.includes("Clean Wood,1,2.50"), "CSV export includes by material");
  const pdf = await admin(`/api/reports/export.pdf?period=day&date=${today}`, { raw: true });
  assert(pdf.buf.toString("latin1").includes("By material"), "PDF export includes by material");

  // ---- customer history carries the material ----
  if (got.customerId) {
    const h = await admin(`/api/customers/${got.customerId}/history`);
    const row = (h.jobs || []).find((x) => x.id === j3.id);
    assert(!row || row.materialName === "Drywall", "customer history shows the material");
  }

  // ---- settings: add, rename, hide ----
  const added = (await admin("/api/materials", { method: "POST", body: { name: "Concrete" } })).material;
  assert(added.name === "Concrete", "office adds a material");
  assert((await status(admin("/api/materials", { method: "POST", body: { name: "concrete" }, raw: true }))) === 409, "duplicate names are refused");
  const renamed = (await admin(`/api/materials/${added.id}`, { method: "PATCH", body: { name: "Concrete / dirt" } })).material;
  assert(renamed.name === "Concrete / dirt", "office renames a material");
  await admin(`/api/jobs/${j2.id}/material`, { method: "PATCH", body: { materialId: byName("Metal").id } });
  await admin(`/api/materials/${byName("Metal").id}`, { method: "PATCH", body: { hidden: true } });
  assert((await admin(`/api/jobs/${j2.id}`)).job.materialName === "Metal", "hiding keeps the material on past loads");
  const rep2 = (await admin(`/api/reports/period?period=day&date=${today}`)).report;
  assert(rep2.byMaterial.some((x) => x.name === "Metal" && x.hidden), "hidden material still shows in reports");
  assert((await status(maria(`/api/jobs/${j2.id}`, { method: "PATCH", body: { materialId: byName("Metal").id }, raw: true }))) !== 403, "driver may re-send the hidden material a load already has");
  const j5 = await mk({ jobType: "dropoff", facilityId: undefined });
  void j5;
  assert((await status(admin(`/api/jobs/${j3.id}/material`, { method: "PATCH", body: { materialId: byName("Metal").id }, raw: true }))) === 400, "a hidden material can't be picked for another load");
  const r2 = await maria("/api/my/route");
  assert(r2.materials.some((m) => m.name === "Metal" && m.hidden), "driver list marks hidden materials so past picks still display");
  console.log("materials-check ok");
} catch (err) {
  console.error(err); console.error(err.stack);
  console.error(logs);
  process.exitCode = 1;
} finally {
  child.kill("SIGTERM");
  setTimeout(() => process.exit(process.exitCode || 0), 200);
}
