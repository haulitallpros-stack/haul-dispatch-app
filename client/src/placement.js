export const PLACEMENT_NOTE_MAX = 200;

export function hasPlacementPin(lat, lng) {
  if (lat == null || lng == null || lat === "" || lng === "") return false;
  return Number.isFinite(Number(lat)) && Number.isFinite(Number(lng));
}

export function placementPayload(form = {}) {
  const pin = hasPlacementPin(form.placementLat, form.placementLng);
  return {
    placementLat: pin ? Number(form.placementLat) : null,
    placementLng: pin ? Number(form.placementLng) : null,
    placementNote: String(form.placementNote || "").slice(0, PLACEMENT_NOTE_MAX),
  };
}
