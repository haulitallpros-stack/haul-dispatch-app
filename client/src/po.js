// "PO# 1235" or "PO 77" already carry the prefix; "Marsini" or "4471" get "PO " added.
export function poText(po) {
  const value = String(po || "").trim();
  if (!value) return "";
  return /^p\.?\s*o\b|^po#/i.test(value) ? value : `PO ${value}`;
}
