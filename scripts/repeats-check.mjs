// Repeat jobs: date rules, no duplicates, this vs future edits, pause/stop, swaps, auth.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const dateDir = fs.mkdtempSync(path.join(os.tmpdir(), "haul-repeat-dates-"));
process.env.DATA_DIR = dateDir;
process.env.NODE_ENV = "test";
process.env.SEED_SAMPLE_DATA = "0";
const { occurrenceDates, HORIZON_DAYS } = await import("../server/repeats.js");
const { addDays, companyToday } = await import("../server/util.js");

function assert(c, m) { if (!c) throw new Error(m); }

assert(HORIZON_DAYS === 84, "jobs are created 12 weeks ahead");

const weekly = occurrenceDates({ freq: "weekly", anchor_date: "2026-03-03" }, "2026-03-03", "2026-03-24");
assert(weekly.join(",") === "2026-03-03,2026-03-10,2026-03-17,2026-03-24", "weekly stays on the same weekday across DST start: " + weekly.join(","));

const biweekly = occurrenceDates({ freq: "biweekly", anchor_date: "2026-10-27" }, "2026-10-27", "2026-11-24");
assert(biweekly.join(",") === "2026-10-27,2026-11-10,2026-11-24", "every 2 weeks stays 14 days apart across DST end: " + biweekly.join(","));

const monthEnd = occurrenceDates({ freq: "monthly", anchor_date: "2026-01-31" }, "2026-01-31", "2026-04-30");
assert(monthEnd.join(",") === "2026-01-31,2026-02-28,2026-03-31,2026-04-30", "month-end clamps in February and returns to the 31st: " + monthEnd.join(","));

const leap = occurrenceDates({ freq: "monthly", anchor_date: "2028-01-31" }, "2028-01-31", "2028-03-31");
assert(leap.join(",") === "2028-01-31,2028-02-29,2028-03-31", "leap February keeps the 29th: " + leap.join(","));

const ended = occurrenceDates({ freq: "weekly", anchor_date: "2026-06-02", end_date: "2026-06-16" }, "2026-06-02", "2026-07-01");
assert(ended.join(",") === "2026-06-02,2026-06-09,2026-06-16", "end date is inclusive: " + ended.join(","));

assert(companyToday(new Date("2026-03-08T09:30:00Z")) === "2026-03-08", "company today uses Pacific time on the DST morning");
assert(companyToday(new Date("2026-03-08T07:30:00Z")) === "2026-03-07", "before Pacific midnight it is still the previous company day");

function startServer(dir, extraEnv = {}) {
  const child = spawn(process.execPath, ["server/index.js"], {
    cwd: root,
    env: { ...process.env, DATA_DIR: dir, PORT: "0", GEOCODE_DISABLED: "1", ROUTING_DISABLED: "1", NODE_ENV: "test", SEED_SAMPLE_DATA: "1", ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  child.stdout.on("data", (b) => { logs += b; });
  child.stderr.on("data", (b) => { logs += b; });
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("server did not start\n" + logs)), 15000);
    child.stdout.on("data", () => { const m = logs.match(/LISTENING (\d+)/); if (m) { clearTimeout(t); resolve({ child, base: `http://127.0.0.1:${m[1]}` }); } });
    child.on("exit", (c) => reject(new Error("server exited " + c + "\n" + logs)));
  });
}
function client(base) {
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
    if (!res.ok) { const e = new Error(`${opts.method || "GET"} ${pathname} -> ${res.status} ${data?.error || ""}`); e.status = res.status; e.data = data; throw e; }
    return data;
  };
}

function seriesJobs(db, seriesId) {
  return db.prepare("SELECT id, scheduled_date, occurrence_date, status, dumpster_id, empty_dumpster_id, notes, customer_name FROM jobs WHERE series_id = ? ORDER BY occurrence_date").all(seriesId);
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "haul-repeats-"));
let srv = await startServer(dir);
try {
  const anon = client(srv.base);
  const driver = client(srv.base);
  const admin = client(srv.base);
  await driver("/api/auth/login", { method: "POST", body: { driverId: "driver-maria", pin: "1234" } });
  await admin("/api/auth/login", { method: "POST", body: { username: "admin", password: process.env.ADMIN_PASSWORD || "dispatch" } });

  assert((await anon("/api/job-series", { raw: true })).status === 401, "repeats list needs a login");
  assert((await driver("/api/job-series", { raw: true })).status === 403, "drivers cannot manage repeats");
  assert((await anon("/api/public/booking-requests", { method: "POST", body: { name: "Pat", phone: "303-555-0100", address: "1 Main", sizeYards: 20, desiredDate: "2026-12-31", repeatFreq: "weekly" }, raw: true })).status === 201, "booking request still works");

  const st = await admin("/api/state");
  const today = st.today;
  const size = st.sizes.find((s) => s.yards === 20) || st.sizes[0];
  const size21 = st.sizes.find((s) => s.id === "size-20") || size;
  const can = st.dumpsters.find((c) => c.sizeId === size21.id && !c.retired && c.status === "in_yard");
  const emptyCan = st.dumpsters.find((c) => c.sizeId === size21.id && c.id !== can.id && !c.retired && c.status === "in_yard");

  const weeklyJob = (await admin("/api/jobs", { method: "POST", body: {
    id: "job-repeat-weekly-1",
    customerName: "Sample Repeat Weekly",
    address: "10 Repeat St, Puyallup, WA",
    jobType: "dropoff",
    sizeId: size.id,
    scheduledDate: today,
    notes: "Gate code 12",
    repeatFreq: "weekly",
  } })).job;
  assert(weeklyJob.seriesId && weeklyJob.repeatLabel === "Every week", "new job stores the weekly repeat");

  const listed = await admin("/api/job-series");
  const series = listed.series.find((s) => s.id === weeklyJob.seriesId);
  assert(series && series.status === "active", "repeat shows on the Repeats list");
  assert(listed.horizonDays === 84, "API reports the 12-week horizon");

  const db = new DatabaseSync(path.join(dir, "haul.db"));
  let rows = seriesJobs(db, weeklyJob.seriesId);
  const horizon = addDays(today, 84);
  assert(rows.length >= 12, "weekly series fills the board ahead of time, got " + rows.length);
  assert(rows.every((r) => r.scheduled_date >= today && r.scheduled_date <= horizon), "generated jobs stay between today and 12 weeks out");
  assert(rows.every((r) => r.notes === "Gate code 12"), "standing notes copy forward");
  assert(new Set(rows.map((r) => r.occurrence_date)).size === rows.length, "no duplicate occurrence dates");

  const again = (await admin("/api/jobs", { method: "POST", body: {
    id: "job-repeat-weekly-1",
    customerName: "Sample Repeat Weekly",
    address: "10 Repeat St, Puyallup, WA",
    jobType: "dropoff",
    sizeId: size.id,
    scheduledDate: today,
    repeatFreq: "weekly",
  } })).job;
  assert(again.id === weeklyJob.id, "retrying the same job id does not create a second job");
  await admin("/api/state");
  await admin("/api/state");
  rows = seriesJobs(db, weeklyJob.seriesId);
  const countAfterRetry = rows.length;

  const cal = await admin(`/api/calendar?start=${today}&end=${addDays(today, 20)}`);
  assert(cal.jobs.some((j) => j.seriesId === weeklyJob.seriesId && j.repeatLabel === "Every week"), "calendar shows repeating jobs ahead of time");

  const future = rows.find((r) => r.scheduled_date > today);
  const missingScope = await admin(`/api/jobs/${future.id}`, { method: "PATCH", body: { notes: "Changed" }, raw: true });
  assert(missingScope.status === 409 && missingScope.data.needsRepeatScope, "editing a repeat asks this vs future");

  await admin(`/api/jobs/${future.id}`, { method: "PATCH", body: { notes: "Only this Tuesday", repeatScope: "this" } });
  rows = seriesJobs(db, weeklyJob.seriesId);
  assert(rows.find((r) => r.id === future.id).notes === "Only this Tuesday", "this-only edit changes that job");
  assert(rows.filter((r) => r.id !== future.id && r.scheduled_date > today).every((r) => r.notes === "Gate code 12"), "this-only edit leaves later jobs alone");

  const later = rows.find((r) => r.scheduled_date > future.scheduled_date);
  await admin(`/api/jobs/${later.id}`, { method: "PATCH", body: { notes: "All later jobs", customerName: "Sample Repeat Weekly", repeatScope: "future" } });
  rows = seriesJobs(db, weeklyJob.seriesId);
  assert(rows.find((r) => r.id === later.id).notes === "All later jobs", "future edit changes the chosen job");
  assert(rows.filter((r) => r.scheduled_date > later.scheduled_date).every((r) => r.notes === "All later jobs"), "future edit changes jobs after it");
  assert(rows.find((r) => r.scheduled_date === today).notes === "Gate code 12", "future edit does not rewrite earlier jobs");

  const doneTarget = rows.find((r) => r.scheduled_date > later.scheduled_date);
  const finishCan = st.dumpsters.find((c) => c.sizeId === size.id && c.status === "in_yard" && !c.retired);
  await admin(`/api/jobs/${doneTarget.id}`, { method: "PATCH", body: { status: "done", dumpsterId: finishCan.id, repeatScope: "this" } });
  const afterDone = (await admin(`/api/jobs/${doneTarget.id}`)).job;
  assert(afterDone.status === "done", "office can finish a generated job");
  await admin(`/api/job-series/${weeklyJob.seriesId}`, { method: "PATCH", body: { notes: "Series note after finish" } });
  const finished = (await admin(`/api/jobs/${doneTarget.id}`)).job;
  assert(finished.status === "done" && finished.notes !== "Series note after finish", "finished jobs are never changed by a series edit");

  await admin(`/api/job-series/${weeklyJob.seriesId}/pause`, { method: "POST", body: {} });
  const pausedCount = seriesJobs(db, weeklyJob.seriesId).length;
  await admin("/api/state");
  assert(seriesJobs(db, weeklyJob.seriesId).length === pausedCount, "pause does not add more jobs");
  assert((await admin("/api/job-series")).series.find((s) => s.id === weeklyJob.seriesId).status === "paused", "pause is visible");
  await admin(`/api/job-series/${weeklyJob.seriesId}/resume`, { method: "POST", body: {} });
  assert((await admin("/api/job-series")).series.find((s) => s.id === weeklyJob.seriesId).status === "active", "resume turns the repeat back on");

  const cancelOne = seriesJobs(db, weeklyJob.seriesId).find((r) => r.status === "scheduled" && r.scheduled_date > today);
  const cancelAsk = await admin(`/api/jobs/${cancelOne.id}/cancel`, { method: "POST", body: { reason: "rain" }, raw: true });
  assert(cancelAsk.status === 409 && cancelAsk.data.needsRepeatScope, "canceling a repeat asks this vs future");
  await admin(`/api/jobs/${cancelOne.id}/cancel`, { method: "POST", body: { reason: "rain", repeatScope: "this" } });
  await admin("/api/state");
  assert(seriesJobs(db, weeklyJob.seriesId).filter((r) => r.occurrence_date === cancelOne.occurrence_date).length === 1, "canceled occurrence is not recreated");
  assert((await admin(`/api/jobs/${cancelOne.id}`)).job.status === "cancelled", "this-only cancel keeps that job canceled");

  // Catch-up: a weekly job that started 21 days ago should fill today and ahead, not the missed past dates.
  const pastStart = addDays(today, -21);
  const catchup = (await admin("/api/jobs", { method: "POST", body: {
    customerName: "Sample Catchup",
    address: "11 Catchup St, Puyallup, WA",
    jobType: "dropoff",
    sizeId: size.id,
    scheduledDate: pastStart,
    repeatFreq: "weekly",
  } })).job;
  const catchRows = seriesJobs(db, catchup.seriesId);
  assert(catchRows.some((r) => r.scheduled_date === pastStart), "the original past job stays");
  assert(!catchRows.some((r) => r.scheduled_date > pastStart && r.scheduled_date < today), "missed past dates are not filled in");
  assert(catchRows.some((r) => r.scheduled_date === today), "today is filled if it lands on the repeat");

  // Swap: later jobs do not keep the first can; on the day, the can on site is used.
  await admin(`/api/dumpsters/${can.id}/location`, { method: "POST", body: { placeKind: "site", address: "20 Swap Ave, Puyallup, WA", customerName: "Sample Repeat Swap" } });
  const swap = (await admin("/api/jobs", { method: "POST", body: {
    customerName: "Sample Repeat Swap",
    address: "20 Swap Ave, Puyallup, WA",
    jobType: "swap",
    sizeId: size21.id,
    scheduledDate: addDays(today, -7),
    dumpsterId: can.id,
    emptyDumpsterId: emptyCan.id,
    repeatFreq: "weekly",
  } })).job;
  const swapRows = seriesJobs(db, swap.seriesId);
  const laterSwaps = swapRows.filter((r) => r.scheduled_date > today);
  assert(laterSwaps.length > 0, "swap repeats appear ahead of time");
  assert(laterSwaps.every((r) => !r.dumpster_id && !r.empty_dumpster_id), "future swaps do not reserve cans weeks ahead");
  const todaySwap = swapRows.find((r) => r.scheduled_date === today);
  assert(todaySwap, "today's swap occurrence was created");
  assert(todaySwap.dumpster_id === can.id, "today's swap picks the can that is on site now");
  const futureSwapDates = new Set(laterSwaps.map((r) => r.scheduled_date));
  const booked = db.prepare(
    `SELECT scheduled_date FROM jobs WHERE status IN ('scheduled','en_route') AND (dumpster_id = ? OR empty_dumpster_id = ?) AND series_id = ?`,
  ).all(can.id, can.id, swap.seriesId);
  assert(booked.every((r) => !futureSwapDates.has(r.scheduled_date)), "future repeating swaps do not reserve the can");

  await admin(`/api/job-series/${swap.seriesId}/stop`, { method: "POST", body: {} });
  const stopped = seriesJobs(db, swap.seriesId);
  assert(stopped.filter((r) => r.scheduled_date >= today && r.status === "scheduled").length === 0, "stop cancels future jobs that have not started");
  assert((await admin("/api/job-series")).series.find((s) => s.id === swap.seriesId).status === "stopped", "stop is recorded");

  const bookingSeries = db.prepare("SELECT COUNT(*) AS n FROM job_series WHERE customer_name = 'Pat'").get().n;
  assert(bookingSeries === 0, "customer booking requests never create a repeat");

  db.close();
  srv.child.kill();
  srv = await startServer(dir);
  const admin2 = client(srv.base);
  await admin2("/api/auth/login", { method: "POST", body: { username: "admin", password: process.env.ADMIN_PASSWORD || "dispatch" } });
  await admin2("/api/state");
  const db2 = new DatabaseSync(path.join(dir, "haul.db"));
  assert(seriesJobs(db2, weeklyJob.seriesId).length === countAfterRetry, "restart does not duplicate repeating jobs");
  db2.close();

  console.log("repeats-check ok");
} finally {
  try { srv.child.kill(); } catch { /* already stopped */ }
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(dateDir, { recursive: true, force: true });
}
