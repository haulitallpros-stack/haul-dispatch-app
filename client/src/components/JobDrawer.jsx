import { poText } from "../po.js";
import { useEffect, useRef, useState } from "react";
import { Modal } from "./CancelDelete.jsx";
import { api } from "../api.js";
import { sendOrQueue } from "../queue.js";
import { JOB_TYPES } from "../model.js";
import { useYard } from "../yard.jsx";
import { Drawer, Field } from "./Shell.jsx";
import { Gallery, Uploader } from "./Gallery.jsx";
import NavigateButton from "./NavigateButton.jsx";
import { CanceledBadge, LoadActions } from "./CancelDelete.jsx";
import { SiteDialog, SiteTag, activeSites } from "./Sites.jsx";
import { canChangeText } from "./CanFix.jsx";
import CustomerPick from "./CustomerPick.jsx";
import { RepeatBadge, RepeatScopeDialog } from "./RepeatBits.jsx";
import PlacementPicker from "./PlacementPicker.jsx";
import { clearPinIfAddressMoved, placementPayload } from "../placement.js";
import { PacketSheet } from "../pages/Contracts.jsx";

const REPEAT_CHOICES = [
  { id: "", label: "Does not repeat" },
  { id: "weekly", label: "Every week" },
  { id: "biweekly", label: "Every 2 weeks" },
  { id: "monthly", label: "Every month" },
];

// Fields kept in a draft. Photos are never part of this form, so nothing binary is stored.
const DRAFT_FIELDS = ["customerName", "customerPhone", "address", "jobType", "sizeId", "dumpsterId", "emptyDumpsterId", "facilityId", "returnYardId", "scheduledDate", "driverId", "truckId", "notes", "status", "customerId", "siteId", "poNumber", "materialId", "repeatFreq", "repeatEndDate"];
const pickFields = (f) => ({
  ...Object.fromEntries(DRAFT_FIELDS.filter((k) => f[k] !== undefined).map((k) => [k, f[k] ?? ""])),
  placementLat: f.placementLat ?? null,
  placementLng: f.placementLng ?? null,
  placementNote: f.placementNote ?? "",
});
const sameFields = (a, b) => JSON.stringify(pickFields(a)) === JSON.stringify(pickFields(b));
const draftKey = (userId, job) => `hiap-job-draft:${userId || "office"}:${job ? `edit:${job.id}` : "new"}`;
function readDraft(key) {
  try { const d = JSON.parse(localStorage.getItem(key) || "null"); return d && d.form && typeof d.form === "object" ? d : null; } catch { return null; }
}
function writeDraft(key, value) {
  try { if (value) localStorage.setItem(key, JSON.stringify(value)); else localStorage.removeItem(key); } catch { /* private mode or storage full */ }
}

const empty = (date) => ({
  customerName: "", customerPhone: "", address: "", jobType: "dropoff", sizeId: "", dumpsterId: "",
  facilityId: "", scheduledDate: date, driverId: "", truckId: "", notes: "", status: "scheduled", customerId: "", siteId: "", poNumber: "",
  repeatFreq: "", repeatEndDate: "",
  placementLat: null, placementLng: null, placementNote: "",
});

export default function JobDrawer({ job, defaultDate, onClose, prefill = null, onSaved = null }) {
  const { data, reload, notify } = useYard();
  // Draft: the unsaved form is kept on this device as it is typed, so closing the drawer never loses it.
  const baseline = useRef(job ? { ...job, repeatFreq: job.repeatFreq || "", repeatEndDate: job.seriesEndDate || "" } : empty(defaultDate)).current;
  const newJobId = useRef(job ? job.id : (globalThis.crypto?.randomUUID?.() || `job-${Date.now()}`)).current;
  const [draftUser, setDraftUser] = useState(null); // null until the signed-in user is known
  const [restored, setRestored] = useState(false);
  const [askDiscard, setAskDiscard] = useState(false);
  const [form, setForm] = useState(() => {
    const start = job ? { ...job, repeatFreq: job.repeatFreq || "", repeatEndDate: job.seriesEndDate || "" } : empty(defaultDate);
    if (!job && prefill) {
      for (const k of ["customerName", "customerPhone", "address", "notes", "scheduledDate", "sizeId"]) if (prefill[k]) start[k] = prefill[k];
      if (prefill.placementLat != null && prefill.placementLng != null) {
        start.placementLat = prefill.placementLat;
        start.placementLng = prefill.placementLng;
      }
      if (prefill.placementNote) start.placementNote = prefill.placementNote;
    }
    return start;
  });
  const [siteQuery, setSiteQuery] = useState("");
  const key = draftKey(draftUser, job);
  useEffect(() => {
    let alive = true;
    api("/api/auth/me").then((d) => { if (alive) setDraftUser(d.user?.id || "office"); }).catch(() => { if (alive) setDraftUser("office"); });
    return () => { alive = false; };
  }, []);
  const restoredFor = useRef(null);
  useEffect(() => {
    if (!draftUser || restoredFor.current === key) return;
    restoredFor.current = key;
    const d = readDraft(key);
    // An edit draft is only used if the job hasn't changed since the draft was written.
    if (d && (!job || d.jobUpdatedAt === job.updatedAt)) {
      const next = { ...baseline, ...pickFields(d.form) };
      if (!sameFields(next, baseline)) {
        // Don't overwrite anything typed in the moment before the draft was looked up.
        setForm((cur) => (sameFields(cur, baseline) ? next : cur));
        setRestored(true);
      }
    }
  }, [draftUser, key]);
  const dirty = !sameFields(form, baseline);
  useEffect(() => {
    if (!draftUser || restoredFor.current !== key) return;
    if (dirty) writeDraft(key, { form: pickFields(form), jobUpdatedAt: job?.updatedAt || null, savedAt: new Date().toISOString() });
    else writeDraft(key, null);
  }, [form, dirty, draftUser, key]);
  function clearDraft() {
    writeDraft(key, null);
    setForm({ ...baseline });
    setRestored(false);
  }
  // Backdrop tap: close and keep the draft (it comes back when the form is reopened).
  function closeKeepDraft() {
    onClose();
  }
  // Close button: a new job with something typed in asks first. Editing keeps the edits as a draft.
  function closePressed() {
    if (!job && dirty) setAskDiscard(true);
    else onClose();
  }
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== "Escape" || siteDialog) return;
      if (askDiscard) { setAskDiscard(false); return; }
      closeKeepDraft();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [files, setFiles] = useState([]);
  const [siteDialog, setSiteDialog] = useState(false);
  const [localSites, setLocalSites] = useState([]); // sites added offline, not on the server yet
  const [askScope, setAskScope] = useState(false);
  const pendingSave = useRef(null);
  const [lookupNonce, setLookupNonce] = useState(0);
  const [pinClearedNotice, setPinClearedNotice] = useState("");
  const pinAddress = useRef(form.address);
  const siteKey = useRef(`${form.customerId || ""}|${form.siteId || ""}`);
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  function settlePin(nextAddress = form.address) {
    setForm((f) => {
      const next = clearPinIfAddressMoved(pinAddress.current, nextAddress, f);
      if (next.cleared) {
        pinAddress.current = nextAddress;
        setPinClearedNotice("The placement pin was cleared because the address changed. The note is still here.");
        return { ...f, address: nextAddress, placementLat: null, placementLng: null, placementNote: next.placementNote };
      }
      return f;
    });
  }
  useEffect(() => {
    const nextKey = `${form.customerId || ""}|${form.siteId || ""}`;
    if (siteKey.current === nextKey) return;
    siteKey.current = nextKey;
    settlePin(form.address);
  }, [form.customerId, form.siteId, form.address]);

  useEffect(() => {
    if (!job) return;
    api(`/api/attachments?jobId=${job.id}`).then((d) => setFiles(d.attachments)).catch(() => {});
  }, [job]);

  const customer = (data.customers || []).find((c) => c.id === form.customerId);
  const customerSites = [...(customer?.sites || []), ...localSites.filter((x) => x.customerId === form.customerId && !(customer?.sites || []).some((y) => y.id === x.id))];
  const pickable = customerSites.filter((x) => x.status !== "closed" || x.id === form.siteId);
  const chosenSite = customerSites.find((x) => x.id === form.siteId);

  // Picking a site fills the address and the PO #. The PO # can still be changed for this one load.
  function applySite(site, owner) {
    setForm((f) => ({
      ...f,
      customerId: owner?.id || f.customerId,
      customerName: owner?.name || f.customerName,
      customerPhone: owner?.phone || owner?.mobile || f.customerPhone,
      siteId: site.id,
      address: site.address,
      poNumber: site.poNumber || "",
    }));
  }
  function pickCustomer(id) {
    const picked = (data.customers || []).find((item) => item.id === id);
    setForm((f) => ({
      ...f,
      customerId: id,
      customerName: picked?.name || f.customerName,
      customerPhone: picked?.phone || picked?.mobile || f.customerPhone,
      siteId: "",
      poNumber: "",
    }));
    // Only one active site: use it without asking.
    const live = activeSites(picked);
    if (picked && live.length === 1) applySite(live[0], picked);
  }

  const sizes = data.sizes.filter((s) => s.active || s.id === form.sizeId);
  const cans = data.dumpsters.filter((c) => !c.retired && (!form.sizeId || c.sizeId === form.sizeId));
  const dumping = ["pickup", "swap", "junk", "pickup_return", "straight_pickup"].includes(form.jobType);
  const yardList = (data.yards || []).filter((y) => y.active || y.id === form.returnYardId);
  const yardBound = form.jobType === "swap" || form.jobType === "straight_pickup";
  const truck = data.trucks.find((t) => t.id === form.truckId);
  const fallbackYard = (truck?.yardId && yardList.find((y) => y.id === truck.yardId)) || yardList.find((y) => y.isDefault);

  function jobBody(scope) {
    return {
      ...form,
      customerId: form.customerId || null,
      siteId: form.siteId || null,
      poNumber: form.poNumber || "",
      sizeId: form.jobType === "junk" ? null : form.sizeId,
      dumpsterId: form.dumpsterId || null,
      emptyDumpsterId: form.jobType === "swap" ? form.emptyDumpsterId || null : null,
      facilityId: dumping ? form.facilityId || null : null,
      returnYardId: yardBound ? form.returnYardId || null : null,
      driverId: form.driverId || null,
      truckId: form.truckId || null,
      repeatFreq: form.repeatFreq || "none",
      repeatEndDate: form.repeatEndDate || "",
      ...(job ? {} : { id: newJobId }),
      ...(scope ? { repeatScope: scope } : {}),
    };
  }

  async function persist(scope) {
    setBusy(true);
    setError("");
    try {
      const settled = clearPinIfAddressMoved(pinAddress.current, form.address, form);
      if (settled.cleared) {
        pinAddress.current = form.address;
        setPinClearedNotice("The placement pin was cleared because the address changed. The note is still here.");
        setForm((f) => ({ ...f, placementLat: null, placementLng: null, placementNote: settled.placementNote }));
      }
      const placed = settled.cleared ? { ...form, placementLat: null, placementLng: null, placementNote: settled.placementNote } : form;
      const body = {
        ...jobBody(scope),
        ...placed,
        customerId: placed.customerId || null,
        siteId: placed.siteId || null,
        poNumber: placed.poNumber || "",
        sizeId: placed.jobType === "junk" ? null : placed.sizeId,
        dumpsterId: placed.dumpsterId || null,
        emptyDumpsterId: placed.jobType === "swap" ? placed.emptyDumpsterId || null : null,
        facilityId: dumping ? placed.facilityId || null : null,
        returnYardId: yardBound ? placed.returnYardId || null : null,
        driverId: placed.driverId || null,
        truckId: placed.truckId || null,
        ...placementPayload(placed),
        repeatFreq: placed.repeatFreq || form.repeatFreq || "none",
        repeatEndDate: placed.repeatEndDate || form.repeatEndDate || "",
        ...(job ? {} : { id: newJobId }),
        ...(scope ? { repeatScope: scope } : {}),
      };
      const result = job
        ? await sendOrQueue(`/api/jobs/${job.id}`, "PATCH", body)
        : await sendOrQueue("/api/jobs", "POST", body);
      if (result.queued) notify("Saved on this device. It will sync when you're back online.");
      if (result.effect) notify(result.effect);
      if (result.warning) notify(result.warning);
      writeDraft(key, null); // saved: the draft is no longer needed
      if (onSaved && !result?.queued) onSaved(result);
      await reload().catch(() => {});
      onClose();
    } catch (err) {
      if (err.data?.needsRepeatScope) {
        pendingSave.current = true;
        setAskScope(true);
        setBusy(false);
        return;
      }
      // Show it next to the Save button and as a toast, so it is seen even when the drawer is scrolled.
      setError(err.message);
      notify(err.message);
    } finally {
      setBusy(false);
    }
  }

  function seriesFieldsChanged() {
    const keys = ["customerName", "customerPhone", "address", "jobType", "sizeId", "scheduledDate", "notes", "customerId", "siteId", "poNumber", "returnYardId", "repeatFreq", "repeatEndDate", "placementLat", "placementLng", "placementNote"];
    return keys.some((k) => String(form[k] ?? "") !== String(baseline[k] ?? ""));
  }

  async function save(event) {
    event.preventDefault();
    const needsAsk = job?.seriesId && job.status !== "done" && !job.effectApplied && seriesFieldsChanged();
    if (needsAsk) {
      pendingSave.current = true;
      setAskScope(true);
      return;
    }
    await persist(job?.seriesId ? "this" : undefined);
  }

  return (
    <Drawer title={job ? job.customerName : "New job"} onClose={closePressed} onBackdrop={closeKeepDraft}>
      {job && (job.siteLabel || job.poNumber) ? <p className="drawer-site"><SiteTag job={job} /></p> : null}
      {job?.seriesId ? <p className="drawer-site"><RepeatBadge job={job} />{job.seriesEndDate ? <span className="muted"> · ends {job.seriesEndDate}</span> : null}</p> : null}
      {job?.canChanges?.length ? (
        <div className="can-change-admin">
          <span className="flag-chip can-changed">Can changed</span>
          {job.canChanges.map((ch) => (
            <p key={ch.id || ch.at} className="can-change-note">
              {canChangeText(ch, data.company?.tz)}
              {ch.jobStatus === "done" ? (ch.effectsMoved ? " · can locations updated" : " · after this stop was finished") : ""}
              {ch.note ? <span className="muted"> {ch.note}</span> : null}
            </p>
          ))}
        </div>
      ) : null}
      {restored ? (
        <p className="draft-note" role="status">Draft restored · <button type="button" className="link-btn" onClick={clearDraft}>Clear</button></p>
      ) : dirty ? (
        <p className="draft-note muted" role="status">Draft saved on this device{job ? " · unsaved edits" : ""}</p>
      ) : null}
      {job && dirty ? <p className="draft-note muted">Closing keeps these edits as a draft. <button type="button" className="link-btn" onClick={() => setAskDiscard(true)}>Discard edits</button></p> : null}
      <form onSubmit={save}>
        {error ? <p className="error">{error}</p> : null}
        <Field label="Customer">
          <CustomerPick customers={data.customers || []} form={form} setForm={setForm} onPick={pickCustomer} />
        </Field>
        {form.customerId ? (
          <Field label="Job site" hint={pickable.length > 1 ? "This customer has more than one site. Pick the one this load is for." : ""}>
            <div className="site-picker">
              {pickable.map((site) => (
                <button type="button" key={site.id} className="site-opt" aria-pressed={form.siteId === site.id} onClick={() => applySite(site, customer)}>
                  <strong>{site.label || site.address}</strong>
                  <span>{site.address}</span>
                  {site.poNumber ? <span className="po-chip">{poText(site.poNumber)}</span> : null}
                  {site.status === "closed" ? <span className="chip">Closed</span> : null}
                </button>
              ))}
              {form.siteId ? <button type="button" className="site-opt other" onClick={() => setForm((f) => ({ ...f, siteId: "" }))}>Use a different address</button> : null}
              <button type="button" className="site-opt add" onClick={() => setSiteDialog(true)}>+ New site</button>
            </div>
          </Field>
        ) : null}
        <Field label="PO #" hint={chosenSite ? (form.poNumber === (chosenSite.poNumber || "") ? "From the job site." : `Overridden for this load. The site's PO is ${chosenSite.poNumber || "blank"}.`) : "Optional. Shows on the board, driver stop and reports."}>
          <input className="po-input" value={form.poNumber || ""} onChange={set("poNumber")} maxLength={60} placeholder="Optional" autoCapitalize="characters" />
        </Field>
        <Field label="Or search sites"><input value={siteQuery} onChange={(e) => setSiteQuery(e.target.value)} placeholder="Previous address or can on site" /></Field>
        {siteQuery ? (
          <div className="stack">
            {(data.customers || []).flatMap((c) => c.sites.map((s) => ({ ...s, customer: c }))).filter((s) => `${s.address} ${s.customer.name}`.toLowerCase().includes(siteQuery.toLowerCase())).slice(0, 6).map((s) => (
              <button type="button" className="btn secondary" key={s.id} onClick={() => applySite(s, s.customer)}>{s.customer.name} · {s.label ? `${s.label} · ` : ""}{s.address}{s.poNumber ? ` · ${poText(s.poNumber)}` : ""}</button>
            ))}
            {data.dumpsters.filter((c) => c.status === "on_site" && `${c.number} ${c.address} ${c.customerName}`.toLowerCase().includes(siteQuery.toLowerCase())).slice(0, 6).map((c) => (
              <button type="button" className="btn secondary" key={c.id} onClick={() => {
                const owner = (data.customers || []).find((x) => x.id === c.customerId || x.sites.some((st) => st.id === c.siteId));
                const site = owner?.sites.find((st) => st.id === c.siteId);
                setForm((f) => ({ ...f, jobType: "swap", address: c.address, customerName: c.customerName || f.customerName, dumpsterId: c.id, sizeId: c.sizeId }));
                if (site) applySite(site, owner);
              }}>Can {c.number} on site · start a swap</button>
            ))}
          </div>
        ) : null}
        <Field label="Name on the stop"><input value={form.customerName} onChange={set("customerName")} required /></Field>
        <Field label="Phone"><input value={form.customerPhone || ""} onChange={set("customerPhone")} /></Field>
        <Field label="Address"><input value={form.address} onChange={set("address")} onBlur={() => { settlePin(form.address); setLookupNonce((n) => n + 1); }} required /></Field>
        {job?.siteId && job.siteStatus === "closed" ? <p className="muted">This site is closed. The load keeps it for history.</p> : null}
        {job && form.address ? <div className="nav-row" style={{ marginTop: -6, marginBottom: 14 }}><NavigateButton address={form.address} lat={form.address === job.address ? job.lat : null} lng={form.address === job.address ? job.lng : null} label="Navigate to stop" /></div> : null}
        <PlacementPicker
          address={form.address}
          placementLat={form.placementLat}
          placementLng={form.placementLng}
          placementNote={form.placementNote}
          knownLat={job && form.address === job.address ? job.lat : null}
          knownLng={job && form.address === job.address ? job.lng : null}
          lookupNonce={lookupNonce}
          pinClearedNotice={pinClearedNotice}
          onChange={(next) => {
            if (next.placementLat != null && next.placementLng != null) pinAddress.current = form.address;
            setForm((f) => ({ ...f, ...next }));
          }}
        />
        <Field label="Job type"><div className="seg big">{JOB_TYPES.map((t) => <button type="button" key={t.id} aria-pressed={form.jobType === t.id} onClick={() => setForm((f) => ({ ...f, jobType: t.id }))}>{t.label}</button>)}</div></Field>
        {form.jobType !== "junk" ? (
          <Field label="Size"><div className="seg">{sizes.map((s) => <button type="button" key={s.id} aria-pressed={form.sizeId === s.id} onClick={() => setForm((f) => ({ ...f, sizeId: s.id }))}>{s.label}</button>)}</div></Field>
        ) : null}
        {form.jobType !== "junk" ? (
          <Field label={form.jobType === "swap" ? "Full can on site (picking up)" : form.jobType === "dropoff" ? "Can to drop" : "Can on site"} hint="The driver still confirms the painted number before the stop can be finished.">
            <select value={form.dumpsterId || ""} onChange={set("dumpsterId")}>
              <option value="">None yet</option>
              {cans.map((c) => <option key={c.id} value={c.id}>{c.number} · {c.sizeLabel} · {c.status.replaceAll("_", " ")}{c.customerName ? ` · ${c.customerName}` : ""}</option>)}
            </select>
          </Field>
        ) : null}
        {form.jobType === "swap" ? (
          <Field label="Empty can to leave" hint="Optional now. The driver confirms it when finishing the swap.">
            <select value={form.emptyDumpsterId || ""} onChange={set("emptyDumpsterId")}>
              <option value="">Driver picks</option>
              {cans.filter((c) => c.id !== form.dumpsterId).map((c) => <option key={c.id} value={c.id}>{c.number} · {c.sizeLabel} · {c.status.replaceAll("_", " ")}</option>)}
            </select>
          </Field>
        ) : null}
        {dumping ? (
          <Field label="Dump facility"><select value={form.facilityId || ""} onChange={set("facilityId")}><option value="">Choose later</option>{data.facilities.filter((f) => f.active).map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select></Field>
        ) : null}
        {yardBound && yardList.length > 1 ? (
          <Field label="Return to yard" hint="Where the full can goes after the dump. Optional.">
            <select value={form.returnYardId || ""} onChange={set("returnYardId")}>
              <option value="">{fallbackYard ? `${fallbackYard.name} (${truck?.yardId === fallbackYard.id ? "truck's home yard" : "default yard"})` : "Default yard"}</option>
              {yardList.map((y) => <option key={y.id} value={y.id}>{y.name}</option>)}
            </select>
          </Field>
        ) : null}
        {["swap", "pickup_return", "straight_pickup"].includes(form.jobType) ? (
          <Field label="Material hauled away" hint="The driver picks this when finishing the stop. Change it here if it's wrong.">
            <select value={form.materialId || ""} onChange={set("materialId")}>
              <option value="">Not recorded</option>
              {(data.materials || []).filter((m) => !m.hidden || m.id === form.materialId).map((m) => <option key={m.id} value={m.id}>{m.name}{m.hidden ? " (hidden)" : ""}</option>)}
            </select>
          </Field>
        ) : null}
        <Field label="Date"><input type="date" value={form.scheduledDate} onChange={set("scheduledDate")} required /></Field>
        {(!job || job.status !== "done") ? (
          <>
            <Field label="Repeat" hint="Upcoming jobs show on Dispatch, Jobs, and Calendar. Only the office can start a repeat.">
              <div className="seg">{REPEAT_CHOICES.map((c) => <button type="button" key={c.id || "none"} aria-pressed={(form.repeatFreq || "") === c.id} onClick={() => setForm((f) => ({ ...f, repeatFreq: c.id }))}>{c.label}</button>)}</div>
            </Field>
            {form.repeatFreq ? (
              <Field label="Repeat until" hint="Optional. Leave blank to keep going.">
                <input type="date" value={form.repeatEndDate || ""} onChange={set("repeatEndDate")} />
              </Field>
            ) : null}
          </>
        ) : null}
        <Field label="Driver"><select value={form.driverId || ""} onChange={(e) => { const driver = data.drivers.find((d) => d.id === e.target.value); setForm((f) => ({ ...f, driverId: e.target.value, truckId: driver?.truckId || f.truckId })); }}><option value="">Unassigned</option>{data.drivers.filter((d) => d.active).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field>
        <Field label="Truck"><select value={form.truckId || ""} onChange={set("truckId")}><option value="">No truck</option>{data.trucks.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>
        {job ? <Field label="Status"><select value={form.status} onChange={set("status")}><option value="scheduled">Scheduled</option><option value="en_route">En route</option><option value="done">Done</option><option value="cancelled">Cancelled</option></select></Field> : null}
        <Field label="Notes"><textarea value={form.notes || ""} onChange={set("notes")} /></Field>
        {error ? <p className="error" role="alert">{error}</p> : null}
        <div className="job-save-row">
          <button className="btn" disabled={busy} type="submit">{busy ? "Saving…" : "Save job"}</button>
          {!job ? <button className="btn secondary" disabled={busy} type="button" onClick={closePressed}>Cancel</button> : null}
        </div>
        {job ? (
          <div className="drawer-load-actions">
            {job.status === "cancelled" ? <CanceledBadge job={job} tz={data.company?.tz} /> : null}
            <LoadActions job={job} refresh={reload} notify={notify} compact={false} onChanged={() => onClose()} />
          </div>
        ) : null}
        {job?.status === "cancelled" && job.cancelReason ? <p className="muted">Cancel reason: {job.cancelReason}{job.cancelledBy ? ` (by ${job.cancelledBy})` : ""}</p> : null}
        {job?.requestToken ? <p>Customer link (copy and send it yourself): {window.location.origin}/r/{job.requestToken}</p> : null}
        {job?.contractWarning ? <p className="contract-warn" role="status">{job.contractWarning}. You can still run the job.</p> : null}
        {job?.customerId ? <JobContractButton job={job} /> : null}
      </form>
      {job ? (
        <>
          <h3>Photos and tickets</h3>
          <Gallery attachments={files} />
          <Uploader kind="photo" jobId={job.id} dumpsterId={job.dumpsterId} facilities={data.facilities} onDone={() => api(`/api/attachments?jobId=${job.id}`).then((d) => setFiles(d.attachments))} />
          {job.jobType !== "dropoff" ? <Uploader kind="weight_ticket" jobId={job.id} dumpTripId={data.dumpTrips.find((t) => t.jobId === job.id)?.id} facilities={data.facilities} materials={["swap", "pickup_return", "straight_pickup"].includes(job.jobType) ? data.materials || [] : null} materialId={job.materialId || ""} onDone={() => api(`/api/attachments?jobId=${job.id}`).then((d) => setFiles(d.attachments))} /> : null}
        </>
      ) : null}
      {askDiscard ? (
        <Modal title={job ? "Discard these edits?" : "Discard this job?"} onClose={() => setAskDiscard(false)}>
          <p>{job ? "The changes you made to this job won't be saved." : "What you typed won't be saved as a job."}</p>
          <div className="cd-actions">
            <button className="btn secondary" type="button" autoFocus onClick={() => setAskDiscard(false)}>Keep editing</button>
            {!job ? <button className="btn secondary" type="button" onClick={() => { setAskDiscard(false); onClose(); }}>Close, keep draft</button> : null}
            <button className="btn danger" type="button" onClick={() => { writeDraft(key, null); setAskDiscard(false); onClose(); }}>Discard</button>
          </div>
        </Modal>
      ) : null}
      {askScope && job ? (
        <RepeatScopeDialog
          title="This job repeats"
          job={job}
          actionLabel="change"
          onClose={() => { setAskScope(false); pendingSave.current = null; }}
          onPick={(scope) => { setAskScope(false); persist(scope); }}
        />
      ) : null}
      {siteDialog ? (
        <SiteDialog
          customer={customer}
          quick
          onClose={() => setSiteDialog(false)}
          onSaved={async (site, meta) => {
            setSiteDialog(false);
            if (meta.queued) setLocalSites((list) => [...list, site]);
            else await reload().catch(() => {});
            applySite(site, customer);
          }}
        />
      ) : null}
    </Drawer>
  );
}

function JobContractButton({ job }) {
  const { data } = useYard();
  const [packet, setPacket] = useState(null);
  const [error, setError] = useState("");
  const customer = (data?.customers || []).find((c) => c.id === job.customerId);
  async function ready() {
    setError("");
    try {
      if (!customer || customer.customerKind === "not_set") {
        setError("Mark this customer as a contractor or a homeowner first.");
        return;
      }
      const out = await api("/api/contracts", { method: "POST", body: { customerId: job.customerId, jobId: job.id, customerKind: customer.customerKind } });
      setPacket(out.contract);
    } catch (e) { setError(e.message); }
  }
  return (
    <div>
      {error ? <p className="error">{error}</p> : null}
      <button className="btn tiny" type="button" onClick={ready}>Get contract ready</button>
      {packet ? <PacketSheet contract={packet} onClose={() => setPacket(null)} /> : null}
    </div>
  );
}
