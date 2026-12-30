// Dispatch calendar: scheduled jobs, pending booking requests, office meetings/notes, and LEED cert expirations.
// Office only (routes use requireAdmin). No billing fields are returned.
import { randomBytes } from "node:crypto";
import { db } from "./db.js";
import { httpError, nowIso } from "./util.js";
import { generateRepeats, repeatLabel } from "./repeats.js";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const TYPES = ["meeting", "note"];

function validDate(value) {
  const s = String(value || "");
  if (!DATE_RE.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function cleanText(value, max, label) {
  const s = String(value ?? "").trim();
  if (s.length > max) throw httpError(400, `${label} is too long (max ${max} characters).`);
  return s;
}

function cleanTime(value, label) {
  const s = String(value ?? "").trim();
  if (!s) return "";
  if (!TIME_RE.test(s)) throw httpError(400, `${label} must be a time like 09:30.`);
  return s;
}

function mapItem(r) {
  return {
    id: r.id,
    itemType: r.item_type,
    title: r.title,
    itemDate: r.item_date,
    startTime: r.start_time || "",
    endTime: r.end_time || "",
    location: r.location || "",
    notes: r.notes || "",
    customerId: r.customer_id || null,
    customerName: r.customer_name || "",
    createdBy: r.created_by || "",
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

const ITEM_SELECT = `SELECT ci.*, c.name AS customer_name FROM calendar_items ci LEFT JOIN customers c ON c.id = ci.customer_id`;

export function getCalendarItem(id) {
  const row = db.prepare(`${ITEM_SELECT} WHERE ci.id = ?`).get(id);
  if (!row) throw httpError(404, "That calendar item was removed.");
  return mapItem(row);
}

function cleanItem(body, existing = null) {
  const pick = (key, fallback) => (body[key] !== undefined ? body[key] : fallback);
  const itemType = String(pick("itemType", existing?.itemType ?? "")).trim().toLowerCase();
  if (!TYPES.includes(itemType)) throw httpError(400, "Choose Meeting or Note.");
  const title = cleanText(pick("title", existing?.title ?? ""), 160, "Title");
  if (!title) throw httpError(400, "Add a title.");
  const itemDate = String(pick("itemDate", existing?.itemDate ?? "")).trim();
  if (!validDate(itemDate)) throw httpError(400, "Pick a valid date.");
  const startTime = cleanTime(pick("startTime", existing?.startTime ?? ""), "Start time");
  const endTime = cleanTime(pick("endTime", existing?.endTime ?? ""), "End time");
  if (startTime && endTime && endTime < startTime) throw httpError(400, "End time is before the start time.");
  const location = cleanText(pick("location", existing?.location ?? ""), 200, "Location");
  const notes = cleanText(pick("notes", existing?.notes ?? ""), 4000, "Notes");
  let customerId = pick("customerId", existing?.customerId ?? null);
  customerId = customerId ? String(customerId) : null;
  if (customerId && !db.prepare("SELECT id FROM customers WHERE id = ?").get(customerId)) throw httpError(400, "That customer was not found.");
  return { itemType, title, itemDate, startTime, endTime, location, notes, customerId };
}

export function createCalendarItem(body = {}, user = null) {
  const v = cleanItem(body);
  const id = `cal-${randomBytes(8).toString("hex")}`;
  const stamp = nowIso();
  db.prepare(`INSERT INTO calendar_items (id, item_type, title, item_date, start_time, end_time, location, notes, customer_id, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, v.itemType, v.title, v.itemDate, v.startTime, v.endTime, v.location, v.notes, v.customerId, user?.name || "", stamp, stamp);
  return getCalendarItem(id);
}

export function updateCalendarItem(id, body = {}) {
  const existing = getCalendarItem(id);
  const v = cleanItem(body || {}, existing);
  db.prepare(`UPDATE calendar_items SET item_type = ?, title = ?, item_date = ?, start_time = ?, end_time = ?, location = ?, notes = ?, customer_id = ?, updated_at = ? WHERE id = ?`)
    .run(v.itemType, v.title, v.itemDate, v.startTime, v.endTime, v.location, v.notes, v.customerId, nowIso(), id);
  return getCalendarItem(id);
}

export function deleteCalendarItem(id) {
  getCalendarItem(id);
  db.prepare("DELETE FROM calendar_items WHERE id = ?").run(id);
  return { ok: true, id };
}

export function calendarRange(query = {}) {
  const start = String(query.start || "").trim();
  const end = String(query.end || "").trim();
  if (!validDate(start) || !validDate(end)) throw httpError(400, "Pick a valid start and end date.");
  if (end < start) throw httpError(400, "The end date is before the start date.");
  const days = (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000;
  if (days > 62) throw httpError(400, "Choose a range of 62 days or less.");
  generateRepeats();

  const jobs = db.prepare(`
    SELECT j.id, j.scheduled_date, j.job_type, j.status, j.customer_name, j.address, j.notes, j.site_label,
      j.series_id, js.freq AS series_freq,
      s.label AS site_name, z.label AS size_label, z.yards AS size_yards, d.name AS driver_name
    FROM jobs j
    LEFT JOIN job_series js ON js.id = j.series_id
    LEFT JOIN customer_sites s ON s.id = j.site_id
    LEFT JOIN sizes z ON z.id = j.size_id
    LEFT JOIN drivers d ON d.id = j.driver_id
    WHERE j.scheduled_date >= ? AND j.scheduled_date <= ?
      AND NOT (j.status = 'scheduled' AND j.series_id IS NOT NULL AND js.status = 'paused')
      AND NOT (j.status = 'cancelled' AND j.cancelled_by = 'repeat-schedule')
    ORDER BY j.scheduled_date, j.route_order, j.created_at
  `).all(start, end).map((r) => ({
    id: r.id,
    scheduledDate: r.scheduled_date,
    jobType: r.job_type,
    status: r.status,
    customerName: r.customer_name,
    siteName: r.site_label || r.site_name || "",
    siteAddress: r.address,
    canSize: r.size_label || (r.size_yards ? `${r.size_yards} yard` : ""),
    driverName: r.driver_name || "",
    notes: r.notes || "",
    seriesId: r.series_id || null,
    repeatFreq: r.series_freq || null,
    repeatLabel: r.series_freq ? repeatLabel(r.series_freq) : "",
  }));

  const requests = db.prepare(`
    SELECT id, name, address, size_yards, desired_date, notes, status FROM booking_requests
    WHERE status = 'new' AND desired_date IS NOT NULL AND desired_date >= ? AND desired_date <= ?
    ORDER BY desired_date, created_at
  `).all(start, end).map((r) => ({
    id: r.id,
    desiredDate: r.desired_date,
    name: r.name,
    address: r.address || "",
    sizeYards: r.size_yards ?? null,
    notes: r.notes || "",
    status: r.status,
  }));

  const items = db.prepare(`${ITEM_SELECT} WHERE ci.item_date >= ? AND ci.item_date <= ?
    ORDER BY ci.item_date, (ci.start_time = ''), ci.start_time, ci.created_at`).all(start, end).map(mapItem);

  const certExpirations = db.prepare(`
    SELECT id, name, cert_number, cert_expires, facility_type FROM facilities
    WHERE active = 1 AND leed_certified = 1 AND cert_expires <> '' AND cert_expires >= ? AND cert_expires <= ?
    ORDER BY cert_expires, name
  `).all(start, end).map((r) => ({
    facilityId: r.id,
    facilityName: r.name,
    certNumber: r.cert_number || "",
    certExpires: r.cert_expires,
    facilityType: r.facility_type || "",
  }));

  return { start, end, jobs, requests, items, certExpirations };
}
