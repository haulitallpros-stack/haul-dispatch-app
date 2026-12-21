import { poText } from "../po.js";
import { useState } from "react";
import { api } from "../api.js";
import { sendOrQueue } from "../queue.js";
import { Modal } from "./CancelDelete.jsx";

const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `site-${Date.now()}-${Math.random().toString(16).slice(2)}`);

export const activeSites = (customer) => (customer?.sites || []).filter((s) => s.status !== "closed");

// "Smith Remodel · PO 4471" chips shown on cards, drawers and history.
export function SiteTag({ job, site, po, className = "" }) {
  const label = site?.label || job?.siteLabel || "";
  const number = po ?? site?.poNumber ?? job?.poNumber ?? "";
  if (!label && !number) return null;
  return (
    <span className={`site-tag ${className}`}>
      {label ? <span className="site-name">{label}</span> : null}
      {number ? <span className="po-chip">{poText(number)}</span> : null}
    </span>
  );
}

// Add or edit one job site. Works offline: the change is queued and the site gets its id on this device.
export function SiteDialog({ customer, site, onClose, onSaved, quick = false }) {
  const editing = !!site;
  const [form, setForm] = useState({
    label: site?.label || "",
    address: site?.address || "",
    poNumber: site?.poNumber || "",
    contactName: site?.contactName || "",
    contactPhone: site?.contactPhone || "",
    notes: site?.notes || "",
    status: site?.status || "active",
    leedProject: !!site?.leedProject,
    leedProjectName: site?.leedProjectName || "",
    leedProjectNumber: site?.leedProjectNumber || "",
    leedTargetPct: site?.leedTargetPct != null ? String(site.leedTargetPct) : "",
  });
  const [applyOpen, setApplyOpen] = useState(true);
  const [openLoads, setOpenLoads] = useState(null);
  const [more, setMore] = useState(!!(site && (site.contactName || site.contactPhone || site.notes)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const poChanged = editing && form.poNumber.trim() !== (site.poNumber || "");

  async function checkOpen(value) {
    if (!editing || !navigator.onLine) return;
    if (value.trim() !== (site.poNumber || "") && openLoads == null) {
      api(`/api/sites/${site.id}/open-loads`).then((d) => setOpenLoads(d.count)).catch(() => setOpenLoads(0));
    }
  }

  async function save(event) {
    event.preventDefault();
    if (!form.address.trim()) { setError("Enter the site address."); return; }
    setBusy(true);
    setError("");
    try {
      const body = { ...form, label: form.label.trim() || form.address.trim().split(",")[0], leedTargetPct: form.leedTargetPct.trim() === "" ? null : Number(form.leedTargetPct) };
      let result;
      let saved;
      if (editing) {
        result = await sendOrQueue(`/api/sites/${site.id}`, "PATCH", { ...body, applyToOpenLoads: poChanged && applyOpen });
        saved = result.queued ? { ...site, ...body } : result.site;
      } else {
        const id = newId();
        result = await sendOrQueue(`/api/customers/${customer.id}/sites`, "POST", { ...body, id });
        saved = result.queued ? { id, customerId: customer.id, lat: null, lng: null, ...body } : result.site;
      }
      onSaved(saved, { queued: !!result.queued });
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <Modal title={editing ? "Edit job site" : "Add job site"} onClose={onClose}>
      <form onSubmit={save}>
        <p className="muted" style={{ marginTop: -4 }}>{customer?.name}</p>
        <label className="field"><span>Site name</span><input value={form.label} onChange={set("label")} placeholder="Smith Remodel – 123 Main" maxLength={80} /></label>
        <label className="field"><span>Address</span><input value={form.address} onChange={set("address")} required placeholder="123 Main St, Puyallup, WA" /></label>
        <label className="field po-field"><span>PO #</span><input value={form.poNumber} onChange={(e) => { set("poNumber")(e); checkOpen(e.target.value); }} maxLength={60} placeholder="Optional" inputMode="text" autoCapitalize="characters" /></label>
        {poChanged && openLoads ? (
          <label className="check-row"><input type="checkbox" checked={applyOpen} onChange={(e) => setApplyOpen(e.target.checked)} /> Also update the PO on {openLoads} open {openLoads === 1 ? "load" : "loads"} (finished loads keep theirs)</label>
        ) : null}
        <div className="site-leed-box">
          <label className="check-row">
            <input type="checkbox" checked={!!form.leedProject} onChange={(e) => setForm((f) => ({ ...f, leedProject: e.target.checked }))} />
            <span><strong>LEED project</strong> (track waste diversion for GC paperwork)</span>
          </label>
          {form.leedProject ? (
            <div className="site-leed-fields">
              <label className="field"><span>LEED project name</span><input value={form.leedProjectName} onChange={set("leedProjectName")} placeholder="Optional — if different from site name" maxLength={120} /></label>
              <div className="two-col">
                <label className="field"><span>LEED / USGBC project #</span><input value={form.leedProjectNumber} onChange={set("leedProjectNumber")} placeholder="e.g. USGBC-10042819" maxLength={80} /></label>
                <label className="field"><span>Target diversion %</span><input type="number" step="any" min="0" max="100" inputMode="decimal" placeholder="e.g. 75" value={form.leedTargetPct} onChange={set("leedTargetPct")} /></label>
              </div>
            </div>
          ) : null}
        </div>
        {!quick && !more && !editing ? <button type="button" className="link-btn" onClick={() => setMore(true)}>+ Site contact, notes</button> : null}
        {!quick && (more || editing) ? (
          <>
            <label className="field"><span>Site contact</span><input value={form.contactName} onChange={set("contactName")} placeholder="Optional" /></label>
            <label className="field"><span>Site phone</span><input type="tel" value={form.contactPhone} onChange={set("contactPhone")} placeholder="Optional" /></label>
            <label className="field"><span>Notes</span><textarea value={form.notes} onChange={set("notes")} /></label>
          </>
        ) : null}
        {editing ? (
          <>
            <div className="seg" role="group" aria-label="Site status">
              <button type="button" aria-pressed={form.status === "active"} onClick={() => setForm((f) => ({ ...f, status: "active" }))}>Active</button>
              <button type="button" aria-pressed={form.status === "closed"} onClick={() => setForm((f) => ({ ...f, status: "closed" }))}>Closed</button>
            </div>
            {form.status === "closed" ? <p className="muted">Closed sites are hidden when booking but stay in history.</p> : null}
          </>
        ) : null}
        {error ? <p className="error">{error}</p> : null}
        <div className="cd-actions">
          <button className="btn secondary" type="button" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn" type="submit" disabled={busy}>{busy ? "Saving…" : editing ? "Save site" : "Add site"}</button>
        </div>
      </form>
    </Modal>
  );
}
