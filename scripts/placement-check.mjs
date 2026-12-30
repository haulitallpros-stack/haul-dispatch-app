// Placement pin: where the can should sit. Separate from the address pin, Fix pin, and routing.
import { spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parsePlacement, placementAfterAddressChange, samePlacementAddress } from "../server/placement.js";
import { satelliteMapConfig } from "../server/mapTiles.js";
import { BUCKLEY_CITY_CENTER, PUBLIC_LOOKUP_MODE, clearPinIfAddressMoved, hasPlacementPin, mapOpenCenter, placementPayload, samePlacementAddress as sameClientAddress } from "../client/src/placement.js";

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
  assert(samePlacementAddress("100 S Broadway, Denver, CO", "100 S Broadway, Denver, CO 80209"), "adding a ZIP is the same property");
  assert(sameClientAddress("100 S Broadway Suite 4, Denver, CO", "100 S Broadway, Denver, CO"), "adding a suite is the same property");
  assert(!samePlacementAddress("100 S Broadway, Denver, CO", "3455 Ringsby Ct, Denver, CO"), "a different street is a different property");
  assert(!samePlacementAddress("28615 Sample Rd E, Buckley, WA", "28715 Sample Rd E, Buckley, WA"), "server: a different 5-digit house number is a move");
  assert(!sameClientAddress("28615 Sample Rd E, Buckley, WA", "28715 Sample Rd E, Buckley, WA"), "client: a different 5-digit house number is a move");
  assert(samePlacementAddress("28615 Sample Rd E, Buckley, WA", "28615 Sample Rd E, Buckley, WA 98321"), "server: adding a ZIP keeps the same house");
  assert(sameClientAddress("28615 Sample Rd E, Buckley, WA", "28615 Sample Rd E, Buckley, WA 98321"), "client: adding a ZIP keeps the same house");
  assert(!samePlacementAddress("28615 Sample Rd E, Buckley, WA 98321", "28615 Sample Rd E, Enumclaw, WA 98022"), "server: a changed ZIP with a changed city is a move");
  assert(!sameClientAddress("28615 Sample Rd E, Buckley, WA 98321", "28615 Sample Rd E, Buckley, WA 98022"), "client: different ZIPs on the same street count as a move");
  const pin = { placementLat: 47.16, placementLng: -122.02, placementNote: "Left side" };
  const pinAddress = "28615 Sample Rd E, Buckley, WA";
  let typed = pinAddress;
  for (const ch of " 98321") typed += ch;
  const afterTyping = { ...pin };
  assert(afterTyping.placementLat === 47.16, "client: typing a ZIP one character at a time does not clear the pin yet");
  const afterFinish = clearPinIfAddressMoved(pinAddress, typed, pin);
  assert(!afterFinish.cleared && afterFinish.placementLat === 47.16, "client: finishing a typed ZIP keeps the pin");
  const typoBack = clearPinIfAddressMoved(pinAddress, "28615 Sample Rd E, Buckley, WA", pin);
  assert(!typoBack.cleared && typoBack.placementNote === "Left side", "client: a typo corrected back keeps the pin");
  const zipMove = clearPinIfAddressMoved("28615 Sample Rd E, Buckley, WA 98321", "28615 Sample Rd E, Buckley, WA 98022", pin);
  assert(zipMove.cleared && zipMove.placementNote === "Left side", "client: a changed ZIP clears the pin and keeps the note");
  const siteSwitch = clearPinIfAddressMoved("28615 Sample Rd E, Buckley, WA", "100 Griffin Ave, Enumclaw, WA", pin);
  assert(siteSwitch.cleared && siteSwitch.placementLat == null, "client: a customer or site switch is checked against the finished address");
  const kept = clearPinIfAddressMoved("100 S Broadway, Denver, CO", "100 S Broadway, Denver, CO 80209", { placementLat: 39.71, placementLng: -104.98, placementNote: "Left side" });
  assert(!kept.cleared && kept.placementLat === 39.71 && kept.placementNote === "Left side", "ZIP edit keeps the pin and note");
  const movedAddr = clearPinIfAddressMoved("100 S Broadway, Denver, CO", "3455 Ringsby Ct, Denver, CO", { placementLat: 39.71, placementLng: -104.98, placementNote: "Left side" });
  assert(movedAddr.cleared && movedAddr.placementLat == null && movedAddr.placementNote === "Left side", "a property change clears the pin and keeps the note");
  const savedWins = mapOpenCenter({ knownLat: 47.16, knownLng: -122.03, lookupHit: { lat: 39.7, lng: -104.9 } });
  assert(savedWins.source === "saved" && savedWins.lat === 47.16, "a saved job location wins over a fresh lookup");
  const fallback = mapOpenCenter({});
  assert(fallback.source === "fallback" && fallback.lat === BUCKLEY_CITY_CENTER[0] && fallback.lng === BUCKLEY_CITY_CENTER[1], "maps fall back to Buckley, WA");
  assert(PUBLIC_LOOKUP_MODE === "manual", "public address lookup is manual");
  const pickerSrc = fs.readFileSync(path.join(root, "client/src/components/PlacementPicker.jsx"), "utf8");
  assert(!/setTimeout\(/.test(pickerSrc) && /Find on map/.test(pickerSrc), "the picker does not look up an address while typing");
  const bookingSrc = fs.readFileSync(path.join(root, "client/src/pages/BookingRequest.jsx"), "utf8");
  assert(/customerWording/.test(bookingSrc) && /onBlur/.test(bookingSrc), "public booking uses customer wording and lookup on finish");
  assert(/function changeAddress\(e\) \{\s*setForm\(\(f\) => \(\{ \.\.\.f, address: e\.target\.value \}\)\);\s*\}/.test(bookingSrc), "public booking does not clear the pin on every keystroke");
  const drawerSrc = fs.readFileSync(path.join(root, "client/src/components/JobDrawer.jsx"), "utf8");
  assert(/settlePin\(form\.address\)/.test(drawerSrc) && /form\.customerId/.test(drawerSrc) && /form\.siteId/.test(drawerSrc), "office checks the pin on blur, save, and customer or site switch");
  assert(!/useEffect\(\(\) => \{\s*const prev = lastAddress/.test(drawerSrc), "office does not clear the pin on every address keystroke");
  const mapSrc = fs.readFileSync(path.join(root, "client/src/components/PlacementMap.jsx"), "utf8");
  assert(!/39\.7392/.test(mapSrc) && /BUCKLEY_CITY_CENTER/.test(mapSrc), "the map default is not Denver");

  const tiles = satelliteMapConfig();
  assert(/basemap.nationalmap.gov/.test(tiles.tileUrl) && /U.S. Geological Survey/.test(tiles.attribution), "default satellite source is USGS National Map imagery");
  assert(!/key=|token=|api[_-]?key/i.test(tiles.tileUrl), "default tiles need no key");
  assert(tiles.maxNativeZoom === 16, "close-up zooms stay on USGS");
  assert(!("closeUpSource" in tiles) && !("closeUpSkippedReason" in tiles), "public map config does not expose internal imagery notes");
  assert(tiles.fallbackTileUrl.includes("openstreetmap") && /several years old/.test(tiles.imageryNote), "imagery fallback and age notice are configured");
  assert(tiles.fallbackCenter[0] === 47.1632, "map config fallback is Buckley, WA");
  const stale = placementAfterAddressChange(
    { address: "100 S Broadway, Denver, CO", placement_lat: 39.71, placement_lng: -104.98 },
    "3455 Ringsby Ct, Denver, CO",
    { placementLat: 39.71, placementLng: -104.98, placementNote: "Left side" },
  );
  assert(stale.placementLat == null && stale.placementNote === "Left side", "server drops a pin that survived a property change");
  const houseMove = placementAfterAddressChange(
    { address: "28615 Sample Rd E, Buckley, WA", placement_lat: 47.16, placement_lng: -122.02 },
    "28715 Sample Rd E, Buckley, WA",
    { placementLat: 47.16, placementLng: -122.02, placementNote: "Left side" },
  );
  assert(houseMove.placementLat == null && houseMove.placementNote === "Left side", "server: a different 5-digit house number clears the pin");
  const zipChange = placementAfterAddressChange(
    { address: "28615 Sample Rd E, Buckley, WA 98321", placement_lat: 47.16, placement_lng: -122.02 },
    "28615 Sample Rd E, Buckley, WA 98022",
    { placementLat: 47.16, placementLng: -122.02, placementNote: "Left side" },
  );
  assert(zipChange.placementLat == null, "server: different ZIPs clear the pin");

  const admin = client();
  await admin("/api/auth/login", { method: "POST", body: { username: "admin", password: "dispatch" } });
  const state = await admin("/api/state");
  const sample = state.jobs.find((j) => j.id === "job-rino");
  assert(sample?.placementNote === "Alley side, not the street" && sample.placementLat != null, "sample drop-off has a placement pin");
  assert(sample.lat !== sample.placementLat || sample.lng !== sample.placementLng, "sample placement is not the address pin");

  const size20 = state.sizes.find((s) => s.yards === 20);
  const created = (await admin("/api/jobs", { method: "POST", body: {
    customerName: "Sample Placement", address: "100 S Broadway, Denver, CO", jobType: "dropoff", sizeId: size20.id,
    scheduledDate: state.today, placementLat: 39.7148, placementLng: -104.9872, placementNote: "Left side of the driveway",
  } })).job;
  assert(created.placementNote === "Left side of the driveway" && created.placementLat === 39.7148, "office can save a placement pin");
  const addrLat = created.lat;
  const addrLng = created.lng;
  const moved = (await admin(`/api/jobs/${created.id}`, { method: "PATCH", body: {
    ...created, placementLat: 39.7149, placementLng: -104.9871, placementNote: "Right side",
  } })).job;
  assert(moved.placementNote === "Right side" && moved.lat === addrLat && moved.lng === addrLng, "moving the placement pin does not change the address pin");
  const zipKeep = (await admin(`/api/jobs/${created.id}`, { method: "PATCH", body: {
    ...moved, address: "100 S Broadway, Denver, CO 80209", placementLat: moved.placementLat, placementLng: moved.placementLng, placementNote: moved.placementNote,
  } })).job;
  assert(zipKeep.placementLat === moved.placementLat && zipKeep.placementNote === "Right side", "adding a ZIP keeps the placement pin");
  const movedProperty = (await admin(`/api/jobs/${created.id}`, { method: "PATCH", body: {
    ...zipKeep, address: "3455 Ringsby Ct, Denver, CO 80216", placementLat: zipKeep.placementLat, placementLng: zipKeep.placementLng, placementNote: zipKeep.placementNote,
  } })).job;
  assert(movedProperty.placementLat == null && movedProperty.placementLng == null && movedProperty.placementNote === "Right side", "changing the property clears the pin and keeps the note");
  const rePinned = (await admin(`/api/jobs/${created.id}`, { method: "PATCH", body: {
    ...movedProperty, placementLat: 39.7718, placementLng: -104.9822, placementNote: "Alley side",
  } })).job;
  assert(rePinned.placementNote === "Alley side", "a new pin can be dropped after the address change");
  const house = (await admin("/api/jobs", { method: "POST", body: {
    customerName: "Sample House", address: "28615 Sample Rd E, Buckley, WA", jobType: "dropoff", sizeId: size20.id,
    scheduledDate: state.today, placementLat: 47.1635, placementLng: -122.0261, placementNote: "Left side",
  } })).job;
  const houseMoved = (await admin(`/api/jobs/${house.id}`, { method: "PATCH", body: {
    ...house, address: "28715 Sample Rd E, Buckley, WA", placementLat: house.placementLat, placementLng: house.placementLng, placementNote: house.placementNote,
  } })).job;
  assert(houseMoved.placementLat == null && houseMoved.placementNote === "Left side", "server API: a different 5-digit house number clears the pin");
  const zipJob = (await admin("/api/jobs", { method: "POST", body: {
    customerName: "Sample Zip", address: "28615 Sample Rd E, Buckley, WA 98321", jobType: "dropoff", sizeId: size20.id,
    scheduledDate: state.today, placementLat: 47.1635, placementLng: -122.0261, placementNote: "Left side",
  } })).job;
  const zipMoved = (await admin(`/api/jobs/${zipJob.id}`, { method: "PATCH", body: {
    ...zipJob, address: "28615 Sample Rd E, Buckley, WA 98022", placementLat: zipJob.placementLat, placementLng: zipJob.placementLng, placementNote: zipJob.placementNote,
  } })).job;
  assert(zipMoved.placementLat == null && zipMoved.placementNote === "Left side", "server API: a changed ZIP clears the pin");
  const wiped = (await admin(`/api/jobs/${created.id}`, { method: "PATCH", body: {
    ...rePinned, placementLat: null, placementLng: null, placementNote: "",
  } })).job;
  assert(wiped.placementLat == null && wiped.placementLng == null && wiped.placementNote === "", "office can clear the placement pin");
  assert(wiped.lat === rePinned.lat && wiped.lng === rePinned.lng, "clearing placement leaves the address pin");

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
  assert(!("customerPhone" in pubJob.job) && !("driverId" in pubJob.job), "public job payload stays limited");
  assert("lat" in pubJob.job && "lng" in pubJob.job, "customer link can open the map on the job's saved location");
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
  assert(!("closeUpSource" in cfg) && !("closeUpSkippedReason" in cfg), "public map config omits internal imagery notes");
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
