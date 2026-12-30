// Hand-worked dumpster usage counts. Own server, throwaway data dir, sample data only.
import { spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "haul-usage-"));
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
    if (opts.raw) return { status: res.status, data, headers: res.headers, buf };
    if (!res.ok) { const e = new Error(`${opts.method || "GET"} ${pathname} -> ${res.status} ${data?.error || ""}`); e.status = res.status; throw e; }
    return data;
  };
}
function assert(c, m) { if (!c) throw new Error(m); }
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

try {
  const admin = client();
  await admin("/api/auth/login", { method: "POST", body: { username: "admin", password: "dispatch" } });
  const maria = client();
  await maria("/api/auth/login", { method: "POST", body: { driverId: "driver-maria", pin: "1234" } });

  const raw = new DatabaseSync(path.join(dir, "haul.db"));
  const usage = async (q) => (await admin(`/api/reports/period?${q}`)).report.usage;
  const can = (u, number) => u.cans.find((c) => c.number === number);

  // Tracking table and snapshot exist; existing cans have no created_at (in fleet for the whole period).
  assert(raw.prepare("SELECT value FROM settings WHERE key = 'can_status_tracking_v1'").get(), "tracking marker written");
  assert(raw.prepare("SELECT COUNT(*) AS n FROM dumpster_status_events WHERE source = 'snapshot'").get().n === 19, "every seed can is snapshotted");

  // ---- Hand-worked March 2024: drop Mar 1, straight pickup Mar 5, then sits in the yard ----
  // End-of-day rule: Mar 1-4 on site (4), Mar 5-31 idle (27), 1 load. 31 counted days.
  const stamp = (day) => `${day}T20:00:00.000Z`; // afternoon Pacific
  raw.prepare(
    `INSERT INTO jobs (id, customer_name, address, job_type, scheduled_date, status, dumpster_id, facility_id, effect_applied, completed_at, created_at, updated_at)
     VALUES (?, 'Usage Drop Co', '1 Test Rd', 'dropoff', '2024-03-01', 'done', 'dump-21-10', NULL, 1, ?, ?, ?)`,
  ).run("usage-drop-2110", stamp("2024-03-01"), stamp("2024-03-01"), stamp("2024-03-01"));
  raw.prepare(
    `INSERT INTO jobs (id, customer_name, address, job_type, scheduled_date, status, dumpster_id, facility_id, effect_applied, completed_at, created_at, updated_at)
     VALUES (?, 'Usage Drop Co', '1 Test Rd', 'straight_pickup', '2024-03-05', 'done', 'dump-21-10', 'fac-east', 1, ?, ?, ?)`,
  ).run("usage-pick-2110", stamp("2024-03-05"), stamp("2024-03-05"), stamp("2024-03-05"));
  raw.prepare("UPDATE dumpsters SET status = 'in_yard', location_since = '2024-03-05', dropped_at = NULL, rental_started_at = NULL WHERE id = 'dump-21-10'").run();
  raw.prepare("UPDATE dumpster_status_events SET status = 'in_yard', location_since = '2024-03-05', dropped_at = NULL, rental_started_at = NULL WHERE dumpster_id = 'dump-21-10' AND source = 'snapshot'").run();

  const march = await usage("period=month&month=2024-03");
  const c2110 = can(march, "21-10");
  assert(c2110.loads === 1, "March loads for 21-10: drop is not a load, pickup is 1: " + JSON.stringify(c2110));
  assert(c2110.onSiteDays === 4 && c2110.idleDays === 27 && c2110.unknownDays === 0, "March 21-10: 4 on site, 27 idle: " + JSON.stringify(c2110));
  assert(c2110.countedDays === 31 && c2110.historyComplete && c2110.historyEnough, "March has 31 counted days and complete history for 21-10");
  assert(march.historyEnough === false && march.fleet.inUseShare == null && march.headline === "Not enough history yet", "a thin March fleet does not show a confident in-use percent: " + JSON.stringify({ enough: march.historyEnough, share: march.fleet.inUseShare, headline: march.headline, known: march.fleet.knownDays, unknown: march.fleet.unknownDays }));
  assert(march.fleet.avgLoads == null && /not enough history/i.test(march.leastUsedNote), "thin history hides the average and the least-used ranking");
  assert(march.bySize.every((x) => x.historyEnough || x.inUseShare == null), "by-size percents follow the same history rule");

  // ---- Incomplete history: drop + pickup, but no yard date covering the rest of the month ----
  raw.prepare(
    `INSERT INTO jobs (id, customer_name, address, job_type, scheduled_date, status, dumpster_id, effect_applied, completed_at, created_at, updated_at)
     VALUES ('usage-drop-2111', 'Gap Co', '2 Test Rd', 'dropoff', '2024-03-01', 'done', 'dump-21-11', 1, ?, ?, ?)`,
  ).run(stamp("2024-03-01"), stamp("2024-03-01"), stamp("2024-03-01"));
  raw.prepare(
    `INSERT INTO jobs (id, customer_name, address, job_type, scheduled_date, status, dumpster_id, facility_id, effect_applied, completed_at, created_at, updated_at)
     VALUES ('usage-pick-2111', 'Gap Co', '2 Test Rd', 'straight_pickup', '2024-03-05', 'done', 'dump-21-11', 'fac-east', 1, ?, ?, ?)`,
  ).run(stamp("2024-03-05"), stamp("2024-03-05"), stamp("2024-03-05"));
  // Leave snapshot location_since as the seed date in the current year: days after the pickup stay unknown.
  const marchGap = await usage("period=month&month=2024-03");
  const c2111 = can(marchGap, "21-11");
  assert(c2111.loads === 1 && c2111.onSiteDays === 4 && c2111.idleDays === 1, "gap can: pickup day is idle, later days are not invented as idle: " + JSON.stringify(c2111));
  assert(c2111.unknownDays === 26, "gap can: Mar 6-31 unknown (26 days): " + c2111.unknownDays);
  assert(marchGap.historyComplete === false && marchGap.fleet.unknownDays >= 26, "fleet flags incomplete history");
  assert(marchGap.historyEnough === false && marchGap.headline === "Not enough history yet", "gap month does not show a confident percent");
  assert(marchGap.notes.some((n) => /not enough history/i.test(n) && /tracking started/i.test(n)), "note says there is not enough history yet and when tracking started");
  assert(marchGap.fleet.inUseShare == null && marchGap.fleet.avgLoads == null, "gap month hides percent and average loads");

  // ---- Swap Mar 10: full 21-12 on site since Mar 8, empty 21-13 arrives; pickup-and-return Mar 12 on 21-13 ----
  raw.prepare(
    `INSERT INTO jobs (id, customer_name, address, job_type, scheduled_date, status, dumpster_id, effect_applied, completed_at, created_at, updated_at)
     VALUES ('usage-drop-2112', 'Swap Co', '3 Test Rd', 'dropoff', '2024-03-08', 'done', 'dump-21-12', 1, ?, ?, ?)`,
  ).run(stamp("2024-03-08"), stamp("2024-03-08"), stamp("2024-03-08"));
  raw.prepare(
    `INSERT INTO jobs (id, customer_name, address, job_type, scheduled_date, status, dumpster_id, empty_dumpster_id, facility_id, effect_applied, completed_at, created_at, updated_at)
     VALUES ('usage-swap-2112', 'Swap Co', '3 Test Rd', 'swap', '2024-03-10', 'done', 'dump-21-12', 'dump-21-13', 'fac-east', 1, ?, ?, ?)`,
  ).run(stamp("2024-03-10"), stamp("2024-03-10"), stamp("2024-03-10"));
  raw.prepare(
    `INSERT INTO jobs (id, customer_name, address, job_type, scheduled_date, status, dumpster_id, facility_id, effect_applied, completed_at, created_at, updated_at)
     VALUES ('usage-pr-2113', 'Swap Co', '3 Test Rd', 'pickup_return', '2024-03-12', 'done', 'dump-21-13', 'fac-east', 1, ?, ?, ?)`,
  ).run(stamp("2024-03-12"), stamp("2024-03-12"), stamp("2024-03-12"));
  raw.prepare("UPDATE dumpsters SET status = 'in_yard', location_since = '2024-03-10', dropped_at = NULL WHERE id = 'dump-21-12'").run();
  raw.prepare("UPDATE dumpsters SET status = 'on_site', location_since = '2024-03-10', dropped_at = ?, rental_started_at = ?, customer_name = 'Swap Co', address = '3 Test Rd' WHERE id = 'dump-21-13'").run(stamp("2024-03-12"), stamp("2024-03-10"));
  raw.prepare("UPDATE dumpster_status_events SET status = 'in_yard', location_since = '2024-03-10', dropped_at = NULL, rental_started_at = NULL WHERE dumpster_id = 'dump-21-12' AND source = 'snapshot'").run();
  raw.prepare("UPDATE dumpster_status_events SET status = 'on_site', location_since = '2024-03-10', dropped_at = ?, rental_started_at = ? WHERE dumpster_id = 'dump-21-13' AND source = 'snapshot'").run(stamp("2024-03-12"), stamp("2024-03-10"));

  const march2 = await usage("period=month&month=2024-03");
  const full = can(march2, "21-12");
  const empty = can(march2, "21-13");
  // 21-12: Mar 8-9 on site (2), Mar 10-31 idle (22), 1 swap load. Mar 1-7 unknown (seed stretch does not cover them).
  assert(full.loads === 1 && full.onSiteDays === 2 && full.idleDays === 22, "swap full can: " + JSON.stringify(full));
  // 21-13: Mar 10-31 on site (22) because pickup-and-return keeps it on site; 1 load. Mar 1-9 unknown.
  assert(empty.loads === 1 && empty.onSiteDays === 22 && empty.idleDays === 0, "swap empty + pickup-and-return: " + JSON.stringify(empty));

  // ---- Manual location: place 21-09 on site Mar 20, back to yard Mar 22 ----
  raw.prepare(
    `INSERT INTO dumpster_location_history (id, dumpster_id, changed_at, place_kind, status, customer_name, address, drop_reset, dropped_at, prev_status)
     VALUES ('usage-loc-1', 'dump-21-09', ?, 'site', 'on_site', 'Manual Co', '4 Test Rd', 1, ?, 'in_yard')`,
  ).run(stamp("2024-03-20"), stamp("2024-03-20"));
  // Backdated drop: typed in on Mar 18, drop date Mar 16. Mar 16-17 count as on site.
  raw.prepare(
    `INSERT INTO dumpster_location_history (id, dumpster_id, changed_at, place_kind, status, customer_name, address, drop_reset, dropped_at, prev_status)
     VALUES ('usage-loc-back', 'dump-21-03', ?, 'site', 'on_site', 'Backdate Co', '5 Test Rd', 1, ?, 'in_yard')`,
  ).run(stamp("2024-03-18"), stamp("2024-03-16"));
  raw.prepare(
    `INSERT INTO dumpster_location_history (id, dumpster_id, changed_at, place_kind, status, customer_name, address, drop_reset, prev_status)
     VALUES ('usage-loc-back-yard', 'dump-21-03', ?, 'yard', 'in_yard', '', '', 0, 'on_site')`,
  ).run(stamp("2024-03-19"));
  raw.prepare("UPDATE dumpsters SET status = 'in_yard', location_since = '2024-03-19' WHERE id = 'dump-21-03'").run();
  raw.prepare("UPDATE dumpster_status_events SET status = 'in_yard', location_since = '2024-03-19', dropped_at = NULL WHERE dumpster_id = 'dump-21-03' AND source = 'snapshot'").run();
  raw.prepare(
    `INSERT INTO dumpster_location_history (id, dumpster_id, changed_at, place_kind, status, customer_name, address, drop_reset, prev_status)
     VALUES ('usage-loc-2', 'dump-21-09', ?, 'yard', 'in_yard', '', '', 0, 'on_site')`,
  ).run(stamp("2024-03-22"));
  raw.prepare("UPDATE dumpsters SET status = 'in_yard', location_since = '2024-03-22' WHERE id = 'dump-21-09'").run();
  raw.prepare("UPDATE dumpster_status_events SET status = 'in_yard', location_since = '2024-03-22', dropped_at = NULL WHERE dumpster_id = 'dump-21-09' AND source = 'snapshot'").run();
  const march3 = await usage("period=month&month=2024-03");
  const man = can(march3, "21-09");
  // Mar 20-21 on site (2), Mar 22-31 idle (10), loads 0. Mar 1-19 unknown.
  assert(man.loads === 0 && man.onSiteDays === 2 && man.idleDays === 10, "manual location days: " + JSON.stringify(man));
  const back = can(march3, "21-03");
  // Drop date Mar 16, typed Mar 18, yard Mar 19: Mar 16-18 on site (3), Mar 19-31 idle (13).
  assert(back.loads === 0 && back.onSiteDays === 3 && back.idleDays === 13, "backdated manual drop counts from the drop day: " + JSON.stringify(back));

  // ---- Repair: 15-02 in the shop from Mar 25 ----
  raw.prepare(
    `INSERT INTO dumpster_location_history (id, dumpster_id, changed_at, place_kind, status, customer_name, address, drop_reset, prev_status)
     VALUES ('usage-shop', 'dump-15-02', ?, 'yard', 'needs_repair', '', '', 0, 'in_yard')`,
  ).run(stamp("2024-03-25"));
  raw.prepare("UPDATE dumpsters SET status = 'needs_repair', location_since = '2024-03-25' WHERE id = 'dump-15-02'").run();
  raw.prepare("UPDATE dumpster_status_events SET status = 'needs_repair', location_since = '2024-03-25' WHERE dumpster_id = 'dump-15-02' AND source = 'snapshot'").run();
  const march4 = await usage("period=month&month=2024-03");
  const shop = can(march4, "15-02");
  assert(shop.shopDays === 7 && shop.idleDays === 0 && shop.onSiteDays === 0, "shop days Mar 25-31 are not idle: " + JSON.stringify(shop));

  // ---- Live tracking from today: drop, same-day pickup, pickup-and-return, repair, new can ----
  const drop = await admin("/api/jobs", { method: "POST", body: { customerName: "Today Drop", address: "10 Sample St", jobType: "dropoff", sizeId: "size-20", scheduledDate: today, dumpsterId: "dump-21-00" } });
  await admin(`/api/jobs/${drop.job.id}`, { method: "PATCH", body: { status: "done" } });
  const todayDrop = can(await usage(`period=day&date=${today}`), "21-00");
  assert(todayDrop.loads === 0 && todayDrop.onSiteDays === 1 && todayDrop.unknownDays === 0, "today drop: 0 loads, 1 on-site day: " + JSON.stringify(todayDrop));
  const todayUsage = await usage(`period=day&date=${today}`);
  assert(todayUsage.historyEnough && todayUsage.fleet.inUseShare != null && /%$/.test(todayUsage.headline), "a fully known day still shows an in-use percent: " + todayUsage.headline);

  const pick = await admin("/api/jobs", { method: "POST", body: { customerName: "Today Drop", address: "10 Sample St", jobType: "straight_pickup", sizeId: "size-20", scheduledDate: today, dumpsterId: "dump-21-00", facilityId: "fac-east" } });
  await admin(`/api/jobs/${pick.job.id}`, { method: "PATCH", body: { status: "done" } });
  const todayPick = can(await usage(`period=day&date=${today}`), "21-00");
  assert(todayPick.loads === 1 && todayPick.onSiteDays === 0 && todayPick.idleDays === 1, "same-day drop and pickup: end of day idle, 1 load: " + JSON.stringify(todayPick));

  const drop2 = await admin("/api/jobs", { method: "POST", body: { customerName: "Return Co", address: "11 Sample St", jobType: "dropoff", sizeId: "size-30", scheduledDate: today, dumpsterId: "dump-30-00" } });
  await admin(`/api/jobs/${drop2.job.id}`, { method: "PATCH", body: { status: "done" } });
  const pr = await admin("/api/jobs", { method: "POST", body: { customerName: "Return Co", address: "11 Sample St", jobType: "pickup_return", sizeId: "size-30", scheduledDate: today, dumpsterId: "dump-30-00", facilityId: "fac-east" } });
  await admin(`/api/jobs/${pr.job.id}`, { method: "PATCH", body: { status: "done" } });
  const todayPr = can(await usage(`period=day&date=${today}`), "30-00");
  assert(todayPr.loads === 1 && todayPr.onSiteDays === 1, "pickup-and-return keeps the can on site: " + JSON.stringify(todayPr));

  await admin("/api/dumpsters/dump-15-00", { method: "PATCH", body: { status: "needs_repair" } });
  const todayShop = can(await usage(`period=day&date=${today}`), "15-00");
  assert(todayShop.shopDays === 1 && todayShop.idleDays === 0, "repair today is a shop day: " + JSON.stringify(todayShop));

  await admin("/api/dumpsters/dump-21-01/location", { method: "POST", body: { placeKind: "site", customerName: "Manual Today", address: "12 Sample St", startCount: true } });
  const todayMan = can(await usage(`period=day&date=${today}`), "21-01");
  assert(todayMan.onSiteDays === 1 && todayMan.loads === 0, "manual location today puts the can on site: " + JSON.stringify(todayMan));

  const added = await admin("/api/dumpsters", { method: "POST", body: { number: "21-99", sizeId: "size-20", status: "in_yard" } });
  assert(added.dumpster.number === "21-99", "new can created");
  const monthNow = await usage("period=month");
  const newbie = can(monthNow, "21-99");
  assert(newbie && newbie.addedOn === today && newbie.countedDays === 1 && newbie.idleDays === 1, "can added today is counted only today: " + JSON.stringify(newbie));
  const marchNew = can(await usage("period=month&month=2024-03"), "21-99");
  assert(!marchNew, "can added today is left out of a past month");

  // Future days are not counted. Custom range today through today+3 counts only today.
  const [y, m, d] = today.split("-").map(Number);
  const plus3 = new Date(Date.UTC(y, m - 1, d + 3)).toISOString().slice(0, 10);
  const future = await usage(`period=custom&from=${today}&to=${plus3}`);
  assert(future.countedDays === 1 && future.includesFuture && future.cans.every((c) => c.countedDays <= 1), "future days in the range are not counted: " + JSON.stringify({ countedDays: future.countedDays, includesFuture: future.includesFuture }));
  const nextYear = String(Number(today.slice(0, 4)) + 1);
  const futureMonth = await usage(`period=month&month=${nextYear}-01`);
  assert(futureMonth.countedDays === 0 && futureMonth.fleet.knownDays === 0, "a future month has no can-days");

  // Low-history month: no confident percent, average, or least-used ranking.
  const live = await usage("period=month");
  assert(live.definitions.length >= 8 && live.definitions.some((x) => x.id === "unknown"), "plain definitions are included");
  assert(live.knownShareMin === 0.7, "known-share threshold is 70%");
  if (!live.historyEnough) {
    assert(live.fleet.inUseShare == null && live.headline === "Not enough history yet", "low-history month hides the percent: " + JSON.stringify({ headline: live.headline, share: live.fleet.inUseShare, known: live.fleet.knownDays, unknown: live.fleet.unknownDays }));
    assert(live.fleet.avgLoads == null && live.leastUsed.length === 0, "low-history month hides average loads and least-used ranking");
    assert(live.headlineNote.includes(today) || live.headlineNote.includes("Tracking started"), "low-history headline says when tracking started: " + live.headlineNote);
    assert(live.bySize.every((x) => x.inUseShare == null || x.historyEnough), "low-history sizes do not show a percent");
  }
  const dayLive = await usage(`period=day&date=${today}`);
  assert(dayLive.historyEnough && dayLive.fleet.inUseShare != null, "today has enough history for a percent");
  assert(dayLive.leastUsed.every((c) => /in the yard|on site|unknown|recorded/.test(c.wording)), "least-used wording names yard vs on-site days: " + JSON.stringify(dayLive.leastUsed));
  const outCan = dayLive.cans.find((c) => c.onSiteDays > c.idleDays && c.loads === 0);
  const yardCan = dayLive.cans.find((c) => c.idleDays > c.onSiteDays);
  if (outCan) assert(/out \d+ days?/.test(outCan.wording), "a can that stayed out is worded as out, not idle: " + outCan.wording);
  if (yardCan) assert(/in the yard/.test(yardCan.wording), "a yard can is worded as in the yard: " + yardCan.wording);
  assert(live.bySize.length >= 3 && live.trackedFrom === today, "size breakdown and tracking date");

  const monthly = (await admin("/api/reports/monthly")).report;
  assert(monthly.usage && monthly.usage.fleet.cans === live.fleet.cans, "monthly report carries the same usage section");

  const csv = await admin("/api/reports/export.csv?period=month", { raw: true });
  const csvText = csv.buf.toString();
  assert(csv.status === 200 && csvText.includes("Dumpster usage") && csvText.includes("Dumpster usage by can") && !/\$\d/.test(csvText.split("Dumpster usage")[1] || ""), "CSV includes dumpster usage and no dollar figures in that section");
  if (!live.historyEnough) {
    const usageCsv = csvText.split("Dumpster usage")[1] || "";
    assert(usageCsv.includes("Not enough history yet") && !/Share of can-days in use %,\d/.test(usageCsv), "CSV does not print a confident percent when history is thin");
  }
  const pdf = await admin("/api/reports/export.pdf?period=month", { raw: true });
  const pdfText = pdf.buf.toString("latin1");
  assert(pdf.status === 200 && pdf.buf.subarray(0, 5).toString() === "%PDF-" && pdfText.includes("Dumpster usage"), "PDF includes dumpster usage");
  if (!live.historyEnough) assert(pdfText.includes("Not enough history yet"), "PDF says there is not enough history yet");
  const dayCsv = await admin(`/api/reports/export.csv?period=day&date=${today}`, { raw: true });
  assert(dayCsv.buf.toString().includes("Share of can-days in use") && /Share of can-days in use,\d/.test(dayCsv.buf.toString()), "CSV still prints a percent when the day is fully known");

  let driverStatus = 0;
  try { await maria("/api/reports/period?period=month"); } catch (err) { driverStatus = err.status; }
  assert(driverStatus === 403, "drivers cannot open usage reports");

  raw.close();
  console.log("usage-check ok");
} catch (err) {
  console.error(err);
  console.error(logs);
  process.exitCode = 1;
} finally {
  child.kill("SIGTERM");
  setTimeout(() => process.exit(process.exitCode || 0), 200);
}
