import { useEffect, useState } from "react";
import { api } from "../api.js";
import { certificationLabel, formatFullStamp, outcomeLabel } from "../model.js";
import { CERT_TEXT } from "../components/Dvir.jsx";

const TZ = "America/Los_Angeles";

// A clean, standard-looking DVIR for printing or "Save as PDF".
export default function DvirPrint({ id }) {
  const [report, setReport] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api(`/api/inspections/${id}`).then((d) => setReport(d.inspection)).catch((e) => setError(e.message));
  }, [id]);
  useEffect(() => {
    if (report) document.title = `DVIR ${report.inspectionDate} ${report.truckName}`;
  }, [report]);
  if (error) return <div className="boot">{error}</div>;
  if (!report) return <div className="boot">Loading report…</div>;
  const sections = [];
  for (const r of report.results) {
    let section = sections.find((s) => s.name === r.section);
    if (!section) { section = { name: r.section, rows: [] }; sections.push(section); }
    section.rows.push(r);
  }
  const legacy = !report.version;
  const failed = report.results.filter((r) => r.result === "fail");
  return (
    <div className="dvir-print">
      <div className="no-print dvir-print-bar">
        <button className="btn secondary tiny" type="button" onClick={() => (window.history.length > 1 && !window.opener ? window.history.back() : window.close())}>Back</button>
        <button className="btn tiny" type="button" onClick={() => window.print()}>Print / Save as PDF</button>
      </div>
      <header className="dvir-print-head">
        <img src="/brand/hiap-logo.png" alt="Haul It All Pros" width="150" height="52" />
        <div>
          <div className="dvir-print-company">Haul It All Pros</div>
          <h1>Driver Vehicle Inspection Report</h1>
          <div className="dvir-print-sub">DOT pre-trip inspection (DVIR, 49 CFR 396.11 and 396.13)</div>
        </div>
      </header>
      <table className="dvir-print-meta">
        <tbody>
          <tr><th>Truck / unit</th><td>{report.truckName}</td><th>Driver</th><td>{report.driverName}</td></tr>
          <tr><th>Date and time</th><td>{formatFullStamp(report.performedAt, TZ)}</td><th>Odometer</th><td>{report.odometer != null ? `${Number(report.odometer).toLocaleString("en-US")} mi` : ""}</td></tr>
          <tr><th>GPS</th><td>{report.gps ? `${report.gps.lat.toFixed(5)}, ${report.gps.lng.toFixed(5)}` : "Not recorded"}</td><th>Result</th><td><strong className={report.outcome === "defects_found" ? "bad" : "good"}>{outcomeLabel(report.outcome)}</strong>{report.outOfService ? " · OUT OF SERVICE" : ""}</td></tr>
        </tbody>
      </table>
      {legacy ? <p className="dvir-print-note">This report was filed in the earlier format (Pass / Fail checklist with a typed signature).</p> : null}

      {sections.map((section) => (
        <table key={section.name} className="dvir-print-items">
          <thead><tr><th colSpan="3">{section.name}</th></tr></thead>
          <tbody>
            {section.rows.map((r) => (
              <tr key={r.itemId} className={r.result === "fail" ? "fail" : ""}>
                <td className="item">{r.label}{r.regRef ? <span className="ref"> {r.regRef}</span> : null}
                  {r.result === "fail" ? (
                    <div className="defect-note">Defect: {r.note}{r.outOfService ? " (OUT OF SERVICE)" : ""}
                      {r.photos?.length ? <div className="print-photos">{r.photos.map((p) => <img key={p.id} src={p.url} alt="Defect" />)}</div> : null}
                    </div>
                  ) : null}
                </td>
                <td className="pf">{r.result === "pass" ? "PASS" : "FAIL"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ))}

      {report.attachments?.length ? <div className="print-photos">{report.attachments.map((p) => <img key={p.id} src={p.url} alt="Inspection" />)}</div> : null}
      {report.notes ? <p><strong>Remarks:</strong> {report.notes}</p> : null}

      <section className="dvir-print-sign">
        <h2>Driver certification</h2>
        <p>{CERT_TEXT}.</p>
        <div className="sig-row">
          {report.signatureUrl && !legacy ? <img className="sig" src={report.signatureUrl} alt="Driver signature" /> : <div className="sig typed">{report.signatureName}</div>}
          <div>
            <div><strong>{report.signatureName}</strong>, driver</div>
            <div>{formatFullStamp(report.performedAt, TZ)}</div>
            {report.esignConsentAt ? <div className="muted">Signed electronically</div> : null}
          </div>
        </div>
      </section>

      <section className="dvir-print-repairs">
        <h2>Defects and repair certification (396.11(a)(3))</h2>
        {report.defects.length ? report.defects.map((d) => (
          <div key={d.id} className="repair-block">
            <div><strong>{d.itemLabel}</strong>{d.outOfService ? " · out of service" : ""}: {d.notes}</div>
            {d.status === "open" ? (
              <div className="repair-open">Not yet certified repaired.</div>
            ) : (
              <div className="sig-row">
                {d.certSignatureUrl ? <img className="sig" src={d.certSignatureUrl} alt="Repair certification signature" /> : <div className="sig typed" />}
                <div>
                  <div><strong>{certificationLabel(d)}</strong></div>
                  <div>{d.certName ? `${d.certName} (${d.certRole === "mechanic" ? "mechanic" : "office"})` : "Marked repaired in the earlier format"}</div>
                  <div>{formatFullStamp(d.repairedAt, TZ)}</div>
                  {d.repairNotes ? <div className="muted">{d.repairNotes}</div> : null}
                </div>
              </div>
            )}
          </div>
        )) : <p>No defects reported.</p>}
      </section>

      {report.review ? (
        <section className="dvir-print-review">
          <h2>Previous report reviewed by this driver (396.13(b))</h2>
          {report.review.defects.map((d) => (
            <div key={d.id}><strong>{d.itemLabel}</strong>: {d.stateWhenReviewed === "open" ? "open when reviewed" : d.stateWhenReviewed === "not_needed" ? "repair not needed to operate safely" : "certified repaired"}{d.certName ? ` by ${d.certName}` : ""}</div>
          ))}
          <div className="sig-row">
            {report.review.signatureUrl ? <img className="sig" src={report.review.signatureUrl} alt="Driver review signature" /> : null}
            <div><strong>{report.review.signatureName}</strong>, driver<div>{formatFullStamp(report.review.reviewedAt, TZ)}</div></div>
          </div>
        </section>
      ) : null}

      <footer className="dvir-print-foot">
        Haul It All Pros · Report {report.id.slice(0, 8)} · Keep this report for at least 3 months (49 CFR 396.11(a)(4)). {failed.length ? `${failed.length} item(s) failed.` : "All items passed."}
      </footer>
    </div>
  );
}
