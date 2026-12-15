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
          <p>Driver photo rule, route start, and backups.</p>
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
