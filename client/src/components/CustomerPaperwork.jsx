import { useEffect, useState } from "react";
import { api, fileToDataUrl } from "../api.js";
import { shrinkPhoto } from "../image.js";
import { Field } from "./Shell.jsx";
import { PacketSheet } from "../pages/Contracts.jsx";
import CompanySign from "../pages/CompanySign.jsx";
import { Drawer } from "./Shell.jsx";

const TYPES = [
  ["reseller_permit", "Reseller permit"],
  ["certificate_of_insurance", "Certificate of insurance"],
  ["contractor_license", "Contractor license"],
  ["tax_exemption", "Tax exemption"],
  ["w9", "W-9"],
  ["signed_quote", "Signed quote or price list"],
  ["other", "Other"],
];

export default function CustomerPaperwork({ customer, onChanged }) {
  const [docs, setDocs] = useState([]);
  const [history, setHistory] = useState([]);
  const [contracts, setContracts] = useState([]);
  const [reseller, setReseller] = useState(null);
  const [showHistory, setShowHistory] = useState(false);
  const [adding, setAdding] = useState(false);
  const [packet, setPacket] = useState(null);
  const [companyId, setCompanyId] = useState("");
  const [error, setError] = useState("");
  const load = async () => {
    const [d, h, c] = await Promise.all([
      api(`/api/customers/${customer.id}/documents`),
      api(`/api/customers/${customer.id}/documents?history=1`),
      api(`/api/customers/${customer.id}/contracts`),
    ]);
    setDocs(d.documents);
    setReseller(d.reseller);
    setHistory(h.documents.filter((x) => !x.current));
    setContracts(c.contracts);
  };
  useEffect(() => { load().catch((e) => setError(e.message)); }, [customer.id]);

  async function ready() {
    setError("");
    try {
      if (!customer.customerKind || customer.customerKind === "not_set") {
        setError("Mark this customer as a contractor or a homeowner first.");
        return;
      }
      const out = await api("/api/contracts", { method: "POST", body: { customerId: customer.id, customerKind: customer.customerKind } });
      setPacket(out.contract);
    } catch (e) { setError(e.message); }
  }

  return (
    <div className="paperwork">
      <h3>Contract</h3>
      {error ? <p className="error">{error}</p> : null}
      <p className="muted">{customer.customerKind === "contractor" ? "Contractors sign once a year. That covers every job." : customer.customerKind === "homeowner" ? "Homeowners sign for each job. Open the job to get that contract ready." : "Customer type is not set."}</p>
      <div className="row-actions">
        {customer.customerKind === "contractor" ? <button className="btn tiny" type="button" onClick={ready}>Get contract ready</button> : null}
      </div>
      {contracts.map((c) => (
        <div key={c.id} className="site-card">
          <strong>{c.status === "signed" ? (c.expiresOn ? `Signed until ${c.expiresOn}` : "Signed") : c.status === "waiting_customer" ? "Waiting on customer" : c.status === "needs_company" ? "Needs your signature" : c.status}</strong>
          <div className="muted">{c.signedAt ? `Signed ${c.signedOn}` : `Started ${String(c.createdAt).slice(0, 10)}`}</div>
          <div className="row-actions">
            {c.status === "waiting_customer" ? <button className="btn tiny" type="button" onClick={() => setPacket(c)}>Open</button> : null}
            {c.status === "needs_company" ? <button className="btn tiny" type="button" onClick={() => setCompanyId(c.id)}>Sign for company</button> : null}
            {c.hasPdf ? <a className="btn tiny secondary" href={c.pdfUrl} target="_blank" rel="noreferrer">View PDF</a> : null}
            {c.hasPdf ? <a className="btn tiny secondary" href={c.pdfUrl} download>Download</a> : null}
          </div>
        </div>
      ))}

      <h3>Paperwork</h3>
      <p className="muted">Photos or PDFs stay on this customer. Older copies are kept when you replace or remove one.</p>
      {docs.map((doc) => (
        <article key={doc.id} className="site-card">
          <strong>{doc.docTypeLabel}</strong>
          {doc.hideContents ? <div>W-9 on file</div> : <div>{doc.docNumber || "No number"}{doc.expiresOn ? ` · expires ${doc.expiresOn}` : ""}</div>}
          {doc.lastVerifiedOn ? <div className="muted">Last verified {doc.lastVerifiedOn}</div> : null}
          {!doc.hideContents && doc.notes ? <div className="muted">{doc.notes}</div> : null}
          <div className="row-actions">
            <a className="btn tiny secondary" href={doc.fileUrl} target="_blank" rel="noreferrer">View</a>
            <ReplaceButton doc={doc} onDone={() => { load(); onChanged?.(); }} />
            <button className="btn tiny secondary" type="button" onClick={() => api(`/api/customer-documents/${doc.id}/remove`, { method: "POST", body: {} }).then(() => { load(); onChanged?.(); })}>Remove</button>
          </div>
          {doc.docType === "reseller_permit" ? (
            <VerifyPermit doc={doc} reseller={reseller} onDone={() => { load(); onChanged?.(); }} />
          ) : null}
        </article>
      ))}
      <button className="btn tiny" type="button" onClick={() => setAdding(true)}>Add paperwork</button>
      {history.length ? <button type="button" className="link-btn" onClick={() => setShowHistory((v) => !v)}>{showHistory ? "Hide" : "Show"} older copies ({history.length})</button> : null}
      {showHistory ? history.map((doc) => (
        <div key={doc.id} className="muted">{doc.docTypeLabel} · kept {String(doc.createdAt).slice(0, 10)}{doc.removedAt ? " · removed from the current list" : " · replaced"} · <a href={doc.fileUrl} target="_blank" rel="noreferrer">View</a></div>
      )) : null}
      {adding ? <AddDoc customerId={customer.id} reseller={reseller} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); load(); onChanged?.(); }} /> : null}
      {packet ? <PacketSheet contract={packet} onClose={() => { setPacket(null); load(); }} /> : null}
      {companyId ? <Drawer title="Company signature" onClose={() => setCompanyId("")}><CompanySign contractId={companyId} onDone={() => { setCompanyId(""); load(); }} /></Drawer> : null}
    </div>
  );
}

function VerifyPermit({ doc, reseller, onDone }) {
  const [day, setDay] = useState(doc.lastVerifiedOn || "");
  return (
    <div className="verify-permit">
      <p className="muted">{reseller?.duration} {reseller?.keep} {reseller?.verify}</p>
      {reseller?.verifyUrl ? <p><a href={reseller.verifyUrl} target="_blank" rel="noreferrer">How to verify a reseller permit</a></p> : null}
      <Field label="Last verified">
        <input type="date" value={day} onChange={(e) => setDay(e.target.value)} />
      </Field>
      <button className="btn tiny" type="button" onClick={() => api(`/api/customer-documents/${doc.id}`, { method: "PATCH", body: { lastVerifiedOn: day } }).then(onDone)}>Save verified date</button>
    </div>
  );
}

function ReplaceButton({ doc, onDone }) {
  async function onFile(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const dataUrl = file.type === "application/pdf" ? await fileToDataUrl(file) : await shrinkPhoto(file);
    await api(`/api/customer-documents/${doc.id}/replace`, { method: "POST", body: { file: dataUrl, originalName: file.name } });
    onDone();
  }
  return (
    <label className="btn tiny secondary">Replace
      <input type="file" accept="application/pdf,image/jpeg,image/png,image/webp" hidden onChange={onFile} />
    </label>
  );
}

function AddDoc({ customerId, reseller, onClose, onSaved }) {
  const [form, setForm] = useState({ docType: "reseller_permit", docNumber: "", expiresOn: "", lastVerifiedOn: "", notes: "", file: "", originalName: "" });
  const [error, setError] = useState("");
  async function onFile(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = file.type === "application/pdf" ? await fileToDataUrl(file) : await shrinkPhoto(file);
      setForm((f) => ({ ...f, file: dataUrl, originalName: file.name }));
    } catch (err) { setError(err.message); }
  }
  async function save(e) {
    e.preventDefault();
    try {
      await api(`/api/customers/${customerId}/documents`, { method: "POST", body: form });
      onSaved();
    } catch (err) { setError(err.message); }
  }
  return (
    <Drawer title="Add paperwork" onClose={onClose}>
      <form onSubmit={save}>
        {error ? <p className="error">{error}</p> : null}
        <Field label="Type">
          <select value={form.docType} onChange={(e) => setForm((f) => ({ ...f, docType: e.target.value }))}>
            {TYPES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </Field>
        {form.docType !== "w9" ? <Field label="Number"><input value={form.docNumber} onChange={(e) => setForm((f) => ({ ...f, docNumber: e.target.value }))} /></Field> : <p className="muted">W-9 files can hold a Social Security number. The app keeps the file, and lists only say a W-9 is on file.</p>}
        <Field label="Expiration date"><input type="date" value={form.expiresOn} onChange={(e) => setForm((f) => ({ ...f, expiresOn: e.target.value }))} /></Field>
        {form.docType === "reseller_permit" ? (
          <>
            <p className="muted">{reseller?.yearHint} {reseller?.duration} {reseller?.keep} {reseller?.verify}</p>
            {reseller?.verifyUrl ? <p><a href={reseller.verifyUrl} target="_blank" rel="noreferrer">How to verify a reseller permit</a></p> : null}
            <Field label="Last verified"><input type="date" value={form.lastVerifiedOn} onChange={(e) => setForm((f) => ({ ...f, lastVerifiedOn: e.target.value }))} /></Field>
          </>
        ) : null}
        {form.docType !== "w9" ? <Field label="Note"><input value={form.notes} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} /></Field> : null}
        <Field label="Photo or PDF">
          <input type="file" accept="application/pdf,image/jpeg,image/png,image/webp" capture="environment" onChange={onFile} required />
        </Field>
        <button className="btn" type="submit" disabled={!form.file}>Save paperwork</button>
      </form>
    </Drawer>
  );
}
