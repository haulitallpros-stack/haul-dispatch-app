import { netLbFromEntry, tonsFromLb, tonsText } from "../tons.js";

// Net weight entry: one box plus a tons / lbs toggle. Pounds show the live tons conversion.
// The stored value is always pounds (tons × 2000); what's shown back is always tons.
export default function NetWeightField({ value, unit = "ton", onChange, big = false, id }) {
  const lb = netLbFromEntry(value, unit);
  const bad = Number.isNaN(lb);
  const setUnit = (next) => {
    // The toggle says what unit the typed number is in; the number itself stays as typed.
    if (next !== unit) onChange({ value, unit: next });
  };
  return (
    <div className={`net-weight${big ? " big" : ""}`}>
      <label className={`field${big ? " big-field" : ""}`} htmlFor={id}><span>Net weight</span>
        <div className="net-row">
          <input id={id} inputMode="decimal" value={value ?? ""} placeholder={unit === "lb" ? "e.g. 6900" : "e.g. 3.45"}
            onChange={(e) => onChange({ value: e.target.value, unit })} aria-describedby={id ? `${id}-conv` : undefined} />
          <div className="unit-toggle" role="group" aria-label="Net weight unit">
            <button type="button" className={unit !== "lb" ? "on" : ""} aria-pressed={unit !== "lb"} onClick={() => setUnit("ton")}>tons</button>
            <button type="button" className={unit === "lb" ? "on" : ""} aria-pressed={unit === "lb"} onClick={() => setUnit("lb")}>lbs</button>
          </div>
        </div>
      </label>
      {bad ? <p className="error" id={id ? `${id}-conv` : undefined}>Enter the net weight as a number, like {unit === "lb" ? "6900" : "3.45"}.</p>
        : unit === "lb" && lb != null ? <p className="net-conv" id={id ? `${id}-conv` : undefined}>= <strong>{tonsText(tonsFromLb(lb))}</strong></p>
          : null}
    </div>
  );
}
