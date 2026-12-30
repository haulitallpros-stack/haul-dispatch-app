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
