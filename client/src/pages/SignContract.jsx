import { useEffect, useState } from "react";
import { api } from "../api.js";
import SignaturePad from "../components/SignaturePad.jsx";
import { Field } from "../components/Shell.jsx";
import ContractRead from "../components/ContractRead.jsx";

export default function SignContract({ token = "", contractId = "", inPerson = false, onDone, onHandBack }) {
  const [packet, setPacket] = useState(null);
  const [error, setError] = useState("");
  const [done, setDone] = useState(null);
  const [form, setForm] = useState({
    customerName: "", contactName: "", phone: "", email: "", billingAddress: "", projectAddress: "",
    customerInitials11: "", customerInitials12: "", printedName: "", title: "", esignConsent: false, signature: null,
  });
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.type === "checkbox" ? e.target.checked : e.target.value }));
  const homeowner = packet?.customerKind === "homeowner";

  useEffect(() => {
    const load = inPerson
      ? api(`/api/contracts/${contractId}/in-person`).then((d) => d.packet)
      : api(`/api/public/contracts/${token}`).then((d) => d.packet);
    load.then((p) => {
      setPacket(p);
      setForm((f) => ({
        ...f,
        customerName: p.customerName || "",
        contactName: p.contactName || "",
        phone: p.phone || "",
        email: p.email || "",
        billingAddress: p.billingAddress || "",
        projectAddress: p.projectAddress || "",
      }));
    }).catch((err) => setError(err.message));
  }, [token, contractId, inPerson]);

  async function submit(e) {
    e.preventDefault();
    setError("");
    try {
      if (inPerson) {
        await api(`/api/contracts/${contractId}/customer-sign`, { method: "POST", body: form });
        setDone({ inPerson: true });
      } else {
        const out = await api(`/api/public/contracts/${token}/sign`, { method: "POST", body: form });
        setDone(out);
      }
    } catch (err) { setError(err.message); }
  }

  if (error && !packet) {
    return (
      <main className="page sign-page">
        <img className="customer-brand" src="/brand/hiap-logo.png" alt="Haul It All Pros" width="220" height="76" />
        <p className="error">{error}</p>
      </main>
    );
  }
  if (!packet) return <main className="page sign-page"><p>Loading the contract…</p></main>;
  if (done) {
    return (
      <main className="page sign-page handback">
        <img className="customer-brand" src="/brand/hiap-logo.png" alt="Haul It All Pros" width="220" height="76" />
        <h1>{inPerson ? "Hand the phone back" : "Thank you"}</h1>
        <p>Your signature is saved. Haul It All Pros still needs to sign for the company.</p>
        {done.copyToken ? (
          <p><a className="btn" href={`/api/public/contracts/copy/${done.copyToken}`}>Download your copy</a></p>
        ) : null}
        {done.copyToken ? <p className="muted">This download works for 20 minutes. It is not a permanent public link. The copy says it is waiting for the company signature.</p> : null}
        {inPerson ? (
          <button className="btn block" type="button" onClick={() => (onHandBack || onDone)?.()}>The office has the phone back</button>
        ) : null}
      </main>
    );
  }

  return (
    <main className="page sign-page">
      <img className="customer-brand" src="/brand/hiap-logo.png" alt="Haul It All Pros" width="220" height="76" />
      <h1>Service agreement</h1>
      <p>Read the full contract, fill in your details, initial where asked, then sign.</p>
      {error ? <p className="error">{error}</p> : null}
      <ContractRead
        wording={packet.wording}
        initials11={form.customerInitials11}
        initials12={form.customerInitials12}
        onInitials11={(v) => setForm((f) => ({ ...f, customerInitials11: v }))}
        onInitials12={(v) => setForm((f) => ({ ...f, customerInitials12: v }))}
      />
      <form onSubmit={submit}>
        <Field label="Customer / company name"><input value={form.customerName} onChange={set("customerName")} required /></Field>
        <Field label="Contact name"><input value={form.contactName} onChange={set("contactName")} required /></Field>
        <Field label="Phone"><input value={form.phone} onChange={set("phone")} required /></Field>
        <Field label="Email"><input type="email" value={form.email} onChange={set("email")} /></Field>
        <Field label="Billing address"><input value={form.billingAddress} onChange={set("billingAddress")} required /></Field>
        <Field label="Project address"><input value={form.projectAddress} onChange={set("projectAddress")} required /></Field>
        <label className="toggle-row">
          <input type="checkbox" checked={form.esignConsent} onChange={set("esignConsent")} required />
          <span>I agree to sign this contract electronically. I am at least 18 and I have authority to sign for the customer.</span>
        </label>
        <Field label="Printed name"><input value={form.printedName} onChange={set("printedName")} required /></Field>
        <Field label={homeowner ? "Title (optional)" : "Title"}><input value={form.title} onChange={set("title")} required={!homeowner} /></Field>
        <SignaturePad name="customer-sign" onChange={(signature) => setForm((f) => ({ ...f, signature }))} />
        <button className="btn block" type="submit">Sign contract</button>
      </form>
    </main>
  );
}
