import { useEffect, useState } from "react";
import { api } from "../api.js";
import { Drawer, Field } from "./Shell.jsx";
import SignaturePad from "./SignaturePad.jsx";
import { formatFullStamp } from "../model.js";

// 396.11(a)(3): a mechanic or the office certifies the defect was repaired, or that no repair is needed to operate safely.
export default function RepairCertify({ defect, onClose, onDone }) {
  const [certification, setCertification] = useState("repaired");
  const [notes, setNotes] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState("mechanic");
  const [signature, setSignature] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api("/api/auth/me").then((d) => setName((cur) => cur || d.user?.name || "")).catch(() => {});
  }, []);
  useEffect(() => { setError(""); }, [certification, notes, name, role, signature]);
  async function submit(event) {
    event.preventDefault();
    if (!name.trim()) return setError("Enter your name.");
    if (certification === "not_needed" && !notes.trim()) return setError("Say why the repair is not needed to operate the truck safely.");
    if (!signature) return setError("Sign in the signature box.");
    setBusy(true);
    try {
      await api(`/api/defects/${defect.id}/repair`, { method: "POST", body: { certification, notes, signerName: name, signerRole: role, signatureImage: signature } });
      onDone?.();
      onClose();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }
  return (
    <Drawer title="Certify repair" onClose={onClose}>
      <form onSubmit={submit} className="certify" noValidate>
        <div className="banner">
          <strong>{defect.truckName} · {defect.itemLabel}</strong>
          {defect.outOfService ? <span className="chip failed" style={{ marginLeft: 8 }}>Out of service</span> : null}
          <div className="muted">{defect.notes}</div>
          <div className="muted">Reported {defect.reportDate || ""}{defect.reportDriver ? ` by ${defect.reportDriver}` : ""}</div>
        </div>
        <fieldset className="cert-choice">
          <legend>Certification</legend>
          <label className="check-row"><input type="radio" name="cert" checked={certification === "repaired"} onChange={() => setCertification("repaired")} /> Repaired</label>
          <label className="check-row"><input type="radio" name="cert" checked={certification === "not_needed"} onChange={() => setCertification("not_needed")} /> Repair not needed to operate safely</label>
        </fieldset>
        <Field label={certification === "repaired" ? "What was repaired (optional)" : "Why no repair is needed *"}>
          <textarea value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
        <Field label="Your name *"><input value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Role">
          <select value={role} onChange={(e) => setRole(e.target.value)}>
            <option value="mechanic">Mechanic</option>
            <option value="office">Office</option>
          </select>
        </Field>
        <p className="muted">Date: {formatFullStamp(new Date().toISOString())}</p>
        <SignaturePad name="repair-signature" label="Sign to certify" onChange={setSignature} />
        {error ? <p className="error" role="alert">{error}</p> : null}
        <button className="btn block" type="submit" disabled={busy} style={{ marginTop: 12 }}>{busy ? "Saving…" : "Sign and certify"}</button>
      </form>
    </Drawer>
  );
}
