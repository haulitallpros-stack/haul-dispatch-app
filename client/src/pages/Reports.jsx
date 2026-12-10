import { poText } from "../po.js";
import { Fragment, useEffect, useState } from "react";
import { api } from "../api.js";
import { JOB_TYPES, jobLabel } from "../model.js";

function csvCell(value) {
  const text = String(value ?? "");
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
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
  const [month, setMonth] = useState(""); // "" = the current month in company time, chosen by the server
  const [report, setReport] = useState(null);
  const [error, setError] = useState("");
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
      <p className="muted report-note">Report days use Pacific time. Generated {new Date(report.generatedAt).toLocaleString("en-US", { timeZone: report.timezone, dateStyle: "medium", timeStyle: "short" })}.</p>
    </div>
  );
}
