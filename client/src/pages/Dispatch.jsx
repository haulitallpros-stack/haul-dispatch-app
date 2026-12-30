import { poText } from "../po.js";
import { useEffect, useMemo, useState } from "react";
import { api } from "../api.js";
import { groupJobs, moveJob, nudgeJob } from "../board.js";
import { addDays, formatDay, formatLong, formatStamp, jobLabel, pretripLabel, sitLabel } from "../model.js";
import { useYard } from "../yard.jsx";
import JobDrawer from "../components/JobDrawer.jsx";
import JobIcon from "../components/JobIcon.jsx";
import { SiteTag } from "../components/Sites.jsx";
import NavigateButton from "../components/NavigateButton.jsx";
import { LoadActions } from "../components/CancelDelete.jsx";
import { canChangeText } from "../components/CanFix.jsx";
import { RepeatBadge } from "../components/RepeatBits.jsx";

const STATUS_TEXT = { scheduled: "Scheduled", en_route: "En route", done: "Done", cancelled: "Cancelled" };
const wide = () => typeof window !== "undefined" && window.matchMedia?.("(min-width: 900px)").matches;

function shortAddress(address = "") {
  const [street, city] = address.split(",").map((part) => part.trim());
  return city ? `${street} · ${city}` : street || "";
}

function initials(name = "") {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase() || "?";
}

function dayKicker(date, today, tz) {
  if (date === today) return "Today";
  if (date === addDays(today, 1)) return "Tomorrow";
  if (date === addDays(today, -1)) return "Yesterday";
  const diff = Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000);
  return diff > 0 ? `In ${diff} days` : `${-diff} days ago`;
}

function companyDay(iso, tz) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(iso));
}

function Link({ to, navigate, className, children, ...rest }) {
  return (
    <a
      href={to}
      className={className}
      onClick={(e) => { if (e.metaKey || e.ctrlKey || e.button !== 0) return; e.preventDefault(); navigate(to); }}
      {...rest}
    >{children}</a>
  );
}

function Tile({ to, navigate, label, value, total, sub, primary }) {
  return (
    <Link to={to} navigate={navigate} className={primary ? "tile primary" : "tile"}>
      <span className="tile-label">{label}</span>
      <span className="tile-value">{value}{total != null ? <small>/{total}</small> : null}</span>
      <span className="tile-sub">{sub}</span>
    </Link>
  );
}

function SideCard({ title, badge, defaultOpen = false, children }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="side-card">
      <button type="button" className="side-card-head" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className="side-card-title">{title}</span>
        {badge ? <span className="count-badge">{badge}</span> : null}
        <span className="chev" aria-hidden="true">{open ? "–" : "+"}</span>
      </button>
      {open ? <div className="side-card-body">{children}</div> : null}
    </section>
  );
}

function Alert({ tone = "info", to, navigate, onClick, children, actions }) {
  const body = (<><span className="alert-dot" aria-hidden="true" /><span className="alert-text">{children}</span></>);
  if (actions) return <div className={`alert ${tone}`}>{body}<span className="alert-actions">{actions}</span></div>;
  if (to) return <Link to={to} navigate={navigate} className={`alert ${tone}`}>{body}<span className="alert-go" aria-hidden="true">›</span></Link>;
  return <button type="button" className={`alert ${tone}`} onClick={onClick}>{body}<span className="alert-go" aria-hidden="true">›</span></button>;
}

export default function Dispatch({ navigate, onOpenJob, onOpenTrip }) {
  const { data, error, date, setDate, reload, notify } = useYard();
  const [editing, setEditing] = useState(null);
  const [creating, setCreating] = useState(false);
  const [dragId, setDragId] = useState("");
  const [expanded, setExpanded] = useState({});
  const [allAlerts, setAllAlerts] = useState(false);
  const [notifs, setNotifs] = useState([]);
  const [noteHidden, setNoteHidden] = useState(() => { try { return localStorage.getItem("hiap-sample-note") === "hide"; } catch { return false; } });
  const [openAvail] = useState(wide);

  useEffect(() => {
    api("/api/notifications").then((body) => setNotifs(body.notifications || [])).catch(() => {});
  }, [data]);

  const tz = data?.company?.tz;
  const activeJobs = useMemo(() => (data ? data.jobs.filter((j) => j.status !== "cancelled") : []), [data]);
  const canceledJobs = useMemo(() => (data ? data.jobs.filter((j) => j.status === "cancelled") : []), [data]);
  const columns = useMemo(() => (data ? groupJobs(activeJobs, data.drivers) : []), [data, activeJobs]);
  if (error && !data) return <p className="error">{error}</p>;
  if (!data) return <p className="loading">Loading the board…</p>;

  const live = data.jobs.filter((j) => j.status !== "cancelled");
  const done = live.filter((j) => j.status === "done").length;
  const open = data.jobs.filter((j) => j.status !== "done" && j.status !== "cancelled");
  const unassigned = open.filter((j) => !j.driverId).length;
  const cans = data.dumpsters.filter((c) => !c.retired);
  const onSite = cans.filter((c) => c.status === "on_site").length;
  const inYard = cans.filter((c) => c.status === "in_yard");
  const yardBySize = [...new Set(inYard.map((c) => c.sizeYards))].sort((a, b) => a - b)
    .map((yards) => `${yards}y ${inYard.filter((c) => c.sizeYards === yards).length}`).join(" · ");
  const dumpNotifs = notifs.filter((n) => (n.kind || "dump_completed") === "dump_completed");
  const dumpsToday = dumpNotifs.filter((n) => n.occurredAt && companyDay(n.occurredAt, tz) === date);
  const hourly = data.jobs.filter((job) => job.jobType === "hourly");

  async function persist(next) {
    const cols = groupJobs(next, data.drivers);
    try {
      await api("/api/jobs/reorder", { method: "POST", body: { date, columns: cols.map((c) => ({ driverId: c.driverId, jobIds: c.jobs.map((j) => j.id) })) } });
      await reload();
    } catch (err) {
      notify(err.message);
    }
  }

  // ----- alerts: only what needs attention, one slim line each -----
  const alerts = [];
  for (const defect of (data.defects || []).filter((d) => d.outOfService)) {
    alerts.push({ key: `oos-${defect.id}`, tone: "red", to: "/inspections", text: <><strong>{defect.truckName} out of service</strong> · {defect.itemLabel}</> });
  }
  if (date === data.today) {
    const missing = data.pretrip.drivers.flatMap((d) => d.trucks.filter((t) => t.status === "missing").map((t) => `${d.driverName.split(" ")[0]} (${t.truckName})`));
    if (missing.length) alerts.push({ key: "pretrip", tone: "amber", to: "/inspections", text: <><strong>Pre-trip missing</strong> · {missing.join(", ")}</> });
  }
  if (unassigned) alerts.push({ key: "unassigned", tone: "amber", onClick: () => document.getElementById("route-unassigned")?.scrollIntoView({ behavior: "smooth", block: "center" }), text: <><strong>{unassigned} {unassigned === 1 ? "stop needs" : "stops need"} a driver</strong></> });
  const untrucked = data.pretrip.drivers.reduce((sum, d) => sum + (d.untruckedStops || 0), 0);
  if (untrucked) alerts.push({ key: "untrucked", tone: "amber", to: "/trucks", text: <><strong>{untrucked} {untrucked === 1 ? "stop has" : "stops have"} no truck</strong></> });
  const minor = (data.defects || []).filter((d) => !d.outOfService);
  if (minor.length) alerts.push({ key: "minor", tone: "info", to: "/inspections", text: <><strong>Open defects</strong> · {minor.map((d) => `${d.truckName} ${d.itemLabel}`).join(", ")}</> });
  for (const item of data.reminders || []) alerts.push({ key: `rem-${item.text}`, tone: "info", to: "/trucks", text: item.text });
  for (const request of data.requests || []) {
    alerts.push({
      key: `req-${request.id}`,
      tone: "info",
      text: <>{request.customerName} asked for {request.kind.replaceAll("_", " ")}{request.poNumber || request.jobPoNumber ? ` (${poText(request.poNumber || request.jobPoNumber)})` : ""}{request.siteLabel ? ` at ${request.siteLabel}` : ""}{request.note ? ` — ${request.note}` : ""}{request.placementNote ? ` · Place: ${request.placementNote}` : request.placementLat != null ? " · placement pin included" : ""}</>,
      actions: (
        <>
          <button className="btn tiny" type="button" onClick={() => api(`/api/requests/${request.id}/approve`, { method: "POST" }).then(reload).catch((e) => notify(e.message))}>Approve</button>
          <button className="btn tiny secondary" type="button" onClick={() => api(`/api/requests/${request.id}/decline`, { method: "POST" }).then(reload).catch((e) => notify(e.message))}>Decline</button>
        </>
      ),
    });
  }
  // "Couldn't complete" flags from the driver go to the top: the load is still open and needs a decision.
  for (const job of data.jobs.filter((j) => j.issue && j.status !== "cancelled" && j.status !== "done")) {
    alerts.unshift({
      key: `issue-${job.id}`,
      tone: "red",
      onClick: () => document.getElementById(`stop-${job.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" }),
      text: <><strong>Couldn't complete · {job.customerName}</strong> · {job.issue.reasonLabel}{job.issue.note ? ` — ${job.issue.note}` : ""}</>,
    });
  }
  const shownAlerts = allAlerts ? alerts : alerts.slice(0, 3);
  const flagAction = (job, retry) => api(`/api/jobs/${job.id}/issue/clear`, { method: "POST", body: { retry } })
    .then(() => { notify(retry ? `${job.customerName} is back on the driver's list.` : "Flag cleared."); return reload(); })
    .catch((e) => notify(e.message));

  function renderStop(job, index, column) {
    const can = data.dumpsters.find((c) => c.id === job.dumpsterId);
    const isOpen = !!expanded[job.id];
    const canText = job.jobType === "hourly"
      ? (job.timerStatus === "running" ? `Timer ${job.billableLabel}` : `Hourly · ${job.billableLabel || "not started"}`)
      : job.dumpsterNumber ? `Can ${job.dumpsterNumber}` : "Can not confirmed";
    const last = index === column.jobs.length - 1;
    return (
      <article
        key={job.id}
        id={`stop-${job.id}`}
        className={`stop-card ${job.jobType} ${job.status}${job.issue ? " flagged" : ""}${last ? " last" : ""}${dragId === job.id ? " dragging" : ""}`}
        draggable
        onDragStart={(e) => { if (e.target.closest("button, select, a, input")) { e.preventDefault(); return; } e.dataTransfer.setData("text/plain", job.id); setDragId(job.id); }}
        onDragEnd={() => setDragId("")}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => { e.preventDefault(); e.stopPropagation(); setDragId(""); const id = e.dataTransfer.getData("text/plain"); if (id && id !== job.id) persist(moveJob(data.jobs, data.drivers, id, column.driverId, job.id)); }}
      >
        <div className="stop-rail"><span className="stop-no">{index + 1}</span></div>
        <div className="stop-body">
          <div className="stop-top">
            <span className={`stop-type ${job.jobType}`}><i><JobIcon type={job.jobType} /></i>{jobLabel(job.jobType)}</span>
            <span className={`pill ${job.status}`}>{STATUS_TEXT[job.status] || job.status.replace("_", " ")}</span>
            {job.canChanges?.length ? <span className="chip can-changed" title={canChangeText(job.canChanges[job.canChanges.length - 1], data.company?.tz)}>Can changed</span> : null}
            <RepeatBadge job={job} />
          </div>
          <button className="stop-name" type="button" aria-label={`Edit stop for ${job.customerName}`} onClick={() => setEditing(job)}>{job.customerName}</button>
          <div className="stop-addr">{shortAddress(job.address)}</div>
          <SiteTag job={job} />
          {job.contractWarning ? <p className="contract-warn" role="status">{job.contractWarning}. You can still run the job.</p> : null}
          {job.issue ? (
            <div className="stop-flag" role="status">
              <strong>⚑ Couldn't complete · {job.issue.reasonLabel}</strong>
              {job.issue.note ? <span>{job.issue.note}</span> : null}
              <span className="muted">{[job.issue.by, formatStamp(job.issue.at, tz)].filter(Boolean).join(" · ")}{job.issue.photoUrl ? <> · <a href={job.issue.photoUrl} target="_blank" rel="noreferrer">Photo</a></> : null}</span>
              <span className="row-actions">
                <button className="btn tiny" type="button" onClick={() => flagAction(job, true)}>Retry</button>
                <button className="btn tiny secondary" type="button" onClick={() => flagAction(job, false)}>Clear flag</button>
              </span>
            </div>
          ) : null}
          <div className="stop-chips">
            <span className={job.jobType !== "hourly" && !job.dumpsterNumber ? "can-chip tbd" : "can-chip"}>{canText}{job.sizeLabel && job.jobType !== "hourly" ? ` · ${job.sizeLabel}` : ""}</span>
          </div>
          {!column.driverId ? (
            <select className="assign" aria-label="Assign driver" value={job.driverId || ""} onChange={(e) => persist(moveJob(data.jobs, data.drivers, job.id, e.target.value || null, null))}>
              <option value="">Unassigned</option>
              {data.drivers.filter((d) => d.active).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          ) : null}
          <div className="stop-foot">
            <LoadActions job={job} refresh={reload} notify={notify} />
            <button className="more-btn" type="button" aria-expanded={isOpen} onClick={() => setExpanded((cur) => ({ ...cur, [job.id]: !cur[job.id] }))}>{isOpen ? "Less" : "Details"}<span aria-hidden="true">{isOpen ? " ▴" : " ▾"}</span></button>
            <span className="move-btns">
              <button className="icon-btn sm" type="button" aria-label="Move earlier" onClick={() => persist(nudgeJob(data.jobs, data.drivers, job.id, -1))}>↑</button>
              <button className="icon-btn sm" type="button" aria-label="Move later" onClick={() => persist(nudgeJob(data.jobs, data.drivers, job.id, 1))}>↓</button>
            </span>
          </div>
          {isOpen ? (
            <div className="stop-extra">
              <div><span className="k">Address</span>{job.address}</div>
              <div className="nav-row"><NavigateButton address={job.address} lat={job.lat} lng={job.lng} label="Navigate to stop" /></div>
              {job.customerPhone ? <div><span className="k">Phone</span><a href={`tel:${job.customerPhone}`}>{job.customerPhone}</a></div> : null}
              {job.facilityName ? <div><span className="k">Dump at</span>{job.facilityName}</div> : null}
              {can?.droppedAt ? <div><span className="k">On site</span>{sitLabel(can)}</div> : null}
              {job.notes ? <div><span className="k">Notes</span>{job.notes}</div> : null}
              {column.driverId ? (
                <label className="assign-row"><span className="k">Driver</span>
                  <select className="assign" aria-label="Assign driver" value={job.driverId || ""} onChange={(e) => persist(moveJob(data.jobs, data.drivers, job.id, e.target.value || null, null))}>
                    <option value="">Unassigned</option>
                    {data.drivers.filter((d) => d.active).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </select>
                </label>
              ) : null}
            </div>
          ) : null}
        </div>
      </article>
    );
  }

  const visibleColumns = columns.filter((c) => c.driverId || c.jobs.length || dragId);
  const recent = dumpNotifs.slice(0, 4);

  return (
    <div className="home">
      <header className="home-head">
        <div className="home-date">
          <button className="icon-btn" type="button" aria-label="Previous day" onClick={() => setDate(addDays(date, -1))}>‹</button>
          <div className="home-date-text">
            <span className={date === data.today ? "kicker today" : "kicker"}>{dayKicker(date, data.today, tz)}</span>
            <h1>{formatDay(date, tz)}</h1>
          </div>
          <button className="icon-btn" type="button" aria-label="Next day" onClick={() => setDate(addDays(date, 1))}>›</button>
          <label className="icon-btn date-jump" title="Pick a date">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15" rx="2" /><path d="M3.5 10h17M8 3v4M16 3v4" /></svg>
            <input type="date" value={date} aria-label="Pick a date" onChange={(e) => e.target.value && setDate(e.target.value)} />
          </label>
        </div>
        <div className="home-head-actions">
          {date !== data.today ? <button className="btn tiny secondary" type="button" onClick={() => setDate(data.today)}>Today</button> : null}
          <button className="btn add-desktop" type="button" onClick={() => setCreating(true)}>+ Add stop</button>
        </div>
      </header>

      <div className="home-grid">
        <div className="home-main">
          {alerts.length ? (
            <div className="alerts" aria-label="Needs attention">
              {shownAlerts.map((a) => <Alert key={a.key} tone={a.tone} to={a.to} navigate={navigate} onClick={a.onClick} actions={a.actions}>{a.text}</Alert>)}
              {alerts.length > 3 ? <button type="button" className="alerts-more" onClick={() => setAllAlerts((v) => !v)}>{allAlerts ? "Show fewer" : `Show ${alerts.length - 3} more`}</button> : null}
            </div>
          ) : null}

          {!data.jobs.length ? (
            <section className="empty-day">
              <div className="empty-art" aria-hidden="true">
                <svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M3 15 5 6h14l2 9" /><path d="M2 15h20v3H2z" /><circle cx="7" cy="19.5" r="1.2" /><circle cx="17" cy="19.5" r="1.2" /></svg>
              </div>
              <h2>A clear day</h2>
              <p>Nothing is scheduled for {formatLong(date, tz)}. Add the first stop and it shows up here, grouped by driver.</p>
              <button className="btn" type="button" onClick={() => setCreating(true)}>+ Add stop</button>
            </section>
          ) : (
            <div className="route" aria-label="Route by driver">
              {visibleColumns.map((column) => {
                const pre = data.pretrip.drivers.find((d) => d.driverId === column.driverId);
                const pending = (pre?.trucks || []).filter((t) => t.status !== "done");
                return (
                  <section
                    key={column.driverId || "none"}
                    id={column.driverId ? undefined : "route-unassigned"}
                    className={`route-group${column.driverId ? "" : " unassigned"}${column.jobs.length ? "" : " empty"}`}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => { e.preventDefault(); const id = e.dataTransfer.getData("text/plain"); setDragId(""); if (id) persist(moveJob(data.jobs, data.drivers, id, column.driverId, null)); }}
                  >
                    <header className="route-head">
                      <span className="route-avatar" aria-hidden="true">{column.driver ? initials(column.driver.name) : "?"}</span>
                      <div className="route-who">
                        <h2>{column.driver ? column.driver.name : "Unassigned"}</h2>
                        <div className="route-sub">
                          <span>{column.driver?.truckName || (column.driverId ? "No truck on the profile" : `${column.jobs.length} ${column.jobs.length === 1 ? "stop needs" : "stops need"} a driver`)}</span>
                          {pending.map((t) => <span key={t.truckId} className={`pill pre ${t.status}`}>{t.truckName} · {pretripLabel(t.status)}</span>)}
                          {pre && !pending.length && pre.trucks.length ? <span className="pill pre done">Pre-trip ✓</span> : null}
                          {pre?.untruckedStops ? <span className="pill pre missing">{pre.untruckedStops} no truck</span> : null}
                        </div>
                      </div>
                      <span className="count-badge" aria-label={`${column.jobs.length} stops`}>{column.jobs.length}</span>
                    </header>
                    {column.jobs.length ? <div className="timeline">{column.jobs.map((job, i) => renderStop(job, i, column))}</div> : <p className="muted route-none">No stops.</p>}
                  </section>
                );
              })}
            </div>
          )}
        </div>

        <aside className="home-side" aria-label="Summary">
          <nav className="tiles" aria-label="Today at a glance">
            <Tile primary to="/jobs" navigate={navigate} label="Stops" value={done} total={live.length} sub={live.length ? `${open.length} still open` : "none scheduled"} />
            <Tile to="/dumpsters" navigate={navigate} label="Cans on site" value={onSite} sub="out with customers" />
            <Tile to="/dumpsters" navigate={navigate} label="Cans in yard" value={inYard.length} sub={yardBySize || "none"} />
            <Tile to="/facilities" navigate={navigate} label="Dumps done" value={dumpsToday.length} sub={date === data.today ? "today" : formatDay(date, tz)} />
          </nav>
          <div className="side-cards">
            <section className="side-card recent">
              <div className="side-card-head static"><span className="side-card-title">Recent dumps</span></div>
              <div className="side-card-body">
                {recent.map((n) => (
                  <button key={n.id} type="button" className="recent-row" onClick={() => { if (n.jobId && onOpenJob) onOpenJob({ jobId: n.jobId }); else if (n.dumpTripId && onOpenTrip) onOpenTrip(n.dumpTripId); else navigate("/facilities"); }}>
                    <strong>Can {n.canNumber || "—"}{n.facilityName ? ` · ${n.facilityName}` : ""}</strong>
                    <span className="muted">{[n.driverName, formatStamp(n.occurredAt, tz)].filter(Boolean).join(" · ")}</span>
                  </button>
                ))}
                {!recent.length ? <p className="muted">No dumps logged yet.</p> : null}
              </div>
            </section>
            <SideCard title="Availability" badge="7 days" defaultOpen={openAvail}>
              {(data.yards || []).filter((y) => y.active).length > 1 ? (
                <div className="yard-stock" aria-label="Cans in each yard right now">
                  {(data.yardStock || []).map((row) => (
                    <div key={row.sizeId} className="yard-stock-row">
                      <strong>{row.label}</strong> <span className="muted">in yards now: {row.total}</span>
                      <span className="yard-stock-split">{row.yards.map((y) => <span key={y.yardId}>{y.name} <b>{y.count}</b></span>)}</span>
                    </div>
                  ))}
                </div>
              ) : null}
              <div className="avail-list">
                {(data.availability || []).slice(0, 7).map((day) => (
                  <div key={day.date} className="avail-row">
                    <strong>{formatLong(day.date, tz).replace(/,.*/, "")}</strong>
                    <span className="avail-sizes">{day.sizes.map((size) => <span key={size.sizeId} className={size.free < 0 ? "neg" : ""}>{size.label.replace(/\s*yard.*/i, "y")} <b>{size.free}</b></span>)}</span>
                  </div>
                ))}
              </div>
              <p className="muted avail-note">Cans free from the schedule, by size.</p>
            </SideCard>
            <SideCard title="Hours" badge={hourly.length || null}>
              {hourly.map((job) => (
                <div key={job.id} className="hours-row">{job.customerName} · {job.scheduledDate} · {job.timerStatus === "running" ? `Running ${job.billableLabel}` : job.billableLabel} {job.hourlyRate ? `· $${job.hourlyRate}/hr on file` : ""}</div>
              ))}
              {!hourly.length ? <p className="muted">No hourly jobs on this day.</p> : null}
              <a className="btn tiny secondary" href="/api/hours.csv" style={{ display: "inline-flex", alignItems: "center", marginTop: 8 }}>Export CSV</a>
            </SideCard>
          </div>
        </aside>
      </div>

      {canceledJobs.length ? (
        <details className="canceled-list">
          <summary>Canceled loads ({canceledJobs.length})</summary>
          {canceledJobs.map((job) => (
            <div key={job.id} className="canceled-row">
              <span><strong>{job.customerName}</strong> · {shortAddress(job.address)}{job.cancelReason ? <span className="muted"> · {job.cancelReason}</span> : null}</span>
              <LoadActions job={job} refresh={reload} notify={notify} />
            </div>
          ))}
        </details>
      ) : null}

      {!noteHidden ? (
        <p className="sample-note">Sample drivers, jobs, and dump facilities are loaded. The truck and 19 cans are the real starting fleet: 15-00 to 15-02, 21-00 to 21-13 (20 yard), and 30-00 to 30-01, all in the yard. 15-03 and 21-14 are not in the fleet.{" "}
          <button type="button" onClick={() => { try { localStorage.setItem("hiap-sample-note", "hide"); } catch { /* ignore */ } setNoteHidden(true); }}>Hide</button></p>
      ) : null}

      <button className="fab" type="button" onClick={() => setCreating(true)}><span aria-hidden="true">+</span> Add stop</button>
      {creating || editing ? <JobDrawer job={editing} defaultDate={date} onClose={() => { setCreating(false); setEditing(null); }} /> : null}
    </div>
  );
}
