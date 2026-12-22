// Local weather for the Driver app, from Open-Meteo (free, no API key). Cached in memory per ~1 km cell for 15 minutes.
// WEATHER_MOCK_JSON (Open-Meteo shaped JSON) or WEATHER_DISABLED=1 keep tests and sample screenshots offline.
import { httpError } from "./util.js";

const TTL_MS = 15 * 60 * 1000;
const cache = new Map();

const WMO = [
  [[0], "Clear", "clear"],
  [[1], "Mostly clear", "mostly-clear"],
  [[2], "Partly cloudy", "partly-cloudy"],
  [[3], "Overcast", "cloudy"],
  [[45, 48], "Fog", "fog"],
  [[51, 53, 55], "Drizzle", "drizzle"],
  [[56, 57], "Freezing drizzle", "drizzle"],
  [[61], "Light rain", "rain"],
  [[63], "Rain", "rain"],
  [[65], "Heavy rain", "rain"],
  [[66, 67], "Freezing rain", "rain"],
  [[71], "Light snow", "snow"],
  [[73], "Snow", "snow"],
  [[75, 77], "Heavy snow", "snow"],
  [[80, 81], "Showers", "showers"],
  [[82], "Heavy showers", "showers"],
  [[85, 86], "Snow showers", "snow"],
  [[95], "Thunderstorm", "thunder"],
  [[96, 99], "Thunderstorm with hail", "thunder"],
];

export function describeWeatherCode(code) {
  const n = Number(code);
  for (const [codes, condition, icon] of WMO) if (codes.includes(n)) return { condition, icon };
  return { condition: "Unknown", icon: "cloudy" };
}

function coord(value, max, label) {
  if (value === undefined || value === null || String(value).trim() === "") throw httpError(400, `${label} is required.`);
  const n = Number(value);
  if (!Number.isFinite(n) || n < -max || n > max) throw httpError(400, `${label} is not valid.`);
  return n;
}

const round1 = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));

function shape(data, cached) {
  const cur = data?.current || {};
  const daily = data?.daily || {};
  const { condition, icon } = describeWeatherCode(cur.weather_code);
  return {
    tempF: round1(cur.temperature_2m),
    feelsLikeF: round1(cur.apparent_temperature),
    condition,
    icon,
    highF: round1(daily.temperature_2m_max?.[0]),
    lowF: round1(daily.temperature_2m_min?.[0]),
    windMph: round1(cur.wind_speed_10m),
    precipChance: round1(daily.precipitation_probability_max?.[0]),
    updatedAt: new Date().toISOString(),
    cached,
  };
}

export async function getWeather(query = {}) {
  const lat = coord(query.lat, 90, "Latitude");
  const lng = coord(query.lng, 180, "Longitude");
  const key = `${lat.toFixed(2)},${lng.toFixed(2)}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return { ...hit.value, cached: true };
  let data;
  if (process.env.WEATHER_MOCK_JSON) {
    data = JSON.parse(process.env.WEATHER_MOCK_JSON);
  } else if (process.env.WEATHER_DISABLED === "1") {
    throw httpError(503, "Weather is turned off.");
  } else {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(4)}&longitude=${lng.toFixed(4)}&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=auto&forecast_days=1`;
    let res;
    try {
      res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    } catch {
      throw httpError(502, "Weather is unavailable right now.");
    }
    if (!res.ok) throw httpError(502, "Weather is unavailable right now.");
    data = await res.json();
  }
  const value = shape(data, false);
  if (value.tempF == null) throw httpError(502, "Weather is unavailable right now.");
  cache.set(key, { at: Date.now(), value });
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  return value;
}
