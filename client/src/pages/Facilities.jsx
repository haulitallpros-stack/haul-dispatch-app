import { tonsText } from "../tons.js";
import { useEffect, useState } from "react";
import { api } from "../api.js";
import { useYard } from "../yard.jsx";
import { Drawer, Field } from "../components/Shell.jsx";
import { Gallery, Uploader } from "../components/Gallery.jsx";
import NetWeightField from "../components/NetWeight.jsx";
import { netLbFromEntry } from "../tons.js";
import { fmtRate } from "../dumpSuggest.js";

export default function Facilities({ focusTripId = "", onFocusDone }) {
  const { data, reload, notify } = useYard();
  const [editing, setEditing] = useState(null);
  const [creating, setCreating] = useState(false);
  const [trip, setTrip] = useState(null);
  const [logging, setLogging] = useState(false);
  useEffect(() => {
    if (!focusTripId || !data) return;
    const t = (data.dumpTrips || []).find((x) => x.id === focusTripId);
    if (t) setTrip(t);
    onFocusDone?.();
  }, [focusTripId, data]);
  if (!data) return <p className="loading">Loading facilities…</p>;
  return (
    <>
      <div className="page-head"><div><h1>Facilities</h1><p>Where loads get dumped. A scale ticket's fee is copied off the paper. This app does not invoice anyone.</p></div><button className="btn" type="button" onClick={() => setCreating(true)}>Add facility</button></div>
      <div className="list">
        {data.facilities.map((f) => (
          <article key={f.id} className="can">
            <strong>{f.name}</strong> {f.sample ? <span className="chip">Sample</span> : null} {!f.active ? <span className="chip">Retired</span> : null}
            <div>{f.address}</div>
            <div className="muted">{f.hours}</div>
            <div>{f.materials}</div>
            <FacilityLeedBadges facility={f} />
            <FacilityPriceSummary facility={f} materials={data.materials || []} />
            <div className="muted">{f.notes}</div>
            <button className="btn tiny" type="button" onClick={() => setEditing(f)}>Edit</button>
          </article>
        ))}
      </div>
      <div className="page-head"><h2>Dump trips</h2><button className="btn" type="button" onClick={() => setLogging(true)}>Log dump trip</button></div>
      <div className="list">
        {data.dumpTrips.map((t) => (
          <article key={t.id} className="can">
            <strong>{t.tripDate}</strong> · {t.facilityName} {t.dumpsterNumber ? `· can ${t.dumpsterNumber}` : ""} {t.tonnage != null ? `· ${tonsText(t.tonnage)}` : ""}
            <div>{t.notes}</div>
            <button className="btn tiny" type="button" onClick={() => setTrip(t)}>Open</button>
          </article>
        ))}
      </div>
      {creating || editing ? <FacilityForm facility={editing} onClose={() => { setCreating(false); setEditing(null); }} /> : null}
      {logging ? <TripForm onClose={() => setLogging(false)} /> : null}
      {trip ? <TripDetail trip={trip} onClose={() => setTrip(null)} /> : null}
    </>
  );
}

const FAC_TYPE_LABEL = { landfill: "Landfill", mrf: "Mixed C&D MRF", recycler: "Source-Separated Recycler" };

function FacilityLeedBadges({ facility }) {
  const hasAny = facility.leedCertified || facility.facilityType || facility.defaultDiversionPct != null || facility.certNumber || facility.hasCertificate;
  if (!hasAny) return null;
  const typeLabel = FAC_TYPE_LABEL[facility.facilityType] || "";
  return (
    <div className="fac-leed-badges">
      {facility.leedCertified ? <span className="chip leed-chip">LEED{facility.defaultDiversionPct != null ? ` · ${facility.defaultDiversionPct}% diversion` : ""}</span> : null}
      {!facility.leedCertified && (typeLabel || facility.defaultDiversionPct != null) ? (
        <span className="chip fac-type-chip">
          {typeLabel || "Diversion"}{facility.defaultDiversionPct != null ? ` · ${facility.defaultDiversionPct}%` : ""}
        </span>
      ) : null}
      {facility.leedCertified && typeLabel ? <span className="chip fac-type-chip">{typeLabel}</span> : null}
      {facility.certNumber ? <span className="chip fac-cert-chip">Cert #{facility.certNumber}</span> : null}
      {facility.hasCertificate ? <a className="chip leed-cert-link" href={`/api/facilities/${facility.id}/certificate`} target="_blank" rel="noreferrer">Cert on file ↗</a> : null}
    </div>
  );
}

function FacilityPriceSummary({ facility, materials }) {
  const matById = new Map(materials.map((m) => [m.id, m.name]));
  const overrides = Object.entries(facility.materialRates || {}).filter(([id, r]) => matById.has(id) && (r.notAccepted || r.ratePerTon != null || r.minFee != null));
  if (facility.defaultRatePerTon == null && !overrides.length) return <div className="muted fac-price-line">No dump rate entered yet</div>;
  return (
    <div className="fac-price-summary">
      {facility.defaultRatePerTon != null ? (
        <span className="chip fac-rate-chip">
          Default: {fmtRate(facility.defaultRatePerTon)}/ton{facility.defaultMinFee ? ` · ${fmtRate(facility.defaultMinFee)} min` : ""}
        </span>
      ) : null}
      {overrides.map(([id, r]) => (
        <span key={id} className={`chip ${r.notAccepted ? "fac-no-chip" : "fac-mat-chip"}`}>
          {matById.get(id)}: {r.notAccepted ? "Not accepted" : `${r.ratePerTon != null ? `${fmtRate(r.ratePerTon)}/ton` : "Default rate"}${r.minFee ? ` · ${fmtRate(r.minFee)} min` : ""}`}
        </span>
      ))}
    </div>
  );
}

function FacilityForm({ facility, onClose }) {
  const { data, reload, notify } = useYard();
  const activeMaterials = (data?.materials || []).filter((m) => !m.hidden);
  const [form, setForm] = useState(() => ({
    name: facility?.name || "",
    address: facility?.address || "",
    phone: facility?.phone || "",
    hours: facility?.hours || "",
    materials: facility?.materials || "",
    notes: facility?.notes || "",
    active: facility ? facility.active : true,
    defaultRatePerTon: facility?.defaultRatePerTon != null ? String(facility.defaultRatePerTon) : "",
    defaultMinFee: facility?.defaultMinFee != null ? String(facility.defaultMinFee) : "",
    leedCertified: !!facility?.leedCertified,
    facilityType: facility?.facilityType || "",
    defaultDiversionPct: facility?.defaultDiversionPct != null ? String(facility.defaultDiversionPct) : "",
    certNumber: facility?.certNumber || "",
    certExpires: facility?.certExpires || "",
  }));
  const [certState, setCertState] = useState({ has: !!facility?.hasCertificate, name: facility?.certName || "", busy: false });
  const [matRates, setMatRates] = useState(() => {
    const out = {};
    for (const m of activeMaterials) {
      const existing = facility?.materialRates?.[m.id];
      out[m.id] = {
        ratePerTon: existing?.ratePerTon != null ? String(existing.ratePerTon) : "",
        minFee: existing?.minFee != null ? String(existing.minFee) : "",
        diversionPct: existing?.diversionPct != null ? String(existing.diversionPct) : "",
        notAccepted: !!existing?.notAccepted,
      };
    }
    return out;
  });
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const setMat = (id, patch) => setMatRates((cur) => ({ ...cur, [id]: { ...(cur[id] || { ratePerTon: "", minFee: "", notAccepted: false }), ...patch } }));
  async function save(e) {
    e.preventDefault();
    try {
      const materialRates = {};
      for (const [id, r] of Object.entries(matRates)) {
        materialRates[id] = {
          notAccepted: !!r.notAccepted,
          ratePerTon: r.notAccepted || r.ratePerTon.trim() === "" ? null : Number(r.ratePerTon),
          minFee: r.notAccepted || r.minFee.trim() === "" ? null : Number(r.minFee),
          diversionPct: r.notAccepted || r.diversionPct.trim() === "" ? null : Number(r.diversionPct),
        };
      }
      const body = {
        ...form,
        defaultRatePerTon: form.defaultRatePerTon.trim() === "" ? null : Number(form.defaultRatePerTon),
        defaultMinFee: form.defaultMinFee.trim() === "" ? null : Number(form.defaultMinFee),
        defaultDiversionPct: form.defaultDiversionPct.trim() === "" ? null : Number(form.defaultDiversionPct),
        materialRates,
      };
      if (facility) await api(`/api/facilities/${facility.id}`, { method: "PATCH", body });
      else await api("/api/facilities", { method: "POST", body });
      notify("Facility saved");
      reload();
      onClose();
    } catch (err) { notify(err.message); }
  }
  async function uploadCert(e) {
    const file = e.target.files?.[0];
    if (!file || !facility) return;
    setCertState((c) => ({ ...c, busy: true }));
    try {
      const dataUrl = await new Promise((resolve, reject) => {
        const rd = new FileReader();
        rd.onload = () => resolve(rd.result);
        rd.onerror = () => reject(new Error("Could not read file."));
        rd.readAsDataURL(file);
      });
      const res = await api(`/api/facilities/${facility.id}/certificate`, { method: "POST", body: { file: dataUrl, name: file.name } });
      setCertState({ has: !!res.facility.hasCertificate, name: res.facility.certName || file.name, busy: false });
      notify("Diversion certificate uploaded");
      reload();
    } catch (err) {
      setCertState((c) => ({ ...c, busy: false }));
      notify(err.message);
    }
    e.target.value = "";
  }
  async function removeCert() {
    if (!facility) return;
    setCertState((c) => ({ ...c, busy: true }));
    try {
      await api(`/api/facilities/${facility.id}/certificate`, { method: "DELETE" });
      setCertState({ has: false, name: "", busy: false });
      notify("Diversion certificate removed");
      reload();
    } catch (err) {
      setCertState((c) => ({ ...c, busy: false }));
      notify(err.message);
    }
  }
  return (
    <Drawer title={facility ? facility.name : "New facility"} onClose={onClose}>
      <form onSubmit={save}>
        {["name", "address", "phone", "hours", "materials"].map((key) => <Field key={key} label={key}><input value={form[key] || ""} onChange={set(key)} required={key === "name" || key === "address"} /></Field>)}
        <div className="fac-pricing-box">
          <h3>Dump pricing (for driver suggestions)</h3>
          <p className="muted">Enter your gate rate per ton. Leave a material blank to use this facility's default rate, or check "Not accepted" so it won't be suggested for that material.</p>
          <div className="two-col">
            <Field label="Default rate ($/ton)">
              <input type="number" step="any" min="0" inputMode="decimal" placeholder="e.g. 58" value={form.defaultRatePerTon} onChange={set("defaultRatePerTon")} />
            </Field>
            <Field label="Default min fee ($)">
              <input type="number" step="any" min="0" inputMode="decimal" placeholder="0" value={form.defaultMinFee} onChange={set("defaultMinFee")} />
            </Field>
          </div>
          {activeMaterials.length ? (
            <div className="fac-mat-rates" role="group" aria-label="Per-material dump rates">
              <div className="fac-mat-head"><span>Material</span><span>$/ton</span><span>Min ($)</span><span>Div %</span><span>Status</span></div>
              {activeMaterials.map((m) => {
                const r = matRates[m.id] || { ratePerTon: "", minFee: "", notAccepted: false };
                return (
                  <div key={m.id} className={`fac-mat-row${r.notAccepted ? " is-blocked" : ""}`}>
                    <strong>{m.name}</strong>
                    <input type="number" step="any" min="0" inputMode="decimal" placeholder="Default" aria-label={`${m.name} rate per ton`} disabled={r.notAccepted} value={r.ratePerTon} onChange={(e) => setMat(m.id, { ratePerTon: e.target.value })} />
                    <input type="number" step="any" min="0" inputMode="decimal" placeholder="Default" aria-label={`${m.name} minimum fee`} disabled={r.notAccepted} value={r.minFee} onChange={(e) => setMat(m.id, { minFee: e.target.value })} />
                    <input type="number" step="any" min="0" max="100" inputMode="decimal" placeholder="Div %" aria-label={`${m.name} diversion percent`} disabled={r.notAccepted} value={r.diversionPct} onChange={(e) => setMat(m.id, { diversionPct: e.target.value })} />
                    <label className="fac-na-toggle">
                      <input type="checkbox" checked={r.notAccepted} onChange={(e) => setMat(m.id, { notAccepted: e.target.checked })} />
                      <span>Not accepted</span>
                    </label>
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>
        <div className="fac-pricing-box fac-leed-box">
          <h3>LEED &amp; Waste Diversion</h3>
          <p className="muted">Track diversion rates and facility certification for GC LEED paperwork. Leave blank if unknown.</p>
          <div className="two-col">
            <Field label="Facility type">
              <select value={form.facilityType} onChange={set("facilityType")}>
                <option value="">Not specified</option>
                <option value="landfill">Landfill</option>
                <option value="mrf">Mixed C&amp;D MRF</option>
                <option value="recycler">Source-Separated Recycler</option>
              </select>
            </Field>
            <Field label="Default diversion %">
              <input type="number" step="any" min="0" max="100" inputMode="decimal" placeholder="e.g. 75" value={form.defaultDiversionPct} onChange={set("defaultDiversionPct")} />
            </Field>
          </div>
          <label className="check-row leed-check">
            <input type="checkbox" checked={!!form.leedCertified} onChange={(e) => setForm((f) => ({ ...f, leedCertified: e.target.checked }))} />
            <span>LEED-recognized / C&amp;D recycling facility</span>
          </label>
          <div className="two-col">
            <Field label="Permit / Certification #">
              <input value={form.certNumber} onChange={set("certNumber")} placeholder="e.g. RCI-MRF-2088" maxLength={120} />
            </Field>
            <Field label="Cert expires">
              <input type="date" value={form.certExpires} onChange={set("certExpires")} />
            </Field>
          </div>
          {facility ? (
            <div className="fac-cert-upload">
              <strong>Diversion certificate (PDF or photo)</strong>
              {certState.has ? (
                <div className="row-actions">
                  <a className="btn secondary tiny" href={`/api/facilities/${facility.id}/certificate`} target="_blank" rel="noreferrer">View / Download ({certState.name || "Certificate"})</a>
                  <button type="button" className="btn secondary tiny" disabled={certState.busy} onClick={removeCert}>Remove</button>
                </div>
              ) : <p className="muted">No certificate uploaded yet.</p>}
              <label className="btn secondary tiny cert-file-btn">
                {certState.busy ? "Uploading…" : certState.has ? "Replace certificate" : "Upload PDF or photo"}
                <input type="file" accept="application/pdf,image/png,image/jpeg,image/webp" disabled={certState.busy} onChange={uploadCert} hidden />
              </label>
            </div>
          ) : <p className="muted">Save this facility first to upload a diversion certificate PDF or photo.</p>}
        </div>
        <Field label="Notes"><textarea value={form.notes || ""} onChange={set("notes")} /></Field>
        <button className="btn" type="submit">Save</button>
      </form>
    </Drawer>
  );
}

function TripForm({ onClose }) {
  const { data, reload, notify } = useYard();
  const [form, setForm] = useState({ tripDate: data.today, facilityId: data.facilities[0]?.id || "", dumpsterId: "", tonnage: "", notes: "", placeCan: true });
  const [net, setNet] = useState({ value: "", unit: "ton" });
  async function save(e) {
    e.preventDefault();
    try {
      const lb = netLbFromEntry(net.value, net.unit);
      if (Number.isNaN(lb)) throw new Error("Enter the net weight as a number, like 3.45 tons or 6900 lbs.");
      // Dump trips keep tons.
      const tonnage = lb == null ? "" : String(Math.round((lb / 2000) * 10000) / 10000);
      await api("/api/dump-trips", { method: "POST", body: { ...form, tonnage, dumpsterId: form.dumpsterId || null, placeCan: form.placeCan } });
      notify("Dump trip logged");
      reload();
      onClose();
    } catch (err) { notify(err.message); }
  }
  return (
    <Drawer title="Log dump trip" onClose={onClose}>
      <form onSubmit={save}>
        <Field label="Date"><input type="date" value={form.tripDate} onChange={(e) => setForm({ ...form, tripDate: e.target.value })} /></Field>
        <Field label="Facility"><select value={form.facilityId} onChange={(e) => setForm({ ...form, facilityId: e.target.value })}>{data.facilities.filter((f) => f.active).map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select></Field>
        <Field label="Can"><select value={form.dumpsterId} onChange={(e) => setForm({ ...form, dumpsterId: e.target.value })}><option value="">None</option>{data.dumpsters.filter((c) => !c.retired).map((c) => <option key={c.id} value={c.id}>{c.number}</option>)}</select></Field>
        <NetWeightField id="trip-net" value={net.value} unit={net.unit} onChange={setNet} />
        <label><input type="checkbox" checked={form.placeCan} onChange={(e) => setForm({ ...form, placeCan: e.target.checked })} /> Mark that can at this facility</label>
        <Field label="Notes"><textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
        <button className="btn" type="submit">Save trip</button>
      </form>
    </Drawer>
  );
}

function TripDetail({ trip, onClose }) {
  const { data } = useYard();
  const [files, setFiles] = useState([]);
  useEffect(() => { api(`/api/attachments?dumpTripId=${trip.id}`).then((d) => setFiles(d.attachments)).catch(() => {}); }, [trip.id]);
  return (
    <Drawer title={`${trip.facilityName} · ${trip.dumpsterNumber || "no can"}`} onClose={onClose}>
      <p>{trip.tripDate} {trip.tonnage != null ? `· ${tonsText(trip.tonnage)}` : ""}</p>
      <p>{trip.notes}</p>
      <Gallery attachments={files} />
      <Uploader kind="weight_ticket" dumpTripId={trip.id} dumpsterId={trip.dumpsterId} facilities={data.facilities} onDone={() => api(`/api/attachments?dumpTripId=${trip.id}`).then((d) => setFiles(d.attachments))} />
    </Drawer>
  );
}
