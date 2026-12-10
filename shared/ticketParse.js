export function parseTicketText(text, facilities = []) {
  const flat = String(text || "").replace(/[|]/g, " ");
  const num = (re) => {
    const match = flat.match(re);
    if (!match) return null;
    const value = Number(String(match[1]).replace(/,/g, ""));
    return Number.isFinite(value) ? value : null;
  };
  const ticket = flat.match(/ticket\s*(?:#|no\.?|number)?\s*[:#-]?\s*([A-Z0-9][A-Z0-9-]{1,})/i);
  const grossLb = num(/gross(?:\s*(?:wt|weight|lb|lbs))?\s*[:\-]?\s*([\d,]+(?:\.\d+)?)/i);
  const tareLb = num(/tare(?:\s*(?:wt|weight|lb|lbs))?\s*[:\-]?\s*([\d,]+(?:\.\d+)?)/i);
  const netLb = num(/net(?:\s*(?:wt|weight|lb|lbs))?\s*[:\-]?\s*([\d,]+(?:\.\d+)?)/i);
  const ticketFee = num(/(?:^|[^a-z])(?:fee|amount)\s*[:\-]?\s*\$?\s*([\d,]+(?:\.\d+)?)/i);
  const lower = flat.toLowerCase();
  let facilityId = null;
  let facilityName = null;
  for (const facility of facilities) {
    const aliases = [facility.name, String(facility.name).replace(/^sample\s*[—-]\s*/i, "")].filter((name) => name && name.length > 3);
    if (aliases.some((name) => lower.includes(name.toLowerCase()))) {
      facilityId = facility.id;
      facilityName = facility.name;
    }
  }
  const found = Boolean(ticket || grossLb != null || tareLb != null || netLb != null || ticketFee != null || facilityId);
  return {
    ticketNumber: ticket ? ticket[1] : "",
    facilityId,
    facilityName,
    grossLb,
    tareLb,
    netLb: netLb != null ? netLb : grossLb != null && tareLb != null ? Math.round((grossLb - tareLb) * 100) / 100 : null,
    ticketFee,
    found,
  };
}
