// Dumpster usage for a report period. Read-only. Counts calendar days in company time.
// Unknown days are left unknown: they are never treated as idle.
import { db } from "./db.js";
import { addDays, companyDate, companyToday, daysBetween } from "./util.js";
import { trackingStartedAt } from "./cantrack.js";

const LOAD_TYPES = new Set(["swap", "pickup_return", "straight_pickup"]);
const round1 = (n) => Math.round(n * 10) / 10;
const round2 = (n) => Math.round(n * 100) / 100;
// Show an in-use percentage only when at least 70% of counted can-days are known.
// Below that, a headline percent looks more certain than the records allow.
export const KNOWN_SHARE_MIN = 0.7;

function historyEnough(known, unknown) {
  const total = known + unknown;
  return total > 0 && known / total >= KNOWN_SHARE_MIN;
}

function knownSharePct(known, unknown) {
  const total = known + unknown;
  return total ? round1((known / total) * 100) : null;
}

function placeWording(can) {
  if (can.unknownDays && can.unknownDays >= can.knownDays) {
    return `${can.loads} recorded ${can.loads === 1 ? "load" : "loads"} · ${can.unknownDays} ${can.unknownDays === 1 ? "day" : "days"} unknown`;
  }
  if (can.idleDays > can.onSiteDays) {
    return `${can.loads} recorded ${can.loads === 1 ? "load" : "loads"} · ${can.idleDays} ${can.idleDays === 1 ? "day" : "days"} in the yard · ${can.onSiteDays} on site`;
  }
  if (can.onSiteDays > can.idleDays) {
    return `${can.loads} recorded ${can.loads === 1 ? "load" : "loads"} · out ${can.onSiteDays} ${can.onSiteDays === 1 ? "day" : "days"} · ${can.idleDays} in the yard`;
  }
  return `${can.loads} recorded ${can.loads === 1 ? "load" : "loads"} · ${can.onSiteDays} on site · ${can.idleDays} in the yard`;
}

export const USAGE_DEFINITIONS = [
  { id: "loads", label: "Loads", text: "How many times this can was hauled in the period: a swap (the full can), a pickup-and-return, or a straight pickup. A drop-off is not a load. A dump trip with no job counts only when that can is not already counted on a finished job the same day. Canceled loads are left out." },
  { id: "onSite", label: "Days on site", text: "Company calendar days whose end-of-day status was on site at a customer. The drop day counts if the can is still out at the end of that day. The pickup day counts as on site only if the can is still out at the end of that day. A pickup-and-return keeps the can on site. A swap takes the full can off site and puts the empty can on site." },
  { id: "idle", label: "Days idle", text: "Company calendar days whose end-of-day status was in the yard, ready to go. Days in the shop and days at the dump are listed separately and are not idle." },
  { id: "shop", label: "Days in the shop", text: "Company calendar days whose end-of-day status was needs repair." },
  { id: "atDump", label: "Days at the dump", text: "Company calendar days whose end-of-day status was at a dump facility." },
  { id: "unknown", label: "Days unknown", text: "Days we cannot place from saved jobs, manual location changes, the can's drop or yard date at the time, or status tracking. These days are not counted as idle, and they are left out of the in-use share." },
  { id: "inUse", label: "Share of can-days in use", text: "On-site can-days divided by known can-days (on site + idle + shop + at the dump). Unknown days are left out. A percentage is shown only when at least 70% of the period's can-days are known. Below that, the report says there is not enough history yet." },
  { id: "avgLoads", label: "Average recorded loads per can", text: "Recorded loads in the period divided by the number of cans counted. Loads come from finished jobs. A low average does not mean a can sat unused on days with no records. The average is hidden when too little of the period is known." },
  { id: "today", label: "Today and future days", text: "Today is counted through the can's status right now. Days after today are not counted. A period that is entirely in the future has no can-days." },
  { id: "added", label: "Cans added partway", text: "A can added during the period is counted from the day it was added. Cans already in the fleet before this report was added are treated as in the fleet for the whole period." },
  { id: "repair", label: "Cans in repair", text: "A can in the shop is still in the fleet. Those days count as shop days, not idle and not on site." },
  { id: "manual", label: "Manual location changes", text: "Update location writes the new place. Days after that change follow the new place. Editing a can on the Dumpsters page is counted the same way from this release forward." },
];

function dateOnly(value) {
  if (!value) return null;
  const s = String(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (!Number.isNaN(Date.parse(s))) return companyDate(s);
  return s.slice(0, 10);
}

function eachDay(start, next, today) {
  const last = addDays(next, -1);
  const end = last < today ? last : today;
  const days = [];
  if (start > end) return days;
  for (let d = start; d <= end; d = addDays(d, 1)) days.push(d);
  return days;
}

function stretchStart(state) {
  if (!state) return null;
  if (state.status === "on_site") return dateOnly(state.dropped_at || state.rental_started_at || state.location_since);
  return dateOnly(state.location_since);
}

function jobEvents(jobs) {
  const events = [];
  for (const job of jobs) {
    if (job.status !== "done" || !job.effect_applied) continue;
    const at = job.completed_at || `${job.scheduled_date}T20:00:00.000Z`;
    const day = job.completed_at ? companyDate(job.completed_at) : job.scheduled_date;
    if (job.job_type === "dropoff" && job.dumpster_id) {
      events.push({ dumpsterId: job.dumpster_id, at, day, status: "on_site", retired: 0, source: "job" });
    } else if (job.job_type === "pickup_return" && job.dumpster_id) {
      events.push({ dumpsterId: job.dumpster_id, at, day, status: "on_site", retired: 0, source: "job" });
    } else if (job.job_type === "straight_pickup" && job.dumpster_id) {
      events.push({ dumpsterId: job.dumpster_id, at, day, status: "in_yard", retired: 0, source: "job" });
    } else if (job.job_type === "swap") {
      if (job.dumpster_id) events.push({ dumpsterId: job.dumpster_id, at, day, status: "in_yard", retired: 0, source: "job" });
      if (job.empty_dumpster_id) events.push({ dumpsterId: job.empty_dumpster_id, at, day, status: "on_site", retired: 0, source: "job" });
    }
  }
  return events;
}

function sortEvents(list) {
  return list.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : (a.day < b.day ? -1 : 1)));
}

function lastOnOrBefore(events, day, today, nowIso) {
  let last = null;
  for (const e of events) {
    if (e.day > day) break;
    if (e.day === day && day === today && e.at > nowIso) continue;
    last = e;
  }
  return last;
}

function statusOnDay(day, today, trackedFrom, pastEvents, trackEvents, stateAtTrack, nowIso) {
  if (trackedFrom && day >= trackedFrom) {
    const last = lastOnOrBefore(trackEvents, day, today, nowIso);
    if (!last) return { known: false };
    return { known: true, status: last.status, retired: !!last.retired };
  }

  const last = lastOnOrBefore(pastEvents, day, today, nowIso);
  const nextAfterDay = pastEvents.find((e) => e.day > day);
  const stretch = stretchStart(stateAtTrack);
  const inStretch = !!(stretch && day >= stretch);

  if (last) {
    if (nextAfterDay) return { known: true, status: last.status, retired: !!last.retired };
    if (day === last.day) return { known: true, status: last.status, retired: !!last.retired };
    if (inStretch) return { known: true, status: stateAtTrack.status, retired: !!stateAtTrack.retired };
    return { known: false };
  }
  if (inStretch) return { known: true, status: stateAtTrack.status, retired: !!stateAtTrack.retired };
  return { known: false };
}

function classify(bucket, info) {
  if (!info.known) {
    bucket.unknownDays += 1;
    return;
  }
  if (info.retired) {
    bucket.retiredDays += 1;
    return;
  }
  bucket.knownDays += 1;
  if (info.status === "on_site") bucket.onSiteDays += 1;
  else if (info.status === "in_yard") bucket.idleDays += 1;
  else if (info.status === "needs_repair") bucket.shopDays += 1;
  else if (info.status === "at_dump") bucket.dumpDays += 1;
  else bucket.unknownDays += 1;
}

export function dumpsterUsage(start, next, today = companyToday()) {
  const trackedAt = trackingStartedAt();
  const trackedFrom = trackedAt ? companyDate(trackedAt) : today;
  const nowIso = new Date().toISOString();
  const days = eachDay(start, next, today);
  const includesToday = start <= today && today < next;
  const includesFuture = addDays(next, -1) > today;
  const futureDays = includesFuture ? Math.max(0, daysBetween(today, addDays(next, -1))) : 0;

  const sizes = db.prepare("SELECT id, label, yards FROM sizes").all();
  const sizeById = new Map(sizes.map((s) => [s.id, s]));
  const cans = db.prepare(
    `SELECT id, number, size_id, status, retired, location_since, dropped_at, rental_started_at, created_at
     FROM dumpsters ORDER BY number`,
  ).all();

  const jobs = db.prepare(
    `SELECT id, job_type, status, dumpster_id, empty_dumpster_id, completed_at, scheduled_date, effect_applied
     FROM jobs WHERE status = 'done'`,
  ).all();
  const loc = db.prepare("SELECT dumpster_id, changed_at, status, drop_reset, dropped_at FROM dumpster_location_history").all();
  const tracked = db.prepare(
    "SELECT dumpster_id, at, day, status, retired, source, location_since, dropped_at, rental_started_at FROM dumpster_status_events",
  ).all();
  const trips = db.prepare("SELECT id, trip_date, dumpster_id, job_id FROM dump_trips WHERE dumpster_id IS NOT NULL").all();

  const pastByCan = new Map();
  const pushPast = (ev) => {
    const list = pastByCan.get(ev.dumpsterId) || [];
    list.push(ev);
    pastByCan.set(ev.dumpsterId, list);
  };
  for (const ev of jobEvents(jobs)) pushPast(ev);
  for (const h of loc) {
    // A backdated drop counts from the drop day, not the day the office typed it in.
    if (h.status === "on_site" && h.drop_reset && h.dropped_at && h.dropped_at < h.changed_at) {
      pushPast({
        dumpsterId: h.dumpster_id,
        at: h.dropped_at,
        day: companyDate(h.dropped_at),
        status: "on_site",
        retired: 0,
        source: "location",
      });
    }
    pushPast({
      dumpsterId: h.dumpster_id,
      at: h.changed_at,
      day: companyDate(h.changed_at),
      status: h.status,
      retired: 0,
      source: "location",
    });
  }

  const trackByCan = new Map();
  const snapshotByCan = new Map();
  for (const row of tracked) {
    const list = trackByCan.get(row.dumpster_id) || [];
    list.push({
      dumpsterId: row.dumpster_id,
      at: row.at,
      day: row.day,
      status: row.status,
      retired: row.retired,
      source: row.source,
    });
    trackByCan.set(row.dumpster_id, list);
    if (row.source === "snapshot") {
      snapshotByCan.set(row.dumpster_id, {
        status: row.status,
        retired: row.retired,
        location_since: row.location_since,
        dropped_at: row.dropped_at,
        rental_started_at: row.rental_started_at,
      });
    }
  }
  for (const [id, list] of pastByCan) pastByCan.set(id, sortEvents(list));
  for (const [id, list] of trackByCan) trackByCan.set(id, sortEvents(list));

  const loadsByCan = new Map();
  const addLoad = (id) => { if (id) loadsByCan.set(id, (loadsByCan.get(id) || 0) + 1); };
  const jobLoadKeys = new Set();
  for (const job of jobs) {
    if (!LOAD_TYPES.has(job.job_type) || !job.dumpster_id) continue;
    const day = job.completed_at ? companyDate(job.completed_at) : job.scheduled_date;
    if (day < start || day >= next || day > today) continue;
    addLoad(job.dumpster_id);
    jobLoadKeys.add(`${job.dumpster_id}|${day}`);
    jobLoadKeys.add(`job:${job.id}`);
  }
  for (const trip of trips) {
    if (!trip.dumpster_id) continue;
    if (trip.trip_date < start || trip.trip_date >= next || trip.trip_date > today) continue;
    if (trip.job_id && jobLoadKeys.has(`job:${trip.job_id}`)) continue;
    if (jobLoadKeys.has(`${trip.dumpster_id}|${trip.trip_date}`)) continue;
    addLoad(trip.dumpster_id);
  }

  const canRows = [];
  for (const can of cans) {
    const added = dateOnly(can.created_at);
    const stateAtTrack = snapshotByCan.get(can.id) || {
      status: can.status,
      retired: can.retired,
      location_since: can.location_since,
      dropped_at: can.dropped_at,
      rental_started_at: can.rental_started_at,
    };
    const pastEvents = pastByCan.get(can.id) || [];
    const trackEvents = trackByCan.get(can.id) || [];
    const bucket = { onSiteDays: 0, idleDays: 0, shopDays: 0, dumpDays: 0, unknownDays: 0, knownDays: 0, retiredDays: 0, countedDays: 0 };
    for (const day of days) {
      if (added && day < added) continue;
      bucket.countedDays += 1;
      classify(bucket, statusOnDay(day, today, trackedFrom, pastEvents, trackEvents, stateAtTrack, nowIso));
    }
    if (!bucket.countedDays && added && added >= next) continue;
    const size = sizeById.get(can.size_id);
    canRows.push({
      id: can.id,
      number: can.number,
      sizeId: can.size_id,
      sizeLabel: size?.label || "Unknown size",
      sizeYards: size?.yards ?? null,
      retired: !!can.retired,
      addedOn: added,
      statusNow: can.status,
      loads: loadsByCan.get(can.id) || 0,
      ...bucket,
      historyComplete: bucket.unknownDays === 0 && bucket.countedDays > 0,
      historyEnough: historyEnough(bucket.knownDays, bucket.unknownDays),
    });
  }

  const fleetCans = canRows.filter((c) => c.countedDays > 0);
  const sum = (key) => fleetCans.reduce((s, c) => s + c[key], 0);
  const knownDays = sum("knownDays");
  const unknownDays = sum("unknownDays");
  const onSiteDays = sum("onSiteDays");
  const idleDays = sum("idleDays");
  const shopDays = sum("shopDays");
  const dumpDays = sum("dumpDays");
  const loads = fleetCans.reduce((s, c) => s + c.loads, 0);
  const canCount = fleetCans.length;
  const historyComplete = unknownDays === 0 && days.length > 0;
  const enough = historyEnough(knownDays, unknownDays);
  const inUseShare = enough && knownDays ? round1((onSiteDays / knownDays) * 100) : null;
  const trackingDay = trackedAt ? companyDate(trackedAt) : null;
  const notEnoughText = trackingDay
    ? `Not enough history yet. Day-by-day tracking started ${trackingDay}. ${knownDays} of ${knownDays + unknownDays} can-days are known.`
    : `Not enough history yet. ${knownDays} of ${knownDays + unknownDays} can-days are known.`;

  const bySizeMap = new Map();
  for (const can of fleetCans) {
    const key = can.sizeId || "";
    const row = bySizeMap.get(key) || {
      sizeId: can.sizeId, label: can.sizeLabel, yards: can.sizeYards,
      cans: 0, loads: 0, onSiteDays: 0, idleDays: 0, shopDays: 0, dumpDays: 0, unknownDays: 0, knownDays: 0,
    };
    row.cans += 1;
    row.loads += can.loads;
    row.onSiteDays += can.onSiteDays;
    row.idleDays += can.idleDays;
    row.shopDays += can.shopDays;
    row.dumpDays += can.dumpDays;
    row.unknownDays += can.unknownDays;
    row.knownDays += can.knownDays;
    bySizeMap.set(key, row);
  }
  const bySize = [...bySizeMap.values()]
    .map((r) => {
      const sizeEnough = historyEnough(r.knownDays, r.unknownDays);
      return {
        ...r,
        historyEnough: sizeEnough,
        avgLoads: sizeEnough && r.cans ? round2(r.loads / r.cans) : null,
        inUseShare: sizeEnough && r.knownDays ? round1((r.onSiteDays / r.knownDays) * 100) : null,
        inUseLabel: sizeEnough && r.knownDays ? `${round1((r.onSiteDays / r.knownDays) * 100)}%` : "Not enough history yet",
      };
    })
    .sort((a, b) => (a.yards ?? 1e9) - (b.yards ?? 1e9) || a.label.localeCompare(b.label));

  const leastUsed = enough
    ? [...fleetCans]
      .filter((c) => !c.retired && c.historyEnough)
      .sort((a, b) => b.idleDays - a.idleDays || a.loads - b.loads || a.onSiteDays - b.onSiteDays || String(a.number).localeCompare(String(b.number)))
      .slice(0, 5)
      .map((c) => ({
        id: c.id, number: c.number, sizeLabel: c.sizeLabel, loads: c.loads,
        onSiteDays: c.onSiteDays, idleDays: c.idleDays, unknownDays: c.unknownDays,
        statusNow: c.statusNow, wording: placeWording(c),
      }))
    : [];

  const notes = [];
  if (!days.length) notes.push(start > today ? "This period is after today, so no can-days are counted yet." : "No days to count in this period.");
  if (!enough && days.length) notes.push(notEnoughText);
  else if (unknownDays) notes.push(`${unknownDays} can-day${unknownDays === 1 ? " is" : "s are"} unknown and left out of the in-use share.`);
  else if (historyComplete) notes.push("Every counted can-day in this period has a known place.");

  return {
    start,
    end: addDays(next, -1),
    countedThrough: days.length ? days[days.length - 1] : null,
    today,
    trackedFrom: trackingDay,
    trackedAt,
    historyComplete,
    historyEnough: enough,
    knownShareMin: KNOWN_SHARE_MIN,
    knownShare: knownSharePct(knownDays, unknownDays),
    headline: enough
      ? (inUseShare == null ? "No data" : `${inUseShare.toFixed(1)}%`)
      : "Not enough history yet",
    headlineNote: enough
      ? (unknownDays ? `${knownDays} known can-days · ${unknownDays} unknown` : "of known can-days")
      : (trackingDay ? `Tracking started ${trackingDay}. ${knownDays} of ${knownDays + unknownDays} can-days known.` : `${knownDays} of ${knownDays + unknownDays} can-days known.`),
    includesToday,
    includesFuture,
    countedDays: days.length,
    futureDays,
    definitions: USAGE_DEFINITIONS,
    notes,
    fleet: {
      cans: canCount,
      loads,
      avgLoads: enough && canCount ? round2(loads / canCount) : null,
      avgLoadsNote: enough ? "recorded loads per can" : "Average hidden until more of this period is known",
      onSiteDays,
      idleDays,
      shopDays,
      dumpDays,
      unknownDays,
      knownDays,
      inUseShare,
      inUseShareNote: enough ? (unknownDays ? "of known can-days" : "of known can-days") : "Not enough history yet",
    },
    bySize,
    leastUsed,
    leastUsedNote: enough
      ? "Cans that sat in the yard on the days we can account for. A can that stayed out on a job is not treated as unused."
      : "Not enough history yet to tell which cans sat unused.",
    cans: canRows
      .map((c) => ({ ...c, wording: placeWording(c) }))
      .sort((a, b) => b.idleDays - a.idleDays || a.loads - b.loads || a.onSiteDays - b.onSiteDays || String(a.number).localeCompare(String(b.number))),
  };
}
