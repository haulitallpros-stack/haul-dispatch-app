import { useMemo, useState } from "react";

// "Wrong dumpster? Change": pick the can that is really on this stop.
const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const statusText = (c) => ({ in_yard: c.yardName ? `In yard · ${c.yardName}` : "In yard", on_site: `On site${c.customerName ? ` · ${c.customerName}` : ""}`, at_dump: "At the dump", needs_repair: "Needs repair" }[c.status] || c.status);

export default function CanFix({ job, data, onSave, onClose }) {
  const swap = job.jobType === "swap";
  const [slot, setSlot] = useState("main");
  const [query, setQuery] = useState("");
  const [pick, setPick] = useState(null);
  const [confirmSize, setConfirmSize] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const currentId = slot === "empty" ? job.emptyDumpsterId : job.dumpsterId;
  const currentNumber = slot === "empty" ? job.emptyDumpsterNumber : job.dumpsterNumber;
  const live = (data.dumpsters || []).filter((c) => !c.retired && c.id !== currentId && !(swap && c.id === (slot === "empty" ? job.dumpsterId : job.emptyDumpsterId)));
  const drop = job.jobType === "dropoff" || slot === "empty";

  const groups = useMemo(() => {
    const q = norm(query);
    const match = (c) => !q || norm(c.number).includes(q);
    const byNum = (a, b) => String(a.number).localeCompare(String(b.number), undefined, { numeric: true });
    const list = live.filter(match);
    if (drop) {
      const yard = list.filter((c) => ["in_yard", "needs_repair"].includes(c.status));
      return [
        { title: "In the yard · same size", cans: yard.filter((c) => !job.sizeId || c.sizeId === job.sizeId).sort(byNum) },
        { title: "In the yard · other sizes", cans: yard.filter((c) => job.sizeId && c.sizeId !== job.sizeId).sort(byNum), other: true },
        { title: "Not in the yard", cans: list.filter((c) => !["in_yard", "needs_repair"].includes(c.status)).sort(byNum), other: true },
      ];
    }
    const here = (c) => c.status === "on_site" && ((job.siteId && c.siteId === job.siteId) || (job.customerId && c.customerId === job.customerId)
      || (c.customerName && c.customerName.trim().toLowerCase() === String(job.customerName || "").trim().toLowerCase()));
    return [
      { title: "At this customer / site", cans: list.filter(here).sort(byNum) },
      { title: "All other cans", cans: list.filter((c) => !here(c)).sort(byNum) },
    ];
  }, [live, query, drop, job, slot]);

  const otherSize = pick && job.sizeId && pick.sizeId !== job.sizeId;
  async function save() {
    if (!pick) return;
    if (otherSize && !confirmSize) { setConfirmSize(true); return; }
    setBusy(true);
    setError("");
    try {
      await onSave({ slot, dumpsterId: pick.id, dumpsterNumber: pick.number, allowOtherSize: !!otherSize });
      onClose();
    } catch (err) {
      if (err.data?.needsSizeConfirm) setConfirmSize(true);
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="sheet-back" onMouseDown={busy ? undefined : onClose}>
      <div className="sheet can-fix" role="dialog" aria-modal="true" aria-label="Wrong dumpster? Change" onMouseDown={(e) => e.stopPropagation()}>
        <div className="sheet-handle" aria-hidden="true" />
        <div className="sheet-head"><h2>Wrong dumpster? Change</h2><button type="button" className="btn secondary tiny" onClick={onClose}>Close</button></div>
        <p className="muted">{job.customerName} · {job.address}</p>
        {swap ? (
          <div className="period-tabs" role="group" aria-label="Which can">
            <button type="button" className={slot === "main" ? "on" : ""} onClick={() => { setSlot("main"); setPick(null); setConfirmSize(false); }}>Full can picked up{job.dumpsterNumber ? ` (${job.dumpsterNumber})` : ""}</button>
            <button type="button" className={slot === "empty" ? "on" : ""} onClick={() => { setSlot("empty"); setPick(null); setConfirmSize(false); }}>Empty can left{job.emptyDumpsterNumber ? ` (${job.emptyDumpsterNumber})` : ""}</button>
          </div>
        ) : null}
        <p>Office entered: <strong>{currentNumber ? `Can ${currentNumber}` : "no can"}</strong>{job.sizeLabel ? ` · booked ${job.sizeLabel}` : ""}</p>
        {job.status === "done" ? <p className="muted">This stop is finished. Saving moves the finished stop's can tracking to the right can and puts the wrong can back.</p> : null}
        <label className="field">Search can number<input value={query} onChange={(e) => setQuery(e.target.value)} inputMode="text" placeholder="e.g. 21-09" autoComplete="off" /></label>
        <div className="can-fix-list">
          {groups.map((g) => g.cans.length ? (
            <div key={g.title}>
              <div className="hist-sub">{g.title}</div>
              {g.cans.map((c) => (
                <button key={c.id} type="button" className={`can-fix-row${pick?.id === c.id ? " picked" : ""}`} aria-pressed={pick?.id === c.id} onClick={() => { setPick(c); setConfirmSize(false); setError(""); }}>
                  <strong>{c.number}</strong><span>{c.sizeLabel}</span><span className="muted">{statusText(c)}</span>
                </button>
              ))}
            </div>
          ) : null)}
          {groups.every((g) => !g.cans.length) ? <p className="muted">No cans match.</p> : null}
        </div>
        {confirmSize && pick ? <p className="banner" role="alert">Can {pick.number} is a {pick.sizeLabel}, not the {job.sizeLabel || "size"} booked for this stop. Tap again to change it anyway.</p> : null}
        {error ? <p className="error" role="alert">{error}</p> : null}
        <button type="button" className="btn block" disabled={!pick || busy} onClick={save}>{busy ? "Saving…" : pick ? (confirmSize ? `Yes, use can ${pick.number}` : `Use can ${pick.number}`) : "Pick the right can"}</button>
      </div>
    </div>
  );
}

export function canChangeText(ch, tz) {
  const t = new Date(ch.at).toLocaleTimeString("en-US", { timeZone: tz || undefined, hour: "numeric", minute: "2-digit" }).replace(/\s?(AM|PM)/, (m, p) => p.toLowerCase());
  const dayKey = (d) => d.toLocaleDateString("en-CA", { timeZone: tz || undefined });
  const when = dayKey(new Date(ch.at)) === dayKey(new Date()) ? t : `${new Date(ch.at).toLocaleDateString("en-US", { timeZone: tz || undefined, month: "short", day: "numeric" })}, ${t}`;
  const who = ch.role === "driver" ? "Driver" : ch.by || "Office";
  return `${who}${ch.role === "driver" && ch.by ? ` ${ch.by}` : ""} changed ${ch.slot === "empty" ? "empty " : ""}can ${ch.oldNumber} → ${ch.newNumber} at ${when}`;
}
