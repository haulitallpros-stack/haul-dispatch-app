import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../api.js";
import { addDays, jobLabel } from "../model.js";
import { useYard } from "../yard.jsx";

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function parts(iso) { return iso.split("-").map(Number); }
function dow(iso) { const [y, m, d] = parts(iso); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); }
function monthStart(iso) { return `${iso.slice(0, 7)}-01`; }
function addMonths(iso, n) {
  const [y, m] = parts(iso);
  const dt = new Date(Date.UTC(y, m - 1 + n, 1));
  return dt.toISOString().slice(0, 10);
}
function weekStart(iso) { return addDays(iso, -dow(iso)); }
function longDay(iso) {
  const [y, m, d] = parts(iso);
  return new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, d)));
}
function shortDay(iso) {
  const [y, m, d] = parts(iso);
  return new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, d)));
}
function fmtTime(hhmm) {
  if (!hhmm) return "";
  const [h, m] = hhmm.split(":").map(Number);
  const ap = h >= 12 ? "PM" : "AM";
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${ap}`;
}
function timeRange(item) {
  if (!item.startTime) return "";
  return item.endTime ? `${fmtTime(item.startTime)} – ${fmtTime(item.endTime)}` : fmtTime(item.startTime);
}

// Turn the API payload into day -> ordered entries.
function buildDays(data) {
  const map = new Map();
  const push = (date, entry) => { if (!map.has(date)) map.set(date, []); map.get(date).push(entry); };
  for (const job of data?.jobs || []) push(job.scheduledDate, { kind: "job", key: `job-${job.id}`, sort: "1", job });
  for (const r of data?.requests || []) push(r.desiredDate, { kind: "request", key: `req-${r.id}`, sort: "2", request: r });
  for (const item of data?.items || []) push(item.itemDate, { kind: item.itemType, key: `item-${item.id}`, sort: item.startTime ? `0${item.startTime}` : item.itemType === "meeting" ? "0y" : "0z", item });
  for (const c of data?.certExpirations || []) push(c.certExpires, { kind: "cert", key: `cert-${c.facilityId}`, sort: "4", cert: c });
  for (const list of map.values()) list.sort((a, b) => a.sort.localeCompare(b.sort));
  return map;
}

function entryLabel(e) {
  if (e.kind === "job") return `${e.job.customerName} · ${jobLabel(e.job.jobType)}${e.job.repeatLabel ? " · repeats" : ""}`;
  if (e.kind === "request") return `Request: ${e.request.name}`;
  if (e.kind === "cert") return `Cert expires: ${e.cert.facilityName}`;
  return `${e.item.startTime ? `${fmtTime(e.item.startTime)} ` : ""}${e.item.title}`;
}

function filterMatch(e, filter) {
  if (filter === "all") return true;
  if (filter === "jobs") return e.kind === "job";
  if (filter === "meetings") return e.kind === "meeting";
  if (filter === "notes") return e.kind === "note";
  if (filter === "requests") return e.kind === "request";
  return true;
}

export default function Calendar({ navigate, onOpenJob }) {
  const { data: yard, setDate } = useYard();
  const today = yard?.today || yard?.date || new Date().toISOString().slice(0, 10);
  const [view, setView] = useState("month");
  const [cursor, setCursor] = useState(null); // any date inside the visible period
  const [selected, setSelected] = useState(null);
  const [filter, setFilter] = useState("all");
  const [cal, setCal] = useState(null);
  const [error, setError] = useState("");
  const [editor, setEditor] = useState(null); // { item } | { itemType, date }
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!cursor && today) { setCursor(today); setSelected(today); }
  }, [today, cursor]);

  const range = useMemo(() => {
    if (!cursor) return null;
    if (view === "week") { const s = weekStart(cursor); return { start: s, end: addDays(s, 6) }; }
    const s = weekStart(monthStart(cursor));
    return { start: s, end: addDays(s, 41) };
  }, [cursor, view]);

  useEffect(() => {
    if (!range) return undefined;
    let alive = true;
    api(`/api/calendar?start=${range.start}&end=${range.end}`)
      .then((d) => { if (alive) { setCal(d); setError(""); } })
      .catch((e) => { if (alive) setError(e.message); });
    return () => { alive = false; };
  }, [range?.start, range?.end, tick]);


  const days = useMemo(() => buildDays(cal), [cal]);
  const hasRequests = (cal?.requests || []).length > 0;
  useEffect(() => { if (filter === "requests" && !hasRequests) setFilter("all"); }, [filter, hasRequests]);

  const cells = useMemo(() => {
    if (!range) return [];
    const out = [];
    for (let d = range.start; d <= range.end; d = addDays(d, 1)) out.push(d);
    return out;
  }, [range]);

  const step = (dir) => {
    if (!cursor) return;
    if (view === "week") { const n = addDays(cursor, dir * 7); setCursor(n); setSelected(selected ? addDays(selected, dir * 7) : n); }
    else {
      const n = addMonths(monthStart(cursor), dir);
      setCursor(n);
      const selDay = selected ? parts(selected)[2] : 1;
      const [y, m] = parts(n);
      const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
      setSelected(`${n.slice(0, 7)}-${String(Math.min(selDay, last)).padStart(2, "0")}`);
    }
  };
  const goToday = () => { setCursor(today); setSelected(today); };

  const title = !cursor ? "" : view === "week" && range
    ? `${shortDay(range.start)} – ${shortDay(range.end)}, ${parts(range.end)[0]}`
    : `${MONTHS[parts(cursor)[1] - 1]} ${parts(cursor)[0]}`;

  const visible = useCallback((date) => (days.get(date) || []).filter((e) => filterMatch(e, filter)), [days, filter]);

  const jumpDispatch = (date) => { setDate(date); navigate("/"); };
  const selEntries = selected ? visible(selected) : [];

  return (
    <div className="cal-page">
      <div className="page-head cal-head">
        <div>
          <h1>Calendar</h1>
          <p>Jobs, meetings, notes, and requests by day.</p>
        </div>
        <button className="btn cal-add-main" type="button" onClick={() => setEditor({ itemType: "meeting", date: selected || today })}>+ Add note / meeting</button>
      </div>

      <div className="cal-toolbar">
        <div className="cal-nav">
          <button className="btn secondary tiny" type="button" onClick={() => step(-1)} aria-label="Previous">← Prev</button>
          <button className="btn secondary tiny" type="button" onClick={goToday}>Today</button>
          <button className="btn secondary tiny" type="button" onClick={() => step(1)} aria-label="Next">Next →</button>
        </div>
        <h2 className="cal-title">{title}</h2>
        <div className="cal-view-toggle" role="group" aria-label="Calendar view">
          <button type="button" className={view === "month" ? "on" : ""} aria-pressed={view === "month"} onClick={() => setView("month")}>Month</button>
          <button type="button" className={view === "week" ? "on" : ""} aria-pressed={view === "week"} onClick={() => { setView("week"); if (selected) setCursor(selected); }}>Week</button>
        </div>
      </div>

      <div className="cal-filters" role="group" aria-label="Show">
        {[["all", "All"], ["jobs", "Jobs"], ["meetings", "Meetings"], ["notes", "Notes"], ...(hasRequests ? [["requests", "Requests"]] : [])].map(([id, label]) => (
          <button key={id} type="button" className={`cal-pill${filter === id ? " on" : ""}`} aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}</button>
        ))}
      </div>
      {error ? <p className="error" role="alert">{error}</p> : null}

      <div className="cal-layout">
        <section className={`cal-grid-wrap ${view}`} aria-label={`${view === "week" ? "Week" : "Month"} view`}>
          <div className="cal-dow" aria-hidden="true">{DOW.map((d) => <span key={d}>{d}</span>)}</div>
          {view === "month" ? (
            <div className="cal-grid month">
              {cells.map((d) => {
                const list = visible(d);
                const other = cursor && d.slice(0, 7) !== cursor.slice(0, 7);
                const max = 4;
                return (
                  <button key={d} type="button" className={`cal-cell${other ? " other" : ""}${d === today ? " today" : ""}${d === selected ? " selected" : ""}`}
                    aria-pressed={d === selected} aria-label={`${longDay(d)}, ${list.length} item${list.length === 1 ? "" : "s"}`}
                    onClick={() => setSelected(d)}>
                    <span className="cal-daynum">{parts(d)[2]}</span>
                    <span className="cal-pills">
                      {list.slice(0, max).map((e) => <span key={e.key} className={`cal-ev ${e.kind}${e.kind === "job" && e.job.status === "cancelled" ? " cancelled" : ""}`}>{entryLabel(e)}</span>)}
                      {list.length > max ? <span className="cal-more">+{list.length - max} more</span> : null}
                    </span>
                    {list.length ? <span className="cal-dots" aria-hidden="true">{list.slice(0, 4).map((e) => <b key={e.key} className={`k-${e.kind}`} />)}</span> : null}
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="cal-grid week">
              {cells.map((d) => {
                const list = visible(d);
                return (
                  <div key={d} className={`cal-weekcol${d === today ? " today" : ""}${d === selected ? " selected" : ""}`}>
                    <button type="button" className="cal-weekhead" aria-pressed={d === selected} onClick={() => setSelected(d)}>
                      <span>{DOW[dow(d)]}</span><strong>{parts(d)[2]}</strong>
                    </button>
                    <div className="cal-weekitems">
                      {list.map((e) => (
                        <button key={e.key} type="button" className={`cal-ev block ${e.kind}${e.kind === "job" && e.job.status === "cancelled" ? " cancelled" : ""}`}
                          onClick={() => {
                            setSelected(d);
                            if (e.kind === "job") onOpenJob({ jobId: e.job.id });
                            else if (e.item) setEditor({ item: e.item });
                            else if (e.kind === "request") navigate("/requests");
                          }}>{entryLabel(e)}</button>
                      ))}
                      {!list.length ? <span className="cal-empty muted">—</span> : null}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          <div className="cal-legend" aria-hidden="true">
            <span><b className="k-job" />Jobs</span><span><b className="k-meeting" />Meetings</span><span><b className="k-note" />Notes</span>
            {hasRequests ? <span><b className="k-request" />Requests</span> : null}
            {(cal?.certExpirations || []).length ? <span><b className="k-cert" />Cert expirations</span> : null}
          </div>
        </section>

        <aside className="cal-agenda" aria-label="Day agenda">
          <div className="cal-agenda-head">
            <h2>{selected ? longDay(selected) : ""}</h2>
            {selected === today ? <span className="chip">Today</span> : null}
          </div>
          <div className="cal-agenda-actions">
            <button className="btn tiny" type="button" onClick={() => setEditor({ itemType: "meeting", date: selected })}>+ Add meeting</button>
            <button className="btn tiny secondary" type="button" onClick={() => setEditor({ itemType: "note", date: selected })}>+ Add note</button>
            <button className="btn tiny secondary" type="button" onClick={() => jumpDispatch(selected)}>Open in Dispatch →</button>
          </div>
          {!selEntries.length ? <p className="muted cal-agenda-empty">Nothing on this day{filter !== "all" ? " for this filter" : ""}.</p> : null}
          <ul className="cal-agenda-list">
            {selEntries.map((e) => (
              <li key={e.key} className={`cal-agenda-item ${e.kind}`}>
                {e.kind === "job" ? (
                  <button type="button" className="cal-agenda-btn" onClick={() => onOpenJob({ jobId: e.job.id })}>
                    <span className="cal-kind job">Job · {jobLabel(e.job.jobType)}{e.job.repeatLabel ? ` · ${e.job.repeatLabel}` : ""}{e.job.status === "cancelled" ? " · Cancelled" : e.job.status === "done" ? " · Done" : ""}</span>
                    <strong>{e.job.customerName}</strong>
                    <span className="muted">{[e.job.siteName && e.job.siteName !== "Job site" ? e.job.siteName : "", e.job.siteAddress].filter(Boolean).join(" · ")}</span>
                    <span className="muted">{[e.job.canSize, e.job.driverName || "Unassigned"].filter(Boolean).join(" · ")}</span>
                    {e.job.notes ? <span className="cal-agenda-notes">{e.job.notes}</span> : null}
                    <span className="cal-open">Open job →</span>
                  </button>
                ) : e.item ? (
                  <button type="button" className="cal-agenda-btn" onClick={() => setEditor({ item: e.item })}>
                    <span className={`cal-kind ${e.kind}`}>{e.kind === "meeting" ? "Meeting" : "Note"}{timeRange(e.item) ? ` · ${timeRange(e.item)}` : ""}</span>
                    <strong>{e.item.title}</strong>
                    {e.item.location ? <span className="muted">{e.item.location}</span> : null}
                    {e.item.customerName ? <span className="muted">Customer: {e.item.customerName}</span> : null}
                    {e.item.notes ? <span className="cal-agenda-notes">{e.item.notes}</span> : null}
                    <span className="cal-open">Edit →</span>
                  </button>
                ) : e.kind === "request" ? (
                  <button type="button" className="cal-agenda-btn" onClick={() => navigate("/requests")}>
                    <span className="cal-kind request">Booking request · Pending</span>
                    <strong>{e.request.name}</strong>
                    {e.request.address ? <span className="muted">{e.request.address}</span> : null}
                    {e.request.sizeYards ? <span className="muted">{e.request.sizeYards} yard</span> : null}
                    {e.request.notes ? <span className="cal-agenda-notes">{e.request.notes}</span> : null}
                    <span className="cal-open">Open requests →</span>
                  </button>
                ) : (
                  <button type="button" className="cal-agenda-btn" onClick={() => navigate("/facilities")}>
                    <span className="cal-kind cert">Facility certificate expires</span>
                    <strong>{e.cert.facilityName}</strong>
                    {e.cert.certNumber ? <span className="muted">Cert / permit # {e.cert.certNumber}</span> : null}
                    <span className="cal-open">Open facilities →</span>
                  </button>
                )}
              </li>
            ))}
          </ul>
        </aside>
      </div>

      {editor ? (
        <CalendarItemModal
          editor={editor}
          onClose={() => setEditor(null)}
          onSaved={(item) => { setEditor(null); if (item?.itemDate) { setSelected(item.itemDate); } setTick((t) => t + 1); }}
          onDeleted={() => { setEditor(null); setTick((t) => t + 1); }}
        />
      ) : null}
    </div>
  );
}

function CalendarItemModal({ editor, onClose, onSaved, onDeleted }) {
  const item = editor.item || null;
  const initial = useMemo(() => ({
    itemType: item?.itemType || editor.itemType || "meeting",
    title: item?.title || "",
    itemDate: item?.itemDate || editor.date || "",
    startTime: item?.startTime || "",
    endTime: item?.endTime || "",
    location: item?.location || "",
    customerId: item?.customerId || "",
    notes: item?.notes || "",
  }), [item, editor.itemType, editor.date]);
  const [form, setForm] = useState(initial);
  const [customers, setCustomers] = useState([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [askDiscard, setAskDiscard] = useState(false);
  const [askDelete, setAskDelete] = useState(false);
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  useEffect(() => {
    api("/api/customers").then((d) => setCustomers(d.customers || [])).catch(() => {});
  }, []);

  // Click-away / Escape with unsaved edits asks first, so nothing typed is lost by accident.
  const tryClose = useCallback(() => { if (dirty) setAskDiscard(true); else onClose(); }, [dirty, onClose]);
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") { if (askDiscard) setAskDiscard(false); else tryClose(); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tryClose, askDiscard]);

  async function save(e) {
    e.preventDefault();
    if (!form.title.trim()) { setError("Add a title."); return; }
    if (!form.itemDate) { setError("Pick a date."); return; }
    const badTime = [...e.currentTarget.querySelectorAll('input[type="time"]')].some((el) => el.validity?.badInput);
    if (badTime) { setError("Finish the start and end times, or clear them."); return; }
    if (form.startTime && form.endTime && form.endTime < form.startTime) { setError("End time is before the start time."); return; }
    setBusy(true); setError("");
    try {
      const body = { ...form, customerId: form.customerId || null };
      const d = item
        ? await api(`/api/calendar/items/${item.id}`, { method: "PATCH", body })
        : await api("/api/calendar/items", { method: "POST", body });
      onSaved(d.item);
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  }
  async function remove() {
    setBusy(true); setError("");
    try { await api(`/api/calendar/items/${item.id}`, { method: "DELETE" }); onDeleted(); }
    catch (err) { setError(err.message); setBusy(false); }
  }
  const isMeeting = form.itemType === "meeting";
  const heading = item ? (isMeeting ? "Edit meeting" : "Edit note") : (isMeeting ? "New meeting" : "New note");

  return (
    <div className="drawer-back cal-modal-back" onMouseDown={tryClose}>
      <form className="drawer cal-modal" role="dialog" aria-modal="true" aria-label={heading} onMouseDown={(e) => e.stopPropagation()} onSubmit={save} noValidate>
        <div className="page-head">
          <h2 style={{ fontFamily: "var(--display)", fontSize: 34, margin: 0 }}>{heading}</h2>
          <button className="btn secondary tiny" type="button" onClick={tryClose}>Close</button>
        </div>
        <div className="cal-type-toggle" role="group" aria-label="Type">
          <button type="button" className={isMeeting ? "on" : ""} aria-pressed={isMeeting} onClick={() => setForm((f) => ({ ...f, itemType: "meeting" }))}>Meeting</button>
          <button type="button" className={!isMeeting ? "on" : ""} aria-pressed={!isMeeting} onClick={() => setForm((f) => ({ ...f, itemType: "note" }))}>Note</button>
        </div>
        <label className="field"><span>Title</span><input value={form.title} onChange={set("title")} maxLength={160} required autoFocus placeholder={isMeeting ? "e.g. Site walkthrough with GC" : "e.g. Permit pickup reminder"} /></label>
        <label className="field"><span>Date</span><input type="date" value={form.itemDate} onChange={set("itemDate")} required /></label>
        <div className="cal-time-row">
          <label className="field"><span>{isMeeting ? "Start time" : "Time (optional)"}</span><input type="time" value={form.startTime} onChange={set("startTime")} /></label>
          <label className="field"><span>End time (optional)</span><input type="time" value={form.endTime} onChange={set("endTime")} /></label>
        </div>
        {isMeeting ? <label className="field"><span>Location (optional)</span><input value={form.location} onChange={set("location")} maxLength={200} /></label> : null}
        <label className="field"><span>Customer (optional)</span>
          <select value={form.customerId} onChange={set("customerId")}>
            <option value="">No customer</option>
            {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <label className="field"><span>Notes</span><textarea rows={4} value={form.notes} onChange={set("notes")} maxLength={4000} /></label>
        {error ? <p className="error" role="alert">{error}</p> : null}
        {askDiscard ? (
          <div className="cal-confirm" role="alertdialog" aria-label="Discard changes?">
            <span>Discard unsaved changes?</span>
            <button type="button" className="btn tiny secondary" onClick={() => setAskDiscard(false)}>Keep editing</button>
            <button type="button" className="btn tiny danger" onClick={onClose}>Discard</button>
          </div>
        ) : null}
        {askDelete ? (
          <div className="cal-confirm" role="alertdialog" aria-label="Delete this item?">
            <span>Delete this {isMeeting ? "meeting" : "note"}?</span>
            <button type="button" className="btn tiny secondary" onClick={() => setAskDelete(false)}>Keep</button>
            <button type="button" className="btn tiny danger" onClick={remove} disabled={busy}>Delete</button>
          </div>
        ) : null}
        <div className="cal-modal-actions">
          <button className="btn" type="submit" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
          {item && !askDelete ? <button className="btn secondary" type="button" onClick={() => setAskDelete(true)}>Delete</button> : null}
        </div>
      </form>
    </div>
  );
}
