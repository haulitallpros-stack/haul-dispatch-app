import { useEffect, useState } from "react";
import PlacementMap from "./PlacementMap.jsx";
import { PLACEMENT_NOTE_MAX, hasPlacementPin } from "../placement.js";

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
  fallbackCenter,
}) {
  const [center, setCenter] = useState(() => (
    hasPlacementPin(knownLat, knownLng) ? { lat: Number(knownLat), lng: Number(knownLng) } : null
  ));
  const [locateState, setLocateState] = useState("idle");

  useEffect(() => {
    let alive = true;
    const q = String(address || "").trim();
    if (hasPlacementPin(knownLat, knownLng) && !q) {
      setCenter({ lat: Number(knownLat), lng: Number(knownLng) });
      setLocateState("ok");
      return undefined;
    }
    if (q.length < 5) {
      setLocateState(q ? "short" : "idle");
      return undefined;
    }
    setLocateState("looking");
    const timer = setTimeout(() => {
      locateAddress(q, { publicLookup }).then((hit) => {
        if (!alive) return;
        if (hit) {
          setCenter(hit);
          setLocateState("ok");
        } else if (hasPlacementPin(knownLat, knownLng)) {
          setCenter({ lat: Number(knownLat), lng: Number(knownLng) });
          setLocateState("ok");
        } else {
          setCenter(null);
          setLocateState("missing");
        }
      });
    }, 450);
    return () => { alive = false; clearTimeout(timer); };
  }, [address, knownLat, knownLng, publicLookup]);

  const pinned = hasPlacementPin(placementLat, placementLng);
  return (
    <div className="placement-picker">
      <div className="placement-picker-head">
        <strong>Where the can should sit</strong>
        <span className="muted">Optional. Separate from the address pin and from Fix pin.</span>
      </div>
      {locateState === "looking" ? <p className="muted">Finding the address on the map…</p> : null}
      {locateState === "missing" ? <p className="muted" role="status">That address couldn't be located. You can still add a placement note, or pan the map and drop a pin.</p> : null}
      <PlacementMap
        lat={pinned ? placementLat : null}
        lng={pinned ? placementLng : null}
        centerLat={center?.lat}
        centerLng={center?.lng}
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
