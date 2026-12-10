export const JOB_TYPES = [
  { id: "dropoff", label: "Drop Off" },
  { id: "swap", label: "Swap" },
  { id: "pickup_return", label: "Pickup & Return" },
  { id: "straight_pickup", label: "Straight Pickup" },
  { id: "hourly", label: "Hourly Trucking" },
];

export const DUMPSTER_STATUSES = [
  { id: "in_yard", label: "In yard" },
  { id: "on_site", label: "On site" },
  { id: "at_dump", label: "At dump" },
  { id: "needs_repair", label: "Needs repair" },
];

export const PHOTO_LABELS = [
  { id: "", label: "Photo" },
  { id: "before", label: "Before" },
  { id: "after", label: "After" },
  { id: "contents", label: "Contents" },
  { id: "damage", label: "Damage" },
  { id: "other", label: "Other" },
];

export function addDays(iso, days) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export function formatDay(iso, tz = "America/Los_Angeles") {
  if (!iso) return "";
  const [y, m, d] = iso.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(new Date(Date.UTC(y, m - 1, d, 18)));
}

export function formatLong(iso, tz = "America/Los_Angeles") {
  if (!iso) return "";
  const [y, m, d] = iso.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    weekday: "long",
    month: "long",
    day: "numeric",
  }).format(new Date(Date.UTC(y, m - 1, d, 18)));
}

export function formatTime(iso, tz = "America/Los_Angeles") {
  if (!iso) return "";
  return new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(new Date(iso));
}

export function jobLabel(id) {
  return JOB_TYPES.find((item) => item.id === id)?.label || id;
}

export function statusLabel(id) {
  return DUMPSTER_STATUSES.find((item) => item.id === id)?.label || id;
}

function companyDateKey(iso) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
}

export function formatStamp(iso, tz = "America/Los_Angeles") {
  if (!iso) return "";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(iso));
}

export function sitLabel(can) {
  const days = can.daysOnSite === 0 ? "0 days on site" : can.daysOnSite === 1 ? "1 day on site" : `${can.daysOnSite} days on site`;
  if (can.droppedAt) {
    const original = can.rentalStartedAt && companyDateKey(can.rentalStartedAt) !== companyDateKey(can.droppedAt)
      ? ` On site since ${formatStamp(can.rentalStartedAt)}.`
      : "";
    return `Dropped ${formatStamp(can.droppedAt)} · ${days}.${original}`;
  }
  const place = { in_yard: "in the yard", on_site: "on site", at_dump: "at the dump", needs_repair: "in the shop" }[can.status] || "there";
  if (can.daysOnSite === 0) return `Arrived today ${place}`;
  if (can.daysOnSite === 1) return `1 day ${place}`;
  return `${can.daysOnSite} days ${place}`;
}

export function pretripLabel(status) {
  if (status === "done") return "Pre-trip done";
  if (status === "failed") return "Out of service";
  return "Pre-trip missing";
}

export function isAppleDevice() {
  if (typeof navigator === "undefined") return false;
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

// Turn-by-turn directions. Uses lat/lng when known, otherwise the street address.
export function navUrl(provider, { address = "", lat = null, lng = null } = {}) {
  const known = lat != null && lng != null && Number.isFinite(Number(lat)) && Number.isFinite(Number(lng));
  const dest = known ? `${Number(lat)},${Number(lng)}` : encodeURIComponent(address);
  return provider === "apple"
    ? `https://maps.apple.com/?daddr=${dest}`
    : `https://www.google.com/maps/dir/?api=1&destination=${dest}`;
}

export function preferredProvider() {
  try {
    const saved = localStorage.getItem("hiap-nav-provider");
    if (saved === "apple" || saved === "google") return saved;
  } catch { /* ignore */ }
  return isAppleDevice() ? "apple" : "google";
}

export function mapsUrl(address) {
  return navUrl(isAppleDevice() ? "apple" : "google", { address });
}

export function byNumber(a, b) {
  return String(a.number).localeCompare(String(b.number), undefined, { numeric: true });
}

// ---- Company-timezone helpers for <input type="datetime-local"> (stored values stay UTC) ----
function tzParts(date, tz) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz, hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(date);
  const get = (t) => Number(parts.find((p) => p.type === t)?.value);
  return { y: get("year"), m: get("month"), d: get("day"), h: get("hour"), mi: get("minute"), s: get("second") };
}

function tzOffsetMs(date, tz) {
  const p = tzParts(date, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(date.getTime() / 1000) * 1000;
}

export function utcToLocalInput(iso, tz = "America/Los_Angeles") {
  if (!iso) return "";
  const p = tzParts(new Date(iso), tz);
  const pad = (n) => String(n).padStart(2, "0");
  return `${p.y}-${pad(p.m)}-${pad(p.d)}T${pad(p.h)}:${pad(p.mi)}`;
}

export function localInputToUtc(value, tz = "America/Los_Angeles") {
  if (!value) return "";
  const [datePart, timePart = "00:00"] = value.split("T");
  const [y, m, d] = datePart.split("-").map(Number);
  const [h, mi] = timePart.split(":").map(Number);
  const guess = Date.UTC(y, m - 1, d, h, mi);
  let utc = guess - tzOffsetMs(new Date(guess), tz);
  utc = guess - tzOffsetMs(new Date(utc), tz);
  return new Date(utc).toISOString();
}

export function formatFullStamp(iso, tz = "America/Los_Angeles") {
  if (!iso) return "";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(new Date(iso));
}

export function outcomeLabel(outcome) {
  return outcome === "defects_found" ? "Defects found" : "No defects";
}

export function certificationLabel(defect) {
  if (!defect) return "";
  if (defect.status === "open") return defect.outOfService ? "Open · out of service" : "Open";
  return defect.certification === "not_needed" ? "Repair not needed to operate safely" : "Repaired";
}
