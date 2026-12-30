import { useEffect, useState } from "react";
import { api } from "../api.js";
import { sendOrQueue } from "../queue.js";
import { formatStamp } from "../model.js";
import { RepeatScopeDialog } from "./RepeatBits.jsx";


export function Modal({ title, onClose, children }) {
  return (
    <div className="cd-back" onMouseDown={onClose}>
      <div className="cd-modal" role="dialog" aria-modal="true" aria-label={title} onMouseDown={(e) => e.stopPropagation()}>
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  );
}

function recordsText(r) {
  const parts = [];
  if (r.tickets) parts.push(`${r.tickets} weight ${r.tickets === 1 ? "ticket" : "tickets"}`);
  if (r.photos) parts.push(`${r.photos} ${r.photos === 1 ? "photo" : "photos"}`);
  if (r.dumpTrips) parts.push(`${r.dumpTrips} dump ${r.dumpTrips === 1 ? "trip" : "trips"}`);
  return parts.join(", ");
}

export function CancelDialog({ job, onClose, onDone }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [scope, setScope] = useState(job.seriesId && job.status !== "done" ? "" : "this");
  async function go(nextScope = scope) {
    if (job.seriesId && job.status !== "done" && !nextScope) return;
    setBusy(true);
    setError("");
    try {
      const result = await sendOrQueue(`/api/jobs/${job.id}/cancel`, "POST", { reason, repeatScope: nextScope || "this" });
      onDone(result);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }
  if (job.seriesId && job.status !== "done" && !scope) {
    return (
      <RepeatScopeDialog
        title="Cancel a repeating job"
        job={job}
        actionLabel="cancel"
        onClose={onClose}
        onPick={(picked) => setScope(picked)}
      />
    );
  }
  return (
    <Modal title="Cancel this load?" onClose={onClose}>
      <p><strong>{job.customerName}</strong> · {job.address}</p>
      <p className="muted">It stays in history and customer history with a “Canceled” badge, and leaves the boards, look-ahead and the driver's list. You can undo this.</p>
      {job.seriesId && scope === "future" ? <p className="warn-note">This and the later repeats will be canceled, and the repeat will stop.</p> : null}
      {job.seriesId && scope === "this" ? <p className="muted">Only this date is canceled. Later repeats stay on the schedule.</p> : null}
      {job.status === "done" ? <p className="warn-note">This load is already finished. The cans will not be moved.</p> : null}
      <label className="field"><span>Reason (optional)</span><input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="Customer called it off" /></label>
      {error ? <p className="error">{error}</p> : null}
      <div className="cd-actions">
        <button className="btn secondary" type="button" onClick={onClose} disabled={busy}>Keep load</button>
        <button className="btn danger" type="button" onClick={() => go()} disabled={busy}>{busy ? "Canceling…" : "Cancel load"}</button>
      </div>
    </Modal>
  );
}

export function DeleteDialog({ job, onClose, onDone }) {
  const [records, setRecords] = useState(null);
  const [second, setSecond] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    api(`/api/jobs/${job.id}/delete-info`).then((d) => setRecords(d.records)).catch(() => setRecords({ tickets: 0, photos: 0, dumpTrips: 0, total: 0 }));
  }, [job.id]);
  const hasRecords = !!records?.total;
  async function go(confirmRecords) {
    setBusy(true);
    setError("");
    try {
      const result = await sendOrQueue(`/api/jobs/${job.id}`, "DELETE", confirmRecords ? { confirmRecords: true } : {});
      onDone(result);
    } catch (err) {
      if (err.status === 409 && err.data?.needsConfirm) {
        setRecords(err.data.records);
        setSecond(true);
        setBusy(false);
        return;
      }
      setError(err.message);
      setBusy(false);
    }
  }
  return (
    <Modal title={second ? "Delete anyway?" : "Delete permanently?"} onClose={onClose}>
      <p><strong>{job.customerName}</strong> · {job.address}</p>
      {!second ? (
        <>
          <p className="muted">This removes the load for good, with its time entries and notifications. It cannot be undone.</p>
          {hasRecords ? <p className="warn-note">This load has {recordsText(records)}. They will not be deleted, but they will no longer be linked to this load. To keep everything together, use Cancel instead.</p> : null}
        </>
      ) : (
        <p className="warn-note">Second check: this load has {recordsText(records)}. Delete the load and keep those records unlinked?</p>
      )}
      {error ? <p className="error">{error}</p> : null}
      <div className="cd-actions">
        <button className="btn secondary" type="button" onClick={onClose} disabled={busy}>Keep load</button>
        {!second ? (
          <button className="btn danger" type="button" onClick={() => (hasRecords ? setSecond(true) : go(false))} disabled={busy || !records}>{busy ? "Deleting…" : "Delete permanently"}</button>
        ) : (
          <button className="btn danger" type="button" onClick={() => go(true)} disabled={busy}>{busy ? "Deleting…" : "Yes, delete and keep records"}</button>
        )}
      </div>
    </Modal>
  );
}

// One-tap Cancel (and Delete for the office) used on cards and in the drawer.
export function LoadActions({ job, allowDelete = true, onChanged, refresh, notify = () => {}, compact = true }) {
  const reload = async () => { await refresh?.(); };
  const [dialog, setDialog] = useState(null);
  const canceled = job.status === "cancelled";

  async function afterCancel(result) {
    setDialog(null);
    await reload();
    if (result?.queued) notify("Saved on this device. The cancel will sync when you're back online.");
    else if (result?.warning) notify(result.warning);
    else notify(`Load canceled${result?.released?.length ? `. Can ${result.released.join(", ")} released` : ""}.`);
    onChanged?.(result);
  }
  async function afterDelete(result) {
    setDialog(null);
    await reload();
    notify(result?.queued ? "Saved on this device. The delete will sync when you're back online." : "Load deleted.");
    onChanged?.(result);
  }
  async function undo() {
    try {
      const result = await sendOrQueue(`/api/jobs/${job.id}/restore`, "POST", {});
      await reload();
      notify(result?.queued ? "Saved on this device. The undo will sync when you're back online." : "Load restored.");
      onChanged?.(result);
    } catch (err) {
      notify(err.message);
    }
  }

  return (
    <span className={compact ? "load-actions" : "load-actions wide"} onClick={(e) => e.stopPropagation()}>
      {canceled ? (
        <button className="btn tiny secondary" type="button" onClick={undo}>Undo cancel</button>
      ) : (
        <button className="btn tiny cancel-btn" type="button" onClick={() => setDialog("cancel")} aria-label={`Cancel load for ${job.customerName}`}>Cancel</button>
      )}
      {allowDelete ? (
        <button className="btn tiny delete-btn" type="button" onClick={() => setDialog("delete")} aria-label={`Delete load for ${job.customerName}`}>Delete</button>
      ) : null}
      {dialog === "cancel" ? <CancelDialog job={job} onClose={() => setDialog(null)} onDone={afterCancel} /> : null}
      {dialog === "delete" ? <DeleteDialog job={job} onClose={() => setDialog(null)} onDone={afterDelete} /> : null}
    </span>
  );
}

export function CanceledBadge({ job, tz }) {
  if (job.status !== "cancelled") return null;
  return (
    <span className="chip cancelled-badge" title={[job.cancelReason && `Reason: ${job.cancelReason}`, job.cancelledBy && `By ${job.cancelledBy}`].filter(Boolean).join(" · ")}>
      Canceled{job.cancelledAt ? ` · ${formatStamp(job.cancelledAt, tz)}` : ""}
    </span>
  );
}

