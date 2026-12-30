import { useEffect, useState } from "react";
import { api } from "../api.js";
import PlacementView from "../components/PlacementView.jsx";

// Office inbox for online booking requests. Accepting only opens a prefilled new-job form; nothing books by itself.
export default function Requests({ onDraftJob }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const load = () => api("/api/booking-requests").then((d) => { setData(d); setError(""); }).catch((e) => setError(e.message));
  useEffect(() => {
    load();
    const onSync = () => load();
    window.addEventListener("haul:sync", onSync);
    return () => window.removeEventListener("haul:sync", onSync);
  }, []);
  async function accept(r) {
    setBusy(r.id);
    try {
      const out = await api(`/api/booking-requests/${r.id}/accept`, { method: "POST", body: {} });
      onDraftJob?.(out.draft);
    } catch (e) { setError(e.message); } finally { setBusy(""); load(); }
  }
  async function decline(r) {
    if (!window.confirm(`Decline the request from ${r.name}?`)) return;
    setBusy(r.id);
    try { await api(`/api/booking-requests/${r.id}/decline`, { method: "POST", body: {} }); } catch (e) { setError(e.message); } finally { setBusy(""); load(); }
  }
  const when = (iso) => new Date(iso).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
  const fresh = data?.requests.filter((r) => r.status === "new") || [];
  const handled = data?.requests.filter((r) => r.status !== "new") || [];
  const card = (r) => (
    <article key={r.id} className="can booking-card">
      <div className="row-actions">
        <strong>{r.name}</strong>
        <span className={`chip ${r.status === "new" ? "scheduled" : r.status === "accepted" ? "done" : "cancelled"}`}>{r.status === "new" ? "New" : r.status === "accepted" ? "Accepted" : "Declined"}</span>
      </div>
      <div>{r.address}</div>
      <div className="muted">{[r.phone, r.email].filter(Boolean).join(" · ")}</div>
      <div>{r.sizeYards ? `${r.sizeYards} yard` : "Size not sure"}{r.desiredDate ? ` · wants ${r.desiredDate}` : ""}</div>
      {r.notes ? <p className="booking-notes">{r.notes}</p> : null}
      {(r.placementLat != null && r.placementLng != null) || r.placementNote ? <PlacementView job={r} compact /> : null}
      <div className="muted">Received {when(r.createdAt)}{r.jobId ? " · job created" : ""}</div>
      {r.status === "new" ? (
        <div className="row-actions">
          <button className="btn" type="button" disabled={busy === r.id} onClick={() => accept(r)}>Accept → job draft</button>
          <button className="btn secondary" type="button" disabled={busy === r.id} onClick={() => decline(r)}>Decline</button>
        </div>
      ) : r.status === "accepted" && !r.jobId ? (
        <button className="btn secondary tiny" type="button" disabled={busy === r.id} onClick={() => accept(r)}>Open job draft again</button>
      ) : null}
    </article>
  );
  return (
    <div className="requests-page">
      <div className="page-head"><div><h1>Requests</h1><p>Online booking requests from the public request page. Accepting opens a new job draft for you to check and save. Nothing is booked automatically.</p></div></div>
      {error ? <p className="error">{error}</p> : null}
      {!data ? <p className="loading">Loading requests…</p> : (
        <>
          <h2 className="section-title">New ({fresh.length})</h2>
          <div className="list">{fresh.map(card)}{!fresh.length ? <p className="muted">No new requests.</p> : null}</div>
          {handled.length ? <><h2 className="section-title">Handled</h2><div className="list">{handled.map(card)}</div></> : null}
        </>
      )}
    </div>
  );
}
