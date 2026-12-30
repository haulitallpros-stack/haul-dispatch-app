import { useEffect, useState } from "react";
import { api } from "../api.js";
import { addDays, formatDay, jobLabel } from "../model.js";
import { useYard } from "../yard.jsx";
import { SiteTag } from "../components/Sites.jsx";
import JobDrawer from "../components/JobDrawer.jsx";
import { CanceledBadge, LoadActions } from "../components/CancelDelete.jsx";
import { canChangeText } from "../components/CanFix.jsx";
import { RepeatBadge } from "../components/RepeatBits.jsx";

export default function Jobs({ focusJobId = "", onFocusDone }) {
  const { data, date, setDate, reload, notify } = useYard();
  const [editing, setEditing] = useState(null);
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    if (!focusJobId) return;
    fetchJobById(focusJobId).then((j) => { if (j) setEditing(j); }).finally(() => onFocusDone?.());
  }, [focusJobId]);
  if (!data) return <p className="loading">Loading jobs…</p>;
  return (
    <>
      <div className="page-head">
        <div><h1>Jobs</h1><p>{formatDay(date, data.company.tz)}. Open a job for photos, a scale ticket, and the can number. <a href="/repeats">See repeats</a></p></div>
        <div className="date-stepper">
          <button className="btn secondary tiny" type="button" onClick={() => setDate(addDays(date, -1))}>←</button>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          <button className="btn secondary tiny" type="button" onClick={() => setDate(addDays(date, 1))}>→</button>
          <button className="btn" type="button" onClick={() => setCreating(true)}>New job</button>
        </div>
      </div>
      <div className="list">
        {data.jobs.map((job) => (
          <article key={job.id} className="can">
            <div className="row-actions"><span className={`chip ${job.jobType}`}>{jobLabel(job.jobType)}</span>{job.status === "cancelled" ? <CanceledBadge job={job} tz={data.company?.tz} /> : <span className="chip">{job.status.replace("_", " ")}</span>}{job.sample ? <span className="chip">Sample</span> : null}{job.canChanges?.length ? <span className="chip can-changed" title={canChangeText(job.canChanges[job.canChanges.length - 1], data.company?.tz)}>Can changed</span> : null}<RepeatBadge job={job} /></div>
            <strong>{job.customerName}</strong>
            <div>{job.address}</div>
            <SiteTag job={job} />
            {job.contractWarning ? <p className="contract-warn" role="status">{job.contractWarning}. You can still run the job.</p> : null}
            <div className="can-no">{job.dumpsterNumber || "No can"} {job.driverName ? `· ${job.driverName}` : "· Unassigned"} {job.facilityName ? `· ${job.facilityName}` : ""}</div>
            <button className="btn tiny" type="button" onClick={() => setEditing(job)}>Open</button>
            <LoadActions job={job} refresh={reload} notify={notify} />
          </article>
        ))}
      </div>
      {creating || editing ? <JobDrawer job={editing} defaultDate={date} onClose={() => { setCreating(false); setEditing(null); }} /> : null}
    </>
  );
}

async function fetchJobById(id) {
  try {
    const d = await api(`/api/jobs/${id}`);
    return d.job;
  } catch {
    return null;
  }
}
