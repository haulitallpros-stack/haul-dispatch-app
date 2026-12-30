import { useEffect, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { BUCKLEY_CITY_CENTER, hasPlacementPin } from "../placement.js";

const DEFAULT_CONFIG = {
  tileUrl: "https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}",
  attribution: "Map services and data available from U.S. Geological Survey, National Geospatial Program. Imagery: USDA NAIP.",
  maxNativeZoom: 16,
  maxZoom: 19,
  fallbackTileUrl: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
  fallbackAttribution: "&copy; OpenStreetMap",
};

let cachedConfig = null;
async function loadMapConfig() {
  if (cachedConfig) return cachedConfig;
  try {
    const res = await fetch("/api/public/map-config");
    if (res.ok) cachedConfig = { ...DEFAULT_CONFIG, ...(await res.json()) };
  } catch { /* offline: use the built-in USGS source */ }
  return cachedConfig || DEFAULT_CONFIG;
}

function pinIcon() {
  return L.divIcon({
    className: "placement-pin-icon",
    html: "<span></span>",
    iconSize: [22, 22],
    iconAnchor: [11, 11],
  });
}

export default function PlacementMap({
  lat,
  lng,
  centerLat,
  centerLng,
  fallbackCenter = BUCKLEY_CITY_CENTER,
  editable = false,
  height = 220,
  onPick,
  label = "Placement map",
  zoomControl = true,
}) {
  const el = useRef(null);
  const mapRef = useRef(null);
  const markerRef = useRef(null);
  const tilesRef = useRef(null);
  const onPickRef = useRef(onPick);
  onPickRef.current = onPick;
  const [status, setStatus] = useState("");
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!el.current || mapRef.current) return undefined;
    let cancelled = false;
    const start = hasPlacementPin(lat, lng)
      ? [Number(lat), Number(lng)]
      : hasPlacementPin(centerLat, centerLng)
        ? [Number(centerLat), Number(centerLng)]
        : fallbackCenter;
    const zoom = hasPlacementPin(lat, lng) || hasPlacementPin(centerLat, centerLng) ? 17 : 11;
    const map = L.map(el.current, { zoomControl, attributionControl: true }).setView(start, zoom);
    mapRef.current = map;
    if (editable) {
      map.on("click", (e) => {
        onPickRef.current?.(Number(e.latlng.lat.toFixed(6)), Number(e.latlng.lng.toFixed(6)));
      });
    }
    const t = setTimeout(() => map.invalidateSize(), 140);

    loadMapConfig().then((cfg) => {
      if (cancelled || mapRef.current !== map) return;
      const satellite = L.tileLayer(cfg.tileUrl, {
        attribution: cfg.attribution,
        maxNativeZoom: cfg.maxNativeZoom,
        maxZoom: cfg.maxZoom,
      });
      let failed = 0;
      satellite.on("tileerror", () => {
        failed += 1;
        if (failed >= 3 && tilesRef.current === satellite) {
          map.removeLayer(satellite);
          const fallback = L.tileLayer(cfg.fallbackTileUrl, {
            attribution: cfg.fallbackAttribution,
            maxZoom: 19,
          }).addTo(map);
          tilesRef.current = fallback;
          setStatus("Satellite imagery didn't load. Street map is shown instead.");
        }
      });
      satellite.addTo(map);
      tilesRef.current = satellite;
      setReady(true);
      if (!navigator.onLine) setStatus("No signal. The placement note is still here.");
    });

    const onOff = () => setStatus("No signal. The placement note is still here.");
    const onOn = () => setStatus((cur) => (cur.startsWith("No signal") ? "" : cur));
    window.addEventListener("offline", onOff);
    window.addEventListener("online", onOn);

    return () => {
      cancelled = true;
      clearTimeout(t);
      window.removeEventListener("offline", onOff);
      window.removeEventListener("online", onOn);
      map.remove();
      mapRef.current = null;
      markerRef.current = null;
      tilesRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (hasPlacementPin(lat, lng)) {
      const pos = [Number(lat), Number(lng)];
      if (!markerRef.current) {
        const marker = L.marker(pos, { draggable: editable, icon: pinIcon(), keyboard: editable, title: "Can placement" }).addTo(map);
        if (editable) {
          marker.on("dragend", () => {
            const p = marker.getLatLng();
            onPickRef.current?.(Number(p.lat.toFixed(6)), Number(p.lng.toFixed(6)));
          });
        }
        markerRef.current = marker;
      } else {
        markerRef.current.setLatLng(pos);
      }
      map.panTo(pos);
    } else {
      if (markerRef.current) {
        markerRef.current.remove();
        markerRef.current = null;
      }
      if (hasPlacementPin(centerLat, centerLng)) map.setView([Number(centerLat), Number(centerLng)], Math.max(map.getZoom(), 17));
      else map.setView(fallbackCenter, 12);
    }
  }, [lat, lng, centerLat, centerLng, editable, ready]);

  return (
    <div className="placement-map-wrap">
      <div ref={el} className="placement-map" style={{ height }} role="application" aria-label={label} />
      {status ? <p className="placement-map-status" role="status">{status}</p> : null}
      <p className="muted placement-age">Picture may be several years old.</p>
    </div>
  );
}
