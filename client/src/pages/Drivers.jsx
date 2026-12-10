import { useState } from "react";
import { api } from "../api.js";
import { pretripLabel } from "../model.js";
import { useYard } from "../yard.jsx";
import { Drawer, Field } from "../components/Shell.jsx";

export default function Drivers() {
  const { data, reload, notify } = useYard();
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState(null);
  if (!data) return <p className="loading">Loading drivers…</p>;
  return (
    <>
      <div className="page-head"><div><h1>Drivers</h1><p>A new driver has to pre-trip whatever truck they drive.</p></div><button className="btn" type="button" onClick={() => setCreating(true)}>Add driver</button></div>
      <div className="list">
        {data.drivers.map((driver) => {
          const pre = data.pretrip.drivers.find((d) => d.driverId === driver.id);
          return (
            <article key={driver.id} className="can">
              <strong>{driver.name}</strong> {driver.sample ? <span className="chip">Sample</span> : null} {!driver.active ? <span className="chip">Inactive</span> : null}
              <div>{driver.phone} · {driver.truckName || "No truck assigned"}</div>
              {(pre?.trucks || []).map((t) => <div key={t.truckId} className={`chip ${t.status}`}>{t.truckName} · {pretripLabel(t.status)}</div>)}
              <div className="row-actions">
                <button className="btn tiny" type="button" onClick={() => setEditing(driver)}>Edit</button>
                <button className="btn tiny secondary" type="button" onClick={() => api(`/api/drivers/${driver.id}`, { method: "PATCH", body: { active: !driver.active } }).then(reload).catch((e) => notify(e.message))}>{driver.active ? "Deactivate" : "Activate"}</button>
              </div>
            </article>
          );
        })}
      </div>
      {creating || editing ? <DriverForm driver={editing} onClose={() => { setCreating(false); setEditing(null); }} /> : null}
    </>
  );
}

function DriverForm({ driver, onClose }) {
  const { data, reload, notify } = useYard();
  const [form, setForm] = useState(driver ? { ...driver, pin: "" } : { name: "", phone: "", truckId: "", active: true, pin: "" });
  async function save(e) {
    e.preventDefault();
    try {
      const body = { name: form.name, phone: form.phone, truckId: form.truckId || null, active: form.active !== false, ...(form.pin ? { pin: form.pin } : {}) };
      if (driver) await api(`/api/drivers/${driver.id}`, { method: "PATCH", body });
      else await api("/api/drivers", { method: "POST", body });
      notify("Driver saved"); reload(); onClose();
    } catch (err) { notify(err.message); }
  }
  return (
    <Drawer title={driver ? driver.name : "New driver"} onClose={onClose}>
      <form onSubmit={save}>
        <Field label="Name"><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required /></Field>
        <Field label="Phone"><input value={form.phone || ""} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></Field>
        <Field label="Assigned truck"><select value={form.truckId || ""} onChange={(e) => setForm({ ...form, truckId: e.target.value })}><option value="">None</option>{data.trucks.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>
        <Field label={driver ? "New PIN (blank keeps the old one)" : "PIN"} hint="4 digits"><input value={form.pin} onChange={(e) => setForm({ ...form, pin: e.target.value })} inputMode="numeric" required={!driver} /></Field>
        <button className="btn" type="submit">Save</button>
      </form>
    </Drawer>
  );
}
