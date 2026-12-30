import { useEffect, useState } from "react";
import { api } from "../api.js";
import SignaturePad from "../components/SignaturePad.jsx";
import { Field } from "../components/Shell.jsx";
import ContractRead from "../components/ContractRead.jsx";

export default function CompanySign({ contractId, onDone, onClose }) {
  const [contract, setContract] = useState(null);
  const [error, setError] = useState("");
  const [form, setForm] = useState({ companyInitials11: "", printedName: "", title: "Owner", signature: null });
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  useEffect(() => {
    api(`/api/contracts/${contractId}`).then((d) => setContract(d.contract)).catch((e) => setError(e.message));
  }, [contractId]);
  async function submit(e) {
    e.preventDefault();
    setError("");
    try {
      await api(`/api/contracts/${contractId}/company-sign`, { method: "POST", body: form });
      onDone?.();
    } catch (err) { setError(err.message); }
  }
  if (!contract && !error) return <p>Loading…</p>;
  return (
    <div className="company-sign">
      <h2>Company signature</h2>
      <p>The customer has signed. Read the contract, initial section 11, and sign for Haul It All Pros LLC.</p>
      {error ? <p className="error">{error}</p> : null}
      {contract ? (
        <ContractRead
          wording={contract.wording}
          initials11={contract.customerInitials11}
          initials12={contract.customerInitials12}
          companyInitials={form.companyInitials11}
          onCompanyInitials={(v) => setForm((f) => ({ ...f, companyInitials11: v }))}
          customerSigned
        />
      ) : null}
      {contract ? (
        <p className="muted">Customer: {contract.customerPrintedName}{contract.customerTitle ? `, ${contract.customerTitle}` : ""} · initials {contract.customerInitials11} / {contract.customerInitials12}</p>
      ) : null}
      <form onSubmit={submit}>
        <Field label="Printed name"><input value={form.printedName} onChange={set("printedName")} required /></Field>
        <Field label="Title"><input value={form.title} onChange={set("title")} required /></Field>
        <SignaturePad name="company-sign" onChange={(signature) => setForm((f) => ({ ...f, signature }))} />
        <div className="row-actions">
          <button className="btn" type="submit">Sign for the company</button>
          {onClose ? <button className="btn secondary" type="button" onClick={onClose}>Close</button> : null}
        </div>
      </form>
    </div>
  );
}
