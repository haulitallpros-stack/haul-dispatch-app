// Reads gross / tare / net off an OCR'd scale ticket. WA scale tickets print pounds, tons, or both.
// We prefer an explicit tons figure when the ticket prints one; otherwise pounds ÷ 2000.
// Results are in tons (grossTons/tareTons/netTons); the lb fields stay for older clients.

const LABELS = { gross: /\bgross\b/gi, tare: /\btare\b/gi, net: /\bnet\b/gi };
const TON_UNIT = /^(?:tons?|tns?|t)$/i;
const LB_UNIT = /^(?:lbs?|pounds?|#)$/i;
const UNIT = "(tons?|tns?|t|lbs?|pounds?|#|kg)";

function unitOf(word) {
  if (!word) return null;
  if (TON_UNIT.test(word)) return "ton";
  if (LB_UNIT.test(word)) return "lb";
  if (/^kg$/i.test(word)) return "kg";
  return null;
}

// Every label position on the ticket, so a segment ends where the next label starts.
function labelHits(line) {
  const hits = [];
  for (const [name, re] of Object.entries(LABELS)) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(line))) hits.push({ name, index: m.index, end: m.index + m[0].length });
  }
  return hits.sort((a, b) => a.index - b.index);
}

function readSegment(segment) {
  // Optional words between the label and the first number: "NET WT", "Net Tons:", "GROSS LBS".
  const lead = segment.match(new RegExp(`^\\s*(?:wt\\.?|weight)?\\s*(?:\\(?\\s*${UNIT}\\s*\\)?)?\\s*[:=\\-]?`, "i"));
  const leadUnit = unitOf(lead?.[1]);
  const rest = segment.slice(lead ? lead[0].length : 0);
  const values = [];
  const re = new RegExp(`(\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d+(?:\\.\\d+)?)\\s*(?:${UNIT}(?![a-z]))?`, "gi");
  let m;
  while ((m = re.exec(rest))) {
    const value = Number(m[1].replace(/,/g, ""));
    if (!Number.isFinite(value)) continue;
    let unit = unitOf(m[2]) || (values.length === 0 ? leadUnit : null);
    if (!unit) unit = value >= 200 ? "lb" : m[1].includes(".") || value < 100 ? "ton" : "lb";
    values.push({ value, unit });
    if (values.length >= 3) break;
  }
  return values;
}

export function readWeights(text) {
  const found = { gross: [], tare: [], net: [] };
  for (const raw of String(text || "").replace(/[|]/g, " ").split(/\r?\n/)) {
    const hits = labelHits(raw);
    hits.forEach((hit, i) => {
      const segment = raw.slice(hit.end, i + 1 < hits.length ? hits[i + 1].index : raw.length);
      found[hit.name].push(...readSegment(segment));
    });
  }
  const pick = (list) => {
    const tons = list.find((v) => v.unit === "ton");
    if (tons) return { tons: tons.value, lb: Math.round(tons.value * 2000 * 10) / 10, source: "tons" };
    const lb = list.find((v) => v.unit === "lb");
    if (lb) return { tons: lb.value / 2000, lb: lb.value, source: "lb" };
    const kg = list.find((v) => v.unit === "kg");
    if (kg) return { tons: (kg.value * 2.20462) / 2000, lb: Math.round(kg.value * 2.20462 * 10) / 10, source: "kg" };
    return null;
  };
  return { gross: pick(found.gross), tare: pick(found.tare), net: pick(found.net) };
}

const round4 = (n) => (n == null ? null : Math.round(n * 10000) / 10000);

export function parseTicketText(text, facilities = []) {
  const flat = String(text || "").replace(/[|]/g, " ");
  const num = (re) => {
    const match = flat.match(re);
    if (!match) return null;
    const value = Number(String(match[1]).replace(/,/g, ""));
    return Number.isFinite(value) ? value : null;
  };
  const ticket = flat.match(/ticket\s*(?:#|no\.?|number)?\s*[:#-]?\s*([A-Z0-9][A-Z0-9-]{1,})/i);
  const w = readWeights(text);
  let grossTons = w.gross?.tons ?? null;
  let tareTons = w.tare?.tons ?? null;
  let netTons = w.net?.tons ?? null;
  if (netTons == null && grossTons != null && tareTons != null) netTons = grossTons - tareTons;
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
  const toLb = (t) => (t == null ? null : Math.round(t * 2000 * 10) / 10);
  // Which unit the net was printed in, and the number as printed, so the entry form can
  // pre-select the tons / lbs toggle. A net worked out from gross - tare uses their unit.
  let netUnit = null;
  let netEntry = null;
  if (w.net) {
    netUnit = w.net.source === "lb" ? "lb" : "ton";
    netEntry = netUnit === "lb" ? w.net.lb : round4(w.net.tons);
  } else if (netTons != null) {
    const bothLb = w.gross?.source === "lb" && w.tare?.source === "lb";
    netUnit = bothLb ? "lb" : "ton";
    netEntry = bothLb ? Math.round((w.gross.lb - w.tare.lb) * 10) / 10 : round4(netTons);
  }
  const found = Boolean(ticket || grossTons != null || tareTons != null || netTons != null || ticketFee != null || facilityId);
  return {
    ticketNumber: ticket ? ticket[1] : "",
    facilityId,
    facilityName,
    grossTons: round4(grossTons),
    tareTons: round4(tareTons),
    netTons: round4(netTons),
    weightSource: w.net?.source || w.gross?.source || null,
    grossLb: toLb(grossTons),
    tareLb: toLb(tareTons),
    netLb: toLb(netTons),
    netUnit,
    netEntry,
    ticketFee,
    found,
  };
}
