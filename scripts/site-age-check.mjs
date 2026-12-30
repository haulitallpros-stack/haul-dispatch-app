// Checks days-on-site color groups, Settings day limits, and that yard/dump/repair cans are not aged.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  matchesSiteAgeFilter,
  siteAgeDaysLabel,
  siteAgeGroup,
  siteAgePinColor,
  siteAgeRangeLabel,
} from "../client/src/siteAge.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "haul-site-age-"));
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
    const data = type.includes("json") ? await res.json() : { raw: true };
    if (opts.raw) return { status: res.status, data };
    if (!res.ok) { const e = new Error(`${opts.method || "GET"} ${pathname} -> ${res.status} ${data?.error || ""}`); e.status = res.status; throw e; }
    return data;
  };
}
function assert(c, m) { if (!c) throw new Error(m); }
async function status(p) { try { const r = await p; return r?.status ?? 200; } catch (e) { return e.status; } }
const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString();
const STATUS_COLORS = { in_yard: "#5a9a59", on_site: "#6f8aa1", at_dump: "#c9a24a", needs_repair: "#b61b00" };

try {
  const limits = { greenMax: 14, yellowMax: 30 };
  assert(siteAgeGroup({ status: "on_site", daysOnSite: 0 }, limits) === "green", "0 days is green");
  assert(siteAgeGroup({ status: "on_site", daysOnSite: 14 }, limits) === "green", "14 days is green");
  assert(siteAgeGroup({ status: "on_site", daysOnSite: 15 }, limits) === "yellow", "15 days is yellow");
  assert(siteAgeGroup({ status: "on_site", daysOnSite: 30 }, limits) === "yellow", "30 days is yellow");
  assert(siteAgeGroup({ status: "on_site", daysOnSite: 31 }, limits) === "red", "31 days is red");
  assert(siteAgeGroup({ status: "in_yard", daysOnSite: 40 }, limits) == null, "yard cans are not aged");
  assert(siteAgeGroup({ status: "at_dump", daysOnSite: 40 }, limits) == null, "dump cans are not aged");
  assert(siteAgeGroup({ status: "needs_repair", daysOnSite: 40 }, limits) == null, "repair cans are not aged");
  assert(siteAgeGroup({ status: "on_site", retired: true, daysOnSite: 40 }, limits) == null, "retired cans are not aged");
  assert(siteAgeDaysLabel({ status: "on_site", daysOnSite: 1 }) === "1 day on site", "singular day label");
  assert(siteAgeDaysLabel({ status: "on_site", daysOnSite: 12 }) === "12 days on site", "day count label");
  assert(siteAgeDaysLabel({ status: "in_yard", daysOnSite: 12 }) === "", "yard cans have no age label");
  assert(siteAgeRangeLabel("green", limits) === "0–14 days", "green range label");
  assert(siteAgeRangeLabel("yellow", limits) === "15–30 days", "yellow range label");
  assert(siteAgeRangeLabel("red", limits) === "31+ days", "red range label");
  assert(siteAgePinColor({ status: "on_site", daysOnSite: 20 }, limits, STATUS_COLORS) === "#e0a800", "on-site pin uses age color");
  assert(siteAgePinColor({ status: "in_yard", daysOnSite: 20 }, limits, STATUS_COLORS) === "#5a9a59", "yard pin keeps status color");
  assert(matchesSiteAgeFilter({ status: "on_site", daysOnSite: 20 }, "yellow", limits), "yellow filter keeps 20-day on-site can");
  assert(!matchesSiteAgeFilter({ status: "on_site", daysOnSite: 5 }, "yellow", limits), "yellow filter hides 5-day on-site can");
  assert(!matchesSiteAgeFilter({ status: "in_yard", daysOnSite: 20 }, "yellow", limits), "yellow filter hides yard cans");
  assert(matchesSiteAgeFilter({ status: "in_yard", daysOnSite: 20 }, "all", limits), "all-days filter keeps yard cans");
  assert(siteAgeGroup({ status: "on_site", daysOnSite: 8 }, { greenMax: 7, yellowMax: 21 }) === "yellow", "custom limits regroup 8 days as yellow");

  const admin = client();
  await admin("/api/auth/login", { method: "POST", body: { username: "admin", password: "dispatch" } });
  const anon = client();
  const maria = client();
  await maria("/api/auth/login", { method: "POST", body: { driverId: "driver-maria", pin: "1234" } });

  assert((await anon("/api/settings", { raw: true })).status === 401, "settings need a login");
  assert((await maria("/api/settings", { raw: true })).status === 403, "settings are office only");
  assert((await anon("/api/state", { raw: true })).status === 401, "state needs a login");

  let s = (await admin("/api/settings")).settings;
  assert(s.siteAgeGreenMax === 14 && s.siteAgeYellowMax === 30, "default day limits are 14 and 30");
  assert(s.requirePhotos === true, "photo requirement stays the only on/off setting");
  const st = await admin("/api/state");
  assert(st.settings.siteAgeGreenMax === 14 && st.settings.siteAgeYellowMax === 30, "office state carries the day limits");
  assert(st.dumpsters.every((d) => d.status === "in_yard"), "sample cans still start in the yard");

  const greenCan = st.dumpsters.find((d) => d.number === "21-01");
  const yellowCan = st.dumpsters.find((d) => d.number === "21-02");
  const redCan = st.dumpsters.find((d) => d.number === "21-03");
  const yardCan = st.dumpsters.find((d) => d.number === "21-04");
  await admin(`/api/dumpsters/${greenCan.id}`, { method: "PATCH", body: { status: "on_site", customerName: "Sample Green Site", address: "100 S Broadway, Denver, CO 80209", droppedAt: daysAgo(6) } });
  await admin(`/api/dumpsters/${yellowCan.id}`, { method: "PATCH", body: { status: "on_site", customerName: "Sample Yellow Site", address: "600 S Downing St, Denver, CO 80209", droppedAt: daysAgo(20) } });
  await admin(`/api/dumpsters/${redCan.id}`, { method: "PATCH", body: { status: "on_site", customerName: "Sample Red Site", address: "400 E 11th Ave, Denver, CO 80203", droppedAt: daysAgo(40) } });
  await admin(`/api/dumpsters/${yardCan.id}`, { method: "PATCH", body: { locationSince: daysAgo(40).slice(0, 10) } });

  const after = await admin("/api/state");
  const g = after.dumpsters.find((d) => d.id === greenCan.id);
  const y = after.dumpsters.find((d) => d.id === yellowCan.id);
  const r = after.dumpsters.find((d) => d.id === redCan.id);
  const yard = after.dumpsters.find((d) => d.id === yardCan.id);
  assert(g.status === "on_site" && g.daysOnSite >= 5 && g.daysOnSite <= 7, "green can uses existing days-on-site count: " + g.daysOnSite);
  assert(y.status === "on_site" && y.daysOnSite >= 19 && y.daysOnSite <= 21, "yellow can uses existing days-on-site count: " + y.daysOnSite);
  assert(r.status === "on_site" && r.daysOnSite >= 39 && r.daysOnSite <= 41, "red can uses existing days-on-site count: " + r.daysOnSite);
  assert(yard.status === "in_yard" && yard.daysOnSite >= 38, "yard can still reports days at location");
  const liveLimits = { greenMax: after.settings.siteAgeGreenMax, yellowMax: after.settings.siteAgeYellowMax };
  assert(siteAgeGroup(g, liveLimits) === "green" && siteAgeGroup(y, liveLimits) === "yellow" && siteAgeGroup(r, liveLimits) === "red", "live cans group by days on site");
  assert(siteAgeGroup(yard, liveLimits) == null, "live yard can is not aged");

  const saved = (await admin("/api/settings", { method: "PATCH", body: { siteAgeGreenMax: 7, siteAgeYellowMax: 21 } })).settings;
  assert(saved.siteAgeGreenMax === 7 && saved.siteAgeYellowMax === 21, "custom day limits saved");
  assert((await admin("/api/state")).settings.siteAgeGreenMax === 7, "office state picks up saved day limits");
  assert(siteAgeGroup(g, { greenMax: 7, yellowMax: 21 }) === "green", "6 days stays green after custom limits");
  assert(siteAgeGroup(y, { greenMax: 7, yellowMax: 21 }) === "yellow", "20 days stays yellow after custom limits");

  assert((await status(admin("/api/settings", { method: "PATCH", body: { siteAgeGreenMax: 21, siteAgeYellowMax: 21 }, raw: true }))) === 400, "equal limits rejected");
  assert((await status(admin("/api/settings", { method: "PATCH", body: { siteAgeGreenMax: 30, siteAgeYellowMax: 10 }, raw: true }))) === 400, "yellow below green rejected");
  assert((await status(admin("/api/settings", { method: "PATCH", body: { siteAgeGreenMax: -1 }, raw: true }))) === 400, "negative green rejected");
  assert((await status(admin("/api/settings", { method: "PATCH", body: { siteAgeYellowMax: 14.5 }, raw: true }))) === 400, "fractional yellow rejected");
  assert((await status(admin("/api/settings", { method: "PATCH", body: { siteAgeGreenMax: "" }, raw: true }))) === 400, "blank green rejected");
  assert((await status(admin("/api/settings", { method: "PATCH", body: { siteAgeYellowMax: 4000 }, raw: true }))) === 400, "too-large yellow rejected");
  assert((await status(maria("/api/settings", { method: "PATCH", body: { siteAgeGreenMax: 10, siteAgeYellowMax: 20 }, raw: true }))) === 403, "driver cannot change day limits");
  const still = (await admin("/api/settings")).settings;
  assert(still.siteAgeGreenMax === 7 && still.siteAgeYellowMax === 21, "rejected limits leave the saved values");

  await admin("/api/settings", { method: "PATCH", body: { siteAgeGreenMax: 14, siteAgeYellowMax: 30 } });
  const pinned = await admin(`/api/dumpsters/${greenCan.id}/pin`, { method: "POST", body: { lat: 39.714655, lng: -104.98742 } });
  assert(pinned.ok === true, "Fix pin still works on an aged on-site can");
  const pinnedCan = (await admin("/api/state")).dumpsters.find((d) => d.id === greenCan.id);
  assert(pinnedCan.pinManual === true && Math.abs(pinnedCan.lat - 39.714655) < 1e-6, "manual pin saved on aged can");

  console.log("site-age-check ok");
} catch (err) {
  console.error(err); console.error(err.stack);
  console.error(logs);
  process.exitCode = 1;
} finally {
  child.kill("SIGTERM");
  setTimeout(() => process.exit(process.exitCode || 0), 200);
}
