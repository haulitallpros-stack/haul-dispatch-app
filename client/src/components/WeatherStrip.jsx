import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api.js";

const ICONS = {
  clear: "☀️", "mostly-clear": "🌤️", "partly-cloudy": "⛅", cloudy: "☁️", fog: "🌫️", drizzle: "🌦️",
  rain: "🌧️", showers: "🌦️", snow: "🌨️", thunder: "⛈️",
};

function phoneLocation() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
      () => resolve(null),
      { maximumAge: 600000, timeout: 6000 },
    );
  });
}

// Compact local weather for the driver. Starts with the yard area so there's no blank wait, then switches to the
// phone's location once GPS answers. Fails silently (offline / unavailable) without error banners.
export default function WeatherStrip({ fallback }) {
  const [weather, setWeather] = useState(null);
  const [source, setSource] = useState("yard"); // "yard" | "gps"
  const [busy, setBusy] = useState(false);
  const gps = useRef(null);
  const seq = useRef(0);

  const load = useCallback(async (lat, lng, src) => {
    if (lat == null || lng == null) return;
    const mine = ++seq.current;
    setBusy(true);
    try {
      const w = await api(`/api/weather?lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}`);
      if (mine === seq.current) { setWeather(w); setSource(src); }
    } catch {
      // Keep whatever was shown; hide quietly if nothing loaded yet.
    } finally {
      if (mine === seq.current) setBusy(false);
    }
  }, []);

  const refresh = useCallback(async () => {
    const here = await phoneLocation();
    if (here) { gps.current = here; await load(here.lat, here.lng, "gps"); }
    else if (gps.current) await load(gps.current.lat, gps.current.lng, "gps");
    else if (fallback) await load(fallback.lat, fallback.lng, "yard");
  }, [fallback?.lat, fallback?.lng, load]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let alive = true;
    if (fallback) load(fallback.lat, fallback.lng, "yard");
    phoneLocation().then((here) => {
      if (!alive || !here) return;
      gps.current = here;
      load(here.lat, here.lng, "gps");
    });
    return () => { alive = false; };
  }, [fallback?.lat, fallback?.lng, load]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!weather) return null;
  const details = [];
  if (weather.highF != null && weather.lowF != null) details.push(`H ${weather.highF}° / L ${weather.lowF}°`);
  if (weather.windMph != null && weather.windMph >= 10) details.push(`Wind ${weather.windMph} mph`);
  if (weather.precipChance != null && weather.precipChance >= 20) details.push(`${weather.precipChance}% precip`);
  return (
    <section className="weather-strip" aria-label="Local weather">
      <span className="weather-icon" aria-hidden="true">{ICONS[weather.icon] || "☁️"}</span>
      <span className="weather-temp">{weather.tempF}°F</span>
      <span className="weather-text">
        <span className="weather-cond">{weather.condition}</span>
        {details.length ? <span className="weather-details">{details.map((d, i) => <span key={d} className="weather-chunk">{i ? " · " : ""}{d}</span>)}</span> : null}
        <span className="weather-where">{source === "gps" ? "Your location" : "Yard area"}</span>
      </span>
      <button type="button" className="weather-refresh" onClick={refresh} disabled={busy} aria-label="Refresh weather" title="Refresh weather">↻</button>
    </section>
  );
}
