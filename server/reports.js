// Monthly operations report. Read-only. No billing: fees here are the dump/ticket fees the company paid.
import { db } from "./db.js";
import { COMPANY, addDays, companyDate, companyToday, httpError } from "./util.js";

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
  // Stored timestamps are UTC; widen the SQL window by a day each side, then filter by the company calendar day.
  const lo = `${addDays(start, -1)}T00:00:00.000Z`;
  const hi = `${addDays(next, 1)}T00:00:00.000Z`;

  const facilityName = new Map(db.prepare("SELECT id, name FROM facilities").all().map((f) => [f.id, f.name]));
  const siteLabelById = new Map(db.prepare("SELECT id, label, address FROM customer_sites").all().map((x) => [x.id, x.label || x.address]));
  const jobsById = new Map(db.prepare("SELECT id, customer_id, customer_name, job_type, facility_id, status, site_id, site_label, po_number FROM jobs").all().map((j) => [j.id, j]));

  // ----- dump events: one per dump trip, or per ticketed job, merged so nothing is counted twice -----
  const events = new Map();
  const trips = db.prepare("SELECT id, trip_date, facility_id, job_id, tonnage FROM dump_trips").all();
  const tripKey = new Map();
  for (const t of trips) {
    const key = t.job_id ? `job:${t.job_id}` : `trip:${t.id}`;
    tripKey.set(t.id, key);
    events.set(key, { key, date: t.trip_date, facilityId: t.facility_id, jobId: t.job_id, tripTons: Number(t.tonnage) || 0, ticketLb: 0, hasLb: false, fee: 0, tickets: 0 });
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
    month,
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
  };
}
