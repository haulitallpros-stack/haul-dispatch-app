import { useEffect, useRef, useState } from "react";
import PlacementMap from "./PlacementMap.jsx";
import { BUCKLEY_CITY_CENTER, PLACEMENT_NOTE_MAX, hasPlacementPin, mapOpenCenter } from "../placement.js";

async function locateAddress(address, { publicLookup = false } = {}) {
  const q = String(address || "").trim();
  if (q.length < 3) return null;
  const path = publicLookup
    ? `/api/public/geocode?q=${encodeURIComponent(q)}`
    : `/api/geocode/locate?q=${encodeURIComponent(q)}`;
  try {
    const res = await fetch(path);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return null;
    if (data.lat == null || data.lng == null) return null;
    return { lat: Number(data.lat), lng: Number(data.lng) };
  } catch {
    return null;
  }
}

export default function PlacementPicker({
  address,
  placementLat,
  placementLng,
  placementNote,
  onChange,
  publicLookup = false,
  knownLat = null,
  knownLng = null,
  fallbackCenter = BUCKLEY_CITY_CENTER,
  lookupNonce = 0,
  customerWording = false,
  pinClearedNotice = "",
}) {
  const saved = hasPlacementPin(knownLat, knownLng);
  const [lookupHit, setLookupHit] = useState(null);
  const [locateState, setLocateState] = useState(saved ? "saved" : "idle");
  const looking = useRef(false);

  useEffect(() => {
    if (saved) {
      setLookupHit(null);
      setLocateState("saved");
    }
  }, [saved, knownLat, knownLng]);

  async function findOnMap() {
    const q = String(address || "").trim();
    if (saved) {
      setLocateState("saved");
      return;
    }
    if (q.length < 5) {
      setLocateState(q ? "short" : "idle");
      return;
    }
    if (looking.current) return;
    looking.current = true;
    setLocateState("looking");
    const hit = await locateAddress(q, { publicLookup });
    looking.current = false;
    if (hit) {
      setLookupHit(hit);
      setLocateState("ok");
    } else {
      setLookupHit(null);
      setLocateState("missing");
    }
  }

  useEffect(() => {
    if (!lookupNonce || saved) return undefined;
    findOnMap();
    return undefined;
  }, [lookupNonce]);

  const center = mapOpenCenter({
    knownLat: saved ? knownLat : null,
    knownLng: saved ? knownLng : null,
    lookupHit,
    fallback: fallbackCenter,
  });
  const pinned = hasPlacementPin(placementLat, placementLng);
  return (
    <div className="placement-picker">
      <div className="placement-picker-head">
        <strong>Where the can should sit</strong>
        <span className="muted">
          {customerWording
            ? "Optional. Tap the map to show where on the property the dumpster should go."
            : "Optional. Separate from the address pin and from Fix pin."}
        </span>
      </div>
      {pinClearedNotice ? <p className="muted" role="status">{pinClearedNotice}</p> : null}
      {locateState === "looking" ? <p className="muted">Finding the address on the map…</p> : null}
      {locateState === "missing" ? <p className="muted" role="status">That address couldn't be located. You can still add a placement note, or pan the map and drop a pin.</p> : null}
      {locateState === "short" ? <p className="muted">Finish the address, then find it on the map.</p> : null}
      {!saved ? (
        <button type="button" className="btn secondary tiny" onClick={findOnMap}>Find on map</button>
      ) : null}
      <PlacementMap
        lat={pinned ? placementLat : null}
        lng={pinned ? placementLng : null}
        centerLat={center.source === "fallback" ? null : center.lat}
        centerLng={center.source === "fallback" ? null : center.lng}
        fallbackCenter={fallbackCenter}
        editable
        height={240}
        label="Satellite map for can placement"
        onPick={(nextLat, nextLng) => onChange({ placementLat: nextLat, placementLng: nextLng, placementNote: placementNote || "" })}
      />
      <p className="muted placement-hint">{pinned ? "Drag the pin to adjust. Tap the map to move it." : "Tap the satellite map to drop a pin where the can should sit."}</p>
      {pinned ? (
        <button type="button" className="btn secondary tiny" onClick={() => onChange({ placementLat: null, placementLng: null, placementNote: placementNote || "" })}>Clear pin</button>
      ) : null}
      <label className="field">Placement note
        <input
          value={placementNote || ""}
          maxLength={PLACEMENT_NOTE_MAX}
          onChange={(e) => onChange({ placementLat: pinned ? placementLat : null, placementLng: pinned ? placementLng : null, placementNote: e.target.value })}
          placeholder="Left side of the driveway"
        />
      </label>
    </div>
  );
}
