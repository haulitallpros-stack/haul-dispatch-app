import { useEffect, useState } from "react";
import { api } from "../api.js";

export default function Settings() {
  const [settings, setSettings] = useState(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [start, setStart] = useState({ label: "", lat: "", lng: "" });
  useEffect(() => {
    api("/api/settings").then((d) => { setSettings(d.settings); setStart({ label: d.settings.routeStart.label, lat: d.settings.routeStart.lat, lng: d.settings.routeStart.lng }); }).catch((e) => setError(e.message));
  }, []);
  async function save(body, msg) {
    setError("");
    try {
      const d = await api("/api/settings", { method: "PATCH", body });
      setSettings(d.settings);
      setStart({ label: d.settings.routeStart.label, lat: d.settings.routeStart.lat, lng: d.settings.routeStart.lng });
      setNote(msg);
    } catch (e) { setError(e.message); }
  }
  return (
    <div className="settings">
      <div className="page-head">
        <div>
          <h1>Settings</h1>
          <p>Driver photo rule, materials hauled away, route start, and backups.</p>
        </div>
      </div>
      {error ? <p className="error">{error}</p> : null}
      {note ? <p className="banner" role="status">{note}</p> : null}
      <section className="report-card">
        <h2>Drop and pickup photos</h2>
        <label className="toggle-row">
          <input type="checkbox" role="switch" checked={!!settings?.requirePhotos} disabled={!settings}
            onChange={(e) => save({ requirePhotos: e.target.checked }, e.target.checked ? "Photos are now required to complete a drop or pickup." : "Photos are now optional.")} />
          <span><strong>Require photos</strong><br /><span className="muted">On: the driver can't finish a drop or pickup without a photo. Off: photos are optional.</span></span>
        </label>
      </section>
      <MaterialsList onError={setError} onNote={setNote} />
      <DualAccess onError={setError} onNote={setNote} />
      <section className="report-card">
        <h2>Route start for suggested stop order</h2>
        <p className="muted">"Suggest order" starts from here. Default is the main yard{settings?.routeStart?.source === "custom" ? "" : " (in use)"}.</p>
        <form className="log-form" onSubmit={(e) => { e.preventDefault(); save({ routeStart: start }, "Route start saved."); }}>
          <label className="field">Label<input value={start.label} onChange={(e) => setStart((s) => ({ ...s, label: e.target.value }))} /></label>
          <label className="field">Latitude<input type="number" step="any" inputMode="decimal" value={start.lat} onChange={(e) => setStart((s) => ({ ...s, lat: e.target.value }))} /></label>
          <label className="field">Longitude<input type="number" step="any" inputMode="decimal" value={start.lng} onChange={(e) => setStart((s) => ({ ...s, lng: e.target.value }))} /></label>
          <div className="row-actions">
            <button className="btn" type="submit">Save start</button>
            <button className="btn secondary" type="button" onClick={() => save({ routeStart: null }, "Route start set back to the main yard.")}>Use main yard</button>
          </div>
        </form>
      </section>
      <section className="report-card">
        <h2>Backup</h2>
        <p>One file with everything: customers, jobs, cans, tickets, inspections, and every photo and signature. Download one before big changes and keep a recent copy off this computer.</p>
        <p>
          <a className="btn" href="/api/admin/backup" download>Download backup</a>
        </p>
        <p className="muted">The file is a snapshot taken while the app is running, so it is safe to download any time. It can take a moment if there are many photos. To restore, follow "Restore from a backup" in the README.</p>
      </section>
    </div>
  );
}

// Materials the driver picks when a load is hauled away. Hidden materials stay on past loads and reports.
function MaterialsList({ onError, onNote }) {
  const [list, setList] = useState(null);
  const [name, setName] = useState("");
  const [editing, setEditing] = useState(null); // { id, name }
  const load = () => api("/api/materials").then((d) => setList(d.materials)).catch((e) => onError(e.message));
  useEffect(() => { load(); }, []);
  async function run(fn, msg) {
    onError("");
    try { await fn(); await load(); onNote(msg); } catch (e) { onError(e.message); }
  }
  return (
    <section className="report-card materials-settings" aria-label="Materials hauled away">
      <h2>Materials hauled away</h2>
      <p className="muted">Drivers must pick one of these when they finish a pickup or swap. Hiding a material takes it off the driver's buttons; loads that already have it keep it, and reports still show it.</p>
      <ul className="materials-list">
        {(list || []).map((m) => (
          <li key={m.id} className={m.hidden ? "is-hidden" : ""}>
            {editing?.id === m.id ? (
              <form className="material-edit" onSubmit={(e) => { e.preventDefault(); run(() => api(`/api/materials/${m.id}`, { method: "PATCH", body: { name: editing.name } }), `Renamed to ${editing.name}.`).then(() => setEditing(null)); }}>
                <input value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} aria-label={`New name for ${m.name}`} maxLength={60} />
                <button className="btn tiny" type="submit">Save</button>
                <button className="btn secondary tiny" type="button" onClick={() => setEditing(null)}>Cancel</button>
              </form>
            ) : (
              <>
                <strong>{m.name}</strong>{m.hidden ? <span className="chip">Hidden</span> : null}
                <span className="material-actions">
                  <button className="btn secondary tiny" type="button" onClick={() => setEditing({ id: m.id, name: m.name })}>Rename</button>
                  <button className="btn secondary tiny" type="button" onClick={() => run(() => api(`/api/materials/${m.id}`, { method: "PATCH", body: { hidden: !m.hidden } }), m.hidden ? `${m.name} is back on the driver's list.` : `${m.name} is hidden. Past loads keep it.`)}>{m.hidden ? "Show" : "Hide"}</button>
                </span>
              </>
            )}
          </li>
        ))}
      </ul>
      <form className="material-add" onSubmit={(e) => { e.preventDefault(); if (!name.trim()) return; run(() => api("/api/materials", { method: "POST", body: { name } }), `Added ${name.trim()}.`).then(() => setName("")); }}>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Add a material, e.g. Concrete" aria-label="New material name" maxLength={60} />
        <button className="btn tiny" type="submit" disabled={!name.trim()}>Add</button>
      </form>
    </section>
  );
}

// Who can use both Dispatch and Driver view. Per person; only the office can change it.
function DualAccess({ onError, onNote }) {
  const [data, setData] = useState(null);
  const [links, setLinks] = useState({}); // admin userId -> chosen driver profile
  const load = () => api("/api/access").then(setData).catch((e) => onError(e.message));
  useEffect(() => { load(); }, []);
  async function run(fn, msg) {
    onError("");
    try { setData(await fn()); onNote(msg); } catch (e) { onError(e.message); }
  }
  if (!data) return null;
  const nameOf = (id) => data.drivers.find((d) => d.driverId === id)?.name || "";
  return (
    <section className="report-card dual-access" aria-label="Dispatch and Driver access">
      <h2>Dispatch and Driver access</h2>
      <p className="muted">Let someone use both Dispatch and the Driver view, and switch between them with one tap without signing out. Everyone else stays where they are: drivers on the Driver view, the office on Dispatch.</p>
      <h3>Office logins</h3>
      <ul className="access-list">
        {data.admins.map((a) => {
          const chosen = links[a.userId] ?? a.linkedDriverId ?? "";
          return (
            <li key={a.userId}>
              <div className="access-row">
                <strong>{a.name}</strong><span className="muted">({a.username})</span>
                {a.driverAccess ? <span className="chip can-changed">Driver view on{a.linkedDriverId ? ` · drives as ${nameOf(a.linkedDriverId)}` : ""}</span> : <span className="chip">Dispatch only</span>}
              </div>
              <div className="access-row">
                <select value={chosen} aria-label={`Driver profile for ${a.username}`} onChange={(e) => setLinks((l) => ({ ...l, [a.userId]: e.target.value }))}>
                  <option value="">Pick the driver profile…</option>
                  {data.driversForLink.map((d) => <option key={d.driverId} value={d.driverId}>{d.name}</option>)}
                </select>
                {a.driverAccess ? (
                  <>
                    {chosen && chosen !== a.linkedDriverId ? <button className="btn tiny" type="button" onClick={() => run(() => api(`/api/access/admins/${a.userId}`, { method: "PATCH", body: { enabled: true, driverId: chosen } }), "Driver profile changed.")}>Use this profile</button> : null}
                    <button className="btn secondary tiny" type="button" onClick={() => run(() => api(`/api/access/admins/${a.userId}`, { method: "PATCH", body: { enabled: false } }), "Driver view turned off for this office login.")}>Turn off Driver view</button>
                  </>
                ) : (
                  <button className="btn tiny" type="button" disabled={!chosen} onClick={() => run(() => api(`/api/access/admins/${a.userId}`, { method: "PATCH", body: { enabled: true, driverId: chosen } }), "Driver view turned on for this office login.")}>Allow Driver view</button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <h3>Drivers</h3>
      <ul className="access-list">
        {data.drivers.map((d) => (
          <li key={d.driverId}>
            <div className="access-row">
              <strong>{d.name}</strong>{!d.active ? <span className="chip">Inactive</span> : null}
              {d.officeAccess ? <span className="chip can-changed">Dispatch on</span> : <span className="chip">Driver only</span>}
              <button className={`btn tiny${d.officeAccess ? " secondary" : ""}`} type="button" onClick={() => run(() => api(`/api/access/drivers/${d.driverId}`, { method: "PATCH", body: { enabled: !d.officeAccess } }), d.officeAccess ? `${d.name} can only use the Driver view now.` : `${d.name} can now use Dispatch too.`)}>{d.officeAccess ? "Turn off Dispatch" : "Allow Dispatch"}</button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
