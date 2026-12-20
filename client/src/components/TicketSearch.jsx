import { tonsText } from "../tons.js";
import { poText } from "../po.js";
import { useEffect, useRef, useState } from "react";
import { api } from "../api.js";
import { jobLabel } from "../model.js";

export default function TicketSearch({ onPick, autoFocus = false, onEscape }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState(null);
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  useEffect(() => {
    if (!q.trim()) { setResults(null); return undefined; }
    const id = setTimeout(() => {
      api(`/api/tickets/search?q=${encodeURIComponent(q.trim())}`).then((d) => setResults(d.results)).catch(() => setResults([]));
    }, 300);
    return () => clearTimeout(id);
  }, [q]);
  useEffect(() => {
    const close = (e) => { if (box.current && !box.current.contains(e.target)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);
  return (
    <div className="ticket-search" ref={box}>
      <input
        className="search"
        type="search"
        placeholder="Ticket #, PO # or site"
        aria-label="Search by ticket number, PO number or site name"
        value={q}
        onFocus={() => setOpen(true)}
        onChange={(e) => { setQ(e.target.value); setOpen(true); }}
        autoFocus={autoFocus}
        onKeyDown={(e) => { if (e.key === "Escape" && onEscape) { e.stopPropagation(); onEscape(); } }}
      />
      {open && q.trim() ? (
        <div className="ticket-results" role="listbox">
          {results === null ? <p className="muted">Searching…</p> : null}
          {results && !results.length ? <p className="muted">No ticket, PO or site matches “{q}”.</p> : null}
          {(results || []).map((r) => (
            <button key={r.attachmentId} type="button" className="ticket-result" onClick={() => { setOpen(false); setQ(""); onPick(r); }}>
              <img src={r.url} alt="" />
              <span>
                <strong>Ticket #{r.ticketNumber || "—"}{r.poNumber ? ` · ${poText(r.poNumber)}` : ""}</strong>
                {r.siteLabel ? <span>{r.siteLabel}</span> : null}
                <span>{r.customerName || "No customer"}{r.scheduledDate ? ` · ${r.scheduledDate}` : ""}{r.jobType ? ` · ${jobLabel(r.jobType)}` : ""}</span>
                <span className="muted">{r.netLb != null || r.netTons != null ? `${tonsText(r.netTons, r.netLb)} net` : ""}{r.jobId ? "" : " · not linked to a job"}</span>
              </span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
