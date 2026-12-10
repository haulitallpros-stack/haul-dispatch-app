// The yard works by the ton. Weights are stored in lb (tons × 2000) and shown as "3.45 tons".
export function toTons(tons, lb) {
  if (tons != null && tons !== "" && Number.isFinite(Number(tons))) return Number(tons);
  if (lb != null && lb !== "" && Number.isFinite(Number(lb))) return Number(lb) / 2000;
  return null;
}
export function tonsText(tons, lb, { unit = true } = {}) {
  const t = toTons(tons, lb);
  if (t == null) return "—";
  const s = t.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return unit ? `${s} ${s === "1.00" ? "ton" : "tons"}` : s;
}
// For the entry fields: a 2-decimal tons string ("" when unknown).
export function tonsInput(tons, lb) {
  const t = toTons(tons, lb);
  return t == null ? "" : (Math.round(t * 100) / 100).toFixed(2);
}
