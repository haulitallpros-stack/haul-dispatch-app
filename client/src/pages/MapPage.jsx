import { useEffect, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { byNumber, sitLabel, statusLabel } from "../model.js";
import { useYard } from "../yard.jsx";
import { api } from "../api.js";
import LocationSheet from "../components/LocationSheet.jsx";

const COLORS = { in_yard: "#5a9a59", on_site: "#6f8aa1", at_dump: "#c9a24a", needs_repair: "#b61b00" };

export default function MapPage() {
  const { data, reload } = useYard();
  const el = useRef(null);
  const mapRef = useRef(null);
  const layerRef = useRef(null);
  const fitted = useRef(false);
  const [focus, setFocus] = useState("");
  const [locating, setLocating] = useState(null);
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
    const placed = spread(data.dumpsters.filter((c) => !c.retired && c.lat != null && c.lng != null));
    for (const can of placed) {
      const marker = L.circleMarker([can.lat, can.lng], { radius: 9, color: "#231f20", weight: 1, fillColor: COLORS[can.status], fillOpacity: 0.95 });
      marker.bindPopup(`<strong>${escapeHtml(can.number)}</strong> · ${escapeHtml(can.sizeLabel)}<br>${escapeHtml(statusLabel(can.status))}${can.yardName && ["in_yard", "needs_repair"].includes(can.status) ? ` · ${escapeHtml(can.yardName)}` : ""}<br>${escapeHtml(can.address || "")}<br>${escapeHtml(sitLabel(can))}<br><button type="button" class="btn tiny map-loc-btn" data-loc-id="${escapeHtml(can.id)}">Update location</button>`);
      marker.on("click", () => setFocus(can.id));
      layer.addLayer(marker);
      points.push([can.lat, can.lng]);
      if (can.id === focus) {
        map.setView([can.lat, can.lng], 14);
        marker.openPopup();
        if (window.innerWidth < 900) el.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }
    if (!fitted.current && points.length) { map.fitBounds(points, { padding: [28, 28], maxZoom: 12 }); fitted.current = true; }
  }, [data, focus]);
  useEffect(() => {
    const node = el.current;
    if (!node) return undefined;
    const onClick = (event) => {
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
        {data.dumpsters.filter((c) => !c.retired).slice().sort(byNumber).map((c) => (
          <div key={c.id} className="map-list-row">
            <button className="btn secondary" type="button" onClick={() => setFocus(c.id)}>{c.number} · {statusLabel(c.status)}{c.yardName && c.status === "in_yard" && (data.yards || []).filter((y) => y.active).length > 1 ? ` · ${c.yardName}` : ""}</button>
            <button className="btn loc-btn" type="button" onClick={() => setLocating(c)}>Update location</button>
          </div>
        ))}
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
