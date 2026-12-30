import { useEffect, useState } from "react";
import { api } from "../api.js";

export default function Settings() {
  const [settings, setSettings] = useState(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [start, setStart] = useState({ label: "", lat: "", lng: "" });
  const [driveCost, setDriveCost] = useState({ hourly: "", mph: "" });
  const [siteAge, setSiteAge] = useState({ green: "14", yellow: "30" });
  function syncForm(st) {
    setSettings(st);
    setStart({ label: st.routeStart.label, lat: st.routeStart.lat, lng: st.routeStart.lng });
    setDriveCost({ hourly: st.drivingCostPerHour != null ? String(st.drivingCostPerHour) : "", mph: st.avgRoadMph != null ? String(st.avgRoadMph) : "35" });
    setSiteAge({
      green: st.siteAgeGreenMax != null ? String(st.siteAgeGreenMax) : "14",
      yellow: st.siteAgeYellowMax != null ? String(st.siteAgeYellowMax) : "30",
    });
  }
  useEffect(() => {
    api("/api/settings").then((d) => syncForm(d.settings)).catch((e) => setError(e.message));
  }, []);
  async function save(body, msg) {
    setError("");
    try {
      const d = await api("/api/settings", { method: "PATCH", body });
      syncForm(d.settings);
      setNote(msg);
    } catch (e) { setError(e.message); }
  }
  return (
    <div className="settings">
      <div className="page-head">
        <div>
          <h1>Settings</h1>
          <p>Driver photo rule, days-on-site colors, materials hauled away, route start, and backups.</p>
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
      <section className="report-card" aria-label="Days on site colors">
        <h2>Days on site colors</h2>
        <p className="muted">On-site cans on Map and Dumpsters are colored by how long they have been sitting. Cans in the yard, at a dump, or in repair are not colored this way. The day count is always shown with the color.</p>
        <form className="log-form" onSubmit={(e) => {
          e.preventDefault();
          if (String(siteAge.green).trim() === "" || String(siteAge.yellow).trim() === "") {
            setError("Enter whole days from 0 to 3650.");
            return;
          }
          const green = Number(siteAge.green);
          const yellow = Number(siteAge.yellow);
          if (!Number.isInteger(green) || !Number.isInteger(yellow) || green < 0 || yellow < 0 || green > 3650 || yellow > 3650) {
            setError("Enter whole days from 0 to 3650.");
            return;
          }
          if (yellow <= green) {
            setError("Yellow days must be more than green days.");
            return;
          }
          save({ siteAgeGreenMax: green, siteAgeYellowMax: yellow }, `Days on site colors saved: green through ${green}, yellow through ${yellow}, red after that.`);
        }}>
          <label className="field">Green through day
            <input type="number" step="1" min="0" max="3650" inputMode="numeric" value={siteAge.green} onChange={(e) => setSiteAge((s) => ({ ...s, green: e.target.value }))} />
            <small>Default 14. Cans on site this many days or fewer are green.</small>
          </label>
          <label className="field">Yellow through day
            <input type="number" step="1" min="1" max="3650" inputMode="numeric" value={siteAge.yellow} onChange={(e) => setSiteAge((s) => ({ ...s, yellow: e.target.value }))} />
            <small>Default 30. After this day, on-site cans are red. Must be more than the green day.</small>
          </label>
          <div className="row-actions">
            <button className="btn" type="submit" disabled={!settings}>Save day limits</button>
          </div>
        </form>
      </section>
      <MaterialsList onError={setError} onNote={setNote} />
      <section className="report-card dump-cost-settings" aria-label="Dump suggestion cost">
        <h2>Driving cost per hour</h2>
        <p className="muted">Used on the driver screen when no dump is pre-selected, to see if driving farther to a cheaper facility beats paying more per ton nearby. Leave blank to suggest the closest dump by drive time only.</p>
        <form className="log-form" onSubmit={(e) => { e.preventDefault(); save({ drivingCostPerHour: driveCost.hourly.trim() === "" ? null : Number(driveCost.hourly), avgRoadMph: driveCost.mph.trim() === "" ? null : Number(driveCost.mph) }, driveCost.hourly.trim() === "" ? "Driving cost cleared. Drivers will see the closest dump by drive time." : `Driving cost saved ($${driveCost.hourly.trim()}/hr).`); }}>
          <label className="field">Driving cost ($/hr)<input type="number" step="any" min="1" inputMode="decimal" placeholder="e.g. 120" value={driveCost.hourly} onChange={(e) => setDriveCost((c) => ({ ...c, hourly: e.target.value }))} /></label>
          <label className="field">Average road speed (mph)<input type="number" step="any" min="5" max="80" inputMode="decimal" placeholder="35" value={driveCost.mph} onChange={(e) => setDriveCost((c) => ({ ...c, mph: e.target.value }))} /><small>Default 35 mph. Used only as the offline fallback when there's no signal.</small></label>
          <div className="row-actions">
            <button className="btn" type="submit">Save driving cost</button>
            {settings?.drivingCostPerHour != null ? <button className="btn secondary" type="button" onClick={() => save({ drivingCostPerHour: null }, "Driving cost cleared.")}>Clear $/hr</button> : null}
          </div>
        </form>
        <RoutingSource settings={settings} save={save} />
      </section>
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
      <ContractSettings onError={setError} onNote={setNote} />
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

function ContractSettings({ onError, onNote }) {
  const [data, setData] = useState(null);
  const [wording, setWording] = useState("");
  const load = () => api("/api/contracts/settings").then((d) => { setData(d); setWording(d.wording); }).catch((e) => onError(e.message));
  useEffect(() => { load(); }, []);
  if (!data) return null;
  return (
    <section className="report-card" aria-label="Contract wording">
      <h2>Contract wording</h2>
      {!data.attorneyReviewed ? <p className="banner" role="status">An attorney has not reviewed this contract yet. You can still use it. Changes are likely.</p> : <p className="muted">Marked as reviewed by an attorney.</p>}
      <p className="muted">Saving creates a new version. Signed copies keep the wording that was signed. Leave the company street address out.</p>
      <label className="field">Current version {data.version}
        <textarea className="contract-edit" value={wording} onChange={(e) => setWording(e.target.value)} rows={16} />
      </label>
      <div className="row-actions">
        <button className="btn" type="button" onClick={() => api("/api/contracts/settings/wording", { method: "POST", body: { wording } }).then((d) => { setData(d); setWording(d.wording); onNote("Contract wording saved as a new version."); }).catch((e) => onError(e.message))}>Save wording</button>
        {!data.attorneyReviewed ? <button className="btn secondary" type="button" onClick={() => api("/api/contracts/settings/reviewed", { method: "POST", body: {} }).then((d) => { setData(d); onNote("Marked as reviewed."); }).catch((e) => onError(e.message))}>Mark as reviewed</button> : null}
      </div>
      <p className="muted">Earlier versions: {(data.versions || []).map((v) => `v${v.version}`).join(", ")}</p>
    </section>
  );
}

// Drive time source for dump suggestions, and the optional Google Maps key (write-only: never shown back).
function RoutingSource({ settings, save }) {
  const [key, setKey] = useState("");
  if (!settings) return null;
  const env = settings.googleMapsSource === "env";
  const saved = settings.googleMapsSource === "saved";
  return (
    <div className="routing-source">
      <p className="routing-status" role="status"><strong>Drive time source:</strong> {settings.routingMode === "google_traffic" ? "Live traffic (Google Maps)" : "Real roads (OSRM, no traffic)"}</p>
      <p className="muted">Drive times use free real-road routing. Add a Google Maps API key to use live traffic instead. If routing can't be reached, the driver sees the offline estimate.</p>
      {env ? (
        <p className="muted">Google Maps API key is managed by the server environment.</p>
      ) : (
        <form className="log-form" onSubmit={async (e) => { e.preventDefault(); if (!key.trim()) return; await save({ googleMapsApiKey: key.trim() }, "Google Maps API key saved. Live traffic is active."); setKey(""); }}>
          <label className="field">Google Maps API key (optional, for live traffic)
            <input type="password" autoComplete="off" placeholder={saved ? "Key saved — enter a new key to replace it" : "Paste the API key"} value={key} onChange={(e) => setKey(e.target.value)} />
          </label>
          {saved ? <p className="routing-key-saved">Key saved — live traffic active</p> : null}
          <div className="row-actions">
            <button className="btn" type="submit" disabled={!key.trim()}>{saved ? "Replace key" : "Save key"}</button>
            {saved ? <button className="btn secondary" type="button" onClick={() => { setKey(""); save({ googleMapsApiKey: null }, "Google Maps API key removed. Drive times use real roads (OSRM)."); }}>Remove key</button> : null}
          </div>
        </form>
      )}
    </div>
  );
}
