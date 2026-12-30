import { Modal } from "./CancelDelete.jsx";

export function RepeatBadge({ job }) {
  if (!job?.seriesId && !job?.repeatLabel) return null;
  const paused = job.seriesStatus === "paused";
  const stopped = job.seriesStatus === "stopped";
  const label = stopped ? "Repeat stopped" : paused ? "Repeat paused" : (job.repeatLabel || "Repeats");
  return <span className={`chip repeat-chip${paused || stopped ? " paused" : ""}`} title={label}>{label}</span>;
}

export function RepeatScopeDialog({ title, job, actionLabel, onPick, onClose }) {
  return (
    <Modal title={title} onClose={onClose}>
      <p><strong>{job.customerName}</strong> repeats{job.repeatLabel ? ` · ${job.repeatLabel.toLowerCase()}` : ""}.</p>
      <p className="muted">Finished jobs stay as they are. Choose whether this {actionLabel} is only for this date, or for this date and the ones after it.</p>
      <div className="cd-actions repeat-scope-actions">
        <button className="btn secondary" type="button" onClick={onClose}>Keep as is</button>
        <button className="btn" type="button" onClick={() => onPick("this")}>Just this job</button>
        <button className="btn" type="button" onClick={() => onPick("future")}>This and future jobs</button>
      </div>
    </Modal>
  );
}
