export const PLACEMENT_NOTE_MAX = 200;
// City-level fallback only. Never a yard or customer street address.
export const BUCKLEY_CITY_CENTER = [47.1632, -122.0268];
export const PUBLIC_LOOKUP_MODE = "manual";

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

export function clearPinIfAddressMoved(prevAddress, nextAddress, placement = {}) {
  const note = placement.placementNote || "";
  if (!hasPlacementPin(placement.placementLat, placement.placementLng)) {
    return { placementLat: null, placementLng: null, placementNote: note, cleared: false };
  }
  if (!String(prevAddress || "").trim() || samePlacementAddress(prevAddress, nextAddress)) {
    return {
      placementLat: placement.placementLat,
      placementLng: placement.placementLng,
      placementNote: note,
      cleared: false,
    };
  }
  return { placementLat: null, placementLng: null, placementNote: note, cleared: true };
}

export function mapOpenCenter({ knownLat, knownLng, lookupHit = null, fallback = BUCKLEY_CITY_CENTER } = {}) {
  if (hasPlacementPin(knownLat, knownLng)) return { lat: Number(knownLat), lng: Number(knownLng), source: "saved" };
  if (lookupHit && hasPlacementPin(lookupHit.lat, lookupHit.lng)) return { lat: Number(lookupHit.lat), lng: Number(lookupHit.lng), source: "lookup" };
  return { lat: fallback[0], lng: fallback[1], source: "fallback" };
}
