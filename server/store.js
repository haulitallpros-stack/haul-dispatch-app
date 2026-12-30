import { randomBytes, randomUUID } from "node:crypto";
import { db } from "./db.js";
import { appSettings, requirePhotos, siteAgeLimits } from "./features.js";
import { listMaterials, checkMaterial } from "./materials.js";
// Loads that haul material away: pickups and swaps. Drops leave an empty can; hourly jobs haul nothing.
const MATERIAL_TYPES = new Set(["swap", "pickup_return", "straight_pickup"]);
import { snapshotBeforeEffect, clearSnapshots, listCanChanges, logCompletionCanChange } from "./canfix.js";
import { recordDumpsterStatus } from "./cantrack.js";
import { geocode, reverseGeocode } from "./geocode.js";
import { parsePlacement, placementAfterAddressChange } from "./placement.js";
import { removeUpload, safeUploadPath, saveCertificateDataUrl, saveDataUrl } from "./files.js";
import { listCustomers, mapSite } from "./customers.js";
import { driverContractView, ensureReminders } from "./contracts.js";
import * as repeats from "./repeats.js";
import {
  COMPANY,
  DUMPSTER_STATUSES,
  JOB_STATUSES,
  JOB_TYPES,
  TRUCK_STATUSES,
  addDays,
  assertDate,
  normAddress,
  assertEnum,
  assertPin,
  companyDate,
  companyPublic,
  companyToday,
  daysBetween,
  hashSecret,
  httpError,
  nowIso,
  text,
} from "./util.js";

let notify = () => {};
export function onChange(fn) {
  notify = fn;
}
export function changed() {
  notify();
}

// ---------- Yards ----------
function mapYard(r) {
  return {
    id: r.id,
    name: r.name,
    address: r.address,
    lat: r.lat,
    lng: r.lng,
    notes: r.notes,
    active: !!r.active,
    isDefault: !!r.is_default,
    sortOrder: r.sort_order,
    cansHere: r.cans_here ?? 0,
    trucksHome: r.trucks_home ?? 0,
    updatedAt: r.updated_at,
  };
}

const YARD_SELECT = `
SELECT y.*,
  (SELECT COUNT(*) FROM dumpsters d WHERE d.yard_id = y.id AND d.retired = 0 AND d.status IN ('in_yard','needs_repair')) AS cans_here,
  (SELECT COUNT(*) FROM trucks t WHERE t.yard_id = y.id) AS trucks_home
FROM yards y
`;

export function listYards() {
  return db.prepare(`${YARD_SELECT} ORDER BY y.active DESC, y.sort_order, y.name`).all().map(mapYard);
}

export function defaultYard() {
  const row = db.prepare(`${YARD_SELECT} WHERE y.is_default = 1 AND y.active = 1 LIMIT 1`).get()
    || db.prepare(`${YARD_SELECT} WHERE y.active = 1 ORDER BY y.sort_order, y.created_at LIMIT 1`).get();
  return row ? mapYard(row) : null;
}

function requireYard(id, { allowInactive = false } = {}) {
  const row = db.prepare("SELECT * FROM yards WHERE id = ?").get(id);
  if (!row) throw httpError(400, "That yard is not on the list.");
  if (!row.active && !allowInactive) throw httpError(400, `${row.name} is inactive. Pick an active yard.`);
  return row;
}

// Which yard a can goes to: the job's chosen yard, else the truck's home yard, else the company default.
function resolveReturnYard(jobYardId, truckId) {
  if (jobYardId) {
    const y = db.prepare("SELECT * FROM yards WHERE id = ?").get(jobYardId);
    if (y?.active) return y;
  }
  if (truckId) {
    const t = db.prepare("SELECT yard_id FROM trucks WHERE id = ?").get(truckId);
    const y = t?.yard_id ? db.prepare("SELECT * FROM yards WHERE id = ?").get(t.yard_id) : null;
    if (y?.active) return y;
  }
  const d = defaultYard();
  if (!d) throw httpError(400, "Add a yard first.");
  return db.prepare("SELECT * FROM yards WHERE id = ?").get(d.id);
}

function driverYard(y) {
  return { id: y.id, name: y.name, address: y.address, lat: y.lat, lng: y.lng, isDefault: y.isDefault };
}

function companyInfo() {
  const base = companyPublic();
  const d = defaultYard();
  return d ? { ...base, yardName: d.name, yardAddress: d.address, yardLat: d.lat, yardLng: d.lng } : base;
}

export async function createYard(input) {
  const name = text(input.name, 80, { required: true, label: "Yard name" });
  const address = text(input.address, 240, { required: true, label: "Address" });
  const notes = text(input.notes, 2000, { label: "Notes" });
  const pin = await geocode(address).catch(() => null);
  const id = randomUUID();
  const stamp = nowIso();
  const order = db.prepare("SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM yards").get().n;
  const first = !db.prepare("SELECT id FROM yards WHERE active = 1").get();
  db.prepare(
    `INSERT INTO yards (id, name, address, lat, lng, notes, active, is_default, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
  ).run(id, name, address, pin?.lat ?? null, pin?.lng ?? null, notes, first ? 1 : 0, order, stamp, stamp);
  if (input.isDefault && !first) setDefaultYard(id, { quiet: true });
  changed();
  return listYards().find((y) => y.id === id);
}

export function setDefaultYard(id, { quiet = false } = {}) {
  const yard = requireYard(id);
  db.exec("BEGIN");
  try {
    db.prepare("UPDATE yards SET is_default = 0, updated_at = ? WHERE is_default = 1 AND id != ?").run(nowIso(), yard.id);
    db.prepare("UPDATE yards SET is_default = 1, updated_at = ? WHERE id = ?").run(nowIso(), yard.id);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  if (!quiet) changed();
  return listYards().find((y) => y.id === id);
}

export async function updateYard(id, input) {
  const existing = db.prepare("SELECT * FROM yards WHERE id = ?").get(id);
  if (!existing) throw httpError(404, "Yard not found.");
  const name = input.name !== undefined ? text(input.name, 80, { required: true, label: "Yard name" }) : existing.name;
  const address = input.address !== undefined ? text(input.address, 240, { required: true, label: "Address" }) : existing.address;
  const notes = input.notes !== undefined ? text(input.notes, 2000, { label: "Notes" }) : existing.notes;
  let lat = existing.lat;
  let lng = existing.lng;
  if (address !== existing.address) {
    const pin = await geocode(address).catch(() => null);
    lat = pin?.lat ?? null;
    lng = pin?.lng ?? null;
  }
  const wantsInactive = input.active !== undefined && !input.active && existing.active;
  if (wantsInactive) {
    if (existing.is_default && !(input.isDefault === false)) {
      throw httpError(409, `${existing.name} is the default yard. Make another yard the default first.`);
    }
    const others = db.prepare("SELECT id FROM yards WHERE active = 1 AND id != ?").all(id);
    if (!others.length) throw httpError(409, "At least one yard has to stay active.");
    const cans = db.prepare("SELECT COUNT(*) AS n FROM dumpsters WHERE yard_id = ? AND retired = 0 AND status IN ('in_yard','needs_repair')").get(id).n;
    const trucks = db.prepare("SELECT COUNT(*) AS n FROM trucks WHERE yard_id = ?").get(id).n;
    if (cans || trucks) {
      if (!input.moveToYardId) {
        const parts = [];
        if (cans) parts.push(`${cans} can${cans === 1 ? "" : "s"}`);
        if (trucks) parts.push(`${trucks} truck${trucks === 1 ? "" : "s"} based here`);
        throw httpError(409, `${existing.name} still has ${parts.join(" and ")}. Pick a yard to move them to before deactivating.`);
      }
      if (input.moveToYardId === id) throw httpError(400, "Pick a different yard to move them to.");
      requireYard(input.moveToYardId);
    }
  }
  if (input.active !== undefined && input.active && !existing.active) {
    // reactivating is always allowed
  }
  db.exec("BEGIN");
  try {
    db.prepare("UPDATE yards SET name=?, address=?, lat=?, lng=?, notes=?, updated_at=? WHERE id=?").run(name, address, lat, lng, notes, nowIso(), id);
    if (input.active !== undefined) db.prepare("UPDATE yards SET active=? WHERE id=?").run(input.active ? 1 : 0, id);
    if (wantsInactive && input.moveToYardId) {
      const target = db.prepare("SELECT * FROM yards WHERE id = ?").get(input.moveToYardId);
      db.prepare(
        `UPDATE dumpsters SET yard_id=?, address=?, lat=?, lng=?, updated_at=? WHERE yard_id=? AND status IN ('in_yard','needs_repair')`,
      ).run(target.id, target.address, target.lat, target.lng, nowIso(), id);
      db.prepare("UPDATE trucks SET yard_id=?, updated_at=? WHERE yard_id=?").run(target.id, nowIso(), id);
      db.prepare("UPDATE jobs SET return_yard_id=? WHERE return_yard_id=? AND status IN ('scheduled','en_route')").run(target.id, id);
    } else if (address !== existing.address || lat !== existing.lat || lng !== existing.lng) {
      db.prepare(
        `UPDATE dumpsters SET address=?, lat=?, lng=? WHERE yard_id=? AND status IN ('in_yard','needs_repair')`,
      ).run(address, lat, lng, id);
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  if (input.isDefault && (input.active === undefined || input.active)) setDefaultYard(id, { quiet: true });
  changed();
  return listYards().find((y) => y.id === id);
}

export function yardStock() {
  const sizes = listSizes().filter((size) => size.active);
  const yards = listYards().filter((y) => y.active);
  const rows = db.prepare(
    "SELECT size_id, yard_id, COUNT(*) AS n FROM dumpsters WHERE retired = 0 AND status = 'in_yard' GROUP BY size_id, yard_id",
  ).all();
  return sizes.map((size) => ({
    sizeId: size.id,
    label: size.label,
    total: rows.filter((r) => r.size_id === size.id).reduce((sum, r) => sum + r.n, 0),
    yards: yards.map((y) => ({ yardId: y.id, name: y.name, count: rows.find((r) => r.size_id === size.id && r.yard_id === y.id)?.n || 0 })),
  }));
}

function uniqueOr(err, message) {
  if (String(err.message).includes("UNIQUE")) throw httpError(409, message);
  throw err;
}

// Weights are kept in lb columns; the yard reads and types them in tons (2,000 lb).
export function lbToTons(lb) {
  if (lb == null || lb === "") return null;
  const n = Number(lb);
  return Number.isFinite(n) ? Math.round((n / 2000) * 10000) / 10000 : null;
}

function optionalNumber(value, label) {
  if (value == null || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw httpError(400, `${label} must be zero or more.`);
  return Math.round(n * 100) / 100;
}

const PHOTO_LABELS = new Set(["", "before", "after", "contents", "damage", "other"]);

// "Couldn't complete" reasons a driver can pick. The load stays on the board, flagged for the office.
export const ISSUE_REASONS = {
  blocked_can: "Can is blocked",
  no_access: "Can't get in",
  overloaded: "Overloaded",
  not_ready: "Not ready",
  other: "Other",
};

const JOB_SELECT = `
SELECT
  j.id, j.customer_name, j.customer_phone, j.address, j.lat, j.lng, j.job_type, j.size_id,
  j.scheduled_date, j.notes, j.driver_notes, j.driver_id, j.truck_id, j.dumpster_id, j.facility_id,
  j.status, j.route_order, j.route_order_source, j.effect_applied, j.completed_at, j.request_token,
  j.hourly_rate, j.timer_status, j.empty_dumpster_id, j.customer_id, j.return_yard_id,
  ry.name AS return_yard_name, t.yard_id AS truck_yard_id, ty.name AS truck_yard_name,
  j.sample, j.created_at, j.updated_at,
  j.cancelled_at, j.cancel_reason, j.cancelled_by, j.status_before_cancel, j.released_dumpster_id, j.released_empty_dumpster_id,
  j.site_id, j.site_label, j.po_number, cs.label AS site_current_label, cs.status AS site_status,
  j.material_id,
  j.arrived_at, j.issue_reason, j.issue_note, j.issue_at, j.issue_by, j.issue_photo_id,
  j.series_id, j.occurrence_date, j.series_detached,
  js.freq AS series_freq, js.status AS series_status, js.end_date AS series_end_date,
  j.placement_lat, j.placement_lng, j.placement_note,
  s.yards AS size_yards, s.label AS size_label,
  d.name AS driver_name,
  t.name AS truck_name, t.type AS truck_type, t.status AS truck_status,
  du.number AS dumpster_number, du.status AS dumpster_status,
  ed.number AS empty_dumpster_number,
  f.name AS facility_name, f.address AS facility_address, f.phone AS facility_phone, f.hours AS facility_hours
FROM jobs j
LEFT JOIN customer_sites cs ON cs.id = j.site_id
LEFT JOIN sizes s ON s.id = j.size_id
LEFT JOIN drivers d ON d.id = j.driver_id
LEFT JOIN trucks t ON t.id = j.truck_id
LEFT JOIN dumpsters du ON du.id = j.dumpster_id
LEFT JOIN dumpsters ed ON ed.id = j.empty_dumpster_id
LEFT JOIN facilities f ON f.id = j.facility_id
LEFT JOIN yards ry ON ry.id = j.return_yard_id
LEFT JOIN yards ty ON ty.id = t.yard_id
LEFT JOIN job_series js ON js.id = j.series_id
`;

function mapTruck(r) {
  return {
    id: r.id,
    name: r.name,
    type: r.type,
    status: r.status,
    notes: r.notes,
    yardId: r.yard_id || null,
    yardName: r.yard_name || null,
    registrationExpires: r.registration_expires || null,
    insuranceExpires: r.insurance_expires || null,
    inspectionExpires: r.inspection_expires || null,
    oilIntervalMiles: r.oil_interval_miles,
    serviceIntervalMiles: r.service_interval_miles,
    lastOilOdometer: r.last_oil_odometer,
    lastOilAt: r.last_oil_at || null,
    lastServiceOdometer: r.last_service_odometer,
    lastServiceAt: r.last_service_at || null,
    sample: !!r.sample,
    updatedAt: r.updated_at,
  };
}

function mapDriver(r) {
  return {
    id: r.id,
    name: r.name,
    phone: r.phone,
    truckId: r.truck_id,
    truckName: r.truck_name || null,
    truckType: r.truck_type || null,
    truckStatus: r.truck_status || null,
    active: !!r.active,
    sample: !!r.sample,
    updatedAt: r.updated_at,
  };
}

function mapSize(r) {
  return {
    id: r.id,
    yards: r.yards,
    label: r.label,
    active: !!r.active,
    sortOrder: r.sort_order,
  };
}

function mapFacility(r, materialRates = {}) {
  return {
    id: r.id,
    name: r.name,
    address: r.address,
    phone: r.phone,
    hours: r.hours,
    materials: r.materials,
    notes: r.notes,
    lat: r.lat,
    lng: r.lng,
    defaultRatePerTon: r.default_rate_per_ton != null ? Number(r.default_rate_per_ton) : null,
    defaultMinFee: r.default_min_fee != null ? Number(r.default_min_fee) : null,
    leedCertified: !!r.leed_certified,
    facilityType: r.facility_type || "",
    defaultDiversionPct: r.default_diversion_pct != null ? Number(r.default_diversion_pct) : null,
    certNumber: r.cert_number || "",
    certExpires: r.cert_expires || "",
    hasCertificate: !!r.cert_filename,
    certName: r.cert_original_name || "",
    certMime: r.cert_mime || "",
    materialRates,
    active: !!r.active,
    sample: !!r.sample,
    updatedAt: r.updated_at,
  };
}

function mapDumpster(r) {
  const today = companyToday();
  return {
    id: r.id,
    number: r.number,
    sizeId: r.size_id,
    sizeYards: r.size_yards,
    sizeLabel: r.size_label,
    status: r.status,
    customerName: r.customer_name,
    address: r.address,
    lat: r.lat,
    lng: r.lng,
    facilityId: r.facility_id,
    facilityName: r.facility_name || null,
    customerId: r.customer_id || null,
    siteId: r.status === "on_site" ? r.site_id || null : null,
    siteLabel: r.status === "on_site" ? r.site_label_now || "" : "",
    pinManual: !!r.pin_manual,
    yardId: r.yard_id || null,
    yardName: r.yard_name || null,
    locationSince: r.location_since,
    droppedAt: r.dropped_at || null,
    rentalStartedAt: r.rental_started_at || null,
    daysOnSite: Math.max(0, daysBetween(r.dropped_at ? companyDate(r.dropped_at) : r.location_since, today)),
    notes: r.notes,
    retired: !!r.retired,
    sample: !!r.sample,
    updatedAt: r.updated_at,
  };
}

function mapJob(r) {
  const job = {
    id: r.id,
    customerName: r.customer_name,
    customerPhone: r.customer_phone,
    address: r.address,
    lat: r.lat,
    lng: r.lng,
    placementLat: r.placement_lat == null ? null : Number(r.placement_lat),
    placementLng: r.placement_lng == null ? null : Number(r.placement_lng),
    placementNote: r.placement_note || "",
    jobType: r.job_type,
    sizeId: r.size_id,
    sizeYards: r.size_yards,
    sizeLabel: r.size_label,
    scheduledDate: r.scheduled_date,
    notes: r.notes,
    driverNotes: r.driver_notes,
    driverId: r.driver_id,
    driverName: r.driver_name || null,
    truckId: r.truck_id,
    truckName: r.truck_name || null,
    truckType: r.truck_type || null,
    truckStatus: r.truck_status || null,
    dumpsterId: r.dumpster_id,
    dumpsterNumber: r.dumpster_number || null,
    dumpsterStatus: r.dumpster_status || null,
    emptyDumpsterId: r.empty_dumpster_id || null,
    emptyDumpsterNumber: r.empty_dumpster_number || null,
    customerId: r.customer_id || null,
    returnYardId: r.return_yard_id || null,
    returnYardName: r.return_yard_name || null,
    effectiveReturnYardName: ["swap", "straight_pickup"].includes(r.job_type)
      ? (r.return_yard_name || r.truck_yard_name || defaultYard()?.name || null)
      : null,
    hourlyRate: r.hourly_rate,
    timerStatus: r.timer_status || "idle",
    facilityId: r.facility_id,
    facilityName: r.facility_name || null,
    facilityAddress: r.facility_address || null,
    facilityPhone: r.facility_phone || null,
    facilityHours: r.facility_hours || null,
    status: r.status,
    routeOrder: r.route_order,
    routeOrderSource: r.route_order_source || "",
    canChanges: listCanChanges(r.id),
    materialId: r.material_id || null,
    materialName: r.material_id ? (db.prepare("SELECT name FROM materials WHERE id = ?").get(r.material_id)?.name || "") : "",
    effectApplied: !!r.effect_applied,
    completedAt: r.completed_at,
    requestToken: r.request_token || null,
    sample: !!r.sample,
    siteId: r.site_id || null,
    siteLabel: r.site_label || r.site_current_label || "",
    siteStatus: r.site_id ? (r.site_status || null) : null,
    poNumber: r.po_number || "",
    cancelledAt: r.cancelled_at || null,
    cancelReason: r.cancel_reason || "",
    cancelledBy: r.cancelled_by || "",
    releasedDumpsterId: r.released_dumpster_id || null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    arrivedAt: r.arrived_at || null,
    seriesId: r.series_id || null,
    occurrenceDate: r.occurrence_date || null,
    seriesDetached: !!r.series_detached,
    repeatFreq: r.series_freq || null,
    repeatLabel: r.series_freq ? repeats.repeatLabel(r.series_freq) : "",
    seriesStatus: r.series_status || null,
    seriesEndDate: r.series_end_date || "",
    issue: r.issue_reason ? {
      reason: r.issue_reason,
      reasonLabel: ISSUE_REASONS[r.issue_reason] || "Couldn't complete",
      note: r.issue_note || "",
      at: r.issue_at,
      by: r.issue_by || "",
      photoUrl: r.issue_photo_id ? `/api/files/${r.issue_photo_id}` : null,
    } : null,
  };
  if (r.job_type === "hourly") Object.assign(job, timerSummary(r.id));
  try {
    const view = driverContractView(r);
    job.contractSigned = view.contractSigned;
    job.contractLabel = view.contractLabel;
    job.contractWarning = view.contractWarning;
    job.siteAccessNotes = view.siteAccessNotes;
  } catch {
    job.contractSigned = false;
    job.contractLabel = "Not signed";
    job.contractWarning = r.job_type === "dropoff" ? "No current contract" : "";
    job.siteAccessNotes = "";
  }
  return job;
}

function mapAttachment(r) {
  return {
    id: r.id,
    kind: r.kind,
    jobId: r.job_id,
    dumpsterId: r.dumpster_id,
    dumpsterNumber: r.dumpster_number || null,
    poNumber: r.job_po_number || "",
    siteLabel: r.job_site_label || "",
    inspectionId: r.inspection_id,
    resultItemId: r.result_item_id || null,
    dumpTripId: r.dump_trip_id,
    caption: r.caption,
    photoLabel: r.photo_label,
    ticketNumber: r.ticket_number,
    facilityId: r.facility_id,
    facilityName: r.facility_name || null,
    grossLb: r.gross_lb,
    tareLb: r.tare_lb,
    netLb: r.net_lb,
    netTons: lbToTons(r.net_lb),
    grossTons: lbToTons(r.gross_lb),
    tareTons: lbToTons(r.tare_lb),
    ticketFee: r.ticket_fee,
    takenAt: r.taken_at || null,
    gpsLat: r.gps_lat,
    gpsLng: r.gps_lng,
    mime: r.mime,
    byteSize: r.byte_size,
    sample: !!r.sample,
    createdAt: r.created_at,
    url: `/api/files/${r.id}`,
  };
}

const DUMPSTER_SELECT = `
SELECT du.*, s.yards AS size_yards, s.label AS size_label, f.name AS facility_name, y.name AS yard_name, ds.label AS site_label_now, ds.address AS site_address
FROM dumpsters du
JOIN sizes s ON s.id = du.size_id
LEFT JOIN facilities f ON f.id = du.facility_id
LEFT JOIN yards y ON y.id = du.yard_id
LEFT JOIN customer_sites ds ON ds.id = du.site_id
`;

const ATTACHMENT_SELECT = `
SELECT a.*, f.name AS facility_name, du.number AS dumpster_number,
  aj.po_number AS job_po_number, COALESCE(NULLIF(aj.site_label, ''), acs.label) AS job_site_label
FROM attachments a
LEFT JOIN facilities f ON f.id = a.facility_id
LEFT JOIN dumpsters du ON du.id = a.dumpster_id
LEFT JOIN jobs aj ON aj.id = a.job_id
LEFT JOIN customer_sites acs ON acs.id = aj.site_id
`;

export function listTrucks() {
  return db.prepare("SELECT t.*, y.name AS yard_name FROM trucks t LEFT JOIN yards y ON y.id = t.yard_id ORDER BY t.name").all().map(mapTruck);
}

export function listDrivers() {
  return db
    .prepare(
      `SELECT d.*, t.name AS truck_name, t.type AS truck_type, t.status AS truck_status
       FROM drivers d LEFT JOIN trucks t ON t.id = d.truck_id
       ORDER BY d.active DESC, d.name`,
    )
    .all()
    .map(mapDriver);
}

export function listSizes() {
  return db.prepare("SELECT * FROM sizes ORDER BY sort_order, yards").all().map(mapSize);
}

function facilityRatesByFacility() {
  const byFac = new Map();
  for (const r of db.prepare("SELECT facility_id, material_id, rate_per_ton, min_fee, not_accepted, diversion_pct FROM facility_material_rates").all()) {
    if (!byFac.has(r.facility_id)) byFac.set(r.facility_id, {});
    byFac.get(r.facility_id)[r.material_id] = {
      ratePerTon: r.rate_per_ton != null ? Number(r.rate_per_ton) : null,
      minFee: r.min_fee != null ? Number(r.min_fee) : null,
      notAccepted: !!r.not_accepted,
      diversionPct: r.diversion_pct != null ? Number(r.diversion_pct) : null,
    };
  }
  return byFac;
}

export function listFacilities() {
  const byFac = facilityRatesByFacility();
  return db.prepare("SELECT * FROM facilities ORDER BY active DESC, name").all().map((r) => mapFacility(r, byFac.get(r.id) || {}));
}

export function listDumpsters() {
  const cans = db.prepare(`${DUMPSTER_SELECT} ORDER BY du.number`).all().map(mapDumpster);
  // Cans placed by hand (Update location) have no site link: match their address to a job site instead.
  if (cans.some((c) => c.status === "on_site" && !c.siteId)) {
    const byAddress = new Map();
    for (const site of db.prepare("SELECT id, address, status FROM customer_sites ORDER BY (status = 'closed') DESC").all()) byAddress.set(normAddress(site.address), site.id);
    for (const can of cans) {
      if (can.status === "on_site" && !can.siteId) can.siteId = byAddress.get(normAddress(can.address)) || null;
    }
  }
  return cans;
}

export function listJobs(date) {
  return db.prepare(
    `${JOB_SELECT} WHERE j.scheduled_date = ? AND ${repeats.HIDE_PAUSED_SQL}
     AND NOT (j.status = 'cancelled' AND j.cancelled_by = 'repeat-schedule')
     ORDER BY j.route_order, j.created_at`,
  ).all(date).map(mapJob);
}

export function getJob(id) {
  const job = jobById(id);
  if (!job) throw httpError(404, "Job not found.");
  return job;
}

function jobById(id) {
  const row = db.prepare(`${JOB_SELECT} WHERE j.id = ?`).get(id);
  return row ? mapJob(row) : null;
}

function dumpsterById(id) {
  const row = db.prepare(`${DUMPSTER_SELECT} WHERE du.id = ?`).get(id);
  return row ? mapDumpster(row) : null;
}

function requireTruck(id) {
  const row = db.prepare("SELECT * FROM trucks WHERE id = ?").get(id);
  if (!row) throw httpError(400, "That truck is not in the fleet.");
  return row;
}

function requireDriver(id) {
  const row = db.prepare("SELECT * FROM drivers WHERE id = ?").get(id);
  if (!row) throw httpError(400, "That driver is not on the list.");
  return row;
}

function requireSize(id, { allowRetired = false } = {}) {
  const row = db.prepare("SELECT * FROM sizes WHERE id = ?").get(id);
  if (!row) throw httpError(400, "Pick a dumpster size.");
  if (!row.active && !allowRetired) throw httpError(400, `${row.label} is retired. Pick an active size or bring it back.`);
  return row;
}

function findDumpsterByNumber(number) {
  const raw = text(number, 40, { required: true, label: "Can number" }).replace(/^#/, "");
  // "21-07", "2107" and "21 07" are the same painted number.
  let rows = db.prepare("SELECT * FROM dumpsters WHERE lower(number) = lower(?)").all(raw);
  if (!rows.length) {
    const key = raw.toLowerCase().replace(/[\s-]/g, "");
    rows = db.prepare("SELECT * FROM dumpsters").all().filter((r) => r.number.toLowerCase().replace(/[\s-]/g, "") === key);
  }
  if (!rows.length) throw httpError(400, `No dumpster numbered ${raw}.`);
  if (rows.length > 1) throw httpError(409, `More than one can is numbered ${raw}.`);
  if (rows[0].retired) throw httpError(400, `Can ${rows[0].number} is retired. Pick a can still in the fleet.`);
  return rows[0];
}

function requireFacility(id, { allowInactive = false } = {}) {
  if (!id) return null;
  const row = db.prepare("SELECT * FROM facilities WHERE id = ?").get(id);
  if (!row) throw httpError(400, "That disposal facility is not on the list.");
  if (!row.active && !allowInactive) throw httpError(400, `${row.name} is retired. Pick an active facility.`);
  return row;
}

export function createTruck(input) {
  const name = text(input.name, 40, { required: true, label: "Truck name" });
  const type = text(input.type, 40, { required: true, label: "Type" });
  const status = assertEnum(input.status || "available", TRUCK_STATUSES, "Status");
  const notes = text(input.notes, 2000, { label: "Notes" });
  const yardId = input.yardId ? requireYard(input.yardId).id : null;
  const id = randomUUID();
  try {
    db.prepare(
      "INSERT INTO trucks (id, name, type, status, notes, yard_id, sample, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)",
    ).run(id, name, type, status, notes, yardId, nowIso());
  } catch (err) {
    uniqueOr(err, `A truck named ${name} already exists.`);
  }
  changed();
  return listTrucks().find((t) => t.id === id);
}

export function updateTruck(id, input) {
  const existing = db.prepare("SELECT * FROM trucks WHERE id = ?").get(id);
  if (!existing) throw httpError(404, "Truck not found.");
  const name = input.name !== undefined ? text(input.name, 40, { required: true, label: "Truck name" }) : existing.name;
  const type = input.type !== undefined ? text(input.type, 40, { required: true, label: "Type" }) : existing.type;
  const status = input.status !== undefined ? assertEnum(input.status, TRUCK_STATUSES, "Status") : existing.status;
  const notes = input.notes !== undefined ? text(input.notes, 2000, { label: "Notes" }) : existing.notes;
  try {
    const yardId = input.yardId !== undefined
      ? (input.yardId ? requireYard(input.yardId, { allowInactive: input.yardId === existing.yard_id }).id : null)
      : existing.yard_id || null;
    db.prepare("UPDATE trucks SET name=?, type=?, status=?, notes=?, yard_id=?, updated_at=? WHERE id=?").run(name, type, status, notes, yardId, nowIso(), id);
    const dateField = (key, column) => {
      if (input[key] === undefined) return;
      const value = input[key] ? assertDate(input[key], key) : null;
      db.prepare(`UPDATE trucks SET ${column} = ? WHERE id = ?`).run(value, id);
    };
    dateField("registrationExpires", "registration_expires");
    dateField("insuranceExpires", "insurance_expires");
    dateField("inspectionExpires", "inspection_expires");
    const mileField = (key, column) => {
      if (input[key] === undefined || input[key] === "") return;
      const n = Number(input[key]);
      if (!Number.isInteger(n) || n < 0) throw httpError(400, `${key} must be whole miles.`);
      db.prepare(`UPDATE trucks SET ${column} = ? WHERE id = ?`).run(n, id);
    };
    mileField("oilIntervalMiles", "oil_interval_miles");
    mileField("serviceIntervalMiles", "service_interval_miles");
    mileField("lastOilOdometer", "last_oil_odometer");
    mileField("lastServiceOdometer", "last_service_odometer");
  } catch (err) {
    uniqueOr(err, `A truck named ${name} already exists.`);
  }
  changed();
  return listTrucks().find((t) => t.id === id);
}

export function createDriver(input) {
  const name = text(input.name, 80, { required: true, label: "Name" });
  const phone = text(input.phone, 40, { label: "Phone" });
  const pin = assertPin(input.pin);
  const active = input.active === false ? 0 : 1;
  let truckId = null;
  if (input.truckId) {
    requireTruck(input.truckId);
    truckId = input.truckId;
  }
  const id = randomUUID();
  const pinHash = hashSecret(pin);
  const stamp = nowIso();
  db.exec("BEGIN");
  try {
    db.prepare(
      "INSERT INTO drivers (id, name, phone, truck_id, active, pin_hash, sample, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)",
    ).run(id, name, phone, truckId, active, pinHash, stamp);
    db.prepare(
      "INSERT INTO users (id, role, username, name, password_hash, driver_id, created_at) VALUES (?, 'driver', NULL, ?, ?, ?, ?)",
    ).run(`user-${id}`, name, pinHash, id, stamp);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  changed();
  return listDrivers().find((d) => d.id === id);
}

export function updateDriver(id, input) {
  const existing = db.prepare("SELECT * FROM drivers WHERE id = ?").get(id);
  if (!existing) throw httpError(404, "Driver not found.");
  const name = input.name !== undefined ? text(input.name, 80, { required: true, label: "Name" }) : existing.name;
  const phone = input.phone !== undefined ? text(input.phone, 40, { label: "Phone" }) : existing.phone;
  const active = input.active !== undefined ? (input.active ? 1 : 0) : existing.active;
  let truckId = existing.truck_id;
  if (input.truckId !== undefined) {
    truckId = input.truckId || null;
    if (truckId) requireTruck(truckId);
  }
  let pinHash = existing.pin_hash;
  if (input.pin) pinHash = hashSecret(assertPin(input.pin));
  const stamp = nowIso();
  db.exec("BEGIN");
  try {
    db.prepare("UPDATE drivers SET name=?, phone=?, truck_id=?, active=?, pin_hash=?, updated_at=? WHERE id=?").run(
      name, phone, truckId, active, pinHash, stamp, id,
    );
    db.prepare("UPDATE users SET name=?, password_hash=? WHERE driver_id=?").run(name, pinHash, id);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  changed();
  return listDrivers().find((d) => d.id === id);
}

export function createSize(input) {
  const yards = Number(input.yards);
  if (!Number.isInteger(yards) || yards < 1 || yards > 200) throw httpError(400, "Yards must be a whole number from 1 to 200.");
  const label = text(input.label || `${yards} yard`, 40, { required: true, label: "Label" });
  const id = randomUUID();
  try {
    db.prepare("INSERT INTO sizes (id, yards, label, active, sort_order, updated_at) VALUES (?, ?, ?, 1, ?, ?)").run(
      id, yards, label, yards, nowIso(),
    );
  } catch (err) {
    uniqueOr(err, `A ${yards} yard size already exists.`);
  }
  changed();
  return listSizes().find((s) => s.id === id);
}

export function updateSize(id, input) {
  const existing = db.prepare("SELECT * FROM sizes WHERE id = ?").get(id);
  if (!existing) throw httpError(404, "Size not found.");
  const label = input.label !== undefined ? text(input.label, 40, { required: true, label: "Label" }) : existing.label;
  const active = input.active !== undefined ? (input.active ? 1 : 0) : existing.active;
  let yards = existing.yards;
  if (input.yards !== undefined) {
    yards = Number(input.yards);
    if (!Number.isInteger(yards) || yards < 1 || yards > 200) throw httpError(400, "Yards must be a whole number from 1 to 200.");
    const used = db.prepare("SELECT COUNT(*) AS n FROM dumpsters WHERE size_id=?").get(id).n;
    if (used && yards !== existing.yards) throw httpError(400, "Cans already use this size, so the yardage stays put. Edit the label, or add a new size.");
  }
  try {
    db.prepare("UPDATE sizes SET yards=?, label=?, active=?, sort_order=?, updated_at=? WHERE id=?").run(
      yards, label, active, yards, nowIso(), id,
    );
  } catch (err) {
    uniqueOr(err, `A ${yards} yard size already exists.`);
  }
  changed();
  return listSizes().find((s) => s.id === id);
}

async function placeFromFacility(facilityId) {
  const facility = requireFacility(facilityId, { allowInactive: true });
  return {
    facilityId: facility.id,
    address: facility.address,
    lat: facility.lat,
    lng: facility.lng,
    customerName: "",
  };
}

const FACILITY_TYPES = new Set(["", "landfill", "mrf", "recycler"]);

function parseMoney(value, label) {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 100000) throw httpError(400, `${label} must be 0 or more.`);
  return Math.round(n * 100) / 100;
}

function parsePct(value, label) {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 100) throw httpError(400, `${label} must be between 0 and 100.`);
  return Math.round(n * 10) / 10;
}

function parseFacilityType(value) {
  const v = String(value || "").trim().toLowerCase();
  if (!FACILITY_TYPES.has(v)) throw httpError(400, "Facility type must be Landfill, Mixed C&D MRF, or Source-Separated Recycler.");
  return v;
}

function saveFacilityMaterialRates(facilityId, materialRates) {
  if (materialRates === undefined) return;
  if (materialRates === null || typeof materialRates !== "object") throw httpError(400, "Invalid material rates.");
  const validIds = new Set(db.prepare("SELECT id FROM materials").all().map((m) => m.id));
  const stamp = nowIso();
  const upsert = db.prepare(
    `INSERT INTO facility_material_rates (facility_id, material_id, rate_per_ton, min_fee, not_accepted, diversion_pct, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(facility_id, material_id) DO UPDATE SET
       rate_per_ton = excluded.rate_per_ton,
       min_fee = excluded.min_fee,
       not_accepted = excluded.not_accepted,
       diversion_pct = excluded.diversion_pct,
       updated_at = excluded.updated_at`,
  );
  const del = db.prepare("DELETE FROM facility_material_rates WHERE facility_id = ? AND material_id = ?");
  for (const [materialId, entry] of Object.entries(materialRates)) {
    if (!validIds.has(materialId)) continue;
    const notAccepted = !!entry?.notAccepted;
    const ratePerTon = notAccepted ? null : parseMoney(entry?.ratePerTon, "Material $/ton");
    const minFee = notAccepted ? null : parseMoney(entry?.minFee, "Material min fee");
    const diversionPct = notAccepted ? null : parsePct(entry?.diversionPct, "Material diversion %");
    if (!notAccepted && ratePerTon == null && minFee == null && diversionPct == null) del.run(facilityId, materialId);
    else upsert.run(facilityId, materialId, ratePerTon, minFee, notAccepted ? 1 : 0, diversionPct, stamp);
  }
}

export async function createFacility(input) {
  const name = text(input.name, 80, { required: true, label: "Name" });
  const address = text(input.address, 240, { required: true, label: "Address" });
  const phone = text(input.phone, 40, { label: "Phone" });
  const hours = text(input.hours, 200, { label: "Hours" });
  const materials = text(input.materials, 500, { label: "Materials" });
  const notes = text(input.notes, 2000, { label: "Notes" });
  const defaultRatePerTon = parseMoney(input.defaultRatePerTon, "Default $/ton");
  const defaultMinFee = parseMoney(input.defaultMinFee, "Default min fee");
  const leedCertified = input.leedCertified ? 1 : 0;
  const facilityType = parseFacilityType(input.facilityType);
  const defaultDiversionPct = parsePct(input.defaultDiversionPct, "Default diversion %");
  const certNumber = text(input.certNumber, 120, { label: "Certification #" });
  const certExpires = input.certExpires ? assertDate(input.certExpires, "Certificate expiry") : "";
  const hasExplicitCoords = input.lat != null && input.lng != null && Number.isFinite(Number(input.lat)) && Number.isFinite(Number(input.lng));
  const pin = hasExplicitCoords ? { lat: Number(input.lat), lng: Number(input.lng) } : await geocode(address);
  const id = randomUUID();
  db.prepare(
    `INSERT INTO facilities (id, name, address, phone, hours, materials, notes, lat, lng, default_rate_per_ton, default_min_fee, leed_certified, facility_type, default_diversion_pct, cert_number, cert_expires, active, sample, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?)`,
  ).run(id, name, address, phone, hours, materials, notes, pin?.lat ?? null, pin?.lng ?? null, defaultRatePerTon, defaultMinFee, leedCertified, facilityType, defaultDiversionPct, certNumber, certExpires, nowIso());
  saveFacilityMaterialRates(id, input.materialRates);
  changed();
  return listFacilities().find((f) => f.id === id);
}

export async function updateFacility(id, input) {
  const existing = db.prepare("SELECT * FROM facilities WHERE id = ?").get(id);
  if (!existing) throw httpError(404, "Facility not found.");
  const name = input.name !== undefined ? text(input.name, 80, { required: true, label: "Name" }) : existing.name;
  const address = input.address !== undefined ? text(input.address, 240, { required: true, label: "Address" }) : existing.address;
  const phone = input.phone !== undefined ? text(input.phone, 40, { label: "Phone" }) : existing.phone;
  const hours = input.hours !== undefined ? text(input.hours, 200, { label: "Hours" }) : existing.hours;
  const materials = input.materials !== undefined ? text(input.materials, 500, { label: "Materials" }) : existing.materials;
  const notes = input.notes !== undefined ? text(input.notes, 2000, { label: "Notes" }) : existing.notes;
  const defaultRatePerTon = input.defaultRatePerTon !== undefined ? parseMoney(input.defaultRatePerTon, "Default $/ton") : existing.default_rate_per_ton;
  const defaultMinFee = input.defaultMinFee !== undefined ? parseMoney(input.defaultMinFee, "Default min fee") : existing.default_min_fee;
  const leedCertified = input.leedCertified !== undefined ? (input.leedCertified ? 1 : 0) : existing.leed_certified;
  const facilityType = input.facilityType !== undefined ? parseFacilityType(input.facilityType) : existing.facility_type;
  const defaultDiversionPct = input.defaultDiversionPct !== undefined ? parsePct(input.defaultDiversionPct, "Default diversion %") : existing.default_diversion_pct;
  const certNumber = input.certNumber !== undefined ? text(input.certNumber, 120, { label: "Certification #" }) : existing.cert_number;
  const certExpires = input.certExpires !== undefined ? (input.certExpires ? assertDate(input.certExpires, "Certificate expiry") : "") : existing.cert_expires;
  const active = input.active !== undefined ? (input.active ? 1 : 0) : existing.active;
  let lat = existing.lat;
  let lng = existing.lng;
  if (input.lat !== undefined && input.lng !== undefined && Number.isFinite(Number(input.lat)) && Number.isFinite(Number(input.lng))) {
    lat = Number(input.lat);
    lng = Number(input.lng);
  } else if (address !== existing.address) {
    const pin = await geocode(address);
    lat = pin?.lat ?? null;
    lng = pin?.lng ?? null;
  }
  db.prepare(
    `UPDATE facilities SET name=?, address=?, phone=?, hours=?, materials=?, notes=?, lat=?, lng=?, default_rate_per_ton=?, default_min_fee=?, leed_certified=?, facility_type=?, default_diversion_pct=?, cert_number=?, cert_expires=?, active=?, updated_at=? WHERE id=?`,
  ).run(name, address, phone, hours, materials, notes, lat, lng, defaultRatePerTon, defaultMinFee, leedCertified, facilityType, defaultDiversionPct, certNumber, certExpires, active, nowIso(), id);
  saveFacilityMaterialRates(id, input.materialRates);
  changed();
  return listFacilities().find((f) => f.id === id);
}

export function saveFacilityCertificate(id, input = {}) {
  const existing = db.prepare("SELECT id, cert_filename FROM facilities WHERE id = ?").get(id);
  if (!existing) throw httpError(404, "Facility not found.");
  const saved = saveCertificateDataUrl(input.file, input.name || "", `fac-cert-${id.slice(0, 8)}`);
  if (existing.cert_filename) removeUpload(existing.cert_filename);
  db.prepare("UPDATE facilities SET cert_filename=?, cert_original_name=?, cert_mime=?, updated_at=? WHERE id=?")
    .run(saved.filename, saved.originalName, saved.mime, nowIso(), id);
  changed();
  return listFacilities().find((f) => f.id === id);
}

export function getFacilityCertificate(id) {
  const row = db.prepare("SELECT cert_filename, cert_original_name, cert_mime FROM facilities WHERE id = ?").get(id);
  if (!row || !row.cert_filename) throw httpError(404, "No diversion certificate on file for this facility.");
  const filePath = safeUploadPath(row.cert_filename);
  if (!filePath) throw httpError(404, "Certificate file is missing.");
  return { filePath, originalName: row.cert_original_name || row.cert_filename, mime: row.cert_mime || "application/octet-stream" };
}

export function deleteFacilityCertificate(id) {
  const existing = db.prepare("SELECT id, cert_filename FROM facilities WHERE id = ?").get(id);
  if (!existing) throw httpError(404, "Facility not found.");
  if (existing.cert_filename) removeUpload(existing.cert_filename);
  db.prepare("UPDATE facilities SET cert_filename='', cert_original_name='', cert_mime='', updated_at=? WHERE id=?")
    .run(nowIso(), id);
  changed();
  return listFacilities().find((f) => f.id === id);
}

export async function createDumpster(input) {
  const number = text(input.number, 20, { required: true, label: "Number" }).replace(/^#/, "");
  const size = requireSize(input.sizeId);
  const status = assertEnum(input.status || "in_yard", DUMPSTER_STATUSES, "Status");
  const saved = await dumpsterLocation(status, input, null);
  const id = randomUUID();
  try {
    db.prepare(
      `INSERT INTO dumpsters (
        id, number, size_id, status, customer_name, address, lat, lng, facility_id, location_since, notes, yard_id, sample, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    ).run(
      id, number, size.id, status, saved.customerName, saved.address, saved.lat, saved.lng,
      saved.facilityId, saved.locationSince, saved.notes, saved.yardId, nowIso(),
    );
    db.prepare("UPDATE dumpsters SET created_at = ? WHERE id = ?").run(nowIso(), id);
    recordDumpsterStatus(id, "create");
  } catch (err) {
    uniqueOr(err, `Dumpster ${number} is already in the fleet.`);
  }
  changed();
  return dumpsterById(id);
}

export async function updateDumpster(id, input) {
  const existing = db.prepare("SELECT * FROM dumpsters WHERE id = ?").get(id);
  if (!existing) throw httpError(404, "Dumpster not found.");
  const number = input.number !== undefined ? text(input.number, 20, { required: true, label: "Number" }).replace(/^#/, "") : existing.number;
  let sizeId = existing.size_id;
  if (input.sizeId !== undefined) sizeId = requireSize(input.sizeId, { allowRetired: input.sizeId === existing.size_id }).id;
  const status = input.status !== undefined ? assertEnum(input.status, DUMPSTER_STATUSES, "Status") : existing.status;
  const saved = await dumpsterLocation(status, { ...existingToInput(existing), ...input }, existing);
  try {
    const keepSiteId = status === "on_site" && existing.status === "on_site" && normAddress(saved.address) === normAddress(existing.address) ? existing.site_id : null;
    db.prepare(
      `UPDATE dumpsters SET number=?, size_id=?, status=?, customer_name=?, address=?, lat=?, lng=?, facility_id=?, location_since=?, notes=?, yard_id=?, updated_at=?, site_id=? WHERE id=?`,
    ).run(
      number, sizeId, status, saved.customerName, saved.address, saved.lat, saved.lng,
      saved.facilityId, saved.locationSince, saved.notes, saved.yardId, nowIso(), keepSiteId, id,
    );
    if (input.droppedAt !== undefined) {
      let droppedAt = null;
      if (input.droppedAt) {
        const parsed = new Date(input.droppedAt);
        if (Number.isNaN(parsed.getTime())) throw httpError(400, "Drop time isn't a real date.");
        droppedAt = parsed.toISOString();
      }
      const since = droppedAt ? companyDate(droppedAt) : saved.locationSince;
      const started = input.rentalStartedAt ? new Date(input.rentalStartedAt).toISOString() : existing.rental_started_at;
      db.prepare("UPDATE dumpsters SET dropped_at=?, rental_started_at=?, location_since=? WHERE id=?").run(droppedAt, started, since, id);
    }
    recordDumpsterStatus(id, "edit");
  } catch (err) {
    uniqueOr(err, `Dumpster ${number} is already in the fleet.`);
  }
  changed();
  return dumpsterById(id);
}

export function setDumpsterRetired(id, retired) {
  const existing = db.prepare("SELECT id FROM dumpsters WHERE id = ?").get(id);
  if (!existing) throw httpError(404, "Dumpster not found.");
  db.prepare("UPDATE dumpsters SET retired = ?, updated_at = ? WHERE id = ?").run(retired ? 1 : 0, nowIso(), id);
  recordDumpsterStatus(id, "retire");
  changed();
  return dumpsterById(id);
}

export function deleteDumpster(id) {
  const existing = db.prepare("SELECT id, number FROM dumpsters WHERE id = ?").get(id);
  if (!existing) throw httpError(404, "Dumpster not found.");
  const stamp = nowIso();
  db.exec("BEGIN");
  try {
    db.prepare("UPDATE jobs SET dumpster_id = NULL, updated_at = ? WHERE dumpster_id = ?").run(stamp, id);
    db.prepare("UPDATE dump_trips SET dumpster_id = NULL WHERE dumpster_id = ?").run(id);
    db.prepare("UPDATE attachments SET dumpster_id = NULL WHERE dumpster_id = ?").run(id);
    db.prepare("DELETE FROM dumpsters WHERE id = ?").run(id);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  changed();
  return { ok: true, number: existing.number };
}

export function renameDumpsters(changes) {
  if (!Array.isArray(changes) || !changes.length) throw httpError(400, "Nothing to rename.");
  const all = db.prepare("SELECT id, number FROM dumpsters").all();
  const next = new Map(all.map((row) => [row.id, row.number]));
  for (const change of changes) {
    if (!next.has(change.id)) throw httpError(400, "One of those cans is not in the fleet.");
    next.set(change.id, text(change.number, 40, { required: true, label: "Can number" }).replace(/^#/, ""));
  }
  const values = [...next.values()].map((number) => number.toLowerCase());
  const duplicate = values.find((number, index) => values.indexOf(number) !== index);
  if (duplicate) throw httpError(409, `Number ${duplicate} would be used more than once.`);
  const stamp = nowIso();
  db.exec("BEGIN");
  try {
    for (const id of next.keys()) {
      db.prepare("UPDATE dumpsters SET number = ?, updated_at = ? WHERE id = ?").run(`~${id}`, stamp, id);
    }
    for (const [id, number] of next) {
      db.prepare("UPDATE dumpsters SET number = ?, updated_at = ? WHERE id = ?").run(number, stamp, id);
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    if (String(err.message).includes("UNIQUE")) throw httpError(409, "Those can numbers collide.");
    throw err;
  }
  changed();
  return listDumpsters();
}

function existingToInput(existing) {
  return {
    customerName: existing.customer_name,
    address: existing.address,
    facilityId: existing.facility_id,
    locationSince: existing.location_since,
    notes: existing.notes,
    lat: existing.lat,
    lng: existing.lng,
    yardId: existing.yard_id || null,
  };
}

async function dumpsterLocation(status, input, existing) {
  const notes = input.notes !== undefined ? text(input.notes, 2000, { label: "Notes" }) : existing?.notes || "";
  let customerName = input.customerName !== undefined ? text(input.customerName, 120, { label: "Customer" }) : existing?.customer_name || "";
  let address = input.address !== undefined ? text(input.address, 240, { label: "Address" }) : existing?.address || "";
  let facilityId = input.facilityId !== undefined ? input.facilityId || null : existing?.facility_id || null;
  let lat = input.lat !== undefined ? input.lat : existing?.lat ?? null;
  let lng = input.lng !== undefined ? input.lng : existing?.lng ?? null;
  let yardId = null;
  if (status === "in_yard" || status === "needs_repair") {
    facilityId = null;
    customerName = "";
    const wanted = input.yardId || null;
    const yard = wanted
      ? requireYard(wanted, { allowInactive: wanted === existing?.yard_id })
      : requireYard(defaultYard()?.id || "");
    yardId = yard.id;
    address = yard.address;
    lat = yard.lat;
    lng = yard.lng;
  }
  if (status === "at_dump") {
    if (!facilityId) throw httpError(400, "Pick the disposal facility this can is at.");
    const placed = await placeFromFacility(facilityId);
    facilityId = placed.facilityId;
    address = placed.address;
    lat = placed.lat;
    lng = placed.lng;
    customerName = "";
  }
  if (status === "on_site") {
    facilityId = null;
    if (!customerName) throw httpError(400, "Who has this dumpster? Add the customer name.");
    if (!address) throw httpError(400, "An address is required when a can is on site.");
  }
  const moved = !existing
    || existing.status !== status
    || existing.address !== address
    || (existing.yard_id || null) !== yardId
    || (existing.facility_id || null) !== facilityId;
  let locationSince = existing?.location_since || companyToday();
  if (input.locationSince) locationSince = assertDate(input.locationSince, "On site since");
  else if (moved) locationSince = companyToday();
  if (status === "on_site" && address) {
    const addrChanged = !existing || existing.status !== "on_site" || normAddress(address) !== normAddress(existing.address);
    const hasExplicitPin = input.lat != null && input.lng != null && (!existing || input.lat !== existing.lat || input.lng !== existing.lng);
    if (addrChanged && !hasExplicitPin) {
      const pin = await geocode(address).catch(() => null);
      lat = pin ? pin.lat : null;
      lng = pin ? pin.lng : null;
    } else if ((lat == null || lng == null) && !hasExplicitPin) {
      const pin = await geocode(address).catch(() => null);
      if (pin) { lat = pin.lat; lng = pin.lng; }
    }
  }
  return { customerName, address, lat, lng, facilityId, locationSince, notes, yardId };
}

function nextRouteOrder(date, driverId) {
  const row = db.prepare(
    "SELECT COALESCE(MAX(route_order), -1) AS m FROM jobs WHERE scheduled_date = ? AND ifnull(driver_id, '') = ?",
  ).get(date, driverId || "");
  return row.m + 1;
}

function clientJobId(input) {
  const raw = String(input?.id || "").trim();
  if (!raw) return randomUUID();
  if (!/^[A-Za-z0-9._:-]{8,80}$/.test(raw)) throw httpError(400, "Job id is not valid.");
  return raw;
}

export async function createJob(input) {
  const id = clientJobId(input);
  const already = db.prepare("SELECT id FROM jobs WHERE id = ?").get(id);
  if (already) {
    const row = db.prepare("SELECT * FROM jobs WHERE id = ?").get(id);
    if (!row.series_id && (input.repeatFreq || input.freq)) repeats.startSeriesFromJob(row, input);
    return { job: jobById(id), effect: null, warning: null, duplicate: true };
  }
  const fields = await jobFields(input, null);
  const stamp = nowIso();
  db.prepare(
    `INSERT INTO jobs (
      id, customer_name, customer_phone, address, lat, lng, job_type, size_id, scheduled_date, notes, driver_notes,
      driver_id, truck_id, dumpster_id, facility_id, status, route_order, effect_applied, completed_at, sample, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, 'scheduled', ?, 0, NULL, 0, ?, ?)`,
  ).run(
    id, fields.customerName, fields.customerPhone, fields.address, fields.lat, fields.lng, fields.jobType, fields.sizeId,
    fields.scheduledDate, fields.notes, fields.driverId, fields.truckId, fields.dumpsterId, fields.facilityId,
    nextRouteOrder(fields.scheduledDate, fields.driverId), stamp, stamp,
  );
  const warning = [availabilityWarning(fields), canBookingWarning(id, fields)].filter(Boolean).join(" ") || null;
  db.prepare("UPDATE jobs SET request_token = ?, customer_id = ?, site_id = ?, site_label = ?, po_number = ?, empty_dumpster_id = ? WHERE id = ?").run(randomBytes(9).toString("hex"), fields.customerId, fields.siteId, fields.siteLabel, fields.poNumber, fields.emptyDumpsterId || null, id);
  db.prepare("UPDATE jobs SET return_yard_id = ? WHERE id = ?").run(fields.returnYardId, id);
  if (input.hourlyRate != null && input.hourlyRate !== "" && fields.hourlyRate != null) {
    db.prepare("UPDATE jobs SET hourly_rate = ? WHERE id = ?").run(fields.hourlyRate, id);
  }
  db.prepare("UPDATE jobs SET placement_lat = ?, placement_lng = ?, placement_note = ? WHERE id = ?")
    .run(fields.placementLat, fields.placementLng, fields.placementNote, id);
  const created = db.prepare("SELECT * FROM jobs WHERE id = ?").get(id);
  if (input.repeatFreq || input.freq) repeats.startSeriesFromJob(created, { ...input, scheduledDate: fields.scheduledDate });
  changed();
  return { job: jobById(id), effect: null, warning };
}

export async function updateJob(id, input, user) {
  const existing = db.prepare("SELECT * FROM jobs WHERE id = ?").get(id);
  if (!existing) throw httpError(404, "Job not found.");
  if (existing.status === "cancelled" && user.role === "driver") throw httpError(409, "This stop was canceled by the office.");
  repeats.requireScope(existing, input, user);
  if (user.role === "driver") {
    if (existing.driver_id !== user.driverId) throw httpError(403, "That stop is on someone else's route.");
    const allowed = new Set(["status", "driverNotes", "facilityId", "dumpsterNumber", "emptyDumpsterNumber", "proof", "arrived", "materialId", "dropLat", "dropLng"]);
    for (const key of Object.keys(input)) {
      if (!allowed.has(key)) throw httpError(403, "Drivers can update the stop status, notes, cans, dump facility, material, and proof photo.");
    }
    if (input.status && !["scheduled", "en_route", "done"].includes(input.status)) {
      throw httpError(400, "Drivers can mark a stop scheduled, en route, or done.");
    }
  }
  if (input.arrived && !input.status && existing.status === "scheduled") input = { ...input, status: "en_route" };
  const merged = {
    customerName: input.customerName !== undefined ? input.customerName : existing.customer_name,
    customerPhone: input.customerPhone !== undefined ? input.customerPhone : existing.customer_phone,
    // Moving a load to another job site (without typing an address) takes that site's address.
    address: input.address !== undefined ? input.address
      : (input.siteId && input.siteId !== existing.site_id ? "" : existing.address),
    jobType: input.jobType !== undefined ? input.jobType : existing.job_type,
    sizeId: input.sizeId !== undefined ? input.sizeId : existing.size_id,
    scheduledDate: input.scheduledDate !== undefined ? input.scheduledDate : existing.scheduled_date,
    notes: input.notes !== undefined ? input.notes : existing.notes,
    driverNotes: input.driverNotes !== undefined ? input.driverNotes : existing.driver_notes,
    driverId: input.driverId !== undefined ? input.driverId || null : existing.driver_id,
    truckId: input.truckId !== undefined ? input.truckId || null : existing.truck_id,
    dumpsterId: input.dumpsterId !== undefined ? input.dumpsterId || null : existing.dumpster_id,
    emptyDumpsterId: input.emptyDumpsterId !== undefined ? input.emptyDumpsterId || null : existing.empty_dumpster_id,
    facilityId: input.facilityId !== undefined ? input.facilityId || null : existing.facility_id,
    hourlyRate: input.hourlyRate !== undefined ? input.hourlyRate : existing.hourly_rate,
    customerId: input.customerId !== undefined ? input.customerId || null : existing.customer_id,
    returnYardId: input.returnYardId !== undefined ? input.returnYardId || null : existing.return_yard_id,
    status: input.status !== undefined ? input.status : existing.status,
    siteId: input.siteId !== undefined ? input.siteId || null : existing.site_id,
    poNumber: input.poNumber !== undefined
      ? input.poNumber
      : (input.siteId !== undefined && (input.siteId || null) !== (existing.site_id || null) ? undefined : existing.po_number),
    placementLat: input.placementLat !== undefined ? input.placementLat : existing.placement_lat,
    placementLng: input.placementLng !== undefined ? input.placementLng : existing.placement_lng,
    placementNote: input.placementNote !== undefined ? input.placementNote : existing.placement_note,
  };
  if (user.role === "driver") {
    merged.siteId = existing.site_id;
    merged.poNumber = existing.po_number;
    merged.customerName = existing.customer_name;
    merged.customerPhone = existing.customer_phone;
    merged.address = existing.address;
    merged.jobType = existing.job_type;
    merged.sizeId = existing.size_id;
    merged.scheduledDate = existing.scheduled_date;
    merged.notes = existing.notes;
    merged.driverId = existing.driver_id;
    merged.truckId = existing.truck_id;
    merged.dumpsterId = existing.dumpster_id;
    merged.emptyDumpsterId = existing.empty_dumpster_id;
  }
  if (input.dumpsterNumber) {
    const can = findDumpsterByNumber(input.dumpsterNumber);
    if (merged.jobType !== "swap" && merged.sizeId && can.size_id !== merged.sizeId) {
      const size = db.prepare("SELECT label FROM sizes WHERE id = ?").get(can.size_id);
      throw httpError(400, `Can ${can.number} is a ${size?.label || "different size"}. This stop needs a different can.`);
    }
    merged.dumpsterId = can.id;
  }
  if (input.emptyDumpsterNumber) {
    const empty = findDumpsterByNumber(input.emptyDumpsterNumber);
    if (merged.sizeId && empty.size_id !== merged.sizeId) {
      throw httpError(400, `Empty can ${empty.number} is not the size this swap is leaving.`);
    }
    if (empty.id === merged.dumpsterId) throw httpError(400, "The empty can has to be a different number than the full one.");
    merged.emptyDumpsterId = empty.id;
  }
  if (input.driverId !== undefined && input.truckId === undefined && user.role === "admin") {
    merged.truckId = merged.driverId
      ? db.prepare("SELECT truck_id FROM drivers WHERE id = ?").get(merged.driverId)?.truck_id || null
      : null;
  }
  const fields = await jobFields(merged, existing);
  const nextStatus = assertEnum(merged.status, JOB_STATUSES, "Status");
  if (user.role === "driver") {
    assertDriverPretripUnlocked(user, existing.truck_id || fields.truckId);
  }
  if (user.role === "driver" && (nextStatus === "en_route" || nextStatus === "done") && nextStatus !== existing.status) {
    assertDriverMayMarkStop(user.driverId, fields.truckId, companyToday()); // today's DVIR counts, whatever day the stop is scheduled
  }
  let effectApplied = existing.effect_applied ? 1 : 0;
  let completedAt = existing.completed_at;
  let effect = null;
  const becomingDone = nextStatus === "done" && !effectApplied;
  if (becomingDone && user.role === "driver" && merged.jobType !== "hourly" && !input.dumpsterNumber) {
    throw httpError(400, "Confirm the can number before marking this stop done.");
  }
  if (becomingDone && user.role === "driver" && merged.jobType === "swap" && !input.emptyDumpsterNumber) {
    throw httpError(400, "Confirm the empty can number you are leaving.");
  }
  // A replayed "done" from the offline queue must not save the proof photo twice.
  if (input.proof && !(existing.effect_applied && nextStatus === "done")) saveProof(id, input.proof, user);
  if (becomingDone && user.role === "driver" && merged.jobType !== "hourly") {
    // Settings → "Require photos" can turn this off (default on, as before).
    const photos = db.prepare("SELECT COUNT(*) AS n FROM attachments WHERE job_id = ? AND kind = 'photo'").get(id).n;
    if (!photos && requirePhotos()) throw httpError(400, "Take a proof photo before completing this stop.");
  }
  if (becomingDone && merged.jobType === "hourly") closeOpenSegment(id, nowIso());
  // Coordinate fallback on drop completion: job coords -> linked site coords -> proof photo GPS -> phone GPS ->
  // server-side address geocode. Never overwrites an existing pin, and ensures dropped cans land on the map.
  let gpsFallbackSite = null;
  if (becomingDone && ["dropoff", "swap", "pickup_return"].includes(fields.jobType) && (fields.lat == null || fields.lng == null)) {
    const sitePin = fields.siteId ? db.prepare("SELECT lat, lng FROM customer_sites WHERE id = ?").get(fields.siteId) : null;
    const savedAtt = db.prepare("SELECT gps_lat, gps_lng FROM attachments WHERE job_id = ? AND kind = 'photo' AND gps_lat IS NOT NULL AND gps_lng IS NOT NULL ORDER BY created_at DESC LIMIT 1").get(id);
    let pin = firstValidPin([
      [sitePin?.lat, sitePin?.lng],
      [input.proof?.lat, input.proof?.lng],
      [savedAtt?.gps_lat, savedAtt?.gps_lng],
      [input.dropLat, input.dropLng],
    ]);
    if (!pin && fields.address) {
      const geo = await geocode(fields.address).catch(() => null);
      if (geo) pin = firstValidPin([[geo.lat, geo.lng]]);
    }
    if (pin) {
      fields.lat = pin.lat;
      fields.lng = pin.lng;
      if (fields.siteId) gpsFallbackSite = fields.siteId;
    }
  }
  if (becomingDone) {
    effect = planEffect(fields);
    effectApplied = 1;
    completedAt = nowIso();
  } else if (nextStatus !== "done") {
    effectApplied = 0;
    completedAt = null;
  }
  // The Status dropdown can also cancel or un-cancel. Keep the cancel bookkeeping in step with the Cancel button.
  const cancelMeta = [];
  if (nextStatus === "cancelled" && existing.status !== "cancelled") {
    const doneBefore = existing.status === "done" || !!existing.effect_applied;
    cancelMeta.push(["status_before_cancel", existing.status], ["cancelled_at", nowIso()], ["cancelled_by", user.name || ""]);
    if (!doneBefore && fields.dumpsterId) cancelMeta.push(["released_dumpster_id", fields.dumpsterId]);
    if (!doneBefore && fields.emptyDumpsterId) cancelMeta.push(["released_empty_dumpster_id", fields.emptyDumpsterId]);
  } else if (nextStatus !== "cancelled" && existing.status === "cancelled") {
    cancelMeta.push(["status_before_cancel", null], ["cancelled_at", null], ["cancel_reason", ""], ["cancelled_by", ""]);
  }
  const driverChanged = (existing.driver_id || null) !== fields.driverId;
  const routeOrder = driverChanged ? nextRouteOrder(fields.scheduledDate, fields.driverId) : existing.route_order;
  let nextMaterial = existing.material_id || null;
  if (input.materialId !== undefined) nextMaterial = checkMaterial(input.materialId, { current: existing.material_id || null });
  db.exec("BEGIN");
  try {
    db.prepare(
      `UPDATE jobs SET
        customer_name=?, customer_phone=?, address=?, lat=?, lng=?, job_type=?, size_id=?, scheduled_date=?,
        notes=?, driver_notes=?, driver_id=?, truck_id=?, dumpster_id=?, empty_dumpster_id=?, facility_id=?,
        hourly_rate=?, customer_id=?, return_yard_id=?, status=?, route_order=?, effect_applied=?, completed_at=?, updated_at=?,
        site_id=?, site_label=?, po_number=?,
        placement_lat=?, placement_lng=?, placement_note=?
      WHERE id=?`,
    ).run(
      fields.customerName, fields.customerPhone, fields.address, fields.lat, fields.lng, fields.jobType, fields.sizeId,
      fields.scheduledDate, fields.notes, fields.driverNotes, fields.driverId, fields.truckId, fields.dumpsterId,
      fields.emptyDumpsterId, fields.facilityId, fields.hourlyRate, fields.customerId, fields.returnYardId, nextStatus, routeOrder, effectApplied, completedAt, nowIso(),
      fields.siteId, fields.siteLabel, fields.poNumber, fields.placementLat, fields.placementLng, fields.placementNote, id,
    );
    // The material is required in the driver app before finishing. The server doesn't refuse a finish without
    // one, so completions queued offline by the previous app version (before this feature) still sync; such
    // loads show as "Not recorded" in reports.
    if (gpsFallbackSite) {
      db.prepare("UPDATE customer_sites SET lat = ?, lng = ?, updated_at = ? WHERE id = ? AND (lat IS NULL OR lng IS NULL)").run(fields.lat, fields.lng, nowIso(), gpsFallbackSite);
    }
    if (becomingDone && fields.jobType !== "hourly") {
      snapshotBeforeEffect(id, fields);
      recordDaysOnSite(id, fields, completedAt);
      applyEffect({ ...fields, id });
      // A driver who typed a different can at "Confirm can" changed the office's can: keep an audit entry.
      if (user.role === "driver") {
        logCompletionCanChange(id, "main", existing.dumpster_id, fields.dumpsterId, user, "done");
        if (fields.jobType === "swap") logCompletionCanChange(id, "empty", existing.empty_dumpster_id, fields.emptyDumpsterId, user, "done");
      }
    }
    if (nextMaterial !== (existing.material_id || null)) db.prepare("UPDATE jobs SET material_id = ? WHERE id = ?").run(nextMaterial, id);
    if (nextStatus !== "done" && existing.status === "done") clearSnapshots(id);
    if (nextStatus !== "done" && existing.status === "done") db.prepare("UPDATE jobs SET pickup_days_on_site = NULL WHERE id = ?").run(id);
    for (const [col, value] of cancelMeta) db.prepare(`UPDATE jobs SET ${col} = ? WHERE id = ?`).run(value, id);
    if (nextStatus !== "cancelled" && existing.status === "cancelled" && (existing.released_dumpster_id || existing.released_empty_dumpster_id)) {
      db.prepare("UPDATE jobs SET dumpster_id = COALESCE(dumpster_id, released_dumpster_id), empty_dumpster_id = COALESCE(empty_dumpster_id, released_empty_dumpster_id), released_dumpster_id = NULL, released_empty_dumpster_id = NULL WHERE id = ?").run(id);
    }
    if (nextStatus === "cancelled" && existing.status !== "cancelled" && !(existing.status === "done" || existing.effect_applied)) {
      db.prepare("UPDATE jobs SET dumpster_id = NULL, empty_dumpster_id = NULL WHERE id = ?").run(id);
    }
    // Arrived is a driver step on the phone; going back to scheduled forgets it.
    if (input.arrived && nextStatus !== "done") db.prepare("UPDATE jobs SET arrived_at = COALESCE(arrived_at, ?) WHERE id = ?").run(nowIso(), id);
    if (nextStatus === "scheduled" && existing.status !== "scheduled") db.prepare("UPDATE jobs SET arrived_at = NULL WHERE id = ?").run(id);
    // Finishing or canceling a flagged load clears the "Couldn't complete" flag.
    if (nextStatus === "done" || nextStatus === "cancelled") clearIssueColumns(id);
    if (becomingDone && user.role === "driver" && DUMP_JOB_TYPES.has(fields.jobType)) {
      recordDumpNotification({
        jobId: id,
        dumpsterId: fields.dumpsterId,
        facilityId: fields.facilityId,
        driverId: fields.driverId || user.driverId || null,
      });
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  const updatedRow = db.prepare("SELECT * FROM jobs WHERE id = ?").get(id);
  if (user.role === "admin") {
    try {
      repeats.afterOfficeJobUpdate(existing, updatedRow, input, user);
    } catch (err) {
      const cols = Object.keys(existing).filter((col) => col !== "id");
      db.prepare(`UPDATE jobs SET ${cols.map((col) => `${col}=?`).join(",")} WHERE id=?`).run(...cols.map((col) => existing[col]), id);
      throw err;
    }
  }
  changed();
  const warning = nextStatus === "done" || nextStatus === "cancelled" ? null : canBookingWarning(id, fields);
  return { job: jobById(id), effect, ...(warning ? { warning } : {}) };
}

// The same can on two open loads is almost always a typo. Say so (it does not block the save).
function canBookingWarning(jobId, fields) {
  const notes = [];
  for (const canId of [fields.dumpsterId, fields.emptyDumpsterId]) {
    if (!canId) continue;
    const other = db.prepare(
      `SELECT j.customer_name, j.job_type, j.scheduled_date, d.number FROM jobs j JOIN dumpsters d ON d.id = ?
       WHERE j.id != ? AND j.status IN ('scheduled','en_route') AND (j.dumpster_id = ? OR j.empty_dumpster_id = ?)
       ORDER BY j.scheduled_date LIMIT 1`,
    ).get(canId, jobId, canId, canId);
    if (other) notes.push(`Can ${other.number} is also on ${other.customer_name}'s ${other.job_type.replaceAll("_", " ")} (${other.scheduled_date}). Check the can numbers.`);
  }
  return notes.join(" ") || null;
}

function assertDriverMayMarkStop(driverId, truckId, date) {
  if (!truckId) {
    throw httpError(400, "Pre-trip missing: this stop has no truck. Assign the truck you are driving, then complete that truck's pre-trip.");
  }
  const truck = requireTruck(truckId);
  const state = inspectionStatus(driverId, truckId, date);
  if (state.status === "missing") {
    throw httpError(400, `Pre-trip missing for ${truck.name}. Complete it before you start or mark stops on that truck.`);
  }
  if (state.status === "failed") {
    throw httpError(400, `${truck.name} has an out-of-service defect (${state.failedLabels.join(", ")}). It must be certified repaired before you start or mark stops.`);
  }
}

function failedLabels(inspectionId) {
  return db.prepare(
    `SELECT COALESCE(r.item_label, c.label) AS label FROM inspection_results r
     JOIN checklist_items c ON c.id = r.item_id
     WHERE r.inspection_id = ? AND r.result = 'fail'
     ORDER BY c.sort_order, c.label`,
  ).all(inspectionId).map((r) => r.label);
}

async function jobFields(input, existing) {
  const customerName = text(input.customerName, 120, { required: true, label: "Customer" });
  const customerPhone = text(input.customerPhone, 40, { label: "Phone" });
  // A chosen job site supplies the address when none was typed, and the PO # unless one is given for this load.
  let site = null;
  const siteId = input.siteId || null;
  if (siteId) {
    site = db.prepare("SELECT * FROM customer_sites WHERE id = ?").get(siteId);
    if (!site) throw httpError(400, "That job site is not on file.");
    if (input.customerId && site.customer_id !== input.customerId) throw httpError(400, "That job site belongs to a different customer.");
    if (site.status === "closed" && existing?.site_id !== siteId) throw httpError(400, "That job site is closed. Reopen it on the customer page first.");
  }
  const address = text(input.address || site?.address, 240, { required: true, label: "Address" });
  const poNumber = text(
    input.poNumber !== undefined && input.poNumber !== null ? input.poNumber : (existing && existing.site_id === siteId ? existing.po_number : site?.po_number),
    60,
    { label: "PO #" },
  );
  const siteLabel = site ? (existing && existing.site_id === siteId && existing.site_label ? existing.site_label : site.label || "") : "";
  const jobType = assertEnum(input.jobType, JOB_TYPES, "Job type");
  const scheduledDate = assertDate(input.scheduledDate, "Scheduled date");
  const notes = text(input.notes, 2000, { label: "Notes" });
  const driverNotes = text(input.driverNotes, 2000, { label: "Driver notes" });
  let sizeId = input.sizeId || null;
  if (jobType === "hourly") sizeId = null;
  else if (!sizeId) throw httpError(400, "Pick a dumpster size.");
  else requireSize(sizeId, { allowRetired: existing?.size_id === sizeId });
  let driverId = input.driverId || null;
  let truckId = input.truckId || null;
  if (driverId) requireDriver(driverId);
  if (truckId) requireTruck(truckId);
  let dumpsterId = jobType === "hourly" ? null : input.dumpsterId || null;
  let emptyDumpsterId = jobType === "swap" ? input.emptyDumpsterId || null : null;
  for (const canId of [dumpsterId, emptyDumpsterId]) {
    if (!canId) continue;
    const can = db.prepare("SELECT * FROM dumpsters WHERE id = ?").get(canId);
    if (!can) throw httpError(400, "That dumpster is not in the fleet.");
    if (can.retired && existing?.dumpster_id !== can.id && existing?.empty_dumpster_id !== can.id) {
      throw httpError(400, `Can ${can.number} is retired.`);
    }
  }
  if (emptyDumpsterId && dumpsterId && emptyDumpsterId === dumpsterId) {
    throw httpError(400, "The empty can has to be a different number than the full one.");
  }
  let facilityId = input.facilityId || null;
  if (jobType === "dropoff") facilityId = null;
  let customerId = input.customerId || null;
  if (customerId && !db.prepare("SELECT id FROM customers WHERE id = ?").get(customerId)) {
    throw httpError(400, "That customer is not on the list.");
  }
  let returnYardId = ["swap", "straight_pickup"].includes(jobType) ? input.returnYardId || null : null;
  if (returnYardId) returnYardId = requireYard(returnYardId, { allowInactive: existing?.return_yard_id === returnYardId }).id;
  let hourlyRate = null;
  if (jobType === "hourly" && input.hourlyRate != null && input.hourlyRate !== "") {
    hourlyRate = optionalNumber(input.hourlyRate, "Hourly rate");
  }
  if (facilityId) requireFacility(facilityId, { allowInactive: existing?.facility_id === facilityId });
  let lat = existing?.lat ?? null;
  let lng = existing?.lng ?? null;
  if (!existing || existing.address !== address) {
    if (site && site.lat != null && normAddress(site.address) === normAddress(address)) {
      lat = site.lat;
      lng = site.lng;
    } else {
      const pin = await geocode(address);
      lat = pin?.lat ?? null;
      lng = pin?.lng ?? null;
      if (site && pin && site.lat == null && normAddress(site.address) === normAddress(address)) {
        db.prepare("UPDATE customer_sites SET lat = ?, lng = ? WHERE id = ?").run(pin.lat, pin.lng, site.id);
      }
    }
  }
  return {
    customerName, customerPhone, address, lat, lng, jobType, sizeId, scheduledDate, notes, driverNotes,
    driverId, truckId, dumpsterId, emptyDumpsterId, facilityId, hourlyRate,
    customerId: input.customerId || site?.customer_id || null,
    siteId: site ? site.id : null,
    siteLabel,
    poNumber,
    returnYardId,
    ...placementAfterAddressChange(existing, address, parsePlacement(input, existing)),
  };
}

const DUMPS = new Set(["swap", "pickup_return", "straight_pickup"]);

function planEffect(fields) {
  if (fields.jobType === "hourly") return "Hourly stop closed. No can to move.";
  if (!fields.dumpsterId) throw httpError(400, "Assign a dumpster before completing this stop.");
  const can = db.prepare("SELECT number FROM dumpsters WHERE id = ?").get(fields.dumpsterId);
  if (!can) throw httpError(400, "That dumpster is no longer in the fleet.");
  if (DUMPS.has(fields.jobType) && !fields.facilityId) throw httpError(400, "Pick the disposal facility before completing this stop.");
  if (fields.jobType === "swap" && !fields.emptyDumpsterId) throw httpError(400, "Choose the empty can this swap leaves behind.");
  if (fields.jobType === "dropoff") return `Can ${can.number} is now on site at ${fields.address}.`;
  const yardLabel = () => {
    const y = resolveReturnYard(fields.returnYardId, fields.truckId);
    return listYards().filter((item) => item.active).length > 1 ? y.name : "the yard";
  };
  if (fields.jobType === "straight_pickup") return `Can ${can.number} was dumped and is back in ${yardLabel()}.`;
  if (fields.jobType === "pickup_return") return `Can ${can.number} was dumped and returned. Days on site start over. The original drop time stays.`;
  const empty = db.prepare("SELECT number FROM dumpsters WHERE id = ?").get(fields.emptyDumpsterId);
  return `Can ${can.number} is back in ${yardLabel()}. Empty can ${empty.number} is on site.`;
}

function placeOnSite(canId, fields, stamp, today, keepStart) {
  const existing = db.prepare("SELECT rental_started_at, dropped_at FROM dumpsters WHERE id = ?").get(canId);
  const started = keepStart ? (existing?.rental_started_at || existing?.dropped_at || stamp) : stamp;
  db.prepare(
    `UPDATE dumpsters SET status='on_site', yard_id=NULL, customer_name=?, address=?, lat=?, lng=?, facility_id=NULL,
      location_since=?, dropped_at=?, rental_started_at=?, updated_at=?, site_id=?, customer_id=COALESCE(?, customer_id) WHERE id=?`,
  ).run(fields.customerName, fields.address, fields.lat, fields.lng, today, stamp, started, stamp, fields.siteId || null, fields.customerId || null, canId);
}

function returnToYard(canId, stamp, today, yard) {
  db.prepare(
    `UPDATE dumpsters SET status='in_yard', yard_id=?, customer_name='', address=?, lat=?, lng=?, facility_id=NULL,
      location_since=?, dropped_at=NULL, rental_started_at=NULL, updated_at=?, site_id=NULL WHERE id=?`,
  ).run(yard.id, yard.address, yard.lat, yard.lng, today, stamp, canId);
}

// The pickup clears the can's drop date, so keep how long it sat on site on the job itself (for the monthly report).
function recordDaysOnSite(jobId, fields, completedAt) {
  if (!["swap", "pickup_return", "straight_pickup"].includes(fields.jobType) || !fields.dumpsterId) return;
  const can = db.prepare("SELECT rental_started_at, dropped_at FROM dumpsters WHERE id = ?").get(fields.dumpsterId);
  const start = can?.rental_started_at || can?.dropped_at;
  if (!start) return;
  const days = Math.max(0, daysBetween(companyDate(start), companyDate(completedAt)));
  db.prepare("UPDATE jobs SET pickup_days_on_site = ? WHERE id = ?").run(days, jobId);
}

function applyEffect(fields) {
  const today = companyToday();
  const stamp = nowIso();
  if (fields.jobType === "dropoff") {
    placeOnSite(fields.dumpsterId, fields, stamp, today, false);
    recordDumpsterStatus(fields.dumpsterId, "job", { jobId: fields.id, at: stamp });
    return;
  }
  if (fields.jobType === "pickup_return") {
    placeOnSite(fields.dumpsterId, fields, stamp, today, true);
    recordDumpsterStatus(fields.dumpsterId, "job", { jobId: fields.id, at: stamp });
    return;
  }
  if (fields.jobType === "straight_pickup") {
    returnToYard(fields.dumpsterId, stamp, today, resolveReturnYard(fields.returnYardId, fields.truckId));
    recordDumpsterStatus(fields.dumpsterId, "job", { jobId: fields.id, at: stamp });
    return;
  }
  if (fields.jobType === "swap") {
    returnToYard(fields.dumpsterId, stamp, today, resolveReturnYard(fields.returnYardId, fields.truckId));
    placeOnSite(fields.emptyDumpsterId, fields, stamp, today, false);
    recordDumpsterStatus(fields.dumpsterId, "job", { jobId: fields.id, at: stamp });
    recordDumpsterStatus(fields.emptyDumpsterId, "job", { jobId: fields.id, at: stamp });
  }
}

/** First finite coordinate pair with lat in [-90, 90], lng in [-180, 180], and not (0, 0). */
function firstValidPin(pairs) {
  for (const [rawLat, rawLng] of pairs) {
    if (rawLat == null || rawLng == null || rawLat === "" || rawLng === "") continue;
    const lat = Number(rawLat);
    const lng = Number(rawLng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) continue;
    if (lat === 0 && lng === 0) continue;
    return { lat, lng };
  }
  return null;
}

function saveProof(jobId, proof, user) {
  if (!proof?.file) throw httpError(400, "The proof photo was empty.");
  const saved = saveDataUrl(proof.file, "proof");
  const takenAt = proof.takenAt && !Number.isNaN(Date.parse(proof.takenAt)) ? new Date(proof.takenAt).toISOString() : nowIso();
  const lat = proof.lat == null || proof.lat === "" ? null : Number(proof.lat);
  const lng = proof.lng == null || proof.lng === "" ? null : Number(proof.lng);
  db.prepare(
    `INSERT INTO attachments (
      id, kind, job_id, dumpster_id, inspection_id, dump_trip_id, caption, photo_label,
      ticket_number, facility_id, gross_lb, tare_lb, net_lb, ticket_fee, filename, mime, byte_size,
      created_by, sample, created_at, taken_at, gps_lat, gps_lng
    ) VALUES (?, 'photo', ?, NULL, NULL, NULL, ?, 'after', '', NULL, NULL, NULL, NULL, NULL, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
  ).run(
    randomUUID(), jobId, "Proof photo", saved.filename, saved.mime, saved.byteSize, user.id, nowIso(),
    takenAt, Number.isFinite(lat) ? lat : null, Number.isFinite(lng) ? lng : null,
  );
}

export function reorderJobs(date, columns) {
  assertDate(date, "Date");
  if (!Array.isArray(columns)) throw httpError(400, "Columns are required.");
  const all = db.prepare(
    `SELECT j.id, j.truck_id, j.driver_id FROM jobs j WHERE j.scheduled_date = ? AND ${repeats.HIDE_PAUSED_SQL}`,
  ).all(date);
  const byId = new Map(all.map((j) => [j.id, j]));
  const seen = new Set();
  db.exec("BEGIN");
  try {
    for (const column of columns) {
      const driverId = column.driverId || null;
      if (driverId) requireDriver(driverId);
      const ids = column.jobIds || [];
      ids.forEach((jobId, index) => {
        const job = byId.get(jobId);
        if (!job) throw httpError(400, "A job on the board is not on this date.");
        if (seen.has(jobId)) throw httpError(400, "A job was listed twice.");
        seen.add(jobId);
        let truckId = job.truck_id;
        if ((job.driver_id || null) !== driverId) {
          truckId = driverId ? db.prepare("SELECT truck_id FROM drivers WHERE id = ?").get(driverId)?.truck_id || null : null;
        }
        db.prepare("UPDATE jobs SET driver_id=?, truck_id=?, route_order=?, updated_at=? WHERE id=?").run(
          driverId, truckId, index, nowIso(), jobId,
        );
      });
    }
    if (seen.size !== all.length) throw httpError(400, "Refresh the board and try that move again.");
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  changed();
  return { ok: true };
}

export function createDumpTrip(input, user) {
  const tripDate = assertDate(input.tripDate || companyToday(), "Trip date");
  const facility = requireFacility(input.facilityId);
  let dumpsterId = input.dumpsterId || null;
  let jobId = input.jobId || null;
  if (dumpsterId && !db.prepare("SELECT id FROM dumpsters WHERE id = ?").get(dumpsterId)) {
    throw httpError(400, "That dumpster is not in the fleet.");
  }
  if (jobId) {
    const job = db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId);
    if (!job) throw httpError(400, "That job was not found.");
    if (user.role === "driver" && job.driver_id !== user.driverId) throw httpError(403, "That stop is on someone else's route.");
  }
  const tonnage = optionalNumber(input.tonnage, "Tonnage");
  const tripMaterial = input.materialId ? checkMaterial(input.materialId) : null;
  const notes = text(input.notes, 2000, { label: "Notes" });
  const placeCan = input.placeCan !== false && !!dumpsterId;
  const id = randomUUID();
  db.exec("BEGIN");
  try {
    db.prepare(
      `INSERT INTO dump_trips (id, trip_date, facility_id, dumpster_id, job_id, tonnage, notes, created_by, sample, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    ).run(id, tripDate, facility.id, dumpsterId, jobId, tonnage, notes, user.id, nowIso());
    if (tripMaterial) {
      db.prepare("UPDATE dump_trips SET material_id = ? WHERE id = ?").run(tripMaterial, id);
      if (jobId) db.prepare("UPDATE jobs SET material_id = ? WHERE id = ?").run(tripMaterial, jobId);
    }
    if (placeCan) {
      db.prepare(
        `UPDATE dumpsters SET status='at_dump', yard_id=NULL, customer_name='', address=?, lat=?, lng=?, facility_id=?, location_since=?, updated_at=?, site_id=NULL WHERE id=?`,
      ).run(facility.address, facility.lat, facility.lng, facility.id, tripDate, nowIso(), dumpsterId);
      recordDumpsterStatus(dumpsterId, "trip", { jobId });
    }
    if (user.role === "driver") {
      recordDumpNotification({ jobId, dumpTripId: id, dumpsterId, facilityId: facility.id, driverId: user.driverId, tons: tonnage });
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  changed();
  return dumpTripById(id);
}

function mapTrip(r) {
  return {
    id: r.id,
    tripDate: r.trip_date,
    facilityId: r.facility_id,
    facilityName: r.facility_name,
    facilityAddress: r.facility_address,
    dumpsterId: r.dumpster_id,
    dumpsterNumber: r.dumpster_number || null,
    jobId: r.job_id,
    customerName: r.customer_name || null,
    tonnage: r.tonnage,
    notes: r.notes,
    sample: !!r.sample,
    createdAt: r.created_at,
  };
}

const TRIP_SELECT = `
SELECT t.*, f.name AS facility_name, f.address AS facility_address,
  du.number AS dumpster_number, j.customer_name
FROM dump_trips t
JOIN facilities f ON f.id = t.facility_id
LEFT JOIN dumpsters du ON du.id = t.dumpster_id
LEFT JOIN jobs j ON j.id = t.job_id
`;

export function listDumpTrips() {
  return db.prepare(`${TRIP_SELECT} ORDER BY t.trip_date DESC, t.created_at DESC LIMIT 100`).all().map(mapTrip);
}

function dumpTripById(id) {
  const row = db.prepare(`${TRIP_SELECT} WHERE t.id = ?`).get(id);
  if (!row) return null;
  return { ...mapTrip(row), attachments: listAttachments({ dumpTripId: id }) };
}

export function getDumpTrip(id) {
  const trip = dumpTripById(id);
  if (!trip) throw httpError(404, "Dump trip not found.");
  return trip;
}

// ---------- DVIR checklist (sections + items) ----------
const CHECKLIST_SELECT = `
SELECT i.*, s.name AS section_name, s.sort_order AS section_order, s.active AS section_active
FROM checklist_items i LEFT JOIN checklist_sections s ON s.id = i.section_id
`;
const CHECKLIST_ORDER = "ORDER BY COALESCE(s.sort_order, 9999), i.sort_order, i.label";

function mapChecklistItem(r) {
  return {
    id: r.id,
    label: r.label,
    details: r.details,
    sortOrder: r.sort_order,
    active: !!r.active && r.section_active !== 0,
    itemActive: !!r.active,
    sectionId: r.section_id || null,
    sectionName: r.section_name || "Other items",
    unsafeIfFailed: !!r.unsafe_if_failed,
    regRef: r.reg_ref || "",
  };
}

export function listChecklist() {
  return db.prepare(`${CHECKLIST_SELECT} ${CHECKLIST_ORDER}`).all().map(mapChecklistItem);
}

export function listChecklistSections() {
  return db.prepare("SELECT * FROM checklist_sections ORDER BY sort_order, name").all().map((r) => ({
    id: r.id,
    name: r.name,
    sortOrder: r.sort_order,
    active: !!r.active,
  }));
}

function requireSection(id) {
  const row = db.prepare("SELECT * FROM checklist_sections WHERE id = ?").get(id);
  if (!row) throw httpError(400, "That checklist section does not exist.");
  return row;
}

export function createChecklistSection(input) {
  const name = text(input.name, 80, { required: true, label: "Section name" });
  const max = db.prepare("SELECT COALESCE(MAX(sort_order), 0) AS m FROM checklist_sections WHERE id != 'sec-other'").get().m;
  const id = randomUUID();
  db.prepare("INSERT INTO checklist_sections (id, name, sort_order, active, updated_at) VALUES (?, ?, ?, 1, ?)").run(id, name, max + 10, nowIso());
  changed();
  return listChecklistSections().find((s) => s.id === id);
}

export function updateChecklistSection(id, input) {
  const existing = requireSection(id);
  const name = input.name !== undefined ? text(input.name, 80, { required: true, label: "Section name" }) : existing.name;
  const active = input.active !== undefined ? (input.active ? 1 : 0) : existing.active;
  db.prepare("UPDATE checklist_sections SET name=?, active=?, updated_at=? WHERE id=?").run(name, active, nowIso(), id);
  changed();
  return listChecklistSections().find((s) => s.id === id);
}

export function reorderChecklistSections(ids) {
  if (!Array.isArray(ids)) throw httpError(400, "Send the section order.");
  db.exec("BEGIN");
  try {
    ids.forEach((id, index) => {
      db.prepare("UPDATE checklist_sections SET sort_order=?, updated_at=? WHERE id=?").run((index + 1) * 10, nowIso(), id);
    });
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  changed();
  return listChecklistSections();
}

export function createChecklistItem(input) {
  const label = text(input.label, 120, { required: true, label: "Item" });
  const details = text(input.details, 300, { label: "Details" });
  const sectionId = input.sectionId ? requireSection(input.sectionId).id : (db.prepare("SELECT id FROM checklist_sections ORDER BY sort_order LIMIT 1").get()?.id || null);
  const max = db.prepare("SELECT COALESCE(MAX(sort_order), 0) AS m FROM checklist_items").get().m;
  const id = randomUUID();
  db.prepare(
    "INSERT INTO checklist_items (id, label, details, sort_order, active, updated_at, section_id, unsafe_if_failed, reg_ref) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)",
  ).run(id, label, details, max + 10, nowIso(), sectionId, input.unsafeIfFailed ? 1 : 0, text(input.regRef, 60, { label: "Reference" }));
  changed();
  return listChecklist().find((item) => item.id === id);
}

export function updateChecklistItem(id, input) {
  const existing = db.prepare("SELECT * FROM checklist_items WHERE id = ?").get(id);
  if (!existing) throw httpError(404, "Checklist item not found.");
  const label = input.label !== undefined ? text(input.label, 120, { required: true, label: "Item" }) : existing.label;
  const details = input.details !== undefined ? text(input.details, 300, { label: "Details" }) : existing.details;
  const active = input.active !== undefined ? (input.active ? 1 : 0) : existing.active;
  const sortOrder = input.sortOrder !== undefined ? Number(input.sortOrder) : existing.sort_order;
  const sectionId = input.sectionId !== undefined ? requireSection(input.sectionId).id : existing.section_id;
  const unsafe = input.unsafeIfFailed !== undefined ? (input.unsafeIfFailed ? 1 : 0) : existing.unsafe_if_failed;
  const regRef = input.regRef !== undefined ? text(input.regRef, 60, { label: "Reference" }) : existing.reg_ref;
  db.prepare("UPDATE checklist_items SET label=?, details=?, active=?, sort_order=?, section_id=?, unsafe_if_failed=?, reg_ref=?, updated_at=? WHERE id=?").run(
    label, details, active, sortOrder, sectionId, unsafe, regRef, nowIso(), id,
  );
  changed();
  return listChecklist().find((item) => item.id === id);
}

export function reorderChecklist(ids) {
  if (!Array.isArray(ids)) throw httpError(400, "Send the checklist order.");
  db.exec("BEGIN");
  try {
    ids.forEach((id, index) => {
      db.prepare("UPDATE checklist_items SET sort_order=?, updated_at=? WHERE id=?").run((index + 1) * 10, nowIso(), id);
    });
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  changed();
  return listChecklist();
}

function activeChecklist() {
  return listChecklist().filter((item) => item.active);
}

// ---------- DVIR: defects, review of the last report, lock ----------
function mapDefect(row) {
  return {
    id: row.id,
    truckId: row.truck_id,
    truckName: row.truck_name,
    itemId: row.item_id || null,
    itemLabel: row.item_label,
    status: row.status,
    outOfService: !!row.out_of_service,
    notes: row.notes,
    openedAt: row.opened_at,
    inspectionId: row.inspection_id || null,
    reportDate: row.report_date || null,
    reportDriver: row.report_driver || null,
    certification: row.status === "repaired" ? (row.certification || "repaired") : null,
    certName: row.cert_name || null,
    certRole: row.cert_role || null,
    certSignatureUrl: row.cert_signature_file ? `/api/defects/${row.id}/signature` : null,
    repairedAt: row.repaired_at,
    repairNotes: row.repair_notes,
  };
}

const DEFECT_SELECT = `
SELECT d.*, t.name AS truck_name, i.inspection_date AS report_date, dr.name AS report_driver
FROM defects d
JOIN trucks t ON t.id = d.truck_id
LEFT JOIN inspections i ON i.id = d.inspection_id
LEFT JOIN drivers dr ON dr.id = i.driver_id
`;

export function listDefects(status) {
  const rows = db.prepare(`${DEFECT_SELECT} ${status ? "WHERE d.status = ?" : ""} ORDER BY d.opened_at DESC`).all(...(status ? [status] : []));
  return rows.map(mapDefect);
}

export function openDefects(truckId) {
  const rows = db.prepare(`${DEFECT_SELECT} WHERE d.status = 'open' ${truckId ? "AND d.truck_id = ?" : ""} ORDER BY d.opened_at DESC`).all(...(truckId ? [truckId] : []));
  return rows.map(mapDefect);
}

function openUnsafeDefects(truckId) {
  return openDefects(truckId).filter((defect) => defect.outOfService);
}

export function defectSignaturePath(id) {
  return db.prepare("SELECT cert_signature_file FROM defects WHERE id = ?").get(id)?.cert_signature_file || null;
}

// 396.13(b)/(c): the next driver reviews the last report's defects and the repair certification, and signs.
// Pending = still-open defects, plus defects certified since a driver last reviewed them.
export function reviewPending(truckId) {
  const rows = db.prepare(
    `${DEFECT_SELECT}
     WHERE d.truck_id = ? AND (
       d.status = 'open'
       OR NOT EXISTS (
         SELECT 1 FROM dvir_review_defects rd JOIN dvir_reviews r ON r.id = rd.review_id
         WHERE rd.defect_id = d.id AND r.reviewed_at >= COALESCE(d.repaired_at, '')
       )
     )
     ORDER BY d.opened_at`,
  ).all(truckId);
  return rows.map(mapDefect);
}

function dvirReviewByTruck(truckIds) {
  const out = {};
  for (const id of new Set(truckIds)) out[id] = reviewPending(id);
  return out;
}

function isoValid(value) {
  const t = Date.parse(value);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

export async function submitInspection(input, user) {
  if (user.role !== "driver") throw httpError(403, "The driver behind the wheel submits the pre-trip.");
  const truck = requireTruck(input.truckId);
  const driver = db.prepare("SELECT * FROM drivers WHERE id = ?").get(user.driverId);
  if (!driver) throw httpError(403, "Sign in as a driver to submit the inspection.");
  const clientId = input.clientId ? String(input.clientId).slice(0, 80) : null;
  if (clientId) {
    const dup = db.prepare("SELECT id FROM inspections WHERE client_id = ?").get(clientId);
    if (dup) return getInspection(dup.id); // same report arriving twice (a retried sync)
  }
  // A report that was filled in offline and synced later cannot know what changed in between,
  // so it is accepted without the acknowledgement check. The out-of-service lock does not depend on it.
  const lenient = input.submittedOffline === true || (Date.parse(input.performedAt) && Date.now() - Date.parse(input.performedAt) > 120000);
  const items = activeChecklist();
  if (!items.length) throw httpError(400, "The office has not published a checklist yet.");
  const results = Array.isArray(input.results) ? input.results : [];
  const byItem = new Map(results.map((row) => [row?.itemId, row]));
  const unanswered = items.find((item) => !["pass", "fail"].includes(byItem.get(item.id)?.result));
  if (unanswered) throw httpError(400, `Mark Pass or Fail for every item. Still open: ${unanswered.label}.`);
  const normalized = items.map((item) => {
    const row = byItem.get(item.id);
    const note = text(row.note, 500, { label: "Note" });
    if (row.result === "fail" && !note) throw httpError(400, `Describe the defect for the failed item: ${item.label}.`);
    const photos = row.result === "fail" && Array.isArray(row.photos) ? row.photos.filter(Boolean).slice(0, 4) : [];
    return {
      item,
      result: row.result,
      note,
      oos: row.result === "fail" && (item.unsafeIfFailed || row.outOfService === true),
      photos,
    };
  });
  const odometer = Number(input.odometer);
  if (input.odometer === "" || input.odometer == null || !Number.isInteger(odometer) || odometer < 0 || odometer > 9999999) {
    throw httpError(400, "Enter the odometer in whole miles.");
  }
  if (input.confirmed !== true) throw httpError(400, "Check the box to certify the inspection before submitting.");
  if (!input.signatureImage) throw httpError(400, "Sign with your finger in the signature box.");

  const pending = reviewPending(truck.id);
  const seen = new Set((Array.isArray(input.reviewedDefectIds) ? input.reviewedDefectIds : []).map(String));
  if (!lenient) {
    const missing = pending.filter((d) => !seen.has(d.id));
    if (missing.length) throw httpError(400, `Review the last report's defects first: ${missing.map((d) => d.itemLabel).join(", ")}.`);
  }
  const toAck = pending.filter((d) => seen.has(d.id));
  if (toAck.length && (!input.reviewSignatureImage || input.reviewConfirmed !== true)) {
    throw httpError(400, "Sign to acknowledge you reviewed the last report and its repair certification.");
  }

  const stamp = nowIso();
  let performedAt = isoValid(input.performedAt);
  const now = Date.now();
  if (!performedAt || Date.parse(performedAt) > now + 10 * 60000 || Date.parse(performedAt) < now - 48 * 3600000) performedAt = stamp;
  const date = companyDate(performedAt);
  const existing = db.prepare("SELECT id FROM inspections WHERE driver_id = ? AND truck_id = ? AND inspection_date = ?").get(driver.id, truck.id, date);
  if (existing) throw httpError(409, `You already submitted a DVIR for ${truck.name} on ${date}. Reports are not edited after they are signed.`);
  const lat = Number(input.gps?.lat);
  const lng = Number(input.gps?.lng);
  const hasGps = Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  const accuracy = Number(input.gps?.accuracy);

  const saved = [];
  const keep = (file) => { saved.push(file.filename); return file; };
  const id = randomUUID();
  db.exec("BEGIN");
  try {
    const signature = keep(saveDataUrl(input.signatureImage, "sign"));
    const failures = normalized.filter((row) => row.result === "fail");
    db.prepare(
      `INSERT INTO inspections (
        id, truck_id, driver_id, inspection_date, odometer, notes, signature_name, signature_file, created_at, updated_at,
        dvir_version, performed_at, gps_lat, gps_lng, gps_accuracy, outcome, esign_consent_at, client_id, defects_ack
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id, truck.id, driver.id, date, odometer, text(input.notes, 2000, { label: "Notes" }), driver.name, signature.filename, stamp, stamp,
      performedAt, hasGps ? lat : null, hasGps ? lng : null, Number.isFinite(accuracy) ? accuracy : null,
      failures.length ? "defects_found" : "no_defects", stamp, clientId, toAck.length ? 1 : 0,
    );
    const insertResult = db.prepare(
      `INSERT INTO inspection_results (id, inspection_id, item_id, result, note, item_label, section_name, out_of_service, defect_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertPhoto = db.prepare(
      `INSERT INTO attachments (
        id, kind, job_id, dumpster_id, inspection_id, dump_trip_id, caption, photo_label,
        ticket_number, facility_id, gross_lb, tare_lb, net_lb, ticket_fee, filename, mime, byte_size,
        created_by, sample, created_at, result_item_id
      ) VALUES (?, 'photo', NULL, NULL, ?, NULL, ?, 'other', '', NULL, NULL, NULL, NULL, NULL, ?, ?, ?, ?, 0, ?, ?)`,
    );
    for (const row of normalized) {
      let defectId = null;
      if (row.result === "fail") {
        const open = db.prepare("SELECT * FROM defects WHERE truck_id = ? AND status = 'open' AND (item_id = ? OR item_label = ?)").get(truck.id, row.item.id, row.item.label);
        if (open) {
          defectId = open.id;
          if (row.oos && !open.out_of_service) db.prepare("UPDATE defects SET out_of_service = 1 WHERE id = ?").run(open.id);
        } else {
          defectId = randomUUID();
          db.prepare(
            `INSERT INTO defects (id, truck_id, inspection_id, item_label, status, notes, opened_by, opened_at, repair_notes, out_of_service, item_id)
             VALUES (?, ?, ?, ?, 'open', ?, ?, ?, '', ?, ?)`,
          ).run(defectId, truck.id, id, row.item.label, row.note, user.id, stamp, row.oos ? 1 : 0, row.item.id);
        }
        for (const photo of row.photos) {
          const file = keep(saveDataUrl(photo, "inspect"));
          insertPhoto.run(randomUUID(), id, `${row.item.label}: defect photo`, file.filename, file.mime, file.byteSize, user.id, stamp, row.item.id);
        }
      }
      insertResult.run(randomUUID(), id, row.item.id, row.result, row.note, row.item.label, row.item.sectionName, row.oos ? 1 : 0, defectId);
    }
    if (toAck.length) {
      const reviewSig = keep(saveDataUrl(input.reviewSignatureImage, "review"));
      const reviewId = randomUUID();
      db.prepare(
        "INSERT INTO dvir_reviews (id, inspection_id, driver_id, truck_id, signature_name, signature_file, reviewed_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ).run(reviewId, id, driver.id, truck.id, driver.name, reviewSig.filename, stamp);
      for (const defect of toAck) {
        db.prepare("INSERT INTO dvir_review_defects (review_id, defect_id, defect_state) VALUES (?, ?, ?)").run(
          reviewId, defect.id, defect.status === "open" ? "open" : (defect.certification || "repaired"),
        );
      }
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    for (const file of saved) removeUpload(file);
    throw err;
  }
  changed();
  return getInspection(id);
}

export function repairDefect(id, input, user) {
  const row = db.prepare("SELECT * FROM defects WHERE id = ?").get(id);
  if (!row) throw httpError(404, "Defect not found.");
  if (row.status !== "open") throw httpError(409, "That defect is already certified.");
  const certification = assertEnum(input.certification || "repaired", ["repaired", "not_needed"], "Certification");
  const notes = text(input.notes, 2000, { label: "Notes" });
  if (certification === "not_needed" && !notes) throw httpError(400, "Say why the repair is not needed to operate the truck safely.");
  const certName = text(input.signerName || user.name, 80, { required: true, label: "Your name" });
  const certRole = assertEnum(input.signerRole || "office", ["mechanic", "office"], "Role");
  if (!input.signatureImage) throw httpError(400, "Sign in the signature box to certify.");
  const file = saveDataUrl(input.signatureImage, "repairsign");
  let photo = row.photo_file;
  try {
    if (input.photo) photo = saveDataUrl(input.photo, "repair").filename;
    db.prepare(
      `UPDATE defects SET status = 'repaired', certification = ?, cert_name = ?, cert_role = ?, cert_signature_file = ?,
        repaired_by = ?, repaired_at = ?, repair_notes = ?, photo_file = ? WHERE id = ?`,
    ).run(certification, certName, certRole, file.filename, user.id, nowIso(), notes, photo, id);
  } catch (err) {
    removeUpload(file.filename);
    throw err;
  }
  changed();
  return listDefects().find((defect) => defect.id === id);
}

// ---------- DVIR records ----------
export function listInspections({ truckId, driverId, date, from, to } = {}) {
  const clauses = [];
  const params = [];
  if (truckId) { clauses.push("i.truck_id = ?"); params.push(truckId); }
  if (driverId) { clauses.push("i.driver_id = ?"); params.push(driverId); }
  if (date) { clauses.push("i.inspection_date = ?"); params.push(assertDate(date, "Date")); }
  if (from) { clauses.push("i.inspection_date >= ?"); params.push(assertDate(from, "From date")); }
  if (to) { clauses.push("i.inspection_date <= ?"); params.push(assertDate(to, "To date")); }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const rows = db.prepare(
    `SELECT i.*, t.name AS truck_name, d.name AS driver_name
     FROM inspections i
     JOIN trucks t ON t.id = i.truck_id
     JOIN drivers d ON d.id = i.driver_id
     ${where}
     ORDER BY i.inspection_date DESC, COALESCE(i.performed_at, i.created_at) DESC, t.name, d.name`,
  ).all(...params);
  return rows.map((row) => summarizeInspection(row));
}

function summarizeInspection(row) {
  const failed = failedLabels(row.id);
  const defects = db.prepare(
    `SELECT d.id, d.status, d.out_of_service FROM inspection_results r JOIN defects d ON d.id = r.defect_id WHERE r.inspection_id = ?`,
  ).all(row.id);
  return {
    id: row.id,
    version: row.dvir_version || 0,
    truckId: row.truck_id,
    truckName: row.truck_name,
    driverId: row.driver_id,
    driverName: row.driver_name,
    inspectionDate: row.inspection_date,
    performedAt: row.performed_at || row.created_at,
    odometer: row.odometer,
    notes: row.notes,
    signatureName: row.signature_name,
    signatureUrl: row.signature_file ? `/api/inspections/${row.id}/signature` : null,
    gps: row.gps_lat != null && row.gps_lng != null ? { lat: row.gps_lat, lng: row.gps_lng, accuracy: row.gps_accuracy } : null,
    outcome: row.outcome || (failed.length ? "defects_found" : "no_defects"),
    status: failed.length ? "failed" : "done",
    failedLabels: failed,
    outOfService: db.prepare("SELECT COUNT(*) AS n FROM inspection_results WHERE inspection_id = ? AND out_of_service = 1").get(row.id).n > 0,
    defectCount: failed.length,
    defectsOpen: defects.filter((d) => d.status === "open").length,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function getInspection(id) {
  const row = db.prepare(
    `SELECT i.*, t.name AS truck_name, d.name AS driver_name
     FROM inspections i
     JOIN trucks t ON t.id = i.truck_id
     JOIN drivers d ON d.id = i.driver_id
     WHERE i.id = ?`,
  ).get(id);
  if (!row) throw httpError(404, "Inspection not found.");
  const attachments = listAttachments({ inspectionId: id });
  const results = db.prepare(
    `SELECT r.result, r.note, r.item_label, r.section_name, r.out_of_service, r.defect_id,
            c.id AS item_id, c.label AS live_label, c.details, c.sort_order, c.reg_ref,
            s.name AS live_section, COALESCE(s.sort_order, 9999) AS section_order
     FROM inspection_results r
     JOIN checklist_items c ON c.id = r.item_id
     LEFT JOIN checklist_sections s ON s.id = c.section_id
     WHERE r.inspection_id = ?
     ORDER BY COALESCE(s.sort_order, 9999), c.sort_order, c.label`,
  ).all(id).map((r) => ({
    itemId: r.item_id,
    label: r.item_label || r.live_label,
    section: r.section_name || r.live_section || "Other items",
    details: r.details,
    regRef: r.reg_ref || "",
    result: r.result,
    note: r.note,
    outOfService: !!r.out_of_service,
    defectId: r.defect_id || null,
    photos: attachments.filter((a) => a.resultItemId === r.item_id),
  }));
  const defectIds = [...new Set(results.map((r) => r.defectId).filter(Boolean))];
  const defects = defectIds.map((defectId) => mapDefect(db.prepare(`${DEFECT_SELECT} WHERE d.id = ?`).get(defectId)));
  const reviewRow = db.prepare("SELECT * FROM dvir_reviews WHERE inspection_id = ?").get(id);
  let review = null;
  if (reviewRow) {
    const reviewed = db.prepare(
      `SELECT rd.defect_state, d.id FROM dvir_review_defects rd JOIN defects d ON d.id = rd.defect_id WHERE rd.review_id = ?`,
    ).all(reviewRow.id).map((r) => ({ ...mapDefect(db.prepare(`${DEFECT_SELECT} WHERE d.id = ?`).get(r.id)), stateWhenReviewed: r.defect_state }));
    review = {
      reviewedAt: reviewRow.reviewed_at,
      signatureName: reviewRow.signature_name,
      signatureUrl: reviewRow.signature_file ? `/api/inspections/${id}/review-signature` : null,
      defects: reviewed,
    };
  }
  return {
    ...summarizeInspection(row),
    esignConsentAt: row.esign_consent_at || null,
    results,
    defects,
    review,
    attachments: attachments.filter((a) => !a.resultItemId),
  };
}

export function reviewSignaturePath(id) {
  return db.prepare("SELECT signature_file FROM dvir_reviews WHERE inspection_id = ?").get(id)?.signature_file || null;
}

export function signaturePath(id) {
  const row = db.prepare("SELECT signature_file FROM inspections WHERE id = ?").get(id);
  return row?.signature_file || null;
}

// One truck, one driver, one day. "failed" = loads blocked by an open out-of-service defect on the truck.
function inspectionStatus(driverId, truckId, date) {
  const row = db.prepare(
    "SELECT id, odometer FROM inspections WHERE driver_id = ? AND truck_id = ? AND inspection_date = ?",
  ).get(driverId, truckId, date);
  const open = openDefects(truckId);
  const blocking = open.filter((defect) => defect.outOfService).map((defect) => defect.itemLabel);
  const minor = open.filter((defect) => !defect.outOfService).map((defect) => defect.itemLabel);
  if (!row) return { status: "missing", failedLabels: blocking, defectLabels: minor, inspectionId: null, odometer: null };
  return {
    status: blocking.length ? "failed" : "done",
    failedLabels: blocking,
    defectLabels: minor,
    inspectionId: row.id,
    odometer: row.odometer,
  };
}

export function pretripBoard(date) {
  const day = date || pretripToday();
  const trucks = listTrucks();
  const drivers = listDrivers();
  const jobs = listJobs(day).filter((job) => job.status !== "cancelled");
  const inspections = db.prepare("SELECT driver_id, truck_id FROM inspections WHERE inspection_date = ?").all(day);

  const driverRows = drivers
    .filter((driver) => driver.active || jobs.some((job) => job.driverId === driver.id))
    .map((driver) => {
      const truckIds = new Set();
      if (driver.truckId) truckIds.add(driver.truckId);
      for (const job of jobs) {
        if (job.driverId === driver.id && job.truckId) truckIds.add(job.truckId);
      }
      const untruckedStops = jobs.filter((job) => job.driverId === driver.id && !job.truckId).length;
      return {
        driverId: driver.id,
        driverName: driver.name,
        trucks: [...truckIds].map((truckId) => {
          const truck = trucks.find((item) => item.id === truckId);
          return {
            truckId,
            truckName: truck?.name || "Truck",
            ...inspectionStatus(driver.id, truckId, day),
          };
        }),
        untruckedStops,
      };
    });

  const truckRows = trucks.map((truck) => {
    const involved = new Set();
    for (const driver of drivers) {
      if (driver.truckId === truck.id) involved.add(driver.id);
      if (jobs.some((job) => job.driverId === driver.id && job.truckId === truck.id)) involved.add(driver.id);
    }
    for (const inspection of inspections) {
      if (inspection.truck_id === truck.id) involved.add(inspection.driver_id);
    }
    const entries = [...involved].map((driverId) => {
      const driver = drivers.find((item) => item.id === driverId);
      return {
        driverId,
        driverName: driver?.name || "Driver",
        ...inspectionStatus(driverId, truck.id, day),
      };
    });
    let rollup = "missing";
    if (entries.some((entry) => entry.status === "failed")) rollup = "failed";
    else if (entries.length && entries.every((entry) => entry.status === "done")) rollup = "done";
    return {
      truckId: truck.id,
      truckName: truck.name,
      truckType: truck.type,
      truckStatus: truck.status,
      rollup,
      drivers: entries,
    };
  });

  return { date: day, trucks: truckRows, drivers: driverRows };
}

export function listAttachments(filter = {}) {
  const clauses = [];
  const params = [];
  if (filter.jobId) {
    clauses.push("a.job_id = ?");
    params.push(filter.jobId);
  }
  if (filter.dumpsterId) {
    clauses.push("a.dumpster_id = ?");
    params.push(filter.dumpsterId);
  }
  if (filter.inspectionId) {
    clauses.push("a.inspection_id = ?");
    params.push(filter.inspectionId);
  }
  if (filter.dumpTripId) {
    clauses.push("a.dump_trip_id = ?");
    params.push(filter.dumpTripId);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  return db.prepare(`${ATTACHMENT_SELECT} ${where} ORDER BY a.created_at`).all(...params).map(mapAttachment);
}

export function attachmentFile(id) {
  const row = db.prepare("SELECT * FROM attachments WHERE id = ?").get(id);
  if (!row) return null;
  return row;
}

export function createAttachment(input, user) {
  const kind = input.kind === "weight_ticket" ? "weight_ticket" : "photo";
  const jobId = input.jobId || null;
  const dumpsterId = input.dumpsterId || null;
  const inspectionId = input.inspectionId || null;
  const dumpTripId = input.dumpTripId || null;
  if (kind === "photo" && !jobId && !dumpsterId && !inspectionId) {
    throw httpError(400, "Attach the photo to a job, dumpster, or inspection.");
  }
  if (kind === "weight_ticket" && !jobId && !dumpTripId) {
    throw httpError(400, "Attach the scale ticket to a job or a dump trip.");
  }
  if (user.role === "driver") authorizeDriverAttachment(user, { jobId, inspectionId, dumpTripId });
  if (user.role === "driver" && jobId) {
    const job = db.prepare("SELECT truck_id FROM jobs WHERE id = ?").get(jobId);
    assertDriverPretripUnlocked(user, job?.truck_id);
  }
  if (jobId && !db.prepare("SELECT id FROM jobs WHERE id = ?").get(jobId)) throw httpError(400, "Job not found.");
  if (dumpsterId && !db.prepare("SELECT id FROM dumpsters WHERE id = ?").get(dumpsterId)) throw httpError(400, "Dumpster not found.");
  if (inspectionId && !db.prepare("SELECT id FROM inspections WHERE id = ?").get(inspectionId)) throw httpError(400, "Inspection not found.");
  if (dumpTripId && !db.prepare("SELECT id FROM dump_trips WHERE id = ?").get(dumpTripId)) throw httpError(400, "Dump trip not found.");
  // Uploads queued offline carry a clientId, so a retried sync returns the first copy instead of saving it twice.
  const clientId = input.clientId ? text(String(input.clientId), 80, { label: "Client id" }) : null;
  if (clientId) {
    const prior = db.prepare("SELECT id, job_id, dumpster_id, inspection_id, dump_trip_id FROM attachments WHERE client_id = ? AND created_by = ?").get(clientId, user.id);
    if (prior) {
      return listAttachments({ jobId: prior.job_id, dumpsterId: prior.dumpster_id, inspectionId: prior.inspection_id, dumpTripId: prior.dump_trip_id }).find((item) => item.id === prior.id);
    }
  }
  const saved = saveDataUrl(input.file, kind === "weight_ticket" ? "ticket" : "photo");
  const takenAt = input.takenAt && !Number.isNaN(Date.parse(input.takenAt)) ? new Date(input.takenAt).toISOString() : null;
  const gpsLat = input.lat == null || input.lat === "" ? null : Number(input.lat);
  const gpsLng = input.lng == null || input.lng === "" ? null : Number(input.lng);
  const caption = text(input.caption, 240, { label: "Caption" });
  let photoLabel = text(input.photoLabel || "", 20, { label: "Label" });
  if (!PHOTO_LABELS.has(photoLabel)) photoLabel = "";
  let ticketNumber = "";
  let facilityId = null;
  let gross = null;
  let tare = null;
  let net = null;
  let ticketFee = null;
  if (kind === "weight_ticket") {
    ticketNumber = text(input.ticketNumber, 40, { label: "Ticket number" });
    facilityId = input.facilityId || null;
    if (facilityId) requireFacility(facilityId, { allowInactive: true });
    // The yard works in tons. Weights arrive as grossTons/tareTons/netTons and are kept in the
    // existing lb columns (tons × 2000) so older tickets and reports read the same way.
    // grossLb/tareLb/netLb are still accepted for stops queued offline by an older app.
    const weight = (tonsKey, lbKey, label) => {
      const tons = optionalNumber(input[tonsKey], `${label} (tons)`);
      if (tons != null) {
        if (tons < 0 || tons > 200) throw httpError(400, `${label} should be in tons, e.g. 3.45.`);
        return Math.round(tons * 2000 * 10) / 10;
      }
      const lb = optionalNumber(input[lbKey], label);
      if (lb != null && lb < 0) throw httpError(400, `${label} can't be negative.`);
      return lb;
    };
    gross = weight("grossTons", "grossLb", "Gross weight");
    tare = weight("tareTons", "tareLb", "Tare weight");
    net = weight("netTons", "netLb", "Net weight");
    // Only the net matters now. If an older app sends just gross and tare, work the net out from them.
    if (net == null && gross != null && tare != null) net = Math.round((gross - tare) * 10) / 10;
    ticketFee = optionalNumber(input.ticketFee, "Ticket fee");
  }
  const id = randomUUID();
  db.prepare(
    `INSERT INTO attachments (
      id, kind, job_id, dumpster_id, inspection_id, dump_trip_id, caption, photo_label,
      ticket_number, facility_id, gross_lb, tare_lb, net_lb, ticket_fee, filename, mime, byte_size,
      created_by, sample, created_at, client_id, taken_at, gps_lat, gps_lng
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
  ).run(
    id, kind, jobId, dumpsterId, inspectionId, dumpTripId, caption, photoLabel,
    ticketNumber, facilityId, gross, tare, net, ticketFee, saved.filename, saved.mime, saved.byteSize,
    user.id, nowIso(), clientId, takenAt, Number.isFinite(gpsLat) ? gpsLat : null, Number.isFinite(gpsLng) ? gpsLng : null,
  );
  // A ticket can carry the material hauled away; it sets the load's material (the job, or a dump trip with no job).
  if (kind === "weight_ticket" && input.materialId !== undefined && input.materialId !== null && input.materialId !== "") {
    if (jobId) {
      const cur = db.prepare("SELECT material_id FROM jobs WHERE id = ?").get(jobId)?.material_id || null;
      db.prepare("UPDATE jobs SET material_id = ?, updated_at = ? WHERE id = ?").run(checkMaterial(input.materialId, { current: cur }), nowIso(), jobId);
    } else if (dumpTripId) {
      const cur = db.prepare("SELECT material_id FROM dump_trips WHERE id = ?").get(dumpTripId)?.material_id || null;
      db.prepare("UPDATE dump_trips SET material_id = ? WHERE id = ?").run(checkMaterial(input.materialId, { current: cur }), dumpTripId);
    }
  }
  // A ticket added after the stop was finished ("Add later") fills in that stop's dump notification.
  if (kind === "weight_ticket" && jobId) {
    const fac = facilityId ? db.prepare("SELECT name FROM facilities WHERE id = ?").get(facilityId) : null;
    db.prepare(
      `UPDATE notifications SET ticket_number = ?, net_lb = ?,
         facility_id = COALESCE(facility_id, ?), facility_name = CASE WHEN facility_name = '' THEN ? ELSE facility_name END
       WHERE job_id = ? AND kind = 'dump_completed' AND ticket_number = '' AND net_lb IS NULL`,
    ).run(ticketNumber, net, facilityId, fac?.name || "", jobId);
  }
  changed();
  return listAttachments({ jobId, dumpsterId, inspectionId, dumpTripId }).find((item) => item.id === id);
}

function authorizeDriverAttachment(user, { jobId, inspectionId, dumpTripId }) {
  if (jobId) {
    const job = db.prepare("SELECT driver_id FROM jobs WHERE id = ?").get(jobId);
    if (!job || job.driver_id !== user.driverId) throw httpError(403, "You can attach files to your own stops.");
  }
  if (inspectionId) {
    const inspection = db.prepare("SELECT driver_id FROM inspections WHERE id = ?").get(inspectionId);
    if (!inspection || inspection.driver_id !== user.driverId) throw httpError(403, "You can attach photos to your own inspection.");
  }
  if (dumpTripId) {
    const trip = db.prepare(
      `SELECT j.driver_id FROM dump_trips t LEFT JOIN jobs j ON j.id = t.job_id WHERE t.id = ?`,
    ).get(dumpTripId);
    if (trip?.driver_id && trip.driver_id !== user.driverId) throw httpError(403, "That dump trip is on someone else's route.");
  }
}

export function deleteAttachment(id, user) {
  const row = db.prepare("SELECT * FROM attachments WHERE id = ?").get(id);
  if (!row) throw httpError(404, "File not found.");
  if (user.role !== "admin" && row.created_by !== user.id) throw httpError(403, "You can remove files you added.");
  db.prepare("DELETE FROM attachments WHERE id = ?").run(id);
  removeUpload(row.filename);
  changed();
  return { ok: true };
}

export function state(date) {
  repeats.generateRepeats();
  const today = companyToday();
  const day = date ? assertDate(date, "Date") : today;
  const jobs = listJobs(day);
  const upcomingUnassigned = db.prepare(
    `${JOB_SELECT} WHERE j.driver_id IS NULL AND j.status IN ('scheduled','en_route') AND j.scheduled_date >= ? AND j.scheduled_date != ?
     AND ${repeats.HIDE_PAUSED_SQL}
     ORDER BY j.scheduled_date, j.route_order LIMIT 15`,
  ).all(today, day).map(mapJob);
  return {
    today,
    date: day,
    materials: listMaterials(),
    settings: { requirePhotos: requirePhotos(), ...siteAgeLimits() },
    company: companyInfo(),
    yards: listYards(),
    yardStock: yardStock(),
    trucks: listTrucks(),
    drivers: listDrivers(),
    sizes: listSizes(),
    facilities: listFacilities(),
    dumpsters: listDumpsters(),
    jobs,
    upcomingUnassigned,
    checklist: listChecklist(),
    checklistSections: listChecklistSections(),
    pretrip: pretripBoard(day),
    dumpTrips: listDumpTrips(),
    availability: lookAhead(today, 14),
    reminders: maintenanceReminders(),
    requests: listRequests("pending"),
    defects: listDefects("open"),
    customers: listCustomers(),
  };
}

// Average net tons from past dump trips & scale tickets, keyed by "materialId:sizeYards" and ":sizeYards".
export function tonnageAverages() {
  const sums = new Map();
  const add = (key, tons) => {
    if (!Number.isFinite(tons) || tons <= 0 || tons > 50) return;
    const cur = sums.get(key) || { sum: 0, n: 0 };
    cur.sum += tons;
    cur.n += 1;
    sums.set(key, cur);
  };
  const tripRows = db.prepare(`
    SELECT COALESCE(t.material_id, j.material_id) AS material_id,
           COALESCE(sz_j.yards, sz_d.yards) AS yards,
           t.tonnage AS tons
    FROM dump_trips t
    LEFT JOIN jobs j ON j.id = t.job_id
    LEFT JOIN sizes sz_j ON sz_j.id = j.size_id
    LEFT JOIN dumpsters d ON d.id = COALESCE(t.dumpster_id, j.dumpster_id)
    LEFT JOIN sizes sz_d ON sz_d.id = d.size_id
    WHERE t.tonnage IS NOT NULL AND t.tonnage > 0
  `).all();
  for (const r of tripRows) {
    if (r.yards) {
      if (r.material_id) add(`${r.material_id}:${r.yards}`, Number(r.tons));
      add(`:${r.yards}`, Number(r.tons));
    }
  }
  const ticketRows = db.prepare(`
    SELECT j.material_id AS material_id, sz.yards AS yards, a.net_lb AS net_lb
    FROM attachments a
    JOIN jobs j ON j.id = a.job_id
    LEFT JOIN sizes sz ON sz.id = j.size_id
    WHERE a.kind = 'weight_ticket' AND a.net_lb IS NOT NULL AND a.net_lb > 0
      AND NOT EXISTS (SELECT 1 FROM dump_trips t WHERE t.job_id = a.job_id AND t.tonnage IS NOT NULL AND t.tonnage > 0)
  `).all();
  for (const r of ticketRows) {
    const tons = Number(r.net_lb) / 2000;
    if (r.yards) {
      if (r.material_id) add(`${r.material_id}:${r.yards}`, tons);
      add(`:${r.yards}`, tons);
    }
  }
  const out = {};
  for (const [k, v] of sums.entries()) out[k] = Math.round((v.sum / v.n) * 10) / 10;
  return out;
}

export function driverRoute(driverId, date) {
  repeats.generateRepeats();
  const today = companyToday();
  const day = date ? assertDate(date, "Date") : today;
  const driver = listDrivers().find((item) => item.id === driverId);
  if (!driver) throw httpError(404, "Driver not found.");
  const jobs = db.prepare(
    `${JOB_SELECT} WHERE j.driver_id = ? AND j.scheduled_date = ? AND j.status != 'cancelled' AND ${repeats.HIDE_PAUSED_SQL} ORDER BY j.route_order, j.created_at`,
  ).all(driverId, day).map(mapJob);
  // The pre-trip (DVIR) is always today's, even when the driver is looking at another day's stops,
  // so the lock and the "can start/finish" check never change just because the date changed.
  const pretrip = pretripBoard(today).drivers.find((item) => item.driverId === driverId) || {
    driverId,
    driverName: driver.name,
    trucks: [],
    untruckedStops: 0,
  };
  if (day !== today) {
    // Trucks used only on the viewed day still get today's DVIR status, so the phone and the server agree.
    for (const job of jobs) {
      if (!job.truckId || pretrip.trucks.some((t) => t.truckId === job.truckId)) continue;
      const truck = db.prepare("SELECT name FROM trucks WHERE id = ?").get(job.truckId);
      pretrip.trucks.push({ truckId: job.truckId, truckName: truck?.name || "Truck", ...inspectionStatus(driverId, job.truckId, today) });
    }
  }
  const jobIds = jobs.map((job) => job.id);
  const attachments = jobIds.length
    ? db.prepare(`${ATTACHMENT_SELECT} WHERE a.job_id IN (${jobIds.map(() => "?").join(",")}) ORDER BY a.created_at`).all(...jobIds).map(mapAttachment)
    : [];
  const lock = driverPretripLock(driverId);
  if (lock.locked) {
    // Locked: the driver only learns how many stops are waiting, nothing about them.
    return {
      today,
      date: day,
      company: companyInfo(),
      yards: listYards().filter((y) => y.active).map(driverYard),
      driver,
      jobs: [],
      lockedJobs: jobs.filter((job) => job.status !== "cancelled").length,
      pretripLock: lock,
      attachments: [],
      pretrip,
      checklist: activeChecklist(),
      dvirReview: dvirReviewByTruck(pretrip.trucks.map((t) => t.truckId)),
      dumpsters: listDumpsters().filter((can) => !can.retired).map((can) => ({
        id: can.id,
        number: can.number,
        sizeId: can.sizeId,
        sizeYards: can.sizeYards,
        sizeLabel: can.sizeLabel,
        status: can.status,
        customerName: can.customerName,
        address: can.address,
        yardId: can.yardId,
        yardName: can.yardName,
        customerId: can.customerId,
        siteId: can.siteId,
      })),
      facilities: listFacilities().filter((facility) => facility.active).map((facility) => ({
        id: facility.id,
        name: facility.name,
        address: facility.address,
        lat: facility.lat,
        lng: facility.lng,
      })),
      customers: listCustomers().map((customer) => ({
        id: customer.id,
        name: customer.name,
        company: customer.company,
        siteAccessNotes: customer.siteAccessNotes || "",
        sites: customer.sites.map((site) => ({ id: site.id, label: site.label, address: site.address })),
      })),
      canMark: {},
      openDefects: listDefects("open").filter((defect) => pretrip.trucks.some((truck) => truck.truckId === defect.truckId)),
    };
  }
  const st = appSettings();
  return {
    today,
    date: day,
    settings: {
      requirePhotos: st.requirePhotos,
      drivingCostPerHour: st.drivingCostPerHour,
      avgRoadMph: st.avgRoadMph,
      routeStart: st.routeStart,
    },
    tonnageAverages: tonnageAverages(),
    materials: listMaterials(),
    company: companyInfo(),
    yards: listYards().filter((y) => y.active).map(driverYard),
    driver,
    jobs,
    lockedJobs: 0,
    pretripLock: lock,
    attachments,
    pretrip,
    checklist: activeChecklist(),
    dvirReview: dvirReviewByTruck(pretrip.trucks.map((t) => t.truckId)),
    dumpsters: listDumpsters().filter((can) => !can.retired).map((can) => ({
      id: can.id,
      number: can.number,
      sizeId: can.sizeId,
      sizeYards: can.sizeYards,
      sizeLabel: can.sizeLabel,
      status: can.status,
      customerName: can.customerName,
      customerId: can.customerId,
      address: can.address,
      lat: can.lat,
      lng: can.lng,
      yardId: can.yardId,
      yardName: can.yardName,
      customerId: can.customerId,
      siteId: can.siteId,
      facilityId: can.facilityId,
      facilityName: can.facilityName,
      locationSince: can.locationSince,
      droppedAt: can.droppedAt,
      rentalStartedAt: can.rentalStartedAt,
      daysOnSite: can.daysOnSite,
    })),
    facilities: listFacilities().filter((facility) => facility.active).map((facility) => ({
      id: facility.id,
      name: facility.name,
      address: facility.address,
      lat: facility.lat,
      lng: facility.lng,
      defaultRatePerTon: facility.defaultRatePerTon,
      defaultMinFee: facility.defaultMinFee,
      materialRates: facility.materialRates,
    })),
    customers: listCustomers().map((customer) => ({
      id: customer.id,
      name: customer.name,
      company: customer.company,
      siteAccessNotes: customer.siteAccessNotes || "",
      sites: customer.sites.map((site) => ({ id: site.id, label: site.label, address: site.address })),
    })),
    canMark: Object.fromEntries(pretrip.trucks.map((truck) => [truck.truckId, truck.status === "done"])),
    openDefects: listDefects("open").filter((defect) => pretrip.trucks.some((truck) => truck.truckId === defect.truckId)),
  };
}

export function publicDrivers() {
  return db.prepare(
    `SELECT d.id, d.name, t.name AS truck_name
     FROM drivers d LEFT JOIN trucks t ON t.id = d.truck_id
     WHERE d.active = 1 ORDER BY d.name`,
  ).all().map((r) => ({ id: r.id, name: r.name, truckName: r.truck_name || null }));
}

export function findUserByUsername(username) {
  return db.prepare("SELECT * FROM users WHERE username = ?").get(username);
}

export function findDriverUser(driverId) {
  return db.prepare(
    `SELECT u.*, d.active AS driver_active FROM users u JOIN drivers d ON d.id = u.driver_id WHERE u.driver_id = ?`,
  ).get(driverId);
}

export function touch() {
  changed();
}

export function userById(id) {
  return db.prepare("SELECT id, role, name, username, driver_id FROM users WHERE id = ?").get(id);
}

function timerSummary(jobId) {
  const segments = db.prepare("SELECT * FROM time_segments WHERE job_id = ? ORDER BY started_at").all(jobId);
  let closedMs = 0;
  let openStartedAt = null;
  for (const segment of segments) {
    if (!segment.ended_at) openStartedAt = segment.started_at;
    else closedMs += Math.max(0, Date.parse(segment.ended_at) - Date.parse(segment.started_at));
  }
  const minutes = Math.round((closedMs + (openStartedAt ? Math.max(0, Date.now() - Date.parse(openStartedAt)) : 0)) / 60000);
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return {
    segments: segments.map((segment) => ({ id: segment.id, startedAt: segment.started_at, endedAt: segment.ended_at })),
    closedMs,
    openStartedAt,
    billableLabel: `${hours}h ${mins}m`,
    billableHours: Math.round((minutes / 60) * 100) / 100,
  };
}

function closeOpenSegment(jobId, when) {
  const open = db.prepare("SELECT id, started_at FROM time_segments WHERE job_id = ? AND ended_at IS NULL").get(jobId);
  if (!open) return;
  const end = Date.parse(when) >= Date.parse(open.started_at) ? when : open.started_at;
  db.prepare("UPDATE time_segments SET ended_at = ? WHERE id = ?").run(end, open.id);
  db.prepare("UPDATE jobs SET timer_status = 'stopped' WHERE id = ?").run(jobId);
}

export function timerAction(jobId, input, user) {
  const job = db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId);
  if (!job || job.job_type !== "hourly") throw httpError(400, "That stop is not hourly trucking.");
  if (user.role === "driver") {
    if (job.driver_id !== user.driverId) throw httpError(403, "That stop is on someone else's route.");
    assertDriverPretripUnlocked(user, job.truck_id);
    assertDriverMayMarkStop(user.driverId, job.truck_id, companyToday()); // today's DVIR counts, whatever day the stop is scheduled
  }
  const when = input.at && !Number.isNaN(Date.parse(input.at)) ? new Date(input.at).toISOString() : nowIso();
  const open = db.prepare("SELECT * FROM time_segments WHERE job_id = ? AND ended_at IS NULL").get(jobId);
  const action = input.action;
  if (action === "start" || action === "resume") {
    if (open) throw httpError(400, "The timer is already running.");
    if (action === "resume" && job.timer_status !== "paused") throw httpError(400, "Resume is only for a paused timer.");
    db.prepare("INSERT INTO time_segments (id, job_id, started_at, ended_at) VALUES (?, ?, ?, NULL)").run(randomUUID(), jobId, when);
    db.prepare("UPDATE jobs SET timer_status = 'running', updated_at = ? WHERE id = ?").run(nowIso(), jobId);
  } else if (action === "pause" || action === "stop") {
    if (!open && action === "pause") throw httpError(400, "The timer is not running.");
    if (open) {
      if (Date.parse(when) < Date.parse(open.started_at)) throw httpError(400, "That time is before the timer started.");
      db.prepare("UPDATE time_segments SET ended_at = ? WHERE id = ?").run(when, open.id);
    }
    db.prepare("UPDATE jobs SET timer_status = ?, updated_at = ? WHERE id = ?").run(action === "pause" ? "paused" : "stopped", nowIso(), jobId);
  } else {
    throw httpError(400, "Use start, pause, resume, or stop.");
  }
  changed();
  return jobById(jobId);
}

export function replaceTimeSegments(jobId, segments) {
  const job = db.prepare("SELECT id, job_type FROM jobs WHERE id = ?").get(jobId);
  if (!job || job.job_type !== "hourly") throw httpError(400, "That stop is not hourly trucking.");
  if (!Array.isArray(segments)) throw httpError(400, "Send the time segments.");
  db.exec("BEGIN");
  try {
    db.prepare("DELETE FROM time_segments WHERE job_id = ?").run(jobId);
    let open = false;
    for (const segment of segments) {
      const start = new Date(segment.startedAt);
      if (Number.isNaN(start.getTime())) throw httpError(400, "Start time is not valid.");
      let end = null;
      if (segment.endedAt) {
        const parsed = new Date(segment.endedAt);
        if (Number.isNaN(parsed.getTime()) || parsed < start) throw httpError(400, "End time has to be after the start.");
        end = parsed.toISOString();
      } else open = true;
      db.prepare("INSERT INTO time_segments (id, job_id, started_at, ended_at) VALUES (?, ?, ?, ?)").run(randomUUID(), jobId, start.toISOString(), end);
    }
    db.prepare("UPDATE jobs SET timer_status = ? WHERE id = ?").run(open ? "running" : segments.length ? "stopped" : "idle", jobId);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  changed();
  return jobById(jobId);
}

export function hoursCsv() {
  const jobs = db.prepare(`${JOB_SELECT} WHERE j.job_type = 'hourly' ORDER BY j.scheduled_date, j.customer_name`).all().map(mapJob);
  const lines = [["Customer", "Date", "Address", "Billable", "Hours", "Rate note", "Timer"]];
  for (const job of jobs) {
    lines.push([job.customerName, job.scheduledDate, job.address, job.billableLabel || "", String(job.billableHours ?? ""), job.hourlyRate != null ? `${job.hourlyRate} per hour, not a bill` : "", job.timerStatus || ""]);
  }
  return lines.map((line) => line.map((value) => `"${String(value ?? "").replaceAll('"', '""')}"`).join(",")).join("\n");
}

function lookAhead(start, days = 14) {
  const sizes = listSizes().filter((size) => size.active);
  const running = {};
  for (const size of sizes) {
    running[size.id] = db.prepare(
      "SELECT COUNT(*) AS n FROM dumpsters WHERE size_id = ? AND retired = 0 AND status = 'in_yard'",
    ).get(size.id).n;
  }
  const jobs = db.prepare(
    `SELECT job_type, size_id, scheduled_date FROM jobs j
     WHERE scheduled_date >= ? AND scheduled_date < ? AND status NOT IN ('cancelled', 'done') AND size_id IS NOT NULL
     AND ${repeats.HIDE_PAUSED_SQL}`,
  ).all(start, addDays(start, days));
  const rows = [];
  for (let i = 0; i < days; i += 1) {
    const date = addDays(start, i);
    for (const job of jobs.filter((item) => item.scheduled_date === date && running[item.size_id] != null)) {
      if (job.job_type === "dropoff") running[job.size_id] -= 1;
      else if (job.job_type === "pickup") running[job.size_id] += 1;
    }
    rows.push({
      date,
      sizes: sizes.map((size) => ({ sizeId: size.id, label: size.label, yards: size.yards, free: running[size.id] })),
    });
  }
  return rows;
}

function availabilityWarning(fields) {
  if (fields.jobType !== "dropoff" || !fields.sizeId || !fields.scheduledDate) return null;
  const day = lookAhead(companyToday(), 14).find((row) => row.date === fields.scheduledDate);
  const size = day?.sizes.find((item) => item.sizeId === fields.sizeId);
  if (!size || size.free >= 0) return null;
  return `On ${fields.scheduledDate} the schedule is already ${Math.abs(size.free)} ${size.label} short. This drop is still saved.`;
}

function maintenanceReminders() {
  const today = companyToday();
  const reminders = [];
  for (const truck of listTrucks()) {
    const latest = db.prepare(
      "SELECT odometer FROM inspections WHERE truck_id = ? AND odometer IS NOT NULL ORDER BY inspection_date DESC LIMIT 1",
    ).get(truck.id);
    const miles = latest?.odometer ?? null;
    for (const [key, label] of [["registrationExpires", "Registration"], ["insuranceExpires", "Insurance"], ["inspectionExpires", "Annual inspection"]]) {
      const due = truck[key];
      if (!due) continue;
      const delta = daysBetween(today, due);
      if (delta < 0) reminders.push({ truckId: truck.id, truckName: truck.name, level: "overdue", text: `${truck.name} ${label.toLowerCase()} expired ${Math.abs(delta)} days ago.` });
      else if (delta <= 30) reminders.push({ truckId: truck.id, truckName: truck.name, level: "soon", text: `${truck.name} ${label.toLowerCase()} expires in ${delta} days.` });
    }
    if (miles != null && truck.oilIntervalMiles && truck.lastOilOdometer != null) {
      const since = miles - truck.lastOilOdometer;
      if (since >= truck.oilIntervalMiles) reminders.push({ truckId: truck.id, truckName: truck.name, level: "overdue", text: `${truck.name} oil change is ${since - truck.oilIntervalMiles} miles past the ${truck.oilIntervalMiles}-mile interval.` });
    }
    if (miles != null && truck.serviceIntervalMiles && truck.lastServiceOdometer != null) {
      const since = miles - truck.lastServiceOdometer;
      if (since >= truck.serviceIntervalMiles) reminders.push({ truckId: truck.id, truckName: truck.name, level: "overdue", text: `${truck.name} service is ${since - truck.serviceIntervalMiles} miles past interval.` });
    }
  }
  return reminders;
}

export function listRequests(status) {
  const rows = db.prepare(
    `SELECT r.*, j.customer_name, j.address, j.job_type, j.request_token, j.site_label, j.po_number AS job_po_number, du.number AS dumpster_number
     FROM job_requests r JOIN jobs j ON j.id = r.job_id
     LEFT JOIN dumpsters du ON du.id = j.dumpster_id
     ${status ? "WHERE r.status = ?" : ""} ORDER BY r.created_at DESC`,
  ).all(...(status ? [status] : []));
  return rows.map((row) => ({
    id: row.id,
    jobId: row.job_id,
    customerName: row.customer_name,
    address: row.address,
    jobType: row.job_type,
    dumpsterNumber: row.dumpster_number || null,
    kind: row.kind,
    extraDays: row.extra_days,
    note: row.note,
    poNumber: row.po_number || "",
    jobPoNumber: row.job_po_number || "",
    siteLabel: row.site_label || "",
    placementLat: row.placement_lat == null ? null : Number(row.placement_lat),
    placementLng: row.placement_lng == null ? null : Number(row.placement_lng),
    placementNote: row.placement_note || "",
    status: row.status,
    createdAt: row.created_at,
  }));
}

export function publicJob(token) {
  const row = db.prepare(`${JOB_SELECT} WHERE j.request_token = ?`).get(token);
  if (!row) return null;
  const job = mapJob(row);
  return {
    customerName: job.customerName,
    address: job.address,
    jobType: job.jobType,
    dumpsterNumber: job.dumpsterNumber,
    scheduledDate: job.scheduledDate,
    status: job.status,
    siteLabel: job.siteLabel,
    poNumber: job.poNumber,
    placementLat: job.placementLat,
    placementLng: job.placementLng,
    placementNote: job.placementNote,
    lat: job.lat,
    lng: job.lng,
  };
}

export function createCustomerRequest(token, input) {
  const job = db.prepare("SELECT id FROM jobs WHERE request_token = ?").get(token);
  if (!job) throw httpError(404, "That link is not active.");
  const kind = assertEnum(input.kind, ["early_pickup", "extra_days", "swap"], "Request");
  let extra = null;
  if (kind === "extra_days") {
    extra = Number(input.extraDays);
    if (!Number.isInteger(extra) || extra < 1 || extra > 120) throw httpError(400, "Say how many extra days you need.");
  }
  const id = randomUUID();
  const placement = parsePlacement(input, null);
  db.prepare(
    `INSERT INTO job_requests (id, job_id, kind, extra_days, note, status, created_at, po_number, placement_lat, placement_lng, placement_note)
     VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)`,
  ).run(id, job.id, kind, extra, text(input.note, 500, { label: "Note" }), nowIso(), text(input.poNumber, 60, { label: "PO #" }), placement.placementLat, placement.placementLng, placement.placementNote);
  changed();
  return { id, status: "pending" };
}

export async function resolveRequest(id, decision, user) {
  const request = db.prepare("SELECT * FROM job_requests WHERE id = ?").get(id);
  if (!request || request.status !== "pending") throw httpError(400, "That request is not waiting.");
  const job = jobById(request.job_id);
  if (!job) throw httpError(404, "Job not found.");
  if (decision === "approve") {
    const requestedPin = request.placement_lat != null && request.placement_lng != null;
    const placement = requestedPin || request.placement_note
      ? {
        placementLat: requestedPin ? request.placement_lat : job.placementLat,
        placementLng: requestedPin ? request.placement_lng : job.placementLng,
        placementNote: request.placement_note || job.placementNote || "",
      }
      : {
        placementLat: job.placementLat,
        placementLng: job.placementLng,
        placementNote: job.placementNote || "",
      };
    if (request.kind === "early_pickup") {
      await createJob({
        customerName: job.customerName,
        customerPhone: job.customerPhone,
        address: job.address,
        jobType: "straight_pickup",
        customerId: job.customerId,
        siteId: job.siteId,
        poNumber: request.po_number || job.poNumber,
        sizeId: job.sizeId,
        dumpsterId: job.dumpsterId,
        facilityId: job.facilityId,
        scheduledDate: companyToday(),
        notes: `Customer asked for an early pickup. ${request.note || ""}`.trim(),
        ...placement,
      });
    } else if (request.kind === "swap") {
      await createJob({
        customerName: job.customerName,
        customerPhone: job.customerPhone,
        address: job.address,
        jobType: "swap",
        customerId: job.customerId,
        siteId: job.siteId,
        poNumber: request.po_number || job.poNumber,
        sizeId: job.sizeId,
        dumpsterId: job.dumpsterId,
        facilityId: job.facilityId,
        scheduledDate: companyToday(),
        notes: `Customer asked for a swap. ${request.note || ""}`.trim(),
        ...placement,
      });
    } else {
      db.prepare("UPDATE jobs SET notes = ?, updated_at = ? WHERE id = ?").run(
        `${job.notes ? `${job.notes}\n` : ""}Customer asked for ${request.extra_days} extra days. ${request.note || ""}`.trim(),
        nowIso(),
        job.id,
      );
      if (request.po_number && !job.poNumber) db.prepare("UPDATE jobs SET po_number = ? WHERE id = ?").run(request.po_number, job.id);
      if (requestedPin || request.placement_note) {
        db.prepare("UPDATE jobs SET placement_lat = ?, placement_lng = ?, placement_note = ?, updated_at = ? WHERE id = ?")
          .run(placement.placementLat, placement.placementLng, placement.placementNote, nowIso(), job.id);
      }
    }
  }
  db.prepare("UPDATE job_requests SET status = ?, resolved_at = ? WHERE id = ?").run(
    decision === "approve" ? "approved" : "declined",
    nowIso(),
    id,
  );
  changed();
  return listRequests().find((item) => item.id === id);
}

// ---------- Update location (manual, no job needed) ----------

function historyRow(r) {
  return {
    id: r.id,
    dumpsterId: r.dumpster_id,
    changedAt: r.changed_at,
    changedByName: r.changed_by_name,
    changedByRole: r.changed_by_role,
    placeKind: r.place_kind,
    status: r.status,
    customerId: r.customer_id || null,
    customerName: r.customer_name,
    facilityId: r.facility_id || null,
    facilityName: r.facility_name || null,
    address: r.address,
    lat: r.lat,
    lng: r.lng,
    note: r.note,
    dropReset: !!r.drop_reset,
    droppedAt: r.dropped_at || null,
    prevStatus: r.prev_status || null,
    prevCustomerName: r.prev_customer_name,
    prevAddress: r.prev_address,
    yardId: r.yard_id || null,
    yardName: r.yard_name || "",
  };
}

export function locationHistory(dumpsterId, limit = 50) {
  if (!dumpsterById(dumpsterId)) throw httpError(404, "Dumpster not found.");
  return db.prepare(
    `SELECT h.*, f.name AS facility_name FROM dumpster_location_history h
     LEFT JOIN facilities f ON f.id = h.facility_id
     WHERE h.dumpster_id = ? ORDER BY h.changed_at DESC, h.rowid DESC LIMIT ?`,
  ).all(dumpsterId, limit).map(historyRow);
}

function dropStampForDate(dateStr) {
  // Midday in the company zone keeps the calendar date stable whatever the server's zone is.
  const probe = new Date(`${dateStr}T12:00:00Z`);
  const offsetName = new Intl.DateTimeFormat("en-US", { timeZone: COMPANY.tz, timeZoneName: "shortOffset" })
    .formatToParts(probe).find((p) => p.type === "timeZoneName")?.value || "GMT";
  const m = offsetName.match(/GMT([+-]\d+)(?::(\d+))?/);
  const hours = m ? Number(m[1]) : 0;
  const mins = m && m[2] ? Number(m[2]) * Math.sign(hours || 1) : 0;
  const utcMs = Date.UTC(...dateStr.split("-").map(Number).map((n, i) => (i === 1 ? n - 1 : n)), 12) - (hours * 60 + mins) * 60000;
  return new Date(utcMs).toISOString();
}

export async function updateDumpsterLocation(id, input, user) {
  const existing = db.prepare("SELECT * FROM dumpsters WHERE id = ?").get(id);
  if (!existing) throw httpError(404, "Dumpster not found.");
  const kind = assertEnum(input.placeKind || "site", ["site", "yard", "facility"], "Place");
  const note = text(input.note, 1000, { label: "Note" });
  const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
  let lat = num(input.lat);
  let lng = num(input.lng);
  let address = text(input.address, 240, { label: "Address" });
  let customerId = null;
  let customerName = "";
  let facilityId = null;
  let status;
  const today = companyToday();
  const now = nowIso();

  let yardRow = null;
  if (kind === "yard") {
    status = "in_yard";
    const active = db.prepare("SELECT * FROM yards WHERE active = 1 ORDER BY sort_order, created_at").all();
    if (input.yardId) yardRow = requireYard(String(input.yardId));
    else if (active.length === 1) yardRow = active[0];
    else if (existing.yard_id && active.some((y) => y.id === existing.yard_id)) yardRow = active.find((y) => y.id === existing.yard_id);
    else yardRow = requireYard(defaultYard()?.id || "");
    address = yardRow.address;
    lat = yardRow.lat;
    lng = yardRow.lng;
  } else if (kind === "facility") {
    status = "at_dump";
    if (!input.facilityId) throw httpError(400, "Pick the dump facility.");
    const placed = await placeFromFacility(input.facilityId);
    facilityId = placed.facilityId;
    address = placed.address;
    lat = placed.lat ?? null;
    lng = placed.lng ?? null;
  } else {
    status = "on_site";
    if (input.customerId) {
      const customer = db.prepare("SELECT id, name FROM customers WHERE id = ?").get(String(input.customerId));
      if (!customer) throw httpError(400, "That customer is not in the list.");
      customerId = customer.id;
      customerName = customer.name;
    } else {
      customerName = text(input.customerName, 120, { label: "Customer" });
    }
    if (!address && lat != null && lng != null) {
      const found = await reverseGeocode(lat, lng).catch(() => null);
      address = found || `GPS ${lat.toFixed(5)}, ${lng.toFixed(5)}`;
    }
    if (!address) throw httpError(400, "Type an address or use your current location.");
    if (lat == null || lng == null) {
      const pin = await geocode(address).catch(() => null);
      if (pin) {
        lat = pin.lat;
        lng = pin.lng;
      }
    }
  }

  // Drop timestamp / days-on-site
  let droppedAt = existing.dropped_at || null;
  let startedAt = existing.rental_started_at || null;
  let locationSince = existing.location_since;
  let dropReset = 0;
  const newYardId = yardRow ? yardRow.id : null;
  const movedPlace = existing.status !== status || (existing.address || "") !== address || (existing.yard_id || null) !== newYardId;
  if (kind === "site") {
    const wantReset = input.startCount !== undefined
      ? !!input.startCount
      : !(existing.status === "on_site" && !movedPlace);
    if (wantReset) {
      if (input.dropDate) {
        const d = assertDate(input.dropDate, "Drop date");
        droppedAt = dropStampForDate(d);
      } else {
        droppedAt = now;
      }
      startedAt = droppedAt;
      locationSince = companyDate(droppedAt);
      dropReset = 1;
    }
  } else {
    droppedAt = null;
    startedAt = null;
    if (movedPlace) locationSince = today;
  }

  db.exec("BEGIN");
  try {
    db.prepare(
      `UPDATE dumpsters SET status=?, customer_name=?, customer_id=?, address=?, lat=?, lng=?, facility_id=?,
        location_since=?, dropped_at=?, rental_started_at=?, yard_id=?, updated_at=?, site_id=NULL WHERE id=?`,
    ).run(status, customerName, customerId, address, lat, lng, facilityId, locationSince, droppedAt, startedAt, newYardId, now, id);
    db.prepare(
      `INSERT INTO dumpster_location_history (
        id, dumpster_id, changed_at, changed_by_id, changed_by_name, changed_by_role, place_kind, status,
        customer_id, customer_name, facility_id, address, lat, lng, note, drop_reset, dropped_at,
        prev_status, prev_customer_name, prev_address, yard_id, yard_name
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      randomUUID(), id, now, user?.id || null, user?.name || "", user?.role || "", kind, status,
      customerId, customerName, facilityId, address, lat, lng, note, dropReset, kind === "site" ? droppedAt : null,
      existing.status, existing.customer_name || "", existing.address || "", newYardId, yardRow?.name || "",
    );
    recordDumpsterStatus(id, "location");
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  changed();
  return { dumpster: dumpsterById(id), history: locationHistory(id) };
}

// ---------- Daily pre-trip hard lock for drivers ----------
// "Today" for the pre-trip lock is the company calendar day (settings.company_tz).
export function pretripToday() {
  return companyToday();
}

function trucksForDriverToday(driverId, day) {
  const ids = new Set();
  const driver = db.prepare("SELECT truck_id FROM drivers WHERE id = ?").get(driverId);
  if (driver?.truck_id) ids.add(driver.truck_id);
  for (const row of db.prepare(
    "SELECT DISTINCT truck_id FROM jobs WHERE driver_id = ? AND scheduled_date = ? AND truck_id IS NOT NULL AND status != 'cancelled'",
  ).all(driverId, day)) ids.add(row.truck_id);
  return [...ids];
}

function pretripState(driverId, truckId, day) {
  const { status, failedLabels: blocking, defectLabels } = inspectionStatus(driverId, truckId, day);
  return { status, failedLabels: blocking, defectLabels };
}

export function driverPretripLock(driverId) {
  const day = pretripToday();
  const truckIds = trucksForDriverToday(driverId, day);
  const trucks = truckIds.map((truckId) => {
    const truck = db.prepare("SELECT name FROM trucks WHERE id = ?").get(truckId);
    return { truckId, truckName: truck?.name || "Truck", ...pretripState(driverId, truckId, day) };
  });
  const locked = trucks.some((t) => t.status !== "done");
  const missing = trucks.filter((t) => t.status === "missing");
  const failed = trucks.filter((t) => t.failedLabels.length);
  const parts = [];
  if (locked) {
    if (!trucks.length) {
      parts.push("No truck is assigned to you today, so there is no pre-trip to complete. Ask the office to assign your truck.");
    } else {
      if (missing.length) parts.push(`Complete today's pre-trip inspection (DVIR) for ${missing.map((t) => t.truckName).join(", ")} to unlock your loads.`);
      if (failed.length) {
        parts.push(`${failed.map((t) => t.truckName).join(", ")} has an out-of-service defect (${failed.flatMap((t) => t.failedLabels).join(", ")}). Loads stay locked until a mechanic or the office certifies it repaired.`);
      }
    }
  }
  return { locked, date: day, trucks, message: parts.join(" ") };
}

// Throws 403 when a driver has not passed today's pre-trip. Optionally checks one truck.
export function assertDriverPretripUnlocked(user, truckId) {
  if (!user || user.role !== "driver" || !user.driverId) return;
  const lock = driverPretripLock(user.driverId);
  if (lock.locked) throw httpError(403, lock.message);
  if (truckId) {
    const state = pretripState(user.driverId, truckId, lock.date);
    if (state.status !== "done") {
      const truck = db.prepare("SELECT name FROM trucks WHERE id = ?").get(truckId);
      const name = truck?.name || "this truck";
      throw httpError(403, state.status === "failed"
        ? `${name} has an out-of-service defect (${state.failedLabels.join(", ")}). Loads stay locked until it is certified repaired.`
        : `Complete today's pre-trip inspection (DVIR) for ${name} to unlock your loads.`);
    }
  }
}

// ---------- Dump-completed notifications (office only, in-app) ----------
const DUMP_JOB_TYPES = new Set(["swap", "pickup_return", "straight_pickup"]);

function ticketForJob(jobId) {
  if (!jobId) return null;
  return db.prepare(
    "SELECT ticket_number, net_lb FROM attachments WHERE job_id = ? AND kind = 'weight_ticket' ORDER BY created_at DESC LIMIT 1",
  ).get(jobId) || null;
}

export function recordDumpNotification({ jobId = null, dumpTripId = null, dumpsterId = null, facilityId = null, driverId = null, tons = null }) {
  const job = jobId ? db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId) : null;
  const can = dumpsterId ? db.prepare("SELECT number FROM dumpsters WHERE id = ?").get(dumpsterId) : null;
  const facility = facilityId ? db.prepare("SELECT name FROM facilities WHERE id = ?").get(facilityId) : null;
  const driver = driverId ? db.prepare("SELECT name FROM drivers WHERE id = ?").get(driverId) : null;
  const ticket = ticketForJob(jobId);
  const stamp = nowIso();
  db.prepare(
    `INSERT INTO notifications (id, kind, created_at, job_id, dump_trip_id, dumpster_id, can_number, driver_id, driver_name,
      facility_id, facility_name, customer_id, customer_name, ticket_number, net_lb, tons, occurred_at)
     VALUES (?, 'dump_completed', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    randomUUID(), stamp, jobId, dumpTripId, dumpsterId, can?.number || "", driverId, driver?.name || "",
    facilityId, facility?.name || "", job?.customer_id || null, job?.customer_name || "",
    ticket?.ticket_number || "", ticket?.net_lb ?? null, tons, stamp,
  );
}

function clearIssueColumns(id) {
  db.prepare("UPDATE jobs SET issue_reason = NULL, issue_note = '', issue_at = NULL, issue_by = '', issue_photo_id = NULL, issue_client_id = NULL WHERE id = ?").run(id);
}

// "Couldn't complete": the driver says why (and may add a photo). The load is NOT canceled; it stays on the
// board with a flag and the office gets a notification.
export function reportJobIssue(id, input, user) {
  const row = db.prepare("SELECT * FROM jobs WHERE id = ?").get(id);
  if (!row) throw httpError(404, "That load no longer exists.");
  if (user.role === "driver" && row.driver_id !== user.driverId) throw httpError(403, "That stop is on someone else's route.");
  if (row.status === "cancelled") throw httpError(409, "This stop was canceled by the office.");
  if (row.status === "done") throw httpError(409, "This stop is already finished.");
  const clientId = input?.clientId ? String(input.clientId).slice(0, 80) : null;
  if (clientId && row.issue_client_id === clientId) return { job: jobById(id) }; // replayed from the offline queue
  if (user.role === "driver") assertDriverPretripUnlocked(user, row.truck_id);
  const reason = String(input?.reason || "");
  if (!ISSUE_REASONS[reason]) throw httpError(400, "Pick why the stop couldn't be completed.");
  const note = text(input?.note, 500, { label: "Note" });
  if (reason === "other" && !note) throw httpError(400, "Add a short note for \"Other\" so the office knows what happened.");
  let photoId = null;
  if (input?.photo?.file) {
    const saved = saveDataUrl(input.photo.file, "issue");
    const takenAt = input.photo.takenAt && !Number.isNaN(Date.parse(input.photo.takenAt)) ? new Date(input.photo.takenAt).toISOString() : nowIso();
    const lat = input.photo.lat == null || input.photo.lat === "" ? null : Number(input.photo.lat);
    const lng = input.photo.lng == null || input.photo.lng === "" ? null : Number(input.photo.lng);
    photoId = randomUUID();
    db.prepare(
      `INSERT INTO attachments (
        id, kind, job_id, dumpster_id, inspection_id, dump_trip_id, caption, photo_label,
        ticket_number, facility_id, gross_lb, tare_lb, net_lb, ticket_fee, filename, mime, byte_size,
        created_by, sample, created_at, taken_at, gps_lat, gps_lng
      ) VALUES (?, 'photo', ?, NULL, NULL, NULL, ?, 'other', '', NULL, NULL, NULL, NULL, NULL, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
    ).run(
      photoId, id, `Couldn't complete: ${ISSUE_REASONS[reason]}`, saved.filename, saved.mime, saved.byteSize, user.id, nowIso(),
      takenAt, Number.isFinite(lat) ? lat : null, Number.isFinite(lng) ? lng : null,
    );
  }
  const stamp = nowIso();
  db.prepare("UPDATE jobs SET issue_reason = ?, issue_note = ?, issue_at = ?, issue_by = ?, issue_photo_id = ?, issue_client_id = ?, updated_at = ? WHERE id = ?")
    .run(reason, note, stamp, user.name || "", photoId, clientId, stamp, id);
  const can = row.dumpster_id ? db.prepare("SELECT number FROM dumpsters WHERE id = ?").get(row.dumpster_id) : null;
  const driver = row.driver_id ? db.prepare("SELECT name FROM drivers WHERE id = ?").get(row.driver_id) : null;
  db.prepare(
    `INSERT INTO notifications (id, kind, created_at, job_id, dumpster_id, can_number, driver_id, driver_name,
      customer_id, customer_name, detail, occurred_at)
     VALUES (?, 'job_issue', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    randomUUID(), stamp, id, row.dumpster_id || null, can?.number || "", row.driver_id || null, driver?.name || user.name || "",
    row.customer_id || null, row.customer_name || "", `${ISSUE_REASONS[reason]}${note ? ` — ${note}` : ""} · ${String(row.job_type).replaceAll("_", " ")}`, stamp,
  );
  changed();
  return { job: jobById(id) };
}

// Office: "Retry" puts the stop back on the driver's list as a fresh stop; "Clear flag" just removes the flag.
export function clearJobIssue(id, input, user) {
  if (user.role !== "admin") throw httpError(403, "Only the office can clear a flag.");
  const row = db.prepare("SELECT * FROM jobs WHERE id = ?").get(id);
  if (!row) throw httpError(404, "That load no longer exists.");
  clearIssueColumns(id);
  if (input?.retry && row.status === "en_route") {
    db.prepare("UPDATE jobs SET status = 'scheduled', arrived_at = NULL, updated_at = ? WHERE id = ?").run(nowIso(), id);
  } else {
    db.prepare("UPDATE jobs SET updated_at = ? WHERE id = ?").run(nowIso(), id);
  }
  changed();
  return { job: jobById(id) };
}

function mapNotification(r, userId) {
  return {
    id: r.id,
    kind: r.kind,
    createdAt: r.created_at,
    occurredAt: r.occurred_at,
    jobId: r.job_id || null,
    dumpTripId: r.dump_trip_id || null,
    canNumber: r.can_number,
    driverName: r.driver_name,
    facilityName: r.facility_name,
    customerId: r.customer_id || null,
    customerName: r.customer_name,
    ticketNumber: r.ticket_number,
    netLb: r.net_lb,
    netTons: lbToTons(r.net_lb),
    tons: r.tons,
    detail: r.detail || "",
    read: !!r.read_at,
  };
}

export function listNotifications(user, limit = 50) {
  try { ensureReminders(); } catch { /* reminders must never break the inbox */ }
  const rows = db.prepare(
    `SELECT n.*, r.read_at FROM notifications n
     LEFT JOIN notification_reads r ON r.notification_id = n.id AND r.user_id = ?
     ORDER BY n.created_at DESC LIMIT ?`,
  ).all(user.id, limit);
  const unread = db.prepare(
    `SELECT COUNT(*) AS n FROM notifications n
     WHERE NOT EXISTS (SELECT 1 FROM notification_reads r WHERE r.notification_id = n.id AND r.user_id = ?)`,
  ).get(user.id).n;
  return { notifications: rows.map((r) => mapNotification(r, user.id)), unread };
}

export function markNotificationRead(user, id) {
  db.prepare(
    "INSERT INTO notification_reads (notification_id, user_id, read_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
  ).run(id, user.id, nowIso());
  return listNotifications(user);
}

export function markAllNotificationsRead(user) {
  db.prepare(
    `INSERT INTO notification_reads (notification_id, user_id, read_at)
     SELECT id, ?, ? FROM notifications WHERE true ON CONFLICT DO NOTHING`,
  ).run(user.id, nowIso());
  return listNotifications(user);
}

// ---------- Customer history (read-only) ----------
export function customerHistory(customerId, { from = "", to = "" } = {}) {
  const customer = db.prepare("SELECT * FROM customers WHERE id = ?").get(customerId);
  if (!customer) throw httpError(404, "Customer not found.");
  const clauses = ["(j.customer_id = ? OR (j.customer_id IS NULL AND lower(j.customer_name) = lower(?)))"];
  const params = [customerId, customer.name];
  if (from) { clauses.push("j.scheduled_date >= ?"); params.push(assertDate(from, "From")); }
  if (to) { clauses.push("j.scheduled_date <= ?"); params.push(assertDate(to, "To")); }
  const jobs = db.prepare(
    `${JOB_SELECT} WHERE ${clauses.join(" AND ")} ORDER BY j.scheduled_date DESC, j.created_at DESC`,
  ).all(...params).map(mapJob);
  const jobIds = jobs.map((j) => j.id);
  const attachments = jobIds.length
    ? db.prepare(`${ATTACHMENT_SELECT} WHERE a.job_id IN (${jobIds.map(() => "?").join(",")}) ORDER BY a.created_at`).all(...jobIds).map(mapAttachment)
    : [];
  const trips = jobIds.length
    ? db.prepare(`${TRIP_SELECT} WHERE t.job_id IN (${jobIds.map(() => "?").join(",")})`).all(...jobIds).map(mapTrip)
    : [];
  const history = jobs.map((job) => ({
    ...job,
    attachments: attachments.filter((a) => a.jobId === job.id),
    dumpTrips: trips.filter((t) => t.jobId === job.id),
  }));
  const cancelledIds = new Set(jobs.filter((j) => j.status === "cancelled").map((j) => j.id));
  let totalTons = 0;
  for (const a of attachments) if (a.kind === "weight_ticket" && a.netLb != null && !cancelledIds.has(a.jobId)) totalTons += a.netLb / 2000;
  for (const t of trips) {
    const hasTicket = attachments.some((a) => a.kind === "weight_ticket" && a.jobId === t.jobId);
    if (t.tonnage != null && !hasTicket && !cancelledIds.has(t.jobId)) totalTons += t.tonnage;
  }
  const siteRows = listSiteRows(customerId);
  const siteIds = new Set(siteRows.map((x) => x.id));
  const cansOnSite = listDumpsters().filter((c) => !c.retired && c.status === "on_site" && (
    c.customerId === customerId || (c.siteId && siteIds.has(c.siteId)) || (!c.customerId && c.customerName && c.customerName.toLowerCase() === customer.name.toLowerCase())
  )).map((c) => ({ id: c.id, number: c.number, sizeLabel: c.sizeLabel, address: c.address, daysOnSite: c.daysOnSite, droppedAt: c.droppedAt, siteId: c.siteId && siteIds.has(c.siteId) ? c.siteId : null }));
  // Per job site: its PO #, the cans there now, and the loads and tons booked against it.
  const tonsByJob = new Map();
  for (const a of attachments) if (a.kind === "weight_ticket" && a.netLb != null && a.jobId) tonsByJob.set(a.jobId, (tonsByJob.get(a.jobId) || 0) + a.netLb / 2000);
  for (const t of trips) if (t.tonnage != null && t.jobId && !attachments.some((a) => a.kind === "weight_ticket" && a.jobId === t.jobId)) tonsByJob.set(t.jobId, (tonsByJob.get(t.jobId) || 0) + t.tonnage);
  const sites = siteRows.map((site) => {
    const siteJobs = jobs.filter((j) => j.siteId === site.id && j.status !== "cancelled");
    return {
      ...site,
      cans: cansOnSite.filter((c) => c.siteId === site.id),
      jobs: siteJobs.length,
      openJobs: siteJobs.filter((j) => j.status === "scheduled" || j.status === "en_route").length,
      tons: Math.round(siteJobs.reduce((sum, j) => sum + (tonsByJob.get(j.id) || 0), 0) * 100) / 100,
    };
  });
  const otherJobs = jobs.filter((j) => !j.siteId || !siteIds.has(j.siteId)).filter((j) => j.status !== "cancelled");
  const otherCans = cansOnSite.filter((c) => !c.siteId);
  return {
    customer: { id: customer.id, name: customer.name, company: customer.company },
    summary: {
      jobs: jobs.length - cancelledIds.size,
      cancelled: cancelledIds.size,
      totalTons: Math.round(totalTons * 100) / 100,
      cansOnSite,
      sites,
      unassigned: {
        cans: otherCans,
        jobs: otherJobs.length,
        tons: Math.round(otherJobs.reduce((sum, j) => sum + (tonsByJob.get(j.id) || 0), 0) * 100) / 100,
      },
    },
    jobs: history,
  };
}

function listSiteRows(customerId) {
  return db.prepare("SELECT * FROM customer_sites WHERE customer_id = ? ORDER BY (status = 'closed'), label COLLATE NOCASE, address").all(customerId).map(mapSite);
}

export function searchTickets(q) {
  const needle = String(q || "").trim();
  if (!needle) return [];
  const like = `%${needle.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  // Finds a weight ticket by its number, or any ticket on a load whose PO # or job site name matches.
  return db.prepare(
    `SELECT a.id, a.ticket_number, a.net_lb, a.ticket_fee, a.job_id, a.dump_trip_id,
       j.customer_name, j.customer_id, j.scheduled_date, j.job_type, j.address, j.po_number,
       COALESCE(NULLIF(j.site_label, ''), cs.label) AS site_label
     FROM attachments a LEFT JOIN jobs j ON j.id = a.job_id LEFT JOIN customer_sites cs ON cs.id = j.site_id
     WHERE a.kind = 'weight_ticket' AND (
       a.ticket_number LIKE ? ESCAPE '\\' OR j.po_number LIKE ? ESCAPE '\\' OR j.site_label LIKE ? ESCAPE '\\' OR cs.label LIKE ? ESCAPE '\\'
     )
     ORDER BY a.created_at DESC LIMIT 20`,
  ).all(like, like, like, like).map((r) => ({
    attachmentId: r.id,
    ticketNumber: r.ticket_number,
    netLb: r.net_lb,
    netTons: lbToTons(r.net_lb),
    ticketFee: r.ticket_fee,
    jobId: r.job_id,
    dumpTripId: r.dump_trip_id,
    customerName: r.customer_name || "",
    customerId: r.customer_id || null,
    scheduledDate: r.scheduled_date || null,
    jobType: r.job_type || null,
    address: r.address || "",
    poNumber: r.po_number || "",
    siteLabel: r.site_label || "",
    url: `/api/files/${r.id}`,
  }));
}

// ---------- Cancel / restore / delete a load ----------
function relatedCounts(jobId) {
  const n = (sql) => db.prepare(sql).get(jobId).n;
  const tickets = n("SELECT COUNT(*) AS n FROM attachments WHERE job_id = ? AND kind = 'weight_ticket'");
  const photos = n("SELECT COUNT(*) AS n FROM attachments WHERE job_id = ? AND kind = 'photo'");
  const dumpTrips = n("SELECT COUNT(*) AS n FROM dump_trips WHERE job_id = ?");
  return { tickets, photos, dumpTrips, total: tickets + photos + dumpTrips };
}

function canNumber(id) {
  return id ? db.prepare("SELECT number FROM dumpsters WHERE id = ?").get(id)?.number || null : null;
}

export function cancelJob(id, input, user) {
  const row = db.prepare("SELECT * FROM jobs WHERE id = ?").get(id);
  if (!row) throw httpError(404, "That load no longer exists.");
  if (user.role === "driver" && row.driver_id !== user.driverId) throw httpError(403, "That stop is on someone else's route.");
  repeats.beforeOfficeCancel(row, input, user);
  if (row.status === "cancelled") return { job: jobById(id), warning: null, released: [] };
  const reason = text(input?.reason, 300, { label: "Reason" });
  const done = row.status === "done" || !!row.effect_applied;
  // Suggested cans on a load that never happened are released. A finished load already moved its cans, so leave them alone.
  const releaseMain = !done && row.dumpster_id ? row.dumpster_id : null;
  const releaseEmpty = !done && row.empty_dumpster_id ? row.empty_dumpster_id : null;
  db.prepare(
    `UPDATE jobs SET status='cancelled', status_before_cancel=?, cancelled_at=?, cancel_reason=?, cancelled_by=?,
       released_dumpster_id=?, released_empty_dumpster_id=?,
       dumpster_id=CASE WHEN ? THEN NULL ELSE dumpster_id END,
       empty_dumpster_id=CASE WHEN ? THEN NULL ELSE empty_dumpster_id END,
       updated_at=? WHERE id=?`,
  ).run(
    row.status, nowIso(), reason, user.name || "", releaseMain, releaseEmpty,
    releaseMain ? 1 : 0, releaseEmpty ? 1 : 0, nowIso(), id,
  );
  clearIssueColumns(id);
  repeats.afterCancel(row, input, user);
  changed();
  const released = [releaseMain, releaseEmpty].map(canNumber).filter(Boolean);
  const warning = done
    ? "This load was already finished, so the cans were not moved. Check the can on the Cans page if it needs to change."
    : null;
  return { job: jobById(id), warning, released };
}

export function restoreJob(id, user) {
  if (user.role !== "admin") throw httpError(403, "Only the office can restore a canceled load.");
  const row = db.prepare("SELECT * FROM jobs WHERE id = ?").get(id);
  if (!row) throw httpError(404, "That load no longer exists.");
  if (row.status !== "cancelled") return { job: jobById(id) };
  const back = row.status_before_cancel && row.status_before_cancel !== "cancelled" ? row.status_before_cancel : "scheduled";
  db.prepare(
    `UPDATE jobs SET status=?, status_before_cancel=NULL, cancelled_at=NULL, cancel_reason='', cancelled_by='',
       dumpster_id=COALESCE(dumpster_id, released_dumpster_id), empty_dumpster_id=COALESCE(empty_dumpster_id, released_empty_dumpster_id),
       released_dumpster_id=NULL, released_empty_dumpster_id=NULL, updated_at=? WHERE id=?`,
  ).run(back, nowIso(), id);
  repeats.afterRestore(row);
  changed();
  return { job: jobById(id) };
}

export function jobDeleteInfo(id) {
  const row = db.prepare("SELECT id FROM jobs WHERE id = ?").get(id);
  if (!row) throw httpError(404, "That load no longer exists.");
  return { records: relatedCounts(id) };
}

export function deleteJob(id, input, user) {
  if (user.role !== "admin") throw httpError(403, "Only the office can delete a load.");
  const row = db.prepare("SELECT * FROM jobs WHERE id = ?").get(id);
  if (!row) return { deleted: true, alreadyGone: true };
  const records = relatedCounts(id);
  if (records.total > 0 && !input?.confirmRecords) {
    const err = httpError(409, "This load has weight tickets, photos or dump trips. Cancel it instead, or confirm again to delete and keep those records.");
    err.extra = { needsConfirm: true, records };
    throw err;
  }
  db.exec("BEGIN");
  try {
    // Records are kept, only unlinked from the load: tickets and photos stay in the gallery, dump trips stay in the log.
    db.prepare("UPDATE attachments SET job_id = NULL WHERE job_id = ?").run(id);
    db.prepare("UPDATE dump_trips SET job_id = NULL WHERE job_id = ?").run(id);
    db.prepare("DELETE FROM notification_reads WHERE notification_id IN (SELECT id FROM notifications WHERE job_id = ?)").run(id);
    db.prepare("DELETE FROM notifications WHERE job_id = ?").run(id);
    db.prepare("DELETE FROM time_segments WHERE job_id = ?").run(id);
    db.prepare("DELETE FROM job_requests WHERE job_id = ?").run(id);
    db.prepare("DELETE FROM jobs WHERE id = ?").run(id);
    repeats.afterDelete(row);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  changed();
  return { deleted: true, keptRecords: records };
}

export function setJobMaterial(id, materialId) {
  const job = db.prepare("SELECT id, material_id FROM jobs WHERE id = ?").get(id);
  if (!job) throw httpError(404, "Job not found.");
  const next = checkMaterial(materialId, { current: job.material_id || null });
  db.prepare("UPDATE jobs SET material_id = ?, updated_at = ? WHERE id = ?").run(next, nowIso(), id);
  changed();
  return { job: jobById(id) };
}
