import { useEffect, useRef, useState } from "react";
import L from "leaflet";
import { api } from "../api.js";

const DEFAULT_CENTER = [47.1632, -122.0268];

export function MiniPinMap({ lat, lng, fallbackCenter, onPick, height = 240 }) {
  const el = useRef(null);
  const mapRef = useRef(null);
  const markerRef = useRef(null);
  const onPickRef = useRef(onPick);
  onPickRef.current = onPick;

  useEffect(() => {
    if (!el.current || mapRef.current) return undefined;
    const center = lat != null && lng != null ? [Number(lat), Number(lng)] : (fallbackCenter || DEFAULT_CENTER);
    const map = L.map(el.current, { zoomControl: true }).setView(center, lat != null ? 15 : 11);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap",
      maxZoom: 19,
    }).addTo(map);
    map.on("click", (e) => {
      onPickRef.current?.(Number(e.latlng.lat.toFixed(6)), Number(e.latlng.lng.toFixed(6)));
    });
    mapRef.current = map;
    const t = setTimeout(() => map.invalidateSize(), 120);
    return () => {
      clearTimeout(t);
      map.remove();
      mapRef.current = null;
      markerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (lat != null && lng != null && Number.isFinite(Number(lat)) && Number.isFinite(Number(lng))) {
      const pos = [Number(lat), Number(lng)];
      if (!markerRef.current) {
        markerRef.current = L.circleMarker(pos, { radius: 10, color: "#231f20", weight: 2, fillColor: "#f7931e", fillOpacity: 0.95 }).addTo(map);
      } else {
        markerRef.current.setLatLng(pos);
      }
      map.panTo(pos);
    } else if (markerRef.current) {
      markerRef.current.remove();
      markerRef.current = null;
    }
  }, [lat, lng]);

  return <div ref={el} className="mini-pin-map" style={{ height }} />;
}

export default function PinSheet({ can, company = {}, onClose, onSaved }) {
  const [lat, setLat] = useState(can.lat != null ? Number(can.lat) : null);
  const [lng, setLng] = useState(can.lng != null ? Number(can.lng) : null);
  const [coordText, setCoordText] = useState(can.lat != null && can.lng != null ? `${Number(can.lat).toFixed(5)}, ${Number(can.lng).toFixed(5)}` : "");
  const [search, setSearch] = useState(can.address || "");
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const fallbackCenter = company?.yardLat != null && company?.yardLng != null
    ? [Number(company.yardLat), Number(company.yardLng)]
    : DEFAULT_CENTER;

  function pickCoords(nextLat, nextLng) {
    setLat(nextLat);
    setLng(nextLng);
    setCoordText(`${Number(nextLat).toFixed(5)}, ${Number(nextLng).toFixed(5)}`);
    setError("");
  }

  async function runSearch(e) {
    e?.preventDefault();
    const q = search.trim();
    if (q.length < 3) return;
    setSearching(true);
    setError("");
    try {
      const d = await api(`/api/geocode/search?q=${encodeURIComponent(q)}`);
      setResults(d.results || []);
      if (!d.results?.length) setError("No address match found — tap the map or type coordinates below.");
    } catch {
      setResults([]);
      setError("Address lookup failed — tap the map or type coordinates below.");
    } finally {
      setSearching(false);
    }
  }

  async function save(e) {
    e.preventDefault();
    setError("");
    let finalLat = lat;
    let finalLng = lng;
    if (coordText.trim()) {
      const parts = coordText.split(/[,\s]+/).filter(Boolean).map(Number);
      if (parts.length !== 2 || parts.some((n) => !Number.isFinite(n))) {
        return setError("Type latitude, longitude (e.g. 47.16320, -122.02680) or tap the map.");
      }
      finalLat = parts[0];
      finalLng = parts[1];
    }
    if (finalLat == null || finalLng == null) {
      return setError("Tap the map, search an address, or enter coordinates.");
    }
    setBusy(true);
    try {
      const res = await api(`/api/dumpsters/${can.id}/pin`, { method: "POST", body: { lat: finalLat, lng: finalLng } });
      onSaved?.(res, `Pin for can ${can.number} saved.`);
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="sheet-back" onMouseDown={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={`Fix pin for can ${can.number}`} onMouseDown={(e) => e.stopPropagation()}>
        <div className="sheet-handle" aria-hidden="true" />
        <div className="sheet-head">
          <div>
            <h2>Fix pin · Can <span className="can-no">{can.number}</span></h2>
            <p className="muted">{can.address || "No address set"}</p>
          </div>
          <button className="btn secondary tiny" type="button" onClick={onClose}>Close</button>
        </div>

        <div className="loc-now" style={{ marginBottom: 10 }}>
          {lat != null && lng != null
            ? <span className="chip">Pin: {Number(lat).toFixed(5)}, {Number(lng).toFixed(5)}</span>
            : <span className="chip fac-no-chip">No pin</span>}
          <span className="muted">Tap anywhere on the map to place the pin</span>
        </div>

        <MiniPinMap lat={lat} lng={lng} fallbackCenter={fallbackCenter} onPick={pickCoords} />

        <div className="loc-block" style={{ marginTop: 12 }}>
          <div className="pin-search-row">
            <input
              className="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); runSearch(); } }}
              placeholder="Search address to jump map"
            />
            <button className="btn tiny secondary" type="button" disabled={searching} onClick={runSearch}>
              {searching ? "Finding…" : "Find"}
            </button>
          </div>
          {results.length ? (
            <div className="loc-results" style={{ marginTop: 8 }}>
              {results.map((r) => (
                <button
                  key={`${r.lat},${r.lng}`}
                  type="button"
                  className="loc-result"
                  onClick={() => { pickCoords(r.lat, r.lng); setResults([]); }}
                >
                  {r.label}
                </button>
              ))}
            </div>
          ) : null}
        </div>

        <form onSubmit={save} className="pin-coords" style={{ marginTop: 12 }}>
          <label className="field">Coordinates (lat, lng)
            <input
              value={coordText}
              onChange={(e) => {
                setCoordText(e.target.value);
                const parts = e.target.value.split(/[,\s]+/).filter(Boolean).map(Number);
                if (parts.length === 2 && parts.every((n) => Number.isFinite(n))) {
                  setLat(parts[0]);
                  setLng(parts[1]);
                }
              }}
              placeholder="47.16320, -122.02680"
            />
          </label>
          {error ? <p className="error">{error}</p> : null}
          <button className="btn block loc-save" type="submit" disabled={busy}>
            {busy ? "Saving pin…" : "Save pin"}
          </button>
        </form>
      </div>
    </div>
  );
}
