import { useEffect, useMemo, useRef, useState } from "react";
import SignaturePad from "./SignaturePad.jsx";
import { certificationLabel, formatFullStamp, formatStamp } from "../model.js";

export const CERT_TEXT = "I have inspected this vehicle and the above is accurate";
export const ESIGN_TEXT = "I agree to sign this report electronically, and my drawn signature has the same effect as a handwritten one.";

// Shrinks a camera photo so a whole report with photos still syncs on a weak signal.
export function downscalePhoto(file, max = 1280, quality = 0.72) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read that photo."));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => resolve(reader.result);
      img.onload = () => {
        const scale = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement("canvas");
        c.width = Math.round(img.width * scale);
        c.height = Math.round(img.height * scale);
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
        resolve(c.toDataURL("image/jpeg", quality));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

function draftKey(truckId, date) {
  return `dvir-draft:${truckId}:${date}`;
}

function loadDraft(key) {
  try {
    return JSON.parse(localStorage.getItem(key) || "null");
  } catch {
    return null;
  }
}

function groupSections(checklist) {
  const sections = [];
  const byId = new Map();
  for (const item of checklist) {
    const id = item.sectionId || "none";
    if (!byId.has(id)) {
      const section = { id, name: item.sectionName || "Other items", items: [] };
      byId.set(id, section);
      sections.push(section);
    }
    byId.get(id).items.push(item);
  }
  return sections;
}

// The driver's DVIR (49 CFR 396.11 / 396.13): Pass or Fail on every item, defect notes, signature.
export function DvirForm({ truck, checklist, review = [], driverName, date, tz, onSubmit }) {
  const key = draftKey(truck.truckId, date);
  const draft = useRef(loadDraft(key)).current;
  const clientId = useRef(draft?.clientId || (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`)).current;
  const sections = useMemo(() => groupSections(checklist), [checklist]);
  const [answers, setAnswers] = useState(() => {
    const out = {};
    for (const item of checklist) out[item.id] = draft?.answers?.[item.id] || { result: null, note: "", oos: false, photos: [] };
    return out;
  });
  const [open, setOpen] = useState(() => ({ [sections[0]?.id]: true }));
  const [odometer, setOdometer] = useState(draft?.odometer || "");
  const [notes, setNotes] = useState(draft?.notes || "");
  const [confirmed, setConfirmed] = useState(false);
  const [signature, setSignature] = useState(null);
  const [reviewOk, setReviewOk] = useState(false);
  const [reviewSig, setReviewSig] = useState(null);
  const [gps, setGps] = useState(null);
  const [gpsState, setGpsState] = useState("looking");
  const [now, setNow] = useState(() => new Date());
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [attempted, setAttempted] = useState(false);

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!navigator.geolocation) { setGpsState("unavailable"); return; }
    navigator.geolocation.getCurrentPosition(
      (pos) => { setGps({ lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy }); setGpsState("ok"); },
      () => setGpsState("unavailable"),
      { timeout: 8000, maximumAge: 60000 },
    );
  }, []);
  // Keep the answers (not the photos or signatures) if the phone reloads mid-inspection.
  useEffect(() => {
    const slim = Object.fromEntries(Object.entries(answers).map(([id, a]) => [id, { ...a, photos: [] }]));
    try { localStorage.setItem(key, JSON.stringify({ clientId, answers: slim, odometer, notes })); } catch { /* storage full */ }
  }, [answers, odometer, notes]);

  useEffect(() => { setError(""); }, [answers, odometer, confirmed, signature, reviewOk, reviewSig]);

  const total = checklist.length;
  const answered = checklist.filter((item) => answers[item.id]?.result).length;
  const failed = checklist.filter((item) => answers[item.id]?.result === "fail");
  const oosCount = failed.filter((item) => item.unsafeIfFailed || answers[item.id]?.oos).length;

  function set(itemId, patch) {
    setAnswers((cur) => ({ ...cur, [itemId]: { ...cur[itemId], ...patch } }));
  }
  function markSectionPass(section) {
    setAnswers((cur) => {
      const next = { ...cur };
      for (const item of section.items) if (!next[item.id]?.result) next[item.id] = { ...next[item.id], result: "pass" };
      return next;
    });
  }
  async function addPhoto(itemId, file) {
    if (!file) return;
    try {
      const photo = await downscalePhoto(file);
      setAnswers((cur) => ({ ...cur, [itemId]: { ...cur[itemId], photos: [...(cur[itemId].photos || []), photo].slice(0, 4) } }));
    } catch (err) {
      setError(err.message);
    }
  }

  function problem() {
    const missing = checklist.find((item) => !answers[item.id]?.result);
    if (missing) return { text: `Mark Pass or Fail for every item (${total - answered} left).`, section: missing.sectionId || "none", id: `dvir-item-${missing.id}` };
    const noNote = failed.find((item) => !answers[item.id]?.note?.trim());
    if (noNote) return { text: `Describe the defect on "${noNote.label}".`, section: noNote.sectionId || "none", id: `dvir-item-${noNote.id}` };
    if (!/^\d+$/.test(String(odometer).trim())) return { text: "Enter the odometer reading in whole miles.", id: "dvir-odometer" };
    if (review.length && !reviewSig) return { text: "Sign to acknowledge the last report's defects and repair certification.", id: "dvir-review" };
    if (review.length && !reviewOk) return { text: "Check the box to confirm you reviewed the last report.", id: "dvir-review" };
    if (!signature) return { text: "Sign the report with your finger.", id: "dvir-sign" };
    if (!confirmed) return { text: "Check the certification box to submit.", id: "dvir-sign" };
    return null;
  }

  async function submit(event) {
    event.preventDefault();
    setAttempted(true);
    const issue = problem();
    if (issue) {
      setError(issue.text);
      if (issue.section) setOpen((cur) => ({ ...cur, [issue.section]: true }));
      setTimeout(() => document.getElementById(issue.id)?.scrollIntoView({ behavior: "smooth", block: "center" }), 60);
      return;
    }
    setError("");
    setBusy(true);
    try {
      await onSubmit({
        clientId,
        odometer: Number(String(odometer).trim()),
        notes,
        confirmed: true,
        signatureImage: signature,
        performedAt: new Date().toISOString(),
        submittedOffline: !navigator.onLine,
        gps,
        reviewedDefectIds: review.map((d) => d.id),
        reviewConfirmed: review.length ? true : undefined,
        reviewSignatureImage: review.length ? reviewSig : undefined,
        results: checklist.map((item) => {
          const a = answers[item.id];
          return {
            itemId: item.id,
            result: a.result,
            note: a.result === "fail" ? a.note.trim() : "",
            outOfService: a.result === "fail" && (item.unsafeIfFailed || !!a.oos),
            photos: a.result === "fail" ? a.photos || [] : [],
          };
        }),
      }, {
        oosLabels: failed.filter((item) => item.unsafeIfFailed || answers[item.id]?.oos).map((item) => item.label),
        defectCount: failed.length,
      });
      try { localStorage.removeItem(key); } catch { /* ignore */ }
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const outcome = failed.length ? "Defects found" : answered === total ? "No defects" : "In progress";
  return (
    <form className="dvir panel" onSubmit={submit} noValidate>
      <div className="dvir-title">
        <span className="dvir-kicker">DOT pre-trip inspection (DVIR, 49 CFR 396)</span>
        <h2>{truck.truckName}</h2>
      </div>

      <dl className="dvir-meta">
        <div><dt>Driver</dt><dd>{driverName}</dd></div>
        <div><dt>Date and time (Pacific)</dt><dd>{formatFullStamp(now.toISOString(), tz)}</dd></div>
        <div><dt>GPS</dt><dd>{gpsState === "ok" ? `${gps.lat.toFixed(5)}, ${gps.lng.toFixed(5)}` : gpsState === "looking" ? "Looking…" : "Not available"}</dd></div>
      </dl>
      <label className="field" id="dvir-odometer">
        <span>Odometer (miles) *</span>
        <input inputMode="numeric" pattern="[0-9]*" value={odometer} onChange={(e) => setOdometer(e.target.value.replace(/[^0-9]/g, ""))} placeholder="e.g. 128450" aria-invalid={attempted && !odometer} />
      </label>

      {review.length ? (
        <section className="dvir-review" id="dvir-review" aria-label="Last report's defects">
          <h3>Last report: defects to review</h3>
          <p className="muted">Before you drive, read the defects from this truck's earlier report and the repair certification (49 CFR 396.13). Then sign.</p>
          {review.map((d) => (
            <div key={d.id} className={`dvir-prior ${d.status === "open" ? "open" : "closed"}`}>
              <strong>{d.itemLabel}</strong>
              {d.outOfService ? <span className="chip failed">Out of service</span> : null}
              <div className="muted">Reported {d.reportDate || ""}{d.reportDriver ? ` by ${d.reportDriver}` : ""}: {d.notes}</div>
              <div className={d.status === "open" ? "dvir-prior-state open" : "dvir-prior-state"}>
                {d.status === "open"
                  ? "Not certified repaired yet."
                  : `${certificationLabel(d)} · ${d.certName} (${d.certRole === "mechanic" ? "mechanic" : "office"}) · ${formatStamp(d.repairedAt, tz)}${d.repairNotes ? ` · ${d.repairNotes}` : ""}`}
              </div>
            </div>
          ))}
          <label className="check-row"><input type="checkbox" checked={reviewOk} onChange={(e) => setReviewOk(e.target.checked)} /> I reviewed the last report and its repair certification.</label>
          <SignaturePad name="review-signature" label="Sign to acknowledge the last report" onChange={setReviewSig} height={120} />
        </section>
      ) : null}

      <div className="dvir-progress" role="status">
        <strong>{answered} of {total} answered</strong>
        <span className={failed.length ? "chip failed" : answered === total ? "chip done" : "chip"}>{outcome}</span>
        {oosCount ? <span className="chip failed">{oosCount} out of service</span> : null}
        <div className="dvir-bar"><i style={{ width: `${total ? (answered / total) * 100 : 0}%` }} /></div>
      </div>

      {sections.map((section) => {
        const done = section.items.filter((item) => answers[item.id]?.result).length;
        const bad = section.items.filter((item) => answers[item.id]?.result === "fail").length;
        const isOpen = !!open[section.id];
        const remaining = section.items.length - done;
        return (
          <section key={section.id} className={`dvir-section${isOpen ? " open" : ""}`}>
            <button type="button" className="dvir-section-head" aria-expanded={isOpen} onClick={() => setOpen((cur) => ({ ...cur, [section.id]: !cur[section.id] }))}>
              <span className="dvir-section-name">{section.name}</span>
              <span className="dvir-section-count">{bad ? <b className="bad">{bad} fail</b> : null} {done}/{section.items.length}</span>
              <span className="dvir-caret" aria-hidden="true">{isOpen ? "–" : "+"}</span>
            </button>
            {isOpen ? (
              <div className="dvir-section-body">
                {remaining > 0 ? (
                  <button type="button" className="btn tiny secondary dvir-markall" onClick={() => markSectionPass(section)}>
                    Mark all remaining Pass in this section ({remaining})
                  </button>
                ) : null}
                {section.items.map((item) => {
                  const a = answers[item.id] || {};
                  const unanswered = attempted && !a.result;
                  return (
                    <div key={item.id} id={`dvir-item-${item.id}`} className={`dvir-item${a.result ? ` ${a.result}` : ""}${unanswered ? " unanswered" : ""}`}>
                      <div className="dvir-item-text">
                        <strong>{item.label}</strong>
                        {item.unsafeIfFailed ? <span className="chip failed dvir-oos-tag">Out of service if failed</span> : null}
                        {item.details ? <div className="muted">{item.details}</div> : null}
                      </div>
                      <div className="dvir-pf" role="group" aria-label={`${item.label}: Pass or Fail`}>
                        <button type="button" className={`pf-btn pass${a.result === "pass" ? " on" : ""}`} aria-pressed={a.result === "pass"} onClick={() => set(item.id, { result: "pass" })}>Pass</button>
                        <button type="button" className={`pf-btn fail${a.result === "fail" ? " on" : ""}`} aria-pressed={a.result === "fail"} onClick={() => set(item.id, { result: "fail" })}>Fail</button>
                      </div>
                      {a.result === "fail" ? (
                        <div className="dvir-defect">
                          <label className="field">
                            <span>What is wrong? *</span>
                            <textarea value={a.note} onChange={(e) => set(item.id, { note: e.target.value })} placeholder="Describe the defect" aria-invalid={attempted && !a.note?.trim()} />
                          </label>
                          {item.unsafeIfFailed ? (
                            <p className="dvir-oos-note">Out of service. This item makes the truck unsafe to drive, so loads stay locked until it is certified repaired.</p>
                          ) : (
                            <label className="check-row dvir-oos-toggle">
                              <input type="checkbox" checked={!!a.oos} onChange={(e) => set(item.id, { oos: e.target.checked })} />
                              <span>Out-of-service / unsafe to drive</span>
                            </label>
                          )}
                          <div className="dvir-photos">
                            {(a.photos || []).map((photo, i) => (
                              <span key={i} className="dvir-thumb"><img src={photo} alt={`Defect photo ${i + 1}`} /><button type="button" aria-label="Remove photo" onClick={() => set(item.id, { photos: a.photos.filter((_, j) => j !== i) })}>×</button></span>
                            ))}
                            {(a.photos || []).length < 4 ? (
                              <label className="btn tiny secondary dvir-photo-btn">Add photo
                                <input type="file" accept="image/*" capture="environment" hidden onChange={(e) => { addPhoto(item.id, e.target.files?.[0]); e.target.value = ""; }} />
                              </label>
                            ) : null}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}
          </section>
        );
      })}

      <label className="field">
        <span>Remarks (optional)</span>
        <textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Anything else about the truck" />
      </label>

      <section className="dvir-cert" id="dvir-sign">
        <h3>Driver certification</h3>
        <label className="check-row dvir-cert-check">
          <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
          <span>{CERT_TEXT}.</span>
        </label>
        <p className="muted dvir-esign">{ESIGN_TEXT}</p>
        <SignaturePad name="driver-signature" label={`Signature: ${driverName}`} onChange={setSignature} />
        <div className="dvir-result">Result: <strong className={failed.length ? "bad" : ""}>{failed.length ? `Defects found (${failed.length})` : answered === total ? "No defects" : "Answer every item"}</strong></div>
      </section>

      {error ? <p className="error" role="alert">{error}</p> : null}
      <button className="btn block dvir-submit" type="submit" disabled={busy}>{busy ? "Submitting…" : "Sign and submit DVIR"}</button>
    </form>
  );
}
