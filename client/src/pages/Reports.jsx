import { poText } from "../po.js";
import { Fragment, useEffect, useRef, useState } from "react";
import { api } from "../api.js";
import { JOB_TYPES, jobLabel } from "../model.js";

function csvCell(value) {
  const text = String(value ?? "");
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

// Download the whole selected period as one CSV or one PDF (both need the office login).
function ExportLinks({ query }) {
  return (
    <span className="export-links no-print">
      <a className="btn secondary" href={`/api/reports/export.csv?${query}`} download>CSV</a>
      <a className="btn secondary" href={`/api/reports/export.pdf?${query}`} download>PDF</a>
    </span>
  );
}

const tons2 = (n) => (n == null ? "—" : `${Number(n).toFixed(2)} t`);

// Net tons and loads hauled away by material, for the selected period.
function ByMaterial({ rows, label, fileKey }) {
  const top = Math.max(0.01, ...rows.map((x) => x.tons));
  return (
    <section className="report-card by-material" aria-label="By material">
      <div className="report-card-head">
        <h2>By material</h2>
        <button className="btn secondary tiny no-print" type="button" disabled={!rows.length} onClick={() => downloadCsv(`haul-by-material-${fileKey}.csv`, ["Material", "Loads", "Tons", "Avg net tons"], rows.map((x) => [x.name, x.loads, x.tons.toFixed(2), x.avgTons == null ? "" : x.avgTons.toFixed(2)]))}>Export CSV</button>
      </div>
      <p className="muted">Net tons hauled away, by the material the driver picked for each load · {label}</p>
      {rows.length ? (
        <div className="table-wrap">
          <table className="report-table">
            <thead><tr><th scope="col">Material</th><th scope="col" className="num">Loads</th><th scope="col" className="num">Tons</th><th scope="col" className="num">Avg net tons</th></tr></thead>
            <tbody>{rows.map((x) => (
              <tr key={x.materialId || "none"} className={x.materialId ? "" : "not-recorded"}>
                <th scope="row">{x.name}{x.hidden ? <span className="muted"> (hidden)</span> : null}<div className="bar" aria-hidden="true"><i style={{ width: `${Math.max(2, (x.tons / top) * 100)}%` }} /></div></th>
                <td className="num">{x.loads}</td><td className="num">{tons2(x.tons)}</td><td className="num"><strong>{tons2(x.avgTons)}</strong></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      ) : <p className="muted">No loads with tons in this period.</p>}
    </section>
  );
}

function LoadInsights({ insights, label, fileKey }) {
  const { bySize, heaviestSites, byLandfill } = insights;
  const topSite = Math.max(0.01, ...heaviestSites.map((x) => x.tons));
  return (
    <section className="load-insights" aria-label="Load insights">
      <h2 className="report-title insights-title">Load insights · {label}</h2>
      <section className="report-card">
        <div className="report-card-head">
          <h2>Average net tons by can size</h2>
          <button className="btn secondary tiny no-print" type="button" disabled={!bySize.length} onClick={() => downloadCsv(`haul-avg-tons-by-size-${fileKey}.csv`, ["Can size", "Loads", "Tons", "Avg net tons"], bySize.map((x) => [x.label, x.loads, x.tons.toFixed(2), x.avgTons == null ? "" : x.avgTons.toFixed(2)]))}>Export CSV</button>
        </div>
        {bySize.length ? (
          <div className="table-wrap">
            <table className="report-table">
              <thead><tr><th scope="col">Can size</th><th scope="col" className="num">Loads</th><th scope="col" className="num">Tons</th><th scope="col" className="num">Avg net tons</th></tr></thead>
              <tbody>{bySize.map((x) => <tr key={x.sizeId || "none"}><th scope="row">{x.label}</th><td className="num">{x.loads}</td><td className="num">{tons2(x.tons)}</td><td className="num"><strong>{tons2(x.avgTons)}</strong></td></tr>)}</tbody>
            </table>
          </div>
        ) : <p className="muted">No loads with tons in this period.</p>}
      </section>
      <section className="report-card">
        <div className="report-card-head">
          <h2>Heaviest sites</h2>
          <button className="btn secondary tiny no-print" type="button" disabled={!heaviestSites.length} onClick={() => downloadCsv(`haul-heaviest-sites-${fileKey}.csv`, ["Customer", "Site", "Loads", "Tons"], heaviestSites.map((x) => [x.customerName, x.site, x.loads, x.tons.toFixed(2)]))}>Export CSV</button>
        </div>
        {heaviestSites.length ? (
          <div className="table-wrap">
            <table className="report-table">
              <thead><tr><th scope="col">Customer · site</th><th scope="col" className="num">Loads</th><th scope="col" className="num">Tons</th></tr></thead>
              <tbody>{heaviestSites.map((x) => (
                <tr key={`${x.customerName}|${x.site}`}><th scope="row">{x.customerName}<div className="muted">{x.site}</div><div className="bar" aria-hidden="true"><i style={{ width: `${Math.max(2, (x.tons / topSite) * 100)}%` }} /></div></th><td className="num">{x.loads}</td><td className="num">{tons2(x.tons)}</td></tr>
              ))}</tbody>
            </table>
          </div>
        ) : <p className="muted">No site loads with tons in this period.</p>}
      </section>
      <section className="report-card">
        <div className="report-card-head">
          <h2>Tons by landfill</h2>
          <button className="btn secondary tiny no-print" type="button" disabled={!byLandfill.length} onClick={() => downloadCsv(`haul-tons-by-landfill-${fileKey}.csv`, ["Landfill / dump", "Dumps", "Tons"], byLandfill.map((x) => [x.name, x.dumps, x.tons.toFixed(2)]))}>Export CSV</button>
        </div>
        {byLandfill.length ? (
          <div className="table-wrap">
            <table className="report-table">
              <thead><tr><th scope="col">Landfill / dump</th><th scope="col" className="num">Dumps</th><th scope="col" className="num">Tons</th></tr></thead>
              <tbody>{byLandfill.map((x) => <tr key={x.name}><th scope="row">{x.name}</th><td className="num">{x.dumps}</td><td className="num">{tons2(x.tons)}</td></tr>)}</tbody>
            </table>
          </div>
        ) : <p className="muted">No dumps in this period.</p>}
      </section>
    </section>
  );
}

const dayCount = (n, unknown) => (unknown ? `${n}*` : String(n));

function DumpsterUsage({ usage, label, fileKey }) {
  if (!usage) return null;
  const { fleet, bySize, leastUsed, cans, notes, definitions } = usage;
  const share = fleet.inUseShare == null ? "No data" : `${Number(fleet.inUseShare).toFixed(1)}%`;
  return (
    <section className="report-card dumpster-usage" aria-label="Dumpster usage">
      <div className="report-card-head">
        <h2>Dumpster usage</h2>
        <button className="btn secondary tiny no-print" type="button" disabled={!cans.length} onClick={() => downloadCsv(`haul-dumpster-usage-${fileKey}.csv`, ["Can", "Size", "Loads", "Days on site", "Days idle", "Days in shop", "Days at dump", "Days unknown"], cans.map((c) => [c.number, c.sizeLabel, c.loads, c.onSiteDays, c.idleDays, c.shopDays, c.dumpDays, c.unknownDays]))}>Export CSV</button>
      </div>
      <p className="muted">Whether the cans are working hard enough to turn faster, or sitting idle · {label}</p>
      {!usage.historyComplete ? (
        <p className="banner usage-warn" role="status">
          Some location history is missing for this period. Unknown days are not counted as idle, and the in-use share uses only days we can account for.
        </p>
      ) : null}
      <div className="report-totals usage-totals" aria-label="Fleet usage">
        <div className="stat"><span>Can-days in use</span><strong>{share}</strong><small>{fleet.inUseShareNote}{fleet.unknownDays ? ` · ${fleet.unknownDays} unknown` : ""}</small></div>
        <div className="stat"><span>Avg loads per can</span><strong>{fleet.avgLoads == null ? "—" : Number(fleet.avgLoads).toFixed(2)}</strong><small>{fleet.loads} loads · {fleet.cans} cans</small></div>
        <div className="stat"><span>On site / idle days</span><strong>{fleet.onSiteDays} / {fleet.idleDays}</strong><small>{fleet.shopDays} shop · {fleet.dumpDays} at dump</small></div>
      </div>
      {notes?.length ? <ul className="usage-notes">{notes.map((n) => <li key={n}>{n}</li>)}</ul> : null}

      {leastUsed.length ? (
        <div className="usage-least">
          <h3>Least used cans</h3>
          <p className="muted">Fewest loads first, then fewest days on site. These are the cans to turn faster before buying more.</p>
          <ol>
            {leastUsed.map((c) => (
              <li key={c.id}><strong>{c.number}</strong> · {c.sizeLabel} · {c.loads} {c.loads === 1 ? "load" : "loads"} · {c.onSiteDays} on site · {c.idleDays} idle{c.unknownDays ? ` · ${c.unknownDays} unknown` : ""}</li>
            ))}
          </ol>
        </div>
      ) : null}

      <h3>By can size</h3>
      {bySize.length ? (
        <ul className="usage-size-list">
          {bySize.map((x) => (
            <li key={x.sizeId || "none"}>
              <strong>{x.label}</strong>
              <span>{x.cans} {x.cans === 1 ? "can" : "cans"} · {x.loads} {x.loads === 1 ? "load" : "loads"} · avg {x.avgLoads == null ? "—" : x.avgLoads.toFixed(2)}</span>
              <span>{dayCount(x.onSiteDays, x.unknownDays)} on site · {dayCount(x.idleDays, x.unknownDays)} idle · {x.inUseShare == null ? "—" : `${x.inUseShare.toFixed(1)}%`} in use{x.unknownDays ? ` · ${x.unknownDays} unknown` : ""}</span>
            </li>
          ))}
        </ul>
      ) : <p className="muted">No cans counted in this period.</p>}

      <h3>Each can</h3>
      <p className="muted">Least used first. Days on site and idle are end-of-day counts. Unknown days are listed when history is missing.</p>
      {cans.length ? (
        <ul className="usage-can-list">
          {cans.map((c) => (
            <li key={c.id} className={c.loads === 0 ? "least-used" : ""}>
              <strong>{c.number}</strong> <span className="muted">{c.sizeLabel}</span>{c.retired ? <span className="muted"> · retired</span> : null}
              {c.addedOn ? <div className="muted">Added {c.addedOn}</div> : null}
              <div className="usage-can-metrics">
                <span><b>{c.loads}</b> {c.loads === 1 ? "load" : "loads"}</span>
                <span><b>{c.onSiteDays}</b> on site</span>
                <span><b>{c.idleDays}</b> idle</span>
                {c.shopDays ? <span><b>{c.shopDays}</b> shop</span> : null}
                {c.dumpDays ? <span><b>{c.dumpDays}</b> at dump</span> : null}
                {c.unknownDays ? <span><b>{c.unknownDays}</b> unknown</span> : null}
              </div>
            </li>
          ))}
        </ul>
      ) : <p className="muted">No cans counted in this period.</p>}

      <details className="usage-defs">
        <summary>How these numbers are counted</summary>
        <dl>
          {definitions.map((d) => (
            <div key={d.id}><dt>{d.label}</dt><dd>{d.text}</dd></div>
          ))}
        </dl>
        {usage.trackedFrom ? <p className="muted">Day-by-day status tracking started {usage.trackedFrom}. Earlier days use finished jobs, manual location changes, and each can's drop or yard date. Missing stretches stay unknown.</p> : null}
      </details>
    </section>
  );
}

function downloadCsv(filename, header, rows) {
  const body = [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n");
  const blob = new Blob([`\ufeff${body}\r\n`], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const tons = (n) => Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (n) => Number(n || 0).toLocaleString("en-US", { style: "currency", currency: "USD" });

function shiftMonth(month, delta) {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

export default function Reports() {
  const [period, setPeriod] = useState("month"); // month = the report as it has always been
  return (
    <>
      <PeriodTabs period={period} onChange={setPeriod} />
      {period === "leed" ? <LeedReport /> : period === "month" ? <MonthlyReport /> : <PeriodReport period={period} />}
    </>
  );
}

const PERIODS = [["day", "Day"], ["month", "Month"], ["ytd", "YTD"], ["custom", "Custom range"], ["leed", "LEED Diversion"]];

function PeriodTabs({ period, onChange }) {
  return (
    <div className="period-tabs no-print" role="group" aria-label="Report period">
      {PERIODS.map(([id, label]) => (
        <button key={id} type="button" className={period === id ? "on" : ""} aria-pressed={period === id} onClick={() => onChange(id)}>{label}</button>
      ))}
    </div>
  );
}

function MonthlyReport() {
  const [month, setMonth] = useState(""); // "" = the current month in company time, chosen by the server
  const [report, setReport] = useState(null);
  const [error, setError] = useState("");
  const [insights, setInsights] = useState(null);
  const [byMaterial, setByMaterial] = useState(null);
  useEffect(() => {
    let alive = true;
    setInsights(null);
    setByMaterial(null);
    api(`/api/reports/period?period=month${month ? `&month=${month}` : ""}`).then((d) => { if (alive) { setInsights(d.report.insights); setByMaterial(d.report.byMaterial || []); } }).catch(() => {});
    return () => { alive = false; };
  }, [month]);
  useEffect(() => {
    let alive = true;
    setError("");
    api(`/api/reports/monthly${month ? `?month=${month}` : ""}`)
      .then((d) => { if (alive) setReport(d.report); })
      .catch((e) => { if (alive) setError(e.message); });
    return () => { alive = false; };
  }, [month]);

  if (error && !report) return <p className="error">{error}</p>;
  if (!report) return <p className="loading">Loading the report…</p>;
  const { totals, facilities, customers, typeOrder } = report;
  const topTons = Math.max(0.01, ...facilities.map((f) => f.tons));

  return (
    <div className="report">
      <div className="page-head no-print">
        <div>
          <h1>Monthly report</h1>
          <p>What the yard did in a month. Dump fees here are what you paid at the scale. Nothing on this page bills a customer.</p>
        </div>
        <div className="page-actions report-controls">
          <button className="btn secondary" type="button" aria-label="Previous month" onClick={() => setMonth(shiftMonth(report.month, -1))}>‹</button>
          <input className="month-input" type="month" aria-label="Report month" value={report.month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
          <button className="btn secondary" type="button" aria-label="Next month" onClick={() => setMonth(shiftMonth(report.month, 1))}>›</button>
          <button className="btn" type="button" onClick={() => window.print()}>Print</button>
          <ExportLinks query={`period=month&month=${report.month}`} />
        </div>
      </div>
      <div className="print-only report-print-head">
        <img src="/brand/hiap-logo.png" alt="Haul It All Pros" width="120" height="42" />
        <h1>Monthly report: {report.label}</h1>
      </div>
      {error ? <p className="error">{error}</p> : null}
      <h2 className="report-title">{report.label}</h2>

      <section className="report-totals" aria-label="Totals">
        <div className="stat"><span>Jobs completed</span><strong>{totals.jobs}</strong></div>
        <div className="stat"><span>Tons hauled</span><strong>{tons(totals.tons)}</strong></div>
        <div className="stat"><span>Dumps</span><strong>{totals.dumps}</strong></div>
        <div className="stat"><span>Hourly trucking</span><strong>{tons(totals.hourlyHours)} hrs</strong></div>
        <div className="stat"><span>Avg days on site</span><strong>{totals.avgDaysOnSite == null ? "No data" : totals.avgDaysOnSite.toFixed(1)}</strong><small>{totals.cansPickedUp ? `${totals.cansWithDays} of ${totals.cansPickedUp} cans picked up` : "No cans picked up"}</small></div>
        <div className="stat"><span>Ticket fees paid</span><strong>{money(totals.ticketFees)}</strong><small>{totals.tickets} {totals.tickets === 1 ? "ticket" : "tickets"}</small></div>
      </section>
      {totals.stillOpen ? <p className="muted report-note">{totals.stillOpen} more {totals.stillOpen === 1 ? "job is" : "jobs are"} still scheduled this month and not counted yet.</p> : null}
      {totals.cansPickedUp > totals.cansWithDays ? <p className="muted report-note">Days on site is recorded when a can is picked up. {totals.cansPickedUp - totals.cansWithDays} earlier pickup{totals.cansPickedUp - totals.cansWithDays === 1 ? " has" : "s have"} no drop date on file.</p> : null}

      <section className="report-card">
        <div className="report-card-head">
          <h2>Tons and ticket fees by facility</h2>
          <button className="btn secondary tiny no-print" type="button" disabled={!facilities.length} onClick={() => downloadCsv(`haul-facilities-${report.month}.csv`, ["Facility", "Tickets", "Dumps", "Tons", "Ticket fees"], facilities.map((f) => [f.name, f.tickets, f.dumps, f.tons.toFixed(2), f.fees.toFixed(2)]))}>Export CSV</button>
        </div>
        {facilities.length ? (
          <div className="table-wrap">
            <table className="report-table">
              <thead><tr><th scope="col">Facility</th><th scope="col" className="num">Tickets</th><th scope="col" className="num">Dumps</th><th scope="col" className="num">Tons</th><th scope="col" className="num">Ticket fees</th></tr></thead>
              <tbody>
                {facilities.map((f) => (
                  <tr key={f.facilityId || "none"}>
                    <th scope="row">{f.name}<div className="bar" aria-hidden="true"><i style={{ width: `${Math.max(2, (f.tons / topTons) * 100)}%` }} /></div></th>
                    <td className="num">{f.tickets}</td><td className="num">{f.dumps}</td><td className="num">{tons(f.tons)}</td><td className="num">{money(f.fees)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr><th scope="row">Total</th><td className="num">{totals.tickets}</td><td className="num">{totals.dumps}</td><td className="num">{tons(totals.tons)}</td><td className="num">{money(totals.ticketFees)}</td></tr></tfoot>
            </table>
          </div>
        ) : <p className="muted">No dumps recorded in {report.label}.</p>}
      </section>

      <section className="report-card">
        <div className="report-card-head">
          <h2>Jobs by customer</h2>
          <button className="btn secondary tiny no-print" type="button" disabled={!customers.length} onClick={() => downloadCsv(`haul-customers-${report.month}.csv`, ["Customer", "Jobs", ...typeOrder.map(jobLabel), "Tons"], customers.map((c) => [c.name, c.jobs, ...typeOrder.map((t) => c.types[t] || 0), c.tons.toFixed(2)]))}>Export CSV</button>
        </div>
        {customers.length ? (
          <div className="table-wrap">
            <table className="report-table">
              <thead>
                <tr>
                  <th scope="col">Customer</th><th scope="col" className="num">Jobs</th>
                  {JOB_TYPES.map((t) => <th scope="col" className="num" key={t.id}>{t.label}</th>)}
                  <th scope="col" className="num">Tons</th>
                </tr>
              </thead>
              <tbody>
                {customers.map((c) => (
                  <tr key={c.customerId || c.name}>
                    <th scope="row">{c.name}</th><td className="num"><strong>{c.jobs}</strong></td>
                    {JOB_TYPES.map((t) => <td className="num" key={t.id}>{c.types[t.id] || "–"}</td>)}
                    <td className="num">{tons(c.tons)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="muted">No completed jobs in {report.label}.</p>}
      </section>
      <section className="report-card">
        <div className="report-card-head">
          <h2>Jobs by site and PO #</h2>
          <button className="btn secondary tiny no-print" type="button" disabled={!customers.length} onClick={() => downloadCsv(`haul-sites-po-${report.month}.csv`, ["Customer", "Site", "PO #", "Jobs", "Tons"], customers.flatMap((c) => (c.sites || []).map((x) => [c.name, x.label || "(no site)", x.poNumber || "", x.jobs, x.tons.toFixed(2)])))}>Export CSV</button>
        </div>
        {customers.length ? (
          <div className="table-wrap">
            <table className="report-table site-report">
              <thead>
                <tr><th scope="col">Customer / site · PO #</th><th scope="col" className="num">Jobs</th><th scope="col" className="num">Tons</th></tr>
              </thead>
              <tbody>
                {customers.map((c) => (
                  <Fragment key={c.customerId || c.name}>
                    <tr className="site-report-customer"><th scope="row">{c.name}</th><td className="num"><strong>{c.jobs}</strong></td><td className="num">{tons(c.tons)}</td></tr>
                    {(c.sites || []).map((x) => (
                      <tr key={`${x.siteId}|${x.poNumber}`} className="site-report-row">
                        <td>{x.label || <span className="muted">(no site)</span>}{" "}{x.poNumber ? <span className="po-chip">{poText(x.poNumber)}</span> : <span className="muted">no PO</span>}</td>
                        <td className="num">{x.jobs}</td><td className="num">{tons(x.tons)}</td>
                      </tr>
                    ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="muted">No completed jobs in {report.label}.</p>}
      </section>
      {byMaterial ? <ByMaterial rows={byMaterial} label={report.label} fileKey={report.month || "month"} /> : null}
      {insights ? <LoadInsights insights={insights} label={report.label} fileKey={report.month} /> : null}
      {report.usage ? <DumpsterUsage usage={report.usage} label={report.label} fileKey={report.month || "month"} /> : null}
      <p className="muted report-note">Report days use Pacific time. Generated {new Date(report.generatedAt).toLocaleString("en-US", { timeZone: report.timezone, dateStyle: "medium", timeStyle: "short" })}.</p>
    </div>
  );
}

// ---------- Day / YTD / Custom range: the same sections as the monthly report, for the chosen days ----------
const PERIOD_WORD = { day: "Daily", ytd: "Year-to-date", custom: "Custom range" };

function periodQuery(period, sel) {
  const q = new URLSearchParams({ period });
  if (period === "day" && sel.date) q.set("date", sel.date);
  if (period === "ytd" && sel.year) q.set("year", String(sel.year));
  if (period === "custom") { if (sel.from) q.set("from", sel.from); if (sel.to) q.set("to", sel.to); }
  return q.toString();
}

function PeriodReport({ period }) {
  const [sel, setSel] = useState({});
  const [report, setReport] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => { setSel({}); setReport(null); }, [period]);
  useEffect(() => {
    let alive = true;
    setError("");
    api(`/api/reports/period?${periodQuery(period, sel)}`)
      .then((d) => { if (alive) setReport(d.report); })
      .catch((e) => { if (alive) setError(e.message); });
    return () => { alive = false; };
  }, [period, sel]);

  if (error && !report) return <p className="error">{error}</p>;
  if (!report || report.period !== period) return <p className="loading">Loading the report…</p>;
  const { totals, facilities, customers, typeOrder, compare, chart, cansOut, byType } = report;
  const topTons = Math.max(0.01, ...facilities.map((f) => f.tons));
  const fileKey = period === "day" ? report.selection.date : period === "ytd" ? `ytd-${report.selection.year}` : `${report.selection.from}-to-${report.selection.to}`;
  const word = PERIOD_WORD[period];
  const when = period === "day" ? "on" : "in";

  return (
    <div className="report">
      <div className="page-head no-print">
        <div>
          <h1>{word} report</h1>
          <p>What the yard did {period === "day" ? "on a day" : period === "ytd" ? "this year so far" : "over the days you pick"}. Dump fees here are what you paid at the scale. Nothing on this page bills a customer.</p>
        </div>
        <div className="page-actions report-controls period-controls">
          <PeriodNav period={period} report={report} setSel={setSel} />
          <button className="btn" type="button" onClick={() => window.print()}>Print</button>
          <ExportLinks query={periodQuery(period, sel)} />
        </div>
      </div>
      <div className="print-only report-print-head">
        <img src="/brand/hiap-logo.png" alt="Haul It All Pros" width="120" height="42" />
        <h1>{word} report: {report.label}</h1>
      </div>
      {error ? <p className="error">{error}</p> : null}
      <h2 className="report-title">{report.label}</h2>
      {period === "ytd" && report.through ? <p className="muted report-note">January 1 to {new Date(`${report.through}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "long", day: "numeric", year: "numeric" })}.</p> : null}

      <section className="report-totals" aria-label="Totals">
        <div className="stat"><span>Jobs completed</span><strong>{totals.jobs}</strong><Compare pct={compare.jobsPct} now={totals.jobs} before={compare.jobs} label={compare.label} /></div>
        <div className="stat"><span>Tons hauled</span><strong>{tons(totals.tons)}</strong><Compare pct={compare.tonsPct} now={totals.tons} before={compare.tons} label={compare.label} /></div>
        <div className="stat"><span>Dumps</span><strong>{totals.dumps}</strong><Compare pct={compare.dumpsPct} now={totals.dumps} before={compare.dumps} label={compare.label} /></div>
        <div className="stat"><span>Hourly trucking</span><strong>{tons(totals.hourlyHours)} hrs</strong></div>
        <div className="stat"><span>Avg days on site</span><strong>{totals.avgDaysOnSite == null ? "No data" : totals.avgDaysOnSite.toFixed(1)}</strong><small>{totals.cansPickedUp ? `${totals.cansWithDays} of ${totals.cansPickedUp} cans picked up` : "No cans picked up"}</small></div>
        <div className="stat"><span>Ticket fees paid</span><strong>{money(totals.ticketFees)}</strong><small>{totals.tickets} {totals.tickets === 1 ? "ticket" : "tickets"}</small></div>
      </section>
      {totals.stillOpen ? <p className="muted report-note">{totals.stillOpen} more {totals.stillOpen === 1 ? "job is" : "jobs are"} still scheduled {when} {period === "day" ? "this day" : "this period"} and not counted yet.</p> : null}
      {totals.cansPickedUp > totals.cansWithDays ? <p className="muted report-note">Days on site is recorded when a can is picked up. {totals.cansPickedUp - totals.cansWithDays} earlier pickup{totals.cansPickedUp - totals.cansWithDays === 1 ? " has" : "s have"} no drop date on file.</p> : null}

      <section className="report-card">
        <div className="report-card-head">
          <h2>Tons and ticket fees by facility</h2>
          <button className="btn secondary tiny no-print" type="button" disabled={!facilities.length} onClick={() => downloadCsv(`haul-facilities-${fileKey}.csv`, ["Facility", "Tickets", "Dumps", "Tons", "Ticket fees"], facilities.map((f) => [f.name, f.tickets, f.dumps, f.tons.toFixed(2), f.fees.toFixed(2)]))}>Export CSV</button>
        </div>
        {facilities.length ? (
          <div className="table-wrap">
            <table className="report-table">
              <thead><tr><th scope="col">Facility</th><th scope="col" className="num">Tickets</th><th scope="col" className="num">Dumps</th><th scope="col" className="num">Tons</th><th scope="col" className="num">Ticket fees</th></tr></thead>
              <tbody>
                {facilities.map((f) => (
                  <tr key={f.facilityId || "none"}>
                    <th scope="row">{f.name}<div className="bar" aria-hidden="true"><i style={{ width: `${Math.max(2, (f.tons / topTons) * 100)}%` }} /></div></th>
                    <td className="num">{f.tickets}</td><td className="num">{f.dumps}</td><td className="num">{tons(f.tons)}</td><td className="num">{money(f.fees)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr><th scope="row">Total</th><td className="num">{totals.tickets}</td><td className="num">{totals.dumps}</td><td className="num">{tons(totals.tons)}</td><td className="num">{money(totals.ticketFees)}</td></tr></tfoot>
            </table>
          </div>
        ) : <p className="muted">No dumps recorded {when} {report.label}.</p>}
      </section>

      <section className="report-card">
        <div className="report-card-head">
          <h2>Jobs by customer</h2>
          <button className="btn secondary tiny no-print" type="button" disabled={!customers.length} onClick={() => downloadCsv(`haul-customers-${fileKey}.csv`, ["Customer", "Jobs", ...typeOrder.map(jobLabel), "Tons"], customers.map((c) => [c.name, c.jobs, ...typeOrder.map((t) => c.types[t] || 0), c.tons.toFixed(2)]))}>Export CSV</button>
        </div>
        {customers.length ? (
          <div className="table-wrap">
            <table className="report-table">
              <thead>
                <tr>
                  <th scope="col">Customer</th><th scope="col" className="num">Jobs</th>
                  {JOB_TYPES.map((t) => <th scope="col" className="num" key={t.id}>{t.label}</th>)}
                  <th scope="col" className="num">Tons</th>
                </tr>
              </thead>
              <tbody>
                {customers.map((c) => (
                  <tr key={c.customerId || c.name}>
                    <th scope="row">{c.name}</th><td className="num"><strong>{c.jobs}</strong></td>
                    {JOB_TYPES.map((t) => <td className="num" key={t.id}>{c.types[t.id] || "–"}</td>)}
                    <td className="num">{tons(c.tons)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="muted">No completed jobs {when} {report.label}.</p>}
      </section>
      <section className="report-card">
        <div className="report-card-head">
          <h2>Jobs by site and PO #</h2>
          <button className="btn secondary tiny no-print" type="button" disabled={!customers.length} onClick={() => downloadCsv(`haul-sites-po-${fileKey}.csv`, ["Customer", "Site", "PO #", "Jobs", "Tons"], customers.flatMap((c) => (c.sites || []).map((x) => [c.name, x.label || "(no site)", x.poNumber || "", x.jobs, x.tons.toFixed(2)])))}>Export CSV</button>
        </div>
        {customers.length ? (
          <div className="table-wrap">
            <table className="report-table site-report">
              <thead>
                <tr><th scope="col">Customer / site · PO #</th><th scope="col" className="num">Jobs</th><th scope="col" className="num">Tons</th></tr>
              </thead>
              <tbody>
                {customers.map((c) => (
                  <Fragment key={c.customerId || c.name}>
                    <tr className="site-report-customer"><th scope="row">{c.name}</th><td className="num"><strong>{c.jobs}</strong></td><td className="num">{tons(c.tons)}</td></tr>
                    {(c.sites || []).map((x) => (
                      <tr key={`${x.siteId}|${x.poNumber}`} className="site-report-row">
                        <td>{x.label || <span className="muted">(no site)</span>}{" "}{x.poNumber ? <span className="po-chip">{poText(x.poNumber)}</span> : <span className="muted">no PO</span>}</td>
                        <td className="num">{x.jobs}</td><td className="num">{tons(x.tons)}</td>
                      </tr>
                    ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="muted">No completed jobs {when} {report.label}.</p>}
      </section>

      <PeriodExtras report={report} byType={byType} chart={chart} cansOut={cansOut} fileKey={fileKey} />
      {report.byMaterial ? <ByMaterial rows={report.byMaterial} label={report.label} fileKey={fileKey} /> : null}
      {report.insights ? <LoadInsights insights={report.insights} label={report.label} fileKey={fileKey} /> : null}
      {report.usage ? <DumpsterUsage usage={report.usage} label={report.label} fileKey={fileKey} /> : null}
      <p className="muted report-note">Report days use Pacific time. Generated {new Date(report.generatedAt).toLocaleString("en-US", { timeZone: report.timezone, dateStyle: "medium", timeStyle: "short" })}.</p>
    </div>
  );
}

function PeriodNav({ period, report, setSel }) {
  const s = report.selection;
  if (period === "day") {
    return (
      <>
        <button className="btn secondary period-arrow" type="button" aria-label="Previous day" onClick={() => setSel({ date: report.nav.prev })}>‹</button>
        <input className="month-input" type="date" aria-label="Report day" value={s.date} onChange={(e) => e.target.value && setSel({ date: e.target.value })} />
        <button className="btn secondary period-arrow" type="button" aria-label="Next day" onClick={() => setSel({ date: report.nav.next })}>›</button>
        {s.date !== report.today ? <button className="btn secondary" type="button" onClick={() => setSel({ date: report.today })}>Today</button> : null}
      </>
    );
  }
  if (period === "ytd") {
    return (
      <>
        <button className="btn secondary period-arrow" type="button" aria-label="Previous year" onClick={() => setSel({ year: report.nav.prev })}>‹</button>
        <select className="month-input" aria-label="Report year" value={String(s.year)} onChange={(e) => setSel({ year: e.target.value })}>
          {yearChoices(s.year, report.today).map((y) => <option key={y} value={y}>{y}</option>)}
        </select>
        <button className="btn secondary period-arrow" type="button" aria-label="Next year" disabled={String(s.year) >= report.today.slice(0, 4)} onClick={() => setSel({ year: report.nav.next })}>›</button>
      </>
    );
  }
  return (
    <>
      <button className="btn secondary period-arrow" type="button" aria-label="Previous range" onClick={() => setSel(report.nav.prev)}>‹</button>
      <label className="range-field"><span>From</span><input className="month-input" type="date" aria-label="Range start" value={s.from} max={s.to} onChange={(e) => e.target.value && setSel({ from: e.target.value, to: s.to < e.target.value ? e.target.value : s.to })} /></label>
      <label className="range-field"><span>To</span><input className="month-input" type="date" aria-label="Range end" value={s.to} min={s.from} onChange={(e) => e.target.value && setSel({ from: s.from > e.target.value ? e.target.value : s.from, to: e.target.value })} /></label>
      <button className="btn secondary period-arrow" type="button" aria-label="Next range" onClick={() => setSel(report.nav.next)}>›</button>
    </>
  );
}

function yearChoices(selected, today) {
  const now = Number(today.slice(0, 4));
  const years = new Set();
  for (let y = now; y >= now - 6; y--) years.add(y);
  years.add(Number(selected));
  return [...years].sort((a, b) => b - a);
}

function Compare({ pct, now, before, label }) {
  if (pct == null) {
    if (!now && !before) return <small>None {label} either</small>;
    if (!before) return <small>{typeof now === "number" && now % 1 ? tons(now) : now} vs none {label}</small>;
  }
  const sign = pct > 0 ? "+" : "";
  return <small className={`compare ${pct > 0 ? "up" : pct < 0 ? "down" : ""}`}>{sign}{pct}% vs {label}</small>;
}

const TYPE_SHORT = { dropoff: "Drop off", swap: "Swap", pickup_return: "Pickup & return", straight_pickup: "Straight pickup", hourly: "Hourly" };

function PeriodExtras({ report, byType, chart, cansOut, fileKey }) {
  const top = Math.max(0.01, ...chart.buckets.map((b) => b.tons));
  const many = chart.buckets.length > 14;
  return (
    <>
      <section className="report-card">
        <div className="report-card-head"><h2>Jobs by type</h2></div>
        <div className="type-chips">
          {Object.keys(TYPE_SHORT).map((t) => <div className="type-chip" key={t}><span>{TYPE_SHORT[t]}</span><strong>{byType[t] || 0}</strong></div>)}
          <div className="type-chip"><span>Avg tons per load</span><strong>{report.avgTonsPerLoad == null ? "—" : tons(report.avgTonsPerLoad)}</strong></div>
        </div>
      </section>

      <section className="report-card">
        <div className="report-card-head">
          <h2>Tons by {chart.unit}</h2>
          {chart.note ? <span className="muted">{chart.note}</span> : null}
          <button className="btn secondary tiny no-print" type="button" disabled={!chart.buckets.length} onClick={() => downloadCsv(`haul-tons-by-${chart.unit}-${fileKey}.csv`, [chart.unit === "day" ? "Day" : "Month", "Dumps", "Tons"], chart.buckets.map((b) => [b.key, b.dumps, b.tons.toFixed(2)]))}>Export CSV</button>
        </div>
        {chart.buckets.length ? (
          <div className={`tons-chart${many ? " many" : ""}`} role="img" aria-label={`Tons by ${chart.unit}: ${chart.buckets.map((b) => `${b.key} ${tons(b.tons)}`).join(", ")}`}>
            {chart.buckets.map((b) => (
              <div className={`tons-col${b.selected ? " sel" : ""}`} key={b.key} title={`${b.key}: ${tons(b.tons)} tons`}>
                <span className="tons-val">{b.tons ? tons(b.tons) : ""}</span>
                <div className="tons-bar"><i style={{ height: `${(b.tons / top) * 100}%` }} /></div>
                <span className="tons-lbl">{b.label}</span>
              </div>
            ))}
          </div>
        ) : <p className="muted">Nothing to chart.</p>}
      </section>

      <section className="report-card">
        <div className="report-card-head"><h2>Cans out right now</h2><span className="muted">{cansOut.count} {cansOut.count === 1 ? "can" : "cans"} on site today</span></div>
        {cansOut.count ? (
          <div className="table-wrap">
            <table className="report-table site-report">
              <thead><tr><th scope="col">Can</th><th scope="col">Customer / address</th><th scope="col" className="num">Days out</th></tr></thead>
              <tbody>
                {cansOut.cans.map((c) => (
                  <tr key={c.number}>
                    <th scope="row">{c.number}{c.sizeYards ? <span className="muted"> · {c.sizeYards} yd</span> : null}</th>
                    <td>{c.customerName || <span className="muted">—</span>}{c.address ? <div className="muted">{c.address}</div> : null}</td>
                    <td className="num">{c.daysOut}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="muted">No cans are out right now.</p>}
      </section>
    </>
  );
}

// LEED Construction & Demolition Waste Diversion report + GC-ready CSV & PDF paperwork (net tons only, no billing).
function LeedReport() {
  const [customerId, setCustomerId] = useState("");
  const [siteId, setSiteId] = useState("");
  const [range, setRange] = useState("all");
  const [date, setDate] = useState("");
  const [month, setMonth] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [report, setReport] = useState(null);
  const [error, setError] = useState("");
  const [docsVersion, setDocsVersion] = useState(0);

  const buildQuery = () => {
    const q = new URLSearchParams();
    q.set("period", range);
    if (customerId) q.set("customerId", customerId);
    if (siteId) q.set("siteId", siteId);
    if (range === "day" && date) q.set("date", date);
    if (range === "month" && month) q.set("month", month);
    if (range === "custom" && start && end) { q.set("start", start); q.set("end", end); }
    return q.toString();
  };
  const query = buildQuery();

  useEffect(() => {
    if (range === "custom" && (!start || !end)) return undefined;
    let alive = true;
    setError("");
    api(`/api/reports/leed?${query}`)
      .then((d) => { if (alive) setReport(d.report); })
      .catch((e) => { if (alive) setError(e.message); });
    return () => { alive = false; };
  }, [query, range, start, end, docsVersion]);

  const customers = report?.filters?.customers || [];
  const allSites = report?.filters?.sites || [];
  const filteredSites = customerId ? allSites.filter((s) => s.customerId === customerId) : allSites;
  const leedSites = filteredSites.filter((s) => s.leedProject);
  const otherSites = filteredSites.filter((s) => !s.leedProject);
  const sum = report?.summary;
  const proj = report?.project;

  return (
    <div className="report leed-report">
      <div className="page-head no-print">
        <div>
          <h1>LEED Waste Diversion</h1>
          <p>Construction &amp; Demolition waste diversion summary and GC-ready paperwork. Weights in net tons from scale tickets. No billing.</p>
        </div>
        <span className="export-links">
          <a className="btn secondary" href={`/api/reports/leed.csv?${query}`} download>Export LEED CSV</a>
          <a className="btn" href={`/api/reports/leed.pdf?${query}`} download>Export LEED PDF</a>
        </span>
      </div>

      <section className="report-card leed-filters no-print" aria-label="LEED report filters">
        <div className="leed-filter-grid">
          <label className="field">
            <span>Customer</span>
            <select value={customerId} onChange={(e) => { setCustomerId(e.target.value); setSiteId(""); }}>
              <option value="">All customers</option>
              {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <label className="field">
            <span>Job site / LEED project</span>
            <select value={siteId} onChange={(e) => {
              const id = e.target.value;
              setSiteId(id);
              const found = allSites.find((x) => x.id === id);
              if (found && !customerId) setCustomerId(found.customerId);
            }}>
              <option value="">All job sites</option>
              {leedSites.length ? (
                <optgroup label="LEED Projects">
                  {leedSites.map((s) => <option key={s.id} value={s.id}>★ {s.leedProjectName || s.label} ({s.customerName}){s.leedTargetPct != null ? ` · ${s.leedTargetPct}% target` : ""}</option>)}
                </optgroup>
              ) : null}
              {otherSites.length ? (
                <optgroup label="Other Job Sites">
                  {otherSites.map((s) => <option key={s.id} value={s.id}>{s.label} ({s.customerName})</option>)}
                </optgroup>
              ) : null}
            </select>
          </label>
          <label className="field">
            <span>Date range</span>
            <select value={range} onChange={(e) => setRange(e.target.value)}>
              <option value="all">All project dates</option>
              <option value="month">Month</option>
              <option value="ytd">Year to date (YTD)</option>
              <option value="day">Single day</option>
              <option value="custom">Custom range</option>
            </select>
          </label>
          {range === "day" ? <label className="field"><span>Date</span><input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label> : null}
          {range === "month" ? <label className="field"><span>Month</span><input type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></label> : null}
          {range === "custom" ? (
            <>
              <label className="field"><span>Start</span><input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></label>
              <label className="field"><span>End</span><input type="date" value={end} onChange={(e) => setEnd(e.target.value)} /></label>
            </>
          ) : null}
        </div>
      </section>

      {error ? <p className="error">{error}</p> : null}
      {!report ? <p className="loading">Loading LEED report…</p> : (
        <>
          {proj?.leedProject || proj?.siteId ? (
            <section className="report-card leed-project-banner">
              <div className="leed-proj-title">
                <strong>{proj.leedProjectName || proj.siteLabel}</strong>
                {proj.leedProject ? <span className="chip leed-chip">LEED Project</span> : null}
                {proj.leedProjectNumber ? <span className="chip fac-cert-chip">#{proj.leedProjectNumber}</span> : null}
              </div>
              <div className="muted">{proj.customerName}{proj.siteAddress ? ` · ${proj.siteAddress}` : ""} · {report.period.label}</div>
            </section>
          ) : null}

          <div className="leed-kpis" aria-label="LEED diversion summary">
            <div className="kpi-card">
              <span className="kpi-label">Total net tons</span>
              <strong>{tons(sum.totalTons)} t</strong>
              <span className="muted">{sum.loads} {sum.loads === 1 ? "load" : "loads"}</span>
            </div>
            <div className="kpi-card kpi-diverted">
              <span className="kpi-label">Diverted (recycled)</span>
              <strong>{tons(sum.divertedTons)} t</strong>
              <span className="muted">Net tons kept out of landfill</span>
            </div>
            <div className="kpi-card">
              <span className="kpi-label">Landfilled</span>
              <strong>{tons(sum.landfilledTons)} t</strong>
              <span className="muted">Net tons disposed</span>
            </div>
            <div className={`kpi-card ${sum.targetMet === true ? "kpi-pass" : sum.targetMet === false ? "kpi-miss" : ""}`}>
              <span className="kpi-label">Overall diversion rate</span>
              <strong>{Number(sum.diversionPct || 0).toFixed(1)}%</strong>
              {sum.targetPct != null ? (
                <span className={`chip ${sum.targetMet === true ? "leed-pass-chip" : sum.targetMet === false ? "leed-miss-chip" : ""}`}>
                  {sum.targetMet === null ? `Target ${sum.targetPct}%` : sum.targetMet ? `Pass · Target ${sum.targetPct}%` : `Below target (${sum.targetPct}%)`}
                </span>
              ) : <span className="muted">{report.period.label}</span>}
            </div>
          </div>

          {sum.unratedLoads > 0 ? (
            <p className="banner leed-warn" role="status">
              <strong>{sum.unratedLoads} {sum.unratedLoads === 1 ? "load" : "loads"}</strong> went to a facility with no diversion % set yet (counted as 0% diverted). Set diversion rates on the <strong>Facilities</strong> page to update this report.
            </p>
          ) : null}

          <LeedPaperwork siteId={siteId} sites={allSites} documents={report.documents || []} onChanged={() => setDocsVersion((v) => v + 1)} />

          <section className="report-card">
            <h2>Breakdown by material</h2>
            {report.byMaterial.length ? (
              <div className="table-wrap">
                <table className="report-table">
                  <thead>
                    <tr>
                      <th scope="col">Material</th>
                      <th scope="col" className="num">Loads</th>
                      <th scope="col" className="num">Net tons</th>
                      <th scope="col" className="num">Diverted (t)</th>
                      <th scope="col" className="num">Landfilled (t)</th>
                      <th scope="col" className="num">Diversion %</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.byMaterial.map((m) => (
                      <tr key={m.materialId || "none"}>
                        <th scope="row">{m.name}</th>
                        <td className="num">{m.loads}</td>
                        <td className="num">{tons(m.totalTons)}</td>
                        <td className="num">{tons(m.divertedTons)}</td>
                        <td className="num">{tons(m.landfilledTons)}</td>
                        <td className="num"><strong>{m.diversionPct.toFixed(1)}%</strong></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <p className="muted">No loads with net tons match these filters.</p>}
          </section>

          <section className="report-card">
            <h2>Receiving facilities &amp; certifications</h2>
            {report.byFacility.length ? (
              <div className="table-wrap">
                <table className="report-table">
                  <thead>
                    <tr>
                      <th scope="col">Facility</th>
                      <th scope="col">Type</th>
                      <th scope="col">Permit / Cert #</th>
                      <th scope="col" className="num">Loads</th>
                      <th scope="col" className="num">Net tons</th>
                      <th scope="col" className="num">Diversion %</th>
                      <th scope="col">Certificate</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.byFacility.map((f) => (
                      <tr key={f.facilityId || "none"}>
                        <th scope="row">{f.name}{f.leedCertified ? <> <span className="chip leed-chip">LEED</span></> : null}</th>
                        <td>{f.facilityTypeLabel}</td>
                        <td>{f.certNumber || "—"}</td>
                        <td className="num">{f.loads}</td>
                        <td className="num">{tons(f.totalTons)}</td>
                        <td className="num">{f.rateMissing ? <span className="chip fac-no-chip">Rate not set</span> : <strong>{f.diversionPct.toFixed(1)}%</strong>}</td>
                        <td>{f.hasCertificate && f.facilityId ? <a className="btn secondary tiny" href={`/api/facilities/${f.facilityId}/certificate`} target="_blank" rel="noreferrer">View cert</a> : <span className="muted">—</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <p className="muted">No facility dumps match these filters.</p>}
          </section>

          <section className="report-card">
            <h2>Load-by-load waste ticket log</h2>
            {report.loads.length ? (
              <div className="table-wrap">
                <table className="report-table">
                  <thead>
                    <tr>
                      <th scope="col">Date</th>
                      <th scope="col">Ticket #</th>
                      <th scope="col">Size</th>
                      <th scope="col">Material</th>
                      <th scope="col">Facility</th>
                      <th scope="col" className="num">Net tons</th>
                      <th scope="col" className="num">Div %</th>
                      <th scope="col" className="num">Diverted (t)</th>
                      <th scope="col" className="num">Landfilled (t)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.loads.map((l, i) => (
                      <tr key={`${l.date}-${l.ticketNumber}-${i}`} className={l.rateMissing ? "leed-unrated-row" : ""}>
                        <td>{l.date}</td>
                        <td>{l.ticketNumber || "—"}</td>
                        <td>{l.sizeLabel || "—"}</td>
                        <td>{l.materialName}</td>
                        <td>{l.facilityName}</td>
                        <td className="num">{tons(l.netTons)}</td>
                        <td className="num">{l.rateMissing ? <span className="chip fac-no-chip">Not set</span> : `${l.diversionPct.toFixed(1)}%`}</td>
                        <td className="num">{tons(l.divertedTons)}</td>
                        <td className="num">{tons(l.landfilledTons)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <p className="muted">No scale tickets or dump trips with net tons in this selection.</p>}
          </section>
        </>
      )}
    </div>
  );
}

// ----- LEED paperwork: import / scan PDFs and photos, filed under a LEED project -----
const LEED_DOC_TYPES = [
  ["waste_plan", "Waste Management Plan"],
  ["diversion_summary", "Diversion Summary"],
  ["ticket_receipt", "Scale Ticket or Receipt"],
  ["facility_cert", "Facility Certificate"],
  ["other", "Other"],
];
const docTypeLabel = (t) => LEED_DOC_TYPES.find(([k]) => k === t)?.[1] || "Other";
const fileSize = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round((n || 0) / 1024))} KB`);
const projectLabel = (s) => `${s.leedProjectName || s.label}${s.leedProjectNumber ? ` · #${s.leedProjectNumber}` : ""} · ${s.customerName}`;

function readFileDataUrl(file) {
  return new Promise((resolve, reject) => {
    const rd = new FileReader();
    rd.onload = () => resolve(rd.result);
    rd.onerror = () => reject(new Error("Could not read that file."));
    rd.readAsDataURL(file);
  });
}

function LeedPaperwork({ siteId, sites, documents, onChanged }) {
  const [draft, setDraft] = useState(null); // { file, dataUrl, name, ... }
  const [error, setError] = useState("");
  const importRef = useRef(null);
  const cameraRef = useRef(null);
  const leedSites = sites.filter((s) => s.leedProject);
  const filteredLeed = leedSites.find((s) => s.id === siteId) || null;

  async function pick(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setError("");
    if (file.size > 15_000_000) { setError("That file is over 15 MB."); return; }
    try {
      const dataUrl = await readFileDataUrl(file);
      setDraft({ file, dataUrl, name: file.name || "scan.jpg" });
    } catch (err) { setError(err.message); }
  }

  async function remove(doc) {
    if (!window.confirm(`Delete "${doc.title}" from LEED paperwork?`)) return;
    try { await api(`/api/leed/documents/${doc.id}`, { method: "DELETE" }); onChanged(); }
    catch (err) { setError(err.message); }
  }

  const groups = [];
  for (const d of documents) {
    let g = groups.find((x) => x.siteId === d.siteId);
    if (!g) { g = { siteId: d.siteId, label: `${d.projectName || "Project"}${d.projectNumber ? ` · #${d.projectNumber}` : ""}${d.customerName ? ` · ${d.customerName}` : ""}`, docs: [] }; groups.push(g); }
    g.docs.push(d);
  }

  return (
    <section className="report-card leed-paperwork" aria-label="LEED paperwork">
      <div className="leed-paper-head">
        <div>
          <h2>LEED Paperwork</h2>
          <p className="muted">{filteredLeed ? `Imported and scanned paperwork for ${filteredLeed.leedProjectName || filteredLeed.label}.` : "Waste plans, diversion summaries, tickets, and certificates filed under each LEED project."}</p>
        </div>
        <div className="leed-paper-actions no-print">
          <button type="button" className="btn leed-import-btn" onClick={() => importRef.current?.click()}>Import / Scan paperwork</button>
          <button type="button" className="btn secondary leed-camera-btn" onClick={() => cameraRef.current?.click()}>Scan with camera</button>
          <input ref={importRef} type="file" accept="application/pdf,image/*" hidden onChange={pick} aria-label="Import PDF or photo" />
          <input ref={cameraRef} type="file" accept="image/*" capture="environment" hidden onChange={pick} aria-label="Scan with camera" />
        </div>
      </div>
      {error ? <p className="error" role="alert">{error}</p> : null}
      {!documents.length ? <p className="muted">No LEED paperwork {filteredLeed ? "for this project " : ""}yet. Tap <strong>Import / Scan paperwork</strong> to add a PDF or photo.</p> : (
        groups.map((g) => (
          <div key={g.siteId} className="leed-paper-group">
            {!siteId ? <h3 className="leed-paper-project">{g.label}</h3> : null}
            <ul className="leed-paper-list">
              {g.docs.map((d) => (
                <li key={d.id} className="leed-paper-item">
                  <div className="leed-paper-main">
                    <strong>{d.title}</strong>
                    <span className="leed-paper-meta">
                      <span className={`chip leed-doc-chip ${d.docType}`}>{d.docTypeLabel || docTypeLabel(d.docType)}</span>
                      {d.docDate ? <span>{d.docDate}</span> : null}
                      <span className="muted">{fileSize(d.byteSize)}</span>
                    </span>
                  </div>
                  <div className="leed-paper-buttons no-print">
                    <a className="btn secondary tiny" href={`/api/leed/documents/${d.id}/file`} target="_blank" rel="noreferrer">View</a>
                    <button type="button" className="btn secondary tiny danger-text" onClick={() => remove(d)}>Delete</button>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ))
      )}
      {draft ? (
        <LeedPaperworkModal draft={draft} leedSites={leedSites} filteredSiteId={filteredLeed?.id || ""} onClose={() => setDraft(null)} onSaved={() => { setDraft(null); onChanged(); }} />
      ) : null}
    </section>
  );
}

function LeedPaperworkModal({ draft, leedSites, filteredSiteId, onClose, onSaved }) {
  const [scanning, setScanning] = useState(true);
  const [scan, setScan] = useState(null);
  const [siteChoice, setSiteChoice] = useState(filteredSiteId);
  const [touchedSite, setTouchedSite] = useState(false);
  const [title, setTitle] = useState(() => (draft.name || "").replace(/\.[a-z0-9]{2,5}$/i, "").replace(/[_-]+/g, " ").trim() || "LEED paperwork");
  const [titleTouched, setTitleTouched] = useState(false);
  const [docType, setDocType] = useState("other");
  const [typeTouched, setTypeTouched] = useState(false);
  const [docDate, setDocDate] = useState("");
  const [dateTouched, setDateTouched] = useState(false);
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    api("/api/leed/documents/scan", { method: "POST", body: { file: draft.dataUrl, name: draft.name } })
      .then((r) => {
        if (!alive) return;
        setScan(r);
        if (r.suggestedSiteId && leedSites.some((s) => s.id === r.suggestedSiteId)) setSiteChoice((cur) => (touchedSite ? cur : r.suggestedSiteId));
        if (r.suggestedTitle && !titleTouched) setTitle(r.suggestedTitle);
        if (r.suggestedDocType && !typeTouched) setDocType(r.suggestedDocType);
        if (r.suggestedDate && !dateTouched) setDocDate(r.suggestedDate);
      })
      .catch(() => { if (alive) setScan({ extractedText: "", suggestedSiteId: null }); })
      .finally(() => { if (alive) setScanning(false); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft]);

  const dirty = true; // a file is always selected while this modal is open
  function requestClose() {
    if (busy) return;
    if (dirty && !window.confirm("Discard this paperwork? It hasn't been saved yet.")) return;
    onClose();
  }

  async function save(e) {
    e?.preventDefault();
    if (!siteChoice) { setError("Select a LEED project."); return; }
    setBusy(true); setError("");
    try {
      await api("/api/leed/documents", { method: "POST", body: {
        file: draft.dataUrl, name: draft.name, siteId: siteChoice, title, docType, docDate, notes, extractedText: scan?.extractedText || "",
      } });
      onSaved();
    } catch (err) { setError(err.message); setBusy(false); }
  }

  const matched = scan?.suggestedSiteId && leedSites.find((s) => s.id === scan.suggestedSiteId);
  const isImage = /^data:image\//.test(draft.dataUrl);
  return (
    <div className="cd-back leed-doc-back" onMouseDown={requestClose}>
      <form className="cd-modal leed-doc-modal" role="dialog" aria-modal="true" aria-label="Import / Scan LEED Paperwork" onMouseDown={(e) => e.stopPropagation()} onSubmit={save}>
        <div className="leed-doc-head">
          <h2>Import / Scan LEED Paperwork</h2>
          <button type="button" className="btn secondary tiny" onClick={requestClose}>Cancel</button>
        </div>
        <p className="leed-doc-file muted">{isImage ? "Photo" : "File"}: {draft.name} · {fileSize(draft.file.size)}</p>
        <p className={`leed-scan-status${matched ? " matched" : ""}`} role="status">
          {scanning ? "Scanning paperwork…" : matched ? scan.suggestedReason : scan?.extractedText ? "No LEED project matched from the scan. Select the project below." : "Couldn't read text from this file. Select the LEED project below."}
        </p>
        <label className="field">
          <span>LEED Project <span className="req">· required</span></span>
          <select value={siteChoice} required onChange={(e) => { setSiteChoice(e.target.value); setTouchedSite(true); }} aria-label="LEED Project">
            <option value="">Select a LEED project…</option>
            {leedSites.map((s) => <option key={s.id} value={s.id}>{projectLabel(s)}{matched && s.id === matched.id ? " ★ matched" : ""}</option>)}
          </select>
        </label>
        {!leedSites.length ? <p className="error">No LEED projects yet. Mark a job site as a LEED project on the Customers page first.</p> : null}
        <label className="field">
          <span>Document title</span>
          <input value={title} maxLength={160} onChange={(e) => { setTitle(e.target.value); setTitleTouched(true); }} />
        </label>
        <div className="leed-doc-grid">
          <label className="field">
            <span>Document type</span>
            <select value={docType} onChange={(e) => { setDocType(e.target.value); setTypeTouched(true); }}>
              {LEED_DOC_TYPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </label>
          <label className="field">
            <span>Date <span className="muted">(optional)</span></span>
            <input type="date" value={docDate} onChange={(e) => { setDocDate(e.target.value); setDateTouched(true); }} />
          </label>
        </div>
        <label className="field">
          <span>Notes <span className="muted">(optional)</span></span>
          <textarea rows={2} value={notes} maxLength={2000} onChange={(e) => setNotes(e.target.value)} />
        </label>
        {scan?.extractedText ? (
          <details className="leed-doc-text">
            <summary>Scanned text</summary>
            <pre>{scan.extractedText}</pre>
          </details>
        ) : null}
        {error ? <p className="error" role="alert">{error}</p> : null}
        <div className="cal-modal-actions">
          <button type="submit" className="btn" disabled={!siteChoice || busy || scanning}>{busy ? "Saving…" : "Save to LEED project"}</button>
          <button type="button" className="btn secondary" onClick={requestClose}>Cancel</button>
        </div>
      </form>
    </div>
  );
}
