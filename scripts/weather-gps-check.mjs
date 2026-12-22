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

  console.log("weather-gps-check ok");
} finally {
  child.kill();
  fs.rmSync(dir, { recursive: true, force: true });
}
