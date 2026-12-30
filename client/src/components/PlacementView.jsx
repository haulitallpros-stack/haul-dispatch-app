import { useState } from "react";
import PlacementMap from "./PlacementMap.jsx";
import { hasPlacementPin } from "../placement.js";

export default function PlacementView({ job, compact = true }) {
  const [open, setOpen] = useState(false);
  const pinned = hasPlacementPin(job?.placementLat, job?.placementLng);
  const note = String(job?.placementNote || "").trim();
  if (!pinned && !note) return null;
  const centerLat = pinned ? job.placementLat : job.lat;
  const centerLng = pinned ? job.placementLng : job.lng;
  return (
    <section className={`placement-view ${compact ? "compact" : ""}`} aria-label="Can placement">
      <div className="placement-view-copy">
        <span className="k">Where the can sits</span>
        {note ? <strong className="placement-note">{note}</strong> : <strong className="placement-note">See the pin on the satellite view</strong>}
      </div>
      {pinned || hasPlacementPin(job.lat, job.lng) ? (
        <div
          className="placement-thumb"
          role="button"
          tabIndex={0}
          onClick={() => setOpen(true)}
          onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setOpen(true); } }}
          aria-label="Open satellite placement view"
        >
          {!open ? (
            <PlacementMap
              lat={pinned ? job.placementLat : null}
              lng={pinned ? job.placementLng : null}
              centerLat={centerLat}
              centerLng={centerLng}
              editable={false}
              height={compact ? 156 : 220}
              zoomControl={false}
              label="Satellite view of can placement"
            />
          ) : <div className="placement-map" style={{ height: compact ? 156 : 220 }} />}
        </div>
      ) : (
        <p className="muted">No placement pin. The note is what to follow.</p>
      )}
      {open ? (
        <div className="placement-expand" role="dialog" aria-modal="true" aria-label="Can placement" onClick={() => setOpen(false)}>
          <div className="placement-expand-card" onClick={(e) => e.stopPropagation()}>
            <div className="placement-expand-head">
              <strong>Where the can sits</strong>
              <button type="button" className="btn secondary tiny" onClick={() => setOpen(false)}>Close</button>
            </div>
            {note ? <p className="placement-note large">{note}</p> : null}
            <PlacementMap
              lat={pinned ? job.placementLat : null}
              lng={pinned ? job.placementLng : null}
              centerLat={centerLat}
              centerLng={centerLng}
              editable={false}
              height={320}
              label="Large satellite view of can placement"
            />
          </div>
        </div>
      ) : null}
    </section>
  );
}
