import { useEffect, useMemo, useState } from "react";
import { api } from "../api.js";
import { formatStamp, sitLabel, statusLabel } from "../model.js";
import { MiniPinMap } from "./PinSheet.jsx";

function todayKey(tz = "America/Los_Angeles") {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

// Phone-friendly bottom sheet: record where a can really is, without a job.
export default function LocationSheet({ can, facilities = [], customers = [], yards = [], company = {}, send, onClose, onSaved }) {
  const [mode, setMode] = useState(""); // gps | address | yard | facility
  const [gps, setGps] = useState(null); // { lat, lng, address, busy, error }
  const [query, setQuery] = useState("");
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [picked, setPicked] = useState(null); // { address, lat, lng }
  const [searchedOnce, setSearchedOnce] = useState(false);
  const [showPinMap, setShowPinMap] = useState(false);
  const [manualPin, setManualPin] = useState(null); // { lat, lng }
  const [coordInput, setCoordInput] = useState("");
  const [facilityId, setFacilityId] = useState("");
  const activeYards = yards.filter((y) => y.active !== false);
  // One yard: it is picked automatically. Several: start on the can's own yard, else the default.
  const [yardId, setYardId] = useState(
    (activeYards.find((y) => y.id === can.yardId) || activeYards.find((y) => y.isDefault) || activeYards[0])?.id || "",
  );
  const [customerId, setCustomerId] = useState(can.customerId || "");
  const [customerText, setCustomerText] = useState(can.customerName || "");
  const [note, setNote] = useState("");
  const [countChoice, setCountChoice] = useState("today"); // today | other | keep
  const tz = company?.tz || "America/Los_Angeles";
  const [dropDate, setDropDate] = useState(todayKey(tz));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState(null);

  const activeFacilities = facilities.filter((f) => f.active !== false);
  const site = mode === "gps" || mode === "address";

  // Would this be a new customer site (so we ask about days-on-site)?
  const targetAddress = mode === "gps" ? (gps?.address || "") : mode === "address" ? (picked?.address || query.trim()) : "";
  const alreadyHere = can.status === "on_site" && targetAddress && targetAddress.trim().toLowerCase() === String(can.address || "").trim().toLowerCase();
  const showCountQuestion = site && !alreadyHere;
  const keepAvailable = can.status === "on_site" && !!can.droppedAt;

  useEffect(() => {
    if (mode !== "address" || query.trim().length < 4) { setResults([]); setSearchedOnce(false); return undefined; }
    if (picked && picked.address === query) return undefined;
    const id = setTimeout(async () => {
      setSearching(true);
      try {
        const d = await api(`/api/geocode/search?q=${encodeURIComponent(query.trim())}`);
        setResults(d.results || []);
        setSearchedOnce(true);
      } catch {
        setResults([]);
      } finally {
        setSearching(false);
      }
    }, 700);
    return () => clearTimeout(id);
  }, [query, mode, picked]);

  function useGps() {
    setMode("gps");
    setError("");
    if (!navigator.geolocation) { setGps({ error: "This phone can't share its location. Type the address instead." }); return; }
    setGps({ busy: true });
    navigator.geolocation.getCurrentPosition(async (pos) => {
      const lat = pos.coords.latitude;
      const lng = pos.coords.longitude;
      setGps({ lat, lng, busy: false, looking: true });
      try {
        const d = await api(`/api/geocode/reverse?lat=${lat}&lng=${lng}`);
        setGps({ lat, lng, address: d.address || "", busy: false });
      } catch {
        setGps({ lat, lng, address: "", busy: false });
      }
    }, (err) => {
      setGps({ busy: false, error: err.code === 1 ? "Location permission was denied. Type the address instead." : "Couldn't get your location. Type the address instead." });
    }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 });
  }

  async function save() {
    setError("");
    const body = { note: note.trim() };
    if (mode === "yard") {
      body.placeKind = "yard";
      if (yardId) body.yardId = yardId;
      else if (activeYards.length) return setError("Pick the yard.");
    }
    else if (mode === "facility") {
      if (!facilityId) return setError("Pick the dump facility.");
      body.placeKind = "facility";
      body.facilityId = facilityId;
    } else if (mode === "gps") {
      if (!gps || gps.lat == null) return setError(gps?.error || "Waiting for your location…");
      body.placeKind = "site";
      body.lat = gps.lat;
      body.lng = gps.lng;
      if (gps.address) body.address = gps.address;
    } else if (mode === "address") {
      const address = (picked?.address || query).trim();
      if (!address) return setError("Type or pick an address.");
      body.placeKind = "site";
      body.address = address;
      if (manualPin) { body.lat = manualPin.lat; body.lng = manualPin.lng; }
      else if (picked) { body.lat = picked.lat; body.lng = picked.lng; }
    } else {
      return setError("Choose where this can is.");
    }
    if (site) {
      if (customerId) body.customerId = customerId;
      else if (customerText.trim()) body.customerName = customerText.trim();
      if (showCountQuestion) {
        if (countChoice === "keep") body.startCount = false;
        else {
          body.startCount = true;
          if (countChoice === "other") body.dropDate = dropDate;
        }
      } else if (alreadyHere) {
        body.startCount = false;
      }
    }
    setBusy(true);
    try {
      const result = await send(can.id, body);
      onSaved?.(result);
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function loadHistory() {
    try {
      const d = await api(`/api/dumpsters/${can.id}/location-history`);
      setHistory(d.history || []);
    } catch {
      setHistory([]);
    }
  }

  const customerOptions = useMemo(() => customers.slice().sort((a, b) => a.name.localeCompare(b.name)), [customers]);

  return (
    <div className="sheet-back" onMouseDown={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={`Update location for can ${can.number}`} onMouseDown={(e) => e.stopPropagation()}>
        <div className="sheet-handle" aria-hidden="true" />
        <div className="sheet-head">
          <div>
            <h2>Update location</h2>
            <p className="muted">Can <span className="can-no">{can.number}</span> · {can.sizeLabel}</p>
          </div>
          <button className="btn secondary tiny" type="button" onClick={onClose}>Close</button>
        </div>
        <div className="loc-now">
          <span className="chip">{statusLabel(can.status)}{can.yardName && ["in_yard", "needs_repair"].includes(can.status) && activeYards.length > 1 ? ` · ${can.yardName}` : ""}</span>
          {can.lat == null || can.lng == null ? <span className="chip fac-no-chip">No pin</span> : null}
          <span>{can.customerName ? `${can.customerName} · ` : ""}{can.address}</span>
          <span className="muted">{sitLabel(can)}</span>
        </div>

        <p className="loc-label">Where is it now?</p>
        <div className="loc-choices">
          <button type="button" className="loc-choice" aria-pressed={mode === "gps"} onClick={useGps}>
            <strong>Use my current location</strong><span>Phone GPS</span>
          </button>
          <button type="button" className="loc-choice" aria-pressed={mode === "address"} onClick={() => { setMode("address"); setError(""); }}>
            <strong>Type or search an address</strong><span>Customer site or other spot</span>
          </button>
          <button type="button" className="loc-choice" aria-pressed={mode === "yard"} onClick={() => { setMode("yard"); setError(""); }}>
            <strong>{activeYards.length > 1 ? "Yard" : activeYards[0]?.name || "Yard"}</strong><span>{activeYards.length > 1 ? `${activeYards.length} yards` : activeYards[0]?.address || company.yardAddress || "Our yard"}</span>
          </button>
          <button type="button" className="loc-choice" aria-pressed={mode === "facility"} onClick={() => { setMode("facility"); setError(""); }}>
            <strong>Dump facility</strong><span>Pick from the list</span>
          </button>
        </div>

        {mode === "gps" ? (
          <div className="loc-block">
            {gps?.busy ? <p className="muted">Getting your location…</p> : null}
            {gps?.error ? <p className="error">{gps.error}</p> : null}
            {gps && gps.lat != null ? (
              <>
                <p className="muted">GPS {gps.lat.toFixed(5)}, {gps.lng.toFixed(5)}{gps.looking ? " · looking up the address…" : ""}</p>
                <label className="field">Address
                  <input value={gps.address || ""} placeholder="Address (optional)" onChange={(e) => setGps((g) => ({ ...g, address: e.target.value }))} />
                </label>
              </>
            ) : null}
          </div>
        ) : null}

        {mode === "address" ? (
          <div className="loc-block">
            <label className="field">Address
              <input value={query} autoComplete="off" placeholder="Start typing an address" onChange={(e) => { setQuery(e.target.value); setPicked(null); setSearchedOnce(false); }} />
            </label>
            {searching ? <p className="muted">Searching…</p> : null}
            {results.length ? (
              <div className="loc-results">
                {results.map((r) => (
                  <button key={`${r.lat},${r.lng}`} type="button" className="loc-result" onClick={() => { setPicked({ address: r.label, lat: r.lat, lng: r.lng }); setManualPin(null); setCoordInput(`${r.lat.toFixed(5)}, ${r.lng.toFixed(5)}`); setQuery(r.label); setResults([]); }}>{r.label}</button>
                ))}
              </div>
            ) : null}
            {!searching && searchedOnce && !results.length && !picked && !manualPin ? (
              <p className="muted" style={{ marginTop: 6 }}>No address match found — you can still save, or tap <strong>Fix pin</strong> below to drop the pin on the map.</p>
            ) : null}
            <div className="row-actions" style={{ marginTop: 8, alignItems: "center" }}>
              <button
                type="button"
                className="btn tiny secondary"
                onClick={() => setShowPinMap((v) => !v)}
              >
                {showPinMap ? "Hide pin map" : "Fix pin"}
              </button>
              {manualPin || picked ? (
                <span className="chip">Pin: {Number((manualPin || picked).lat).toFixed(5)}, {Number((manualPin || picked).lng).toFixed(5)}</span>
              ) : (
                <span className="muted" style={{ fontSize: 13 }}>No pin picked yet (auto-lookup runs on save)</span>
              )}
            </div>
            {showPinMap ? (
              <div style={{ marginTop: 8 }}>
                <MiniPinMap
                  lat={(manualPin || picked)?.lat ?? can.lat}
                  lng={(manualPin || picked)?.lng ?? can.lng}
                  fallbackCenter={company?.yardLat != null && company?.yardLng != null ? [Number(company.yardLat), Number(company.yardLng)] : undefined}
                  onPick={(nextLat, nextLng) => {
                    setManualPin({ lat: nextLat, lng: nextLng });
                    setCoordInput(`${nextLat.toFixed(5)}, ${nextLng.toFixed(5)}`);
                  }}
                  height={200}
                />
                <label className="field" style={{ marginTop: 8 }}>Or type coordinates (lat, lng)
                  <input
                    value={coordInput}
                    placeholder="47.16320, -122.02680"
                    onChange={(e) => {
                      setCoordInput(e.target.value);
                      const parts = e.target.value.split(/[,\s]+/).filter(Boolean).map(Number);
                      if (parts.length === 2 && parts.every((n) => Number.isFinite(n))) {
                        setManualPin({ lat: parts[0], lng: parts[1] });
                      } else if (!e.target.value.trim()) {
                        setManualPin(null);
                      }
                    }}
                  />
                </label>
              </div>
            ) : null}
          </div>
        ) : null}

        {mode === "yard" && activeYards.length > 1 ? (
          <div className="loc-block">
            <p className="loc-label" style={{ marginTop: 0 }}>Which yard?</p>
            <div className="yard-picks" role="radiogroup" aria-label="Yard">
              {activeYards.map((y) => (
                <button key={y.id} type="button" role="radio" aria-checked={yardId === y.id} className="yard-pick" aria-pressed={yardId === y.id} onClick={() => setYardId(y.id)}>
                  <strong>{y.name}{y.isDefault ? " · default" : ""}</strong>
                  <span>{y.address}</span>
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {mode === "facility" ? (
          <div className="loc-block">
            <label className="field">Dump facility
              <select value={facilityId} onChange={(e) => setFacilityId(e.target.value)}>
                <option value="">Pick a facility</option>
                {activeFacilities.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
              </select>
            </label>
          </div>
        ) : null}

        {site ? (
          <div className="loc-block">
            <label className="field">Customer <small>(optional)</small>
              <select value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
                <option value="">No linked customer</option>
                {customerOptions.map((c) => <option key={c.id} value={c.id}>{c.name}{c.company ? ` · ${c.company}` : ""}</option>)}
              </select>
            </label>
            {!customerId ? (
              <label className="field">Or type a customer name <small>(optional)</small>
                <input value={customerText} onChange={(e) => setCustomerText(e.target.value)} />
              </label>
            ) : null}
          </div>
        ) : null}

        {showCountQuestion ? (
          <fieldset className="loc-block loc-count">
            <legend>Start days-on-site count today?</legend>
            <label className="loc-radio"><input type="radio" name="count" checked={countChoice === "today"} onChange={() => setCountChoice("today")} /> Yes, start today</label>
            <label className="loc-radio"><input type="radio" name="count" checked={countChoice === "other"} onChange={() => setCountChoice("other")} /> No, it was dropped on another day</label>
            {countChoice === "other" ? <input type="date" className="search" value={dropDate} max={todayKey(tz)} onChange={(e) => setDropDate(e.target.value)} /> : null}
            {keepAvailable ? <label className="loc-radio"><input type="radio" name="count" checked={countChoice === "keep"} onChange={() => setCountChoice("keep")} /> Keep the current count</label> : null}
          </fieldset>
        ) : null}
        {site && alreadyHere ? <p className="muted loc-block">It's already on site here, so the days-on-site count stays as it is.</p> : null}
        {mode === "yard" || mode === "facility" ? <p className="muted loc-block">Moving it {mode === "yard" ? (activeYards.length > 1 ? `to ${activeYards.find((y) => y.id === yardId)?.name || "the yard"}` : "to the yard") : "to a dump facility"} clears the on-site status and the days-on-site count.</p> : null}

        <label className="field loc-block">Note <small>(optional)</small>
          <textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="Anything the office should know" />
        </label>

        {error ? <p className="error">{error}</p> : null}
        <button className="btn block loc-save" type="button" disabled={busy || !mode} onClick={save}>{busy ? "Saving…" : "Save location"}</button>

        <details className="loc-history" onToggle={(e) => { if (e.target.open && history === null) loadHistory(); }}>
          <summary>Location history</summary>
          <LocationHistory items={history} />
        </details>
      </div>
    </div>
  );
}

export function LocationHistory({ items }) {
  if (items === null) return <p className="muted">Loading history…</p>;
  if (!items.length) return <p className="muted">No location updates yet.</p>;
  return (
    <ol className="loc-history-list">
      {items.map((h) => (
        <li key={h.id}>
          <strong>{h.placeKind === "yard" ? (h.yardName || "Yard") : h.placeKind === "facility" ? (h.facilityName || "Dump facility") : (h.customerName || "Customer site")}</strong>
          <div>{h.address}</div>
          <div className="muted">{formatStamp(h.changedAt)} · by {h.changedByName || "unknown"}{h.changedByRole === "driver" ? " (driver)" : ""}</div>
          {h.prevAddress && h.prevAddress !== h.address ? <div className="muted">Was: {h.prevAddress}</div> : null}
          {h.note ? <div>Note: {h.note}</div> : null}
        </li>
      ))}
    </ol>
  );
}
