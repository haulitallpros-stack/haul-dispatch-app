import { useState } from "react";
import PlacementPicker from "../components/PlacementPicker.jsx";
import { clearPinIfAddressMoved, placementPayload } from "../placement.js";

// Public booking request page (/request). Shows no existing data: sizes are a fixed list, nothing is loaded from the app.
const SIZES = [10, 15, 20, 30, 40];

export default function BookingRequest() {
  const [form, setForm] = useState({ name: "", phone: "", email: "", address: "", sizeYards: "", desiredDate: "", notes: "", website: "", placementLat: null, placementLng: null, placementNote: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);
  const [lookupNonce, setLookupNonce] = useState(0);
  const [pinClearedNotice, setPinClearedNotice] = useState("");
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  function changeAddress(e) {
    const nextAddress = e.target.value;
    setForm((f) => {
      const moved = clearPinIfAddressMoved(f.address, nextAddress, f);
      if (moved.cleared) setPinClearedNotice("The placement pin was cleared because the address changed. The note is still here.");
      else setPinClearedNotice("");
      return { ...f, address: nextAddress, placementLat: moved.placementLat, placementLng: moved.placementLng, placementNote: moved.placementNote };
    });
  }
  async function submit(e) {
    e.preventDefault();
    setError("");
    if (!form.name.trim()) return setError("Please enter your name.");
    if (!form.phone.trim() && !form.email.trim()) return setError("Please give us a phone number or email.");
    if (!form.address.trim()) return setError("Please enter the address where the dumpster goes.");
    setBusy(true);
    try {
      const res = await fetch("/api/public/booking-requests", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...form, ...placementPayload(form) }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Couldn't send your request. Please try again.");
      setSent(true);
    } catch (err) {
      setError(err.message || "Couldn't send your request. Please try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="booking">
      <header className="booking-head">
        <img src="/brand/hiap-logo.png" alt="Haul It All Pros" width="140" height="49" />
        <h1>Request a dumpster</h1>
        <p>Tell us what you need. We'll get back to you to confirm. Sending this form doesn't book anything yet.</p>
      </header>
      {sent ? (
        <section className="panel booking-done" role="status">
          <h2>Thanks! We got your request.</h2>
          <p>We'll contact you to confirm availability and details.</p>
        </section>
      ) : (
        <form className="panel booking-form" onSubmit={submit} noValidate>
          <label className="field">Name *<input value={form.name} onChange={set("name")} autoComplete="name" maxLength={120} required /></label>
          <label className="field">Phone<input type="tel" value={form.phone} onChange={set("phone")} autoComplete="tel" maxLength={40} /></label>
          <label className="field">Email<input type="email" value={form.email} onChange={set("email")} autoComplete="email" maxLength={160} /></label>
          <label className="field">Address where the dumpster goes *<input value={form.address} onChange={changeAddress} onBlur={() => setLookupNonce((n) => n + 1)} autoComplete="street-address" maxLength={240} required /></label>
          <PlacementPicker
            publicLookup
            customerWording
            address={form.address}
            placementLat={form.placementLat}
            placementLng={form.placementLng}
            placementNote={form.placementNote}
            lookupNonce={lookupNonce}
            pinClearedNotice={pinClearedNotice}
            onChange={(next) => setForm((f) => ({ ...f, ...next }))}
          />
          <label className="field">Dumpster size
            <select value={form.sizeYards} onChange={set("sizeYards")}>
              <option value="">Not sure</option>
              {SIZES.map((s) => <option key={s} value={s}>{s} yard</option>)}
            </select>
          </label>
          <label className="field">Date you'd like it<input type="date" value={form.desiredDate} onChange={set("desiredDate")} /></label>
          <label className="field">Notes<textarea rows={3} value={form.notes} onChange={set("notes")} maxLength={2000} placeholder="What are you getting rid of, where to place it, gate codes…" /></label>
          <div className="hp" aria-hidden="true"><label>Website<input tabIndex={-1} autoComplete="off" value={form.website} onChange={set("website")} /></label></div>
          {error ? <p className="error" role="alert">{error}</p> : null}
          <button className="btn" type="submit" disabled={busy}>{busy ? "Sending…" : "Send request"}</button>
        </form>
      )}
    </main>
  );
}
