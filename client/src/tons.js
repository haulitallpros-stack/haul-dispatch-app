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

// Net weight entry in tons or lbs. Everything is stored in pounds (tons × 2000).
export function parseWeight(value) {
  const s = String(value ?? "").replace(/,/g, "").trim();
  if (s === "") return null;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? n : NaN;
}

// Weight as it will be saved, in pounds. null when blank, NaN when not a number.
export function netLbFromEntry(value, unit) {
  const n = parseWeight(value);
  if (n == null || Number.isNaN(n)) return n;
  return unit === "lb" ? n : n * 2000;
}

export function tonsFromLb(lb) {
  return lb == null ? null : Math.round((lb / 2000) * 100) / 100;
}


// OCR result -> what goes in the net box and which toggle is on.
// fields.netUnit / netEntry come from the server; fall back to tons for older servers.
export function netFromOcr(fields = {}) {
  if (fields.netEntry != null && fields.netEntry !== "") {
    return { netValue: String(fields.netEntry), netUnit: fields.netUnit === "lb" ? "lb" : "ton" };
  }
  if (fields.netTons != null) return { netValue: (Math.round(fields.netTons * 100) / 100).toFixed(2), netUnit: "ton" };
  if (fields.netLb != null) return { netValue: String(fields.netLb), netUnit: "lb" };
  return { netValue: "", netUnit: "ton" };
}
