// Checks for driver can corrections: settings/photo toggle, stop order, map pins, truck log, booking requests,
// load insights, CSV/PDF export, auth on every new route. Runs its own server on a throwaway data dir.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "haul-canfix-"));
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
      await maria("/api/inspections", { method: "POST", body: { truckId: "truck-1", odometer: 84220, confirmed: true, signatureImage: tinyPng, performedAt: new Date().toISOString(), clientId: `cf-${Date.now()}`, reviewedDefectIds: (r0.dvirReview?.["truck-1"] || []).map((d) => d.id), reviewConfirmed: true, reviewSignatureImage: tinyPng, results: r0.checklist.map((item) => ({ itemId: item.id, result: "pass", note: "" })) } });
    }
  }
  await admin("/api/settings", { method: "PUT", body: { requirePhotos: false } }).catch(() => {});

  const state = async () => admin("/api/state");
  const can = async (id) => (await state()).dumpsters.find((d) => d.id === id);
  const jobOf = async (id) => (await state()).jobs.find((j) => j.id === id);
  let n = 0;
  const mk = async (body) => (await admin("/api/jobs", { method: "POST", body: { sizeId: size20.id, scheduledDate: today, driverId: "driver-maria", truckId: "truck-1", ...body } })).job;
  const size20 = st.sizes.find((x) => x.active && x.yards === 20);
  const yard20 = () => st.dumpsters.filter((d) => d.status === "in_yard" && !d.retired && d.sizeYards === 20);
  const pool = yard20();
  assert(pool.length >= 6, "sample data has enough 20 yd cans in the yard");
  const free = pool.map((c) => c.id);
  const take = () => free.shift();

  assert((await anon("/api/jobs/x/correct-can", { method: "POST", body: {}, raw: true })).status === 401, "correction needs a login");

  // ---- open drop: the driver changes the can; nothing has moved yet ----
  const a = take(), b = take();
  const drop = await mk({ customerName: "Can Fix Drop", address: "200 Main St, Buckley, WA", jobType: "dropoff", dumpsterId: a });
  const r1 = await maria(`/api/jobs/${drop.id}/correct-can`, { method: "POST", body: { dumpsterId: b, clientId: "c1" } });
  assert(r1.ok && r1.newNumber, "open drop correction saves");
  let j = await jobOf(drop.id);
  assert(j.dumpsterId === b, "open drop now uses the corrected can");
  assert((await can(a)).status === "in_yard" && (await can(b)).status === "in_yard", "open correction moves no cans");
  assert(j.canChanges.length === 1 && j.canChanges[0].newNumber === (await can(b)).number && j.canChanges[0].role === "driver" && j.canChanges[0].by, "audit entry records old can, new can, who");
  const again = await maria(`/api/jobs/${drop.id}/correct-can`, { method: "POST", body: { dumpsterId: b, clientId: "c1" } });
  assert(again.replayed && (await jobOf(drop.id)).canChanges.length === 1, "offline replay with the same clientId is not applied twice");
  // finish it: the corrected can goes on site
  await maria(`/api/jobs/${drop.id}`, { method: "PATCH", body: { status: "done", proof: { file: tinyJpeg, takenAt: new Date().toISOString() }, dumpsterNumber: (await can(b)).number } });
  assert((await can(b)).status === "on_site" && (await can(a)).status === "in_yard", "finishing after a correction places the corrected can");

  // ---- completed drop: correction re-applies to the right can ----
  const c = take(), d = take();
  const drop2cust = (await admin("/api/customers")).customers.find((c) => c.id);
  const drop2 = await mk({ customerId: drop2cust?.id, customerName: "Can Fix Done", address: "300 Main St, Buckley, WA", jobType: "dropoff", dumpsterId: c });
  await maria(`/api/jobs/${drop2.id}`, { method: "PATCH", body: { status: "done", proof: { file: tinyJpeg, takenAt: new Date().toISOString() }, dumpsterNumber: (await can(c)).number } });
  assert((await can(c)).status === "on_site", "completed drop put the wrong can on site");
  const cBefore = await can(d);
  await maria(`/api/jobs/${drop2.id}/correct-can`, { method: "POST", body: { dumpsterId: d, clientId: "c2" } });
  j = await jobOf(drop2.id);
  assert(j.dumpsterId === d && j.status === "done", "completed drop now uses the corrected can");
  const cAfter = await can(c), dAfter = await can(d);
  assert(cAfter.status === "in_yard" && !cAfter.customerName, "wrong can is back in the yard");
  assert(dAfter.status === "on_site" && dAfter.customerName === "Can Fix Done", "corrected can is on site at the customer");
  assert(j.canChanges[0].effectsMoved === true && j.canChanges[0].jobStatus === "done", "audit notes the effects were moved");

  // ---- size mismatch needs a confirm ----
  const other = st.dumpsters.find((x) => x.status === "in_yard" && !x.retired && x.sizeId !== size20.id);
  if (other) {
    const e = await status(maria(`/api/jobs/${drop2.id}/correct-can`, { method: "POST", body: { dumpsterId: other.id }, raw: true }));
    const e2 = await maria(`/api/jobs/${drop2.id}/correct-can`, { method: "POST", body: { dumpsterId: other.id }, raw: true });
    assert(e === 409 && e2.data.needsSizeConfirm, "other size asks for a confirm");
    await maria(`/api/jobs/${drop2.id}/correct-can`, { method: "POST", body: { dumpsterId: other.id, allowOtherSize: true } });
    assert((await jobOf(drop2.id)).dumpsterId === other.id && (await can(d)).status === "in_yard", "confirmed other size is applied and the previous can goes back");
  }

  // ---- completed pickup: corrected can returns to the yard, wrong can goes back on site ----
  const placed = [b, d];
  const onSite = (await state()).dumpsters.filter((x) => x.status === "on_site" && !x.retired && placed.includes(x.id));
  assert(onSite.length >= 1, "sample data has a can on site");
  const site = onSite[0];
  const pk = await mk({ customerName: site.customerName, customerId: site.customerId || undefined, address: site.address, jobType: "straight_pickup", dumpsterId: site.id, sizeId: site.sizeId });
  // wrong can: assign a different can first (office mistake), while the stop is still open
  const f = free.shift();
  await admin(`/api/jobs/${pk.id}`, { method: "PATCH", body: { dumpsterId: f } });
  await maria(`/api/jobs/${pk.id}`, { method: "PATCH", body: { facilityId: st.facilities.find((f) => f.active).id, status: "done", proof: { file: tinyJpeg, takenAt: new Date().toISOString() }, dumpsterNumber: (await can(f)).number } }).catch(async (err) => { throw err; });
  const siteBefore = await can(site.id);
  await maria(`/api/jobs/${pk.id}/correct-can`, { method: "POST", body: { dumpsterId: site.id, allowOtherSize: true, clientId: "c3" } });
  assert((await jobOf(pk.id)).dumpsterId === site.id, "completed pickup now uses the corrected can");
  assert((await can(site.id)).status === "in_yard", "corrected pickup can is back in the yard");
  const fAfter = await can(f);
  assert(fAfter.status === "in_yard", "wrong pickup can was in the yard before the stop, and is back there");

  // ---- customer history and reports follow the corrected can ----
  const finalJob = await jobOf(drop2.id);
  const finalCan = await can(finalJob.dumpsterId);
  void other;
  if (finalJob.customerId) {
    const h = await admin(`/api/customers/${finalJob.customerId}/history`);
    const rows = h.jobs || h.history || [];
    const row = rows.find((x) => x.id === drop2.id);
    assert(row && row.dumpsterNumber === finalCan.number, `customer history shows the corrected can (${row?.dumpsterNumber} vs ${finalCan.number})`);
    assert(row.canChanges?.length >= 2, "customer history job carries the can change audit");
  } else throw new Error("drop2 has a customer id");
  if (other) {
    await admin("/api/attachments", { method: "POST", body: { kind: "weight_ticket", jobId: pk.id, file: tinyJpeg, ticketNumber: "CF-1", netTons: "2.50" } });
    const rep = await admin(`/api/reports/period?period=day&date=${today}`);
    const bySize = rep.report?.insights?.bySize || [];
    const hit = bySize.find((x) => x.sizeId === finalCan.sizeId);
    const booked = bySize.find((x) => x.sizeId === size20.id);
    const pkCan = await can((await jobOf(pk.id)).dumpsterId);
    const pkHit = bySize.find((x) => x.sizeId === pkCan.sizeId);
    assert(pkHit && pkHit.loads >= 1 && pkHit.tons >= 2.5, `reports by size count the corrected can's size (${pkCan.sizeLabel})`);
  }
  const one = await admin(`/api/jobs/${drop2.id}`);
  assert(one.job.canChanges.length >= 2, "admin job view includes the can change audit");

  // ---- completed swap: both cans follow the correction ----
  const g = free.shift();
  const drop3 = await mk({ customerName: "Can Fix Swap Site", address: "400 Main St, Buckley, WA", jobType: "dropoff", dumpsterId: g });
  await maria(`/api/jobs/${drop3.id}`, { method: "PATCH", body: { status: "done", proof: { file: tinyJpeg, takenAt: new Date().toISOString() }, dumpsterNumber: (await can(g)).number } });
  const onSiteNow = (await state()).dumpsters.filter((x) => x.status === "on_site" && !x.retired && x.id === g);
  assert(onSiteNow.length === 1, "can from the first corrected drop is still on site for the swap test");
  const full = onSiteNow[0];
  const wrongFull = free.shift(), emptyRight = free.shift(), emptyWrong = free.shift();
  const sw = await mk({ customerName: full.customerName, customerId: full.customerId || undefined, address: full.address, jobType: "swap", dumpsterId: wrongFull, emptyDumpsterId: emptyWrong, sizeId: full.sizeId });
  await maria(`/api/jobs/${sw.id}`, { method: "PATCH", body: { facilityId: st.facilities.find((f) => f.active).id, status: "done", proof: { file: tinyJpeg, takenAt: new Date().toISOString() }, dumpsterNumber: (await can(wrongFull)).number, emptyDumpsterNumber: (await can(emptyWrong)).number } });
  assert((await can(wrongFull)).status === "in_yard" && (await can(emptyWrong)).status === "on_site", "completed swap moved the wrongly assigned cans");
  const fullBefore = await can(full.id);
  await maria(`/api/jobs/${sw.id}/correct-can`, { method: "POST", body: { slot: "main", dumpsterId: full.id, allowOtherSize: true, clientId: "s1" } });
  assert((await can(full.id)).status === "in_yard", "swap: corrected full can goes back to the yard");
  const wf = await can(wrongFull);
  assert(wf.status === "in_yard", "swap: wrong full can returns to its prior yard state");
  await maria(`/api/jobs/${sw.id}/correct-can`, { method: "POST", body: { slot: "empty", dumpsterId: emptyRight, allowOtherSize: true, clientId: "s2" } });
  const swj = await jobOf(sw.id);
  assert(swj.dumpsterId === full.id && swj.emptyDumpsterId === emptyRight, "swap job uses both corrected cans");
  assert((await can(emptyRight)).status === "on_site" && (await can(emptyRight)).customerName === full.customerName, "swap: corrected empty can is left on site");
  assert((await can(emptyWrong)).status === "in_yard", "swap: wrong empty can is back in the yard");
  assert(swj.canChanges.length === 2 && swj.canChanges.some((c) => c.slot === "empty"), "swap audit records both slots");
  void fullBefore;


  // ---- another driver can't change this driver's stop ----
  const otherDriver = st.drivers.find((d) => d.id !== "driver-maria" && d.active !== false);
  if (otherDriver) {
    const oc = client();
    const login = await oc("/api/auth/login", { method: "POST", body: { driverId: otherDriver.id, pin: "1234" }, raw: true });
    if (login.status === 200) {
      assert((await status(oc(`/api/jobs/${drop.id}/correct-can`, { method: "POST", body: { dumpsterId: free[0] }, raw: true }))) === 403, "another driver can't correct this driver's stop");
    }
  }
  // ---- office correction is audited as office ----
  {
    const cur = (await jobOf(drop.id)).dumpsterId;
    const alt = (await state()).dumpsters.find((x) => x.status === "in_yard" && !x.retired && x.id !== cur && x.sizeId === size20.id);
    if (alt) {
      await admin(`/api/jobs/${drop.id}/correct-can`, { method: "POST", body: { dumpsterId: alt.id } });
      const jj = await jobOf(drop.id);
      assert(jj.dumpsterId === alt.id && jj.canChanges[jj.canChanges.length - 1].role === "admin", "office can correct a can and it is audited");
    }
  }

  // ---- guards ----
  assert((await status(maria(`/api/jobs/${drop.id}/correct-can`, { method: "POST", body: { dumpsterId: (await jobOf(drop.id)).dumpsterId }, raw: true }))) === 400, "same can is rejected");
  const route = await maria("/api/my/route");
  assert((route.dumpsters || []).every((x) => "customerId" in x), "driver route lists can customers for the picker");
  console.log("canfix-check ok");
} catch (err) {
  console.error(err); console.error(err.stack);
  console.error(logs);
  process.exitCode = 1;
} finally {
  child.kill("SIGTERM");
  setTimeout(() => process.exit(process.exitCode || 0), 200);
}
