// Feature batch: app settings (photo requirement), route suggestion, truck log, booking requests, report insights + exports.
import { randomUUID } from "node:crypto";
import { db } from "./db.js";
import { httpError, text, assertDate, companyToday } from "./util.js";
import { parsePlacement } from "./placement.js";
import { HIDE_PAUSED_SQL } from "./repeats.js";

const nowIso = () => new Date().toISOString();

// ---------- settings ----------
function setting(key) {
  return db.prepare("SELECT value FROM settings WHERE key = ?").get(key)?.value ?? null;
}
function setSetting(key, value) {
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, String(value));
}
// Photos at drop/pickup. ON keeps today's behavior (driver needs a proof photo). Default ON.
export function requirePhotos() {
  const v = setting("require_photos");
  return v == null ? true : v === "1";
}
export function drivingCostPerHour() {
  const raw = setting("driving_cost_per_hour");
  if (raw == null || raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}
export function avgRoadMph() {
  const raw = setting("avg_road_mph");
  if (raw == null || raw === "") return 35;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 5 && n <= 80 ? n : 35;
}
const SITE_AGE_GREEN_DEFAULT = 14;
const SITE_AGE_YELLOW_DEFAULT = 30;
const SITE_AGE_MAX_DAYS = 3650;
function readDayLimit(key, fallback) {
  const raw = setting(key);
  if (raw == null || raw === "") return fallback;
  const n = Number(raw);
  return Number.isInteger(n) ? n : fallback;
}
export function siteAgeLimits() {
  let greenMax = readDayLimit("site_age_green_max", SITE_AGE_GREEN_DEFAULT);
  let yellowMax = readDayLimit("site_age_yellow_max", SITE_AGE_YELLOW_DEFAULT);
  if (greenMax < 0 || yellowMax <= greenMax || greenMax > SITE_AGE_MAX_DAYS || yellowMax > SITE_AGE_MAX_DAYS) {
    greenMax = SITE_AGE_GREEN_DEFAULT;
    yellowMax = SITE_AGE_YELLOW_DEFAULT;
  }
  return { siteAgeGreenMax: greenMax, siteAgeYellowMax: yellowMax };
}
function parseDayLimit(value, label) {
  if (value === "" || value == null || typeof value === "boolean") throw httpError(400, `${label} must be a whole number of days from 0 to ${SITE_AGE_MAX_DAYS}.`);
  const n = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isInteger(n) || n < 0 || n > SITE_AGE_MAX_DAYS) throw httpError(400, `${label} must be a whole number of days from 0 to ${SITE_AGE_MAX_DAYS}.`);
  return n;
}
export function appSettings() {
  const yard = setting("route_start");
  let start = null;
  try { start = yard ? JSON.parse(yard) : null; } catch { start = null; }
  if (!start) start = defaultStart();
  const age = siteAgeLimits();
  return {
    requirePhotos: requirePhotos(),
    routeStart: start,
    drivingCostPerHour: drivingCostPerHour(),
    avgRoadMph: avgRoadMph(),
    siteAgeGreenMax: age.siteAgeGreenMax,
    siteAgeYellowMax: age.siteAgeYellowMax,
  };
}
function defaultStart() {
  const y = db.prepare("SELECT name, address, lat, lng FROM yards WHERE is_default = 1 LIMIT 1").get();
  return { label: y?.address || "Buckley, WA", lat: y?.lat ?? 47.1632, lng: y?.lng ?? -122.0268, source: "yard" };
}
export function updateSettings(input = {}) {
  if (input.requirePhotos !== undefined) setSetting("require_photos", input.requirePhotos ? "1" : "0");
  if (input.routeStart !== undefined) {
    const s = input.routeStart;
    if (s === null) db.prepare("DELETE FROM settings WHERE key = 'route_start'").run();
    else {
      const lat = Number(s.lat);
      const lng = Number(s.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw httpError(400, "Enter valid start coordinates.");
      setSetting("route_start", JSON.stringify({ label: text(s.label, 200, { label: "Start" }) || "Route start", lat, lng, source: "custom" }));
    }
  }
  if (input.drivingCostPerHour !== undefined) {
    const raw = input.drivingCostPerHour;
    if (raw === null || raw === "") db.prepare("DELETE FROM settings WHERE key = 'driving_cost_per_hour'").run();
    else {
      const n = Number(raw);
      if (!Number.isFinite(n) || n <= 0 || n > 10000) throw httpError(400, "Enter a driving cost per hour greater than 0.");
      setSetting("driving_cost_per_hour", Math.round(n * 100) / 100);
    }
  }
  if (input.avgRoadMph !== undefined) {
    const raw = input.avgRoadMph;
    if (raw === null || raw === "") db.prepare("DELETE FROM settings WHERE key = 'avg_road_mph'").run();
    else {
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 5 || n > 80) throw httpError(400, "Enter an average road speed between 5 and 80 mph.");
      setSetting("avg_road_mph", Math.round(n * 10) / 10);
    }
  }
  if (input.siteAgeGreenMax !== undefined || input.siteAgeYellowMax !== undefined) {
    const current = siteAgeLimits();
    const greenMax = input.siteAgeGreenMax !== undefined ? parseDayLimit(input.siteAgeGreenMax, "Green days") : current.siteAgeGreenMax;
    const yellowMax = input.siteAgeYellowMax !== undefined ? parseDayLimit(input.siteAgeYellowMax, "Yellow days") : current.siteAgeYellowMax;
    if (yellowMax <= greenMax) throw httpError(400, "Yellow days must be more than green days.");
    setSetting("site_age_green_max", greenMax);
    setSetting("site_age_yellow_max", yellowMax);
  }
  return appSettings();
}

// ---------- route suggestion ----------
export function milesBetween(a, b) {
  const R = 3958.8;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
// Nearest neighbor from the start, then a 2-opt pass to remove crossings. Straight-line distances.
export function suggestOrder(stops, start) {
  const located = stops.filter((s) => s.lat != null && s.lng != null);
  const missing = stops.filter((s) => s.lat == null || s.lng == null);
  const remaining = [...located];
  const route = [];
  let cur = start;
  while (remaining.length) {
    let best = 0;
    let bestD = Infinity;
    remaining.forEach((s, i) => {
      const d = milesBetween(cur, s);
      if (d < bestD) { bestD = d; best = i; }
    });
    cur = remaining[best];
    route.push(remaining.splice(best, 1)[0]);
  }
  const length = (r) => {
    let total = 0;
    let p = start;
    for (const s of r) { total += milesBetween(p, s); p = s; }
    return total;
  };
  let improved = true;
  let guard = 0;
  while (improved && guard++ < 50) {
    improved = false;
    for (let i = 0; i < route.length - 1; i++) {
      for (let k = i + 1; k < route.length; k++) {
        const cand = [...route.slice(0, i), ...route.slice(i, k + 1).reverse(), ...route.slice(k + 1)];
        if (length(cand) + 1e-9 < length(route)) { route.splice(0, route.length, ...cand); improved = true; }
      }
    }
  }
  // Stops without coordinates keep their place at the end, in their current order.
  return { jobIds: [...route, ...missing].map((s) => s.id), miles: Math.round(length(route) * 10) / 10, withoutLocation: missing.map((s) => s.id) };
}

export function suggestDriverOrder(driverId, date) {
  const day = date ? assertDate(date, "Date") : companyToday();
  const rows = db.prepare(`SELECT j.id, j.lat, j.lng, j.status FROM jobs j WHERE j.driver_id = ? AND j.scheduled_date = ? AND j.status != 'cancelled' AND ${HIDE_PAUSED_SQL} ORDER BY j.route_order, j.created_at`).all(driverId, day);
  const open = rows.filter((j) => j.status !== "done");
  const start = appSettings().routeStart;
  const s = suggestOrder(open, start);
  return { date: day, start, ...s, doneIds: rows.filter((j) => j.status === "done").map((j) => j.id) };
}

// Save a stop order. Driver may only reorder their own open stops for that day; done stops keep their slot.
export function saveDriverOrder(driverId, date, jobIds, source = "manual") {
  const day = assertDate(date, "Date");
  if (!Array.isArray(jobIds) || !jobIds.length) throw httpError(400, "List the stops in order.");
  const rows = db.prepare(`SELECT j.id, j.status, j.route_order FROM jobs j WHERE j.driver_id = ? AND j.scheduled_date = ? AND j.status != 'cancelled' AND ${HIDE_PAUSED_SQL}`).all(driverId, day);
  const open = new Set(rows.filter((j) => j.status !== "done").map((j) => j.id));
  const ids = jobIds.filter((id) => open.has(id));
  if (new Set(ids).size !== ids.length) throw httpError(400, "A stop was listed twice.");
  if (ids.length !== open.size) throw httpError(409, "The route changed. Refresh and try again.");
  const src = source === "suggested" ? "suggested" : "manual";
  // Done stops keep their numbers below the open ones.
  const done = rows.filter((j) => j.status === "done");
  db.exec("BEGIN");
  try {
    done.forEach((j, i) => db.prepare("UPDATE jobs SET route_order = ? WHERE id = ?").run(i, j.id));
    ids.forEach((id, i) => db.prepare("UPDATE jobs SET route_order = ?, route_order_source = ?, updated_at = ? WHERE id = ?").run(done.length + i, src, nowIso(), id));
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return { ok: true, source: src };
}

// ---------- truck log ----------
const LOG_KINDS = new Set(["miles", "fuel", "maintenance"]);
const MAINT = new Set(["", "oil", "tires", "inspection", "repair", "other"]);
function num(v, label, max) {
  if (v == null || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > max) throw httpError(400, `${label} should be a number.`);
  return Math.round(n * 1000) / 1000;
}
function mapLog(r) {
  return {
    id: r.id, truckId: r.truck_id, truckName: r.truck_name || null, date: r.log_date, kind: r.kind,
    miles: r.miles, gallons: r.gallons, cost: r.cost, category: r.category, notes: r.notes, createdAt: r.created_at,
  };
}
const LOG_SELECT = "SELECT l.*, t.name AS truck_name FROM truck_log l LEFT JOIN trucks t ON t.id = l.truck_id";
export function listTruckLog({ from = "", to = "", truckId = "" } = {}) {
  const clauses = [];
  const params = [];
  if (from) { clauses.push("l.log_date >= ?"); params.push(assertDate(from, "From")); }
  if (to) { clauses.push("l.log_date <= ?"); params.push(assertDate(to, "To")); }
  if (truckId) { clauses.push("l.truck_id = ?"); params.push(truckId); }
  const where = clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "";
  const entries = db.prepare(`${LOG_SELECT}${where} ORDER BY l.log_date DESC, l.created_at DESC`).all(...params).map(mapLog);
  const sum = (f) => Math.round(entries.reduce((s, e) => s + (Number(f(e)) || 0), 0) * 100) / 100;
  const miles = sum((e) => e.miles);
  const gallons = sum((e) => e.kind === "fuel" ? e.gallons : 0);
  const fuelCost = sum((e) => e.kind === "fuel" ? e.cost : 0);
  return {
    entries,
    summary: {
      entries: entries.length, miles, gallons, fuelCost,
      maintenanceEntries: entries.filter((e) => e.kind === "maintenance").length,
      maintenanceCost: sum((e) => e.kind === "maintenance" ? e.cost : 0),
      mpg: gallons > 0 && miles > 0 ? Math.round((miles / gallons) * 10) / 10 : null,
      costPerMile: miles > 0 ? Math.round(((fuelCost + sum((e) => e.kind === "maintenance" ? e.cost : 0)) / miles) * 100) / 100 : null,
    },
  };
}
export function saveTruckLog(input = {}, user, id = null) {
  const kind = LOG_KINDS.has(input.kind) ? input.kind : null;
  if (!kind) throw httpError(400, "Pick miles, fuel, or maintenance.");
  const date = assertDate(input.date || companyToday(), "Date");
  let truckId = input.truckId || null;
  if (truckId && !db.prepare("SELECT id FROM trucks WHERE id = ?").get(truckId)) throw httpError(400, "That truck doesn't exist.");
  const miles = kind === "maintenance" ? null : num(input.miles, "Miles", 100000);
  const gallons = kind === "fuel" ? num(input.gallons, "Gallons", 10000) : null;
  const cost = kind === "miles" ? null : num(input.cost, "Cost", 1000000);
  const category = kind === "maintenance" && MAINT.has(input.category || "") ? input.category || "other" : kind === "maintenance" ? "other" : "";
  const notes = text(input.notes, 1000, { label: "Notes" });
  if (kind === "miles" && miles == null) throw httpError(400, "Enter the miles.");
  if (kind === "fuel" && gallons == null && cost == null && miles == null) throw httpError(400, "Enter gallons, fuel cost, or miles.");
  if (kind === "maintenance" && !notes && cost == null) throw httpError(400, "Add a note or cost for the maintenance.");
  const stamp = nowIso();
  if (id) {
    if (!db.prepare("SELECT id FROM truck_log WHERE id = ?").get(id)) throw httpError(404, "That entry was removed.");
    db.prepare("UPDATE truck_log SET truck_id=?, log_date=?, kind=?, miles=?, gallons=?, cost=?, category=?, notes=?, updated_at=? WHERE id=?")
      .run(truckId, date, kind, miles, gallons, cost, category, notes, stamp, id);
  } else {
    id = randomUUID();
    db.prepare("INSERT INTO truck_log (id, truck_id, log_date, kind, miles, gallons, cost, category, notes, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(id, truckId, date, kind, miles, gallons, cost, category, notes, user?.name || "", stamp, stamp);
  }
  return mapLog(db.prepare(`${LOG_SELECT} WHERE l.id = ?`).get(id));
}
export function deleteTruckLog(id) {
  db.prepare("DELETE FROM truck_log WHERE id = ?").run(id);
  return { ok: true };
}
export function trucksForLog() {
  return db.prepare("SELECT id, name FROM trucks ORDER BY name").all().map((t) => ({ id: t.id, name: t.name }));
}

// ---------- booking requests (public form -> office inbox) ----------
const recent = new Map(); // ip -> [timestamps]
export function bookingRateOk(ip) {
  const now = Date.now();
  const list = (recent.get(ip) || []).filter((t) => now - t < 60 * 60 * 1000);
  if (list.length >= 5) { recent.set(ip, list); return false; }
  list.push(now);
  recent.set(ip, list);
  if (recent.size > 5000) recent.clear();
  return true;
}
function mapBooking(r) {
  return {
    id: r.id, name: r.name, phone: r.phone, email: r.email, address: r.address, sizeYards: r.size_yards,
    desiredDate: r.desired_date, notes: r.notes, status: r.status, jobId: r.job_id, createdAt: r.created_at, decidedAt: r.decided_at,
    placementLat: r.placement_lat == null ? null : Number(r.placement_lat),
    placementLng: r.placement_lng == null ? null : Number(r.placement_lng),
    placementNote: r.placement_note || "",
  };
}
export function createBookingRequest(input = {}) {
  // Honeypot: bots fill the hidden field. Pretend success, save nothing.
  if (String(input.website || "").trim()) return { ok: true };
  const name = text(input.name, 120, { required: true, label: "Name" });
  const phone = text(input.phone, 40, { label: "Phone" });
  const email = text(input.email, 160, { label: "Email" });
  if (!phone && !email) throw httpError(400, "Give us a phone number or email so we can reach you.");
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw httpError(400, "That email doesn't look right.");
  const address = text(input.address, 240, { required: true, label: "Address" });
  const sizeYards = num(input.sizeYards, "Can size", 100);
  let desiredDate = null;
  if (input.desiredDate) desiredDate = assertDate(input.desiredDate, "Date");
  const notes = text(input.notes, 2000, { label: "Notes" });
  const placement = parsePlacement(input, null);
  db.prepare("INSERT INTO booking_requests (id, name, phone, email, address, size_yards, desired_date, notes, created_at, placement_lat, placement_lng, placement_note) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(randomUUID(), name, phone, email, address, sizeYards, desiredDate, notes, nowIso(), placement.placementLat, placement.placementLng, placement.placementNote);
  return { ok: true };
}
export function listBookingRequests() {
  const rows = db.prepare("SELECT * FROM booking_requests ORDER BY CASE status WHEN 'new' THEN 0 ELSE 1 END, created_at DESC LIMIT 300").all();
  return { requests: rows.map(mapBooking), newCount: rows.filter((r) => r.status === "new").length };
}
export function bookingRequestCount() {
  return db.prepare("SELECT COUNT(*) AS n FROM booking_requests WHERE status = 'new'").get().n;
}
export function decideBookingRequest(id, decision, user) {
  const row = db.prepare("SELECT * FROM booking_requests WHERE id = ?").get(id);
  if (!row) throw httpError(404, "That request was removed.");
  if (!["accepted", "declined"].includes(decision)) throw httpError(400, "Accept or decline.");
  if (row.status !== "new" && decision === "declined") throw httpError(409, "That request was already handled.");
  db.prepare("UPDATE booking_requests SET status = ?, decided_at = ?, decided_by = ? WHERE id = ?").run(decision, nowIso(), user?.name || "", id);
  const draft = decision === "accepted" ? {
    customerName: row.name, customerPhone: row.phone, address: row.address,
    scheduledDate: row.desired_date || "", sizeYards: row.size_yards,
    notes: [row.notes, row.email ? `Email: ${row.email}` : ""].filter(Boolean).join("\n"),
    bookingRequestId: row.id,
    placementLat: row.placement_lat == null ? null : Number(row.placement_lat),
    placementLng: row.placement_lng == null ? null : Number(row.placement_lng),
    placementNote: row.placement_note || "",
  } : null;
  return { request: mapBooking(db.prepare("SELECT * FROM booking_requests WHERE id = ?").get(id)), draft };
}
export function linkBookingJob(id, jobId) {
  db.prepare("UPDATE booking_requests SET job_id = ? WHERE id = ?").run(jobId || null, id);
}

// ---------- map: missing pins + manual pin ----------
// Geocode cans/yards that have no coordinates yet (uses the cached, rate-limited Nominatim lookup).
export async function fillMissingPins(geocode) {
  let filled = 0;
  const cans = db.prepare(`SELECT d.id, d.address, d.site_id, s.lat AS site_lat, s.lng AS site_lng
    FROM dumpsters d LEFT JOIN customer_sites s ON s.id = d.site_id
    WHERE d.retired = 0 AND (d.lat IS NULL OR d.lng IS NULL) AND d.address != '' LIMIT 25`).all();
  for (const c of cans) {
    const pin = (c.site_lat != null && c.site_lng != null)
      ? { lat: c.site_lat, lng: c.site_lng }
      : await geocode(c.address).catch(() => null);
    if (pin) {
      db.prepare("UPDATE dumpsters SET lat = ?, lng = ? WHERE id = ? AND address = ? AND (lat IS NULL OR lng IS NULL)").run(pin.lat, pin.lng, c.id, c.address);
      if (c.site_id && c.site_lat == null) db.prepare("UPDATE customer_sites SET lat = ?, lng = ? WHERE id = ? AND lat IS NULL").run(pin.lat, pin.lng, c.site_id);
      filled += 1;
    }
  }
  const jobs = db.prepare("SELECT id, address FROM jobs WHERE status IN ('scheduled','en_route') AND (lat IS NULL OR lng IS NULL) AND address != '' LIMIT 25").all();
  for (const j of jobs) {
    const pin = await geocode(j.address).catch(() => null);
    if (pin) db.prepare("UPDATE jobs SET lat = ?, lng = ? WHERE id = ? AND address = ? AND lat IS NULL").run(pin.lat, pin.lng, j.id, j.address);
  }
  return { filled, stillMissing: db.prepare("SELECT COUNT(*) AS n FROM dumpsters WHERE retired = 0 AND (lat IS NULL OR lng IS NULL)").get().n };
}
export function setManualPin(id, input = {}) {
  const can = db.prepare("SELECT id FROM dumpsters WHERE id = ?").get(id);
  if (!can) throw httpError(404, "That can doesn't exist.");
  if (input.clear) {
    db.prepare("UPDATE dumpsters SET pin_manual = 0 WHERE id = ?").run(id);
    return { ok: true };
  }
  const lat = Number(input.lat);
  const lng = Number(input.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw httpError(400, "Enter valid coordinates (latitude, longitude).");
  db.prepare("UPDATE dumpsters SET lat = ?, lng = ?, pin_manual = 1, updated_at = ? WHERE id = ?").run(Math.round(lat * 1e6) / 1e6, Math.round(lng * 1e6) / 1e6, nowIso(), id);
  return { ok: true };
}
