// Satellite tiles for the placement pin. Default is USGS The National Map imagery:
// public domain, no API key, commercial use allowed. Override with env vars if the
// owner later chooses a different permitted source. Never commit a paid key.

const USGS_IMAGERY = "https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}";
const USGS_ATTR = "Map services and data available from U.S. Geological Survey, National Geospatial Program. Imagery: USDA NAIP.";

export function satelliteMapConfig() {
  const tileUrl = String(process.env.SATELLITE_TILE_URL || USGS_IMAGERY).trim() || USGS_IMAGERY;
  const attribution = String(process.env.SATELLITE_TILE_ATTRIBUTION || USGS_ATTR).trim() || USGS_ATTR;
  const maxNativeZoom = Number(process.env.SATELLITE_MAX_NATIVE_ZOOM || 16);
  const maxZoom = Number(process.env.SATELLITE_MAX_ZOOM || 19);
  return {
    tileUrl,
    attribution,
    maxNativeZoom: Number.isFinite(maxNativeZoom) ? maxNativeZoom : 16,
    maxZoom: Number.isFinite(maxZoom) ? maxZoom : 19,
    fallbackTileUrl: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
    fallbackAttribution: "&copy; OpenStreetMap",
    fallbackCenter: [47.1632, -122.0268],
    fallbackLabel: "Buckley, WA",
    imageryNote: "Picture may be several years old.",
    closeUpSource: "usgs",
    closeUpSkippedReason: "Washington statewide NAIP 2017 is listed under a custom license and for viewing only, which does not clearly allow this commercial dispatch use.",
  };
}
