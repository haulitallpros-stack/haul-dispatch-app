// Repeating jobs: weekly / every 2 weeks / monthly series that put upcoming loads on the board.
// Dates are company-calendar days (Pacific). Generation is idempotent: one job per series + occurrence date.
import { randomBytes, randomUUID } from "node:crypto";
import { db } from "./db.js";
import {
  JOB_TYPES,
  addDays,
  assertDate,
  assertEnum,
  companyToday,
  daysBetween,
  httpError,
  normAddress,
  nowIso,
  text,
} from "./util.js";
import { placementAfterAddressChange } from "./placement.js";

export const REPEAT_FREQS = ["weekly", "biweekly", "monthly"];
export const HORIZON_DAYS = 84; // 12 weeks ahead of company today
const FREQ_LABEL = { weekly: "Every week", biweekly: "Every 2 weeks", monthly: "Every month" };

export function repeatLabel(freq) {
  return FREQ_LABEL[freq] || "";
}

function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function ymd(year, month, day) {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function clampMonthDate(year, month, monthDay) {
  return ymd(year, month, Math.min(monthDay, daysInMonth(year, month)));
}

// Occurrence dates for a series, inclusive of start and end bounds. Month-end anchors clamp
// (Jan 31 → Feb 28/29 → Mar 31) and then return to the original day when the month is long enough.
export function occurrenceDates(series, from, to) {
  const freq = series.freq || series.repeatFreq;
  const anchor = series.anchor_date || series.anchorDate;
  const endDate = series.end_date || series.endDate || "";
  if (!REPEAT_FREQS.includes(freq) || !anchor || !from || !to || to < from) return [];
  const last = endDate && endDate < to ? endDate : to;
  if (last < from || last < anchor) return [];
  const out = [];
  if (freq === "weekly" || freq === "biweekly") {
    const step = freq === "weekly" ? 7 : 14;
    let date = anchor;
    if (date < from) {
      const gap = daysBetween(anchor, from);
      date = addDays(anchor, Math.ceil(gap / step) * step);
    }
    while (date <= last) {
      if (date >= from && date >= anchor) out.push(date);
      date = addDays(date, step);
    }
    return out;
  }
  const monthDay = Number(anchor.slice(8, 10));
  let year = Number(anchor.slice(0, 4));
  let month = Number(anchor.slice(5, 7));
  for (let i = 0; i < 240; i += 1) {
    const date = clampMonthDate(year, month, monthDay);
    if (date > last) break;
    if (date >= anchor && date >= from && date <= last) out.push(date);
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return out;
}

function mapSeries(r) {
  if (!r) return null;
  return {
    id: r.id,
    status: r.status,
    freq: r.freq,
    freqLabel: repeatLabel(r.freq),
    anchorDate: r.anchor_date,
    endDate: r.end_date || "",
    customerName: r.customer_name,
    customerPhone: r.customer_phone,
    address: r.address,
    lat: r.lat,
    lng: r.lng,
    jobType: r.job_type,
    sizeId: r.size_id,
    notes: r.notes,
    driverId: r.driver_id,
    truckId: r.truck_id,
    facilityId: r.facility_id,
    customerId: r.customer_id,
    siteId: r.site_id,
    siteLabel: r.site_label || "",
    poNumber: r.po_number || "",
    returnYardId: r.return_yard_id,
    hourlyRate: r.hourly_rate,
    sample: !!r.sample,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function seriesRow(id) {
  return db.prepare("SELECT * FROM job_series WHERE id = ?").get(id);
}

export function getSeries(id) {
  const row = seriesRow(id);
  if (!row) throw httpError(404, "That repeat is not on file.");
  return decorateSeries(mapSeries(row));
}

function decorateSeries(series) {
  const today = companyToday();
  const next = db.prepare(
    `SELECT scheduled_date FROM jobs WHERE series_id = ? AND status IN ('scheduled','en_route') AND scheduled_date >= ?
     ORDER BY scheduled_date LIMIT 1`,
  ).get(series.id, today);
  const upcoming = series.status === "paused" ? 0 : db.prepare(
    `SELECT COUNT(*) AS n FROM jobs WHERE series_id = ? AND status IN ('scheduled','en_route') AND scheduled_date >= ?`,
  ).get(series.id, today).n;
  const size = series.sizeId ? db.prepare("SELECT label FROM sizes WHERE id = ?").get(series.sizeId) : null;
  return {
    ...series,
    sizeLabel: size?.label || "",
    nextDate: next?.scheduled_date || null,
    upcomingCount: upcoming,
  };
}

export function listSeries() {
  generateRepeats();
  return db.prepare("SELECT * FROM job_series ORDER BY status = 'stopped', status = 'paused', customer_name, anchor_date").all()
    .map((r) => decorateSeries(mapSeries(r)));
}

function parseRepeat(input, fallbackDate) {
  const freq = String(input?.repeatFreq || input?.freq || "").trim();
  if (!freq || freq === "none") return null;
  assertEnum(freq, REPEAT_FREQS, "Repeat");
  const endRaw = input.repeatEndDate !== undefined ? input.repeatEndDate : input.endDate;
  const endDate = endRaw ? assertDate(endRaw, "Repeat end date") : "";
  const anchor = assertDate(input.scheduledDate || fallbackDate, "Scheduled date");
  if (endDate && endDate < anchor) throw httpError(400, "The repeat end date is before the first job.");
  return { freq, endDate, anchorDate: anchor };
}

function templateFromJob(job) {
  return {
    customerName: job.customer_name || job.customerName,
    customerPhone: job.customer_phone || job.customerPhone || "",
    address: job.address,
    lat: job.lat ?? null,
    lng: job.lng ?? null,
    jobType: job.job_type || job.jobType,
    sizeId: job.size_id || job.sizeId || null,
    notes: job.notes || "",
    driverId: job.driver_id || job.driverId || null,
    truckId: job.truck_id || job.truckId || null,
    facilityId: job.facility_id || job.facilityId || null,
    customerId: job.customer_id || job.customerId || null,
    siteId: job.site_id || job.siteId || null,
    siteLabel: job.site_label || job.siteLabel || "",
    poNumber: job.po_number || job.poNumber || "",
    returnYardId: job.return_yard_id || job.returnYardId || null,
    hourlyRate: job.hourly_rate ?? job.hourlyRate ?? null,
    placementLat: job.placement_lat ?? job.placementLat ?? null,
    placementLng: job.placement_lng ?? job.placementLng ?? null,
    placementNote: job.placement_note || job.placementNote || "",
  };
}

function writeSeriesTemplate(id, t, stamp) {
  db.prepare(
    `UPDATE job_series SET customer_name=?, customer_phone=?, address=?, lat=?, lng=?, job_type=?, size_id=?, notes=?,
      driver_id=?, truck_id=?, facility_id=?, customer_id=?, site_id=?, site_label=?, po_number=?, return_yard_id=?,
      hourly_rate=?, placement_lat=?, placement_lng=?, placement_note=?, updated_at=? WHERE id=?`,
  ).run(
    t.customerName, t.customerPhone, t.address, t.lat, t.lng, t.jobType, t.sizeId, t.notes,
    t.driverId, t.truckId, t.facilityId, t.customerId, t.siteId, t.siteLabel, t.poNumber, t.returnYardId,
    t.hourlyRate, t.placementLat ?? null, t.placementLng ?? null, t.placementNote || "", stamp, id,
  );
}

function nextRouteOrder(date, driverId) {
  const row = db.prepare(
    "SELECT COALESCE(MAX(route_order), -1) AS m FROM jobs WHERE scheduled_date = ? AND ifnull(driver_id, '') = ?",
  ).get(date, driverId || "");
  return row.m + 1;
}

function canOnSite(series) {
  if (!["swap", "pickup_return", "straight_pickup"].includes(series.job_type || series.jobType)) return null;
  const siteId = series.site_id || series.siteId;
  const sizeId = series.size_id || series.sizeId;
  const address = series.address;
  let rows = [];
  if (siteId) {
    rows = db.prepare(
      "SELECT id, size_id FROM dumpsters WHERE retired = 0 AND status = 'on_site' AND site_id = ?",
    ).all(siteId);
  }
  if (!rows.length && address) {
    rows = db.prepare(
      "SELECT id, size_id, address FROM dumpsters WHERE retired = 0 AND status = 'on_site'",
    ).all().filter((c) => normAddress(c.address) === normAddress(address));
  }
  if (sizeId) rows = rows.filter((c) => c.size_id === sizeId);
  return rows.length === 1 ? rows[0].id : null;
}

const SYSTEM_SKIP = new Set(["schedule changed", "Repeat schedule changed"]);
const OWNER_SKIP = new Set(["canceled this job", "canceled this and future", "deleted", "moved this job only", "stopped"]);

export const HIDE_PAUSED_SQL = `NOT (
  j.status = 'scheduled'
  AND j.series_id IS NOT NULL
  AND EXISTS (SELECT 1 FROM job_series paused_s WHERE paused_s.id = j.series_id AND paused_s.status = 'paused')
)`;

function skipRow(seriesId, date) {
  return db.prepare("SELECT reason FROM job_series_skips WHERE series_id = ? AND occurrence_date = ?").get(seriesId, date);
}

function skipped(seriesId, date) {
  const row = skipRow(seriesId, date);
  if (!row) return false;
  return !SYSTEM_SKIP.has(row.reason);
}

function ownerSkipped(seriesId, date) {
  const row = skipRow(seriesId, date);
  return !!row && !SYSTEM_SKIP.has(row.reason);
}

function clearSystemSkip(seriesId, date) {
  const row = skipRow(seriesId, date);
  if (row && SYSTEM_SKIP.has(row.reason)) {
    db.prepare("DELETE FROM job_series_skips WHERE series_id = ? AND occurrence_date = ?").run(seriesId, date);
  }
}

function existingOccurrence(seriesId, date) {
  return db.prepare("SELECT id, status FROM jobs WHERE series_id = ? AND occurrence_date = ?").get(seriesId, date);
}

function jobHasRecords(jobId) {
  const tickets = db.prepare("SELECT COUNT(*) AS n FROM attachments WHERE job_id = ?").get(jobId).n;
  const trips = db.prepare("SELECT COUNT(*) AS n FROM dump_trips WHERE job_id = ?").get(jobId).n;
  return tickets + trips > 0;
}

function dropGeneratedJob(job) {
  if (!job || job.status === "done" || job.effect_applied || job.status === "en_route") return;
  if (job.series_detached) return;
  if (jobHasRecords(job.id)) {
    db.prepare(
      `UPDATE jobs SET status='cancelled', status_before_cancel=?, cancelled_at=?, cancel_reason=?, cancelled_by=?,
         released_dumpster_id=dumpster_id, released_empty_dumpster_id=empty_dumpster_id,
         dumpster_id=NULL, empty_dumpster_id=NULL, updated_at=? WHERE id=?`,
    ).run(job.status, nowIso(), "Repeat schedule changed", "repeat-schedule", nowIso(), job.id);
    return;
  }
  db.prepare("DELETE FROM notification_reads WHERE notification_id IN (SELECT id FROM notifications WHERE job_id = ?)").run(job.id);
  db.prepare("DELETE FROM notifications WHERE job_id = ?").run(job.id);
  db.prepare("DELETE FROM time_segments WHERE job_id = ?").run(job.id);
  db.prepare("DELETE FROM job_requests WHERE job_id = ?").run(job.id);
  db.prepare("DELETE FROM jobs WHERE id = ?").run(job.id);
}

function restoreSystemJob(job) {
  if (!job || job.status !== "cancelled") return;
  if (job.cancel_reason !== "Repeat schedule changed" && job.cancelled_by !== "repeat-schedule") return;
  db.prepare(
    `UPDATE jobs SET status='scheduled', status_before_cancel=NULL, cancelled_at=NULL, cancel_reason='', cancelled_by='',
       dumpster_id=COALESCE(dumpster_id, released_dumpster_id), empty_dumpster_id=COALESCE(empty_dumpster_id, released_empty_dumpster_id),
       released_dumpster_id=NULL, released_empty_dumpster_id=NULL, updated_at=? WHERE id=?`,
  ).run(nowIso(), job.id);
}

function insertOccurrence(series, date, today) {
  clearSystemSkip(series.id, date);
  const existing = existingOccurrence(series.id, date);
  if (existing) {
    const row = db.prepare("SELECT * FROM jobs WHERE id = ?").get(existing.id);
    restoreSystemJob(row);
    return null;
  }
  if (ownerSkipped(series.id, date)) return null;
  const id = randomUUID();
  const stamp = nowIso();
  // Future loads never reserve a specific can. On the day of the job, a swap/pickup uses whichever can is on site then.
  const dumpsterId = date === today ? canOnSite(series) : null;
  try {
    db.prepare(
      `INSERT INTO jobs (
        id, customer_name, customer_phone, address, lat, lng, job_type, size_id, scheduled_date, notes, driver_notes,
        driver_id, truck_id, dumpster_id, facility_id, status, route_order, effect_applied, completed_at, sample, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, 'scheduled', ?, 0, NULL, ?, ?, ?)`,
    ).run(
      id, series.customer_name, series.customer_phone, series.address, series.lat, series.lng, series.job_type, series.size_id,
      date, series.notes, series.driver_id, series.truck_id, dumpsterId, series.facility_id,
      nextRouteOrder(date, series.driver_id), series.sample ? 1 : 0, stamp, stamp,
    );
  } catch (err) {
    if (String(err.message).includes("UNIQUE")) return null;
    throw err;
  }
  db.prepare(
    `UPDATE jobs SET request_token = ?, customer_id = ?, site_id = ?, site_label = ?, po_number = ?, empty_dumpster_id = NULL,
      return_yard_id = ?, hourly_rate = ?, series_id = ?, occurrence_date = ?, series_detached = 0,
      placement_lat = ?, placement_lng = ?, placement_note = ? WHERE id = ?`,
  ).run(
    randomBytes(9).toString("hex"), series.customer_id, series.site_id, series.site_label || "", series.po_number || "",
    series.return_yard_id, series.hourly_rate, series.id, date,
    series.placement_lat ?? null, series.placement_lng ?? null, series.placement_note || "", id,
  );
  return id;
}

function fillTodayCans(today) {
  const jobs = db.prepare(
    `SELECT j.id, j.job_type, j.site_id, j.size_id, j.address, j.dumpster_id, s.job_type AS series_type
     FROM jobs j JOIN job_series s ON s.id = j.series_id
     WHERE j.scheduled_date = ? AND j.status IN ('scheduled','en_route') AND j.dumpster_id IS NULL
       AND j.job_type IN ('swap','pickup_return','straight_pickup') AND ifnull(j.series_detached, 0) = 0
       AND s.status = 'active'`,
  ).all(today);
  for (const job of jobs) {
    const canId = canOnSite(job);
    if (canId) db.prepare("UPDATE jobs SET dumpster_id = ?, updated_at = ? WHERE id = ? AND dumpster_id IS NULL").run(canId, nowIso(), job.id);
  }
}

let generating = false;

export function generateRepeats(now = new Date()) {
  if (generating) return { created: 0 };
  generating = true;
  const today = companyToday(now);
  const horizon = addDays(today, HORIZON_DAYS);
  let created = 0;
  db.exec("BEGIN IMMEDIATE");
  try {
    const seriesList = db.prepare("SELECT * FROM job_series WHERE status = 'active'").all();
    for (const series of seriesList) {
      syncSeriesJobs(series);
      const dates = occurrenceDates(series, today, horizon);
      for (const date of dates) {
        if (insertOccurrence(series, date, today)) created += 1;
      }
    }
    fillTodayCans(today);
    db.exec("COMMIT");
  } catch (err) {
    try { db.exec("ROLLBACK"); } catch { /* already closed */ }
    generating = false;
    throw err;
  }
  generating = false;
  return { created, today, horizon };
}

export function startRepeatScheduler() {
  const tick = () => {
    try { generateRepeats(); } catch (err) { console.error("Repeat jobs failed:", err.message); }
  };
  tick();
  const timer = setInterval(tick, 15 * 60 * 1000);
  timer.unref();
  return timer;
}

function attachJobToSeries(jobId, seriesId, occurrenceDate) {
  db.prepare("UPDATE jobs SET series_id = ?, occurrence_date = ?, series_detached = 0, updated_at = ? WHERE id = ?")
    .run(seriesId, occurrenceDate, nowIso(), jobId);
}

export function startSeriesFromJob(jobRow, input) {
  const parsed = parseRepeat(input, jobRow.scheduled_date);
  if (!parsed) return null;
  if (jobRow.series_id) return getSeries(jobRow.series_id);
  const id = input.seriesId && String(input.seriesId).trim() ? String(input.seriesId).trim() : randomUUID();
  const existing = seriesRow(id);
  if (existing) {
    attachJobToSeries(jobRow.id, id, jobRow.scheduled_date);
    generateRepeats();
    return getSeries(id);
  }
  const t = templateFromJob(jobRow);
  const stamp = nowIso();
  db.prepare(
    `INSERT INTO job_series (
      id, status, freq, anchor_date, end_date, customer_name, customer_phone, address, lat, lng, job_type, size_id, notes,
      driver_id, truck_id, facility_id, customer_id, site_id, site_label, po_number, return_yard_id, hourly_rate,
      placement_lat, placement_lng, placement_note, sample, created_at, updated_at
    ) VALUES (?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id, parsed.freq, parsed.anchorDate, parsed.endDate || null, t.customerName, t.customerPhone, t.address, t.lat, t.lng,
    t.jobType, t.sizeId, t.notes, t.driverId, t.truckId, t.facilityId, t.customerId, t.siteId, t.siteLabel, t.poNumber,
    t.returnYardId, t.hourlyRate, t.placementLat, t.placementLng, t.placementNote || "", jobRow.sample ? 1 : 0, stamp, stamp,
  );
  attachJobToSeries(jobRow.id, id, parsed.anchorDate);
  generateRepeats();
  return getSeries(id);
}

function unfinishedFuture(seriesId, fromDate) {
  return db.prepare(
    `SELECT * FROM jobs WHERE series_id = ? AND occurrence_date >= ? AND status IN ('scheduled','en_route')
     AND ifnull(effect_applied, 0) = 0 AND ifnull(series_detached, 0) = 0
     ORDER BY occurrence_date`,
  ).all(seriesId, fromDate);
}

function cancelOccurrence(job, reason, userName) {
  if (job.status === "done" || job.effect_applied) return;
  if (job.status === "cancelled") return;
  const stamp = nowIso();
  db.prepare(
    `UPDATE jobs SET status='cancelled', status_before_cancel=?, cancelled_at=?, cancel_reason=?, cancelled_by=?,
       released_dumpster_id=dumpster_id, released_empty_dumpster_id=empty_dumpster_id,
       dumpster_id=NULL, empty_dumpster_id=NULL, updated_at=? WHERE id=?`,
  ).run(job.status, stamp, reason || "", userName || "", stamp, job.id);
}

function skipDate(seriesId, date, reason) {
  db.prepare(
    "INSERT OR IGNORE INTO job_series_skips (series_id, occurrence_date, reason, created_at) VALUES (?, ?, ?, ?)",
  ).run(seriesId, date, reason || "", nowIso());
}

function applyTemplateToJob(job, series) {
  if (job.status === "done" || job.effect_applied) return;
  db.prepare(
    `UPDATE jobs SET customer_name=?, customer_phone=?, address=?, lat=?, lng=?, job_type=?, size_id=?, notes=?,
      driver_id=?, truck_id=?, facility_id=?, customer_id=?, site_id=?, site_label=?, po_number=?, return_yard_id=?,
      hourly_rate=?, placement_lat=?, placement_lng=?, placement_note=?, updated_at=? WHERE id=?`,
  ).run(
    series.customer_name, series.customer_phone, series.address, series.lat, series.lng, series.job_type, series.size_id, series.notes,
    series.driver_id, series.truck_id, series.facility_id, series.customer_id, series.site_id, series.site_label || "", series.po_number || "",
    series.return_yard_id, series.hourly_rate, series.placement_lat ?? null, series.placement_lng ?? null, series.placement_note || "", nowIso(), job.id,
  );
}

function seriesJobRows(seriesId) {
  return db.prepare("SELECT * FROM jobs WHERE series_id = ?").all(seriesId);
}

function syncSeriesJobs(series, { fromDate = null } = {}) {
  const today = companyToday();
  const horizon = addDays(today, HORIZON_DAYS);
  const wanted = new Set(occurrenceDates(series, series.anchor_date < today ? today : series.anchor_date, horizon));
  const keepFrom = fromDate || today;
  for (const job of seriesJobRows(series.id)) {
    if (job.series_detached) continue;
    if (job.status === "done" || job.effect_applied || job.status === "en_route") continue;
    const occ = job.occurrence_date || job.scheduled_date;
    const onSchedule = wanted.has(occ) && (!series.end_date || occ <= series.end_date);
    if (!onSchedule && (job.scheduled_date >= keepFrom || job.status === "cancelled")) {
      if (job.status === "cancelled" && job.cancel_reason !== "Repeat schedule changed" && job.cancelled_by !== "repeat-schedule") continue;
      dropGeneratedJob(job);
      clearSystemSkip(series.id, occ);
    } else if (onSchedule) {
      restoreSystemJob(job);
      clearSystemSkip(series.id, occ);
    }
  }
  if (series.status === "active") {
    for (const date of wanted) insertOccurrence(series, date, today);
  }
}

function clashOnOccurrence(seriesId, date, ignoreId) {
  const row = db.prepare("SELECT * FROM jobs WHERE series_id = ? AND occurrence_date = ?").get(seriesId, date);
  if (!row || row.id === ignoreId) return null;
  return row;
}

function shiftUnfinished(seriesId, fromOccurrence, delta, movedJobId) {
  if (!delta) return;
  const jobs = db.prepare(
    `SELECT * FROM jobs WHERE series_id = ? AND occurrence_date >= ? AND status IN ('scheduled','en_route')
     AND ifnull(effect_applied, 0) = 0 AND ifnull(series_detached, 0) = 0
     ORDER BY occurrence_date DESC`,
  ).all(seriesId, fromOccurrence);
  const planned = jobs.map((job) => ({
    job,
    nextOcc: addDays(job.occurrence_date || job.scheduled_date, delta),
    // The moved job's scheduled date was already written by updateJob.
    nextSched: job.id === movedJobId ? job.scheduled_date : addDays(job.scheduled_date, delta),
  }));
  for (const item of planned) {
    const clash = clashOnOccurrence(seriesId, item.nextOcc, item.job.id);
    if (!clash) continue;
    if (clash.status === "cancelled" && clash.cancel_reason !== "Repeat schedule changed" && clash.cancelled_by !== "repeat-schedule") {
      item.drop = true;
      continue;
    }
    if (clash.status === "done" || clash.effect_applied || clash.series_detached || clash.status === "en_route" || clash.status === "cancelled") {
      throw httpError(409, "That date already has a finished, started, or one-off job from this repeat. Pick another date.");
    }
  }
  for (const item of planned) {
    db.prepare("UPDATE jobs SET occurrence_date = ? WHERE id = ?").run(`tmp-${item.job.id}`, item.job.id);
  }
  for (const item of planned) {
    if (item.drop) {
      dropGeneratedJob({ ...item.job, occurrence_date: `tmp-${item.job.id}` });
      continue;
    }
    db.prepare("UPDATE jobs SET occurrence_date = ?, scheduled_date = ?, updated_at = ? WHERE id = ?")
      .run(item.nextOcc, item.nextSched, nowIso(), item.job.id);
  }
}

function textOf(value) {
  return value == null ? "" : String(value);
}

function seriesFieldsChanged(existing, input) {
  const series = existing.series_id ? seriesRow(existing.series_id) : null;
  const pairs = [
    ["customerName", existing.customer_name],
    ["customerPhone", existing.customer_phone],
    ["address", existing.address],
    ["jobType", existing.job_type],
    ["sizeId", existing.size_id],
    ["scheduledDate", existing.scheduled_date],
    ["notes", existing.notes],
    ["customerId", existing.customer_id],
    ["siteId", existing.site_id],
    ["poNumber", existing.po_number],
    ["returnYardId", existing.return_yard_id],
    ["placementLat", existing.placement_lat],
    ["placementLng", existing.placement_lng],
    ["placementNote", existing.placement_note],
  ];
  if (pairs.some(([key, current]) => input[key] !== undefined && textOf(input[key]) !== textOf(current))) return true;
  if (input.repeatFreq !== undefined) {
    const next = !input.repeatFreq || input.repeatFreq === "none" ? "" : String(input.repeatFreq);
    const cur = series?.freq || "";
    if (next !== cur) return true;
  }
  if (input.repeatEndDate !== undefined || input.endDate !== undefined) {
    const next = textOf(input.repeatEndDate !== undefined ? input.repeatEndDate : input.endDate);
    const cur = textOf(series?.end_date);
    if (next !== cur) return true;
  }
  return false;
}

function canFieldsChanged(existing, input) {
  if (input.dumpsterId !== undefined && textOf(input.dumpsterId) !== textOf(existing.dumpster_id)) return true;
  if (input.emptyDumpsterId !== undefined && textOf(input.emptyDumpsterId) !== textOf(existing.empty_dumpster_id)) return true;
  return false;
}

export function officeNeedsScope(existing, input, user) {
  if (!existing?.series_id || user.role !== "admin") return false;
  if (existing.status === "done" || existing.effect_applied) return false;
  if (input.repeatScope === "this" || input.repeatScope === "future") return false;
  return seriesFieldsChanged(existing, input);
}

export function requireScope(existing, input, user) {
  if (!officeNeedsScope(existing, input, user)) return input.repeatScope || "this";
  const err = httpError(409, "This job repeats. Choose whether to change just this one or this and the ones after it.");
  err.extra = { needsRepeatScope: true };
  throw err;
}

export function afterOfficeJobUpdate(existing, updatedRow, input, user) {
  if (user.role !== "admin") return;
  const finished = existing.status === "done" || existing.effect_applied;
  const scope = input.repeatScope === "future" ? "future" : "this";
  const parsed = input.repeatFreq !== undefined || input.repeatEndDate !== undefined
    ? parseRepeat({ ...input, scheduledDate: updatedRow.scheduled_date }, updatedRow.scheduled_date)
    : undefined;

  if (!existing.series_id) {
    if (!finished && parsed) startSeriesFromJob(updatedRow, { ...input, scheduledDate: updatedRow.scheduled_date });
    return;
  }

  const series = seriesRow(existing.series_id);
  if (!series) return;

  if (scope === "this") {
    const driverChanged = (input.driverId !== undefined && textOf(input.driverId) !== textOf(existing.driver_id))
      || (input.truckId !== undefined && textOf(input.truckId) !== textOf(existing.truck_id));
    if (seriesFieldsChanged(existing, input) || canFieldsChanged(existing, input) || driverChanged) {
      db.prepare("UPDATE jobs SET series_detached = 1, updated_at = ? WHERE id = ?").run(nowIso(), existing.id);
    }
    if (updatedRow.scheduled_date !== existing.scheduled_date) {
      skipDate(series.id, existing.occurrence_date || existing.scheduled_date, "moved this job only");
    }
    return;
  }

  // this and future: never rewrite finished jobs
  if (parsed === null && (input.repeatFreq === "none" || input.repeatFreq === "")) {
    stopSeries(series.id, { fromDate: existing.occurrence_date || existing.scheduled_date, user, keepJobId: existing.id });
    return;
  }

  const stamp = nowIso();
  const moved = updatedRow.scheduled_date !== existing.scheduled_date;
  const nextAnchor = moved ? updatedRow.scheduled_date : series.anchor_date;
  const fromOcc = moved ? updatedRow.scheduled_date : (existing.occurrence_date || existing.scheduled_date);
  const freq = parsed?.freq || series.freq;
  const endDate = parsed ? (parsed.endDate || null) : series.end_date;
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("UPDATE job_series SET freq = ?, anchor_date = ?, end_date = ?, updated_at = ? WHERE id = ?")
      .run(freq, nextAnchor, endDate, stamp, series.id);
    writeSeriesTemplate(series.id, templateFromJob(updatedRow), stamp);
    if (moved) {
      const delta = daysBetween(existing.scheduled_date, updatedRow.scheduled_date);
      shiftUnfinished(series.id, existing.occurrence_date || existing.scheduled_date, delta, existing.id);
    } else {
      db.prepare("UPDATE jobs SET series_detached = 0 WHERE id = ?").run(existing.id);
    }
    const fresh = seriesRow(series.id);
    syncSeriesJobs(fresh, { fromDate: companyToday() });
    for (const job of unfinishedFuture(series.id, fromOcc)) {
      if (job.id === existing.id) continue;
      applyTemplateToJob(job, fresh);
    }
    db.exec("COMMIT");
  } catch (err) {
    try { db.exec("ROLLBACK"); } catch { /* already closed */ }
    throw err;
  }
  generateRepeats();
}

export function afterCancel(job, input, user) {
  if (!job.series_id) return;
  const occurrence = job.occurrence_date || job.scheduled_date;
  const scope = user.role === "driver" ? "this" : (input?.repeatScope || "");
  if (user.role === "admin" && job.status !== "done" && !job.effect_applied && scope !== "this" && scope !== "future") {
    // cancelJob already ran; still record a skip so generation does not put it back.
  }
  if (scope === "future") {
    skipDate(job.series_id, occurrence, "canceled this and future");
    const later = db.prepare(
      `SELECT * FROM jobs WHERE series_id = ? AND occurrence_date > ? AND status IN ('scheduled','en_route') AND ifnull(effect_applied,0) = 0`,
    ).all(job.series_id, occurrence);
    for (const row of later) {
      cancelOccurrence(row, input?.reason || "Repeat canceled", user.name || "");
      skipDate(job.series_id, row.occurrence_date, "canceled this and future");
    }
    db.prepare("UPDATE job_series SET status = 'stopped', end_date = ?, updated_at = ? WHERE id = ?")
      .run(occurrence, nowIso(), job.series_id);
  } else {
    skipDate(job.series_id, occurrence, "canceled this job");
  }
}

export function beforeOfficeCancel(job, input, user) {
  if (!job.series_id || user.role !== "admin") return;
  if (job.status === "done" || job.effect_applied) return;
  if (input?.repeatScope === "this" || input?.repeatScope === "future") return;
  const err = httpError(409, "This job repeats. Choose whether to cancel just this one or this and the ones after it.");
  err.extra = { needsRepeatScope: true };
  throw err;
}

export function afterRestore(job) {
  if (!job.series_id) return;
  const occurrence = job.occurrence_date || job.scheduled_date;
  db.prepare("DELETE FROM job_series_skips WHERE series_id = ? AND occurrence_date = ?").run(job.series_id, occurrence);
}

export function afterDelete(job) {
  if (!job?.series_id) return;
  skipDate(job.series_id, job.occurrence_date || job.scheduled_date, "deleted");
}

export function pauseSeries(id) {
  const row = seriesRow(id);
  if (!row) throw httpError(404, "That repeat is not on file.");
  if (row.status === "stopped") throw httpError(400, "That repeat is already stopped.");
  db.prepare("UPDATE job_series SET status = 'paused', updated_at = ? WHERE id = ?").run(nowIso(), id);
  return getSeries(id);
}

export function resumeSeries(id) {
  const row = seriesRow(id);
  if (!row) throw httpError(404, "That repeat is not on file.");
  if (row.status === "stopped") throw httpError(400, "A stopped repeat cannot be resumed. Start a new repeat from a job.");
  const today = companyToday();
  db.prepare("UPDATE job_series SET status = 'active', updated_at = ? WHERE id = ?").run(nowIso(), id);
  for (const job of seriesJobRows(id)) {
    if (job.series_detached) continue;
    if (job.status === "scheduled" && job.scheduled_date < today && !job.effect_applied) dropGeneratedJob(job);
  }
  generateRepeats();
  return getSeries(id);
}

export function stopSeries(id, { fromDate = null, user = null, keepJobId = null } = {}) {
  const row = seriesRow(id);
  if (!row) throw httpError(404, "That repeat is not on file.");
  const today = companyToday();
  const from = fromDate || today;
  const jobs = db.prepare(
    `SELECT * FROM jobs WHERE series_id = ? AND occurrence_date >= ? AND status = 'scheduled' AND ifnull(effect_applied,0) = 0`,
  ).all(id, from);
  for (const job of jobs) {
    if (keepJobId && job.id === keepJobId) continue;
    cancelOccurrence(job, "Repeat stopped", user?.name || "Office");
    skipDate(id, job.occurrence_date, "stopped");
  }
  db.prepare("UPDATE job_series SET status = 'stopped', updated_at = ? WHERE id = ?").run(nowIso(), id);
  return getSeries(id);
}

export function updateSeries(id, input = {}) {
  const row = seriesRow(id);
  if (!row) throw httpError(404, "That repeat is not on file.");
  if (row.status === "stopped") throw httpError(400, "That repeat is stopped.");
  const stamp = nowIso();
  let freq = row.freq;
  if (input.freq !== undefined || input.repeatFreq !== undefined) {
    freq = assertEnum(input.freq || input.repeatFreq, REPEAT_FREQS, "Repeat");
  }
  let endDate = row.end_date;
  if (input.endDate !== undefined || input.repeatEndDate !== undefined) {
    const raw = input.endDate !== undefined ? input.endDate : input.repeatEndDate;
    endDate = raw ? assertDate(raw, "Repeat end date") : null;
  }
  let anchor = row.anchor_date;
  if (input.anchorDate || input.scheduledDate) {
    anchor = assertDate(input.anchorDate || input.scheduledDate, "Start date");
  }
  if (endDate && endDate < anchor) throw httpError(400, "The repeat end date is before the start date.");
  const t = {
    customerName: input.customerName !== undefined ? text(input.customerName, 120, { required: true, label: "Customer" }) : row.customer_name,
    customerPhone: input.customerPhone !== undefined ? text(input.customerPhone, 40, { label: "Phone" }) : row.customer_phone,
    address: input.address !== undefined ? text(input.address, 240, { required: true, label: "Address" }) : row.address,
    lat: row.lat,
    lng: row.lng,
    jobType: input.jobType !== undefined ? assertEnum(input.jobType, JOB_TYPES, "Job type") : row.job_type,
    sizeId: input.sizeId !== undefined ? input.sizeId || null : row.size_id,
    notes: input.notes !== undefined ? text(input.notes, 2000, { label: "Notes" }) : row.notes,
    driverId: input.driverId !== undefined ? input.driverId || null : row.driver_id,
    truckId: input.truckId !== undefined ? input.truckId || null : row.truck_id,
    facilityId: input.facilityId !== undefined ? input.facilityId || null : row.facility_id,
    customerId: input.customerId !== undefined ? input.customerId || null : row.customer_id,
    siteId: input.siteId !== undefined ? input.siteId || null : row.site_id,
    siteLabel: input.siteLabel !== undefined ? input.siteLabel : row.site_label,
    poNumber: input.poNumber !== undefined ? text(input.poNumber, 60, { label: "PO #" }) : row.po_number,
    returnYardId: input.returnYardId !== undefined ? input.returnYardId || null : row.return_yard_id,
    hourlyRate: input.hourlyRate !== undefined ? input.hourlyRate : row.hourly_rate,
    placementLat: input.placementLat !== undefined ? input.placementLat : row.placement_lat,
    placementLng: input.placementLng !== undefined ? input.placementLng : row.placement_lng,
    placementNote: input.placementNote !== undefined ? input.placementNote : (row.placement_note || ""),
  };
  const placed = placementAfterAddressChange(row, t.address, {
    placementLat: t.placementLat == null || t.placementLat === "" ? null : Number(t.placementLat),
    placementLng: t.placementLng == null || t.placementLng === "" ? null : Number(t.placementLng),
    placementNote: t.placementNote || "",
  });
  t.placementLat = placed.placementLat;
  t.placementLng = placed.placementLng;
  t.placementNote = placed.placementNote;
  const today = companyToday();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("UPDATE job_series SET freq = ?, anchor_date = ?, end_date = ?, updated_at = ? WHERE id = ?")
      .run(freq, anchor, endDate, stamp, id);
    writeSeriesTemplate(id, t, stamp);
    if (anchor !== row.anchor_date) {
      const delta = daysBetween(row.anchor_date, anchor);
      shiftUnfinished(id, today, delta, null);
    }
    syncSeriesJobs(seriesRow(id), { fromDate: today });
    for (const job of unfinishedFuture(id, today)) applyTemplateToJob(job, seriesRow(id));
    db.exec("COMMIT");
  } catch (err) {
    try { db.exec("ROLLBACK"); } catch { /* already closed */ }
    throw err;
  }
  if (seriesRow(id).status === "active") generateRepeats();
  return getSeries(id);
}

export function seriesJobs(id) {
  getSeries(id);
  return db.prepare(
    `SELECT id, scheduled_date, occurrence_date, status, customer_name, series_detached FROM jobs WHERE series_id = ? ORDER BY scheduled_date, created_at`,
  ).all(id).map((r) => ({
    id: r.id,
    scheduledDate: r.scheduled_date,
    occurrenceDate: r.occurrence_date,
    status: r.status,
    customerName: r.customer_name,
    detached: !!r.series_detached,
  }));
}
