import { useEffect, useState } from "react";
import { api } from "../api.js";
import { formatDay, jobLabel } from "../model.js";
import { useYard } from "../yard.jsx";
import { Field } from "../components/Shell.jsx";
import { Modal } from "../components/CancelDelete.jsx";

const FREQS = [
  { id: "weekly", label: "Every week" },
  { id: "biweekly", label: "Every 2 weeks" },
  { id: "monthly", label: "Every month" },
];

export default function Repeats({ onOpenJob }) {
  const { data, notify, reload } = useYard();
  const [series, setSeries] = useState(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(null);
  const [detail, setDetail] = useState(null);

  async function load() {
    try {
      const d = await api("/api/job-series");
      setSeries(d.series || []);
      setError("");
    } catch (err) {
      setError(err.message);
    }
  }
  useEffect(() => { load(); }, []);

  async function act(id, path, ok) {
    try {
      await api(`/api/job-series/${id}/${path}`, { method: "POST", body: {} });
      notify(ok);
      await load();
      await reload().catch(() => {});
    } catch (err) {
      notify(err.message);
    }
  }

  if (!data) return <p className="loading">Loading repeats…</p>;
  const tz = data.company?.tz;
  const rows = series || [];
  const live = rows.filter((s) => s.status !== "stopped");
  const stopped = rows.filter((s) => s.status === "stopped");

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Repeats</h1>
          <p>Standing jobs that land on Dispatch, Jobs, and Calendar by themselves. Pause takes upcoming jobs off the board and the driver's list. Resume puts back the ones from today forward. Change or stop them here.</p>
        </div>
      </div>
      {error ? <p className="error">{error}</p> : null}
      {!series ? <p className="loading">Loading repeats…</p> : null}
      {series && !live.length ? <p className="muted">No active repeats. Open a job and set it to repeat every week, every 2 weeks, or every month.</p> : null}
      <div className="list">
        {live.map((s) => (
          <article key={s.id} className="can repeat-card">
            <div className="row-actions">
              <span className={`chip ${s.jobType}`}>{jobLabel(s.jobType)}</span>
              <span className={`chip repeat-chip${s.status === "paused" ? " paused" : ""}`}>{s.status === "paused" ? "Paused" : s.freqLabel}</span>
            </div>
            <strong>{s.customerName}</strong>
            <div>{s.address}</div>
            <div className="muted">
              {s.sizeLabel ? `${s.sizeLabel} · ` : ""}
              {s.nextDate ? `Next ${formatDay(s.nextDate, tz)}` : "No upcoming jobs"}
              {s.endDate ? ` · ends ${formatDay(s.endDate, tz)}` : " · no end date"}
              {s.upcomingCount ? ` · ${s.upcomingCount} upcoming` : ""}
            </div>
            <div className="row-actions">
              <button className="btn tiny" type="button" onClick={async () => {
                try { setDetail(await api(`/api/job-series/${s.id}`)); } catch (err) { notify(err.message); }
              }}>See jobs</button>
              <button className="btn tiny secondary" type="button" onClick={() => setEditing(s)}>Change</button>
              {s.status === "paused"
                ? <button className="btn tiny" type="button" onClick={() => act(s.id, "resume", "Repeat resumed.")}>Resume</button>
                : <button className="btn tiny secondary" type="button" onClick={() => {
                  if (window.confirm(`Pause the repeat for ${s.customerName}? Upcoming jobs come off Dispatch, Jobs, Calendar, and the driver's list. Resume puts back the ones from today forward.`)) {
                    act(s.id, "pause", "Repeat paused. Upcoming jobs are off the board until you resume.");
                  }
                }}>Pause</button>}
              <button className="btn tiny delete-btn" type="button" onClick={() => {
                if (window.confirm(`Stop the repeat for ${s.customerName}? Future jobs that have not started will be canceled. Finished jobs stay.`)) {
                  act(s.id, "stop", "Repeat stopped.");
                }
              }}>Stop</button>
            </div>
          </article>
        ))}
      </div>
      {stopped.length ? (
        <>
          <h2 className="repeat-stopped-head">Stopped</h2>
          <div className="list">
            {stopped.map((s) => (
              <article key={s.id} className="can repeat-card">
                <div className="row-actions"><span className="chip">{s.freqLabel}</span><span className="chip">Stopped</span></div>
                <strong>{s.customerName}</strong>
                <div>{s.address}</div>
              </article>
            ))}
          </div>
        </>
      ) : null}
      {editing ? <ChangeRepeat series={editing} onClose={() => setEditing(null)} onSaved={async () => { setEditing(null); await load(); await reload().catch(() => {}); }} /> : null}
      {detail ? (
        <Modal title={`${detail.series.customerName} repeats`} onClose={() => setDetail(null)}>
          <p className="muted">{detail.series.freqLabel}{detail.series.endDate ? ` · ends ${detail.series.endDate}` : ""}</p>
          <ul className="repeat-job-list">
            {(detail.jobs || []).map((j) => (
              <li key={j.id}>
                <button type="button" className="link-btn" onClick={() => { setDetail(null); onOpenJob?.({ jobId: j.id }); }}>
                  {j.scheduledDate} · {j.status.replace("_", " ")}{j.detached ? " · this job only" : ""}
                </button>
              </li>
            ))}
          </ul>
        </Modal>
      ) : null}
    </>
  );
}

function ChangeRepeat({ series, onClose, onSaved }) {
  const { notify } = useYard();
  const [freq, setFreq] = useState(series.freq);
  const [endDate, setEndDate] = useState(series.endDate || "");
  const [notes, setNotes] = useState(series.notes || "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api(`/api/job-series/${series.id}`, { method: "PATCH", body: { freq, endDate, notes } });
      notify("Repeat updated. Future jobs that have not started were changed. Finished jobs were left alone.");
      onSaved();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }
  return (
    <Modal title="Change this repeat" onClose={onClose}>
      <form onSubmit={save}>
        <p><strong>{series.customerName}</strong> · {series.address}</p>
        <Field label="Repeat">
          <div className="seg">{FREQS.map((f) => <button type="button" key={f.id} aria-pressed={freq === f.id} onClick={() => setFreq(f.id)}>{f.label}</button>)}</div>
        </Field>
        <Field label="End date" hint="Optional. Leave blank to keep going.">
          <input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
        </Field>
        <Field label="Notes for future jobs"><textarea value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
        {error ? <p className="error">{error}</p> : null}
        <div className="cd-actions">
          <button className="btn secondary" type="button" onClick={onClose}>Cancel</button>
          <button className="btn" disabled={busy} type="submit">{busy ? "Saving…" : "Save repeat"}</button>
        </div>
      </form>
    </Modal>
  );
}
