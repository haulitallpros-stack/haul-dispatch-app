import { tonsText } from "../tons.js";
import { useEffect, useState } from "react";
import { api } from "../api.js";
import { useYard } from "../yard.jsx";
import { Drawer, Field } from "../components/Shell.jsx";
import { Gallery, Uploader } from "../components/Gallery.jsx";
import NetWeightField from "../components/NetWeight.jsx";
import { netLbFromEntry } from "../tons.js";

export default function Facilities({ focusTripId = "", onFocusDone }) {
  const { data, reload, notify } = useYard();
  const [editing, setEditing] = useState(null);
  const [creating, setCreating] = useState(false);
  const [trip, setTrip] = useState(null);
  const [logging, setLogging] = useState(false);
  useEffect(() => {
    if (!focusTripId || !data) return;
    const t = (data.dumpTrips || []).find((x) => x.id === focusTripId);
    if (t) setTrip(t);
    onFocusDone?.();
  }, [focusTripId, data]);
  if (!data) return <p className="loading">Loading facilities…</p>;
  return (
    <>
      <div className="page-head"><div><h1>Facilities</h1><p>Where loads get dumped. A scale ticket's fee is copied off the paper. This app does not invoice anyone.</p></div><button className="btn" type="button" onClick={() => setCreating(true)}>Add facility</button></div>
      <div className="list">
        {data.facilities.map((f) => (
          <article key={f.id} className="can">
            <strong>{f.name}</strong> {f.sample ? <span className="chip">Sample</span> : null} {!f.active ? <span className="chip">Retired</span> : null}
            <div>{f.address}</div>
            <div className="muted">{f.hours}</div>
            <div>{f.materials}</div>
            <div className="muted">{f.notes}</div>
            <button className="btn tiny" type="button" onClick={() => setEditing(f)}>Edit</button>
          </article>
        ))}
      </div>
      <div className="page-head"><h2>Dump trips</h2><button className="btn" type="button" onClick={() => setLogging(true)}>Log dump trip</button></div>
      <div className="list">
        {data.dumpTrips.map((t) => (
          <article key={t.id} className="can">
            <strong>{t.tripDate}</strong> · {t.facilityName} {t.dumpsterNumber ? `· can ${t.dumpsterNumber}` : ""} {t.tonnage != null ? `· ${tonsText(t.tonnage)}` : ""}
            <div>{t.notes}</div>
            <button className="btn tiny" type="button" onClick={() => setTrip(t)}>Open</button>
          </article>
        ))}
      </div>
      {creating || editing ? <FacilityForm facility={editing} onClose={() => { setCreating(false); setEditing(null); }} /> : null}
      {logging ? <TripForm onClose={() => setLogging(false)} /> : null}
      {trip ? <TripDetail trip={trip} onClose={() => setTrip(null)} /> : null}
    </>
  );
}

function FacilityForm({ facility, onClose }) {
  const { reload, notify } = useYard();
  const [form, setForm] = useState(facility || { name: "", address: "", phone: "", hours: "", materials: "", notes: "", active: true });
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  async function save(e) {
    e.preventDefault();
    try {
      if (facility) await api(`/api/facilities/${facility.id}`, { method: "PATCH", body: form });
      else await api("/api/facilities", { method: "POST", body: form });
      notify("Facility saved");
      reload();
      onClose();
    } catch (err) { notify(err.message); }
  }
  return (
    <Drawer title={facility ? facility.name : "New facility"} onClose={onClose}>
      <form onSubmit={save}>
        {["name", "address", "phone", "hours", "materials"].map((key) => <Field key={key} label={key}><input value={form[key] || ""} onChange={set(key)} required={key === "name" || key === "address"} /></Field>)}
        <Field label="Notes"><textarea value={form.notes || ""} onChange={set("notes")} /></Field>
        <button className="btn" type="submit">Save</button>
      </form>
    </Drawer>
  );
}

function TripForm({ onClose }) {
  const { data, reload, notify } = useYard();
  const [form, setForm] = useState({ tripDate: data.today, facilityId: data.facilities[0]?.id || "", dumpsterId: "", tonnage: "", notes: "", placeCan: true });
  const [net, setNet] = useState({ value: "", unit: "ton" });
  async function save(e) {
    e.preventDefault();
    try {
      const lb = netLbFromEntry(net.value, net.unit);
      if (Number.isNaN(lb)) throw new Error("Enter the net weight as a number, like 3.45 tons or 6900 lbs.");
      // Dump trips keep tons.
      const tonnage = lb == null ? "" : String(Math.round((lb / 2000) * 10000) / 10000);
      await api("/api/dump-trips", { method: "POST", body: { ...form, tonnage, dumpsterId: form.dumpsterId || null, placeCan: form.placeCan } });
      notify("Dump trip logged");
      reload();
      onClose();
    } catch (err) { notify(err.message); }
  }
  return (
    <Drawer title="Log dump trip" onClose={onClose}>
      <form onSubmit={save}>
        <Field label="Date"><input type="date" value={form.tripDate} onChange={(e) => setForm({ ...form, tripDate: e.target.value })} /></Field>
        <Field label="Facility"><select value={form.facilityId} onChange={(e) => setForm({ ...form, facilityId: e.target.value })}>{data.facilities.filter((f) => f.active).map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select></Field>
        <Field label="Can"><select value={form.dumpsterId} onChange={(e) => setForm({ ...form, dumpsterId: e.target.value })}><option value="">None</option>{data.dumpsters.filter((c) => !c.retired).map((c) => <option key={c.id} value={c.id}>{c.number}</option>)}</select></Field>
        <NetWeightField id="trip-net" value={net.value} unit={net.unit} onChange={setNet} />
        <label><input type="checkbox" checked={form.placeCan} onChange={(e) => setForm({ ...form, placeCan: e.target.checked })} /> Mark that can at this facility</label>
        <Field label="Notes"><textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
        <button className="btn" type="submit">Save trip</button>
      </form>
    </Drawer>
  );
}

function TripDetail({ trip, onClose }) {
  const { data } = useYard();
  const [files, setFiles] = useState([]);
  useEffect(() => { api(`/api/attachments?dumpTripId=${trip.id}`).then((d) => setFiles(d.attachments)).catch(() => {}); }, [trip.id]);
  return (
    <Drawer title={`${trip.facilityName} · ${trip.dumpsterNumber || "no can"}`} onClose={onClose}>
      <p>{trip.tripDate} {trip.tonnage != null ? `· ${tonsText(trip.tonnage)}` : ""}</p>
      <p>{trip.notes}</p>
      <Gallery attachments={files} />
      <Uploader kind="weight_ticket" dumpTripId={trip.id} dumpsterId={trip.dumpsterId} facilities={data.facilities} onDone={() => api(`/api/attachments?dumpTripId=${trip.id}`).then((d) => setFiles(d.attachments))} />
    </Drawer>
  );
}
