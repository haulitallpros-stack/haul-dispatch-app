import { poText } from "../po.js";
import { useEffect, useState } from "react";
import CustomerHistory from "../components/CustomerHistory.jsx";
import { api, fileToDataUrl } from "../api.js";
import { useYard } from "../yard.jsx";
import { Drawer, Field } from "../components/Shell.jsx";
import { SiteDialog } from "../components/Sites.jsx";
import CustomerPaperwork from "../components/CustomerPaperwork.jsx";

const FIELDS = [
  ["name", "Customer name"],
  ["company", "Company"],
  ["contact", "Contact"],
  ["phone", "Phone"],
  ["mobile", "Mobile"],
  ["email", "Email"],
  ["billing", "Billing address"],
  ["billStreet", "Bill street"],
  ["billCity", "Bill city"],
  ["billState", "Bill state"],
  ["billZip", "Bill zip"],
  ["shipping", "Ship-to address"],
  ["shipStreet", "Ship street"],
  ["shipCity", "Ship city"],
  ["shipState", "Ship state"],
  ["shipZip", "Ship zip"],
  ["notes", "Notes"],
];

export default function Customers({ focusCustomerId = "", onFocusDone, onOpenJob }) {
  const { data, reload, notify } = useYard();
  const [editing, setEditing] = useState(null);
  const [creating, setCreating] = useState(false);
  const [preview, setPreview] = useState(null);
  const [file, setFile] = useState("");
  const [q, setQ] = useState("");
  const [history, setHistory] = useState(null);
  const [siteDlg, setSiteDlg] = useState(null); // { customer, site? }
  const [paper, setPaper] = useState(null);
  useEffect(() => {
    if (!focusCustomerId || !data) return;
    const c = (data.customers || []).find((x) => x.id === focusCustomerId);
    if (c) setHistory(c);
    onFocusDone?.();
  }, [focusCustomerId, data]);
  if (!data) return <p className="loading">Loading customers…</p>;
  const list = (data.customers || []).filter((c) => `${c.name} ${c.company} ${c.phone} ${c.email}`.toLowerCase().includes(q.toLowerCase()));
  async function onFile(event) {
    const chosen = event.target.files?.[0];
    if (!chosen) return;
    const dataUrl = await fileToDataUrl(chosen);
    setFile(dataUrl);
    const result = await api("/api/customers/import/preview", { method: "POST", body: { file: dataUrl } });
    setPreview({ ...result, decisions: result.rows.map((row) => ({ index: row.index, action: row.duplicateOf ? "skip" : "create", mergeId: row.duplicateOf })) });
  }
  async function remap(mapping) {
    const result = await api("/api/customers/import/preview", { method: "POST", body: { file, mapping } });
    setPreview({ ...result, decisions: result.rows.map((row) => ({ index: row.index, action: row.duplicateOf ? "skip" : "create", mergeId: row.duplicateOf })) });
  }
  async function runImport() {
    const result = await api("/api/customers/import", { method: "POST", body: { file, mapping: preview.mapping, decisions: preview.decisions } });
    notify(`Imported ${result.created} new, merged ${result.merged}, skipped ${result.skipped}.`);
    setPreview(null);
    reload();
  }
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Customers</h1>
          <p>Saved customers and job sites. Import a QuickBooks customer list from Online or Desktop. Nothing here sends a bill.</p>
        </div>
        <div className="page-actions">
          <a className="btn secondary" href="/api/customers.csv">Export CSV</a>
          <label className="btn">Import QuickBooks
            <input type="file" accept=".csv,.xls,.xlsx,text/csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden onChange={onFile} />
          </label>
          <button className="btn" type="button" onClick={() => setCreating(true)}>Add customer</button>
        </div>
      </div>
      <input className="search" placeholder="Search name, phone, email" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="list" style={{ marginTop: 10 }}>
        {list.map((customer) => (
          <article key={customer.id} className="can">
            <strong>{customer.name}</strong> {customer.sample ? <span className="chip">Sample</span> : null}
            <div>{customer.company} {customer.contact ? `· ${customer.contact}` : ""}</div>
            <div>{customer.phone} {customer.mobile ? `· ${customer.mobile}` : ""} {customer.email ? `· ${customer.email}` : ""}</div>
            <div className="muted">{customer.billingAddress}</div>
            <div className="muted">{customer.customerKind === "contractor" ? "Contractor" : customer.customerKind === "homeowner" ? "Homeowner" : "Type not set"}{customer.poRequired ? " · PO required" : ""}</div>
            {customer.siteAccessNotes ? <div className="muted">Site access: {customer.siteAccessNotes}</div> : null}
            <SiteList customer={customer} cans={data.dumpsters || []} tz={data.company?.tz} onEdit={(site) => setSiteDlg({ customer, site })} />
            <div className="row-actions">
              <button className="btn tiny" type="button" onClick={() => setSiteDlg({ customer })}>Add site</button>
              <button className="btn tiny" type="button" onClick={() => setHistory(customer)}>History</button>
              <button className="btn tiny" type="button" onClick={() => setPaper(customer)}>Paperwork</button>
              <button className="btn tiny secondary" type="button" onClick={() => setEditing(customer)}>Edit</button>
            </div>
          </article>
        ))}
      </div>
      {history ? <CustomerHistory customer={history} onClose={() => setHistory(null)} onOpenJob={onOpenJob ? (job) => { setHistory(null); onOpenJob({ jobId: job.id }); } : undefined} /> : null}
      {siteDlg ? (
        <SiteDialog
          customer={siteDlg.customer}
          site={siteDlg.site}
          onClose={() => setSiteDlg(null)}
          onSaved={(site, meta) => { setSiteDlg(null); notify(meta.queued ? "Site saved on this device. It will sync when you're back online." : "Site saved"); reload().catch(() => {}); }}
        />
      ) : null}
      {creating || editing ? <CustomerForm customer={editing} onClose={() => { setCreating(false); setEditing(null); }} /> : null}
      {paper ? (
        <Drawer title={paper.name} onClose={() => setPaper(null)}>
          <CustomerPaperwork customer={paper} onChanged={() => reload()} />
        </Drawer>
      ) : null}
      {preview ? (
        <Drawer title="Import preview" onClose={() => setPreview(null)}>
          <p>Match the columns, then skip or merge anyone already on the list. Sub-customers like Parent:Job become a site under the parent.</p>
          {FIELDS.map(([field, label]) => (
            <label key={field} className="field">{label}
              <select value={preview.mapping[field] ?? ""} onChange={(e) => {
                const mapping = { ...preview.mapping, [field]: e.target.value === "" ? null : Number(e.target.value) };
                remap(mapping);
              }}>
                <option value="">Not in file</option>
                {preview.headers.map((header, index) => <option key={header + index} value={index}>{header}</option>)}
              </select>
            </label>
          ))}
          {preview.rows.map((row) => (
            <article key={row.index} className="can">
              <strong>{row.name}</strong> {row.company ? `· ${row.company}` : ""}
              <div>{row.phone} {row.email}</div>
              <div className="muted">{row.billingAddress}</div>
              {row.sites.map((site, i) => <div key={i}>{site.label}: {site.address}</div>)}
              {row.duplicateOf ? <p className="error">Already on file ({row.matchReason})</p> : null}
              <div className="seg">
                {["create", "merge", "skip"].filter((action) => action !== "merge" || row.duplicateOf).map((action) => (
                  <button key={action} type="button" aria-pressed={preview.decisions.find((d) => d.index === row.index)?.action === action} onClick={() => setPreview((p) => ({
                    ...p,
                    decisions: p.decisions.map((d) => d.index === row.index ? { ...d, action, mergeId: row.duplicateOf } : d),
                  }))}>{action}</button>
                ))}
              </div>
            </article>
          ))}
          <button className="btn block" type="button" onClick={runImport}>Import</button>
        </Drawer>
      ) : null}
    </>
  );
}

function CustomerForm({ customer, onClose }) {
  const { reload, notify } = useYard();
  const [form, setForm] = useState(customer || { name: "", company: "", contact: "", phone: "", mobile: "", email: "", billingAddress: "", notes: "", customerKind: "not_set", billingContactName: "", billingContactEmail: "", poRequired: false, siteAccessNotes: "", sites: [{ label: "Job site", address: "", poNumber: "" }] });
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  async function save(e) {
    e.preventDefault();
    try {
      if (customer) { const { sites, ...rest } = form; await api(`/api/customers/${customer.id}`, { method: "PATCH", body: rest }); }
      else await api("/api/customers", { method: "POST", body: form });
      notify("Customer saved");
      reload();
      onClose();
    } catch (err) { notify(err.message); }
  }
  return (
    <Drawer title={customer ? customer.name : "New customer"} onClose={onClose}>
      <form onSubmit={save}>
        {[["name", "Customer name"], ["company", "Company"], ["contact", "Contact"], ["phone", "Phone"], ["mobile", "Mobile"], ["email", "Email"], ["billingAddress", "Billing address"], ["billingContactName", "Billing contact name"], ["billingContactEmail", "Billing contact email"], ["siteAccessNotes", "Site access notes"], ["notes", "Notes"]].map(([key, label]) => (
          <Field key={key} label={label}><input value={form[key] || ""} onChange={set(key)} required={key === "name"} /></Field>
        ))}
        <Field label="Customer type" hint="Existing customers start as Not set. Contractors sign once a year. Homeowners sign for each job.">
          <select value={form.customerKind || "not_set"} onChange={set("customerKind")}>
            <option value="not_set">Not set</option>
            <option value="contractor">Contractor</option>
            <option value="homeowner">Homeowner</option>
          </select>
        </Field>
        <label className="toggle-row">
          <input type="checkbox" checked={!!form.poRequired} onChange={(e) => setForm((f) => ({ ...f, poRequired: e.target.checked }))} />
          <span>PO number required</span>
        </label>
        {customer ? <p className="muted">Job sites, PO #s and site contacts are edited from the customer card (Add site or Edit next to a site).</p> : (
          <>
            <strong>First job site</strong>
            {(form.sites || []).slice(0, 1).map((site, index) => (
              <div key={index}>
                <Field label="Site name"><input value={site.label} onChange={(e) => setForm((f) => ({ ...f, sites: f.sites.map((s2, i) => i === index ? { ...s2, label: e.target.value } : s2) }))} /></Field>
                <Field label="Address"><input value={site.address} onChange={(e) => setForm((f) => ({ ...f, sites: f.sites.map((s2, i) => i === index ? { ...s2, address: e.target.value } : s2) }))} /></Field>
                <Field label="PO #"><input value={site.poNumber || ""} onChange={(e) => setForm((f) => ({ ...f, sites: f.sites.map((s2, i) => i === index ? { ...s2, poNumber: e.target.value } : s2) }))} placeholder="Optional" /></Field>
              </div>
            ))}
          </>
        )}
        <button className="btn" type="submit">Save</button>
      </form>
    </Drawer>
  );
}

// One row per job site: its PO #, the cans there now (with days on site) and a way to edit. Closed sites fold away.
function SiteList({ customer, cans, onEdit }) {
  const [showClosed, setShowClosed] = useState(false);
  const live = customer.sites.filter((s) => s.status !== "closed");
  const closed = customer.sites.filter((s) => s.status === "closed");
  const row = (site) => {
    const here = cans.filter((c) => !c.retired && c.status === "on_site" && c.siteId === site.id);
    return (
      <div key={site.id} className={`site-card ${site.status === "closed" ? "closed" : ""}`}>
        <div className="site-card-head">
          <strong>{site.label || site.address}</strong>
          <button className="btn tiny secondary" type="button" onClick={() => onEdit(site)} aria-label={`Edit site ${site.label || site.address}`}>Edit</button>
        </div>
        <div className="site-card-chips">
          {site.poNumber ? <span className="po-chip">{poText(site.poNumber)}</span> : <span className="muted">No PO</span>}
          {site.leedProject ? <span className="chip leed-chip">LEED{site.leedTargetPct != null ? ` · ${site.leedTargetPct}% target` : ""}</span> : null}
          {site.status === "closed" ? <span className="chip">Closed</span> : null}
        </div>
        <div className="muted">{site.address}</div>
        {site.contactName || site.contactPhone ? <div className="muted">Site contact: {site.contactName}{site.contactName && site.contactPhone ? " · " : ""}{site.contactPhone ? <a href={`tel:${site.contactPhone}`}>{site.contactPhone}</a> : null}</div> : null}
        {site.notes ? <div className="muted">{site.notes}</div> : null}
        {here.map((c) => <div key={c.id} className="site-can"><span className="can-no">{c.number}</span> · {c.sizeLabel} · {c.daysOnSite} {c.daysOnSite === 1 ? "day" : "days"} on site</div>)}
      </div>
    );
  };
  if (!customer.sites.length) return <p className="muted">No job sites yet.</p>;
  return (
    <div className="site-list">
      {live.map(row)}
      {closed.length ? <button type="button" className="link-btn" onClick={() => setShowClosed((v) => !v)}>{showClosed ? "Hide" : "Show"} {closed.length} closed {closed.length === 1 ? "site" : "sites"}</button> : null}
      {showClosed ? closed.map(row) : null}
    </div>
  );
}
