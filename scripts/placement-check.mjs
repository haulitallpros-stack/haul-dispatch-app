// Placement pin: where the can should sit. Separate from the address pin, Fix pin, and routing.
import { spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parsePlacement } from "../server/placement.js";
import { satelliteMapConfig } from "../server/mapTiles.js";
import { hasPlacementPin, placementPayload } from "../client/src/placement.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "haul-placement-"));
const child = spawn(process.execPath, ["server/index.js"], {
  cwd: root,
  env: {
    ...process.env,
    DATA_DIR: dir,
    PORT: "0",
    GEOCODE_DISABLED: "1",
    NODE_ENV: "test",
    SEED_SAMPLE_DATA: "1",
    GEOCODE_MOCK_JSON: JSON.stringify({ "100 s broadway, denver, co 80209": { lat: 39.714655, lng: -104.98742 } }),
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
    const type = res.headers.get("content-type") || "";
    const text = await res.text();
    const data = type.includes("json") && text ? JSON.parse(text) : { raw: text };
    if (opts.raw) return { status: res.status, data };
    if (!res.ok) { const e = new Error(`${opts.method || "GET"} ${pathname} -> ${res.status} ${data?.error || text}`); e.status = res.status; throw e; }
    return data;
  };
}
function assert(c, m) { if (!c) throw new Error(m); }

try {
  const parsed = parsePlacement({ placementLat: 39.77, placementLng: -104.98, placementNote: "Left side of the driveway" });
  assert(parsed.placementLat === 39.77 && parsed.placementNote === "Left side of the driveway", "parse keeps a valid pin and note");
  const cleared = parsePlacement({ placementLat: null, placementLng: null, placementNote: "" }, { placement_lat: 1, placement_lng: 2, placement_note: "old" });
  assert(cleared.placementLat == null && cleared.placementLng == null, "clearing the pin stores nulls");
  let threw = false;
  try { parsePlacement({ placementLat: 120, placementLng: 0 }); } catch { threw = true; }
  assert(threw, "out-of-range placement is rejected");
  threw = false;
  try { parsePlacement({ placementNote: "x".repeat(201) }); } catch { threw = true; }
  assert(threw, "placement note is limited");
  assert(hasPlacementPin(39.7, -104.9) && !hasPlacementPin(null, null), "client pin helper");
  assert(placementPayload({ placementLat: "", placementLng: "", placementNote: "gate" }).placementLat == null, "blank pin is sent as empty");

  const tiles = satelliteMapConfig();
  assert(/basemap.nationalmap.gov/.test(tiles.tileUrl) && /U.S. Geological Survey/.test(tiles.attribution), "default satellite source is USGS National Map imagery");
  assert(!/key=|token=|api[_-]?key/i.test(tiles.tileUrl), "default tiles need no key");

  const admin = client();
  await admin("/api/auth/login", { method: "POST", body: { username: "admin", password: "dispatch" } });
  const state = await admin("/api/state");
  const sample = state.jobs.find((j) => j.id === "job-rino");
  assert(sample?.placementNote === "Alley side, not the street" && sample.placementLat != null, "sample drop-off has a placement pin");
  assert(sample.lat !== sample.placementLat || sample.lng !== sample.placementLng, "sample placement is not the address pin");

  const size20 = state.sizes.find((s) => s.yards === 20);
  const created = (await admin("/api/jobs", { method: "POST", body: {
    customerName: "Sample Placement", address: "100 S Broadway, Denver, CO 80209", jobType: "dropoff", sizeId: size20.id,
    scheduledDate: state.today, placementLat: 39.7148, placementLng: -104.9872, placementNote: "Left side of the driveway",
  } })).job;
  assert(created.placementNote === "Left side of the driveway" && created.placementLat === 39.7148, "office can save a placement pin");
  const addrLat = created.lat;
  const addrLng = created.lng;
  const moved = (await admin(`/api/jobs/${created.id}`, { method: "PATCH", body: {
    ...created, placementLat: 39.7149, placementLng: -104.9871, placementNote: "Right side",
  } })).job;
  assert(moved.placementNote === "Right side" && moved.lat === addrLat && moved.lng === addrLng, "moving the placement pin does not change the address pin");
  const wiped = (await admin(`/api/jobs/${created.id}`, { method: "PATCH", body: {
    ...moved, placementLat: null, placementLng: null, placementNote: "",
  } })).job;
  assert(wiped.placementLat == null && wiped.placementLng == null && wiped.placementNote === "", "office can clear the placement pin");
  assert(wiped.lat === addrLat && wiped.lng === addrLng, "clearing placement leaves the address pin");

  const rejected = await admin(`/api/jobs/${created.id}`, { method: "PATCH", body: { ...wiped, placementLat: 999, placementLng: 0 }, raw: true });
  assert(rejected.status === 400, "invalid placement coordinates are rejected");

  const pub = await fetch(`${base}/api/public/booking-requests`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Sample Booker", phone: "555-0199", address: "12 Sample St, Denver, CO",
      placementLat: 39.72, placementLng: -104.99, placementNote: "Behind the garage",
    }),
  });
  const pubBody = await pub.json();
  assert(pub.ok && pubBody.ok === true && Object.keys(pubBody).length === 1, "public booking returns only ok");
  const inbox = await admin("/api/booking-requests");
  const booked = inbox.requests.find((r) => r.name === "Sample Booker");
  assert(booked?.placementNote === "Behind the garage" && booked.placementLat === 39.72, "booking request keeps the placement pin");
  const jobsBefore = (await admin("/api/state")).jobs.length;
  const acc = await admin(`/api/booking-requests/${booked.id}/accept`, { method: "POST", body: {} });
  assert(acc.draft.placementNote === "Behind the garage" && acc.draft.placementLat === 39.72, "accept carries placement onto the job draft");
  assert((await admin("/api/state")).jobs.length === jobsBefore, "accepting a booking still does not create a job");
  const saved = (await admin("/api/jobs", { method: "POST", body: {
    customerName: acc.draft.customerName, address: acc.draft.address, notes: acc.draft.notes, scheduledDate: state.today,
    sizeId: size20.id, jobType: "dropoff", placementLat: acc.draft.placementLat, placementLng: acc.draft.placementLng, placementNote: acc.draft.placementNote,
  } })).job;
  assert(saved.placementNote === "Behind the garage", "saving the accepted draft writes the placement onto the job");

  const longNote = await fetch(`${base}/api/public/booking-requests`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Too Long", phone: "555-0101", address: "1 Main", placementNote: "n".repeat(201) }),
  });
  assert(longNote.status === 400, "public placement note is limited");

  const tokenJob = (await admin("/api/state")).jobs.find((j) => j.id === "job-highlands");
  const pubJob = await (await fetch(`${base}/api/public/jobs/${tokenJob.requestToken}`)).json();
  assert(pubJob.job.customerName && pubJob.job.address, "customer link still shows the stop");
  assert(!("customerPhone" in pubJob.job) && !("lat" in pubJob.job) && !("driverId" in pubJob.job), "public job payload stays limited");
  const asked = await fetch(`${base}/api/public/jobs/${tokenJob.requestToken}/requests`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind: "swap", note: "need a swap", placementLat: 39.7647, placementLng: -105.0108, placementNote: "Left of the garage" }),
  });
  assert(asked.status === 201, "customer request accepts an optional placement pin");
  const reqs = (await admin("/api/state")).requests;
  const mine = reqs.find((r) => r.note === "need a swap");
  assert(mine?.placementNote === "Left of the garage", "office sees the requested placement");
  await admin(`/api/requests/${mine.id}/approve`, { method: "POST" });
  const after = (await admin("/api/state")).jobs.find((j) => j.jobType === "swap" && /Customer asked for a swap/.test(j.notes) && j.placementNote === "Left of the garage");
  assert(after, "approving the customer request carries placement onto the new job");
  assert(after.lat !== after.placementLat || after.lng !== after.placementLng || after.lat == null, "approved placement did not replace a missing address pin with routing changes");

  const geo = await (await fetch(`${base}/api/public/geocode?q=nobody`)).json();
  assert(geo.lat == null && !geo.customers && !geo.results, "public geocode returns only coordinates");
  const cfg = await (await fetch(`${base}/api/public/map-config`)).json();
  assert(cfg.tileUrl && cfg.attribution, "public map config is available without login");
  const locateAnon = await fetch(`${base}/api/geocode/locate?q=100%20S%20Broadway`);
  assert(locateAnon.status === 401, "office locate still needs a login");

  const driver = client();
  await driver("/api/auth/login", { method: "POST", body: { driverId: "driver-maria", pin: "1234" } });
  const route = await driver("/api/my/route");
  const stop = (route.jobs || []).find((j) => j.id === "job-rino");
  if (stop) assert(stop.placementNote === "Alley side, not the street", "driver route includes the placement note");
  else assert(route.lockedJobs > 0, "driver route is locked until the pre-trip, and still loads");
  const officeStop = (await admin("/api/jobs/job-rino")).job;
  assert(officeStop.placementNote === "Alley side, not the street", "office job payload includes the placement note");

  const raw = new DatabaseSync(path.join(dir, "haul.db"));
  const cols = raw.prepare("PRAGMA table_info(jobs)").all().map((c) => c.name);
  assert(cols.includes("placement_lat") && cols.includes("lat"), "placement columns were added beside the address pin");
  const can = raw.prepare("SELECT lat, lng, pin_manual FROM dumpsters WHERE id = 'dump-21-01'").get();
  assert(can, "can row still exists");
  raw.close();

  console.log("placement-check ok");
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  child.kill("SIGTERM");
}
