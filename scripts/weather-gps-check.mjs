// Checks for driver local weather (/api/weather, mocked Open-Meteo, caching, auth, validation) and the
// phone-GPS fallback that pins a dropped dumpster when the address never geocoded.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "haul-wgps-"));
const mock = {
  current: { temperature_2m: 47.6, apparent_temperature: 44.2, weather_code: 61, wind_speed_10m: 12.4 },
  daily: { temperature_2m_max: [52.1], temperature_2m_min: [38.7], precipitation_probability_max: [65] },
};
const child = spawn(process.execPath, ["server/index.js"], {
  cwd: root,
  env: {
    ...process.env, DATA_DIR: dir, PORT: "0", GEOCODE_DISABLED: "1", ROUTING_DISABLED: "1", NODE_ENV: "test", SEED_SAMPLE_DATA: "1",
    WEATHER_MOCK_JSON: JSON.stringify(mock), HTTPS_PROXY: "http://127.0.0.1:9", HTTP_PROXY: "http://127.0.0.1:9",
  },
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
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
    if (opts.raw) return { status: res.status, data };
    if (!res.ok) { const e = new Error(`${opts.method || "GET"} ${pathname} -> ${res.status} ${data?.error || ""}`); e.status = res.status; throw e; }
    return data;
  };
}
function assert(c, m) { if (!c) throw new Error(m); }
const tinyJpeg = "data:image/jpeg;base64," + Buffer.from("/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/aAAgBAQABPxA=", "base64").toString("base64");
const tinyPng = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const near = (a, b) => a != null && Math.abs(Number(a) - Number(b)) < 1e-6;

try {
  const anon = client();
  const driver = client();
  const admin = client();
  await driver("/api/auth/login", { method: "POST", body: { driverId: "driver-maria", pin: "1234" } });
  await admin("/api/auth/login", { method: "POST", body: { username: "admin", password: process.env.ADMIN_PASSWORD || "dispatch" } });

  // ---- Weather ----
  assert((await anon("/api/weather?lat=47.15&lng=-122.1", { raw: true })).status === 401, "weather needs a login");
  for (const q of ["", "lat=47.1", "lat=abc&lng=-122", "lat=91&lng=0", "lat=0&lng=181"]) {
    assert((await driver(`/api/weather?${q}`, { raw: true })).status === 400, `weather rejects ${q || "(missing)"}`);
  }
  const w1 = await driver("/api/weather?lat=47.1548&lng=-122.1042");
  assert(w1.tempF === 48 && w1.feelsLikeF === 44 && w1.condition === "Light rain" && w1.icon === "rain", `mocked weather mapped: ${JSON.stringify(w1)}`);
  assert(w1.highF === 52 && w1.lowF === 39 && w1.windMph === 12 && w1.precipChance === 65 && w1.cached === false && w1.updatedAt, "weather high/low/wind/precip");
  const w2 = await admin("/api/weather?lat=47.1531&lng=-122.0999");
  assert(w2.cached === true && w2.tempF === 48, "repeat request in same ~1 km cell is cached (office can read too)");
  const w3 = await driver("/api/weather?lat=47.30&lng=-122.30");
  assert(w3.cached === false, "different cell is a fresh lookup");

  // ---- Drop-off GPS fallback ----
  const r0 = await driver("/api/my/route");
  if (r0.pretripLock?.locked) {
    await driver("/api/inspections", { method: "POST", body: { truckId: "truck-1", odometer: 84220, confirmed: true, signatureImage: tinyPng, performedAt: new Date().toISOString(), clientId: `wg-${Date.now()}`, reviewedDefectIds: (r0.dvirReview?.["truck-1"] || []).map((d) => d.id), reviewConfirmed: true, reviewSignatureImage: tinyPng, results: r0.checklist.map((item) => ({ itemId: item.id, result: "pass", note: "" })) } });
  }
  const st = await admin("/api/state");
  const today = st.today;
  const size20 = st.sizes.find((x) => x.active && x.yards === 20);
  const freeCans = () => admin("/api/state").then((s) => s.dumpsters.filter((d) => d.status === "in_yard" && !d.retired && d.sizeId === size20.id || d.status === "in_yard" && !d.retired && d.sizeYards === 20));
  const { customer } = await admin("/api/customers", { method: "POST", body: { name: "GPS Fallback Test", sites: [{ label: "Unmapped site", address: "999 Nowhere Rd, Buckley, WA" }] } });
  const cust = customer || (await admin("/api/customers")).customers.find((c) => c.name === "GPS Fallback Test");
  const site = cust.sites[0];
  const mkDrop = async (can, extra = {}) => (await admin("/api/jobs", {
    method: "POST",
    body: { customerId: cust.id, customerName: cust.name, siteId: site.id, address: site.address, sizeId: size20.id, scheduledDate: today, driverId: "driver-maria", truckId: "truck-1", jobType: "dropoff", dumpsterId: can.id, ...extra },
  })).job;
  const proof = { file: tinyJpeg, takenAt: new Date().toISOString() };
  const dbRead = () => new DatabaseSync(path.join(dir, "haul.db"), { readOnly: true });
  const canRow = (id) => { const d = dbRead(); const r = d.prepare("SELECT lat, lng, status FROM dumpsters WHERE id = ?").get(id); d.close(); return r; };
  const jobRow = (id) => { const d = dbRead(); const r = d.prepare("SELECT lat, lng, status FROM jobs WHERE id = ?").get(id); d.close(); return r; };
  const siteRow = (id) => { const d = dbRead(); const r = d.prepare("SELECT lat, lng FROM customer_sites WHERE id = ?").get(id); d.close(); return r; };

  // 1. dropLat/dropLng fallback
  let cans = await freeCans();
  assert(cans.length >= 3, "enough yard cans for test");
  const canA = cans[0];
  const jobA = await mkDrop(canA);
  assert(jobA.lat == null && jobA.lng == null, "ungeocoded drop-off starts with no pin");
  await driver(`/api/jobs/${jobA.id}`, { method: "PATCH", body: { status: "done", dumpsterNumber: canA.number, proof, dropLat: 47.2011, dropLng: -122.3122 } });
  let c = canRow(canA.id);
  assert(c.status === "on_site" && near(c.lat, 47.2011) && near(c.lng, -122.3122), `dumpster pinned from dropLat/dropLng: ${JSON.stringify(c)}`);
  let j = jobRow(jobA.id);
  assert(near(j.lat, 47.2011) && near(j.lng, -122.3122), "job saved fallback pin");
  let s = siteRow(site.id);
  assert(near(s.lat, 47.2011) && near(s.lng, -122.3122), "linked site saved fallback pin");

  // 2. proof photo GPS fallback (preferred over dropLat)
  const canB = cans[1];
  const siteB = (await admin(`/api/customers/${cust.id}/sites`, { method: "POST", body: { label: "Second site", address: "998 Nowhere Rd, Buckley, WA" } }));
  const siteBId = (siteB.site || siteB).id;
  const jobB = await mkDrop(canB, { siteId: siteBId, address: "998 Nowhere Rd, Buckley, WA" });
  assert(jobB.lat == null, "second ungeocoded job has no pin");
  await driver(`/api/jobs/${jobB.id}`, { method: "PATCH", body: { status: "done", dumpsterNumber: canB.number, proof: { ...proof, lat: 47.1555, lng: -122.2666 }, dropLat: 40, dropLng: -100 } });
  c = canRow(canB.id);
  assert(c.status === "on_site" && near(c.lat, 47.1555) && near(c.lng, -122.2666), `dumpster pinned from proof GPS first: ${JSON.stringify(c)}`);
  assert(near(jobRow(jobB.id).lat, 47.1555) && near(siteRow(siteBId).lng, -122.2666), "job and site saved proof GPS pin");

  // 3. invalid GPS ignored; completion still succeeds
  const canC = cans[2];
  const jobC = await mkDrop(canC, { siteId: null, customerId: null, customerName: "Invalid GPS", address: "997 Nowhere Rd, Buckley, WA" });
  const doneC = await driver(`/api/jobs/${jobC.id}`, { method: "PATCH", body: { status: "done", dumpsterNumber: canC.number, proof, dropLat: 0, dropLng: 0 } });
  assert(doneC.job.status === "done" && canRow(canC.id).lat == null, "invalid (0,0) GPS ignored, stop still completes");

  // 4. existing geocoded pin is never overwritten
  {
    const d = new DatabaseSync(path.join(dir, "haul.db"));
    d.prepare("UPDATE jobs SET lat = 47.5, lng = -122.5 WHERE id = ?").run(jobC.id); // simulate later office geocode not relevant
    d.close();
  }
  const canD = (await freeCans())[0];
  assert(canD, "yard can for geocoded test");
  const jobD = await mkDrop(canD, { siteId: null, customerId: null, customerName: "Geocoded", address: "996 Nowhere Rd, Buckley, WA" });
  {
    const d = new DatabaseSync(path.join(dir, "haul.db"));
    d.prepare("UPDATE jobs SET lat = 47.4321, lng = -122.1234 WHERE id = ?").run(jobD.id);
    d.close();
  }
  await driver(`/api/jobs/${jobD.id}`, { method: "PATCH", body: { status: "done", dumpsterNumber: canD.number, proof: { ...proof, lat: 10, lng: 10 }, dropLat: 20, dropLng: 20 } });
  c = canRow(canD.id);
  assert(near(c.lat, 47.4321) && near(c.lng, -122.1234), `existing geocoded pin preserved on dumpster: ${JSON.stringify(c)}`);
  assert(near(jobRow(jobD.id).lat, 47.4321), "existing geocoded pin preserved on job");

  // 5. server-side geocode fallback on drop/swap completion + fillMissingPins backfill
  {
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), "haul-mapgeo-"));
    const geoMock = {
      "555 pine st, puyallup, wa 98371": { lat: 47.1854, lng: -122.2929 },
      "777 cedar ave, buckley, wa 98321": { lat: 47.1631, lng: -122.0268 },
    };
    const c2 = spawn(process.execPath, ["server/index.js"], {
      cwd: root,
      env: { ...process.env, DATA_DIR: dir2, PORT: "0", GEOCODE_DISABLED: "0", GEOCODE_MOCK_JSON: JSON.stringify(geoMock), ROUTING_DISABLED: "1", NODE_ENV: "test", SEED_SAMPLE_DATA: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let l2 = "";
    c2.stdout.on("data", (b) => { l2 += b; });
    c2.stderr.on("data", (b) => { l2 += b; });
    try {
      const p2 = await new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error("server2 did not start\n" + l2)), 15000);
        c2.stdout.on("data", () => { const m = l2.match(/LISTENING (\d+)/); if (m) { clearTimeout(t); resolve(m[1]); } });
        c2.on("exit", (code) => reject(new Error("server2 exited " + code + "\n" + l2)));
      });
      const req2 = () => {
        let ck = "";
        return async (pathname, opts = {}) => {
          const res = await fetch(`http://127.0.0.1:${p2}${pathname}`, {
            method: opts.method || "GET",
            headers: { ...(opts.body ? { "Content-Type": "application/json" } : {}), ...(ck ? { Cookie: ck } : {}) },
            body: opts.body ? JSON.stringify(opts.body) : undefined,
          });
          const sc = res.headers.getSetCookie?.() || [];
          if (sc[0]) ck = sc[0].split(";")[0];
          const data = await res.json().catch(() => null);
          if (!res.ok) throw new Error(`${pathname} -> ${res.status} ${JSON.stringify(data)}`);
          return data;
        };
      };
      const a2 = req2(), d2 = req2();
      await a2("/api/auth/login", { method: "POST", body: { username: "admin", password: process.env.ADMIN_PASSWORD || "dispatch" } });
      await d2("/api/auth/login", { method: "POST", body: { driverId: "driver-maria", pin: "1234" } });
      const st2 = await a2("/api/state");
      const r2 = await d2("/api/my/route");
      if (r2.pretripLock?.locked) {
        await d2("/api/inspections", { method: "POST", body: { truckId: "truck-1", odometer: 84200, confirmed: true, signatureImage: tinyPng, performedAt: new Date().toISOString(), clientId: "geo-dvir", reviewedDefectIds: (r2.dvirReview?.["truck-1"] || []).map((x) => x.id), reviewConfirmed: true, reviewSignatureImage: tinyPng, results: r2.checklist.map((x) => ({ itemId: x.id, result: "pass", note: "" })) } });
      }
      // Create a swap job, then wipe its lat/lng in DB to simulate a job whose creation geocode failed
      const cans2 = st2.dumpsters.filter((x) => !x.retired);
      const full2 = cans2.find((x) => x.status === "on_site" && cans2.some((y) => y.status === "in_yard" && y.sizeId === x.sizeId && y.id !== x.id))
        || cans2.find((x) => cans2.some((y) => y.sizeId === x.sizeId && y.id !== x.id));
      const empty2 = cans2.find((x) => x.status === "in_yard" && x.sizeId === full2.sizeId && x.id !== full2.id)
        || cans2.find((x) => x.sizeId === full2.sizeId && x.id !== full2.id);
      const swap2 = (await a2("/api/jobs", { method: "POST", body: { customerName: "Geo Fallback Swap", address: "555 Pine St Suite 2B, Puyallup, WA 98371", jobType: "swap", sizeId: full2.sizeId, scheduledDate: st2.today, driverId: "driver-maria", truckId: "truck-1", dumpsterId: full2.id, emptyDumpsterId: empty2.id, facilityId: st2.facilities[0].id } })).job;
      {
        const db2 = new DatabaseSync(path.join(dir2, "haul.db"));
        db2.prepare("UPDATE jobs SET lat = NULL, lng = NULL WHERE id = ?").run(swap2.id);
        db2.prepare("UPDATE dumpsters SET status = 'on_site', address = '777 Cedar Ave, Buckley, WA 98321', lat = NULL, lng = NULL WHERE id = ?").run(cans2.find((x) => x.id !== full2.id && x.id !== empty2.id).id);
        db2.close();
      }
      // Complete swap with NO photo GPS and NO phone GPS -> server geocode fallback (stripping Suite 2B) pins empty2!
      await d2(`/api/jobs/${swap2.id}`, { method: "PATCH", body: { status: "done", dumpsterNumber: full2.number, emptyDumpsterNumber: empty2.number, facilityId: st2.facilities[0].id, proof: { file: tinyJpeg, takenAt: new Date().toISOString(), lat: null, lng: null } } });
      const stAfter = await a2("/api/state");
      const emptyAfter = stAfter.dumpsters.find((x) => x.id === empty2.id);
      assert(emptyAfter.status === "on_site" && near(emptyAfter.lat, 47.1854) && near(emptyAfter.lng, -122.2929), `swap completion geocode fallback pinned empty can: ${JSON.stringify(emptyAfter)}`);
      // Manual /api/map/geocode-missing backfills the unpinned on_site can
      const fillOut = await a2("/api/map/geocode-missing", { method: "POST", body: {} });
      assert(fillOut.filled >= 1 && fillOut.stillMissing === 0, `fillMissingPins backfilled unpinned can: ${JSON.stringify(fillOut)}`);
      // PATCH /api/dumpsters moving an in_yard can to an un-geocodable on_site address must clear yard coords (never pin an on_site can at the yard)
      const yCan = stAfter.dumpsters.find((x) => !x.retired && x.status === "in_yard" && x.lat != null);
      assert(yCan, "need an in_yard can with yard coords");
      const movedUnpin = await a2(`/api/dumpsters/${yCan.id}`, {
        method: "PATCH",
        body: { status: "on_site", customerName: "Manual Move Co", address: "99999 Unlisted Lane, Nowhere, WA 99999" },
      });
      assert(movedUnpin.dumpster.lat === null && movedUnpin.dumpster.lng === null, `on_site can must clear yard coords on geocode miss: ${JSON.stringify(movedUnpin)}`);
      const movedBack = await a2(`/api/dumpsters/${yCan.id}`, { method: "PATCH", body: { status: "in_yard" } });
      assert(movedBack.dumpster.lat != null && movedBack.dumpster.customerName === "", `moving back to in_yard restores yard coords and clears customer: ${JSON.stringify(movedBack)}`);
      // /api/geocode/search cleans unit/suite and returns hits; POST /api/dumpsters/:id/pin sets coordinates + pinManual
      const srch = await a2(`/api/geocode/search?q=${encodeURIComponent("555 Pine St Suite 2B, Puyallup, WA 98371")}`);
      assert(Array.isArray(srch.results) && srch.results.length >= 1 && near(srch.results[0].lat, 47.1854), `geocode search should return cleaned hit: ${JSON.stringify(srch)}`);
      const pinned = await a2(`/api/dumpsters/${yCan.id}/pin`, { method: "POST", body: { lat: 47.2001, lng: -122.3002 } });
      assert(pinned.ok === true, `manual pin response not ok: ${JSON.stringify(pinned)}`); const stPin = await a2("/api/state"); const pc = stPin.dumpsters.find((x) => x.id === yCan.id); assert(near(pc.lat, 47.2001) && near(pc.lng, -122.3002) && pc.pinManual === true, `manual pin state failed: ${JSON.stringify(pc)}`);
    } finally {
      c2.kill();
      fs.rmSync(dir2, { recursive: true, force: true });
    }
  }
  console.log("weather-gps-check ok");
} finally {
  child.kill();
  fs.rmSync(dir, { recursive: true, force: true });
}
