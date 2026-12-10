import { useState } from "react";
import { api } from "../api.js";
import { useYard } from "../yard.jsx";
import { Drawer, Field } from "../components/Shell.jsx";

export default function Yards() {
  const { data, reload, notify } = useYard();
  const [editing, setEditing] = useState(null);
  const [creating, setCreating] = useState(false);
  const [deactivating, setDeactivating] = useState(null);
  if (!data) return <p className="loading">Loading yards…</p>;
  const yards = data.yards || [];
  async function makeDefault(yard) {
    try { await api(`/api/yards/${yard.id}/default`, { method: "POST" }); notify(`${yard.name} is now the default yard`); reload(); } catch (err) { notify(err.message); }
  }
  async function reactivate(yard) {
    try { await api(`/api/yards/${yard.id}`, { method: "PATCH", body: { active: true } }); notify(`${yard.name} is active again`); reload(); } catch (err) { notify(err.message); }
  }
  return (
    <>
      <div className="page-head"><div><h1>Yards</h1><p>Where cans and trucks are based. The default yard is used when a job or truck does not name one.</p></div><button className="btn" type="button" onClick={() => setCreating(true)}>Add yard</button></div>
      <div className="list">
        {yards.map((y) => (
          <article key={y.id} className={`can yard-card${y.active ? "" : " is-off"}`}>
            <div className="yard-title">
              <strong>{y.name}</strong>
              {y.isDefault ? <span className="chip yard-default">Default</span> : null}
              {!y.active ? <span className="chip">Inactive</span> : null}
            </div>
            <div>{y.address}</div>
            {y.lat == null ? <div className="muted">Not on the map yet. The address could not be found. Edit it to try again.</div> : null}
            <div className="yard-counts">
              <span><b>{y.cansHere}</b> can{y.cansHere === 1 ? "" : "s"} here</span>
              <span><b>{y.trucksHome}</b> truck{y.trucksHome === 1 ? "" : "s"} based here</span>
            </div>
            {y.notes ? <div className="muted">{y.notes}</div> : null}
            <div className="row-actions">
              <button className="btn tiny" type="button" onClick={() => setEditing(y)}>Edit</button>
              {y.active && !y.isDefault ? <button className="btn tiny secondary" type="button" onClick={() => makeDefault(y)}>Make default</button> : null}
              {y.active && !y.isDefault ? <button className="btn tiny secondary" type="button" onClick={() => setDeactivating(y)}>Deactivate</button> : null}
              {!y.active ? <button className="btn tiny secondary" type="button" onClick={() => reactivate(y)}>Reactivate</button> : null}
            </div>
          </article>
        ))}
      </div>
      {creating || editing ? <YardForm yard={editing} onClose={() => { setCreating(false); setEditing(null); }} /> : null}
      {deactivating ? <DeactivateYard yard={deactivating} onClose={() => setDeactivating(null)} /> : null}
    </>
  );
}

function YardForm({ yard, onClose }) {
  const { reload, notify } = useYard();
  const [form, setForm] = useState(yard ? { name: yard.name, address: yard.address, notes: yard.notes || "", isDefault: yard.isDefault } : { name: "", address: "", notes: "", isDefault: false });
  const [busy, setBusy] = useState(false);
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  async function save(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const body = { name: form.name, address: form.address, notes: form.notes };
      if (!yard?.isDefault) body.isDefault = form.isDefault;
      const out = yard ? await api(`/api/yards/${yard.id}`, { method: "PATCH", body }) : await api("/api/yards", { method: "POST", body });
      notify(out.yard.lat == null ? "Yard saved, but its address was not found on the map" : "Yard saved");
      reload();
      onClose();
    } catch (err) { notify(err.message); setBusy(false); }
  }
  return (
    <Drawer title={yard ? yard.name : "New yard"} onClose={onClose}>
      <form onSubmit={save}>
        <Field label="Yard name"><input value={form.name} onChange={set("name")} placeholder="North Yard" required /></Field>
        <Field label="Address"><input value={form.address} onChange={set("address")} placeholder="Street, city, state" required /></Field>
        <p className="muted">The address is looked up for the map when you save.</p>
        <Field label="Notes"><textarea value={form.notes} onChange={set("notes")} placeholder="Gate code, hours, who to call" /></Field>
        {yard?.isDefault ? <p className="muted">This is the default yard. To change it, make another yard the default.</p>
          : <label className="check-row"><input type="checkbox" checked={form.isDefault} onChange={(e) => setForm({ ...form, isDefault: e.target.checked })} /> Make this the default yard</label>}
        <button className="btn" type="submit" disabled={busy}>{busy ? "Saving…" : "Save yard"}</button>
      </form>
    </Drawer>
  );
}

function DeactivateYard({ yard, onClose }) {
  const { data, reload, notify } = useYard();
  const others = (data.yards || []).filter((y) => y.active && y.id !== yard.id);
  const needsMove = yard.cansHere > 0 || yard.trucksHome > 0;
  const [target, setTarget] = useState(others.find((y) => y.isDefault)?.id || others[0]?.id || "");
  const [busy, setBusy] = useState(false);
  const parts = [];
  if (yard.cansHere) parts.push(`${yard.cansHere} can${yard.cansHere === 1 ? "" : "s"}`);
  if (yard.trucksHome) parts.push(`${yard.trucksHome} truck${yard.trucksHome === 1 ? "" : "s"} based here`);
  async function go(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await api(`/api/yards/${yard.id}`, { method: "PATCH", body: { active: false, moveToYardId: needsMove ? target : undefined } });
      notify(`${yard.name} is deactivated`);
      reload();
      onClose();
    } catch (err) { notify(err.message); setBusy(false); }
  }
  return (
    <Drawer title={`Deactivate ${yard.name}`} onClose={onClose}>
      <form onSubmit={go}>
        {needsMove ? (
          <>
            <p>{yard.name} still has {parts.join(" and ")}. Pick the yard they move to. Scheduled jobs that return cans here move too.</p>
            <Field label="Move them to">
              <select value={target} onChange={(e) => setTarget(e.target.value)} required>
                {others.map((y) => <option key={y.id} value={y.id}>{y.name}</option>)}
              </select>
            </Field>
          </>
        ) : <p>Nothing is stored at {yard.name}. It will stop showing up in pickers. You can reactivate it later.</p>}
        <button className="btn" type="submit" disabled={busy || (needsMove && !target)}>{busy ? "Working…" : needsMove ? "Move and deactivate" : "Deactivate"}</button>
      </form>
    </Drawer>
  );
}
