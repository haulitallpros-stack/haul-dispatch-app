import { db } from "./db.js";
import { nowIso } from "./util.js";

const UA = "HaulItAllPros/1.0 (roll-off dispatch; operations app)";
let lastAt = 0;
let queue = Promise.resolve();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function cleanAddress(address) {
  return String(address || "")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\b(?:apt|apartment|unit|ste|suite|lot|bldg|building|spc|space)\.?\s*[a-z0-9-]+/gi, " ")
    .replace(/#\s*[a-z0-9-]+/gi, " ")
    .replace(/\s+,/g, ",").replace(/,\s*,+/g, ",")
    .replace(/\s+/g, " ")
    .trim();
}

const WA_VIEWBOX = "-124.8,49.0,-116.9,45.5";

async function queryNominatim(q) {
  const wait = Math.max(0, 1100 - (Date.now() - lastAt));
  if (wait) await sleep(wait);
  lastAt = Date.now();
  const url = new URL("https://nominatim.openstreetmap.org/search");
  url.searchParams.set("format", "json");
  url.searchParams.set("limit", "1");
  url.searchParams.set("countrycodes", "us");
  url.searchParams.set("viewbox", WA_VIEWBOX);
  url.searchParams.set("q", q);
  const res = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "application/json" },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) return null;
  const data = await res.json();
  if (!Array.isArray(data) || !data[0]) return null;
  const lat = Number(data[0].lat);
  const lng = Number(data[0].lon);
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
}

async function queryCensusAll(q) {
  try {
    const url = new URL("https://geocoding.geo.census.gov/geocoder/locations/onelineaddress");
    url.searchParams.set("address", q);
    url.searchParams.set("benchmark", "Public_AR_Current");
    url.searchParams.set("format", "json");
    const res = await fetch(url, {
      headers: { "User-Agent": UA, Accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return [];
    const data = await res.json();
    const matches = data?.result?.addressMatches;
    if (!Array.isArray(matches)) return [];
    return matches
      .map((m) => ({
        label: String(m.matchedAddress || q).trim(),
        lat: Number(m.coordinates?.y),
        lng: Number(m.coordinates?.x),
      }))
      .filter((m) => m.label && Number.isFinite(m.lat) && Number.isFinite(m.lng));
  } catch {
    return [];
  }
}

async function queryCensus(q) {
  const hits = await queryCensusAll(q);
  return hits[0] ? { lat: hits[0].lat, lng: hits[0].lng } : null;
}

async function lookup(address) {
  const key = address.trim().toLowerCase();
  if (process.env.GEOCODE_MOCK_JSON) {
    try {
      const m = JSON.parse(process.env.GEOCODE_MOCK_JSON);
      const hit = m[key] || m[cleanAddress(address).toLowerCase()] || m["*"];
      if (hit && Number.isFinite(Number(hit.lat)) && Number.isFinite(Number(hit.lng))) return { lat: Number(hit.lat), lng: Number(hit.lng) };
      return null;
    } catch { return null; }
  }
  const cached = db.prepare("SELECT lat, lng FROM geocode_cache WHERE address = ?").get(key);
  if (cached) return { lat: cached.lat, lng: cached.lng };

  const cleaned = cleanAddress(address);
  let pin = await queryNominatim(address);
  if (!pin && cleaned && cleaned.toLowerCase() !== key) pin = await queryNominatim(cleaned);
  // US Census geocoder handles US addresses typed without commas (e.g. "1234 Main St SW Lakewood WA 98499").
  if (!pin) pin = await queryCensus(cleaned || address);
  if (!pin) return null;
  db.prepare(
    "INSERT INTO geocode_cache (address, lat, lng, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(address) DO UPDATE SET lat = excluded.lat, lng = excluded.lng, updated_at = excluded.updated_at",
  ).run(key, pin.lat, pin.lng, nowIso());
  return pin;
}

export function geocode(address) {
  if (process.env.GEOCODE_DISABLED === "1") return Promise.resolve(null);
  if (!address || !String(address).trim()) return Promise.resolve(null);
  const task = queue.then(() => lookup(String(address).trim()));
  queue = task.then(
    () => {},
    () => {},
  );
  return task;
}

const reverseCache = new Map();

async function reverseLookup(lat, lng) {
  const key = `${lat.toFixed(5)},${lng.toFixed(5)}`;
  if (reverseCache.has(key)) return reverseCache.get(key);
  const wait = Math.max(0, 1100 - (Date.now() - lastAt));
  if (wait) await sleep(wait);
  lastAt = Date.now();
  const url = new URL("https://nominatim.openstreetmap.org/reverse");
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("lat", String(lat));
  url.searchParams.set("lon", String(lng));
  url.searchParams.set("zoom", "18");
  const res = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "application/json" },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) return null;
  const data = await res.json();
  const a = data?.address || {};
  const street = [a.house_number, a.road].filter(Boolean).join(" ");
  const city = a.city || a.town || a.village || a.hamlet || a.county || "";
  const parts = [street, city, [a.state, a.postcode].filter(Boolean).join(" ")].filter(Boolean);
  const label = parts.length ? parts.join(", ") : data?.display_name || null;
  if (label) reverseCache.set(key, label);
  return label;
}

export function reverseGeocode(lat, lng) {
  if (process.env.GEOCODE_DISABLED === "1") return Promise.resolve(null);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return Promise.resolve(null);
  const task = queue.then(() => reverseLookup(lat, lng));
  queue = task.then(() => {}, () => {});
  return task;
}

async function queryNominatimSearch(q) {
  const wait = Math.max(0, 1100 - (Date.now() - lastAt));
  if (wait) await sleep(wait);
  lastAt = Date.now();
  const url = new URL("https://nominatim.openstreetmap.org/search");
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("limit", "5");
  url.searchParams.set("addressdetails", "1");
  url.searchParams.set("countrycodes", "us");
  url.searchParams.set("viewbox", WA_VIEWBOX);
  url.searchParams.set("q", q);
  const res = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "application/json" },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) return [];
  const data = await res.json();
  if (!Array.isArray(data)) return [];
  return data
    .map((item) => ({ label: shortLabel(item), lat: Number(item.lat), lng: Number(item.lon) }))
    .filter((item) => item.label && Number.isFinite(item.lat) && Number.isFinite(item.lng));
}

async function searchLookup(q) {
  if (process.env.GEOCODE_MOCK_JSON) {
    try {
      const m = JSON.parse(process.env.GEOCODE_MOCK_JSON);
      const key = q.trim().toLowerCase();
      const cleanedKey = cleanAddress(q).toLowerCase();
      const hit = m[key] || m[cleanedKey] || m["*"];
      if (hit && Number.isFinite(Number(hit.lat)) && Number.isFinite(Number(hit.lng))) {
        return [{ label: hit.label || q.trim(), lat: Number(hit.lat), lng: Number(hit.lng) }];
      }
      return [];
    } catch { return []; }
  }
  const cleaned = cleanAddress(q);
  let results = await queryNominatimSearch(q);
  if (!results.length && cleaned && cleaned.toLowerCase() !== q.trim().toLowerCase()) {
    results = await queryNominatimSearch(cleaned);
  }
  if (!results.length) {
    results = await queryCensusAll(cleaned || q);
  }
  return results.slice(0, 5);
}

export function searchAddresses(q) {
  if (process.env.GEOCODE_DISABLED === "1" || !q || !String(q).trim()) return Promise.resolve([]);
  const task = queue.then(() => searchLookup(String(q).trim()));
  queue = task.then(() => [], () => []);
  return task;
}

function shortLabel(item) {
  const a = item.address || {};
  const street = [a.house_number, a.road].filter(Boolean).join(" ");
  const city = a.city || a.town || a.village || a.hamlet || a.county || "";
  const name = item.name && item.name !== a.road && item.name !== a.house_number ? item.name : "";
  const parts = [street || name, city, [a.state, a.postcode].filter(Boolean).join(" ")].filter(Boolean);
  let label = parts.length >= 2 ? parts.join(", ") : item.display_name;
  if (street && name && name !== street) label = `${name}, ${label}`;
  return label;
}
