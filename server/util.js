import { scryptSync, randomBytes, timingSafeEqual } from "node:crypto";

export const COMPANY = {
  name: "Haul It All Pros",
  tz: process.env.COMPANY_TZ || "America/Los_Angeles",
  yardName: process.env.YARD_NAME || "Main Yard",
  yardAddress: process.env.YARD_ADDRESS || "11314 Mundy Loss Rd E, Buckley, WA 98321",
  yardLat: process.env.YARD_LAT ? Number(process.env.YARD_LAT) : 47.1548223,
  yardLng: process.env.YARD_LNG ? Number(process.env.YARD_LNG) : -122.0599255,
};

export const TRUCK_STATUSES = ["available", "out_of_service"];
export const DUMPSTER_STATUSES = ["in_yard", "on_site", "at_dump", "needs_repair"];
export const JOB_TYPES = ["dropoff", "swap", "pickup_return", "straight_pickup", "hourly"];
export const JOB_STATUSES = ["scheduled", "en_route", "done", "cancelled"];

export function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

export function companyDate(iso, now) {
  const date = iso ? new Date(iso) : now || new Date();
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: COMPANY.tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

export function companyToday(now = new Date()) {
  return companyDate(null, now);
}

export function addDays(iso, days) {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

export function daysBetween(fromIso, toIso) {
  const [y1, m1, d1] = fromIso.split("-").map(Number);
  const [y2, m2, d2] = toIso.split("-").map(Number);
  const a = Date.UTC(y1, m1 - 1, d1);
  const b = Date.UTC(y2, m2 - 1, d2);
  return Math.round((b - a) / 86400000);
}

export function nowIso() {
  return new Date().toISOString();
}

export function hashSecret(secret) {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(String(secret), salt, 32).toString("hex");
  return `${salt}:${hash}`;
}

export function verifySecret(secret, stored) {
  if (!stored || !String(stored).includes(":")) return false;
  const [salt, hash] = String(stored).split(":");
  const next = scryptSync(String(secret), salt, 32);
  const prev = Buffer.from(hash, "hex");
  if (prev.length !== next.length) return false;
  return timingSafeEqual(next, prev);
}

export function assertEnum(value, allowed, label) {
  if (!allowed.includes(value)) {
    throw httpError(400, `${label} is not one of: ${allowed.join(", ")}.`);
  }
  return value;
}

export function assertDate(value, label = "Date") {
  const s = String(value || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    throw httpError(400, `${label} must be a day, like 2026-12-08.`);
  }
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    throw httpError(400, `${label} is not a real calendar day.`);
  }
  return s;
}

export function text(value, max, { required = false, label = "Field" } = {}) {
  if (value == null) {
    if (required) throw httpError(400, `${label} is required.`);
    return "";
  }
  const s = String(value).trim();
  if (required && !s) throw httpError(400, `${label} is required.`);
  if (s.length > max) throw httpError(400, `${label} is too long (max ${max} characters).`);
  return s;
}

export function assertPin(value) {
  const s = String(value || "").trim();
  if (!/^\d{4}$/.test(s)) throw httpError(400, "PIN must be 4 digits.");
  return s;
}

export function companyPublic() {
  return {
    name: COMPANY.name,
    tz: COMPANY.tz,
    yardName: COMPANY.yardName,
    yardAddress: COMPANY.yardAddress,
    yardLat: COMPANY.yardLat,
    yardLng: COMPANY.yardLng,
  };
}

// Compare two street addresses loosely (case, punctuation and spacing do not matter).
export function normAddress(value) {
  return String(value || "").toLowerCase().replace(/[.,#]/g, " ").replace(/\s+/g, " ").trim();
}
