// Checks for real-road / live-traffic drive times in dump suggestions, using local mock OSRM and Google servers.
import { spawn } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { suggestDump } from "../client/src/dumpSuggest.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
function assert(c, m) { if (!c) throw new Error(m); }

// ---- mock OSRM: durations/distances depend on point count so we can tell round trip vs 2-leg apart ----
let osrmHits = 0; let osrmFail = false;
const osrm = http.createServer((req, res) => {
  osrmHits++;
  if (osrmFail) { res.writeHead(500); return res.end("nope"); }
  const coords = decodeURIComponent(req.url.split("/table/v1/driving/")[1].split("?")[0]).split(";");
  const n = coords.length;
  const durations = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 0 : 600 + 60 * Math.abs(i - j))));
  const distances = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 0 : 8046.72 + 1609.344 * Math.abs(i - j))));
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ code: "Ok", durations, distances, sources: coords.map(() => ({})), destinations: coords.map(() => ({})) }));
});
// ---- mock Google ----
let googleHits = 0; let googleFail = false; let googleSawKey = ""; let googleSawPref = "";
const google = http.createServer((req, res) => {
  googleHits++;
  googleSawKey = req.headers["x-goog-api-key"] || "";
  let body = "";
  req.on("data", (c) => { body += c; });
  req.on("end", () => {
    const b = JSON.parse(body || "{}");
    googleSawPref = b.routingPreference;
    if (googleFail) { res.writeHead(500); return res.end("{}"); }
    const out = [];
    b.origins.forEach((_, i) => b.destinations.forEach((__, j) => out.push({ originIndex: i, destinationIndex: j, duration: i === j ? "0s" : `${300 + 30 * Math.abs(i - j)}s`, distanceMeters: i === j ? 0 : 4828, condition: "ROUTE_EXISTS" })));
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(out));
  });
});
const listen = (srv) => new Promise((r) => srv.listen(0, "127.0.0.1", () => r(srv.address().port)));
const osrmPort = await listen(osrm);
const googlePort = await listen(google);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "haul-live-routing-"));
const SECRET = "AIza-test-secret-key-12345";
const child = spawn(process.execPath, ["server/index.js"], {
  cwd: root,
  env: { ...process.env, DATA_DIR: dir, PORT: "0", GEOCODE_DISABLED: "1", NODE_ENV: "test", SEED_SAMPLE_DATA: "1", GOOGLE_MAPS_API_KEY: "", OSRM_BASE_URL: `http://127.0.0.1:${osrmPort}`, GOOGLE_ROUTES_URL: `http://127.0.0.1:${googlePort}/matrix` },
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
    const data = await res.json().catch(() => ({}));
    if (opts.raw) return { status: res.status, data, text: JSON.stringify(data) };
    if (!res.ok) { const e = new Error(`${opts.method || "GET"} ${pathname} -> ${res.status} ${data?.error || ""}`); e.status = res.status; throw e; }
    return data;
  };
}

try {
  // 1. auth
  const anon = await client()("/api/routing/dump-times", { method: "POST", body: { origin: { lat: 39.7, lng: -105 } }, raw: true });
  assert(anon.status === 401, `unauthenticated dump-times is 401 (got ${anon.status})`);

  const admin = client();
  await admin("/api/auth/login", { method: "POST", body: { username: "admin", password: process.env.ADMIN_PASSWORD || "dispatch" } });
  const driver = client();
  await driver("/api/auth/login", { method: "POST", body: { driverId: "driver-maria", pin: "1234" } });

  const st = (await admin("/api/settings")).settings;
  assert(st.googleMapsConfigured === false && st.routingMode === "osrm", "starts on OSRM with no Google key");
  const facs = (await admin("/api/state")).facilities.filter((f) => f.active && f.lat != null);
  assert(facs.length >= 2, "sample facilities have coords");
  const ids = facs.map((f) => f.id);

  // 2. OSRM round trip (pickup_return): destination == origin -> points = origin, facs, origin
  const highlands = { lat: 39.764584, lng: -105.0109892 };
  const rt = await driver("/api/routing/dump-times", { method: "POST", body: { origin: highlands, destination: highlands, facilityIds: ids } });
  assert(rt.source === "osrm", `OSRM source (got ${rt.source})`);
  const f0 = rt.legs[ids[0]];
  // origin(0)->fac(1) = 660s, fac(1)->dest(last = n-1 = ids.length+1) -> use 60*(idx diff)
  assert(f0 && f0.minutes > 20 && f0.miles > 10, "round-trip leg has minutes and miles");
  const oneWay = await driver("/api/routing/dump-times", { method: "POST", body: { origin: { lat: 39.71, lng: -104.99 }, facilityIds: ids } });
  assert(oneWay.source === "osrm" && oneWay.legs[ids[0]].minutes === 11, `one-way leg minutes (got ${oneWay.legs[ids[0]]?.minutes})`);
  const twoLeg = await driver("/api/routing/dump-times", { method: "POST", body: { origin: { lat: 39.71, lng: -104.99 }, destination: { lat: 39.72, lng: -104.8 }, facilityIds: ids } });
  assert(twoLeg.legs[ids[0]].minutes > oneWay.legs[ids[0]].minutes, "2-leg route adds facility -> destination");

  // caching: repeat same request -> no new OSRM hit
  const before = osrmHits;
  const again = await driver("/api/routing/dump-times", { method: "POST", body: { origin: highlands, destination: highlands, facilityIds: ids } });
  assert(osrmHits === before && again.cached === true, "repeated OSRM request served from cache");

  // validation
  const bad = await driver("/api/routing/dump-times", { method: "POST", body: { origin: { lat: "x", lng: 1 } }, raw: true });
  assert(bad.status === 400, "invalid origin rejected");

  // 3. Google key saved in Settings takes priority
  const saved = (await admin("/api/settings", { method: "PATCH", body: { googleMapsApiKey: SECRET } })).settings;
  assert(saved.googleMapsConfigured && saved.googleMapsSource === "saved" && saved.routingMode === "google_traffic", "saved key switches to google_traffic");
  const g = await driver("/api/routing/dump-times", { method: "POST", body: { origin: highlands, destination: highlands, facilityIds: ids } });
  assert(g.source === "google_traffic" && googleHits === 1 && googleSawKey === SECRET && googleSawPref === "TRAFFIC_AWARE", "Google TRAFFIC_AWARE used when key saved");
  assert(g.legs[ids[0]].minutes > 0, "google leg minutes parsed");

  // key never leaks
  const checks = await Promise.all([
    admin("/api/settings", { raw: true }), admin("/api/state", { raw: true }), driver("/api/my/route", { raw: true }),
    driver("/api/routing/dump-times", { method: "POST", body: { origin: highlands }, raw: true }),
  ]);
  for (const c of checks) assert(!c.text.includes(SECRET), "raw Google key never returned");
  assert(!logs.includes(SECRET), "raw Google key never logged");

  // Google 500 -> OSRM
  googleFail = true;
  const fb = await driver("/api/routing/dump-times", { method: "POST", body: { origin: { lat: 39.8, lng: -104.9 }, destination: { lat: 39.81, lng: -104.85 }, facilityIds: ids } });
  assert(fb.source === "osrm", `Google failure falls back to OSRM (got ${fb.source})`);
  // both fail -> offline
  osrmFail = true;
  const off = await driver("/api/routing/dump-times", { method: "POST", body: { origin: { lat: 39.6, lng: -104.7 }, facilityIds: ids } });
  assert(off.source === "offline" && Object.keys(off.legs).length === 0, "both providers failing returns offline");
  osrmFail = false; googleFail = false;

  // remove key -> osrm
  const removed = (await admin("/api/settings", { method: "PATCH", body: { googleMapsApiKey: null } })).settings;
  assert(!removed.googleMapsConfigured && removed.routingMode === "osrm" && removed.googleMapsSource === null, "removing key returns to osrm");

  // 4. client engine uses live legs and re-ranks
  const job = { id: "j1", jobType: "pickup_return", sizeYards: 20, lat: highlands.lat, lng: highlands.lng, facilityId: null };
  const facilities = facs.map((f) => ({ ...f, active: true }));
  const cfg = { drivingCostPerHour: 120, avgRoadMph: 35 };
  const est = suggestDump({ job, jobs: [job], facilities, settings: cfg, estTons: 3 });
  assert(est.driveSource === "offline", "no live legs -> offline estimate");
  const live = suggestDump({ job, jobs: [job], facilities, settings: cfg, estTons: 3, liveLegs: { source: "osrm", legs: Object.fromEntries(facilities.map((f) => [f.id, { minutes: 40, miles: 25 }])) } });
  assert(live.driveSource === "osrm" && live.best.roundedMinutes === 40 && live.best.roadMiles === 25, "live legs replace minutes/miles");
  assert(Math.abs(live.best.driveCost - (40 / 60) * 120) < 0.01, "drive cost uses live minutes");

  console.log("live-routing-check ok");
} finally {
  child.kill();
  osrm.close();
  google.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
