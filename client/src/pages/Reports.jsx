import { poText } from "../po.js";
import { Fragment, useEffect, useState } from "react";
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
      {period === "month" ? <MonthlyReport /> : <PeriodReport period={period} />}
    </>
  );
}

const PERIODS = [["day", "Day"], ["month", "Month"], ["ytd", "YTD"], ["custom", "Custom range"]];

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
