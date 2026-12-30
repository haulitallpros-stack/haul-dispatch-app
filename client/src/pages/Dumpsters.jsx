import { useEffect, useMemo, useState } from "react";
import { api } from "../api.js";
import { byNumber, localInputToUtc, sitLabel, statusLabel, utcToLocalInput } from "../model.js";
import { useYard } from "../yard.jsx";
import { Drawer, Field } from "../components/Shell.jsx";
import { Gallery, Uploader } from "../components/Gallery.jsx";
import LocationSheet, { LocationHistory } from "../components/LocationSheet.jsx";
import PinSheet from "../components/PinSheet.jsx";
import { Modal } from "../components/CancelDelete.jsx";
import { SiteAgeBar, SiteAgeChip, canPassesSiteAgeFilter } from "../components/SiteAge.jsx";
import { siteAgeGroup, siteAgeLimitsFromSettings } from "../siteAge.js";

export default function Dumpsters() {
  const { data, reload, notify } = useYard();
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("all");
  const [ageFilter, setAgeFilter] = useState("all");
  const [yardFilter, setYardFilter] = useState("all");
  const [editing, setEditing] = useState(null);
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [locating, setLocating] = useState(null);
  const [pinning, setPinning] = useState(null);
  const [numbers, setNumbers] = useState({});
  const [sizeYards, setSizeYards] = useState("");
  const [sizeLabel, setSizeLabel] = useState("");
  const [retiringSize, setRetiringSize] = useState(null); // size waiting for "Retire?" confirmation
  const [sizeBusy, setSizeBusy] = useState(false);
  const shown = useMemo(() => (data?.dumpsters || []).filter((c) => {
    const hay = `${c.number} ${c.customerName} ${c.address} ${c.notes}`.toLowerCase();
    if (q && !hay.includes(q.toLowerCase())) return false;
    if (yardFilter !== "all" && !(["in_yard", "needs_repair"].includes(c.status) && c.yardId === yardFilter)) return false;
    if (status === "retired") return c.retired;
    if (status !== "all" && (c.status !== status || c.retired)) return false;
    if (!canPassesSiteAgeFilter(c, ageFilter, data?.settings)) return false;
    return true;
  }).sort(byNumber), [data, q, status, yardFilter, ageFilter]);
  if (!data) return <p className="loading">Loading cans…</p>;
  const active = data.dumpsters.filter((c) => !c.retired);
  const retired = data.dumpsters.filter((c) => c.retired);
  const activeYards = (data.yards || []).filter((y) => y.active);
  const multiYard = activeYards.length > 1;
  const counts = {};
  for (const can of active) {
    counts[can.sizeLabel] = counts[can.sizeLabel] || { total: 0 };
    counts[can.sizeLabel][can.status] = (counts[can.sizeLabel][can.status] || 0) + 1;
    counts[can.sizeLabel].total += 1;
  }
  async function retire(can, value) {
    await api(`/api/dumpsters/${can.id}/retired`, { method: "POST", body: { retired: value } });
    notify(value ? `Retired can ${can.number}` : `Brought can ${can.number} back`);
    reload();
  }
  async function remove(can) {
    if (!window.confirm(`Delete can ${can.number}? Jobs keep their history, but this number leaves the fleet.`)) return;
    await api(`/api/dumpsters/${can.id}`, { method: "DELETE" });
    notify(`Deleted can ${can.number}`);
    reload();
  }
  async function saveNames(event) {
    event.preventDefault();
    const changes = data.dumpsters.map((c) => ({ id: c.id, number: numbers[c.id] ?? c.number }));
    try {
      await api("/api/dumpsters/rename", { method: "POST", body: { changes } });
      notify("Can numbers saved");
      setRenaming(false);
      reload();
    } catch (err) {
      notify(err.message);
    }
  }
  async function setSizeActive(size, active) {
    setSizeBusy(true);
    try {
      await api(`/api/sizes/${size.id}`, { method: "PATCH", body: { active } });
      notify(active ? `${size.label} is back on` : `Retired ${size.label}`);
      setRetiringSize(null);
      reload();
    } catch (err) {
      notify(err.message);
    } finally {
      setSizeBusy(false);
    }
  }
  // Retiring asks first; turning a retired size back on stays one tap.
  function tapSize(size) {
    if (size.active) setRetiringSize(size);
    else setSizeActive(size, true);
  }
  async function addSize(event) {
    event.preventDefault();
    try {
      await api("/api/sizes", { method: "POST", body: { yards: Number(sizeYards), label: sizeLabel || `${sizeYards} yard` } });
      setSizeYards("");
      setSizeLabel("");
      reload();
    } catch (err) {
      notify(err.message);
    }
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Cans</h1>
          <p>19 cans start in the yard. 15-yard: 15-00, 15-01, 15-02. 20-yard cans are painted 21-00 through 21-13. 30-yard: 30-00 and 30-01. 15-03 and 21-14 are not in this fleet. Retire a number the owner does not use, or delete it.</p>
        </div>
        <div className="page-actions">
          <button className="btn" type="button" onClick={() => setCreating(true)}>Add can</button>
          <button className="btn secondary" type="button" onClick={() => { setNumbers(Object.fromEntries(data.dumpsters.map((c) => [c.id, c.number]))); setRenaming(true); }}>Edit numbers</button>
        </div>
      </div>
      <div className="tiles">
        {Object.entries(counts).map(([label, row]) => (
          <div className="tile" key={label}><b>{row.total}</b>{label}<div className="muted">{row.in_yard || 0} in yard · {row.on_site || 0} on site · {row.at_dump || 0} at dump</div>
            {multiYard ? <div className="tile-yards">{(data.yardStock || []).find((s) => s.label === label)?.yards.map((y) => <span key={y.yardId}>{y.name}: <b>{y.count}</b></span>)}</div> : null}</div>
        ))}
        <div className="tile"><b>{retired.length}</b>Retired</div>
      </div>
      <form onSubmit={addSize} className="panel" style={{ padding: 12, marginBottom: 12 }}>
        <strong>Sizes</strong>
        <div className="row-actions" style={{ marginTop: 8 }}>
          {data.sizes.map((s) => (
            <button key={s.id} className={`btn tiny secondary size-chip${s.active ? "" : " size-retired"}`} type="button" disabled={sizeBusy}
              title={s.active ? `Retire ${s.label}` : `Turn ${s.label} back on`} aria-label={s.active ? `${s.label}, active. Tap to retire.` : `${s.label}, retired. Tap to turn back on.`}
              onClick={() => tapSize(s)}>
              {s.active ? s.label : <><s>{s.label}</s> <span className="size-retired-note">(retired, tap to turn back on)</span></>}
            </button>
          ))}
          <input className="search" style={{ maxWidth: 100 }} placeholder="Yards" value={sizeYards} onChange={(e) => setSizeYards(e.target.value)} />
          <input className="search" style={{ maxWidth: 140 }} placeholder="Label" value={sizeLabel} onChange={(e) => setSizeLabel(e.target.value)} />
          <button className="btn tiny" type="submit">Add size</button>
        </div>
      </form>
      {retiringSize ? <RetireSizeDialog size={retiringSize} cans={active.filter((c) => c.sizeId === retiringSize.id).length} busy={sizeBusy} onClose={() => setRetiringSize(null)} onRetire={() => setSizeActive(retiringSize, false)} /> : null}
      <input className="search" placeholder="Search number, customer, address" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="filters">
        {["all", "in_yard", "on_site", "at_dump", "needs_repair", "retired"].map((id) => (
          <button key={id} className="btn tiny secondary" type="button" aria-pressed={status === id} onClick={() => setStatus(id)}>{id === "all" ? `All (${active.length})` : id === "retired" ? `Retired (${retired.length})` : `${statusLabel(id)} (${active.filter((c) => c.status === id).length})`}</button>
        ))}
      </div>
      <SiteAgeBar data={data} filter={ageFilter} onFilter={setAgeFilter} />
      {multiYard ? (
        <label className="yard-filter">Yard
          <select value={yardFilter} onChange={(e) => setYardFilter(e.target.value)}>
            <option value="all">All yards</option>
            {activeYards.map((y) => <option key={y.id} value={y.id}>{y.name}</option>)}
          </select>
        </label>
      ) : null}
      <div className="can-list">
        {shown.map((can) => {
          const ageGroup = siteAgeGroup(can, siteAgeLimitsFromSettings(data.settings));
          return (
            <article key={can.id} className={`${can.retired ? "can retired" : "can"}${ageGroup ? ` can-age can-age-${ageGroup}` : ""}`}>
              <div className="row-actions">
                <span className="can-no" style={{ fontSize: 22 }}>{can.number}</span>
                <span className="chip">{can.sizeLabel}</span>
                <span className="chip">{can.retired ? "Retired" : statusLabel(can.status)}</span>
                <SiteAgeChip can={can} settings={data.settings} />
                {can.yardName && ["in_yard", "needs_repair"].includes(can.status) ? <span className="chip yard-chip">{can.yardName}</span> : null}
                {!can.retired && (can.lat == null || can.lng == null) ? <span className="chip fac-no-chip">No pin</span> : null}
              </div>
              <div>{can.status === "on_site" ? `${can.customerName || "No customer"} · ` : can.customerName ? `${can.customerName} · ` : ""}{can.address}</div>
              <div className="muted">{sitLabel(can)}{can.facilityName ? ` · ${can.facilityName}` : ""}</div>
              <div className="row-actions">
                <button className="btn tiny loc-btn" type="button" onClick={() => setLocating(can)}>Update location</button>
                {!can.retired ? <button className="btn tiny secondary" type="button" onClick={() => setPinning(can)}>Fix pin</button> : null}
                <button className="btn tiny secondary" type="button" onClick={() => setEditing(can)}>Edit</button>
                <button className="btn tiny secondary" type="button" onClick={() => retire(can, !can.retired)}>{can.retired ? "Restore" : "Retire"}</button>
                <button className="btn tiny danger" type="button" onClick={() => remove(can)}>Delete</button>
              </div>
            </article>
          );
        })}
      </div>
      {locating ? (
        <LocationSheet
          can={locating}
          facilities={data.facilities}
          customers={data.customers || []}
          yards={data.yards || []}
          company={data.company}
          send={(id, body) => api(`/api/dumpsters/${id}/location`, { method: "POST", body })}
          onSaved={(r) => notify(r.dumpster.lat == null || r.dumpster.lng == null ? `Can ${r.dumpster.number} saved with no pin — tap Fix pin to place it` : `Can ${r.dumpster.number} location updated`)}
          onClose={() => { setLocating(null); reload(); }}
        />
      ) : null}
      {pinning ? (
        <PinSheet
          can={data.dumpsters.find((c) => c.id === pinning.id) || pinning}
          company={data.company}
          onSaved={(_r, msg) => { notify(msg); reload(); }}
          onClose={() => setPinning(null)}
        />
      ) : null}
      {creating ? <CanForm onClose={() => setCreating(false)} /> : null}
      {editing ? <CanForm can={data.dumpsters.find((c) => c.id === editing.id) || editing} onFixPin={(c) => setPinning(c)} onClose={() => setEditing(null)} /> : null}
      {renaming ? (
        <Drawer title="Edit can numbers" onClose={() => setRenaming(false)}>
          <p>These are the painted numbers. Change any of them in one pass — they have to stay unique.</p>
          <form onSubmit={saveNames}>
            {data.dumpsters.slice().sort(byNumber).map((can) => (
              <label key={can.id} className="field">{can.sizeLabel}
                <input value={numbers[can.id] ?? ""} onChange={(e) => setNumbers((n) => ({ ...n, [can.id]: e.target.value }))} />
              </label>
            ))}
            <button className="btn" type="submit">Save numbers</button>
          </form>
        </Drawer>
      ) : null}
    </>
  );
}

function CanForm({ can, onFixPin, onClose }) {
  const { data, reload, notify } = useYard();
  const [form, setForm] = useState(can || { number: "", sizeId: data.sizes.find((s) => s.active)?.id || "", status: "in_yard", customerName: "", address: data.company.yardAddress, yardId: "", facilityId: "", notes: "", locationSince: data.today });
  // Keep location fields in sync if the user uses "Update location" inside this drawer.
  useEffect(() => {
    if (!can) return;
    setForm((f) => ({
      ...f,
      status: can.status, customerName: can.customerName || "", address: can.address || "",
      yardId: can.yardId || "", facilityId: can.facilityId || "", lat: can.lat, lng: can.lng,
      locationSince: can.locationSince || f.locationSince, droppedAt: can.droppedAt || null,
    }));
  }, [can?.updatedAt]);
  const yardChoices = (data.yards || []).filter((y) => y.active || y.id === can?.yardId);
  const [files, setFiles] = useState([]);
  const [error, setError] = useState("");
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  useEffect(() => { if (can) api(`/api/attachments?dumpsterId=${can.id}`).then((d) => setFiles(d.attachments)).catch(() => {}); }, [can]);
  async function save(event) {
    event.preventDefault();
    try {
      if (can) await api(`/api/dumpsters/${can.id}`, { method: "PATCH", body: form });
      else await api("/api/dumpsters", { method: "POST", body: form });
      notify(`Saved can ${form.number}`);
      reload();
      onClose();
    } catch (err) {
      setError(err.message);
    }
  }
  return (
    <Drawer title={can ? `Can ${can.number}` : "Add can"} onClose={onClose}>
      {can ? <CanLocationPanel can={can} onUpdated={() => { reload(); }} /> : null}
      <form onSubmit={save}>
        {error ? <p className="error">{error}</p> : null}
        <Field label="Painted number"><input value={form.number} onChange={set("number")} required /></Field>
        <Field label="Size"><select value={form.sizeId} onChange={set("sizeId")}>{data.sizes.filter((s) => s.active || s.id === form.sizeId).map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></Field>
        <Field label="Status"><select value={form.status} onChange={set("status")}>{["in_yard", "on_site", "at_dump", "needs_repair"].map((id) => <option key={id} value={id}>{statusLabel(id)}</option>)}</select></Field>
        {["in_yard", "needs_repair"].includes(form.status) && yardChoices.length > 1 ? (
          <Field label="Yard"><select value={form.yardId || ""} onChange={set("yardId")}>
            <option value="">Default yard ({(data.yards || []).find((y) => y.isDefault)?.name})</option>
            {yardChoices.map((y) => <option key={y.id} value={y.id}>{y.name}</option>)}
          </select></Field>
        ) : null}
        {form.status === "at_dump" ? <Field label="Facility"><select value={form.facilityId || ""} onChange={set("facilityId")}>{data.facilities.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select></Field> : null}
        <Field label="Customer"><input value={form.customerName || ""} onChange={set("customerName")} /></Field>
        <Field label="Address"><input value={form.address || ""} onChange={set("address")} /></Field>
        <Field label="At this spot since"><input type="date" value={form.locationSince || data.today} onChange={set("locationSince")} /></Field>
        <Field label="Dropped at" hint="Set when a drop or swap is finished. You can correct the time.">
          <input type="datetime-local" value={utcToLocalInput(form.droppedAt, data.company?.tz)} onChange={(e) => setForm((f) => ({ ...f, droppedAt: localInputToUtc(e.target.value, data.company?.tz) }))} />
        </Field>
        <Field label="Notes"><textarea value={form.notes || ""} onChange={set("notes")} /></Field>
        <button className="btn" type="submit">Save can</button>
      </form>
      {can ? <><Gallery attachments={files} /><Uploader dumpsterId={can.id} onDone={() => api(`/api/attachments?dumpsterId=${can.id}`).then((d) => setFiles(d.attachments))} /></> : null}
    </Drawer>
  );
}

function CanLocationPanel({ can, onFixPin, onUpdated }) {
  const { data } = useYard();
  const [open, setOpen] = useState(false);
  const [history, setHistory] = useState(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    api(`/api/dumpsters/${can.id}/location-history`).then((d) => setHistory(d.history || [])).catch(() => setHistory([]));
  }, [can.id, tick]);
  const live = data.dumpsters.find((c) => c.id === can.id) || can;
  return (
    <section className="panel loc-panel">
      <div className="row-actions" style={{ justifyContent: "space-between", alignItems: "center" }}>
        <strong>Current location</strong>
        <div className="row-actions">
          {onFixPin ? <button className="btn tiny secondary" type="button" onClick={() => onFixPin(live)}>Fix pin</button> : null}
          <button className="btn tiny loc-btn" type="button" onClick={() => setOpen(true)}>Update location</button>
        </div>
      </div>
      <div className="row-actions" style={{ margin: "6px 0" }}>
        {live.lat != null && live.lng != null
          ? <span className="chip">Pin: {Number(live.lat).toFixed(5)}, {Number(live.lng).toFixed(5)}</span>
          : <span className="chip fac-no-chip">No pin</span>}
      </div>
      <div>{live.customerName ? `${live.customerName} · ` : ""}{live.address}</div>
      <div className="muted">{statusLabel(live.status)}{live.yardName && ["in_yard", "needs_repair"].includes(live.status) ? ` · ${live.yardName}` : ""} · {sitLabel(live)}</div>
      <h3 className="loc-history-title">Location history</h3>
      <LocationHistory items={history} />
      {open ? (
        <LocationSheet
          can={live}
          facilities={data.facilities}
          customers={data.customers || []}
          yards={data.yards || []}
          company={data.company}
          send={(id, body) => api(`/api/dumpsters/${id}/location`, { method: "POST", body })}
          onClose={() => { setOpen(false); setTick((t) => t + 1); onUpdated(); }}
        />
      ) : null}
    </section>
  );
}

function RetireSizeDialog({ size, cans, busy, onClose, onRetire }) {
  const stays = cans === 0 ? "No cans use this size right now." : cans === 1 ? "Your 1 can of this size stays as it is." : `Your ${cans} cans of this size stay as they are.`;
  return (
    <Modal title={`Retire ${size.label}?`} onClose={onClose}>
      <p>It won't show as a size choice for new or edited cans. {stays}</p>
      <p className="muted">You can turn it back on later by tapping it in the Sizes row.</p>
      <div className="cd-actions">
        <button className="btn secondary" type="button" onClick={onClose} disabled={busy} autoFocus>Keep {size.label}</button>
        <button className="btn danger" type="button" onClick={onRetire} disabled={busy}>{busy ? "Retiring…" : "Retire size"}</button>
      </div>
    </Modal>
  );
}
