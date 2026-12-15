import { useEffect, useState } from "react";
import { api } from "../api.js";

// Truck log: daily miles, fuel (an expense log, not billing) and maintenance. Summary for the chosen period.
const KINDS = [["miles", "Miles"], ["fuel", "Fuel"], ["maintenance", "Maintenance"]];
const CATS = [["oil", "Oil"], ["tires", "Tires"], ["inspection", "Inspection"], ["repair", "Repair"], ["other", "Other"]];
const localToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const monthStart = () => `${localToday().slice(0, 7)}-01`;
const money = (n) => `$${Number(n || 0).toFixed(2)}`;
const blank = () => ({ truckId: "", date: localToday(), kind: "miles", miles: "", gallons: "", cost: "", category: "oil", notes: "" });

export default function TruckLog() {
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(localToday());
  const [truckId, setTruckId] = useState("");
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [form, setForm] = useState(null); // null | { id?, ... }
  const [saving, setSaving] = useState(false);
  const load = () => {
    const q = new URLSearchParams();
    if (from) q.set("from", from);
    if (to) q.set("to", to);
    if (truckId) q.set("truckId", truckId);
    return api(`/api/truck-log?${q}`).then((d) => { setData(d); setError(""); }).catch((e) => setError(e.message));
  };
  useEffect(() => { load(); }, [from, to, truckId]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  async function save(e) {
    e.preventDefault();
    setSaving(true);
    try {
      await api(form.id ? `/api/truck-log/${form.id}` : "/api/truck-log", { method: form.id ? "PATCH" : "POST", body: form });
      setForm(null);
      await load();
    } catch (err) { setError(err.message); } finally { setSaving(false); }
  }
  async function remove(entry) {
    if (!window.confirm("Delete this truck log entry?")) return;
    try { await api(`/api/truck-log/${entry.id}`, { method: "DELETE" }); await load(); } catch (err) { setError(err.message); }
  }
  const s = data?.summary;
  return (
    <div className="truck-log">
      <div className="page-head">
        <div><h1>Truck log</h1><p>Daily miles, fuel, and maintenance for your trucks.</p></div>
        <div className="page-actions"><button className="btn" type="button" onClick={() => setForm(blank())}>+ Add entry</button></div>
      </div>
      <div className="hist-filter log-filter">
        <label className="field">From<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="field">To<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <label className="field">Truck
          <select value={truckId} onChange={(e) => setTruckId(e.target.value)}>
            <option value="">All trucks</option>
            {(data?.trucks || []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </label>
      </div>
      {error ? <p className="error">{error}</p> : null}
      {s ? (
        <section className="report-totals log-summary" aria-label="Summary for this period">
          <div className="stat"><span>Miles</span><strong>{s.miles}</strong></div>
          <div className="stat"><span>Fuel</span><strong>{s.gallons} gal</strong><small>{money(s.fuelCost)}</small></div>
          <div className="stat"><span>Maintenance</span><strong>{money(s.maintenanceCost)}</strong><small>{s.maintenanceEntries} {s.maintenanceEntries === 1 ? "entry" : "entries"}</small></div>
          <div className="stat"><span>Miles per gallon</span><strong>{s.mpg ?? "—"}</strong></div>
          <div className="stat"><span>Cost per mile</span><strong>{s.costPerMile == null ? "—" : money(s.costPerMile)}</strong><small>fuel + maintenance</small></div>
        </section>
      ) : null}
      {form ? (
        <form className="panel log-form" onSubmit={save}>
          <div className="period-tabs" role="group" aria-label="Entry type">
            {KINDS.map(([id, label]) => <button key={id} type="button" className={form.kind === id ? "on" : ""} aria-pressed={form.kind === id} onClick={() => setForm((f) => ({ ...f, kind: id }))}>{label}</button>)}
          </div>
          <label className="field">Date<input type="date" value={form.date} onChange={set("date")} required /></label>
          <label className="field">Truck
            <select value={form.truckId || ""} onChange={set("truckId")}>
              <option value="">No truck</option>
              {(data?.trucks || []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
          {form.kind !== "maintenance" ? <label className="field">Miles{form.kind === "fuel" ? " (optional)" : ""}<input type="number" inputMode="decimal" min="0" step="0.1" value={form.miles ?? ""} onChange={set("miles")} /></label> : null}
          {form.kind === "fuel" ? (
            <>
              <label className="field">Gallons<input type="number" inputMode="decimal" min="0" step="0.01" value={form.gallons ?? ""} onChange={set("gallons")} /></label>
              <label className="field">Spent on fuel ($)<input type="number" inputMode="decimal" min="0" step="0.01" value={form.cost ?? ""} onChange={set("cost")} /></label>
            </>
          ) : null}
          {form.kind === "maintenance" ? (
            <>
              <label className="field">Type
                <select value={form.category || "other"} onChange={set("category")}>{CATS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select>
              </label>
              <label className="field">Cost ($)<input type="number" inputMode="decimal" min="0" step="0.01" value={form.cost ?? ""} onChange={set("cost")} /></label>
            </>
          ) : null}
          <label className="field">Notes<input value={form.notes || ""} onChange={set("notes")} maxLength={1000} /></label>
          <div className="row-actions">
            <button className="btn" type="submit" disabled={saving}>{saving ? "Saving…" : "Save entry"}</button>
            <button className="btn secondary" type="button" onClick={() => setForm(null)}>Cancel</button>
          </div>
        </form>
      ) : null}
      <div className="list">
        {(data?.entries || []).map((e) => (
          <article key={e.id} className="can log-entry">
            <div className="row-actions">
              <span className="chip">{KINDS.find(([id]) => id === e.kind)?.[1]}{e.kind === "maintenance" && e.category ? ` · ${CATS.find(([id]) => id === e.category)?.[1] || e.category}` : ""}</span>
              <span className="muted">{e.date}{e.truckName ? ` · ${e.truckName}` : ""}</span>
            </div>
            <div>
              {e.miles != null ? <strong>{e.miles} mi </strong> : null}
              {e.gallons != null ? <span>{e.gallons} gal </span> : null}
              {e.cost != null ? <span>{money(e.cost)}</span> : null}
            </div>
            {e.notes ? <div className="muted">{e.notes}</div> : null}
            <div className="row-actions">
              <button className="btn secondary tiny" type="button" onClick={() => setForm({ ...e, truckId: e.truckId || "", miles: e.miles ?? "", gallons: e.gallons ?? "", cost: e.cost ?? "", category: e.category || "other" })}>Edit</button>
              <button className="btn secondary tiny" type="button" onClick={() => remove(e)}>Delete</button>
            </div>
          </article>
        ))}
        {data && !data.entries.length ? <p className="muted">No truck log entries in this period.</p> : null}
      </div>
    </div>
  );
}
