// Pure JS cheapest-dump comparison engine. No React or Node imports so it runs offline on the phone and in Node tests.
import { TICKET_TYPES } from "./driverFlow.js";

export const ROAD_FACTOR = 1.25;
export const DEFAULT_ROAD_MPH = 35;
export const WEIGHT_CHOICES = [1, 2, 3, 4, 5];

export function milesBetween(a, b) {
  const R = 3958.8;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

const hasCoords = (p) => p != null && p.lat != null && p.lng != null && p.lat !== "" && p.lng !== "" && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng));

export function driveMinutes(a, b, avgMph = DEFAULT_ROAD_MPH) {
  const mph = Number(avgMph) > 0 ? Number(avgMph) : DEFAULT_ROAD_MPH;
  return (milesBetween(a, b) * ROAD_FACTOR / mph) * 60;
}

export function defaultEstimatedTons({ sizeYards, materialId = "", tonnageAverages = {} } = {}) {
  const yards = Number(sizeYards) || 0;
  if (yards && materialId && Number(tonnageAverages?.[`${materialId}:${yards}`]) > 0) {
    return Math.round(Number(tonnageAverages[`${materialId}:${yards}`]) * 10) / 10;
  }
  if (yards && Number(tonnageAverages?.[`:${yards}`]) > 0) {
    return Math.round(Number(tonnageAverages[`:${yards}`]) * 10) / 10;
  }
  if (yards > 0 && yards <= 15) return 2;
  if (yards > 15 && yards <= 22) return 2.5;
  if (yards > 22) return 3.5;
  return 2.5;
}

export function resolveFacilityRate(facility, materialId = "") {
  const mat = materialId ? facility?.materialRates?.[materialId] : null;
  if (mat?.notAccepted) return { accepted: false, ratePerTon: null, minFee: 0, rateSource: null };
  if (mat && mat.ratePerTon != null && Number.isFinite(Number(mat.ratePerTon))) {
    const minFee = mat.minFee != null ? Number(mat.minFee) : (facility.defaultMinFee != null ? Number(facility.defaultMinFee) : 0);
    return { accepted: true, ratePerTon: Number(mat.ratePerTon), minFee, rateSource: "material" };
  }
  if (facility?.defaultRatePerTon != null && Number.isFinite(Number(facility.defaultRatePerTon))) {
    const minFee = (mat && mat.minFee != null) ? Number(mat.minFee) : (facility.defaultMinFee != null ? Number(facility.defaultMinFee) : 0);
    return { accepted: true, ratePerTon: Number(facility.defaultRatePerTon), minFee, rateSource: "default" };
  }
  return { accepted: true, ratePerTon: null, minFee: 0, rateSource: null };
}

function findNextStop(job, jobs = []) {
  const open = jobs.filter((j) => j.status !== "done" && j.status !== "cancelled");
  const idx = open.findIndex((j) => j.id === job.id);
  const after = idx >= 0 ? open.slice(idx + 1) : open.filter((j) => j.id !== job.id);
  return after.find((j) => hasCoords(j)) || null;
}

function findReturnYard(job, yards = [], settings = {}) {
  if (job?.effectiveReturnYardName) {
    const named = yards.find((y) => y.name === job.effectiveReturnYardName && hasCoords(y));
    if (named) return named;
  }
  const def = yards.find((y) => y.isDefault && hasCoords(y)) || yards.find((y) => hasCoords(y));
  if (def) return def;
  if (hasCoords(settings?.routeStart)) return settings.routeStart;
  return null;
}

export function suggestDump({ job, jobs = [], facilities = [], yards = [], settings = {}, materialId = "", estTons = null, tonnageAverages = {}, liveLegs = null } = {}) {
  if (!job || !TICKET_TYPES.has(job.jobType) || job.facilityId) return null;
  if (!hasCoords(job)) return null;

  const activeMat = materialId || job.materialId || "";
  const tons = Number(estTons) > 0 ? Number(estTons) : defaultEstimatedTons({ sizeYards: job.sizeYards, materialId: activeMat, tonnageAverages });
  const hourlyRate = Number(settings?.drivingCostPerHour) > 0 ? Number(settings.drivingCostPerHour) : null;
  const avgMph = Number(settings?.avgRoadMph) > 0 ? Number(settings.avgRoadMph) : DEFAULT_ROAD_MPH;

  let legTarget = null;
  let legLabel = "to dump";
  if (job.jobType === "pickup_return") {
    legTarget = job;
    legLabel = "round trip";
  } else {
    const nextStop = findNextStop(job, jobs);
    if (nextStop) {
      legTarget = nextStop;
      legLabel = "via dump to next stop";
    } else {
      const yard = findReturnYard(job, yards, settings);
      if (yard) {
        legTarget = yard;
        legLabel = "via dump to yard";
      }
    }
  }

  const eligible = [];
  for (const facility of facilities) {
    if (facility.active === false || !hasCoords(facility)) continue;
    const rate = resolveFacilityRate(facility, activeMat);
    if (!rate.accepted) continue;
    const leg1Miles = milesBetween(job, facility) * ROAD_FACTOR;
    const leg2Miles = legTarget ? milesBetween(facility, legTarget) * ROAD_FACTOR : 0;
    const roadMiles = leg1Miles + leg2Miles;
    let mins = (roadMiles / avgMph) * 60;
    let miles = roadMiles;
    let driveSource = "offline";
    const live = liveLegs?.legs?.[facility.id];
    if (live && Number(live.minutes) >= 0 && Number.isFinite(Number(live.minutes)) && (liveLegs.source === "osrm" || liveLegs.source === "google_traffic")) {
      mins = Number(live.minutes);
      miles = Number.isFinite(Number(live.miles)) ? Number(live.miles) : roadMiles;
      driveSource = liveLegs.source;
    }
    const roundedMins = Math.max(1, Math.round(mins));
    const priced = hourlyRate != null && rate.ratePerTon != null;
    const dumpFee = priced ? Math.max(rate.minFee || 0, tons * rate.ratePerTon) : null;
    const driveCost = priced ? (mins / 60) * hourlyRate : null;
    const totalCost = priced ? dumpFee + driveCost : null;
    eligible.push({
      facility,
      priced,
      ratePerTon: rate.ratePerTon,
      minFee: rate.minFee,
      rateSource: rate.rateSource,
      roadMiles: Math.round(miles * 10) / 10,
      driveSource,
      driveMinutes: mins,
      roundedMinutes: roundedMins,
      dumpFee,
      driveCost,
      totalCost,
      legLabel,
    });
  }

  if (!eligible.length) return null;

  const pricedOptions = eligible.filter((o) => o.priced).sort((a, b) => a.totalCost - b.totalCost || a.driveMinutes - b.driveMinutes);
  const unpricedOptions = eligible.filter((o) => !o.priced).sort((a, b) => a.driveMinutes - b.driveMinutes);

  if (pricedOptions.length > 0 && hourlyRate != null) {
    const options = [...pricedOptions, ...unpricedOptions];
    const best = pricedOptions[0];
    const closestPriced = [...pricedOptions].sort((a, b) => a.driveMinutes - b.driveMinutes)[0];
    const runnerUp = pricedOptions[1] || null;
    let savingsText = "";
    if (closestPriced && closestPriced.facility.id !== best.facility.id) {
      const saved = Math.round(closestPriced.totalCost - best.totalCost);
      const extraMin = Math.max(1, Math.round(best.driveMinutes - closestPriced.driveMinutes));
      if (saved > 0) savingsText = `Saves ~$${saved} vs ${closestPriced.facility.name} even with ${extraMin} min extra drive`;
    } else if (runnerUp) {
      const saved = Math.round(runnerUp.totalCost - best.totalCost);
      if (saved > 0 && runnerUp.ratePerTon < best.ratePerTon) {
        savingsText = `Saves ~$${saved} vs ${runnerUp.facility.name} (lower $/ton doesn't beat extra drive)`;
      } else if (saved > 0) {
        savingsText = `Saves ~$${saved} vs ${runnerUp.facility.name}`;
      }
    }
    return {
      mode: "cost",
      estTons: tons,
      hourlyRate,
      avgMph,
      legLabel,
      best,
      options,
      driveSource: best.driveSource,
      savingsText,
      fallbackNote: "",
    };
  }

  const options = unpricedOptions;
  return {
    mode: "closest",
    estTons: tons,
    hourlyRate,
    avgMph,
    legLabel,
    best: options[0],
    driveSource: options[0].driveSource,
    options,
    savingsText: "",
    fallbackNote: "Add $/ton on Facilities and $/hr in Settings to compare by cost.",
  };
}

// The leg a dump suggestion drives, shared by the phone and the server request:
// origin = job; destination = job (round trip), next open stop, yard on the last stop, or null (one way).
export function suggestionLeg({ job, jobs = [], yards = [], settings = {} } = {}) {
  if (!job || !TICKET_TYPES.has(job.jobType) || job.facilityId || !hasCoords(job)) return null;
  const origin = { lat: Number(job.lat), lng: Number(job.lng) };
  if (job.jobType === "pickup_return") return { origin, destination: origin, legLabel: "round trip" };
  const nextStop = findNextStop(job, jobs);
  if (nextStop) return { origin, destination: { lat: Number(nextStop.lat), lng: Number(nextStop.lng) }, legLabel: "via dump to next stop" };
  const yard = findReturnYard(job, yards, settings);
  if (yard) return { origin, destination: { lat: Number(yard.lat), lng: Number(yard.lng) }, legLabel: "via dump to yard" };
  return { origin, destination: null, legLabel: "to dump" };
}

export const DRIVE_SOURCE_LABEL = { google_traffic: "Live traffic", osrm: "Real roads", offline: "Offline est." };

export const fmtDollars = (n) => (n == null || !Number.isFinite(Number(n)) ? "" : `$${Math.round(Number(n))}`);
export const fmtRate = (n) => {
  if (n == null || !Number.isFinite(Number(n))) return "";
  const v = Number(n);
  return `$${Number.isInteger(v) ? v : v.toFixed(2)}`;
};
