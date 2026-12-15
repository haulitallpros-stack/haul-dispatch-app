import { useRef, useState } from "react";
import { api } from "../api.js";
import { navUrl } from "../model.js";

// Stop order for the driver's day. "Suggest order" only shows a preview; nothing changes until "Use this order".
// Manual order: drag the handle (touch or mouse) or use the arrows. Whatever was saved last is the order that is used.
export default function StopOrder({ stops, date, write, onClose, onSaved, tz }) {
  const [order, setOrder] = useState(() => stops.map((s) => s.id));
  const [source, setSource] = useState(null);
  const [preview, setPreview] = useState(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const drag = useRef(null);
  const listRef = useRef(null);
  const byId = new Map(stops.map((s) => [s.id, s]));
  const shown = preview ? preview.jobIds.filter((id) => byId.has(id)) : order;

  function move(list, from, to) {
    if (to < 0 || to >= list.length || from === to) return list;
    const next = [...list];
    const [x] = next.splice(from, 1);
    next.splice(to, 0, x);
    return next;
  }
  function manualMove(from, to) {
    setPreview(null);
    setOrder((cur) => move(cur, from, to));
    setSource("manual");
  }
  function onDown(e, index) {
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    drag.current = { index };
  }
  function onMove(e) {
    const d = drag.current;
    if (!d) return;
    const rows = [...(listRef.current?.querySelectorAll("[data-order-row]") || [])];
    const y = e.clientY;
    let target = d.index;
    rows.forEach((row, i) => {
      const r = row.getBoundingClientRect();
      if (y >= r.top && y <= r.bottom) target = i;
    });
    if (target !== d.index) {
      if (preview) { setOrder(move(shown, d.index, target)); setPreview(null); }
      else setOrder((cur) => move(cur, d.index, target));
      setSource("manual");
      d.index = target;
    }
  }
  function onUp() { drag.current = null; }

  async function suggest() {
    setBusy(true);
    setNote("");
    try {
      if (!navigator.onLine) throw new Error("Suggest order needs a signal. You can still reorder by hand.");
      const s = await api(`/api/my/route/suggest?date=${encodeURIComponent(date)}`);
      setPreview(s);
      setNote(`Suggested shortest drive from ${s.start.label}${s.miles ? ` (about ${s.miles} mi straight-line)` : ""}. Check it, then tap "Use this order". Your current order stays until you do.${s.withoutLocation.length ? ` ${s.withoutLocation.length} stop${s.withoutLocation.length === 1 ? " has" : "s have"} no map location and stay at the end.` : ""}`);
    } catch (err) { setNote(err.message); } finally { setBusy(false); }
  }
  async function save() {
    setBusy(true);
    const ids = shown;
    const src = preview ? "suggested" : source || "manual";
    try {
      const result = await write("/api/my/route/order", "POST", { date, jobIds: ids, source: src }, (cur) => ({
        ...cur,
        jobs: [...(cur.jobs || [])].sort((a, b) => {
          const ia = ids.indexOf(a.id); const ib = ids.indexOf(b.id);
          if (ia === -1 && ib === -1) return 0;
          if (ia === -1) return -1;
          if (ib === -1) return 1;
          return ia - ib;
        }),
      }));
      onSaved?.(result?.queued ? "Stop order saved on this phone. It syncs when the signal comes back." : "Stop order saved.");
      onClose();
    } catch (err) { setNote(err.message); } finally { setBusy(false); }
  }
  return (
    <div className="sheet-back" onClick={onClose}>
      <div className="sheet stop-order" role="dialog" aria-label="Stop order" onClick={(e) => e.stopPropagation()}>
        <h2>Stop order</h2>
        <p className="muted">Drag the handle or use the arrows. The saved order stays until you change it.</p>
        <div className="row-actions">
          <button className="btn secondary" type="button" disabled={busy} onClick={suggest}>Suggest order</button>
          {preview ? <button className="btn secondary" type="button" onClick={() => { setPreview(null); setNote("Kept your current order."); }}>Keep current order</button> : null}
        </div>
        {preview ? <p className="chip suggested-chip">Suggested order (preview)</p> : null}
        {note ? <p className="muted" role="status">{note}</p> : null}
        <ol className="order-list" ref={listRef}>
          {shown.map((id, i) => {
            const s = byId.get(id);
            return (
              <li key={id} data-order-row className="order-row">
                <span className="order-handle" aria-label={`Drag stop ${i + 1}`} onPointerDown={(e) => onDown(e, i)} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>≡</span>
                <span className="stop-row-no">{i + 1}</span>
                <span className="order-main"><strong>{s.customerName}</strong><span className="muted">{s.address}</span></span>
                <a className="btn secondary tiny" href={navUrl("apple", { address: s.address, lat: s.lat, lng: s.lng })} target="_blank" rel="noreferrer">Directions</a>
                <span className="order-arrows">
                  <button type="button" className="btn secondary tiny" aria-label={`Move ${s.customerName} up`} disabled={i === 0} onClick={() => manualMove(i, i - 1)}>↑</button>
                  <button type="button" className="btn secondary tiny" aria-label={`Move ${s.customerName} down`} disabled={i === shown.length - 1} onClick={() => manualMove(i, i + 1)}>↓</button>
                </span>
              </li>
            );
          })}
        </ol>
        <div className="row-actions">
          <button className="btn" type="button" disabled={busy} onClick={save}>{preview ? "Use this order" : "Save order"}</button>
          <button className="btn secondary" type="button" onClick={onClose}>Cancel</button>
        </div>
      </div>
    </div>
  );
}
