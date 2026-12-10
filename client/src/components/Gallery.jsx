import { tonsInput, tonsText } from "../tons.js";
import { poText } from "../po.js";
import { useState } from "react";
import { api } from "../api.js";
import { shrinkPhoto } from "../image.js";
import { PHOTO_LABELS, formatStamp } from "../model.js";

export function Gallery({ attachments = [], onOpen }) {
  const [open, setOpen] = useState(null);
  if (!attachments.length && !onOpen) return null;
  return (
    <div>
      <div className="gallery">
        {attachments.map((file) => (
          <button key={file.id} type="button" onClick={() => setOpen(file)} aria-label={`Open ${file.kind === "weight_ticket" ? "scale ticket" : "photo"} ${file.dumpsterNumber || ""}`}>
            <img src={file.url} alt="" />
          </button>
        ))}
      </div>
      {open ? (
        <div className="lightbox" onClick={() => setOpen(null)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <img src={open.url} alt={open.caption || "Attachment"} />
            <p><strong>{open.kind === "weight_ticket" ? `Ticket ${open.ticketNumber || ""}` : open.photoLabel || "Photo"}</strong> {open.dumpsterNumber ? `· can ${open.dumpsterNumber}` : ""}</p>
            {open.poNumber || open.siteLabel ? <p>{open.siteLabel || ""}{open.siteLabel && open.poNumber ? " · " : ""}{open.poNumber ? <strong>{poText(open.poNumber)}</strong> : null}</p> : null}
            {open.caption ? <p>{open.caption}</p> : null}
            {open.takenAt ? <p>Stamped {formatStamp(open.takenAt)}{open.gpsLat != null ? ` · ${Number(open.gpsLat).toFixed(5)}, ${Number(open.gpsLng).toFixed(5)}` : " · GPS off"}</p> : null}
            {open.kind === "weight_ticket" ? (
              <p>Gross {tonsText(open.grossTons, open.grossLb)} · Tare {tonsText(open.tareTons, open.tareLb)} · Net <strong>{tonsText(open.netTons, open.netLb)}</strong> · Ticket fee {open.ticketFee ?? "—"} {open.facilityName ? `· ${open.facilityName}` : ""}</p>
            ) : null}
            <button className="btn secondary" type="button" onClick={() => setOpen(null)}>Close</button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function Uploader({ kind = "photo", jobId, dumpsterId, inspectionId, dumpTripId, facilities = [], onDone, camera = false }) {
  const [caption, setCaption] = useState("");
  const [photoLabel, setPhotoLabel] = useState("before");
  const [ticketNumber, setTicketNumber] = useState("");
  const [facilityId, setFacilityId] = useState(facilities[0]?.id || "");
  const [grossTons, setGross] = useState("");
  const [tareTons, setTare] = useState("");
  const [netTons, setNet] = useState("");
  const [ticketFee, setFee] = useState("");
  const [file, setFile] = useState("");
  const [reading, setReading] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function onFile(event) {
    setError("");
    const input = event.target;
    const chosen = input.files?.[0];
    if (!chosen) return;
    try {
      setReading("Preparing photo…");
      // Tickets keep more detail so the numbers stay readable.
      const dataUrl = await shrinkPhoto(chosen, kind === "weight_ticket" ? { max: 2400, quality: 0.85 } : { max: 2000, quality: 0.8 });
      input.value = "";
      setReading("");
      setFile(dataUrl);
      if (kind !== "weight_ticket") return;
      setReading("Reading the ticket…");
      try {
        const result = await api("/api/ocr", { method: "POST", body: { file: dataUrl } });
        const fields = result.fields || {};
        if (result.ok && fields.found) {
          if (fields.ticketNumber) setTicketNumber(fields.ticketNumber);
          if (fields.facilityId) setFacilityId(fields.facilityId);
          setGross(tonsInput(fields.grossTons, fields.grossLb));
          setTare(tonsInput(fields.tareTons, fields.tareLb));
          setNet(tonsInput(fields.netTons, fields.netLb));
          if (fields.ticketFee != null) setFee(String(fields.ticketFee));
          setReading("Check the numbers, then save. This is the fee printed on the ticket, not a customer charge.");
        } else {
          setReading(result.error || "Couldn't read that ticket. Type the numbers.");
        }
      } catch {
        setReading("Couldn't read that ticket. Type the numbers.");
      }
    } catch (err) {
      input.value = "";
      setReading("");
      setError(err.message);
    }
  }

  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      if (!file) throw new Error("Add a photo first.");
      await api("/api/attachments", {
        method: "POST",
        body: {
          kind, jobId, dumpsterId, inspectionId, dumpTripId, file, caption, photoLabel,
          ticketNumber, facilityId: facilityId || null, grossTons, tareTons, netTons, ticketFee,
        },
      });
      setFile("");
      setCaption("");
      onDone?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save}>
      {error ? <p className="error">{error}</p> : null}
      <div className="row-actions">
        <label className="btn secondary tiny">{camera ? "Take photo" : "Add photo"}
          <input type="file" accept="image/*" capture={camera ? "environment" : undefined} hidden onChange={onFile} />
        </label>
        {camera ? <label className="btn secondary tiny">Library<input type="file" accept="image/*" hidden onChange={onFile} /></label> : null}
      </div>
      {file ? <img src={file} alt="" style={{ width: 120, marginTop: 8, borderRadius: 8 }} /> : null}
      {reading ? <p className="muted">{reading}</p> : null}
      {kind === "weight_ticket" ? (
        <>
          <label className="field">Ticket #<input value={ticketNumber} onChange={(e) => setTicketNumber(e.target.value)} /></label>
          <label className="field">Facility
            <select value={facilityId} onChange={(e) => setFacilityId(e.target.value)}>
              <option value="">Unknown</option>
              {facilities.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          </label>
          <label className="field">Gross (tons)<input inputMode="decimal" value={grossTons} placeholder="e.g. 15.78" onChange={(e) => setGross(e.target.value)} /></label>
          <label className="field">Tare (tons)<input inputMode="decimal" value={tareTons} placeholder="e.g. 12.33" onChange={(e) => setTare(e.target.value)} /></label>
          <label className="field">Net (tons)<input inputMode="decimal" value={netTons} placeholder={grossTons && tareTons && Number.isFinite(grossTons - tareTons) ? (grossTons - tareTons).toFixed(2) : "e.g. 3.45"} onChange={(e) => setNet(e.target.value)} /></label>
          <label className="field">Fee printed on the ticket<input inputMode="decimal" value={ticketFee} onChange={(e) => setFee(e.target.value)} /></label>
        </>
      ) : (
        <label className="field">What is this
          <select value={photoLabel} onChange={(e) => setPhotoLabel(e.target.value)}>
            {PHOTO_LABELS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </label>
      )}
      <label className="field">Caption<input value={caption} onChange={(e) => setCaption(e.target.value)} /></label>
      <button className="btn" type="submit" disabled={busy || !file}>{busy ? "Saving…" : "Save file"}</button>
    </form>
  );
}
