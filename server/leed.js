// LEED Construction & Demolition Waste Management report, CSV, and GC-ready PDF.
// Weights are net tons only. No billing or customer charges anywhere.
import { db } from "./db.js";
import { periodBounds } from "./reports.js";
import { buildPdf } from "./pdf.js";
import { companyDate, normAddress } from "./util.js";
import { listLeedDocuments } from "./leedDocs.js";

const TYPE_LABEL = { landfill: "Landfill", mrf: "Mixed C&D MRF", recycler: "Source-Separated Recycler", "": "Not specified" };
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const r1 = (n) => Math.round((Number(n) || 0) * 10) / 10;
const f2 = (n) => Number(n || 0).toFixed(2);
const f1 = (n) => Number(n || 0).toFixed(1);

function csvCell(v) {
  const s = String(v ?? "");
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function loadDiversionRates() {
  const facRows = db.prepare("SELECT id, name, facility_type, leed_certified, default_diversion_pct, cert_number, cert_expires, cert_filename FROM facilities").all();
  const facById = new Map();
  for (const r of facRows) {
    facById.set(r.id, {
      id: r.id,
      name: r.name,
      facilityType: r.facility_type || "",
      leedCertified: !!r.leed_certified,
      defaultDiversionPct: r.default_diversion_pct != null ? Number(r.default_diversion_pct) : null,
      certNumber: r.cert_number || "",
      certExpires: r.cert_expires || "",
      hasCertificate: !!r.cert_filename,
      materialDiversion: new Map(),
    });
  }
  for (const r of db.prepare("SELECT facility_id, material_id, diversion_pct FROM facility_material_rates WHERE diversion_pct IS NOT NULL").all()) {
    const f = facById.get(r.facility_id);
    if (f) f.materialDiversion.set(r.material_id, Number(r.diversion_pct));
  }
  return facById;
}

function resolveDiversionPct(fac, materialId) {
  if (!fac) return null;
  if (materialId && fac.materialDiversion.has(materialId)) return fac.materialDiversion.get(materialId);
  if (fac.defaultDiversionPct != null) return fac.defaultDiversionPct;
  return null;
}

export function leedReport(query = {}) {
  const period = String(query.period || "all").toLowerCase();
  let bounds = { period: "all", start: null, next: null, label: "All project dates", fileKey: "all-dates" };
  if (period !== "all") {
    const b = periodBounds({ ...query, period });
    bounds = { period: b.period, start: b.start, next: b.next, label: b.label, fileKey: b.fileKey };
  }

  const customerId = String(query.customerId || "").trim() || null;
  const siteId = String(query.siteId || "").trim() || null;

  const customers = db.prepare("SELECT id, name, company FROM customers ORDER BY name COLLATE NOCASE").all();
  const siteRows = db.prepare(`
    SELECT s.*, c.name AS customer_name
    FROM customer_sites s
    JOIN customers c ON c.id = s.customer_id
    ORDER BY s.leed_project DESC, (s.status = 'closed'), c.name COLLATE NOCASE, s.label COLLATE NOCASE
  `).all();
  const sites = siteRows.map((s) => ({
    id: s.id,
    customerId: s.customer_id,
    customerName: s.customer_name,
    label: s.label || s.address,
    address: s.address,
    status: s.status === "closed" ? "closed" : "active",
    leedProject: !!s.leed_project,
    leedProjectName: s.leed_project_name || "",
    leedProjectNumber: s.leed_project_number || "",
    leedTargetPct: s.leed_target_pct != null ? Number(s.leed_target_pct) : null,
  }));

  const selectedSite = siteId ? sites.find((s) => s.id === siteId) || null : null;
  const effectiveCustomerId = customerId || selectedSite?.customerId || null;
  const selectedCustomer = effectiveCustomerId ? customers.find((c) => c.id === effectiveCustomerId) || null : null;
  const selectedSiteNormAddr = selectedSite ? normAddress(selectedSite.address) : "";

  const facById = loadDiversionRates();
  const matById = new Map(db.prepare("SELECT id, name FROM materials").all().map((m) => [m.id, m.name]));
  const sizeById = new Map(db.prepare("SELECT id, label FROM sizes").all().map((s) => [s.id, s.label]));
  const jobsById = new Map(db.prepare("SELECT id, customer_id, customer_name, address, site_id, site_label, size_id, dumpster_id, facility_id, material_id, scheduled_date FROM jobs").all().map((j) => [j.id, j]));
  const canSizeById = new Map(db.prepare("SELECT id, size_id FROM dumpsters").all().map((d) => [d.id, d.size_id]));

  // Gather dump events (same deduplication pattern as server/reports.js: dump_trips + weight_tickets, net tons only).
  const events = new Map();
  const inRange = (d) => (!bounds.start || d >= bounds.start) && (!bounds.next || d < bounds.next);

  for (const t of db.prepare("SELECT id, trip_date, facility_id, dumpster_id, job_id, tonnage, material_id FROM dump_trips").all()) {
    if (!inRange(t.trip_date)) continue;
    const key = t.job_id ? `job:${t.job_id}` : `trip:${t.id}`;
    events.set(key, {
      key,
      date: t.trip_date,
      facilityId: t.facility_id || null,
      jobId: t.job_id || null,
      dumpsterId: t.dumpster_id || null,
      tripTons: Number(t.tonnage) || 0,
      ticketLb: 0,
      hasLb: false,
      ticketNumbers: [],
      materialId: t.material_id || null,
    });
  }

  for (const a of db.prepare("SELECT id, job_id, dump_trip_id, facility_id, ticket_number, net_lb, created_at FROM attachments WHERE kind = 'weight_ticket'").all()) {
    const job = a.job_id ? jobsById.get(a.job_id) : null;
    const d = job?.scheduled_date || companyDate(a.created_at);
    if (!inRange(d)) continue;
    const key = a.job_id ? `job:${a.job_id}` : (a.dump_trip_id ? `trip:${a.dump_trip_id}` : `att:${a.id}`);
    const ev = events.get(key) || {
      key,
      date: d,
      facilityId: a.facility_id || job?.facility_id || null,
      jobId: a.job_id || null,
      dumpsterId: job?.dumpster_id || null,
      tripTons: 0,
      ticketLb: 0,
      hasLb: false,
      ticketNumbers: [],
      materialId: null,
    };
    if (!ev.facilityId) ev.facilityId = a.facility_id || job?.facility_id || null;
    if (a.net_lb != null && Number(a.net_lb) > 0) {
      ev.ticketLb += Number(a.net_lb);
      ev.hasLb = true;
    }
    if (a.ticket_number) ev.ticketNumbers.push(String(a.ticket_number));
    events.set(key, ev);
  }

  const loads = [];
  const byMaterialMap = new Map();
  const byFacilityMap = new Map();

  for (const ev of events.values()) {
    const job = ev.jobId ? jobsById.get(ev.jobId) : null;
    if (effectiveCustomerId) {
      if (!job || job.customer_id !== effectiveCustomerId) continue;
    }
    if (selectedSite) {
      if (!job) continue;
      const matchesSite = job.site_id === selectedSite.id || (!job.site_id && selectedSiteNormAddr && normAddress(job.address) === selectedSiteNormAddr);
      if (!matchesSite) continue;
    }
    const netTons = ev.hasLb ? ev.ticketLb / 2000 : ev.tripTons;
    if (!(netTons > 0)) continue;

    const materialId = job?.material_id || ev.materialId || null;
    const materialName = materialId ? (matById.get(materialId) || "Unknown material") : "Not recorded";
    const fac = ev.facilityId ? facById.get(ev.facilityId) || null : null;
    const facilityName = fac?.name || "Unassigned facility";
    const sizeId = job?.size_id || (ev.dumpsterId ? canSizeById.get(ev.dumpsterId) : null) || null;
    const sizeLabel = sizeId ? (sizeById.get(sizeId) || "") : "";
    const diversionPct = resolveDiversionPct(fac, materialId);
    const rateMissing = diversionPct == null;
    const pct = rateMissing ? 0 : diversionPct;
    const divertedTons = netTons * (pct / 100);
    const landfilledTons = netTons - divertedTons;

    loads.push({
      date: ev.date,
      ticketNumber: [...new Set(ev.ticketNumbers)].join(", "),
      sizeLabel,
      materialId,
      materialName,
      facilityId: fac?.id || null,
      facilityName,
      netTons: r2(netTons),
      diversionPct: rateMissing ? null : r1(pct),
      divertedTons: r2(divertedTons),
      landfilledTons: r2(landfilledTons),
      rateMissing,
    });

    const mKey = materialId || "__none__";
    const mRow = byMaterialMap.get(mKey) || { materialId, name: materialName, loads: 0, totalTons: 0, divertedTons: 0, landfilledTons: 0 };
    mRow.loads += 1;
    mRow.totalTons += netTons;
    mRow.divertedTons += divertedTons;
    mRow.landfilledTons += landfilledTons;
    byMaterialMap.set(mKey, mRow);

    const fKey = fac?.id || "__none__";
    const fRow = byFacilityMap.get(fKey) || {
      facilityId: fac?.id || null,
      name: facilityName,
      facilityType: fac?.facilityType || "",
      facilityTypeLabel: TYPE_LABEL[fac?.facilityType || ""] || "Not specified",
      leedCertified: !!fac?.leedCertified,
      certNumber: fac?.certNumber || "",
      certExpires: fac?.certExpires || "",
      hasCertificate: !!fac?.hasCertificate,
      loads: 0,
      totalTons: 0,
      divertedTons: 0,
      landfilledTons: 0,
      rateMissing: false,
    };
    fRow.loads += 1;
    fRow.totalTons += netTons;
    fRow.divertedTons += divertedTons;
    fRow.landfilledTons += landfilledTons;
    if (rateMissing) fRow.rateMissing = true;
    byFacilityMap.set(fKey, fRow);
  }

  loads.sort((a, b) => a.date.localeCompare(b.date) || a.ticketNumber.localeCompare(b.ticketNumber));

  const totalRaw = loads.reduce((s, x) => s + x.netTons, 0);
  const divertedRaw = loads.reduce((s, x) => s + x.divertedTons, 0);
  const landfilledRaw = Math.max(0, totalRaw - divertedRaw);
  const overallPct = totalRaw > 0 ? r1((divertedRaw / totalRaw) * 100) : 0;
  const targetPct = selectedSite?.leedTargetPct ?? null;
  const targetMet = targetPct != null && totalRaw > 0 ? overallPct >= targetPct : null;
  const unratedLoads = loads.filter((l) => l.rateMissing).length;

  const byMaterial = [...byMaterialMap.values()]
    .map((m) => ({
      materialId: m.materialId,
      name: m.name,
      loads: m.loads,
      totalTons: r2(m.totalTons),
      divertedTons: r2(m.divertedTons),
      landfilledTons: r2(m.landfilledTons),
      diversionPct: m.totalTons > 0 ? r1((m.divertedTons / m.totalTons) * 100) : 0,
    }))
    .sort((a, b) => b.totalTons - a.totalTons || a.name.localeCompare(b.name));

  const byFacility = [...byFacilityMap.values()]
    .map((f) => ({
      ...f,
      totalTons: r2(f.totalTons),
      divertedTons: r2(f.divertedTons),
      landfilledTons: r2(f.landfilledTons),
      diversionPct: f.totalTons > 0 ? r1((f.divertedTons / f.totalTons) * 100) : 0,
    }))
    .sort((a, b) => b.totalTons - a.totalTons || a.name.localeCompare(b.name));

  return {
    period: bounds,
    project: {
      customerId: selectedCustomer?.id || null,
      customerName: selectedCustomer?.name || "All customers",
      siteId: selectedSite?.id || null,
      siteLabel: selectedSite?.label || "All job sites",
      siteAddress: selectedSite?.address || "",
      leedProject: !!selectedSite?.leedProject,
      leedProjectName: selectedSite?.leedProjectName || "",
      leedProjectNumber: selectedSite?.leedProjectNumber || "",
      leedTargetPct: targetPct,
    },
    summary: {
      loads: loads.length,
      totalTons: r2(totalRaw),
      divertedTons: r2(divertedRaw),
      landfilledTons: r2(landfilledRaw),
      diversionPct: overallPct,
      unratedLoads,
      targetPct,
      targetMet,
    },
    byMaterial,
    byFacility,
    loads,
    // Supporting paperwork: the selected site's documents, or every LEED project's documents when viewing all.
    documents: listLeedDocuments(selectedSite ? { siteId: selectedSite.id } : { leedOnly: true }).map((d) => ({
      id: d.id, siteId: d.siteId, title: d.title, docType: d.docType, docTypeLabel: d.docTypeLabel, docDate: d.docDate,
      projectName: d.projectName, projectNumber: d.projectNumber, customerName: d.customerName, byteSize: d.byteSize, createdAt: d.createdAt,
    })),
    filters: { customers, sites },
  };
}

export function leedCsv(report) {
  const p = report.project;
  const s = report.summary;
  const status = s.targetPct == null ? "" : (s.targetMet === null ? "No loads" : (s.targetMet ? "Meets target" : "Below target"));
  const rows = [
    ["LEED Construction & Demolition Waste Management Report"],
    ["Hauler", "Haul It All Pros (Puyallup, WA)"],
    ["Customer", p.customerName],
    ["Job site", p.siteLabel],
    ...(p.siteAddress ? [["Site address", p.siteAddress]] : []),
    ...(p.leedProjectName ? [["LEED project name", p.leedProjectName]] : []),
    ...(p.leedProjectNumber ? [["LEED project #", p.leedProjectNumber]] : []),
    ["Date range", report.period.label],
    [],
    ["Summary", "Net Tons", "Percent"],
    ["Total hauled", f2(s.totalTons), "100.0%"],
    ["Diverted (recycled/reused)", f2(s.divertedTons), `${f1(s.diversionPct)}%`],
    ["Landfilled", f2(s.landfilledTons), `${f1(s.totalTons > 0 ? 100 - s.diversionPct : 0)}%`],
    ...(s.targetPct != null ? [["LEED target", `${f1(s.targetPct)}%`, status]] : []),
    [],
    ["Load-by-Load Waste Ticket Log"],
    ["Date", "Ticket #", "Can size", "Material", "Facility", "Net Tons", "Diversion %", "Diverted Tons", "Landfilled Tons", "Notes"],
    ...report.loads.map((l) => [
      l.date,
      l.ticketNumber || "",
      l.sizeLabel || "",
      l.materialName,
      l.facilityName,
      f2(l.netTons),
      l.rateMissing ? "Rate not set" : `${f1(l.diversionPct)}%`,
      f2(l.divertedTons),
      f2(l.landfilledTons),
      l.rateMissing ? "Facility diversion % not set" : "",
    ]),
  ];
  return `\ufeff${rows.map((r) => r.map(csvCell).join(",")).join("\r\n")}\r\n`;
}

export function leedPdf(report) {
  const p = report.project;
  const s = report.summary;
  const targetLine = s.targetPct != null
    ? `Target: ${f1(s.targetPct)}% (${s.targetMet === null ? "No loads" : s.targetMet ? "PASS - Meets Target" : "BELOW TARGET"})`
    : "";
  const summaryLines = [
    { text: `Customer: ${p.customerName}   |   Job site: ${p.siteLabel}`, bold: true },
    ...(p.siteAddress ? [`Site address: ${p.siteAddress}`] : []),
    ...(p.leedProjectName || p.leedProjectNumber ? [`LEED Project: ${p.leedProjectName || p.siteLabel}${p.leedProjectNumber ? `   |   Project #: ${p.leedProjectNumber}` : ""}`] : []),
    `Reporting period: ${report.period.label}`,
    {
      text: `Total Net Tons: ${f2(s.totalTons)} t   |   Diverted: ${f2(s.divertedTons)} t (${f1(s.diversionPct)}%)   |   Landfilled: ${f2(s.landfilledTons)} t${targetLine ? `   |   ${targetLine}` : ""}`,
      bold: true,
    },
    ...(s.unratedLoads ? [`Note: ${s.unratedLoads} load(s) dumped at facilities with no diversion rate set (counted as 0% diverted).`] : []),
  ];

  return buildPdf({
    title: "LEED C&D Waste Diversion Report",
    subtitle: "Haul It All Pros - Puyallup, WA",
    summaryLines,
    sections: [
      {
        heading: "Breakdown by Material (Net Tons)",
        columns: ["Material", "Loads", "Total (t)", "Diverted (t)", "Landfill (t)", "Diversion %"],
        rows: report.byMaterial.map((m) => [m.name, m.loads, f2(m.totalTons), f2(m.divertedTons), f2(m.landfilledTons), `${f1(m.diversionPct)}%`]),
        footer: report.byMaterial.length ? ["Total", s.loads, f2(s.totalTons), f2(s.divertedTons), f2(s.landfilledTons), `${f1(s.diversionPct)}%`] : null,
      },
      {
        heading: "Receiving Facilities & Certifications",
        columns: ["Facility", "Type", "Permit / Cert #", "Loads", "Net Tons", "Diversion %", "Cert"],
        rows: report.byFacility.map((f) => [
          f.name,
          f.facilityTypeLabel,
          f.certNumber || "-",
          f.loads,
          f2(f.totalTons),
          f.rateMissing ? "Not set" : `${f1(f.diversionPct)}%`,
          f.hasCertificate ? "On file" : "-",
        ]),
      },
      ...((report.documents || []).length ? [{
        heading: "Supporting LEED Paperwork",
        columns: ["Date", "Title", "Type", "Project"],
        rows: report.documents.map((d) => [d.docDate || String(d.createdAt || "").slice(0, 10) || "-", d.title, d.docTypeLabel, `${d.projectName || ""}${d.projectNumber ? ` (#${d.projectNumber})` : ""}`]),
      }] : []),
      {
        heading: "Load-by-Load Waste Ticket Log (Net Tons)",
        columns: ["Date", "Ticket #", "Material", "Facility", "Net (t)", "Div %", "Div (t)", "LF (t)"],
        rows: report.loads.map((l) => [
          l.date,
          l.ticketNumber || "-",
          l.materialName,
          l.facilityName,
          f2(l.netTons),
          l.rateMissing ? "N/A" : `${f1(l.diversionPct)}%`,
          f2(l.divertedTons),
          f2(l.landfilledTons),
        ]),
      },
    ],
    footerNote: "Prepared by Haul It All Pros (Puyallup, WA) - Weights in net tons from scale tickets.\nSignature / Attestation: _______________________________________    Date: _______________",
  });
}
