import { useEffect, useState } from "react";
import { api } from "../api.js";
import { Drawer } from "../components/Shell.jsx";
import CompanySign from "./CompanySign.jsx";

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
  const [q, setQ] = useState("");
  const [board, setBoard] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(null);
  const load = () => api(`/api/contracts/status?filter=${encodeURIComponent(filter)}&q=${encodeURIComponent(q)}`).then(setBoard).catch((e) => setError(e.message));
  useEffect(() => { load(); }, [filter, q]);

  async function setKind(row, customerKind) {
    setError("");
    try {
      await api(`/api/customers/${row.customerId}`, { method: "PATCH", body: { customerKind } });
      load();
    } catch (e) { setError(e.message); }
  }

  async function ready(row) {
    setError("");
    try {
      if (row.customerKind === "not_set") {
        setError("Mark this customer as a contractor or a homeowner first.");
        return;
      }
      if (row.customerKind === "homeowner" && !row.jobId) {
        setError("A homeowner contract is for one job. Open the job to get that contract ready.");
        return;
      }
      const out = await api("/api/contracts", { method: "POST", body: { customerId: row.customerId, jobId: row.jobId, customerKind: row.customerKind } });
      if (out.warning) setError(out.warning);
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
          <p>Upcoming jobs, cans on site, and anything waiting on a signature or about to expire.</p>
        </div>
      </div>
      {error ? <p className="error">{error}</p> : null}
      <input className="search" placeholder="Search customer name" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="seg wrap">
        {FILTERS.map(([id, label]) => (
          <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}</button>
        ))}
      </div>
      <div className="list" style={{ marginTop: 12 }}>
        {(board?.rows || []).map((row) => (
          <article key={`${row.customerId}-${row.jobId || "c"}`} className="can">
            <strong>{row.customerName}</strong>
            <div className="muted">{row.customerKind === "contractor" ? "Contractor · yearly" : row.customerKind === "homeowner" ? (String(row.jobLabel || "").startsWith("Repeating job") ? "Homeowner · this repeat" : "Homeowner · each job") : "Type not set"}</div>
            {row.jobLabel ? <div className="muted">{row.jobLabel}</div> : null}
            <div><span className={`chip status-${row.status}`}>{row.statusLabel}</span></div>
            {row.customerKind === "not_set" ? (
              <div className="row-actions">
                <button className="btn tiny" type="button" onClick={() => setKind(row, "contractor")}>Contractor</button>
                <button className="btn tiny" type="button" onClick={() => setKind(row, "homeowner")}>Homeowner</button>
              </div>
            ) : null}
            <div className="row-actions">
              <button className="btn tiny" type="button" onClick={() => ready(row)}>Get contract ready</button>
              {row.contractId && row.status === "needs_company" ? <button className="btn tiny" type="button" onClick={() => setBusy({ companyId: row.contractId })}>Sign for company</button> : null}
              {row.contractId && row.current ? <a className="btn tiny secondary" href={`/api/contracts/${row.contractId}/pdf`} target="_blank" rel="noreferrer">View PDF</a> : null}
              {row.contractId && row.current ? <SharePdf contractId={row.contractId} /> : null}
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

function SharePdf({ contractId }) {
  const [note, setNote] = useState("");
  async function share() {
    setNote("");
    try {
      const res = await fetch(`/api/contracts/${contractId}/pdf`);
      const blob = await res.blob();
      const file = new File([blob], "signed-contract.pdf", { type: "application/pdf" });
      if (navigator.canShare?.({ files: [file] })) {
        try {
          await navigator.share({ files: [file], title: "Signed contract" });
          return;
        } catch (err) {
          if (err?.name === "AbortError") { setNote("Share canceled."); return; }
        }
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "signed-contract.pdf";
      a.click();
      setNote("PDF ready to save or send yourself.");
    } catch {
      setNote("Could not open the PDF. Use View PDF.");
    }
  }
  return (
    <>
      <button className="btn tiny secondary" type="button" onClick={share}>Share PDF</button>
      {note ? <span className="muted">{note}</span> : null}
    </>
  );
}

export function PacketSheet({ contract, onClose }) {
  const [link, setLink] = useState("");
  const [note, setNote] = useState("");
  const [current, setCurrent] = useState(contract);
  async function makeLink() {
    const out = await api(`/api/contracts/${current.id}/link`, { method: "POST", body: {} });
    const url = `${window.location.origin}${out.urlPath}`;
    setLink(url);
    setCurrent(out.contract);
    setNote("Send this link yourself. The app does not message the customer.");
    if (navigator.share) {
      try {
        await navigator.share({ title: "Haul It All Pros contract", url });
        setNote("Shared from this phone. The link is still below if you need it again.");
      } catch (err) {
        if (err?.name === "AbortError") setNote("Share canceled. The link is below.");
        else setNote("Could not open the share sheet. Copy the link below.");
      }
    }
  }
  async function copyLink() {
    try {
      await navigator.clipboard.writeText(link);
      setNote("Link copied. Send it yourself.");
    } catch {
      setNote("Copy failed. Press and hold the link to copy it.");
    }
  }
  async function cancelLink() {
    const out = await api(`/api/contracts/${current.id}/link/cancel`, { method: "POST", body: {} });
    setCurrent(out.contract);
    setLink("");
    setNote("Link canceled.");
  }
  if (current.status === "needs_company") {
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
      {link ? (
        <div className="share-link">
          <p style={{ wordBreak: "break-all" }}>{link}</p>
          <button className="btn secondary" type="button" onClick={copyLink}>Copy link</button>
        </div>
      ) : null}
      <div className="stack">
        <button className="btn" type="button" onClick={makeLink}>Share signing link</button>
        <button className="btn secondary" type="button" onClick={() => { window.location.assign(`/sign-here/${current.id}`); }}>Hand over phone to sign</button>
        {current.tokenActive ? <button className="btn secondary" type="button" onClick={cancelLink}>Cancel link</button> : null}
      </div>
    </Drawer>
  );
}
