import { useEffect, useState } from "react";
import CustomerHistory from "../components/CustomerHistory.jsx";
import { api, fileToDataUrl } from "../api.js";
import { useYard } from "../yard.jsx";
import { Drawer, Field } from "../components/Shell.jsx";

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
            {customer.sites.map((site) => <div key={site.id}>{site.label}: {site.address}</div>)}
            <div className="row-actions">
              <button className="btn tiny" type="button" onClick={() => setHistory(customer)}>History</button>
              <button className="btn tiny secondary" type="button" onClick={() => setEditing(customer)}>Edit</button>
            </div>
          </article>
        ))}
      </div>
      {history ? <CustomerHistory customer={history} onClose={() => setHistory(null)} onOpenJob={onOpenJob ? (job) => { setHistory(null); onOpenJob({ jobId: job.id }); } : undefined} /> : null}
      {creating || editing ? <CustomerForm customer={editing} onClose={() => { setCreating(false); setEditing(null); }} /> : null}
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
  const [form, setForm] = useState(customer || { name: "", company: "", contact: "", phone: "", mobile: "", email: "", billingAddress: "", notes: "", sites: [{ label: "Job site", address: "" }] });
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  async function save(e) {
    e.preventDefault();
    try {
      if (customer) await api(`/api/customers/${customer.id}`, { method: "PATCH", body: form });
      else await api("/api/customers", { method: "POST", body: form });
      notify("Customer saved");
      reload();
      onClose();
    } catch (err) { notify(err.message); }
  }
  return (
    <Drawer title={customer ? customer.name : "New customer"} onClose={onClose}>
      <form onSubmit={save}>
        {["name", "company", "contact", "phone", "mobile", "email", "billingAddress", "notes"].map((key) => (
          <Field key={key} label={key}><input value={form[key] || ""} onChange={set(key)} required={key === "name"} /></Field>
        ))}
        <strong>Job sites</strong>
        {(form.sites || []).map((site, index) => (
          <div key={index}>
            <Field label="Label"><input value={site.label} onChange={(e) => setForm((f) => ({ ...f, sites: f.sites.map((s, i) => i === index ? { ...s, label: e.target.value } : s) }))} /></Field>
            <Field label="Address"><input value={site.address} onChange={(e) => setForm((f) => ({ ...f, sites: f.sites.map((s, i) => i === index ? { ...s, address: e.target.value } : s) }))} /></Field>
          </div>
        ))}
        <button className="btn secondary" type="button" onClick={() => setForm((f) => ({ ...f, sites: [...(f.sites || []), { label: "Job site", address: "" }] }))}>Add site</button>
        <button className="btn" type="submit">Save</button>
      </form>
    </Drawer>
  );
}
