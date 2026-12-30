import { httpError, text } from "./util.js";

export const PLACEMENT_NOTE_MAX = 200;

function finiteCoord(value) {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : NaN;
}

// Placement is where the can should sit on the property. It is never copied onto the address pin.
export function parsePlacement(input = {}, existing = null) {
  const noteSrc = input.placementNote !== undefined ? input.placementNote : existing?.placementNote ?? existing?.placement_note ?? "";
  const note = text(noteSrc, PLACEMENT_NOTE_MAX, { label: "Placement note" });

  const latProvided = input.placementLat !== undefined;
  const lngProvided = input.placementLng !== undefined;
  if (!latProvided && !lngProvided) {
    const lat = existing?.placementLat ?? existing?.placement_lat ?? null;
    const lng = existing?.placementLng ?? existing?.placement_lng ?? null;
    return {
      placementLat: lat == null || lat === "" ? null : Number(lat),
      placementLng: lng == null || lng === "" ? null : Number(lng),
      placementNote: note,
    };
  }

  const lat = finiteCoord(latProvided ? input.placementLat : existing?.placementLat ?? existing?.placement_lat);
  const lng = finiteCoord(lngProvided ? input.placementLng : existing?.placementLng ?? existing?.placement_lng);
  if (lat == null && lng == null) return { placementLat: null, placementLng: null, placementNote: note };
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw httpError(400, "Drop the placement pin on the map, or clear it.");
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) throw httpError(400, "That placement pin is not a valid map location.");
  return { placementLat: lat, placementLng: lng, placementNote: note };
}

export function placementFromRow(row = {}) {
  return {
    placementLat: row.placement_lat == null ? null : Number(row.placement_lat),
    placementLng: row.placement_lng == null ? null : Number(row.placement_lng),
    placementNote: row.placement_note || "",
  };
}

function trailingZip(address) {
  const raw = String(address || "").trim();
  const comma = raw.match(/^(.*\S),\s*(\d{5})(?:-\d{4})?\s*$/);
  if (comma) return { body: comma[1], zip: comma[2] };
  const state = raw.match(/^(.*\b[A-Za-z]{2})\s+(\d{5})(?:-\d{4})?\s*$/);
  if (state) return { body: state[1], zip: state[2] };
  return { body: raw, zip: "" };
}

export function placementAddressKey(address) {
  return trailingZip(address).body
    .toLowerCase()
    .replace(/\b(?:apt|apartment|unit|ste|suite|bldg|building|lot|spc|space)\.?\s*[a-z0-9-]+/gi, " ")
    .replace(/#\s*[a-z0-9-]+/gi, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function samePlacementAddress(a, b) {
  const left = placementAddressKey(a);
  const right = placementAddressKey(b);
  if (!left || left !== right) return false;
  const zipA = trailingZip(a).zip;
  const zipB = trailingZip(b).zip;
  if (zipA && zipB && zipA !== zipB) return false;
  return true;
}

export function placementAfterAddressChange(existing, nextAddress, parsed) {
  if (!existing) return parsed;
  if (samePlacementAddress(existing.address, nextAddress)) return parsed;
  const oldLat = existing.placement_lat ?? existing.placementLat ?? null;
  const oldLng = existing.placement_lng ?? existing.placementLng ?? null;
  const keptOldPin = oldLat != null && oldLng != null
    && parsed.placementLat === Number(oldLat)
    && parsed.placementLng === Number(oldLng);
  if (!keptOldPin) return parsed;
  return { ...parsed, placementLat: null, placementLng: null };
}
