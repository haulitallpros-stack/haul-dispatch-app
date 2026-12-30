import { useEffect, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { byNumber, sitLabel, statusLabel } from "../model.js";
import { useYard } from "../yard.jsx";
import { api } from "../api.js";
import LocationSheet from "../components/LocationSheet.jsx";
import { SiteAgeBar, SiteAgeChip, canPassesSiteAgeFilter } from "../components/SiteAge.jsx";
import { siteAgeDaysLabel, siteAgeLimitsFromSettings, siteAgePinColor } from "../siteAge.js";

const COLORS = { in_yard: "#5a9a59", on_site: "#6f8aa1", at_dump: "#c9a24a", needs_repair: "#b61b00" };

export default function MapPage() {
  const { data, reload } = useYard();
  const el = useRef(null);
  const mapRef = useRef(null);
  const layerRef = useRef(null);
  const fitted = useRef(false);
  const [focus, setFocus] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [ageFilter, setAgeFilter] = useState("all");
  const lastFocusedRef = useRef("");
  const [locating, setLocating] = useState(null);
  const [pinning, setPinning] = useState(null); // can whose pin is being moved by hand
  const [pinNote, setPinNote] = useState("");
  const pinningRef = useRef(null);
  pinningRef.current = pinning;
  // Tap the map while fixing a pin to place it there.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return undefined;
    const onMapClick = async (e) => {
      const can = pinningRef.current;
      if (!can) return;
      try {
        await api(`/api/dumpsters/${can.id}/pin`, { method: "POST", body: { lat: e.latlng.lat, lng: e.latlng.lng } });
        setPinning(null);
        setPinNote(`Pin for can ${can.number} moved.`);
        reload();
      } catch (err) { setPinNote(err.message); }
    };
    map.on("click", onMapClick);
    return () => { map.off("click", onMapClick); };
  }, [Boolean(data)]);
  async function geocodeMissing() {
    setPinNote("Looking up addresses…");
    try {
      const r = await api("/api/map/geocode-missing", { method: "POST", body: {} });
      setPinNote(r.stillMissing ? `Found ${r.filled}. ${r.stillMissing} can${r.stillMissing === 1 ? "" : "s"} still without a location; fix those by hand.` : `Found ${r.filled}. Every can has a location.`);
      reload();
    } catch (err) { setPinNote(err.message); }
  }
  useEffect(() => {
    if (!el.current || mapRef.current || !data) return;
    const map = L.map(el.current);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap",
      maxZoom: 19,
    }).addTo(map);
    map.setView([data.company.yardLat ?? 39.74, data.company.yardLng ?? -104.99], 11);
    mapRef.current = map;
    layerRef.current = L.layerGroup().addTo(map);
    const timer = setTimeout(() => { if (mapRef.current === map) map.invalidateSize(); }, 200);
    return () => { clearTimeout(timer); map.remove(); mapRef.current = null; layerRef.current = null; fitted.current = false; };
  }, [Boolean(data)]);
  useEffect(() => {
    const map = mapRef.current;
    const layer = layerRef.current;
    if (!map || !layer || !data) return;
    layer.clearLayers();
    const yards = (data.yards || []).filter((y) => y.active && y.lat != null && y.lng != null);
    const points = [];
    for (const y of yards) {
      const label = yards.length > 1 ? y.name : "YARD";
      const cans = data.dumpsters.filter((c) => !c.retired && c.yardId === y.id && ["in_yard", "needs_repair"].includes(c.status));
      const marker = L.marker([y.lat, y.lng], {
        icon: L.divIcon({ className: "yard-pin", html: `<span>${escapeHtml(label)}</span>`, iconSize: null, iconAnchor: [0, 0] }),
        zIndexOffset: 500,
      }).bindPopup(`<strong>${escapeHtml(y.name)}</strong>${y.isDefault && yards.length > 1 ? " · default yard" : ""}<br>${escapeHtml(y.address)}<br>${cans.length} can${cans.length === 1 ? "" : "s"} here${cans.length ? `: ${escapeHtml(cans.map((c) => c.number).join(", "))}` : ""}`);
      layer.addLayer(marker);
      points.push([y.lat, y.lng]);
    }
    const limits = siteAgeLimitsFromSettings(data.settings);
    const placed = spread(data.dumpsters.filter((c) => !c.retired && c.lat != null && c.lng != null && (statusFilter === "all" || c.status === statusFilter) && canPassesSiteAgeFilter(c, ageFilter, data.settings)));
    for (const can of placed) {
      const marker = L.circleMarker([can.lat, can.lng], { radius: 9, color: "#231f20", weight: 1, fillColor: siteAgePinColor(can, limits, COLORS), fillOpacity: 0.95 });
      const ageText = siteAgeDaysLabel(can);
      marker.bindPopup(`<strong>${escapeHtml(can.number)}</strong> · ${escapeHtml(can.sizeLabel)}<br>${escapeHtml(statusLabel(can.status))}${can.yardName && ["in_yard", "needs_repair"].includes(can.status) ? ` · ${escapeHtml(can.yardName)}` : ""}<br>${escapeHtml(can.address || "")}${can.status === "on_site" && can.customerName ? `<br>Customer: <strong>${escapeHtml(can.customerName)}</strong>` : ""}${can.status === "on_site" && can.siteLabel ? `<br>Site: ${escapeHtml(can.siteLabel)}` : ""}${can.status === "on_site" ? `<br>Dropped: ${escapeHtml(dropDate(can))}` : ""}${can.pinManual ? "<br><em>Pin placed by hand</em>" : ""}<br>${escapeHtml(sitLabel(can))}${ageText ? `<br>${escapeHtml(ageText)}` : ""}<br><button type="button" class="btn tiny map-loc-btn" data-loc-id="${escapeHtml(can.id)}">Update location</button> <button type="button" class="btn tiny secondary map-loc-btn" data-pin-id="${escapeHtml(can.id)}">Fix pin</button>`);
      marker.on("click", () => { lastFocusedRef.current = can.id; setFocus(can.id); });
      layer.addLayer(marker);
      points.push([can.lat, can.lng]);
      if (can.id === focus && lastFocusedRef.current !== focus) {
        lastFocusedRef.current = focus;
        map.setView([can.lat, can.lng], 14);
        marker.openPopup();
        if (window.innerWidth < 900) el.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }
    if (!fitted.current && points.length) { map.fitBounds(points, { padding: [28, 28], maxZoom: 12 }); fitted.current = true; }
  }, [data, focus, statusFilter, ageFilter]);
  useEffect(() => {
    const node = el.current;
    if (!node) return undefined;
    const onClick = (event) => {
      const pinBtn = event.target.closest?.("[data-pin-id]");
      if (pinBtn) {
        const c = data?.dumpsters.find((x) => x.id === pinBtn.getAttribute("data-pin-id"));
        if (c) { setPinning(c); setPinNote(""); mapRef.current?.closePopup(); }
        return;
      }
      const button = event.target.closest?.("[data-loc-id]");
      if (!button) return;
      const can = data?.dumpsters.find((c) => c.id === button.getAttribute("data-loc-id"));
      if (can) setLocating(can);
    };
    node.addEventListener("click", onClick);
    return () => node.removeEventListener("click", onClick);
  }, [data]);
  if (!data) return <p className="loading">Loading the map…</p>;
  return (
    <div className="map-layout">
      <div className="list" style={{ maxHeight: "70vh", overflow: "auto" }}>
        <h1 style={{ fontFamily: "var(--display)", margin: 0 }}>Where the cans are</h1>
        {(() => { const missing = data.dumpsters.filter((c) => !c.retired && (c.lat == null || c.lng == null)); return missing.length ? <p className="banner">{missing.length} can{missing.length === 1 ? " has" : "s have"} no map location: {missing.map((c) => c.number).join(", ")}.</p> : null; })()}
        {(() => {
          const liveCans = data.dumpsters.filter((c) => !c.retired);
          const onSiteN = liveCans.filter((c) => c.status === "on_site").length;
          const yardN = liveCans.filter((c) => c.status === "in_yard").length;
          return (
            <div className="filters" style={{ margin: "6px 0" }}>
              {[["all", `All (${liveCans.length})`], ["on_site", `On site (${onSiteN})`], ["in_yard", `In yard (${yardN})`]].map(([id, lbl]) => (
                <button key={id} className="btn tiny secondary" type="button" aria-pressed={statusFilter === id} onClick={() => setStatusFilter(id)}>{lbl}</button>
              ))}
            </div>
          );
        })()}
        <SiteAgeBar data={data} filter={ageFilter} onFilter={setAgeFilter} />
        <div className="row-actions"><button className="btn secondary tiny" type="button" onClick={geocodeMissing}>Find missing locations</button></div>
        {pinning ? (
          <div className="panel pin-fix">
            <strong>Fix pin for can {pinning.number}</strong>
            <p className="muted">Tap the map where the can really is, or type coordinates.</p>
            <PinCoords can={pinning} onSaved={(msg) => { setPinning(null); setPinNote(msg); reload(); }} />
            <button className="btn secondary tiny" type="button" onClick={() => setPinning(null)}>Cancel</button>
          </div>
        ) : null}
        {pinNote ? <p className="muted" role="status">{pinNote}</p> : null}
        {data.dumpsters.filter((c) => !c.retired && (statusFilter === "all" || c.status === statusFilter) && canPassesSiteAgeFilter(c, ageFilter, data.settings)).slice().sort(byNumber).map((c) => {
          const unpinned = c.lat == null || c.lng == null;
          return (
            <div key={c.id} className={`map-list-row${unpinned ? " map-row-unpinned" : ""}`}>
              <button className="btn secondary" type="button" onClick={() => { if (unpinned) { setPinning(c); setPinNote(""); } else { lastFocusedRef.current = ""; setFocus(c.id); } }}>
                <span>{c.number} · {statusLabel(c.status)}{c.yardName && c.status === "in_yard" && (data.yards || []).filter((y) => y.active).length > 1 ? ` · ${c.yardName}` : ""}</span>
                <SiteAgeChip can={c} settings={data.settings} />
                {unpinned ? <span className="chip fac-no-chip">No pin</span> : null}
                {unpinned && c.address ? <span className="muted map-row-addr">{c.address}</span> : null}
              </button>
              <div className="map-row-actions">
                <button className="btn secondary tiny" type="button" onClick={() => { setPinning(c); setPinNote(""); }}>Fix pin</button>
                <button className="btn tiny loc-btn" type="button" onClick={() => setLocating(c)}>Update location</button>
              </div>
            </div>
          );
        })}
      </div>
      <div ref={el} className="map-canvas" />
      {locating ? (
        <LocationSheet
          can={data.dumpsters.find((c) => c.id === locating.id) || locating}
          facilities={data.facilities}
          customers={data.customers || []}
          yards={data.yards || []}
          company={data.company}
          send={(id, body) => api(`/api/dumpsters/${id}/location`, { method: "POST", body })}
          onClose={() => { setLocating(null); reload(); }}
        />
      ) : null}
    </div>
  );
}

function dropDate(can) {
  const iso = can.droppedAt || can.locationSince;
  if (!iso) return "not recorded";
  const d = new Date(String(iso).length === 10 ? `${iso}T12:00:00Z` : iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleDateString("en-US", { timeZone: String(iso).length === 10 ? "UTC" : "America/Los_Angeles", month: "short", day: "numeric", year: "numeric" });
}

function PinCoords({ can, onSaved }) {
  const [value, setValue] = useState(can.lat != null ? `${Number(can.lat).toFixed(5)}, ${Number(can.lng).toFixed(5)}` : "");
  const [err, setErr] = useState("");
  async function save(e) {
    e.preventDefault();
    const m = value.split(/[,\s]+/).filter(Boolean).map(Number);
    if (m.length !== 2 || m.some((n) => !Number.isFinite(n))) return setErr("Type latitude, longitude, e.g. 47.16320, -122.02680");
    try {
      await api(`/api/dumpsters/${can.id}/pin`, { method: "POST", body: { lat: m[0], lng: m[1] } });
      onSaved(`Pin for can ${can.number} moved.`);
    } catch (e2) { setErr(e2.message); }
  }
  return (
    <form onSubmit={save} className="pin-coords">
      <label className="field">Coordinates<input value={value} onChange={(e) => setValue(e.target.value)} placeholder="47.16320, -122.02680" /></label>
      {err ? <p className="error">{err}</p> : null}
      <button className="btn tiny" type="submit">Save pin</button>
    </form>
  );
}

function spread(items) {
  const groups = new Map();
  for (const item of items) {
    const key = `${Number(item.lat).toFixed(4)},${Number(item.lng).toFixed(4)}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  const out = [];
  for (const group of groups.values()) {
    group.forEach((item, index) => {
      if (group.length === 1) out.push(item);
      else {
        const angle = (index / group.length) * Math.PI * 2;
        out.push({ ...item, lat: item.lat + Math.sin(angle) * 0.003, lng: item.lng + Math.cos(angle) * 0.0038 });
      }
    });
  }
  return out;
}
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
