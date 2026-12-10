import { useEffect, useMemo, useState } from "react";
import { api } from "../api.js";
import { certificationLabel, formatStamp, outcomeLabel, pretripLabel } from "../model.js";
import { useYard } from "../yard.jsx";
import RepairCertify from "../components/RepairCertify.jsx";

const TABS = [["today", "Today"], ["reports", "Reports"], ["checklist", "Checklist"]];

export default function Inspections() {
  const { data, reload, notify, date } = useYard();
  const [tab, setTab] = useState("today");
  if (!data) return <p className="loading">Loading inspections…</p>;
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Inspections</h1>
          <p>DOT pre-trip inspection (DVIR, 49 CFR 396). Every driver signs one for the truck they drive each day. Loads stay locked until it is signed, and an out-of-service defect keeps them locked until it is certified repaired.</p>
        </div>
      </div>
      <div className="insp-tabs" role="tablist">
        {TABS.map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? "tab on" : "tab"} onClick={() => setTab(id)}>{label}{id === "today" && data.defects?.length ? ` · ${data.defects.length} open` : ""}</button>)}
      </div>
      {tab === "today" ? <Today data={data} date={date} reload={reload} /> : null}
      {tab === "reports" ? <Reports data={data} notify={notify} /> : null}
      {tab === "checklist" ? <ChecklistEditor data={data} reload={reload} notify={notify} /> : null}
    </>
  );
}

function Today({ data, date, reload }) {
  const [certify, setCertify] = useState(null);
  const rows = data.pretrip.trucks.flatMap((truck) => truck.drivers.map((d) => ({ ...d, truckName: truck.truckName })));
  const tz = data.company?.tz;
  return (
    <>
      <h2>Open defects</h2>
      <div className="list">
        {(data.defects || []).map((d) => (
          <article key={d.id} className={`can defect-card${d.outOfService ? " oos" : ""}`}>
            <div><strong>{d.truckName} · {d.itemLabel}</strong> {d.outOfService ? <span className="chip failed">Out of service · loads locked</span> : <span className="chip">Open</span>}</div>
            <div className="muted">{d.notes}</div>
            <div className="muted">Reported {d.reportDate || formatStamp(d.openedAt, tz)}{d.reportDriver ? ` by ${d.reportDriver}` : ""}</div>
            <div className="row-actions" style={{ marginTop: 8 }}>
              <button className="btn tiny" type="button" onClick={() => setCertify(d)}>Certify repair</button>
              {d.inspectionId ? <a className="btn tiny secondary" href={`/dvir/${d.inspectionId}`} target="_blank" rel="noreferrer">View report</a> : null}
            </div>
          </article>
        ))}
        {!(data.defects || []).length ? <p className="muted">No open defects. Every truck is clear.</p> : null}
      </div>
      <h2 style={{ marginTop: 24 }}>Drivers on {date}</h2>
      <div className="list">
        {rows.map((row) => (
          <article key={row.driverId + row.truckId} className="can">
            <strong>{row.truckName}</strong> · {row.driverName}
            <div><span className={`chip ${row.status}`}>{pretripLabel(row.status)}</span>{row.failedLabels?.length ? <span className="muted"> · out-of-service defect: {row.failedLabels.join(", ")}</span> : null}{row.defectLabels?.length ? <span className="muted"> · open defects: {row.defectLabels.join(", ")}</span> : null}</div>
            {row.inspectionId ? <a className="btn tiny secondary" href={`/dvir/${row.inspectionId}`} target="_blank" rel="noreferrer" style={{ marginTop: 6 }}>Open report</a> : null}
          </article>
        ))}
        {!rows.length ? <p>No one is assigned to a truck on {date}.</p> : null}
      </div>
      {certify ? <RepairCertify defect={certify} onClose={() => setCertify(null)} onDone={reload} /> : null}
    </>
  );
}

function Reports({ data, notify }) {
  const [truckId, setTruckId] = useState("");
  const [driverId, setDriverId] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [rows, setRows] = useState(null);
  const query = useMemo(() => {
    const q = new URLSearchParams();
    if (truckId) q.set("truckId", truckId);
    if (driverId) q.set("driverId", driverId);
    if (from) q.set("from", from);
    if (to) q.set("to", to);
    return q.toString();
  }, [truckId, driverId, from, to]);
  useEffect(() => {
    api(`/api/inspections${query ? `?${query}` : ""}`).then((d) => setRows(d.inspections)).catch((e) => notify(e.message));
  }, [query, data.pretrip]);
  return (
    <>
      <p className="muted">Signed reports are kept for at least 3 months and are never deleted automatically. Open one to print it or save it as a PDF.</p>
      <div className="hist-filter row-actions">
        <label className="field"><span>Truck</span><select value={truckId} onChange={(e) => setTruckId(e.target.value)}><option value="">All trucks</option>{data.trucks.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
        <label className="field"><span>Driver</span><select value={driverId} onChange={(e) => setDriverId(e.target.value)}><option value="">All drivers</option>{data.drivers.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
        <label className="field"><span>From</span><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="field"><span>To</span><input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
      </div>
      <div className="list">
        {(rows || []).map((r) => (
          <a key={r.id} className="can report-row" href={`/dvir/${r.id}`} target="_blank" rel="noreferrer">
            <div><strong>{r.inspectionDate}</strong> · {r.truckName} · {r.driverName}</div>
            <div>
              <span className={`chip ${r.outcome === "defects_found" ? "failed" : "done"}`}>{outcomeLabel(r.outcome)}</span>
              {r.outOfService ? <span className="chip failed">Out of service</span> : null}
              {r.version ? null : <span className="chip">Earlier format</span>}
            </div>
            <div className="muted">{r.odometer != null ? `${r.odometer} mi · ` : ""}{r.failedLabels.length ? `Failed: ${r.failedLabels.join(", ")}` : "All items passed"}</div>
          </a>
        ))}
        {rows && !rows.length ? <p className="muted">No reports match.</p> : null}
        {!rows ? <p className="loading">Loading…</p> : null}
      </div>
    </>
  );
}

function ChecklistEditor({ data, reload, notify }) {
  const sections = data.checklistSections || [];
  const items = data.checklist || [];
  const [newSection, setNewSection] = useState("");
  const [form, setForm] = useState({ label: "", details: "", sectionId: "", unsafeIfFailed: false });
  const [editing, setEditing] = useState(null); // item id
  const [draft, setDraft] = useState({});
  const run = (promise) => promise.then(reload).catch((e) => notify(e.message));

  function move(list, index, delta, url, key = "ids") {
    const next = list.map((x) => x.id);
    const to = index + delta;
    if (to < 0 || to >= next.length) return;
    [next[index], next[to]] = [next[to], next[index]];
    return run(api(url, { method: "POST", body: { [key]: next } }));
  }
  const grouped = sections.map((section) => ({ ...section, items: items.filter((item) => item.sectionId === section.id) }));

  return (
    <>
      <p className="muted">Pass / Fail is asked for every item below. Mark an item <strong>Out of service if failed</strong> and a failure on it locks the truck's loads until it is certified repaired. Changes apply to the next report; signed reports never change.</p>
      <form className="row-actions" onSubmit={(e) => { e.preventDefault(); if (!newSection.trim()) return; run(api("/api/checklist/sections", { method: "POST", body: { name: newSection } })).then(() => setNewSection("")); }}>
        <input className="search" placeholder="New section name" value={newSection} onChange={(e) => setNewSection(e.target.value)} />
        <button className="btn" type="submit">Add section</button>
      </form>
      <form className="panel add-item" onSubmit={(e) => { e.preventDefault(); run(api("/api/checklist", { method: "POST", body: { ...form, sectionId: form.sectionId || sections[0]?.id } })).then(() => setForm({ label: "", details: "", sectionId: form.sectionId, unsafeIfFailed: false })); }}>
        <strong>Add an item</strong>
        <input className="search" placeholder="Item (what the driver checks)" value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} required />
        <input className="search" placeholder="What to look for" value={form.details} onChange={(e) => setForm({ ...form, details: e.target.value })} />
        <select value={form.sectionId} onChange={(e) => setForm({ ...form, sectionId: e.target.value })} aria-label="Section">
          <option value="">{sections[0]?.name || "Section"}</option>
          {sections.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <label className="check-row"><input type="checkbox" checked={form.unsafeIfFailed} onChange={(e) => setForm({ ...form, unsafeIfFailed: e.target.checked })} /> Out of service if failed</label>
        <button className="btn" type="submit">Add item</button>
      </form>
      {grouped.map((section, si) => (
        <section key={section.id} className="ck-section">
          <div className="ck-section-head">
            <h3>{section.name}{!section.active ? " (hidden)" : ""}</h3>
            <div className="row-actions">
              <button className="btn tiny secondary" type="button" aria-label="Move section up" disabled={si === 0} onClick={() => move(sections, sections.findIndex((s) => s.id === section.id), -1, "/api/checklist/sections/reorder")}>▲</button>
              <button className="btn tiny secondary" type="button" aria-label="Move section down" disabled={si === grouped.length - 1} onClick={() => move(sections, sections.findIndex((s) => s.id === section.id), 1, "/api/checklist/sections/reorder")}>▼</button>
              <button className="btn tiny secondary" type="button" onClick={() => { const name = window.prompt("Section name", section.name); if (name) run(api(`/api/checklist/sections/${section.id}`, { method: "PATCH", body: { name } })); }}>Rename</button>
              <button className="btn tiny secondary" type="button" onClick={() => run(api(`/api/checklist/sections/${section.id}`, { method: "PATCH", body: { active: !section.active } }))}>{section.active ? "Hide" : "Show"}</button>
            </div>
          </div>
          {section.items.map((item, ii) => (
            <article key={item.id} className={`can ck-item${item.itemActive ? "" : " retired"}`}>
              {editing === item.id ? (
                <div className="stack">
                  <input className="search" value={draft.label} onChange={(e) => setDraft({ ...draft, label: e.target.value })} />
                  <input className="search" value={draft.details} onChange={(e) => setDraft({ ...draft, details: e.target.value })} />
                  <select value={draft.sectionId} onChange={(e) => setDraft({ ...draft, sectionId: e.target.value })} aria-label="Section">{sections.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
                  <div className="row-actions">
                    <button className="btn tiny" type="button" onClick={() => run(api(`/api/checklist/${item.id}`, { method: "PATCH", body: draft })).then(() => setEditing(null))}>Save</button>
                    <button className="btn tiny secondary" type="button" onClick={() => setEditing(null)}>Cancel</button>
                  </div>
                </div>
              ) : (
                <>
                  <div><strong>{item.label}</strong> {!item.itemActive ? <span className="chip">Retired</span> : null} {item.regRef ? <span className="muted">· {item.regRef}</span> : null}</div>
                  <div className="muted">{item.details}</div>
                  <label className="check-row"><input type="checkbox" checked={item.unsafeIfFailed} onChange={(e) => run(api(`/api/checklist/${item.id}`, { method: "PATCH", body: { unsafeIfFailed: e.target.checked } }))} /> Out of service if failed</label>
                  <div className="row-actions">
                    <button className="btn tiny secondary" type="button" aria-label="Move item up" disabled={ii === 0} onClick={() => move(items, items.findIndex((x) => x.id === item.id), -1, "/api/checklist/reorder")}>▲</button>
                    <button className="btn tiny secondary" type="button" aria-label="Move item down" disabled={ii === section.items.length - 1} onClick={() => move(items, items.findIndex((x) => x.id === item.id), 1, "/api/checklist/reorder")}>▼</button>
                    <button className="btn tiny secondary" type="button" onClick={() => { setEditing(item.id); setDraft({ label: item.label, details: item.details, sectionId: item.sectionId }); }}>Edit</button>
                    <button className="btn tiny secondary" type="button" onClick={() => run(api(`/api/checklist/${item.id}`, { method: "PATCH", body: { active: !item.itemActive } }))}>{item.itemActive ? "Retire" : "Restore"}</button>
                  </div>
                </>
              )}
            </article>
          ))}
          {!section.items.length ? <p className="muted">No items in this section.</p> : null}
        </section>
      ))}
    </>
  );
}
