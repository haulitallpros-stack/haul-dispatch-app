// Checks for the feature batch: settings/photo toggle, stop order, map pins, truck log, booking requests,
// load insights, CSV/PDF export, auth on every new route. Runs its own server on a throwaway data dir.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "haul-features-"));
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
  const tinyPng = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  {
    const r0 = await maria("/api/my/route");
    if (r0.pretripLock?.locked) {
      await maria("/api/inspections", { method: "POST", body: { truckId: "truck-1", odometer: 84220, confirmed: true, signatureImage: tinyPng, performedAt: new Date().toISOString(), clientId: `fc-${Date.now()}`, reviewedDefectIds: (r0.dvirReview?.["truck-1"] || []).map((d) => d.id), reviewConfirmed: true, reviewSignatureImage: tinyPng, results: r0.checklist.map((item) => ({ itemId: item.id, result: "pass", note: "" })) } });
    }
  }

  // ---- auth: nothing new is readable without a login ----
  for (const p of ["/api/settings", "/api/truck-log", "/api/booking-requests", "/api/booking-requests/count", "/api/reports/export.csv", "/api/reports/export.pdf", "/api/my/route/suggest"]) {
    assert((await anon(p, { raw: true })).status === 401, `${p} needs a login`);
  }
  for (const p of ["/api/settings", "/api/truck-log", "/api/booking-requests", "/api/reports/export.csv", "/api/reports/export.pdf"]) {
    assert((await maria(p, { raw: true })).status === 403, `${p} is office only`);
  }

  // ---- settings + photo requirement toggle ----
  let s = (await admin("/api/settings")).settings;
  assert(s.requirePhotos === true, "photos required by default (same as before)");
  assert(s.routeStart && Number.isFinite(s.routeStart.lat), "route start defaults to the main yard");
  const size20 = st.sizes.find((x) => x.active && x.yards === 20);
  const cans = st.dumpsters.filter((d) => d.status === "in_yard" && !d.retired && d.sizeYards === 20);
  const mk = async (body) => (await admin("/api/jobs", { method: "POST", body: { customerName: "Feature Test", address: "100 Main St, Buckley, WA", sizeId: size20.id, scheduledDate: today, driverId: "driver-maria", truckId: "truck-1", jobType: "dropoff", ...body } })).job;
  const j1 = await mk({ dumpsterId: cans[0].id });
  assert((await status(maria(`/api/jobs/${j1.id}`, { method: "PATCH", body: { status: "done", dumpsterNumber: cans[0].number }, raw: true }))) === 400, "required: driver can't finish without a photo");
  await admin("/api/settings", { method: "PATCH", body: { requirePhotos: false } });
  const route = await maria("/api/my/route");
  assert(route.settings?.requirePhotos === false, "driver route tells the app photos are optional");
  const done1 = await maria(`/api/jobs/${j1.id}`, { method: "PATCH", body: { status: "done", dumpsterNumber: cans[0].number } });
  assert(done1.job.status === "done", "optional: driver can finish without a photo");
  await admin("/api/settings", { method: "PATCH", body: { requirePhotos: true } });
  const j2 = await mk({ dumpsterId: cans[1].id });
  assert((await status(maria(`/api/jobs/${j2.id}`, { method: "PATCH", body: { status: "done", dumpsterNumber: cans[1].number } }))) === 400, "turned back on: photo required again");
  const done2 = await maria(`/api/jobs/${j2.id}`, { method: "PATCH", body: { status: "done", dumpsterNumber: cans[1].number, proof: { file: tinyJpeg, takenAt: new Date().toISOString() } } });
  assert(done2.job.status === "done", "with a photo it completes");
  // photos are served only to signed-in users and live in uploads (included in the backup)

  const stAfter = await admin("/api/state");
  const photoName = fs.readdirSync(path.join(dir, "uploads")).find((f) => !f.startsWith("."));
  const { DatabaseSync } = await import("node:sqlite");
  const raw = new DatabaseSync(path.join(dir, "haul.db"), { readOnly: true });
  const att = raw.prepare("SELECT id FROM attachments WHERE job_id = ? AND kind = 'photo'").get(j2.id);
  raw.close();
  assert(att && photoName, "proof photo saved");
  assert((await anon(`/api/files/${att.id}`, { raw: true })).status === 401, "photos need a login");
  assert((await admin(`/api/files/${att.id}`, { raw: true })).status === 200, "office can view the photo");
  assert(fs.readdirSync(path.join(dir, "uploads")).length > 0, "photo stored under DATA_DIR/uploads");

  await admin("/api/settings", { method: "PATCH", body: { routeStart: { label: "Yard gate", lat: 47.16, lng: -122.02 } } });
  assert((await admin("/api/settings")).settings.routeStart.label === "Yard gate", "custom route start saved");
  assert((await status(admin("/api/settings", { method: "PATCH", body: { routeStart: { lat: 999, lng: 0 } } }))) === 400, "bad route start rejected");
  await admin("/api/settings", { method: "PATCH", body: { routeStart: null } });

  // ---- stop order ----
  const a = await mk({ customerName: "Order A", address: "A St, Buckley, WA" });
  const b = await mk({ customerName: "Order B", address: "B St, Buckley, WA" });
  const c = await mk({ customerName: "Order C", address: "C St, Buckley, WA" });
  const orderOf = async () => (await maria(`/api/my/route?date=${today}`)).jobs.filter((j) => j.status !== "done").map((j) => j.id);
  const before = await orderOf();
  const sug = await maria(`/api/my/route/suggest?date=${today}`);
  assert(Array.isArray(sug.jobIds) && sug.jobIds.length === before.length, "suggestion lists the open stops");
  assert(JSON.stringify(await orderOf()) === JSON.stringify(before), "suggesting alone changes nothing");
  const rest = before.filter((id) => ![a.id, b.id, c.id].includes(id));
  const want = [c.id, a.id, b.id, ...rest];
  await maria("/api/my/route/order", { method: "POST", body: { date: today, jobIds: want, source: "manual" } });
  assert(JSON.stringify(await orderOf()) === JSON.stringify(want), "manual order saved");
  await maria("/api/my/route/suggest?date=" + today);
  await admin("/api/state");
  assert(JSON.stringify(await orderOf()) === JSON.stringify(want), "manual order survives later suggestions and reloads");
  const saved = (await maria(`/api/my/route?date=${today}`)).jobs.find((j) => j.id === c.id);
  assert(saved.routeOrderSource === "manual", "order remembered as manual " + JSON.stringify([saved.routeOrderSource, saved.status]));
  assert((await status(maria("/api/my/route/order", { method: "POST", body: { date: today, jobIds: [c.id, a.id], source: "manual" } }))) === 409, "stale order list rejected");
  assert((await status(anon("/api/my/route/order", { method: "POST", body: { date: today, jobIds: [] } }))) === 401, "order needs a login");

  // ---- map pins ----
  const can = stAfter.dumpsters.find((d) => !d.retired);
  await admin(`/api/dumpsters/${can.id}/pin`, { method: "POST", body: { lat: 47.1632, lng: -122.0268 } });
  let pinned = (await admin("/api/state")).dumpsters.find((d) => d.id === can.id);
  assert(pinned.pinManual === true && Math.abs(pinned.lat - 47.1632) < 1e-6, "manual pin saved");
  assert((await status(admin(`/api/dumpsters/${can.id}/pin`, { method: "POST", body: { lat: "x", lng: 1 } }))) === 400, "bad pin rejected");
  assert((await status(maria(`/api/dumpsters/${can.id}/pin`, { method: "POST", body: { lat: 1, lng: 1 } }))) === 403, "pin fix is office only");
  const miss = await admin("/api/map/geocode-missing", { method: "POST", body: {} });
  assert(typeof miss.stillMissing === "number", "geocode-missing answers");

  // ---- truck log ----
  const e1 = (await admin("/api/truck-log", { method: "POST", body: { date: today, kind: "miles", miles: 120, truckId: "truck-1" } })).entry;
  await admin("/api/truck-log", { method: "POST", body: { date: today, kind: "fuel", gallons: 20, cost: 80, truckId: "truck-1" } });
  const e3 = (await admin("/api/truck-log", { method: "POST", body: { date: today, kind: "maintenance", category: "oil", notes: "Oil change", cost: 150 } })).entry;
  let log = await admin(`/api/truck-log?from=${today}&to=${today}`);
  assert(log.entries.length === 3 && log.summary.miles === 120 && log.summary.gallons === 20 && log.summary.fuelCost === 80 && log.summary.maintenanceCost === 150 && log.summary.mpg === 6, "truck log summary: " + JSON.stringify(log.summary));
  await admin(`/api/truck-log/${e1.id}`, { method: "PATCH", body: { date: today, kind: "miles", miles: 100, truckId: "truck-1" } });
  await admin(`/api/truck-log/${e3.id}`, { method: "DELETE" });
  log = await admin(`/api/truck-log?from=${today}&to=${today}`);
  assert(log.entries.length === 2 && log.summary.miles === 100, "truck log edit and delete");
  assert((await status(admin("/api/truck-log", { method: "POST", body: { date: today, kind: "miles" } }))) === 400, "miles entry needs miles");
  assert((await admin(`/api/truck-log?from=2000-01-01&to=2000-01-02`)).entries.length === 0, "truck log respects the period");

  // ---- booking requests ----
  const pub = await anon("/api/public/booking-requests", { method: "POST", body: { name: "Pat Sample", phone: "555-0100", email: "pat@example.com", address: "5 Oak St, Buckley, WA", sizeYards: 20, desiredDate: today, notes: "Roof tear-off" } });
  assert(pub.ok === true && Object.keys(pub).length === 1, "public submit returns only ok");
  await anon("/api/public/booking-requests", { method: "POST", body: { name: "Bot", phone: "1", address: "x", website: "http://spam" } });
  assert((await status(anon("/api/public/booking-requests", { method: "POST", body: { name: "No contact", address: "x" } }))) === 400, "needs phone or email");
  let inbox = await admin("/api/booking-requests");
  assert(inbox.requests.length === 1 && inbox.newCount === 1 && inbox.requests[0].name === "Pat Sample", "request lands in the inbox; honeypot saved nothing");
  const jobsBefore = (await admin("/api/state")).jobs.length;
  const acc = await admin(`/api/booking-requests/${inbox.requests[0].id}/accept`, { method: "POST", body: {} });
  assert(acc.draft.customerName === "Pat Sample" && acc.draft.sizeYards === 20 && acc.draft.scheduledDate === today, "accept returns a job draft");
  assert((await admin("/api/state")).jobs.length === jobsBefore, "accepting does not create a job by itself");
  const created = (await admin("/api/jobs", { method: "POST", body: { customerName: acc.draft.customerName, customerPhone: acc.draft.customerPhone, address: acc.draft.address, notes: acc.draft.notes, scheduledDate: acc.draft.scheduledDate, sizeId: size20.id, jobType: "dropoff" } })).job;
  await admin(`/api/booking-requests/${inbox.requests[0].id}/job`, { method: "POST", body: { jobId: created.id } });
  await anon("/api/public/booking-requests", { method: "POST", body: { name: "Second", email: "s@example.com", address: "6 Elm" } });
  inbox = await admin("/api/booking-requests");
  assert(inbox.requests.find((r) => r.name === "Pat Sample").jobId === created.id, "saved job linked to the request");
  await admin(`/api/booking-requests/${inbox.requests.find((r) => r.name === "Second").id}/decline`, { method: "POST", body: {} });
  inbox = await admin("/api/booking-requests");
  assert(inbox.newCount === 0 && inbox.requests.find((r) => r.name === "Second").status === "declined", "decline works");
  await anon("/api/public/booking-requests", { method: "POST", body: { name: "Fifth", email: "5@example.com", address: "9 Ash" }, raw: true });

  // ---- insights + exports ----
  const rep = (await admin("/api/reports/period?period=month")).report;
  assert(rep.insights && Array.isArray(rep.insights.bySize) && Array.isArray(rep.insights.heaviestSites) && Array.isArray(rep.insights.byLandfill), "period report carries load insights");
  const csv = await admin("/api/reports/export.csv?period=month", { raw: true });
  assert(csv.status === 200 && /text\/csv/.test(csv.headers.get("content-type")) && csv.buf.toString().includes("Average net tons by can size") && csv.buf.toString().includes("Jobs by customer"), "CSV export of the period");
  const day = await admin(`/api/reports/export.csv?period=day&date=${today}`, { raw: true });
  assert(day.headers.get("content-disposition").includes(today), "CSV export follows the selected period");
  const pdf = await admin("/api/reports/export.pdf?period=ytd", { raw: true });
  assert(pdf.status === 200 && pdf.buf.subarray(0, 5).toString() === "%PDF-" && pdf.buf.toString("latin1").trimEnd().endsWith("%%EOF"), "PDF export is a PDF");
  fs.writeFileSync(path.join(dir, "report.pdf"), pdf.buf);
    console.log("features-check ok");
} catch (err) {
  console.error(err); console.error(err.stack);
  console.error(logs);
  process.exitCode = 1;
} finally {
  child.kill("SIGTERM");
  setTimeout(() => process.exit(process.exitCode || 0), 200);
}

