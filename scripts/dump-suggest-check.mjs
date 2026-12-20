// Checks for dump facility pricing, hourly driving cost, cheapest-dump suggestions, and safe DB migration.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { suggestDump, defaultEstimatedTons } from "../client/src/dumpSuggest.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "haul-dump-suggest-"));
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
    if (opts.raw) return { status: res.status, data };
    if (!res.ok) { const e = new Error(`${opts.method || "GET"} ${pathname} -> ${res.status} ${data?.error || ""}`); e.status = res.status; throw e; }
    return data;
  };
}
function assert(c, m) { if (!c) throw new Error(m); }

try {
  const admin = client();
  await admin("/api/auth/login", { method: "POST", body: { username: "admin", password: process.env.ADMIN_PASSWORD || "dispatch" } });

  // 1. Settings: driving cost per hour & avg road speed
  const st0 = (await admin("/api/settings")).settings;
  assert(st0.drivingCostPerHour === 120, "sample DB seeds $120/hr driving cost");
  assert(st0.avgRoadMph === 35, "default road speed is 35 mph");

  const st1 = (await admin("/api/settings", { method: "PATCH", body: { drivingCostPerHour: 135, avgRoadMph: 30 } })).settings;
  assert(st1.drivingCostPerHour === 135 && st1.avgRoadMph === 30, "saves driving cost and road speed");
  await admin("/api/settings", { method: "PATCH", body: { drivingCostPerHour: 120, avgRoadMph: 35 } });

  // 2. Facilities: save default rate, min fee, and per-material rates including Not accepted
  const state0 = await admin("/api/state");
  const mats = state0.materials;
  const commingled = mats.find((m) => m.name === "Commingled");
  const wood = mats.find((m) => m.name === "Clean Wood");
  const metal = mats.find((m) => m.name === "Metal");
  assert(commingled && wood && metal, "materials present");

  const { facility: facClose } = await admin("/api/facilities", {
    method: "POST",
    body: {
      name: "Close Transfer",
      address: "1000 Close Way, Denver, CO",
      lat: 39.75,
      lng: -104.96,
      defaultRatePerTon: 95,
      defaultMinFee: 45,
      materialRates: {
        [wood.id]: { notAccepted: true },
        [metal.id]: { ratePerTon: 30, minFee: 10, notAccepted: false },
      },
    },
  });
  assert(facClose.defaultRatePerTon === 95 && facClose.defaultMinFee === 45, "saves default rate & min fee");
  assert(facClose.materialRates[wood.id]?.notAccepted === true, "saves Not accepted");
  assert(facClose.materialRates[metal.id]?.ratePerTon === 30 && facClose.materialRates[metal.id]?.minFee === 10, "saves material override");

  const { facility: facFar } = await admin("/api/facilities", {
    method: "POST",
    body: {
      name: "Budget Far Landfill",
      address: "9000 Far Rd, Aurora, CO",
      lat: 39.75,
      lng: -104.65,
      defaultRatePerTon: 50,
      defaultMinFee: 25,
      materialRates: {
        [wood.id]: { ratePerTon: 35, minFee: 20, notAccepted: false },
      },
    },
  });

  // Update via PATCH and confirm reload
  const { facility: facClose2 } = await admin(`/api/facilities/${facClose.id}`, {
    method: "PATCH",
    body: { defaultRatePerTon: 98, materialRates: { [wood.id]: { notAccepted: true }, [metal.id]: { ratePerTon: 28, minFee: 15, notAccepted: false } } },
  });
  assert(facClose2.defaultRatePerTon === 98 && facClose2.materialRates[metal.id]?.ratePerTon === 28, "PATCH updates facility pricing");

  // 3. Driver route payload carries settings, facilities pricing, and tonnageAverages
  const driver = client();
  await driver("/api/auth/login", { method: "POST", body: { driverId: "driver-maria", pin: "1234" } });
  // Complete pre-trip so driverRoute returns unlocked payload
  const today = state0.today;
  const r0 = await driver(`/api/my/route?date=${today}`);
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==";
  await driver("/api/inspections", {
    method: "POST",
    body: {
      truckId: "truck-1", odometer: 84200, confirmed: true, signatureImage: png,
      performedAt: new Date().toISOString(), clientId: `ds-${Date.now()}`,
      reviewedDefectIds: (r0.dvirReview?.["truck-1"] || []).map((d) => d.id),
      reviewConfirmed: true, reviewSignatureImage: png,
      results: r0.checklist.map((item) => ({ itemId: item.id, result: "pass", note: "" })),
    },
  });
  const route = await driver(`/api/my/route?date=${today}`);
  assert(route.settings.drivingCostPerHour === 120, "driver route includes drivingCostPerHour");
  const routeClose = route.facilities.find((f) => f.id === facClose.id);
  assert(routeClose && routeClose.defaultRatePerTon === 98 && routeClose.materialRates[wood.id]?.notAccepted === true, "driver route includes facility pricing");
  assert(route.tonnageAverages && typeof route.tonnageAverages === "object", "driver route includes tonnageAverages");

  // 4. Pure cost math verification
  const jobNoDump = { id: "j1", jobType: "pickup_return", sizeYards: 20, lat: 39.75, lng: -104.98, facilityId: null };
  const twoFacs = [facClose2, facFar];
  const cfg = { drivingCostPerHour: 120, avgRoadMph: 35 };

  // Light load (1t): Close Transfer ($98 dump + small drive) beats Budget Far Landfill ($50 dump + ~75 min round trip = ~$150 drive)
  const light = suggestDump({ job: jobNoDump, jobs: [jobNoDump], facilities: twoFacs, settings: cfg, materialId: commingled.id, estTons: 1 });
  assert(light && light.mode === "cost", "light load computes cost mode");
  assert(light.best.facility.id === facClose2.id, `light load (1t) picks closer facility (got ${light.best.facility.name})`);
  assert(/lower \$\/ton doesn't beat extra drive/.test(light.savingsText), `light load explains why closer won: ${light.savingsText}`);
  assert(light.legLabel === "round trip", "pickup_return uses round trip leg");

  // Heavy load (5t): Budget Far Landfill ($250 dump + ~$150 drive = ~$400) beats Close Transfer ($490 dump + ~$9 drive = ~$499)
  const heavy = suggestDump({ job: jobNoDump, jobs: [jobNoDump], facilities: twoFacs, settings: cfg, materialId: commingled.id, estTons: 5 });
  assert(heavy && heavy.mode === "cost", "heavy load computes cost mode");
  assert(heavy.best.facility.id === facFar.id, `heavy load (5t) picks farther cheaper facility (got ${heavy.best.facility.name})`);
  assert(/even with \d+ min extra drive/.test(heavy.savingsText), `heavy load shows extra-drive savings: ${heavy.savingsText}`);

  // Minimum fee enforcement: 0.2t @ $50/t = $10 -> clamped to $25 min fee
  const tiny = suggestDump({ job: jobNoDump, jobs: [jobNoDump], facilities: [facFar], settings: cfg, materialId: commingled.id, estTons: 0.2 });
  assert(tiny.best.dumpFee === 25, `min fee enforced (got ${tiny.best.dumpFee})`);

  // Material-specific rate & Not accepted filtering: Clean Wood excludes Close Transfer, uses $35/t at Budget Far Landfill
  const woodRes = suggestDump({ job: jobNoDump, jobs: [jobNoDump], facilities: twoFacs, settings: cfg, materialId: wood.id, estTons: 3 });
  assert(woodRes.options.length === 1 && woodRes.best.facility.id === facFar.id, "Not accepted excludes Close Transfer for Clean Wood");
  assert(woodRes.best.ratePerTon === 35 && woodRes.best.dumpFee === 105, "uses Clean Wood material override ($35/t)");

  // Route leg: straight_pickup with next stop vs last stop with yard
  const nextStop = { id: "j2", jobType: "dropoff", status: "scheduled", lat: 39.75, lng: -104.70 };
  const midJob = { id: "j1", jobType: "straight_pickup", status: "scheduled", sizeYards: 20, lat: 39.75, lng: -104.98, facilityId: null };
  const midRes = suggestDump({ job: midJob, jobs: [midJob, nextStop], facilities: twoFacs, settings: cfg, materialId: commingled.id, estTons: 2 });
  assert(midRes.legLabel === "via dump to next stop", "mid-route pickup uses leg via dump to next stop");
  const lastRes = suggestDump({ job: midJob, jobs: [midJob], facilities: twoFacs, yards: [{ name: "Main", isDefault: true, lat: 39.75, lng: -104.95 }], settings: cfg, materialId: commingled.id, estTons: 2 });
  assert(lastRes.legLabel === "via dump to yard", "last stop uses leg via dump to yard");

  // Pre-selected dump suppresses suggestion
  const preSelected = suggestDump({ job: { ...jobNoDump, facilityId: facClose2.id }, jobs: [jobNoDump], facilities: twoFacs, settings: cfg, estTons: 3 });
  assert(preSelected === null, "pre-selected facility suppresses suggestion");

  // Missing coordinates (null lat/lng) must never compute Null Island distances
  assert(suggestDump({ job: { ...jobNoDump, lat: null, lng: null }, facilities: twoFacs, settings: cfg }) === null, "null job coords suppress suggestion");

  // Dropoff / hourly suppress suggestion
  assert(suggestDump({ job: { ...jobNoDump, jobType: "dropoff" }, facilities: twoFacs, settings: cfg }) === null, "dropoff suppresses suggestion");
  assert(suggestDump({ job: { ...jobNoDump, jobType: "hourly" }, facilities: twoFacs, settings: cfg }) === null, "hourly suppresses suggestion");

  // Default estimated tons uses tonnageAverages first, then size fallback
  assert(defaultEstimatedTons({ sizeYards: 20, materialId: wood.id, tonnageAverages: { [`${wood.id}:20`]: 3.2 } }) === 3.2, "uses material+size historical average");
  assert(defaultEstimatedTons({ sizeYards: 15 }) === 2 && defaultEstimatedTons({ sizeYards: 20 }) === 2.5 && defaultEstimatedTons({ sizeYards: 30 }) === 3.5, "uses size-based defaults");

  // Graceful fallback when hourly rate is unset or facilities unpriced
  const noHourly = suggestDump({ job: jobNoDump, jobs: [jobNoDump], facilities: twoFacs, settings: { drivingCostPerHour: null, avgRoadMph: 35 }, estTons: 3 });
  assert(noHourly.mode === "closest" && noHourly.best.facility.id === facClose2.id, "no hourly rate falls back to closest facility");
  assert(noHourly.best.totalCost === null && noHourly.best.dumpFee === null, "fallback never fabricates $0 pricing");
  assert(/Facilities/.test(noHourly.fallbackNote) && /Settings/.test(noHourly.fallbackNote), "fallback shows helper note");

  const unpricedFacs = twoFacs.map((f) => ({ ...f, defaultRatePerTon: null, defaultMinFee: null, materialRates: {} }));
  const noPrices = suggestDump({ job: jobNoDump, jobs: [jobNoDump], facilities: unpricedFacs, settings: cfg, estTons: 3 });
  assert(noPrices.mode === "closest" && noPrices.best.facility.id === facClose2.id && noPrices.best.totalCost === null, "unpriced facilities fall back to closest without fake $0");

  // 5. Safe DB migration on an existing live-like database (no sample facilities, no pricing columns yet)
  const migDir = fs.mkdtempSync(path.join(os.tmpdir(), "haul-dump-mig-"));
  const migDbPath = path.join(migDir, "haul.db");
  const legacy = new DatabaseSync(migDbPath);
  legacy.exec(`
    CREATE TABLE facilities (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, address TEXT NOT NULL,
      phone TEXT NOT NULL DEFAULT '', hours TEXT NOT NULL DEFAULT '',
      materials TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
      lat REAL, lng REAL, active INTEGER NOT NULL DEFAULT 1,
      sample INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL
    );
    CREATE TABLE trucks (id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'available', notes TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1, sample INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL);
    INSERT INTO trucks VALUES ('t1', 'Unit 1', 'Roll-off', 'available', '', 1, 0, '2026-01-01T00:00:00Z');
    INSERT INTO facilities VALUES ('live-fac-1', 'Buckley Transfer', '123 Main St, Buckley, WA', '', '', '', 'Existing live facility', 47.16, -122.02, 1, 0, '2026-01-01T00:00:00Z');
  `);
  legacy.close();

  const migChild = spawn(process.execPath, ["-e", `
    import("./server/db.js").then(async ({ db }) => {
      const { listFacilities } = await import("./server/store.js");
      const { appSettings } = await import("./server/features.js");
      const facs = listFacilities();
      const st = appSettings();
      console.log(JSON.stringify({ facs, hourly: st.drivingCostPerHour, mph: st.avgRoadMph }));
    });
  `], {
    cwd: root,
    env: { ...process.env, DATA_DIR: migDir, NODE_ENV: "production", SEED_SAMPLE_DATA: "0", ADMIN_PASSWORD: "live-migration-check-password" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let migOut = "", migErr = "";
  migChild.stdout.on("data", (b) => { migOut += b; });
  migChild.stderr.on("data", (b) => { migErr += b; });
  const migCode = await new Promise((res) => migChild.on("exit", res));
  fs.rmSync(migDir, { recursive: true, force: true });
  assert(migCode === 0, `migration boot failed (${migCode}): ${migErr}`);
  const migJson = JSON.parse(migOut.trim().split("\n").pop());
  assert(migJson.facs.length === 1 && migJson.facs[0].id === "live-fac-1", "existing live facility preserved");
  assert(migJson.facs[0].defaultRatePerTon === null && migJson.facs[0].defaultMinFee === null, "existing live facility stays unpriced (no fake $0)");
  assert(migJson.hourly === null && migJson.mph === 35, "live DB drivingCostPerHour stays null until entered");

  console.log("dump-suggest-check ok");
} finally {
  child.kill();
  fs.rmSync(dir, { recursive: true, force: true });
}
