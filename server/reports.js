// Monthly operations report. Read-only. No billing: fees here are the dump/ticket fees the company paid.
import { db } from "./db.js";
import { COMPANY, addDays, companyDate, companyToday, daysBetween, httpError } from "./util.js";
import { dumpsterUsage } from "./usage.js";

const TYPE_ORDER = ["dropoff", "swap", "pickup_return", "straight_pickup", "hourly"];
const round2 = (n) => Math.round(n * 100) / 100;

export function currentReportMonth() {
  return companyToday().slice(0, 7);
}

function monthBounds(month) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(month || ""))) throw httpError(400, "Choose a month like 2026-12.");
  const [y, m] = month.split("-").map(Number);
  const start = `${month}-01`;
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
  const label = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long", year: "numeric" }).format(new Date(Date.UTC(y, m - 1, 1)));
  return { start, next, label };
}

const inMonth = (date, start, next) => !!date && date >= start && date < next;

export function monthlyReport(monthInput) {
  const month = monthInput || currentReportMonth();
  const { start, next, label } = monthBounds(month);
  const { events, ...report } = rangeReport(start, next, label);
  return { month, ...report, usage: dumpsterUsage(start, next) };
}

// Totals for any run of company (Pacific) calendar days: start inclusive, next exclusive.
export function rangeReport(start, next, label) {
  // Stored timestamps are UTC; widen the SQL window by a day each side, then filter by the company calendar day.
  const lo = `${addDays(start, -1)}T00:00:00.000Z`;
  const hi = `${addDays(next, 1)}T00:00:00.000Z`;

  const facilityName = new Map(db.prepare("SELECT id, name FROM facilities").all().map((f) => [f.id, f.name]));
  const siteLabelById = new Map(db.prepare("SELECT id, label, address FROM customer_sites").all().map((x) => [x.id, x.label || x.address]));
  const jobsById = new Map(db.prepare("SELECT id, customer_id, customer_name, job_type, facility_id, status, site_id, site_label, po_number FROM jobs").all().map((j) => [j.id, j]));

  // ----- dump events: one per dump trip, or per ticketed job, merged so nothing is counted twice -----
  const events = new Map();
  const trips = db.prepare("SELECT id, trip_date, facility_id, job_id, tonnage, material_id FROM dump_trips").all();
  const tripKey = new Map();
  for (const t of trips) {
    const key = t.job_id ? `job:${t.job_id}` : `trip:${t.id}`;
    tripKey.set(t.id, key);
    events.set(key, { key, date: t.trip_date, facilityId: t.facility_id, jobId: t.job_id, tripTons: Number(t.tonnage) || 0, ticketLb: 0, hasLb: false, fee: 0, tickets: 0, tripMaterialId: t.material_id || null });
  }
  const tickets = db.prepare(
    `SELECT id, job_id, dump_trip_id, facility_id, net_lb, ticket_fee, created_at
     FROM attachments WHERE kind = 'weight_ticket' AND created_at >= ? AND created_at < ?`,
  ).all(lo, hi);
  for (const a of tickets) {
    const key = a.dump_trip_id && tripKey.get(a.dump_trip_id) ? tripKey.get(a.dump_trip_id) : a.job_id ? `job:${a.job_id}` : a.dump_trip_id ? `trip:${a.dump_trip_id}` : `att:${a.id}`;
    let ev = events.get(key);
    if (!ev) {
      ev = { key, date: companyDate(a.created_at), facilityId: null, jobId: a.job_id, tripTons: 0, ticketLb: 0, hasLb: false, fee: 0, tickets: 0 };
      events.set(key, ev);
    }
    // An existing trip event keeps its trip date; a ticket only counts toward the month of its event.
    if (!ev.facilityId) ev.facilityId = a.facility_id || jobsById.get(a.job_id)?.facility_id || null;
    if (a.net_lb != null) { ev.ticketLb += Number(a.net_lb) || 0; ev.hasLb = true; }
    ev.fee += Number(a.ticket_fee) || 0;
    ev.tickets += 1;
  }
  // A canceled load is left out of every total.
  const monthEvents = [...events.values()].filter((ev) => inMonth(ev.date, start, next) && !(ev.jobId && jobsById.get(ev.jobId)?.status === "cancelled"));
  for (const ev of monthEvents) {
    ev.tons = ev.hasLb ? ev.ticketLb / 2000 : ev.tripTons;
    if (!ev.facilityId && ev.jobId) ev.facilityId = jobsById.get(ev.jobId)?.facility_id || null;
  }

  // ----- facilities -----
  const byFacility = new Map();
  for (const ev of monthEvents) {
    const id = ev.facilityId || "";
    const row = byFacility.get(id) || { facilityId: id || null, name: id ? facilityName.get(id) || "Unknown facility" : "No facility recorded", tickets: 0, dumps: 0, tons: 0, fees: 0 };
    row.tickets += ev.tickets;
    row.dumps += 1;
    row.tons += ev.tons;
    row.fees += ev.fee;
    byFacility.set(id, row);
  }
  const facilities = [...byFacility.values()]
    .map((r) => ({ ...r, tons: round2(r.tons), fees: round2(r.fees) }))
    .sort((a, b) => b.tons - a.tons || a.name.localeCompare(b.name));

  // ----- jobs finished this month -----
  const doneRows = db.prepare(
    `SELECT id, customer_id, customer_name, job_type, scheduled_date, completed_at, pickup_days_on_site, site_id, site_label, po_number
     FROM jobs WHERE status = 'done' AND (
       (completed_at IS NOT NULL AND completed_at >= ? AND completed_at < ?)
       OR (completed_at IS NULL AND scheduled_date >= ? AND scheduled_date < ?))`,
  ).all(lo, hi, start, next).filter((j) => inMonth(j.completed_at ? companyDate(j.completed_at) : j.scheduled_date, start, next));

  const customers = new Map();
  const ensureCustomer = (job) => {
    const key = job.customer_id || `name:${String(job.customer_name || "").trim().toLowerCase()}`;
    if (!customers.has(key)) {
      customers.set(key, { customerId: job.customer_id || null, name: job.customer_name || "(no name)", jobs: 0, tons: 0, types: Object.fromEntries(TYPE_ORDER.map((t) => [t, 0])), siteMap: new Map() });
    }
    return customers.get(key);
  };
  // Under each customer, one row per job site and PO # (the PO the load was booked with).
  const siteRow = (customer, job) => {
    const key = `${job.site_id || ""}|${job.po_number || ""}`;
    if (!customer.siteMap.has(key)) {
      customer.siteMap.set(key, { siteId: job.site_id || null, label: job.site_label || siteLabelById.get(job.site_id) || "", poNumber: job.po_number || "", jobs: 0, tons: 0 });
    }
    return customer.siteMap.get(key);
  };
  for (const job of doneRows) {
    const row = ensureCustomer(job);
    siteRow(row, job).jobs += 1;
    row.jobs += 1;
    if (row.types[job.job_type] != null) row.types[job.job_type] += 1;
  }
  for (const ev of monthEvents) {
    const job = ev.jobId ? jobsById.get(ev.jobId) : null;
    if (job) {
      const row = ensureCustomer(job);
      row.tons += ev.tons;
      siteRow(row, job).tons += ev.tons;
    }
  }
  const customerRows = [...customers.values()]
    .map(({ siteMap, ...r }) => ({
      ...r,
      tons: round2(r.tons),
      sites: [...siteMap.values()]
        .map((x) => ({ ...x, tons: round2(x.tons) }))
        .sort((a, b) => b.jobs - a.jobs || b.tons - a.tons || a.label.localeCompare(b.label) || a.poNumber.localeCompare(b.poNumber)),
    }))
    .sort((a, b) => b.jobs - a.jobs || b.tons - a.tons || a.name.localeCompare(b.name));

  // ----- hourly trucking hours -----
  const segs = db.prepare(
    `SELECT s.started_at, s.ended_at FROM time_segments s JOIN jobs j ON j.id = s.job_id
     WHERE j.job_type = 'hourly' AND j.status != 'cancelled' AND j.scheduled_date >= ? AND j.scheduled_date < ?`,
  ).all(start, next);
  const nowMs = Date.now();
  const hourlyMs = segs.reduce((sum, s) => sum + Math.max(0, (s.ended_at ? Date.parse(s.ended_at) : nowMs) - Date.parse(s.started_at)), 0);

  // ----- days on site for cans picked up this month -----
  const pickups = doneRows.filter((j) => ["swap", "pickup_return", "straight_pickup"].includes(j.job_type));
  const withDays = pickups.filter((j) => j.pickup_days_on_site != null);
  const avgDays = withDays.length ? round2(withDays.reduce((s, j) => s + j.pickup_days_on_site, 0) / withDays.length) : null;

  const open = db.prepare(
    "SELECT COUNT(*) AS n FROM jobs WHERE status IN ('scheduled','en_route') AND scheduled_date >= ? AND scheduled_date < ?",
  ).get(start, next).n;

  return {
    start,
    end: addDays(next, -1),
    label,
    timezone: COMPANY.tz,
    generatedAt: new Date().toISOString(),
    typeOrder: TYPE_ORDER,
    totals: {
      jobs: doneRows.length,
      tons: round2(monthEvents.reduce((s, e) => s + e.tons, 0)),
      dumps: monthEvents.length,
      tickets: monthEvents.reduce((s, e) => s + e.tickets, 0),
      ticketFees: round2(monthEvents.reduce((s, e) => s + e.fee, 0)),
      hourlyHours: round2(hourlyMs / 3600000),
      avgDaysOnSite: avgDays,
      cansPickedUp: pickups.length,
      cansWithDays: withDays.length,
      stillOpen: open,
    },
    facilities,
    customers: customerRows,
    events: monthEvents.map((e) => ({ date: e.date, tons: e.tons, jobId: e.jobId || null, tripId: e.key.startsWith('trip:') ? e.key.slice(5) : null, facilityId: e.facilityId || null, tripMaterialId: e.tripMaterialId || null })),
  };
}


// ----- Period report: Day, Month, YTD, Custom range. Read-only. Same counting rules as the monthly report. -----
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) && !Number.isNaN(Date.parse(`${v}T12:00:00Z`)) && new Date(`${v}T12:00:00Z`).toISOString().slice(0, 10) === v;
const isMonth = (v) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(v || ""));
const isYear = (v) => /^\d{4}$/.test(String(v || "")) && Number(v) >= 2000 && Number(v) <= 2100;
const fmtDay = (d, opts) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...opts }).format(new Date(`${d}T12:00:00Z`));
const daysIn = (start, next) => Math.round((Date.parse(`${next}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000);
const shiftMonthKey = (month, delta) => {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
};
// Same month/day one year earlier (Feb 29 becomes Feb 28).
function yearBefore(date) {
  const [y, m, d] = date.split("-").map(Number);
  const last = new Date(Date.UTC(y - 1, m, 0)).getUTCDate();
  return `${y - 1}-${String(m).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

// Works out the days a period covers, its label, and the period it is compared with.
export function periodBounds(q = {}, today = companyToday()) {
  const period = ["day", "month", "ytd", "custom"].includes(q.period) ? q.period : "month";
  if (period === "day") {
    const date = q.date ? String(q.date) : today;
    if (!isDate(date)) throw httpError(400, "Choose a day like 2026-12-14.");
    return {
      period, date, start: date, next: addDays(date, 1),
      label: fmtDay(date, { weekday: "long", month: "long", day: "numeric", year: "numeric" }),
      prev: { start: addDays(date, -1), next: date }, prevLabel: "the day before",
      nav: { prev: addDays(date, -1), next: addDays(date, 1) },
    };
  }
  if (period === "month") {
    const month = q.month ? String(q.month) : today.slice(0, 7);
    const { start, next, label } = monthBounds(month);
    const pm = monthBounds(shiftMonthKey(month, -1));
    return { period, month, start, next, label, prev: { start: pm.start, next: pm.next }, prevLabel: "last month", nav: { prev: shiftMonthKey(month, -1), next: shiftMonthKey(month, 1) } };
  }
  if (period === "ytd") {
    const year = q.year ? String(q.year) : today.slice(0, 4);
    if (!isYear(year)) throw httpError(400, "Choose a year like 2026.");
    const y = Number(year);
    const start = `${year}-01-01`;
    // This year: Jan 1 to today. An earlier year: the whole year. A later year: nothing yet.
    const lastDay = year < today.slice(0, 4) ? `${year}-12-31` : year === today.slice(0, 4) ? today : `${year}-01-01`;
    const next = year > today.slice(0, 4) ? start : addDays(lastDay, 1);
    const prevLast = yearBefore(lastDay);
    return {
      period, year: y, start, next,
      label: year < today.slice(0, 4) ? `${year} (full year)` : `${year} year to date`,
      through: year > today.slice(0, 4) ? null : lastDay,
      prev: year > today.slice(0, 4) ? { start, next: start } : { start: `${y - 1}-01-01`, next: addDays(prevLast, 1) },
      prevLabel: `the same time in ${y - 1}`,
      nav: { prev: String(y - 1), next: String(y + 1) },
    };
  }
  const from = q.from ? String(q.from) : `${today.slice(0, 7)}-01`;
  const to = q.to ? String(q.to) : today;
  if (!isDate(from) || !isDate(to)) throw httpError(400, "Choose a start and end day like 2026-12-01.");
  if (to < from) throw httpError(400, "The end day can't be before the start day.");
  const len = daysIn(from, addDays(to, 1));
  if (len > 3660) throw httpError(400, "Choose a range of 10 years or less.");
  const sameYear = from.slice(0, 4) === to.slice(0, 4);
  const a = fmtDay(from, { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) });
  const b = fmtDay(to, { month: "short", day: "numeric", year: "numeric" });
  return {
    period, from, to, start: from, next: addDays(to, 1),
    label: from === to ? fmtDay(from, { month: "short", day: "numeric", year: "numeric" }) : `${a} – ${b}`,
    prev: { start: addDays(from, -len), next: from },
    prevLabel: len === 1 ? "the day before" : `the ${len} days before`,
    nav: { prev: { from: addDays(from, -len), to: addDays(from, -1) }, next: { from: addDays(to, 1), to: addDays(to, len) } },
  };
}

function pctChange(now, before) {
  if (!before) return null;
  return Math.round(((now - before) / before) * 1000) / 10;
}

export function periodReport(query = {}) {
  const today = companyToday();
  const b = periodBounds(query, today);
  const { events, ...r } = rangeReport(b.start, b.next, b.label);
  const p = rangeReport(b.prev.start, b.prev.next, "");

  // Jobs completed by type.
  const byType = Object.fromEntries(TYPE_ORDER.map((t) => [t, 0]));
  for (const c of r.customers) for (const t of TYPE_ORDER) byType[t] += c.types[t] || 0;

  // Chart: by day for a month or a short range, by month for YTD or a long range.
  const span = daysIn(b.start, b.next);
  const unit = b.period === "ytd" || span > 62 ? "month" : "day";
  // A single day is one bar, so the Day view charts the 7 days ending on the chosen day.
  const chartStart = b.period === "day" ? addDays(b.start, -6) : b.start;
  const chartEvents = b.period === "day" ? rangeReport(chartStart, b.next, "").events : events;
  const buckets = new Map();
  if (unit === "day") {
    for (let d = chartStart; d < b.next; d = addDays(d, 1)) buckets.set(d, { key: d, label: String(Number(d.slice(8, 10))), tons: 0, dumps: 0, selected: b.period === "day" ? d === b.start : undefined });
  } else {
    for (let m = b.start.slice(0, 7); b.start < b.next && m <= addDays(b.next, -1).slice(0, 7); m = shiftMonthKey(m, 1)) {
      buckets.set(m, { key: m, label: MONTHS[Number(m.slice(5, 7)) - 1], tons: 0, dumps: 0 });
    }
  }
  for (const ev of chartEvents) {
    const k = unit === "day" ? ev.date : ev.date.slice(0, 7);
    const bk = buckets.get(k);
    if (bk) { bk.tons += ev.tons; bk.dumps += 1; }
  }
  const chart = [...buckets.values()].map((x) => ({ ...x, tons: round2(x.tons) }));
  const chartNote = b.period === "day" ? "7 days ending on this day" : null;

  // Cans out right now (today, Pacific), with days out counted the same way as the Dumpsters page.
  const cans = db.prepare(
    `SELECT d.number, d.customer_name, d.address, d.dropped_at, d.location_since, s.yards AS size_yards
     FROM dumpsters d LEFT JOIN sizes s ON s.id = d.size_id
     WHERE d.status = 'on_site' AND d.retired = 0`,
  ).all().map((c) => ({
    number: c.number,
    sizeYards: c.size_yards ?? null,
    customerName: c.customer_name || "",
    address: c.address || "",
    daysOut: Math.max(0, daysBetween(c.dropped_at ? companyDate(c.dropped_at) : String(c.location_since).slice(0, 10), today)),
  })).sort((a, z) => z.daysOut - a.daysOut || String(a.number).localeCompare(String(z.number)));

  const loads = r.totals.dumps;
  return {
    ...r,
    period: b.period,
    today,
    selection: { date: b.date || null, month: b.month || null, year: b.year || null, from: b.from || null, to: b.to || null },
    through: b.through ?? null,
    nav: b.nav,
    byType,
    avgTonsPerLoad: loads ? round2(r.totals.tons / loads) : null,
    compare: {
      label: b.prevLabel,
      start: b.prev.start,
      end: addDays(b.prev.next, -1),
      jobs: p.totals.jobs,
      tons: p.totals.tons,
      dumps: p.totals.dumps,
      jobsPct: pctChange(r.totals.jobs, p.totals.jobs),
      tonsPct: pctChange(r.totals.tons, p.totals.tons),
      dumpsPct: pctChange(r.totals.dumps, p.totals.dumps),
    },
    chart: { unit, buckets: chart, note: chartNote },
    cansOut: { count: cans.length, cans },
  };
}

// ----- Load insights: average net tons by can size, heaviest sites, tons by landfill. Read-only. -----
function loadInsights(events) {
  const jobs = new Map(db.prepare("SELECT id, customer_id, customer_name, address, site_id, site_label, size_id, dumpster_id, released_dumpster_id FROM jobs").all().map((j) => [j.id, j]));
  const cans = new Map(db.prepare("SELECT id, size_id FROM dumpsters").all().map((d) => [d.id, d.size_id]));
  const trips = new Map(db.prepare("SELECT id, dumpster_id FROM dump_trips").all().map((t) => [t.id, t.dumpster_id]));
  const sizes = db.prepare("SELECT id, label, yards FROM sizes").all();
  const sizeById = new Map(sizes.map((s) => [s.id, s]));
  const siteLabel = new Map(db.prepare("SELECT id, label, address FROM customer_sites").all().map((x) => [x.id, x.label || x.address]));
  const bySize = new Map();
  const bySite = new Map();
  for (const ev of events) {
    const job = ev.jobId ? jobs.get(ev.jobId) : null;
    let sizeId = null;
    if (ev.tripId) sizeId = cans.get(trips.get(ev.tripId)) || null;
    if (!sizeId && job) sizeId = cans.get(job.dumpster_id) || cans.get(job.released_dumpster_id) || job.size_id || null;
    const sk = sizeId || "";
    const sr = bySize.get(sk) || { sizeId: sizeId || null, label: sizeId ? sizeById.get(sizeId)?.label || "Unknown size" : "Size not recorded", yards: sizeId ? sizeById.get(sizeId)?.yards ?? null : null, loads: 0, tons: 0 };
    sr.loads += 1;
    sr.tons += ev.tons;
    bySize.set(sk, sr);
    if (job) {
      const key = `${job.customer_id || String(job.customer_name || "").toLowerCase()}|${job.site_id || String(job.address || "").trim().toLowerCase()}`;
      const site = bySite.get(key) || { customerName: job.customer_name || "(no name)", site: job.site_label || siteLabel.get(job.site_id) || job.address || "", loads: 0, tons: 0 };
      site.loads += 1;
      site.tons += ev.tons;
      bySite.set(key, site);
    }
  }
  return {
    bySize: [...bySize.values()].map((r) => ({ ...r, tons: round2(r.tons), avgTons: r.loads ? round2(r.tons / r.loads) : null }))
      .sort((a, b) => (a.yards ?? 1e9) - (b.yards ?? 1e9) || a.label.localeCompare(b.label)),
    heaviestSites: [...bySite.values()].map((r) => ({ ...r, tons: round2(r.tons) }))
      .sort((a, b) => b.tons - a.tons || b.loads - a.loads).slice(0, 10),
  };
}

// The selected period (day/month/ytd/custom) with its insights, for the Reports page and exports.
export function periodWithInsights(query = {}) {
  const b = periodBounds(query, companyToday());
  const report = periodReport(query);
  const { events } = rangeReport(b.start, b.next, b.label);
  const ins = loadInsights(events);
  return { ...report, byMaterial: byMaterial(events), insights: { ...ins, byLandfill: report.facilities.map((f) => ({ name: f.name, dumps: f.dumps, tons: f.tons })) }, usage: dumpsterUsage(b.start, b.next) };
}

// ----- By material: net tons and loads per material hauled away. Loads with no material show as "Not recorded". -----
export function byMaterial(events) {
  const jobMaterial = new Map(db.prepare("SELECT id, material_id FROM jobs").all().map((j) => [j.id, j.material_id || null]));
  const names = new Map(db.prepare("SELECT id, name, sort_order, hidden FROM materials").all().map((m) => [m.id, m]));
  const rows = new Map();
  for (const ev of events) {
    const id = (ev.jobId && jobMaterial.get(ev.jobId)) || ev.tripMaterialId || "";
    const m = id ? names.get(id) : null;
    const key = m ? m.id : "";
    const row = rows.get(key) || { materialId: m ? m.id : null, name: m ? m.name : "Not recorded", hidden: m ? !!m.hidden : false, order: m ? m.sort_order : 1e9, loads: 0, tons: 0 };
    row.loads += 1;
    row.tons += ev.tons;
    rows.set(key, row);
  }
  const total = [...rows.values()].reduce((s, r) => s + r.tons, 0);
  return [...rows.values()]
    .map(({ order, ...r }) => ({ ...r, tons: round2(r.tons), avgTons: r.loads ? round2(r.tons / r.loads) : null, share: total ? Math.round((r.tons / total) * 1000) / 10 : null, order }))
    .sort((a, b) => (a.materialId ? 0 : 1) - (b.materialId ? 0 : 1) || b.tons - a.tons || a.order - b.order)
    .map(({ order, ...r }) => r);
}
