import { poText } from "../po.js";
import { useEffect, useState } from "react";
import { api } from "../api.js";
import { jobLabel } from "../model.js";
import PlacementPicker from "../components/PlacementPicker.jsx";
import { placementPayload } from "../placement.js";

export default function CustomerRequest({ token }) {
  const [job, setJob] = useState(null);
  const [error, setError] = useState("");
  const [kind, setKind] = useState("early_pickup");
  const [extraDays, setExtraDays] = useState("7");
  const [note, setNote] = useState("");
  const [poNumber, setPoNumber] = useState("");
  const [placement, setPlacement] = useState({ placementLat: null, placementLng: null, placementNote: "" });
  const [sent, setSent] = useState(false);
  useEffect(() => {
    api(`/api/public/jobs/${token}`).then((d) => {
      setJob(d.job);
      setPlacement({
        placementLat: d.job?.placementLat ?? null,
        placementLng: d.job?.placementLng ?? null,
        placementNote: d.job?.placementNote || "",
      });
    }).catch((err) => setError(err.message));
  }, [token]);
  async function submit(event) {
    event.preventDefault();
    setError("");
    try {
      await api(`/api/public/jobs/${token}/requests`, { method: "POST", body: { kind, extraDays: Number(extraDays), note, poNumber: poNumber.trim(), ...placementPayload(placement) } });
      setSent(true);
    } catch (err) {
      setError(err.message);
    }
  }
  return (
    <main className="page" style={{ maxWidth: 560, margin: "0 auto" }}>
      <h1 style={{ margin: 0, lineHeight: 0 }}><img className="customer-brand" src="/brand/hiap-logo.png" alt="Haul It All Pros" width="220" height="76" /></h1>
      {error ? <p className="error">{error}</p> : null}
      {!job ? <p>Loading…</p> : (
        <>
          <p>{job.customerName}<br />{job.address}<br />{jobLabel(job.jobType)}{job.dumpsterNumber ? ` · can ${job.dumpsterNumber}` : ""}{job.siteLabel ? <><br />Job site: {job.siteLabel}</> : null}{job.poNumber ? <><br />{poText(job.poNumber)}</> : null}</p>
          {sent ? <p className="banner">Request sent. The office will follow up. Nothing is texted or emailed from here.</p> : (
            <form onSubmit={submit}>
              <div className="seg">
                <button type="button" aria-pressed={kind === "early_pickup"} onClick={() => setKind("early_pickup")}>Early pickup</button>
                <button type="button" aria-pressed={kind === "extra_days"} onClick={() => setKind("extra_days")}>Extra days</button>
                <button type="button" aria-pressed={kind === "swap"} onClick={() => setKind("swap")}>Swap</button>
              </div>
              {kind === "extra_days" ? <label className="field">Extra days<input value={extraDays} onChange={(e) => setExtraDays(e.target.value)} /></label> : null}
              {job.address ? <label className="field">PO # for this request (optional)<input value={poNumber} onChange={(e) => setPoNumber(e.target.value)} maxLength={60} placeholder={job.poNumber || "Optional"} /></label> : null}
              <label className="field">Note<textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} /></label>
              <PlacementPicker
                publicLookup
                customerWording
                address={job.address}
                placementLat={placement.placementLat}
                placementLng={placement.placementLng}
                placementNote={placement.placementNote}
                knownLat={job.lat}
                knownLng={job.lng}
                onChange={setPlacement}
              />
              <button className="btn" type="submit">Send request</button>
            </form>
          )}
        </>
      )}
    </main>
  );
}
