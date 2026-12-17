// Big tap buttons for the material being hauled away. One choice per load, so tons stay attributable.
export const MATERIAL_TYPES = new Set(["swap", "pickup_return", "straight_pickup"]);

export default function MaterialPick({ materials = [], value, onChange, saved = null }) {
  const list = materials.filter((m) => !m.hidden || m.id === value || m.id === saved);
  return (
    <div className="material-pick" role="group" aria-label="Material being hauled away">
      <span className="k">Material being hauled away <span className="req">· required</span></span>
      <div className="material-grid">
        {list.map((m) => (
          <button key={m.id} type="button" className={`material-btn${value === m.id ? " on" : ""}`} aria-pressed={value === m.id} onClick={() => onChange(value === m.id ? "" : m.id)}>
            {m.name}{m.hidden ? " (hidden)" : ""}
          </button>
        ))}
      </div>
      {!list.length ? <p className="muted">No materials on the list. Ask the office to add them in Settings.</p> : null}
    </div>
  );
}
