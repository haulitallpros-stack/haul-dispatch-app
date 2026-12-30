import { useEffect, useState } from "react";
import { api } from "../api.js";
import { Drawer } from "../components/Shell.jsx";
import CompanySign from "./CompanySign.jsx";
import SignContract from "./SignContract.jsx";

const FILTERS = [
  ["attention", "Needs attention"],
  ["all", "All"],
  ["not_signed", "Not signed"],
  ["waiting_customer", "Waiting on customer"],
  ["needs_company", "Needs your signature"],
  ["signed", "Signed"],
  ["expiring", "Expiring soon"],
  ["expired", "Expired"],
];

export default function Contracts({ onOpenCustomer }) {
  const [filter, setFilter] = useState("attention");
  const [board, setBoard] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(null);
  const load = () => api(`/api/contracts/status?filter=${encodeURIComponent(filter)}`).then(setBoard).catch((e) => setError(e.message));
  useEffect(() => { load(); }, [filter]);

  async function ready(row) {
    setError("");
    try {
      if (row.customerKind === "not_set") {
        setError("Mark this customer as a contractor or a homeowner first.");
        onOpenCustomer?.(row.customerId);
        return;
      }
      const out = await api("/api/contracts", { method: "POST", body: { customerId: row.customerId, jobId: row.jobId, customerKind: row.customerKind } });
      setBusy({ contract: out.contract, row });
      load();
    } catch (e) { setError(e.message); }
  }

  if (!board && !error) return <p className="loading">Loading contracts…</p>;
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Contracts</h1>
          <p>Who still needs to sign, whose year is ending, and whose paperwork is waiting on you.</p>
        </div>
      </div>
      {error ? <p className="error">{error}</p> : null}
      <div className="seg wrap">
        {FILTERS.map(([id, label]) => (
          <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}</button>
        ))}
      </div>
      <div className="list" style={{ marginTop: 12 }}>
        {(board?.rows || []).map((row) => (
          <article key={`${row.customerId}-${row.jobId || "c"}`} className="can">
            <strong>{row.customerName}</strong>
            <div className="muted">{row.customerKind === "contractor" ? "Contractor · yearly" : row.customerKind === "homeowner" ? "Homeowner · each job" : "Type not set"}</div>
            {row.jobLabel ? <div className="muted">{row.jobLabel}</div> : null}
            <div><span className={`chip status-${row.status}`}>{row.statusLabel}</span></div>
            <div className="row-actions">
              <button className="btn tiny" type="button" onClick={() => ready(row)}>Get contract ready</button>
              {row.contractId && row.status === "needs_company" ? <button className="btn tiny" type="button" onClick={() => setBusy({ companyId: row.contractId })}>Sign for company</button> : null}
              {row.contractId && (row.status === "signed" || row.status === "expiring" || row.status === "expired") ? <a className="btn tiny secondary" href={`/api/contracts/${row.contractId}/pdf`} target="_blank" rel="noreferrer">View PDF</a> : null}
              <button className="btn tiny secondary" type="button" onClick={() => onOpenCustomer?.(row.customerId)}>Customer</button>
            </div>
          </article>
        ))}
        {board && !board.rows.length ? <p className="muted">Nobody in this filter.</p> : null}
      </div>
      {busy?.contract ? <PacketSheet contract={busy.contract} onClose={() => { setBusy(null); load(); }} /> : null}
      {busy?.companyId ? (
        <Drawer title="Company signature" onClose={() => setBusy(null)}>
          <CompanySign contractId={busy.companyId} onDone={() => { setBusy(null); load(); }} onClose={() => setBusy(null)} />
        </Drawer>
      ) : null}
    </>
  );
}

export function PacketSheet({ contract, onClose }) {
  const [link, setLink] = useState("");
  const [note, setNote] = useState("");
  const [mode, setMode] = useState("");
  const [current, setCurrent] = useState(contract);
  async function makeLink() {
    const out = await api(`/api/contracts/${current.id}/link`, { method: "POST", body: {} });
    const url = `${window.location.origin}${out.urlPath}`;
    setLink(url);
    setCurrent(out.contract);
    if (navigator.share) {
      try { await navigator.share({ title: "Haul It All Pros contract", url }); setNote("Shared from this phone."); return; } catch { /* fall through to copy */ }
    }
    try { await navigator.clipboard.writeText(url); setNote("Link copied. Send it yourself."); } catch { setNote(url); }
  }
  async function cancelLink() {
    const out = await api(`/api/contracts/${current.id}/link/cancel`, { method: "POST", body: {} });
    setCurrent(out.contract);
    setLink("");
    setNote("Link canceled.");
  }
  if (mode === "inperson") {
    return (
      <Drawer title="Sign in person" onClose={onClose}>
        <SignContract inPerson contractId={current.id} onDone={() => { setMode("company"); api(`/api/contracts/${current.id}`).then((d) => setCurrent(d.contract)); }} />
      </Drawer>
    );
  }
  if (mode === "company" || current.status === "needs_company") {
    return (
      <Drawer title="Company signature" onClose={onClose}>
        <CompanySign contractId={current.id} onDone={onClose} onClose={onClose} />
      </Drawer>
    );
  }
  return (
    <Drawer title="Contract ready" onClose={onClose}>
      <p>Share a private link, or hand over this phone so the customer can sign in person.</p>
      {note ? <p className="banner">{note}</p> : null}
      {link ? <p className="muted" style={{ wordBreak: "break-all" }}>{link}</p> : null}
      <div className="stack">
        <button className="btn" type="button" onClick={makeLink}>Share signing link</button>
        <button className="btn secondary" type="button" onClick={() => setMode("inperson")}>Hand over phone to sign</button>
        {current.tokenActive ? <button className="btn secondary" type="button" onClick={cancelLink}>Cancel link</button> : null}
      </div>
    </Drawer>
  );
}
