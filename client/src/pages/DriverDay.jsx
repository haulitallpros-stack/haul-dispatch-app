import { useEffect, useRef, useState } from "react";
import { api } from "../api.js";
import { shrinkPhoto, stampText } from "../image.js";
import { cacheRoute, flushQueue, pendingCount, readRoute, enqueue, listQueue, readProofDrafts, saveProofDraft } from "../offline.js";
import { addDays, formatDay, formatLong, formatStamp, jobLabel, pretripLabel, PHOTO_LABELS, preferredProvider } from "../model.js";
import { Gallery } from "../components/Gallery.jsx";
import { DvirForm } from "../components/Dvir.jsx";
import NavigateButton from "../components/NavigateButton.jsx";
import LocationSheet from "../components/LocationSheet.jsx";
import { CancelDialog } from "../components/CancelDelete.jsx";
import StopOrder from "../components/StopOrder.jsx";
import CanFix, { canChangeText } from "../components/CanFix.jsx";
import MaterialPick, { MATERIAL_TYPES } from "../components/MaterialPick.jsx";
import { navUrl } from "../model.js";
import { SiteTag } from "../components/Sites.jsx";
import { byNumber, statusLabel } from "../model.js";
import { tonsText } from "../tons.js";
import NetWeightField from "../components/NetWeight.jsx";
import { netFromOcr, netLbFromEntry, tonsFromLb } from "../tons.js";
import { ISSUE_CHOICES, NEEDS_DUMP_SITE, TICKET_TYPES, completionSummary, dumpNextChoices, hasTicket, legBannerText, proofFor, doneMessage, jobWord, mainLabel, nextAfter, pickFocus, stepFor, ticketMissing } from "../driverFlow.js";
import { DRIVE_SOURCE_LABEL, WEIGHT_CHOICES, fmtDollars, fmtRate, suggestDump, suggestionLeg } from "../dumpSuggest.js";
import WeatherStrip from "../components/WeatherStrip.jsx";
import PlacementView from "../components/PlacementView.jsx";

const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `id-${Date.now()}-${Math.random().toString(16).slice(2)}`);
// The day the driver picked stays picked across a refresh (sessionStorage), but a fresh app open starts on today.
const DAY_KEY = "hiap-driver-day";
const isDay = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
function readPickedDay() {
  try { const v = sessionStorage.getItem(DAY_KEY); return isDay(v) ? v : ""; } catch { return ""; }
}
function savePickedDay(day) {
  try { if (day) sessionStorage.setItem(DAY_KEY, day); else sessionStorage.removeItem(DAY_KEY); } catch { /* private mode */ }
}
function dayWord(date, today) {
  if (!date || !today || date === today) return "Today";
  if (date === addDays(today, 1)) return "Tomorrow";
  if (date === addDays(today, -1)) return "Yesterday";
  const diff = Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000);
  return diff > 0 ? `In ${diff} days` : `${-diff} days ago`;
}

// Yard coordinates (or the first stop with a map pin) for weather until the phone's GPS answers.
function weatherFallback(data, jobs) {
  const c = data?.company || {};
  if (c.yardLat != null && c.yardLng != null) return { lat: c.yardLat, lng: c.yardLng };
  const stop = (jobs || []).find((j) => j.lat != null && j.lng != null);
  return stop ? { lat: stop.lat, lng: stop.lng } : null;
}

// Best-effort phone GPS for a drop-off whose address never geocoded. Never throws or blocks completion.
function dropOffCoords() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    const timer = setTimeout(() => resolve(null), 4000);
    navigator.geolocation.getCurrentPosition(
      (pos) => { clearTimeout(timer); resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }); },
      () => { clearTimeout(timer); resolve(null); },
      { timeout: 3500, maximumAge: 120000 },
    );
  });
}

const isStandalone = () => {
  try { return window.matchMedia?.("(display-mode: standalone)").matches || navigator.standalone === true; } catch { return false; }
};
function currentCoords() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition((pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }), () => resolve(null), { timeout: 8000, maximumAge: 60000 });
  });
}

export default function DriverDay({ user, onLogout, onSwitchView = null }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [offline, setOffline] = useState(!navigator.onLine);
  const [pending, setPending] = useState(0);
  const [syncNote, setSyncNote] = useState("");
  const [proofs, setProofs] = useState({});
  const [locating, setLocating] = useState(null);
  const [queuedPretrip, setQueuedPretrip] = useState(false);
  const [queuedOos, setQueuedOos] = useState([]);
  const [showPretrip, setShowPretrip] = useState(false);
  const [canceling, setCanceling] = useState(null);
  const [ordering, setOrdering] = useState(false);
  const [fixing, setFixing] = useState(null); // job whose can is being corrected
  const [legs, setLegs] = useState(() => { try { return JSON.parse(localStorage.getItem("hiap-driver-legs") || "{}"); } catch { return {}; } }); // stop id -> chosen next leg after the dump
  const [whereNext, setWhereNext] = useState(null); // job id showing "At the dump — where next?"
  const [confirmJob, setConfirmJob] = useState(null); // { jobId, hourly } showing "Is this job complete?"
  const pendingBody = useRef({});
  const [dumpStage, setDumpStage] = useState(() => { try { return JSON.parse(localStorage.getItem("hiap-driver-dump-stage") || "{}"); } catch { return {}; } }); // dump stops where the driver already left the customer site for the dump
  function saveDumpStage(jobId, on) {
    setDumpStage((cur) => {
      const next = { ...cur };
      if (on) next[jobId] = true; else delete next[jobId];
      try { localStorage.setItem("hiap-driver-dump-stage", JSON.stringify(next)); } catch { /* private mode */ }
      return next;
    });
  }

  function openConfirm(job, pending) {
    if (pending) pendingBody.current[job.id] = pending;
    setConfirmJob({ jobId: job.id, hourly: false });
  } // completion payloads prepared before the confirmation
  function saveLeg(jobId, leg) {
    setLegs((cur) => {
      const next = { ...cur };
      if (leg) next[jobId] = leg; else delete next[jobId];
      try { localStorage.setItem("hiap-driver-legs", JSON.stringify(next)); } catch { /* private mode */ }
      return next;
    });
  }
  const [jobErrors, setJobErrors] = useState({});
  const [focusId, setFocusId] = useState(null);
  const [ticketFor, setTicketFor] = useState(null); // job id whose dump ticket is being added
  const [ticketDraft, setTicketDraft] = useState(null); // { jobId, file, takenAt, fields, reading }
  const [flash, setFlash] = useState(null); // { jobId, title, text }
  const [cans, setCans] = useState(() => { try { return JSON.parse(localStorage.getItem("hiap-driver-cans") || "{}"); } catch { return {}; } }); // jobId -> { full, empty, editing, facilityId }
  function persistCans(updater) {
    setCans((cur) => {
      const next = typeof updater === "function" ? updater(cur) : updater;
      try { localStorage.setItem("hiap-driver-cans", JSON.stringify(next)); } catch { /* private mode */ }
      return next;
    });
  }
  useEffect(() => {
    readProofDrafts().then((drafts) => {
      if (drafts && Object.keys(drafts).length) setProofs((cur) => ({ ...drafts, ...cur }));
    }).catch(() => {});
  }, []);
  const [estWeights, setEstWeights] = useState({}); // jobId -> chosen estimated tons (1..5)
  const [liveLegsByKey, setLiveLegsByKey] = useState({}); // leg key -> { source, legs } from real-road / live-traffic routing
  const liveRequested = useRef(new Set());
  // Material picked per stop, kept on the phone so a reload or a lost signal doesn't lose the choice.
  const [materials, setMaterials] = useState(() => { try { return JSON.parse(localStorage.getItem("hiap-driver-materials") || "{}"); } catch { return {}; } });
  const setMaterial = (jobId, id) => setMaterials((cur) => {
    const next = { ...cur };
    if (id) next[jobId] = id; else delete next[jobId];
    try { localStorage.setItem("hiap-driver-materials", JSON.stringify(next)); } catch { /* private mode */ }
    return next;
  });
  const materialFor = (job) => materials[job.id] || job.materialId || "";
  const [busy, setBusy] = useState("");
  const [sheet, setSheet] = useState(null); // { type: "issue" | "more", jobId }
  const [issueDraft, setIssueDraft] = useState({ reason: "", note: "", photo: null });
  const [extraDraft, setExtraDraft] = useState(null);
  const [sun, setSun] = useState(() => { try { return localStorage.getItem("hiap-sun") === "on"; } catch { return false; } });
  const [hintHidden, setHintHidden] = useState(() => { try { return localStorage.getItem("hiap-install-hint") === "off"; } catch { return false; } });
  const [pickedDay, setPickedDay] = useState(readPickedDay); // "" = today
  const [dayMissing, setDayMissing] = useState(false); // offline and this day was never saved on the phone
  const pickedRef = useRef(pickedDay);
  const loadSeq = useRef(0);
  const dataRef = useRef(null);
  const camRef = useRef(null);
  const libRef = useRef(null);
  const camPurpose = useRef(null);
  const flashTimer = useRef(null);
  const jobError = (id, msg) => setJobErrors((cur) => ({ ...cur, [id]: msg }));

  async function refresh() {
    const want = pickedRef.current;
    const seq = ++loadSeq.current;
    let body0 = null;
    try {
      const body = await api(`/api/my/route${want ? `?date=${encodeURIComponent(want)}` : ""}`);
      if (seq !== loadSeq.current) return;
      body0 = body;
      dataRef.current = body;
      setData(body);
      setDayMissing(false);
      setError("");
      setOffline(false);
      await cacheRoute(body);
    } catch (err) {
      const cached = await readRoute(want).catch(() => null);
      if (seq !== loadSeq.current) return;
      if (cached) {
        body0 = cached;
        dataRef.current = cached;
        setData(cached);
        setDayMissing(false);
        setOffline(true);
      } else if (err.offline && dataRef.current) {
        // Offline and this day isn't saved: keep the screen, say so, and don't pass off another day's stops.
        setDayMissing(true);
        setOffline(true);
      } else if (!dataRef.current) setError(err.message);
    }
    setPending(await pendingCount().catch(() => 0));
    const queue = await listQueue().catch(() => []);
    if (!body0) body0 = dataRef.current;
    const queuedDvirs = queue.filter((item) => item.path === "/api/inspections" && item.method === "POST" && (!body0 || item.pretripDate === body0.pretripLock?.date));
    const oos = queuedDvirs.flatMap((item) => item.oosFail || []);
    setQueuedOos(oos);
    // A queued DVIR with an out-of-service defect never unlocks the loads, even before it syncs.
    setQueuedPretrip(queuedDvirs.length > 0 && oos.length === 0);
  }

  function pickDay(day, today) {
    const next = isDay(day) && day !== today ? day : "";
    if (next === pickedRef.current) return;
    pickedRef.current = next;
    setPickedDay(next);
    savePickedDay(next);
    setFocusId(null);
    setTicketFor(null);
    setTicketDraft(null);
    setFlash(null);
    setSheet(null);
    refresh();
  }

  async function sync() {
    if (!navigator.onLine) return;
    const results = await flushQueue((item) => api(item.path, { method: item.method, body: item.body }));
    const conflicts = results.filter((r) => r.kind === "conflict");
    if (conflicts.length) setSyncNote(conflicts.map((c) => c.error).join(" "));
    await refresh();
  }

  useEffect(() => {
    // Safety net: nothing on the driver's phone fails silently.
    const onReject = (event) => {
      const reason = event.reason;
      if (!reason || reason.name === "AbortError" || !reason.message) return;
      setSyncNote(reason.offline ? "You're offline. It will work again when the signal comes back." : reason.message);
    };
    window.addEventListener("unhandledrejection", onReject);
    return () => window.removeEventListener("unhandledrejection", onReject);
  }, []);

  useEffect(() => {
    refresh();
    const on = () => { setOffline(false); sync(); };
    const off = () => setOffline(true);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    const es = new EventSource("/api/events");
    es.onmessage = () => { if (navigator.onLine) refresh(); };
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", off); es.close(); clearTimeout(flashTimer.current); };
  }, []);

  useEffect(() => {
    try { localStorage.setItem("hiap-sun", sun ? "on" : "off"); } catch { /* private mode */ }
  }, [sun]);

  async function write(path, method, body, optimistic, extra = {}) {
    const queueIt = async () => {
      await enqueue({ path, method, body, ...extra });
      setPending(await pendingCount());
      if (path === "/api/inspections") setQueuedPretrip(true);
      if (optimistic) {
        setData((cur) => {
          const next = optimistic(cur);
          dataRef.current = next;
          cacheRoute(next).catch(() => {}); // keep the saved copy in step, so switching days offline keeps the change
          return next;
        });
      }
      return { queued: true };
    };
    if (!navigator.onLine) return queueIt();
    try {
      const result = await api(path, { method, body });
      await refresh();
      return result;
    } catch (err) {
      if (err.offline) {
        setOffline(true);
        return queueIt();
      }
      throw err;
    }
  }

  const patchJob = (id, change) => (cur) => ({ ...cur, jobs: cur.jobs.map((j) => (j.id === id ? { ...j, ...change } : j)) });

  function showFlash(next, ms = 1800) {
    clearTimeout(flashTimer.current);
    setFlash(next);
    flashTimer.current = setTimeout(() => setFlash(null), ms);
  }

  // ----- the shared camera: inputs stay mounted so a re-render never loses the photo -----
  function openCamera(purpose, { library = false } = {}) {
    camPurpose.current = purpose;
    const input = library ? libRef.current : camRef.current;
    if (input) { input.value = ""; input.click(); }
  }

  async function onCameraFile(event) {
    const input = event.target;
    const file = input.files?.[0];
    const purpose = camPurpose.current;
    input.value = "";
    if (!file || !purpose) return;
    const { kind, jobId } = purpose;
    setBusy(kind === "ticket" ? "Preparing ticket photo…" : "Preparing photo…");
    jobError(jobId, "");
    try {
      if (kind === "ticket") {
        // Tickets keep more detail so the numbers stay readable.
        const dataUrl = await shrinkPhoto(file, { max: 2400, quality: 0.85 });
        const draft = { jobId, file: dataUrl, takenAt: new Date().toISOString(), fields: {}, reading: "" };
        setTicketDraft(draft);
        setBusy("");
        readTicket(draft);
        return;
      }
      const coords = await currentCoords();
      const takenAt = new Date().toISOString();
      // Drop/pickup and extra photos: ~1600px, aimed at ~200-300KB. Issue photos keep the larger size.
      const stamped = kind === "issue"
        ? await shrinkPhoto(file, { max: 2000, quality: 0.8, stamp: stampText(takenAt, coords, tz) })
        : await shrinkPhoto(file, { max: 1600, quality: 0.72, stamp: stampText(takenAt, coords, tz), targetBytes: 300_000 });
      const photo = { file: stamped, takenAt, lat: coords?.lat ?? null, lng: coords?.lng ?? null };
      if (kind === "proof") { setProofs((p) => ({ ...p, [jobId]: photo })); saveProofDraft(jobId, photo).catch(() => {}); }
      else if (kind === "issue") setIssueDraft((d) => ({ ...d, photo }));
      else if (kind === "extra") setExtraDraft({ jobId, ...photo, label: "", caption: "" });
    } catch (err) {
      jobError(jobId, err.message || "Couldn't use that photo. Try again.");
    } finally {
      setBusy("");
    }
  }

  async function readTicket(draft) {
    if (!navigator.onLine) {
      setTicketDraft((d) => (d && d.file === draft.file ? { ...d, reading: "No signal, so the ticket wasn't read. Type the tons; the photo is saved with it." } : d));
      return;
    }
    setTicketDraft((d) => (d && d.file === draft.file ? { ...d, reading: "Reading the ticket…" } : d));
    try {
      const result = await api("/api/ocr", { method: "POST", body: { file: draft.file } });
      const f = result.fields || {};
      const fields = result.ok && f.found ? {
        ticketNumber: f.ticketNumber || "",
        facilityId: f.facilityId || cans[jobId]?.facilityId || "",
        ...netFromOcr(f),
        ticketFee: f.ticketFee != null ? String(f.ticketFee) : "",
      } : {};
      const reading = result.ok && f.found ? (f.netUnit === "lb" ? "The ticket's net is in lbs, so lbs is selected. Check the tons below, then save." : "Check the numbers, then save.") : (result.error || "Couldn't read that ticket. Type the tons.");
      setTicketDraft((d) => (d && d.file === draft.file ? { ...d, reading, fields: { ...fields, ...pruneEmpty(d.fields) } } : d));
    } catch {
      setTicketDraft((d) => (d && d.file === draft.file ? { ...d, reading: "Couldn't read that ticket. Type the tons." } : d));
    }
  }

  const jobsNow = data?.jobs || [];
  const ticketJobNow = ticketFor ? jobsNow.find((j) => j.id === ticketFor) : null;
  const focusNow = data ? (ticketJobNow || pickFocus(jobsNow, focusId)) : null;
  const focusLeg = focusNow ? suggestionLeg({ job: focusNow, jobs: jobsNow, yards: data?.yards || [], settings: data?.settings || {} }) : null;
  const focusLegKey = focusLeg ? `${focusNow.id}|${focusLeg.origin.lat.toFixed(4)},${focusLeg.origin.lng.toFixed(4)}|${focusLeg.destination ? `${focusLeg.destination.lat.toFixed(4)},${focusLeg.destination.lng.toFixed(4)}` : ""}` : "";
  // Ask for real road / live traffic times once per stop leg, in the background. The offline estimate shows right away.
  useEffect(() => {
    if (!focusLegKey || !focusLeg || !navigator.onLine || liveRequested.current.has(focusLegKey)) return undefined;
    liveRequested.current.add(focusLegKey);
    let alive = true;
    api("/api/routing/dump-times", { method: "POST", body: { origin: focusLeg.origin, ...(focusLeg.destination ? { destination: focusLeg.destination } : {}) } })
      .then((r) => { if (alive && r && (r.source === "osrm" || r.source === "google_traffic") && r.legs) setLiveLegsByKey((m) => ({ ...m, [focusLegKey]: { source: r.source, legs: r.legs } })); })
      .catch(() => { /* offline estimate stays */ });
    return () => { alive = false; };
  }, [focusLegKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const focusLiveLegs = focusLegKey ? liveLegsByKey[focusLegKey] || null : null;

  if (!data) return <div className="boot">{error || "Loading your route…"}</div>;
  const tz = data.company?.tz;
  const today = data.today;
  const shownDay = pickedDay || data.today;
  const notToday = shownDay !== data.today;
  const stale = dayMissing || data.date !== shownDay; // showing a day whose stops aren't loaded (yet)
  const jobs = stale ? [] : data.jobs || [];
  const requirePhotos = data.settings?.requirePhotos !== false;
  const attachments = stale ? [] : data.attachments || [];
  const filesFor = (jobId) => attachments.filter((f) => f.jobId === jobId);
  const locked = !!data.pretripLock?.locked && !queuedPretrip; // today's DVIR lock applies on every day shown
  const needsPretrip = (data.pretrip?.trucks || []).some((t) => t.status === "missing");
  const clearedFor = (job) => !job.truckId || data.pretrip?.trucks?.find((t) => t.truckId === job.truckId)?.status === "done";
  const ticketJob = ticketFor ? jobs.find((j) => j.id === ticketFor) : null;
  const dumpFocus = !ticketJob ? jobs.find((j) => dumpStage[j.id] && j.status !== "done" && TICKET_TYPES.has(j.jobType) && (!focusId || focusId === j.id)) : null;
  const focus = locked ? null : ticketJob || dumpFocus || pickFocus(jobs, focusId);
  const upcoming = locked ? [] : jobs.filter((j) => j.status !== "done" && j.id !== focus?.id);
  const doneToday = jobs.filter((j) => j.status === "done");
  const stopNo = (job) => jobs.findIndex((j) => j.id === job.id) + 1;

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

  // ----- the steps -----
  function canState(job) {
    const live = (data.dumpsters || []).filter((c) => !c.retired);
    // dumpsterNumber is the full can being picked up. emptyDumpsterNumber is the empty can left on site.
    // Do not swap those just because the assigned can is still marked in the yard.
    const base = {
      full: job.dumpsterNumber || "",
      empty: job.emptyDumpsterNumber || "",
      editing: false,
      facilityId: job.facilityId || ((data.facilities || []).length === 1 ? data.facilities[0].id : ""),
    };
    const merged = { ...base, ...(cans[job.id] || {}) };
    // The painted number as typed ("2108") resolves to the fleet number ("21-08") for the button label.
    merged.fullNumber = live.find((c) => norm(c.number) === norm(merged.full))?.number || "";
    merged.emptyNumber = live.find((c) => norm(c.number) === norm(merged.empty))?.number || "";
    return merged;
  }
  const setCan = (job, change) => persistCans((cur) => {
    const { fullNumber, emptyNumber, ...now } = canState(job); // derived, not stored
    return { ...cur, [job.id]: { ...now, ...change } };
  });

  function startDriving(job) {
    if (job.status !== "scheduled") return;
    jobError(job.id, "");
    write(`/api/jobs/${job.id}`, "PATCH", { status: "en_route" }, patchJob(job.id, { status: "en_route" }))
      .catch((e) => jobError(job.id, e.message));
  }

  function arrived(job) {
    if (requirePhotos) openCamera({ kind: "proof", jobId: job.id }); // first, while the tap still counts as a user gesture
    if (job.arrivedAt) return;
    write(`/api/jobs/${job.id}`, "PATCH", { arrived: true }, patchJob(job.id, { status: "en_route", arrivedAt: new Date().toISOString() }))
      .catch((e) => jobError(job.id, e.message));
  }

  async function finish(job, { readyToFinish = false } = {}) {
    const c = canState(job);
    const live = (data.dumpsters || []).filter((x) => !x.retired);
    const full = live.find((x) => norm(x.number) === norm(c.full));
    const empty = live.find((x) => norm(x.number) === norm(c.empty));
    const localProof = proofs[job.id] || null;
    const effectiveProof = proofFor(job, proofs, attachments);
    if (requirePhotos && !effectiveProof) return jobError(job.id, "Take a proof photo before completing this stop.");
    if (!full) return jobError(job.id, c.full ? `No can numbered ${c.full}.` : "Enter the can number.");
    if (job.jobType === "swap") {
      if (!empty) return jobError(job.id, c.empty ? `No can numbered ${c.empty}.` : "Enter the empty can you're leaving.");
      if (empty.id === full.id) return jobError(job.id, "The empty can has to be a different number than the full one.");
    }
    const chosenFacility = c.facilityId || job.facilityId || "";
    // Dump site is chosen on the dump step, after site work. Completion still needs one.
    if (NEEDS_DUMP_SITE.has(job.jobType) && !chosenFacility && (readyToFinish || !TICKET_TYPES.has(job.jobType))) return jobError(job.id, "Pick the dump site for this load.");
    const materialId = materialFor(job);
    if (MATERIAL_TYPES.has(job.jobType) && !materialId) return jobError(job.id, "Pick the material being hauled away.");
    jobError(job.id, "");

    // Dump-involved stops stay open through the dump: first save the customer-site proof photo, cans, facility,
    // and material on the server (so switching to Maps or reloading never restarts the stop), then open the
    // dump ticket / "where next?" flow. Completion only happens after "Is this job complete?".
    if (TICKET_TYPES.has(job.jobType) && !readyToFinish && !legs[job.id] && !hasTicket(job, attachments)) {
      const needsSiteSave = !!localProof
        || !job.arrivedAt
        || norm(job.dumpsterNumber) !== norm(full.number)
        || (job.jobType === "swap" && norm(job.emptyDumpsterNumber) !== norm(empty.number))
        || (MATERIAL_TYPES.has(job.jobType) && job.materialId !== materialId)
        || (chosenFacility && job.facilityId !== chosenFacility);
      if (needsSiteSave) {
        const siteBody = {
          status: "en_route",
          arrived: true,
          dumpsterNumber: full.number,
          ...(job.jobType === "swap" ? { emptyDumpsterNumber: empty.number } : {}),
          ...(MATERIAL_TYPES.has(job.jobType) && materialId ? { materialId } : {}),
          ...(chosenFacility ? { facilityId: chosenFacility } : {}),
          ...(localProof ? { proof: localProof } : {}),
        };
        setBusy("Saving stop…");
        try {
          await write(`/api/jobs/${job.id}`, "PATCH", siteBody, (cur) => ({
            ...cur,
            jobs: cur.jobs.map((j) => (j.id === job.id ? {
              ...j, status: "en_route", arrivedAt: j.arrivedAt || new Date().toISOString(),
              dumpsterNumber: full.number,
              emptyDumpsterNumber: job.jobType === "swap" ? empty.number : j.emptyDumpsterNumber,
              facilityId: chosenFacility || j.facilityId,
              ...(MATERIAL_TYPES.has(job.jobType) && materialId ? { materialId, materialName: (cur.materials || []).find((m) => m.id === materialId)?.name || "" } : {}),
            } : j)),
            attachments: localProof
              ? [...(cur.attachments || []), { id: `local-proof-${job.id}`, kind: "photo", jobId: job.id, caption: "Proof photo", photoLabel: "after", url: localProof.file, takenAt: localProof.takenAt, gpsLat: localProof.lat, gpsLng: localProof.lng, pending: true }]
              : cur.attachments,
          }));
          if (localProof) {
            setProofs((p) => { const next = { ...p }; delete next[job.id]; return next; });
            saveProofDraft(job.id, null).catch(() => {});
          }
        } catch (err) {
          jobError(job.id, err.message || "Couldn't save this stop. Try again.");
          return;
        } finally {
          setBusy("");
        }
      }
      if (!dumpStage[job.id]) {
        saveDumpStage(job.id, true);
        setFocusId(job.id);
        setTicketFor(job.id);
        setTicketDraft(null);
        setFlash(null);
        return;
      }
      setWhereNext(job.id);
      return;
    }

    const body = { status: "done", dumpsterNumber: full.number, ...(localProof ? { proof: localProof } : {}) };
    // Drop-off GPS fallback: if this stop has no map pin and the proof photo has no GPS, grab the phone's location.
    const proofHasGps = effectiveProof?.lat != null && effectiveProof?.lng != null;
    if (["dropoff", "swap", "pickup_return"].includes(job.jobType) && (job.lat == null || job.lng == null) && !proofHasGps) {
      const here = await dropOffCoords();
      if (here) { body.dropLat = here.lat; body.dropLng = here.lng; }
    }
    if (MATERIAL_TYPES.has(job.jobType) && materialId) body.materialId = materialId;
    if (job.jobType === "swap") body.emptyDumpsterNumber = empty.number;
    if (NEEDS_DUMP_SITE.has(job.jobType) && chosenFacility) body.facilityId = chosenFacility;
    openConfirm(job, { body, full: full.number, empty: empty?.number || "", materialId });
  }

  // From the active-leg banner or the "where next?" sheet: validate the same way as Finish, then confirm.
  async function requestFinishFromBanner(job) {
    if (job.jobType === "hourly") return finishHourly(job);
    setWhereNext(null);
    saveDumpStage(job.id, true);
    return finish(job, { readyToFinish: true });
  }

  async function completeConfirmed(job) {
    const pending = pendingBody.current[job.id];
    if (!pending) return;
    const { body, full, empty, materialId } = pending;
    setConfirmJob(null);
    setBusy("Finishing…");
    jobError(job.id, "");
    const leg = legs[job.id];
    try {
      const result = await write(`/api/jobs/${job.id}`, "PATCH", body, patchJob(job.id, { status: "done", pendingDone: true, ...(MATERIAL_TYPES.has(job.jobType) && materialId ? { materialId, materialName: (data.materials || []).find((m) => m.id === materialId)?.name || "" } : {}), dumpsterNumber: full, emptyDumpsterNumber: empty || job.emptyDumpsterNumber, issue: null }));
      setProofs((p) => { const next = { ...p }; delete next[job.id]; return next; });
      saveProofDraft(job.id, null).catch(() => {});
      persistCans((cur) => { const next = { ...cur }; delete next[job.id]; return next; });
      saveDumpStage(job.id, false);
      setMaterial(job.id, "");
      const text = result?.queued ? "Saved on this phone. It syncs when the signal comes back." : doneMessage({ ...job, dumpsterNumber: full }, result?.effect);
      delete pendingBody.current[job.id];
      saveLeg(job.id, null);
      afterDone(job, text);
      if (leg?.choice === "next" && leg.nextJobId && jobs.some((j) => j.id === leg.nextJobId && j.status !== "done")) {
        setTicketFor(null);
        setFocusId(leg.nextJobId);
        window.scrollTo({ top: 0, behavior: "smooth" });
      }
    } catch (err) {
      jobError(job.id, err.message || "Couldn't finish this stop. Try again.");
    } finally {
      setBusy("");
    }
  }

  function afterDone(job, text) {
    const word = jobWord(job.jobType);
    const title = `${word[0].toUpperCase()}${word.slice(1)} done`;
    setFocusId(null);
    if (TICKET_TYPES.has(job.jobType) && !hasTicket(job, data?.attachments || [])) {
      // Last step for swaps and pickups: the dump ticket. "Add later" never blocks.
      setTicketFor(job.id);
      setTicketDraft(null);
      showFlash({ jobId: job.id, title, text, ticket: true }, 4000);
    } else {
      showFlash({ jobId: job.id, title, text });
    }
  }

  async function hourly(job, action) {
    jobError(job.id, "");
    const at = new Date().toISOString();
    const status = { start: "running", resume: "running", pause: "paused", stop: "stopped" }[action];
    try {
      await write(`/api/jobs/${job.id}/timer`, "POST", { action, at }, patchJob(job.id, { timerStatus: status, openStartedAt: status === "running" ? at : null, status: job.status === "scheduled" ? "en_route" : job.status }));
    } catch (err) {
      jobError(job.id, err.message);
    }
  }

  function finishHourly(job) {
    setConfirmJob({ jobId: job.id, hourly: true });
  }

  async function completeHourlyConfirmed(job) {
    setConfirmJob(null);
    setBusy("Finishing…");
    jobError(job.id, "");
    try {
      const result = await write(`/api/jobs/${job.id}`, "PATCH", { status: "done" }, patchJob(job.id, { status: "done", timerStatus: "stopped", pendingDone: true, issue: null }));
      afterDone(job, result?.queued ? "Saved on this phone. It syncs when the signal comes back." : `${job.billableLabel || "Time"} recorded.`);
    } catch (err) {
      jobError(job.id, err.message);
    } finally {
      setBusy("");
    }
  }

  async function saveTicket(job) {
    const d = ticketDraft;
    if (!d?.file) return jobError(job.id, "Take the ticket photo first.");
    const f = d.fields || {};
    const netLb = netLbFromEntry(f.netValue, f.netUnit);
    if (netLb == null) return jobError(job.id, "Enter the net weight from the ticket (e.g. 3.45 tons, or 6900 lbs).");
    const ticketMaterial = materialFor(job);
    if (MATERIAL_TYPES.has(job.jobType) && !ticketMaterial) return jobError(job.id, "Pick the material being hauled away.");
    if (Number.isNaN(netLb)) return jobError(job.id, "Enter the net weight as a number, like 3.45 tons or 6900 lbs.");
    const clientId = d.clientId || newId();
    setTicketDraft({ ...d, clientId });
    // Saved in pounds (tons × 2000), the same way every ticket is stored.
    const body = {
      kind: "weight_ticket", jobId: job.id, file: d.file, clientId, takenAt: d.takenAt,
      ticketNumber: f.ticketNumber || "", facilityId: f.facilityId || cans[job.id]?.facilityId || job.facilityId || null,
      netLb, ticketFee: f.ticketFee || "",
      ...(MATERIAL_TYPES.has(job.jobType) && ticketMaterial ? { materialId: ticketMaterial } : {}),
    };
    setBusy("Saving ticket…");
    jobError(job.id, "");
    try {
      const result = await write("/api/attachments", "POST", body, (cur) => ({
        ...cur,
        attachments: [...(cur.attachments || []), { id: clientId, kind: "weight_ticket", jobId: job.id, ticketNumber: body.ticketNumber, netTons: tonsFromLb(netLb), url: d.file, pending: true }],
      }));
      setTicketDraft(null);
      setTicketFor(null);
      showFlash({ jobId: job.id, title: "Ticket saved", text: `${tonsText(tonsFromLb(netLb))} net${result?.queued ? " · syncs when the signal comes back" : ""}` });
      if (TICKET_TYPES.has(job.jobType)) { setFlash(null); setFocusId(job.id); setWhereNext(job.id); }
    } catch (err) {
      jobError(job.id, err.message);
    } finally {
      setBusy("");
    }
  }

  function ticketLater() {
    const job = (ticketFor ? jobs.find((j) => j.id === ticketFor) : null) || focus;
    setTicketDraft(null);
    setTicketFor(null);
    setFlash(null);
    if (job && TICKET_TYPES.has(job.jobType)) { saveDumpStage(job.id, true); setFocusId(job.id); setWhereNext(job.id); }
  }

  async function submitIssue(job) {
    const d = issueDraft;
    if (!d.reason) return jobError(job.id, "Pick what went wrong.");
    if (d.reason === "other" && !d.note.trim()) return jobError(job.id, "Add a short note for \"Other\".");
    const clientId = d.clientId || newId();
    setIssueDraft({ ...d, clientId });
    const reasonLabel = ISSUE_CHOICES.find((r) => r.id === d.reason)?.label || "Couldn't complete";
    setBusy("Sending…");
    jobError(job.id, "");
    try {
      const result = await write(`/api/jobs/${job.id}/issue`, "POST", { reason: d.reason, note: d.note.trim(), photo: d.photo, clientId },
        patchJob(job.id, { issue: { reason: d.reason, reasonLabel, note: d.note.trim(), at: new Date().toISOString(), by: user.name, pending: true } }));
      setSheet(null);
      setIssueDraft({ reason: "", note: "", photo: null });
      setFocusId(null);
      const next = nextAfter(jobs, job.id);
      showFlash({ jobId: job.id, title: "Flagged for the office", text: `${reasonLabel}${result?.queued ? " · syncs when the signal comes back" : ""}. The load stays on your list${next ? `; next up: ${next.customerName}` : ""}.`, flagged: true }, 2600);
    } catch (err) {
      jobError(job.id, err.message);
    } finally {
      setBusy("");
    }
  }

  async function saveExtra(job) {
    const d = extraDraft;
    if (!d?.file) return;
    const clientId = d.clientId || newId();
    setExtraDraft({ ...d, clientId });
    setBusy("Saving photo…");
    try {
      const result = await write("/api/attachments", "POST", { kind: "photo", jobId: job.id, dumpsterId: job.dumpsterId || null, file: d.file, photoLabel: d.label, caption: d.caption, takenAt: d.takenAt, lat: d.lat, lng: d.lng, clientId },
        (cur) => ({ ...cur, attachments: [...(cur.attachments || []), { id: clientId, kind: "photo", jobId: job.id, photoLabel: d.label, caption: d.caption, url: d.file, pending: true }] }));
      setExtraDraft(null);
      setSyncNote(result?.queued ? "Photo saved on this phone. It syncs when the signal comes back." : "Photo saved.");
    } catch (err) {
      jobError(job.id, err.message);
    } finally {
      setBusy("");
    }
  }

  const sheetJob = sheet ? jobs.find((j) => j.id === sheet.jobId) : null;

  return (
    <div className={`driver-app driver-v2${sun ? " sun" : ""}`}>
      <header className="topbar">
        <div className="brand"><img src="/brand/hiap-logo.png" alt="Haul It All Pros" width="104" height="36" /><span>{user.name}</span></div>
        <button className="btn tiny secondary sun-toggle" type="button" aria-pressed={sun} onClick={() => setSun((v) => !v)} style={{ marginLeft: "auto" }}>{sun ? "Normal" : "☀ Sun"}</button>
        {onSwitchView ? <button className="btn tiny view-switch" type="button" onClick={onSwitchView}>Dispatch</button> : null}
        <button className="btn tiny secondary" type="button" onClick={onLogout}>Sign out</button>
      </header>
      <main className={`page${focus ? " has-action-bar" : ""}`}>
        <div className={offline || pending ? "offline-bar offline" : "offline-bar"}>
          <span>{offline ? "Offline · keep working" : "Online"}{pending ? ` · ${pending} waiting to sync` : ""}</span>
          {pending && !offline ? <button className="btn tiny" type="button" onClick={sync}>Sync now</button> : null}
        </div>
        <WeatherStrip fallback={weatherFallback(data, jobs)} />
        {syncNote ? (
          <div className="driver-note" role="status" aria-live="polite">
            <span>{syncNote}</span>
            <button type="button" className="btn tiny secondary" onClick={() => setSyncNote("")} aria-label="Dismiss">OK</button>
          </div>
        ) : null}
        <DayPicker shown={shownDay} today={data.today} tz={tz} onPick={(day) => pickDay(day, data.today)} />
        {notToday ? (
          <div className={`day-banner${shownDay < data.today ? " past" : " future"}`} role="status">
            <span><strong>Viewing {formatDay(shownDay, tz)} ({dayWord(shownDay, data.today).toLowerCase()}), not today.</strong> Stops below are for that day.</span>
            <button type="button" className="btn day-today" onClick={() => pickDay("", data.today)}>Today</button>
          </div>
        ) : null}
        {dayMissing ? <p className="banner" role="status">You're offline and {formatDay(shownDay, tz)} isn't saved on this phone. It will load when the signal comes back.</p> : null}
        {!isStandalone() && !hintHidden ? (
          <p className="install-hint">
            <span>Add to Home Screen so stops save offline.</span>
            <button type="button" className="btn tiny secondary" onClick={() => { setHintHidden(true); try { localStorage.setItem("hiap-install-hint", "off"); } catch { /* private mode */ } }}>Hide</button>
          </p>
        ) : null}
        {locked ? <LockedLoads count={data.lockedJobs || 0} lock={data.pretripLock} needsPretrip={needsPretrip} queuedOos={queuedOos} onStart={() => { setShowPretrip(true); document.getElementById("pretrip-area")?.scrollIntoView({ behavior: "smooth" }); }} /> : null}
        <div id="pretrip-area" />
        {(data.pretrip?.trucks || []).map((truck) => (
          (!locked || showPretrip || truck.status === "failed" || truck.status === "done")
            ? <Pretrip key={truck.truckId} truck={truck} checklist={data.checklist} review={(data.dvirReview || {})[truck.truckId] || []} defects={(data.openDefects || []).filter((d) => d.truckId === truck.truckId)} driverName={data.driver?.name || user.name} date={data.pretripLock?.date || data.today} tz={tz} onSubmit={(body, meta) => submitDvir(truck, body, meta)} />
            : null
        ))}
        {!data.pretrip?.trucks?.length ? <p className="banner">No truck is on your route yet. The office assigns one, then today's pre-trip is required before you roll.</p> : null}

        {flash && !flash.ticket ? (
          <section className={`done-flash${flash.flagged ? " flagged" : ""}`} role="status" aria-live="assertive">
            <div className="done-check" aria-hidden="true">{flash.flagged ? "⚑" : "✓"}</div>
            <h2>{flash.title}</h2>
            <p>{flash.text}</p>
            {focus ? <p className="muted">Next stop: <strong>{focus.customerName}</strong></p> : <p className="muted">That's the last stop for {notToday ? "this day" : "today"}.</p>}
          </section>
        ) : null}

        {focus && !(flash && !flash.ticket) ? (
          (ticketJob && ticketJob.id === focus.id) || (dumpStage[focus.id] && TICKET_TYPES.has(focus.jobType) && focus.status !== "done" && !hasTicket(focus, attachments)) ? (
            <TicketCard job={focus} flash={flash?.jobId === focus.id ? flash : null} draft={ticketDraft?.jobId === focus.id ? ticketDraft : null}
              setDraft={setTicketDraft} facilities={data.facilities || []} error={jobErrors[focus.id]} busy={busy}
              materials={data.materials || []} material={materialFor(focus)} onMaterial={(id) => setMaterial(focus.id, id)}
              data={data} chosenFacilityId={canState(focus).facilityId} onPickFacility={(fid) => setCan(focus, { facilityId: fid })}
              estTons={estWeights[focus.id] ?? null} onEstTons={(t) => setEstWeights((w) => ({ ...w, [focus.id]: t }))} liveLegs={focusLiveLegs} />
          ) : (
            <NextStop
              job={focus} index={stopNo(focus)} total={jobs.length} tz={tz} data={data}
              onFixCan={() => setFixing(focus)} material={materialFor(focus)} onMaterial={(id) => setMaterial(focus.id, id)} requirePhotos={requirePhotos} cleared={clearedFor(focus)} step={stepFor(focus, { proof: proofFor(focus, proofs, attachments), requirePhotos })} proof={proofFor(focus, proofs, attachments)}
              cans={canState(focus)} setCan={(change) => setCan(focus, change)}
              estTons={estWeights[focus.id] ?? null} onEstTons={(t) => setEstWeights((w) => ({ ...w, [focus.id]: t }))} liveLegs={focusLiveLegs}
              onNavigate={() => startDriving(focus)} onRetake={() => openCamera({ kind: "proof", jobId: focus.id })}
              error={jobErrors[focus.id]}
              leg={legs[focus.id] || null} onAtDump={() => setWhereNext(focus.id)} onReadyToFinish={() => requestFinishFromBanner(focus)}
              onTicket={() => { setTicketFor(focus.id); setTicketDraft(null); setFlash(null); }} hasTicket={hasTicket(focus, attachments)} dumpReady={!!dumpStage[focus.id]}
            />
          )
        ) : null}

        {!locked && jobs.filter((j) => j.status !== "done").length > 1 ? (
          <div className="order-bar"><button type="button" className="btn secondary" onClick={() => setOrdering(true)}>Stop order · Suggest order</button></div>
        ) : null}
        {ordering ? (
          <StopOrder stops={jobs.filter((j) => j.status !== "done")} date={shownDay} write={write} tz={tz}
            onSaved={(msg) => setSyncNote(msg)} onClose={() => setOrdering(false)} />
        ) : null}

        {!locked && jobs.some((j) => j.status !== "done") ? (
          <section className="stop-list" aria-label={notToday ? "Stops this day" : "Today's stops"}>
            <h3>{notToday ? "Stops this day" : "Today's stops"}</h3>
            {jobs.filter((j) => j.status !== "done").map((job) => (
              <button key={job.id} type="button" className={`stop-row${job.issue ? " flagged" : ""}${focus?.id === job.id ? " current" : ""}`} onClick={() => { setFocusId(job.id); setTicketFor(null); setFlash(null); window.scrollTo({ top: 0, behavior: "smooth" }); }}>
                <span className="stop-row-no">{stopNo(job)}</span>
                <span className="stop-row-main">
                  <strong>{job.customerName}</strong>
                  <span>{jobLabel(job.jobType)}{job.repeatLabel ? ` · ${job.repeatLabel}` : ""}{job.dumpsterNumber ? ` · Can ${job.dumpsterNumber}` : ""}{job.jobType === "swap" && job.emptyDumpsterNumber ? ` · empty ${job.emptyDumpsterNumber}` : ""}{job.siteLabel ? ` · ${job.siteLabel}` : ""}</span>
                  {job.issue ? <span className="flag-chip">⚑ {job.issue.reasonLabel}</span> : null}
                </span>
                <span className={`chip ${job.status}`}>{focus?.id === job.id ? "current" : job.status === "en_route" ? "en route" : job.status}</span>
              </button>
            ))}
          </section>
        ) : null}

        {!locked && doneToday.length ? (
          <DoneToday jobs={doneToday} attachments={attachments} stopNo={stopNo} label={notToday ? "Done this day" : "Done today"}
            onFixCan={(job) => setFixing(job)} tz={tz} onAddTicket={(job) => { setTicketFor(job.id); setTicketDraft(null); setFlash(null); window.scrollTo({ top: 0, behavior: "smooth" }); }} />
        ) : null}

        {!stale && !jobs.length && !locked && !(data.pretripLock?.locked && queuedPretrip) ? <p className="banner">{notToday ? `No stops on ${formatDay(shownDay, tz)}.` : "No stops on this day."}</p> : null}
        {!locked && jobs.length && !focus && !flash ? <p className="banner all-done">All of {notToday ? "this day's" : "today's"} stops are done. Nice work.</p> : null}
        {data.pretripLock?.locked && queuedPretrip ? <p className="banner">Pre-trip saved on this phone and waiting to sync. Your loads will show once it syncs.</p> : null}
      </main>

      {focus && !(flash && !flash.ticket) ? (
        <ActionBar
          job={focus} busy={busy} error={jobErrors[focus.id]}
          mode={((ticketJob && ticketJob.id === focus.id) || (dumpStage[focus.id] && TICKET_TYPES.has(focus.jobType) && focus.status !== "done" && !hasTicket(focus, attachments))) ? (ticketDraft?.jobId === focus.id ? "ticket_save" : "ticket_photo") : stepFor(focus, { proof: proofFor(focus, proofs, attachments), requirePhotos })}
          cleared={clearedFor(focus)} cans={canState(focus)}
          onStart={() => startDriving(focus)} onArrived={() => arrived(focus)} onPhoto={() => openCamera({ kind: "proof", jobId: focus.id })}
          onFinish={() => finish(focus)} onDifferent={() => setCan(focus, { editing: true, full: focus.jobType === "swap" ? canState(focus).full : "" })}
          onHourly={(action) => hourly(focus, action)} onFinishHourly={() => finishHourly(focus)}
          onTicketPhoto={() => openCamera({ kind: "ticket", jobId: focus.id })} onTicketSave={() => saveTicket(focus)} onTicketLater={ticketLater}
          onIssue={() => { setIssueDraft({ reason: "", note: "", photo: null }); jobError(focus.id, ""); setSheet({ type: "issue", jobId: focus.id }); }}
          onMore={() => setSheet({ type: "more", jobId: focus.id })}
        />
      ) : null}

      <input ref={camRef} className="cam-input" type="file" accept="image/*" capture="environment" onChange={onCameraFile} aria-hidden="true" tabIndex={-1} />
      <input ref={libRef} className="cam-input" type="file" accept="image/*" onChange={onCameraFile} aria-hidden="true" tabIndex={-1} />

      {whereNext && jobs.find((j) => j.id === whereNext) ? (
        <WhereNextSheet
          job={jobs.find((j) => j.id === whereNext)} data={data} jobs={jobs} leg={legs[whereNext] || null}
          onPick={(choice) => { saveLeg(whereNext, choice); const j = jobs.find((x) => x.id === whereNext); setWhereNext(null); if (j) requestFinishFromBanner(j); }}
          onComplete={() => { const j = jobs.find((x) => x.id === whereNext); setWhereNext(null); if (j) requestFinishFromBanner(j); }}
          onClose={() => setWhereNext(null)}
        />
      ) : null}
      {confirmJob && jobs.find((j) => j.id === confirmJob.jobId) ? (
        <ConfirmCompleteSheet
          job={jobs.find((j) => j.id === confirmJob.jobId)} hourly={confirmJob.hourly} cans={canState(jobs.find((j) => j.id === confirmJob.jobId))} busy={busy}
          onYes={() => { const j = jobs.find((x) => x.id === confirmJob.jobId); if (confirmJob.hourly) completeHourlyConfirmed(j); else completeConfirmed(j); }}
          onNo={() => setConfirmJob(null)}
        />
      ) : null}
      {sheet?.type === "issue" && sheetJob ? (
        <IssueSheet job={sheetJob} draft={issueDraft} setDraft={setIssueDraft} busy={busy} error={jobErrors[sheetJob.id]}
          onPhoto={() => openCamera({ kind: "issue", jobId: sheetJob.id })}
          onSubmit={() => submitIssue(sheetJob)} onCancelLoad={() => { setSheet(null); setCanceling(sheetJob); }} onClose={() => setSheet(null)} />
      ) : null}
      {sheet?.type === "more" && sheetJob ? (
        <MoreSheet job={sheetJob} data={data} files={filesFor(sheetJob.id)} cleared={clearedFor(sheetJob)} busy={busy} error={jobErrors[sheetJob.id]}
          extra={extraDraft?.jobId === sheetJob.id ? extraDraft : null} setExtra={setExtraDraft}
          onPhoto={() => openCamera({ kind: "extra", jobId: sheetJob.id }, { library: true })} onSaveExtra={() => saveExtra(sheetJob)} onFixCan={() => { setSheet(null); setFixing(sheetJob); }}
          onSaveNote={(driverNotes) => write(`/api/jobs/${sheetJob.id}`, "PATCH", { driverNotes }, patchJob(sheetJob.id, { driverNotes })).then((r) => setSyncNote(r?.queued ? "Note saved on this phone." : "Note saved.")).catch((e) => jobError(sheetJob.id, e.message))}
          onLocate={setLocating} onTicket={() => { setSheet(null); setTicketFor(sheetJob.id); setTicketDraft(null); }}
          onCancelLoad={() => { setSheet(null); setCanceling(sheetJob); }} onClose={() => setSheet(null)} />
      ) : null}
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
      {fixing ? (
        <CanFix
          job={(data.jobs || []).find((j) => j.id === fixing.id) || fixing}
          data={data}
          onClose={() => setFixing(null)}
          onSave={async (body) => {
            const job = fixing;
            const result = await write(`/api/jobs/${job.id}/correct-can`, "POST", { ...body, clientId: `fix-${job.id}-${Date.now()}` }, (cur) => ({
              ...cur,
              jobs: (cur.jobs || []).map((j) => (j.id === job.id ? {
                ...j,
                ...(body.slot === "empty" ? { emptyDumpsterId: body.dumpsterId, emptyDumpsterNumber: body.dumpsterNumber } : { dumpsterId: body.dumpsterId, dumpsterNumber: body.dumpsterNumber }),
                canChanges: [...(j.canChanges || []), { slot: body.slot, oldNumber: (body.slot === "empty" ? j.emptyDumpsterNumber : j.dumpsterNumber) || "(none)", newNumber: body.dumpsterNumber, by: user.name, role: "driver", at: new Date().toISOString(), pending: true }],
              } : j)),
              dumpsters: cur.dumpsters,
            }));
            setCans((cur) => { const next = { ...cur }; delete next[job.id]; return next; });
            setSyncNote(result?.queued ? "Can change saved on this phone. It syncs when the signal comes back." : `Can changed to ${body.dumpsterNumber}.${result?.warning ? ` ${result.warning}` : ""} The office can see the change.`);
          }}
        />
      ) : null}
      {canceling ? (
        <CancelDialog
          job={canceling}
          onClose={() => setCanceling(null)}
          onDone={async (result) => {
            setCanceling(null);
            setFocusId(null);
            setData((cur) => (cur ? { ...cur, jobs: cur.jobs.filter((j) => j.id !== canceling.id) } : cur));
            if (result?.queued) setSyncNote("Cancel saved on this phone. It will sync when the signal comes back.");
            else if (result?.warning) setSyncNote(result.warning);
          }}
        />
      ) : null}
    </div>
  );
}

function pruneEmpty(obj = {}) {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== "" && v != null));
}

// ----- Next stop: one big card -----
function NextStop({ job, index, total, tz, data, cleared, step, proof, cans, setCan, estTons, onEstTons, liveLegs = null, onNavigate, onRetake, error, requirePhotos = true, onFixCan, material, onMaterial, leg = null, onAtDump, onReadyToFinish, onTicket, hasTicket: ticketSaved = false, dumpReady = false }) {
  const swap = job.jobType === "swap";
  const confirmRef = useRef(null);
  // Once the proof photo is in, bring the can check up above the big button.
  useEffect(() => {
    if (step === "confirm") confirmRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [step, job.id]);
  const live = (data.dumpsters || []).filter((c) => !c.retired);
  const facility = (data.facilities || []).find((f) => f.id === job.facilityId);
  const returnYard = job.effectiveReturnYardName && (data.yards || []).length > 1 ? (data.yards || []).find((y) => y.name === job.effectiveReturnYardName) : null;
  const truckStatus = data.pretrip?.trucks?.find((t) => t.truckId === job.truckId)?.status || "missing";
  return (
    <article className={`next-stop ${job.jobType}${job.issue ? " flagged" : ""}`} aria-label="Next stop" data-q={job.customerName}>
      <div className="next-top">
        <span className="next-kicker">{job.status === "en_route" || job.arrivedAt ? "Current stop" : "Next stop"} · {index} of {total}</span>
        <span className={`chip ${job.jobType}`}>{jobLabel(job.jobType)}</span>
      </div>
      <h2 className="next-name">{job.customerName}</h2>
      <SiteTag job={job} className="next-site" />
      <p className="next-addr">{job.address}</p>
      <PlacementView job={job} compact />
      {cleared && TICKET_TYPES.has(job.jobType) && job.status !== "done" && dumpReady ? (
        leg ? (
          <div className="leg-banner" role="status">
            <div className="leg-text"><strong>{legBannerText(leg)}</strong>{leg.address ? <span className="muted">{leg.name ? `${leg.name} · ` : ""}{leg.address}</span> : null}</div>
            <div className="leg-actions">
              <NavigateButton label="Navigate again" address={leg.address} lat={leg.lat} lng={leg.lng} />
              <button type="button" className="btn green leg-finish" onClick={onReadyToFinish}>Is this job complete?</button>
              <button type="button" className="btn secondary tiny" onClick={onAtDump}>Change</button>
            </div>
          </div>
        ) : (
          <div className="at-dump-row">
            <button type="button" className="btn secondary block" onClick={onAtDump}>Where next?</button>
            <span className="chip">Ticket saved ✓</span>
          </div>
        )
      ) : null}
      {job.issue ? (
        <p className="flag-banner" role="status"><strong>⚑ Flagged for the office: {job.issue.reasonLabel}</strong>{job.issue.note ? ` — ${job.issue.note}` : ""}{job.issue.pending ? " · waiting to sync" : ""}. You can still finish it.</p>
      ) : null}
      {job.jobType !== "hourly" ? (
        <div className="next-cans">
          {swap ? (
            <>
              <div><span className="k">Full can picked up</span><strong>{cans.fullNumber ? `Can ${cans.fullNumber}` : "Can to confirm"}</strong></div>
              <div><span className="k">Empty can left</span><strong>{cans.emptyNumber ? `Can ${cans.emptyNumber}` : "Can to confirm"}</strong></div>
            </>
          ) : (
            <div><span className="k">{job.jobType === "dropoff" ? "Drop" : "Pick up"}</span><strong>{job.dumpsterNumber ? `Can ${job.dumpsterNumber}` : "Can to confirm"}</strong></div>
          )}
          {job.sizeLabel ? <div><span className="k">Size</span><strong>{job.sizeLabel}</strong></div> : null}
        </div>
      ) : null}
      {job.notes ? <p className="next-notes"><span className="k">Office notes</span>{job.notes}</p> : null}
      {job.siteAccessNotes ? <p className="next-notes"><span className="k">Site access</span>{job.siteAccessNotes}</p> : null}
      {job.jobType === "dropoff" ? <p className="next-notes"><span className="k">Contract</span>{job.contractSigned ? "Signed" : "Not signed"}</p> : null}
      {job.contractWarning ? <p className="contract-warn" role="status">{job.contractWarning}. You can still run the job.</p> : null}
      {step !== "start" ? <div className="next-nav"><NavigateButton label="Navigate again" address={job.address} lat={job.lat} lng={job.lng} className="nav-big" onGo={onNavigate} /></div> : null}
      {facility && TICKET_TYPES.has(job.jobType) ? <p className="muted next-dump">Dump after site work: <strong>{facility.name}</strong>{returnYard ? <> · back to <strong>{returnYard.name}</strong></> : null}</p> : null}

      {!cleared ? <p className="error" role="alert">Pre-trip status for {job.truckName || "this truck"}: {pretripLabel(truckStatus)}. You can't start or finish this stop yet.</p> : null}

      {job.jobType === "hourly" ? <HourlyClock job={job} /> : null}

      {cleared && step !== "start" && job.jobType !== "hourly" ? (
        <ol className="step-track" aria-label="Steps">
          <li className={step === "arrive" ? "on" : "ok"}>Arrived</li>
          <li className={step === "photo" || step === "arrive" ? (step === "photo" ? "on" : "") : "ok"}>{requirePhotos || proof ? "Proof photo" : "Photo (optional)"}</li>
          <li className={step === "confirm" ? "on" : ""}>{swap ? "Both cans" : "Confirm can"}</li>
          {TICKET_TYPES.has(job.jobType) ? <li>Dump ticket</li> : null}
        </ol>
      ) : null}

      {job.jobType === "swap" ? <p className="muted can-fix-line">Full can {cans.fullNumber || job.dumpsterNumber || "to confirm"} picked up · empty can {cans.emptyNumber || job.emptyDumpsterNumber || "to confirm"} left</p> : null}
      {(job.canChanges || []).length ? <p className="muted can-change-note">{canChangeText(job.canChanges[job.canChanges.length - 1], tz)}</p> : null}
      {!proof && !requirePhotos && job.arrivedAt && step === "confirm" ? (
        <p className="stop-directions"><button type="button" className="btn secondary tiny" onClick={onRetake}>Add photo (optional)</button></p>
      ) : null}
      {proof ? (
        <div className="proof-row" ref={confirmRef}>
          <img src={proof.file} alt="Proof photo" />
          <div>
            <strong>Proof photo ✓</strong>
            <div className="muted">{formatStamp(proof.takenAt, tz)}{proof.lat != null ? ` · ${proof.lat.toFixed(5)}, ${proof.lng.toFixed(5)}` : " · GPS off"}</div>
            <button type="button" className="btn tiny secondary" onClick={onRetake}>Retake</button>
          </div>
        </div>
      ) : null}

      {(step === "confirm" || step === "photo" || job.arrivedAt) && job.jobType !== "hourly" ? (
        <div className="can-confirm">
          {swap ? (
            <>
              <CanPick label="Full can picked up" value={cans.full} cans={live} onChange={(full) => setCan({ full })} />
              <CanPick label="Empty can left on site" value={cans.empty} cans={live} onChange={(empty) => setCan({ empty })} />
            </>
          ) : cans.editing || !cans.full ? (
            <CanField label="Can number painted on the can" value={cans.full} onChange={(full) => setCan({ full, editing: true })} cans={live} autoFocus={cans.editing} />
          ) : (
            <p className="muted">Check the painted number matches <strong>{cans.full}</strong>, then finish the site work.</p>
          )}
          {MATERIAL_TYPES.has(job.jobType) ? <MaterialPick materials={data.materials || []} value={material} saved={job.materialId} onChange={onMaterial} /> : null}
        </div>
      ) : null}
      {error ? <p className="error job-error" role="alert">{error}</p> : null}
    </article>
  );
}

// Suggested dump facility when dispatch did not pre-select one. Works 100% offline from the loaded route payload.
function DumpSuggestCard({ job, data, material = "", estTons = null, onEstTons, liveLegs = null, selectedFacilityId = "", onSelect }) {
  const [compareOpen, setCompareOpen] = useState(false);
  const suggestion = suggestDump({
    job: { ...job, facilityId: null },
    jobs: data.jobs || [],
    facilities: data.facilities || [],
    yards: data.yards || [],
    settings: data.settings || {},
    materialId: material,
    estTons,
    tonnageAverages: data.tonnageAverages || {},
    liveLegs,
  });
  if (!suggestion) return null;
  const { mode, best, options, savingsText, fallbackNote, legLabel } = suggestion;
  const matName = (data.materials || []).find((m) => m.id === (material || job.materialId))?.name || "";
  const isChosen = selectedFacilityId === best.facility.id;
  return (
    <section className="dump-suggest" aria-label="Suggested dump">
      <div className="dump-suggest-head">
        <span className="dump-suggest-kicker">{mode === "cost" ? "Suggested dump (cheapest)" : "Suggested dump (closest)"}</span>
        <span className={`drive-source ${suggestion.driveSource}`} title={suggestion.driveSource === "google_traffic" ? "Drive times with live traffic from Google Maps" : suggestion.driveSource === "osrm" ? "Drive times on real roads" : "Straight-line estimate; no signal for road routing"}>{DRIVE_SOURCE_LABEL[suggestion.driveSource] || "Offline est."}</span>
        {matName ? <span className="chip">{matName}</span> : null}
      </div>
      {mode === "cost" ? (
        <div className="dump-weight-row" role="group" aria-label="Estimated load weight">
          <span className="dump-weight-label">Est. weight ({suggestion.estTons}t):</span>
          <div className="dump-weight-pills">
            {WEIGHT_CHOICES.map((w) => {
              const active = Math.abs(suggestion.estTons - w) < 0.01;
              return (
                <button key={w} type="button" className={active ? "weight-pill on" : "weight-pill"} aria-pressed={active} onClick={() => onEstTons?.(w)}>
                  {w}t
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
      <div className="dump-best">
        <strong className="dump-best-name">{best.facility.name}</strong>
        <div className="muted dump-best-addr">{best.facility.address}</div>
        {mode === "cost" ? (
          <div className="dump-cost-line">
            <strong>Est. {fmtDollars(best.totalCost)} total</strong>{" "}
            <span>({fmtDollars(best.dumpFee)} dump @ {fmtRate(best.ratePerTon)}/t + {fmtDollars(best.driveCost)} drive · {best.roundedMinutes} min, {best.roadMiles} mi {legLabel})</span>
          </div>
        ) : (
          <div className="dump-cost-line">
            <strong>~{best.roundedMinutes} min {legLabel}</strong> ({best.roadMiles} mi)
          </div>
        )}
        {savingsText ? <p className="dump-savings">{savingsText}</p> : null}
        {fallbackNote ? <p className="muted dump-fallback-note">{fallbackNote}</p> : null}
      </div>
      <div className="dump-suggest-actions">
        <button type="button" className={isChosen ? "btn tiny green" : "btn tiny"} onClick={() => onSelect?.(best.facility.id)}>
          {isChosen ? "Selected ✓" : "Use this dump"}
        </button>
        <a className="btn secondary tiny" href={navUrl("apple", { address: best.facility.address, lat: best.facility.lat, lng: best.facility.lng })} target="_blank" rel="noreferrer">
          Navigate to dump
        </a>
      </div>
      {options.length > 1 ? (
        <div className="dump-compare">
          <button type="button" className="dump-compare-toggle" aria-expanded={compareOpen} onClick={() => setCompareOpen((o) => !o)}>
            {compareOpen ? "Hide comparison" : `Compare all facilities (${options.length})`}
          </button>
          {compareOpen ? (
            <ul className="dump-compare-list">
              {options.map((opt, idx) => {
                const picked = selectedFacilityId === opt.facility.id;
                return (
                  <li key={opt.facility.id} className={idx === 0 ? "is-best" : ""}>
                    <div className="dump-compare-info">
                      <strong>{opt.facility.name}</strong>
                      {opt.priced ? (
                        <span className="muted">
                          Est. {fmtDollars(opt.totalCost)} · {fmtDollars(opt.dumpFee)} dump ({fmtRate(opt.ratePerTon)}/t) + {fmtDollars(opt.driveCost)} drive ({opt.roundedMinutes} min, {opt.roadMiles} mi)
                        </span>
                      ) : (
                        <span className="muted">~{opt.roundedMinutes} min ({opt.roadMiles} mi) · rate not set</span>
                      )}
                    </div>
                    <button type="button" className={picked ? "btn tiny green" : "btn secondary tiny"} onClick={() => onSelect?.(opt.facility.id)}>
                      {picked ? "Selected ✓" : "Pick"}
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

// A preselected can as a big button; "Different can" switches to typing.
function CanPick({ label, value, cans, onChange }) {
  const [typing, setTyping] = useState(!value);
  return (
    <div className="can-pick">
      <span className="k">{label}</span>
      {typing ? (
        <CanField label="" value={value} onChange={onChange} cans={cans} autoFocus={false} />
      ) : (
        <div className="can-pick-row">
          <span className="can-chosen">Can {value} ✓</span>
          <button type="button" className="btn secondary" onClick={() => setTyping(true)}>Different can</button>
        </div>
      )}
    </div>
  );
}

function HourlyClock({ job }) {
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
  return (
    <div className={`hourly-clock ${job.timerStatus}`}>
      <strong>{label}</strong>
      <span>{decimal} hrs · {job.timerStatus === "running" ? "timer running" : job.timerStatus === "paused" ? "paused" : job.timerStatus === "stopped" ? "stopped" : "not started"}</span>
      {job.hourlyRate ? <span className="muted">Rate on file ${job.hourlyRate}/hr. Shown for reference, not a bill.</span> : null}
    </div>
  );
}

// ----- the one big button, in thumb reach -----
function ActionBar({ requirePhotos = true, job, mode, cleared, cans, busy, error, onStart, onArrived, onPhoto, onFinish, onDifferent, onHourly, onFinishHourly, onTicketPhoto, onTicketSave, onTicketLater, onIssue, onMore }) {
  const label = mainLabel(job, mode, { full: cans.fullNumber || cans.full, empty: cans.emptyNumber || cans.empty, editing: cans.editing, requirePhotos });
  const ticket = mode === "ticket_photo" || mode === "ticket_save";
  let main = null;
  let side = null;
  const big = (text, sub, onClick, extraClass = "") => (
    <button type="button" className={`btn main-action ${extraClass}`} disabled={!!busy || !cleared} onClick={onClick}>
      <span className="main-title">{busy || text}</span>{sub && !busy ? <span className="main-sub">{sub}</span> : null}
    </button>
  );
  if (!cleared) main = big("Pre-trip needed", "finish today's DVIR first", () => {});
  else if (mode === "ticket_photo") { main = big("Take ticket photo", "dump ticket · tons", onTicketPhoto); side = <button type="button" className="btn secondary side-action" onClick={onTicketLater}>Add later</button>; }
  else if (mode === "ticket_save") { main = big("Save ticket", "check the tons first", onTicketSave, "green"); side = <button type="button" className="btn secondary side-action" disabled={!!busy} onClick={onTicketLater}>Add later</button>; }
  else if (mode === "start") {
    const href = (job.address || job.lat != null) ? navUrl(preferredProvider(), { address: job.address, lat: job.lat, lng: job.lng }) : "";
    main = href ? (
      <a className="btn main-action" href={href} target="_blank" rel="noopener noreferrer" onClick={onStart}>
        <span className="main-title">{busy || label.title}</span>{label.sub && !busy ? <span className="main-sub">{label.sub}</span> : null}
      </a>
    ) : big(label.title, label.sub, onStart);
  }
  else if (mode === "arrive") main = big(label.title, label.sub, onArrived);
  else if (mode === "photo") main = big(label.title, label.sub, onPhoto);
  else if (mode === "confirm") {
    main = big(label.title, label.sub, onFinish, "green");
    if (job.jobType !== "swap" && cans.full && !cans.editing) side = <button type="button" className="btn secondary side-action" onClick={onDifferent}>Different can</button>;
  } else if (mode === "hourly_idle") main = big(label.title, label.sub, () => onHourly("start"));
  else if (mode === "hourly_running") { main = big(label.title, label.sub, () => onHourly("stop")); side = <button type="button" className="btn secondary side-action" onClick={() => onHourly("pause")}>Pause</button>; }
  else if (mode === "hourly_paused") { main = big(label.title, label.sub, () => onHourly("resume")); side = <button type="button" className="btn secondary side-action" onClick={() => onHourly("stop")}>Stop</button>; }
  else if (mode === "hourly_stopped") main = big(label.title, label.sub, onFinishHourly, "green");
  return (
    <div className="action-bar" role="region" aria-label="Stop actions">
      {error ? <p className="error action-error" role="alert">{error}</p> : null}
      <div className="action-main-row">{main}{side}</div>
      {!ticket ? (
        <div className="action-row">
          {cleared ? <button type="button" className="btn secondary issue-btn" onClick={onIssue}>Couldn't complete</button> : null}
          <button type="button" className="btn secondary more-btn-big" onClick={onMore}>More</button>
        </div>
      ) : null}
    </div>
  );
}

// ----- dump ticket: last step of swaps and pickups -----
function TicketCard({ job, flash, draft, setDraft, facilities, error, busy, materials = [], material = "", onMaterial, data, chosenFacilityId = "", onPickFacility, estTons = null, onEstTons, liveLegs = null }) {
  const f = draft?.fields || {};
  const set = (key) => (e) => setDraft((d) => ({ ...d, fields: { ...(d?.fields || {}), [key]: e.target.value } }));
  const facilityId = f.facilityId ?? chosenFacilityId ?? job.facilityId ?? "";
  const suggestion = data ? suggestDump({ job: { ...job, facilityId: null }, jobs: data.jobs || [], facilities, yards: data.yards || [], settings: data.settings || {}, materialId: material, estTons, tonnageAverages: data.tonnageAverages || {}, liveLegs }) : null;
  return (
    <article className="next-stop ticket-card" aria-label="Dump ticket" data-q={job.customerName}>
      {flash ? (
        <div className="done-inline" role="status"><span className="done-check" aria-hidden="true">✓</span><div><strong>{flash.title}</strong><div>{flash.text}</div></div></div>
      ) : null}
      <div className="next-top"><span className="next-kicker">Dump step · ticket</span><span className={`chip ${job.jobType}`}>{jobLabel(job.jobType)}</span></div>
      <h2 className="next-name">{job.customerName}</h2>
      <SiteTag job={job} className="next-site" />
      {!draft && facilityId && job.status !== "done" ? (() => {
        const fac = facilities.find((x) => x.id === facilityId);
        return fac?.address ? <div className="next-nav"><NavigateButton label={`Navigate to ${fac.name}`} address={fac.address} lat={fac.lat} lng={fac.lng} className="nav-big" /></div> : null;
      })() : null}
      {!draft ? (
        <>
          <p className="muted">Snap the scale ticket. The app reads the tons; you check them and save. No ticket yet? Tap <strong>Add later</strong>; the stop shows "ticket missing" until it's added.</p>
          {data ? (
            <DumpSuggestCard
              job={job} data={data} material={material} estTons={estTons} onEstTons={onEstTons} liveLegs={liveLegs}
              selectedFacilityId={chosenFacilityId || job.facilityId} onSelect={(fid) => onPickFacility?.(fid)}
            />
          ) : null}
        </>
      ) : (
        <div className="ticket-form">
          <img className="ticket-thumb" src={draft.file} alt="Ticket photo" />
          {draft.reading ? <p className="muted">{draft.reading}</p> : null}
          <NetWeightField big id="driver-net" value={f.netValue ?? ""} unit={f.netUnit || "ton"}
            onChange={({ value, unit }) => setDraft((d) => ({ ...d, fields: { ...(d?.fields || {}), netValue: value, netUnit: unit } }))} />
          {suggestion && !facilityId ? (
            <div className="ticket-suggest-bar" role="region" aria-label="Suggested dump">
              <div>
                <strong>Suggested: {suggestion.best.facility.name}</strong>
                <div className="muted">
                  {suggestion.mode === "cost"
                    ? `Est. ${fmtDollars(suggestion.best.totalCost)} total (${fmtDollars(suggestion.best.dumpFee)} dump + ${fmtDollars(suggestion.best.driveCost)} drive · ${suggestion.best.roundedMinutes} min)`
                    : `Closest · ~${suggestion.best.roundedMinutes} min ${suggestion.legLabel}`}
                </div>
              </div>
              <button type="button" className="btn tiny" onClick={() => {
                setDraft((d) => ({ ...d, fields: { ...(d?.fields || {}), facilityId: suggestion.best.facility.id } }));
                onPickFacility?.(suggestion.best.facility.id);
              }}>Use this dump</button>
            </div>
          ) : null}
          <label className="field"><span>Dump site</span>
            <select value={facilityId} onChange={set("facilityId")}>
              <option value="">Pick the dump site</option>
              {facilities.map((x) => {
                const isBest = suggestion?.best?.facility?.id === x.id;
                const tag = isBest ? (suggestion.mode === "cost" ? ` (Suggested · ~${fmtDollars(suggestion.best.totalCost)})` : " (Closest)") : "";
                return <option key={x.id} value={x.id}>{x.name}{tag}</option>;
              })}
            </select>
          </label>
          {MATERIAL_TYPES.has(job.jobType) ? <MaterialPick materials={materials} value={material} saved={job.materialId} onChange={onMaterial} /> : null}
          <div className="two-col">
            <label className="field"><span>Ticket #</span><input value={f.ticketNumber ?? ""} onChange={set("ticketNumber")} /></label>
            <label className="field"><span>Fee printed</span><input inputMode="decimal" value={f.ticketFee ?? ""} onChange={set("ticketFee")} /></label>
          </div>
        </div>
      )}
      {busy ? <p className="muted">{busy}</p> : null}
      {error ? <p className="error job-error" role="alert">{error}</p> : null}
    </article>
  );
}

function DoneToday({ jobs, attachments, stopNo, onAddTicket, label = "Done today", onFixCan, tz }) {
  const [open, setOpen] = useState(false);
  const missing = jobs.filter((j) => ticketMissing(j, attachments));
  return (
    <section className="done-today">
      <button type="button" className="done-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <strong>{label} · {jobs.length}</strong>
        <span>{missing.length ? `${missing.length} ticket${missing.length === 1 ? "" : "s"} missing · ` : ""}{open ? "Hide" : "Show"}</span>
      </button>
      {open || missing.length ? (
        <div className="list">
          {(open ? jobs : missing).map((job) => (
            <div key={job.id} className="done-row">
              <span className="stop-row-no">✓</span>
              <span className="stop-row-main">
                <strong>{stopNo(job)}. {job.customerName}</strong>
                <span>{jobLabel(job.jobType)}{job.dumpsterNumber ? ` · Can ${job.dumpsterNumber}` : ""}{job.pendingDone ? " · waiting to sync" : ""}</span>
                {ticketMissing(job, attachments) ? <span className="flag-chip ticket">Ticket missing</span> : null}
              </span>
              {job.jobType !== "hourly" && onFixCan ? <button type="button" className="btn secondary tiny" onClick={() => onFixCan(job)}>Wrong dumpster? Change</button> : null}
              {ticketMissing(job, attachments) ? <button type="button" className="btn secondary add-ticket" onClick={() => onAddTicket(job)}>Add ticket</button> : null}
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}

// ----- "Couldn't complete": flag it for the office without canceling -----
function IssueSheet({ job, draft, setDraft, busy, error, onPhoto, onSubmit, onCancelLoad, onClose }) {
  return (
    <div className="sheet-back" onMouseDown={busy ? undefined : onClose}>
      <div className="sheet issue-sheet" role="dialog" aria-modal="true" aria-label="Couldn't complete" onMouseDown={(e) => e.stopPropagation()}>
        <div className="sheet-handle" aria-hidden="true" />
        <h2>Couldn't complete?</h2>
        <p className="muted">{job.customerName} · {jobLabel(job.jobType)}. The load stays on the board and the office is told. It is not canceled.</p>
        <div className="reason-grid" role="radiogroup" aria-label="What went wrong">
          {ISSUE_CHOICES.map((r) => (
            <button key={r.id} type="button" role="radio" aria-checked={draft.reason === r.id} className={`btn reason${draft.reason === r.id ? " on" : " secondary"}`} onClick={() => setDraft((d) => ({ ...d, reason: r.id }))}>{r.label}</button>
          ))}
        </div>
        <button type="button" className={`btn secondary block${draft.photo ? " proof-ok" : ""}`} onClick={onPhoto}>{draft.photo ? "Photo ✓ (retake)" : "Add a photo (optional)"}</button>
        {draft.photo ? <img className="issue-thumb" src={draft.photo.file} alt="Problem photo" /> : null}
        <label className="field"><span>Note {draft.reason === "other" ? "(needed for Other)" : "(optional)"}</span>
          <textarea value={draft.note} maxLength={500} onChange={(e) => setDraft((d) => ({ ...d, note: e.target.value }))} placeholder="Car parked in front of the can" />
        </label>
        {error ? <p className="error" role="alert">{error}</p> : null}
        <button type="button" className="btn block main-action danger-ish" disabled={!!busy || !draft.reason} onClick={onSubmit}><span className="main-title">{busy || "Flag for the office"}</span></button>
        <div className="row-actions sheet-foot">
          <button type="button" className="btn secondary" onClick={onClose} disabled={!!busy}>Back</button>
          <button type="button" className="btn secondary danger-text" onClick={onCancelLoad} disabled={!!busy}>Cancel the load instead</button>
        </div>
      </div>
    </div>
  );
}

// ----- More: notes, extra photos, can location, dump directions, cancel -----
function MoreSheet({ job, data, files, cleared, busy, error, extra, setExtra, onPhoto, onSaveExtra, onSaveNote, onLocate, onTicket, onFixCan, onCancelLoad, onClose }) {
  const facility = (data.facilities || []).find((f) => f.id === job.facilityId);
  const yard = job.effectiveReturnYardName ? (data.yards || []).find((y) => y.name === job.effectiveReturnYardName) : null;
  const can = (data.dumpsters || []).find((c) => c.id === job.dumpsterId);
  return (
    <div className="sheet-back" onMouseDown={onClose}>
      <div className="sheet more-sheet" role="dialog" aria-modal="true" aria-label="More for this stop" onMouseDown={(e) => e.stopPropagation()}>
        <div className="sheet-handle" aria-hidden="true" />
        <div className="sheet-head"><h2>{job.customerName}</h2><button type="button" className="btn secondary tiny" onClick={onClose}>Close</button></div>
        {job.customerPhone ? <a className="btn secondary block" href={`tel:${job.customerPhone}`}>Call {job.customerPhone}</a> : null}
        {job.jobType !== "hourly" && onFixCan ? <button type="button" className="btn secondary block" onClick={onFixCan}>Wrong dumpster? Change can</button> : null}
        {facility ? (
          <div className="more-row"><div><span className="k">Dump site</span><strong>{facility.name}</strong><div className="muted">{facility.address}{job.facilityPhone ? ` · ${job.facilityPhone}` : ""}</div></div><NavigateButton label="Directions" address={facility.address} lat={facility.lat} lng={facility.lng} /></div>
        ) : null}
        {yard ? (
          <div className="more-row"><div><span className="k">Bring the can back to</span><strong>{yard.name}</strong><div className="muted">{yard.address}</div></div><NavigateButton label="Directions" address={yard.address} lat={yard.lat} lng={yard.lng} /></div>
        ) : null}

        <h3>Photos</h3>
        <Gallery attachments={files} />
        {extra ? (
          <div className="extra-photo">
            <img src={extra.file} alt="New photo" />
            <div className="reason-grid">
              {PHOTO_LABELS.filter((l) => l.id).map((l) => (
                <button key={l.id} type="button" className={`btn tiny${extra.label === l.id ? "" : " secondary"}`} onClick={() => setExtra((d) => ({ ...d, label: l.id }))}>{l.label}</button>
              ))}
            </div>
            <label className="field"><span>Caption (optional)</span><input value={extra.caption} onChange={(e) => setExtra((d) => ({ ...d, caption: e.target.value }))} /></label>
            <div className="row-actions">
              <button type="button" className="btn green" disabled={!!busy} onClick={onSaveExtra}>{busy || "Save photo"}</button>
              <button type="button" className="btn secondary" disabled={!!busy} onClick={() => setExtra(null)}>Discard</button>
            </div>
          </div>
        ) : (
          cleared ? <button type="button" className="btn secondary block camera-btn" onClick={onPhoto}>Add photo</button> : null
        )}

        <Notes job={job} onSave={onSaveNote} />

        {cleared && TICKET_TYPES.has(job.jobType) ? <button type="button" className="btn secondary block" onClick={onTicket}>Add dump ticket</button> : null}
        {can ? <button type="button" className="btn secondary block" onClick={() => onLocate(can)}>Update location of can {can.number}</button> : null}
        <CanLocations cans={data.dumpsters || []} onUpdate={onLocate} />
        <Places facilities={data.facilities || []} yards={data.yards || []} />
        {error ? <p className="error" role="alert">{error}</p> : null}
        {cleared && job.status !== "done" ? <button className="btn secondary block driver-cancel danger-text" type="button" onClick={onCancelLoad}>Cancel load</button> : null}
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

const norm = (v) => String(v || "").toLowerCase().replace(/^#/, "").replace(/[\s-]/g, "");

function CanField({ label, value, onChange, cans, autoFocus }) {
  const q = norm(value);
  const matches = q ? cans.filter((c) => norm(c.number).includes(q)).slice(0, 6) : [];
  const exact = cans.find((c) => norm(c.number) === q);
  return (
    <div className="can-field">
      <label className="field"><span>{label}</span>
        <input className="search" autoFocus={autoFocus} value={value} onChange={(e) => onChange(e.target.value)} placeholder="21-07" autoCapitalize="characters" autoComplete="off" />
      </label>
      {!exact && matches.length ? (
        <div className="row-actions">{matches.map((c) => <button key={c.id} className="btn secondary tiny" type="button" onClick={() => onChange(c.number)}>{c.number} · {c.sizeLabel}</button>)}</div>
      ) : null}
      {q && !exact && !matches.length ? <p className="error">No can numbered {value}.</p> : null}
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

// Day switcher: ‹ prev · the date (tap to open the phone's calendar) · next › · Today.
function DayPicker({ shown, today, tz, onPick }) {
  const notToday = shown !== today;
  return (
    <div className={`day-picker${notToday ? " other-day" : ""}`} role="group" aria-label="Choose a day">
      <button type="button" className="day-arrow" aria-label="Previous day" onClick={() => onPick(addDays(shown, -1), today)}>‹</button>
      <div className="day-center">
        <label className="day-label">
          <span className="day-kicker">{dayWord(shown, today)}</span>
          <span className="driver-date">{formatLong(shown, tz)}</span>
          <span className="day-cal" aria-hidden="true">📅 Change day</span>
          <input className="day-input" type="date" value={shown} aria-label="Pick a day"
            onChange={(e) => e.target.value && onPick(e.target.value, today)} />
        </label>
      </div>
      <button type="button" className="day-arrow" aria-label="Next day" onClick={() => onPick(addDays(shown, 1), today)}>›</button>
    </div>
  );
}

// ----- after the dump: where next? -----
function WhereNextSheet({ job, data, jobs, leg, onPick, onComplete, onClose }) {
  // onComplete asks the one completion question after the driver has chosen where next.
  const choices = dumpNextChoices(job, jobs, data);
  const cans = job.jobType === "swap"
    ? `Full can ${job.dumpsterNumber || "—"} picked up · empty can ${job.emptyDumpsterNumber || "—"} left`
    : job.dumpsterNumber ? `Can ${job.dumpsterNumber}` : "";
  const open = job.status !== "done";
  return (
    <div className="sheet-back" onMouseDown={onClose}>
      <div className="sheet where-next-sheet" role="dialog" aria-modal="true" aria-label="At the dump — where next?" onMouseDown={(e) => e.stopPropagation()}>
        <div className="sheet-handle" aria-hidden="true" />
        <div className="sheet-head"><h2>At the dump — where next?</h2><button type="button" className="btn secondary tiny" onClick={onClose}>Close</button></div>
        <p className="wn-stop"><strong>{job.customerName}</strong> · <span className={`chip ${job.jobType}`}>{jobLabel(job.jobType)}</span>{cans ? <span>{cans}</span> : null}</p>
        <div className="wn-choices">
          {choices.map((c) => (
            <div key={c.id} className={`wn-choice${c.recommended ? " recommended" : ""}${leg?.choice === c.id ? " picked" : ""}`}>
              <div className="wn-choice-text">
                <span className="wn-title">{c.title}{c.recommended ? <span className="wn-rec">Recommended</span> : null}</span>
                <strong>{c.name}</strong>
                {c.detail && c.id === "next" ? <span className="muted">{c.detail}</span> : null}
                {c.address ? <span className="muted">{c.address}</span> : null}
              </div>
              <NavigateButton
                label="Navigate" className="wn-nav"
                address={c.address} lat={c.lat} lng={c.lng}
                onGo={() => { onPick({ choice: c.id, name: c.name, address: c.address, lat: c.lat, lng: c.lng, nextJobId: c.nextJobId || null, at: new Date().toISOString() }); onClose(); }}
              />
            </div>
          ))}
          {!choices.length ? <p className="muted">No destination on file. Head back when you're ready.</p> : null}
        </div>
        {open ? <button type="button" className="btn green block wn-complete" onClick={onComplete}>Continue</button> : null}
        <button type="button" className="btn secondary block" onClick={onClose}>Stay on this stop</button>
      </div>
    </div>
  );
}

// ----- per-stop completion confirmation -----
function ConfirmCompleteSheet({ job, hourly, cans, busy, onYes, onNo }) {
  const full = cans?.fullNumber || cans?.full || job.dumpsterNumber || "";
  const empty = cans?.emptyNumber || cans?.empty || job.emptyDumpsterNumber || "";
  return (
    <div className="sheet-back" onMouseDown={onNo}>
      <div className="sheet confirm-complete-sheet" role="dialog" aria-modal="true" aria-label="Is this job complete?" onMouseDown={(e) => e.stopPropagation()}>
        <div className="sheet-handle" aria-hidden="true" />
        <h2 className="cc-title">Is this job complete?</h2>
        <div className="cc-stop">
          <strong className="cc-name">{job.customerName}</strong>
          <span><span className={`chip ${job.jobType}`}>{jobLabel(job.jobType)}</span></span>
          <SiteTag job={job} />
          <span className="muted">{job.address}</span>
          {job.jobType === "swap" ? <span>Full can {full || "—"} picked up · empty can {empty || "—"} left</span>
            : job.jobType !== "hourly" ? <span>{full ? `Can ${full}` : "Can to confirm"}</span> : null}
        </div>
        <p className="cc-summary">{completionSummary(job, { full, empty })}</p>
        <button type="button" className="btn green block cc-yes" disabled={!!busy} onClick={onYes}>Yes, mark job complete</button>
        <button type="button" className="btn secondary block" onClick={onNo}>Not yet</button>
      </div>
    </div>
  );
}
