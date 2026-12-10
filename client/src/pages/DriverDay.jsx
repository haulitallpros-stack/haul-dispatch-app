import { useEffect, useState } from "react";
import { api, fileToDataUrl } from "../api.js";
import { cacheRoute, flushQueue, pendingCount, readRoute, enqueue, listQueue } from "../offline.js";
import { formatLong, formatStamp, jobLabel, mapsUrl, pretripLabel } from "../model.js";
import { Gallery, Uploader } from "../components/Gallery.jsx";
import { DvirForm } from "../components/Dvir.jsx";
import NavigateButton from "../components/NavigateButton.jsx";
import LocationSheet from "../components/LocationSheet.jsx";
import { CancelDialog } from "../components/CancelDelete.jsx";
import { SiteTag } from "../components/Sites.jsx";
import { byNumber, statusLabel } from "../model.js";

export default function DriverDay({ user, onLogout }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [offline, setOffline] = useState(!navigator.onLine);
  const [pending, setPending] = useState(0);
  const [syncNote, setSyncNote] = useState("");
  const [confirm, setConfirm] = useState(null);
  const [proofs, setProofs] = useState({});
  const [locating, setLocating] = useState(null);
  const [queuedPretrip, setQueuedPretrip] = useState(false);
  const [queuedOos, setQueuedOos] = useState([]);
  const [showPretrip, setShowPretrip] = useState(false);
  const [canceling, setCanceling] = useState(null);

  async function refresh() {
    let body0 = null;
    try {
      const body = await api("/api/my/route");
      body0 = body;
      setData(body);
      setError("");
      setOffline(false);
      await cacheRoute(body);
    } catch (err) {
      const cached = await readRoute().catch(() => null);
      if (cached) {
        body0 = cached;
        setData(cached);
        setOffline(true);
      } else setError(err.message);
    }
    setPending(await pendingCount().catch(() => 0));
    const queue = await listQueue().catch(() => []);
    const queuedDvirs = queue.filter((item) => item.path === "/api/inspections" && item.method === "POST" && (!body0 || item.pretripDate === body0.pretripLock?.date));
    const oos = queuedDvirs.flatMap((item) => item.oosFail || []);
    setQueuedOos(oos);
    // A queued DVIR with an out-of-service defect never unlocks the loads, even before it syncs.
    setQueuedPretrip(queuedDvirs.length > 0 && oos.length === 0);
  }

  async function sync() {
    if (!navigator.onLine) return;
    const results = await flushQueue((item) => api(item.path, { method: item.method, body: item.body }));
    const conflicts = results.filter((r) => r.kind === "conflict");
    if (conflicts.length) setSyncNote(conflicts.map((c) => c.error).join(" "));
    await refresh();
  }

  useEffect(() => {
    refresh();
    const on = () => { setOffline(false); sync(); };
    const off = () => setOffline(true);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    const es = new EventSource("/api/events");
    es.onmessage = () => { if (navigator.onLine) refresh(); };
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", off); es.close(); };
  }, []);

  async function write(path, method, body, optimistic, extra = {}) {
    if (!navigator.onLine) {
      await enqueue({ path, method, body, ...extra });
      setPending(await pendingCount());
      if (path === "/api/inspections") setQueuedPretrip(true);
      if (optimistic) setData((cur) => optimistic(cur));
      return { queued: true };
    }
    try {
      const result = await api(path, { method, body });
      await refresh();
      return result;
    } catch (err) {
      if (err.offline) {
        await enqueue({ path, method, body, ...extra });
        setPending(await pendingCount());
        if (path === "/api/inspections") setQueuedPretrip(true);
        setOffline(true);
        if (optimistic) setData((cur) => optimistic(cur));
        return { queued: true };
      }
      throw err;
    }
  }

  if (!data) return <div className="boot">{error || "Loading your route…"}</div>;
  const tz = data.company?.tz;
  const filesFor = (jobId) => (data.attachments || []).filter((f) => f.jobId === jobId);
  const locked = !!data.pretripLock?.locked && !queuedPretrip;
  const needsPretrip = (data.pretrip?.trucks || []).some((t) => t.status === "missing");
  async function submitDvir(truck, body, meta) {
    const oos = meta?.oosLabels || [];
    const optimistic = (cur) => ({
      ...cur,
      pretrip: {
        ...cur.pretrip,
        trucks: cur.pretrip.trucks.map((t) => (t.truckId === truck.truckId
          ? { ...t, status: oos.length ? "failed" : "done", failedLabels: oos, inspectionId: "queued", odometer: body.odometer }
          : t)),
      },
    });
    const result = await write("/api/inspections", "POST", { ...body, truckId: truck.truckId }, optimistic, { pretripDate: data.pretripLock?.date, oosFail: oos });
    if (result?.queued) {
      const queue = await listQueue().catch(() => []);
      setQueuedOos(queue.filter((item) => item.path === "/api/inspections").flatMap((item) => item.oosFail || []));
      setQueuedPretrip(!oos.length);
    }
    setShowPretrip(false);
    return result;
  }

  return (
    <div className="driver-app">
      <header className="topbar">
        <div className="brand"><img src="/brand/hiap-logo.png" alt="Haul It All Pros" width="104" height="36" /><span>{user.name}</span></div>
        <button className="btn tiny secondary" type="button" onClick={onLogout} style={{ marginLeft: "auto" }}>Sign out</button>
      </header>
      <main className="page">
        <div className={offline || pending ? "offline-bar offline" : "offline-bar"}>
          <span>{offline ? "Offline" : "Online"}{pending ? ` · ${pending} pending sync` : ""}</span>
          {pending && !offline ? <button className="btn tiny" type="button" onClick={sync}>Sync now</button> : null}
        </div>
        {syncNote ? <p className="error">{syncNote}</p> : null}
        <h1 style={{ fontFamily: "var(--display)", fontSize: 42, margin: "8px 0" }}>{formatLong(data.date, tz)}</h1>
        <p className="muted">Install this page to your home screen. Stops, the checklist, photos, and tickets queue on the phone and sync when the signal comes back.</p>
        {locked ? <LockedLoads count={data.lockedJobs || 0} lock={data.pretripLock} needsPretrip={needsPretrip} queuedOos={queuedOos} onStart={() => { setShowPretrip(true); document.getElementById("pretrip-area")?.scrollIntoView({ behavior: "smooth" }); }} /> : null}
        <div id="pretrip-area" />
        {(data.pretrip?.trucks || []).map((truck) => (
          (!locked || showPretrip || truck.status === "failed" || truck.status === "done")
            ? <Pretrip key={truck.truckId} truck={truck} checklist={data.checklist} review={(data.dvirReview || {})[truck.truckId] || []} defects={(data.openDefects || []).filter((d) => d.truckId === truck.truckId)} driverName={data.driver?.name || user.name} date={data.pretripLock?.date || data.today} tz={tz} onSubmit={(body, meta) => submitDvir(truck, body, meta)} />
            : null
        ))}
        {!data.pretrip?.trucks?.length ? <p className="banner">No truck is on your route yet. The office assigns one, then today's pre-trip is required before you roll.</p> : null}
        {data.jobs.map((job, index) => {
          const cleared = !job.truckId || data.pretrip?.trucks?.find((t) => t.truckId === job.truckId)?.status === "done";
          return (
            <article key={job.id} className="stop">
              <div className="row-actions"><span className="chip">{index + 1}</span><span className={`chip ${job.jobType}`}>{jobLabel(job.jobType)}</span><span className={`chip ${job.status}`}>{job.status.replace("_", " ")}</span></div>
              <h2>{job.customerName}</h2>
              <SiteTag job={job} className="stop-site" />
              <a href={mapsUrl(job.address)}>{job.address}</a>
              <div className="nav-row"><NavigateButton address={job.address} lat={job.lat} lng={job.lng} /></div>
              {job.customerPhone ? <div><a href={`tel:${job.customerPhone}`}>{job.customerPhone}</a></div> : null}
              <p className="can-no">{job.dumpsterNumber ? `Can ${job.dumpsterNumber}` : "Can not confirmed yet"}{job.sizeLabel ? ` · ${job.sizeLabel}` : ""}</p>
              {job.effectiveReturnYardName && (data.yards || []).length > 1 && job.status !== "done" ? <div className="return-yard">Bring the can back to <strong>{job.effectiveReturnYardName}</strong>{(() => { const y = (data.yards || []).find((item) => item.name === job.effectiveReturnYardName); return y ? <NavigateButton label="Navigate to yard" address={y.address} lat={y.lat} lng={y.lng} /> : null; })()}</div> : null}
              {job.facilityName ? (
                <div className="dump-line">
                  <p>Dump at {job.facilityName}<br /><a href={mapsUrl(job.facilityAddress)}>{job.facilityAddress}</a> {job.facilityPhone ? <a href={`tel:${job.facilityPhone}`}>{job.facilityPhone}</a> : null}</p>
                  <NavigateButton label="Navigate to dump" address={job.facilityAddress} lat={(data.facilities || []).find((f) => f.id === job.facilityId)?.lat} lng={(data.facilities || []).find((f) => f.id === job.facilityId)?.lng} />
                </div>
              ) : null}
              {job.notes ? <p>{job.notes}</p> : null}
              <Gallery attachments={filesFor(job.id)} />
              {job.jobType === "hourly" ? <HourlyTimer job={job} cleared={cleared} write={write} /> : null}
              {!cleared ? <p className="error">Pre-trip status for {job.truckName || "this truck"}: {pretripLabel(data.pretrip?.trucks?.find((t) => t.truckId === job.truckId)?.status || "missing")}. You can't start or mark this stop yet.</p> : (
                <div className="stack">
                  {job.status === "scheduled" ? <button className="btn blue" type="button" onClick={() => write(`/api/jobs/${job.id}`, "PATCH", { status: "en_route" }, (cur) => ({ ...cur, jobs: cur.jobs.map((j) => j.id === job.id ? { ...j, status: "en_route" } : j) })).catch((e) => setError(e.message))}>En route</button> : null}
                  {job.status !== "done" && job.jobType !== "junk" ? <ProofPhoto onProof={(proof) => setProofs((p) => ({ ...p, [job.id]: proof }))} /> : null}
                  {job.status !== "done" ? <button className="btn green" type="button" disabled={job.jobType !== "junk" && !proofs[job.id]} onClick={() => job.jobType === "junk" ? write(`/api/jobs/${job.id}`, "PATCH", { status: "done" }).catch((e) => setError(e.message)) : setConfirm(job)}>Mark done</button> : null}
                </div>
              )}
              {cleared && job.status !== "done" ? (
                <button className="btn secondary driver-cancel" type="button" onClick={() => setCanceling(job)}>Cancel load</button>
              ) : null}
              <Notes job={job} onSave={(driverNotes) => write(`/api/jobs/${job.id}`, "PATCH", { driverNotes })} />
              <Uploader camera kind="photo" jobId={job.id} dumpsterId={job.dumpsterId} facilities={data.facilities} onDone={refresh} />
              {job.jobType !== "dropoff" ? <Uploader camera kind="weight_ticket" jobId={job.id} facilities={data.facilities} onDone={refresh} /> : null}
              {error ? <p className="error">{error}</p> : null}
            </article>
          );
        })}
        {!data.jobs.length && !locked && !(data.pretripLock?.locked && queuedPretrip) ? <p>No stops on this day.</p> : null}
        {data.pretripLock?.locked && queuedPretrip ? <p className="banner">Pre-trip saved on this phone and waiting to sync. Your loads will show once it syncs.</p> : null}
        <CanLocations cans={data.dumpsters || []} onUpdate={setLocating} />
        <Places facilities={data.facilities || []} yards={data.yards || []} />
      </main>
      {locating ? (
        <LocationSheet
          can={locating}
          facilities={data.facilities || []}
          customers={data.customers || []}
          yards={data.yards || []}
          company={data.company}
          send={async (id, body) => {
            const result = await write(`/api/dumpsters/${id}/location`, "POST", body, (cur) => ({
              ...cur,
              dumpsters: (cur.dumpsters || []).map((c) => (c.id === id ? {
                ...c,
                status: body.placeKind === "yard" ? "in_yard" : body.placeKind === "facility" ? "at_dump" : "on_site",
                yardId: body.placeKind === "yard" ? (body.yardId || (cur.yards || []).find((y) => y.isDefault)?.id || null) : null,
                yardName: body.placeKind === "yard" ? ((cur.yards || []).find((y) => y.id === body.yardId) || (cur.yards || []).find((y) => y.isDefault))?.name || null : null,
                address: body.placeKind === "yard" ? (((cur.yards || []).find((y) => y.id === body.yardId) || (cur.yards || []).find((y) => y.isDefault))?.address || cur.company.yardAddress) : body.placeKind === "facility" ? (cur.facilities.find((f) => f.id === body.facilityId)?.address || c.address) : (body.address || c.address),
                pendingLocation: true,
              } : c)),
            }));
            return result;
          }}
          onClose={() => setLocating(null)}
        />
      ) : null}
      {canceling ? (
        <CancelDialog
          job={canceling}
          onClose={() => setCanceling(null)}
          onDone={async (result) => {
            setCanceling(null);
            setData((cur) => (cur ? { ...cur, jobs: cur.jobs.filter((j) => j.id !== canceling.id) } : cur));
            if (result?.queued) setSyncNote("Cancel saved on this phone. It will sync when the signal comes back.");
            else if (result?.warning) setSyncNote(result.warning);
          }}
        />
      ) : null}
      {confirm ? <ConfirmCan job={confirm} cans={data.dumpsters || []} onClose={() => setConfirm(null)} onConfirm={async (number) => {
        try {
          const result = await write(`/api/jobs/${confirm.id}`, "PATCH", { status: "done", dumpsterNumber: number, proof: proofs[confirm.id] });
          if (result?.effect) setSyncNote(result.effect);
          setConfirm(null);
        } catch (err) {
          setError(err.message);
        }
      }} /> : null}
    </div>
  );
}

function HourlyTimer({ job, cleared, write }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (job.timerStatus !== "running") return undefined;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [job.timerStatus, job.openStartedAt]);
  const closed = job.closedMs || 0;
  const extra = job.timerStatus === "running" && job.openStartedAt ? Math.max(0, now - Date.parse(job.openStartedAt)) : 0;
  const minutes = Math.round((closed + extra) / 60000);
  const label = `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  const decimal = (Math.round((minutes / 60) * 100) / 100).toFixed(2);
  const at = () => new Date().toISOString();
  return (
    <div className="panel" style={{ padding: 12, margin: "8px 0" }}>
      <strong>Timer {label} / {decimal} hrs</strong>
      {job.hourlyRate ? <div>Rate on file ${job.hourlyRate}/hr. Shown for reference, not a bill.</div> : null}
      <div className="stack" style={{ marginTop: 8 }}>
        {cleared && job.timerStatus !== "running" && job.timerStatus !== "paused" ? <button className="btn" type="button" onClick={() => write(`/api/jobs/${job.id}/timer`, "POST", { action: "start", at: at() })}>Start</button> : null}
        {cleared && job.timerStatus === "running" ? <button className="btn secondary" type="button" onClick={() => write(`/api/jobs/${job.id}/timer`, "POST", { action: "pause", at: at() })}>Pause</button> : null}
        {cleared && job.timerStatus === "paused" ? <button className="btn" type="button" onClick={() => write(`/api/jobs/${job.id}/timer`, "POST", { action: "resume", at: at() })}>Resume</button> : null}
        {cleared && (job.timerStatus === "running" || job.timerStatus === "paused") ? <button className="btn danger" type="button" onClick={() => write(`/api/jobs/${job.id}/timer`, "POST", { action: "stop", at: at() })}>Stop</button> : null}
      </div>
    </div>
  );
}

function Notes({ job, onSave }) {
  const [text, setText] = useState(job.driverNotes || "");
  return (
    <label className="field">Driver notes
      <textarea value={text} onChange={(e) => setText(e.target.value)} />
      <button className="btn tiny secondary" type="button" onClick={() => onSave(text)}>Save note</button>
    </label>
  );
}

function Pretrip({ truck, checklist, review, defects = [], driverName, date, tz, onSubmit }) {
  const open = defects.filter((d) => d.status === "open");
  const link = truck.inspectionId && truck.inspectionId !== "queued" ? <a href={`/dvir/${truck.inspectionId}`} target="_blank" rel="noreferrer">View signed report</a> : null;
  if (truck.status === "done") {
    const minor = open.filter((d) => !d.outOfService);
    return (
      <p className="banner dvir-done">
        {truck.truckName}: DVIR signed{truck.odometer ? ` · ${truck.odometer} mi` : ""}{truck.inspectionId === "queued" ? " · saved on this phone, syncs when you have signal" : ""}. {link}
        {minor.length ? <><br /><strong>Open defects (not out of service):</strong> {minor.map((d) => d.itemLabel).join(", ")}. The office has been told.</> : null}
      </p>
    );
  }
  if (truck.status === "failed") {
    return (
      <section className="panel dvir-blocked">
        <h2>{truck.truckName} is out of service</h2>
        <p>Your DVIR is signed{truck.inspectionId === "queued" ? " and saved on this phone" : ""}. Out-of-service defect: <strong>{(truck.failedLabels || []).join(", ")}</strong>.</p>
        <p>Your loads stay locked until a mechanic or the office certifies the repair. This page updates by itself. {link}</p>
      </section>
    );
  }
  return <DvirForm truck={truck} checklist={checklist} review={review} driverName={driverName} date={date} tz={tz} onSubmit={onSubmit} />;
}

function ProofPhoto({ onProof }) {
  const [label, setLabel] = useState("");
  async function onFile(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    const raw = await fileToDataUrl(file);
    const coords = await new Promise((resolve) => {
      if (!navigator.geolocation) return resolve(null);
      navigator.geolocation.getCurrentPosition((pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }), () => resolve(null), { timeout: 8000 });
    });
    const takenAt = new Date().toISOString();
    const stamped = await stampImage(raw, takenAt, coords);
    setLabel(coords ? `${formatStamp(takenAt)} · ${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)}` : `${formatStamp(takenAt)} · GPS off`);
    onProof({ file: stamped, takenAt, lat: coords?.lat ?? null, lng: coords?.lng ?? null });
  }
  return (
    <label className="btn secondary">Proof photo
      <input type="file" accept="image/*" capture="environment" hidden onChange={onFile} />
      {label ? <span className="muted"> {label}</span> : null}
    </label>
  );
}

function stampImage(dataUrl, takenAt, coords) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0);
      const line = `${formatStamp(takenAt)}  ${coords ? `${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)}` : "GPS off"}`;
      ctx.fillStyle = "rgba(0,0,0,0.7)";
      ctx.fillRect(0, canvas.height - 42, canvas.width, 42);
      ctx.fillStyle = "#fff";
      ctx.font = "20px sans-serif";
      ctx.fillText(line, 10, canvas.height - 14);
      resolve(canvas.toDataURL("image/jpeg", 0.85));
    };
    img.src = dataUrl;
  });
}

function ConfirmCan({ job, cans, onClose, onConfirm }) {
  const [q, setQ] = useState(job.dumpsterNumber || "");
  const matches = cans.filter((c) => c.number.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 8);
  const exact = cans.find((c) => c.number.toLowerCase() === q.trim().toLowerCase());
  return (
    <div className="drawer-back" onMouseDown={onClose}>
      <div className="drawer" role="dialog" aria-label="Confirm can number" onMouseDown={(e) => e.stopPropagation()}>
        <h2>Which can?</h2>
        <p>Type the painted number on the can. That number is what updates inventory for this {job.jobType}.</p>
        <input className="search" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="15-00" />
        <div className="stack" style={{ marginTop: 8 }}>
          {matches.map((c) => <button key={c.id} className="btn secondary" type="button" onClick={() => setQ(c.number)}>{c.number} · {c.sizeLabel}</button>)}
        </div>
        <button className="btn block" style={{ marginTop: 12 }} type="button" disabled={!exact} onClick={() => onConfirm(exact.number)}>Confirm can {exact ? exact.number : ""}</button>
      </div>
    </div>
  );
}

function LockedLoads({ count, lock, needsPretrip, queuedOos = [], onStart }) {
  const failed = (lock?.trucks || []).some((t) => t.failedLabels?.length) || queuedOos.length > 0;
  const noTruck = !(lock?.trucks || []).length;
  return (
    <section className="panel pretrip-lock" aria-live="polite">
      <img src="/brand/hiap-logo.png" alt="" width="120" height="41" className="pretrip-lock-logo" />
      <h2>{failed && !needsPretrip ? "Truck is out of service" : "Complete today's pre-trip to unlock your loads"}</h2>
      <p>{queuedOos.length
        ? `Your DVIR is saved on this phone with an out-of-service defect (${queuedOos.join(", ")}). Loads stay locked until it is certified repaired.`
        : lock?.message || "Submit today's pre-trip inspection (DVIR) before you can see or work your loads."}</p>
      <p className="pretrip-lock-count">{count === 1 ? "1 stop is waiting" : `${count} stops are waiting`} · addresses stay hidden until the pre-trip is done</p>
      {!noTruck && needsPretrip ? <button className="btn block pretrip-lock-btn" type="button" onClick={onStart}>Start pre-trip (DVIR)</button> : null}
      {count > 0 ? (
        <div className="locked-stops" aria-hidden="true">
          {Array.from({ length: Math.min(count, 6) }).map((_, i) => (
            <div key={i} className="locked-stop"><span className="locked-icon">🔒</span> Stop {i + 1} · locked</div>
          ))}
        </div>
      ) : null}
    </section>
  );
}

function CanLocations({ cans, onUpdate }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const list = cans.slice().sort(byNumber).filter((c) => !q || c.number.toLowerCase().includes(q.toLowerCase()));
  return (
    <section className="panel can-locations">
      <button type="button" className="can-locations-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <strong>Dumpster locations</strong>
        <span className="muted">{open ? "Hide" : "Update where a can is"}</span>
      </button>
      {open ? (
        <>
          <input className="search" placeholder="Find a can number" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="list" style={{ marginTop: 10 }}>
            {list.map((c) => (
              <div key={c.id} className="can-location-row">
                <div>
                  <span className="can-no">{c.number}</span> <span className="muted">{c.sizeLabel} · {statusLabel(c.status)}{c.status === "in_yard" && c.yardName ? ` · ${c.yardName}` : ""}</span>
                  <div className="muted">{c.address}{c.pendingLocation ? " · waiting to sync" : ""}</div>
                </div>
                <button className="btn tiny loc-btn" type="button" onClick={() => onUpdate(c)}>Update location</button>
              </div>
            ))}
          </div>
        </>
      ) : null}
    </section>
  );
}

function Places({ facilities, yards }) {
  const [open, setOpen] = useState(false);
  if (!facilities.length && !yards.length) return null;
  return (
    <section className="panel can-locations">
      <button type="button" className="can-locations-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <strong>Dump sites and yards</strong>
        <span className="muted">{open ? "Hide" : "Get directions"}</span>
      </button>
      {open ? (
        <div className="list" style={{ marginTop: 10 }}>
          {facilities.map((f) => (
            <div key={f.id} className="can-location-row">
              <div><strong>{f.name}</strong><div className="muted">{f.address}</div></div>
              <NavigateButton address={f.address} lat={f.lat} lng={f.lng} />
            </div>
          ))}
          {yards.map((y) => (
            <div key={y.id} className="can-location-row">
              <div><strong>{y.name}</strong> <span className="chip">Yard</span><div className="muted">{y.address}</div></div>
              <NavigateButton address={y.address} lat={y.lat} lng={y.lng} />
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}
