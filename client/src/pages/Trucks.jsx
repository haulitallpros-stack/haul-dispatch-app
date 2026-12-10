import { useState } from "react";
import { api } from "../api.js";
import { pretripLabel } from "../model.js";
import { useYard } from "../yard.jsx";
import { Drawer, Field } from "../components/Shell.jsx";
import RepairCertify from "../components/RepairCertify.jsx";

export default function Trucks() {
  const { data, reload, notify } = useYard();
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState(null);
  const [certify, setCertify] = useState(null);
  if (!data) return <p className="loading">Loading trucks…</p>;
  return (
    <>
      <div className="page-head"><div><h1>Trucks</h1><p>Pre-trip is mandatory on every truck. Adding one does not opt it out.</p></div><button className="btn" type="button" onClick={() => setCreating(true)}>Add truck</button></div>
      <div className="list">
        {data.trucks.map((truck) => {
          const pre = data.pretrip.trucks.find((t) => t.truckId === truck.id);
          return (
            <article key={truck.id} className="can">
              <strong>{truck.name}</strong> · {truck.type} · {truck.status === "available" ? "Available" : "Out of service"}
              <div className={`chip ${pre?.rollup || "missing"}`}>{pretripLabel(pre?.rollup || "missing")}</div>
              {(pre?.drivers || []).map((d) => <div key={d.driverId}>{d.driverName}: {pretripLabel(d.status)}</div>)}
              {truck.yardName ? <div className="muted">Based at {truck.yardName}</div> : null}
              <div className="muted">{truck.notes}</div>
              <div className="muted">Registration {truck.registrationExpires || "—"} · Insurance {truck.insuranceExpires || "—"} · Inspection {truck.inspectionExpires || "—"}</div>
              {(data.defects || []).filter((d) => d.truckId === truck.id).map((d) => (
                <div key={d.id} className="row-actions"><span>{d.itemLabel} · open defect</span>{d.outOfService ? <span className="chip failed">Out of service</span> : null}<button className="btn tiny" type="button" onClick={() => setCertify(d)}>Certify repair</button></div>
              ))}
              <div className="row-actions">
                <button className="btn tiny" type="button" onClick={() => setEditing(truck)}>Edit</button>
                <button className="btn tiny secondary" type="button" onClick={() => api(`/api/trucks/${truck.id}`, { method: "PATCH", body: { status: truck.status === "available" ? "out_of_service" : "available" } }).then(reload).catch((e) => notify(e.message))}>{truck.status === "available" ? "Mark out of service" : "Mark available"}</button>
              </div>
            </article>
          );
        })}
      </div>
      {certify ? <RepairCertify defect={certify} onClose={() => setCertify(null)} onDone={reload} /> : null}
      {creating || editing ? <TruckForm truck={editing} onClose={() => { setCreating(false); setEditing(null); }} /> : null}
    </>
  );
}

function TruckForm({ truck, onClose }) {
  const { data, reload, notify } = useYard();
  const yardList = (data.yards || []).filter((y) => y.active || y.id === truck?.yardId);
  const [form, setForm] = useState(truck || { name: "", type: "Roll-off", status: "available", notes: "" });
  async function save(e) {
    e.preventDefault();
    try {
      if (truck) await api(`/api/trucks/${truck.id}`, { method: "PATCH", body: form });
      else await api("/api/trucks", { method: "POST", body: form });
      notify("Truck saved"); reload(); onClose();
    } catch (err) { notify(err.message); }
  }
  return (
    <Drawer title={truck ? truck.name : "New truck"} onClose={onClose}>
      <form onSubmit={save}>
        <Field label="Name / number"><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required /></Field>
        <Field label="Type"><input value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })} required /></Field>
        <Field label="Status"><select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}><option value="available">Available</option><option value="out_of_service">Out of service</option></select></Field>
        {yardList.length > 1 ? (
          <Field label="Home yard" hint="Cans on this truck's swaps and pickups go back here unless the job says otherwise.">
            <select value={form.yardId || ""} onChange={(e) => setForm({ ...form, yardId: e.target.value || null })}>
              <option value="">Default yard ({(data.yards || []).find((y) => y.isDefault)?.name || "none"})</option>
              {yardList.map((y) => <option key={y.id} value={y.id}>{y.name}</option>)}
            </select>
          </Field>
        ) : null}
        <Field label="Notes"><textarea value={form.notes || ""} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
        <button className="btn" type="submit">Save</button>
      </form>
    </Drawer>
  );
}
