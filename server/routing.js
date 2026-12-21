// Drive times for the driver's dump suggestions. Cascade: Google Routes API (live traffic, when a key is
// configured) -> OSRM public table API (free real roads) -> "offline" so the phone uses its own estimate.
import { db } from "./db.js";
import { httpError } from "./util.js";

const TIMEOUT_MS = 5000;
const GOOGLE_TTL_MS = 5 * 60 * 1000;
const OSRM_TTL_MS = 30 * 60 * 1000;
const cache = new Map(); // key -> { at, ttl, value }

const setting = (k) => db.prepare("SELECT value FROM settings WHERE key = ?").get(k)?.value ?? null;
function setSetting(k, v) {
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(k, String(v));
}

function googleKey() {
  const env = String(process.env.GOOGLE_MAPS_API_KEY || "").trim();
  if (env) return { key: env, source: "env" };
  const saved = String(setting("google_maps_api_key") || "").trim();
  if (saved) return { key: saved, source: "saved" };
  return { key: "", source: null };
}

// Safe to expose: never includes the key itself.
export function routingStatus() {
  const g = googleKey();
  return { googleMapsConfigured: !!g.key, googleMapsSource: g.source, routingMode: g.key ? "google_traffic" : "osrm" };
}

export function saveGoogleKey(value) {
  const env = String(process.env.GOOGLE_MAPS_API_KEY || "").trim();
  if (value === null || value === "") {
    db.prepare("DELETE FROM settings WHERE key = 'google_maps_api_key'").run();
  } else {
    if (env) throw httpError(400, "The Google Maps API key is managed by the server environment.");
    const k = String(value).trim();
    if (k.length < 10 || k.length > 200 || /\s/.test(k)) throw httpError(400, "That doesn't look like a Google Maps API key.");
    setSetting("google_maps_api_key", k);
  }
  cache.clear();
  return routingStatus();
}

const validPoint = (p) => p && typeof p === "object" && p.lat !== null && p.lng !== null && p.lat !== "" && p.lng !== ""
  && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng)) && Math.abs(Number(p.lat)) <= 90 && Math.abs(Number(p.lng)) <= 180;
const pt = (p) => ({ lat: Number(p.lat), lng: Number(p.lng) });
const round = (p) => `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`;

function cached(key) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < hit.ttl) return hit.value;
  if (hit) cache.delete(key);
  return null;
}
function remember(key, ttl, value) {
  cache.set(key, { at: Date.now(), ttl, value });
  if (cache.size > 500) cache.delete(cache.keys().next().value);
}
export function clearRoutingCache() { cache.clear(); }

const M_PER_MILE = 1609.344;
const round1 = (n) => Math.round(n * 10) / 10;

// Look up active facilities by id from the database; never trust coordinates from the client.
function loadFacilities(ids) {
  let rows;
  if (Array.isArray(ids) && ids.length) {
    const clean = [...new Set(ids.filter((x) => typeof x === "string" && x.length <= 80))].slice(0, 50);
    if (!clean.length) return [];
    rows = db.prepare(`SELECT id, lat, lng FROM facilities WHERE active = 1 AND id IN (${clean.map(() => "?").join(",")})`).all(...clean);
  } else {
    rows = db.prepare("SELECT id, lat, lng FROM facilities WHERE active = 1").all();
  }
  return rows.filter(validPoint).map((r) => ({ id: r.id, lat: Number(r.lat), lng: Number(r.lng) }));
}

async function osrmTable(points) {
  const base = String(process.env.OSRM_BASE_URL || "https://router.project-osrm.org").replace(/\/+$/, "");
  const coords = points.map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(";");
  const res = await fetch(`${base}/table/v1/driving/${coords}?annotations=duration,distance`, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`OSRM ${res.status}`);
  const data = await res.json();
  if (data.code !== "Ok" || !Array.isArray(data.durations)) throw new Error("OSRM bad response");
  return data;
}

function googleDurationSec(d) {
  if (typeof d === "number") return d;
  const m = typeof d === "string" ? d.match(/^([\d.]+)s$/) : null;
  return m ? Number(m[1]) : NaN;
}

// One matrix: origins = [origin, ...facilities], destinations = [...facilities, destination?].
async function googleMatrix(key, points) {
  const url = process.env.GOOGLE_ROUTES_URL || "https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix";
  const wp = (p) => ({ waypoint: { location: { latLng: { latitude: p.lat, longitude: p.lng } } } });
  const res = await fetch(url, {
    method: "POST",
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": key,
      "X-Goog-FieldMask": "originIndex,destinationIndex,duration,distanceMeters,condition",
    },
    body: JSON.stringify({ origins: points.map(wp), destinations: points.map(wp), travelMode: "DRIVE", routingPreference: "TRAFFIC_AWARE" }),
  });
  if (!res.ok) throw new Error(`Google ${res.status}`);
  const data = await res.json();
  if (!Array.isArray(data)) throw new Error("Google bad response");
  const n = points.length;
  const durations = Array.from({ length: n }, () => Array(n).fill(null));
  const distances = Array.from({ length: n }, () => Array(n).fill(null));
  for (const cell of data) {
    if (cell.condition && cell.condition !== "ROUTE_EXISTS") continue;
    const sec = googleDurationSec(cell.duration);
    if (Number.isFinite(sec)) durations[cell.originIndex][cell.destinationIndex] = sec;
    if (Number.isFinite(Number(cell.distanceMeters))) distances[cell.originIndex][cell.destinationIndex] = Number(cell.distanceMeters);
  }
  return { durations, distances };
}

// Build per-facility totals: origin -> facility (+ facility -> destination).
// points = [origin, ...facilities, destination?]
function combine(facilities, hasDest, table) {
  const legs = {};
  const destIdx = facilities.length + 1;
  facilities.forEach((f, i) => {
    const fi = i + 1;
    const d1 = table.durations?.[0]?.[fi];
    const m1 = table.distances?.[0]?.[fi];
    if (d1 == null || !Number.isFinite(Number(d1))) return;
    let sec = Number(d1);
    let meters = Number(m1) || 0;
    if (hasDest) {
      const d2 = table.durations?.[fi]?.[destIdx];
      const m2 = table.distances?.[fi]?.[destIdx];
      if (d2 == null || !Number.isFinite(Number(d2))) return;
      sec += Number(d2);
      meters += Number(m2) || 0;
    }
    legs[f.id] = { minutes: round1(sec / 60), miles: round1(meters / M_PER_MILE) };
  });
  return legs;
}

export async function dumpDriveTimes(input = {}) {
  if (!validPoint(input.origin)) throw httpError(400, "Enter a valid start location.");
  const hasDest = input.destination != null;
  if (hasDest && !validPoint(input.destination)) throw httpError(400, "Enter a valid end location.");
  if (input.facilityIds !== undefined && !Array.isArray(input.facilityIds)) throw httpError(400, "Facility list must be a list.");
  const origin = pt(input.origin);
  const destination = hasDest ? pt(input.destination) : null;
  const facilities = loadFacilities(input.facilityIds);
  const status = routingStatus();
  if (!facilities.length || process.env.ROUTING_DISABLED === "1") return { source: "offline", legs: {}, ...status };

  const points = [origin, ...facilities, ...(destination ? [destination] : [])];
  const coordKey = `${round(origin)}>${facilities.map((f) => `${f.id}@${round(f)}`).join("|")}>${destination ? round(destination) : ""}`;

  const g = googleKey();
  if (g.key) {
    const key = `google:${coordKey}`;
    const hit = cached(key);
    if (hit) return { source: "google_traffic", legs: hit, cached: true, ...status };
    try {
      const legs = combine(facilities, !!destination, await googleMatrix(g.key, points));
      if (Object.keys(legs).length) {
        remember(key, GOOGLE_TTL_MS, legs);
        return { source: "google_traffic", legs, ...status };
      }
    } catch { /* fall through to OSRM */ }
  }

  const key = `osrm:${coordKey}`;
  const hit = cached(key);
  if (hit) return { source: "osrm", legs: hit, cached: true, ...status };
  try {
    const legs = combine(facilities, !!destination, await osrmTable(points));
    if (Object.keys(legs).length) {
      remember(key, OSRM_TTL_MS, legs);
      return { source: "osrm", legs, ...status };
    }
  } catch { /* offline */ }
  return { source: "offline", legs: {}, ...status };
}
