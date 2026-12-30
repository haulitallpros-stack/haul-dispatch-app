import { randomUUID } from "node:crypto";
import * as XLSX from "xlsx";
import { db } from "./db.js";
import { geocode } from "./geocode.js";
import { httpError, nowIso, normAddress, text } from "./util.js";

const ALIASES = {
  name: ["customer", "customer name", "customer display name", "customer full name", "name", "display name", "full name"],
  company: ["company", "company name"],
  contact: ["contact", "primary contact", "contact name", "main contact"],
  first: ["first name", "first"],
  last: ["last name", "last"],
  phone: ["phone", "phone number", "phone numbers", "phone #", "main phone", "primary phone", "telephone", "work phone"],
  mobile: ["mobile", "mobile phone", "cell", "cell phone", "alt. phone", "alt phone", "alternate phone"],
  email: ["email", "e-mail", "main email", "primary email", "email address"],
  billing: ["billing address", "bill to", "bill to address", "bill address"],
  billLine2: ["bill to 2", "bill address 2", "billing address line 2"],
  billLine3: ["bill to 3", "bill address 3", "billing address line 3"],
  billLine4: ["bill to 4", "bill address 4"],
  billLine5: ["bill to 5", "bill address 5"],
  billStreet: ["bill to street", "billing street", "bill street", "billing address line 1", "bill to 1", "bill address 1", "address line1", "address line 1", "address1", "street", "street address"],
  billCity: ["bill to city", "billing city", "bill city", "city"],
  billState: ["bill to state", "billing state", "bill state", "state"],
  billZip: ["bill to zip", "billing zip", "bill zip", "bill to postal code", "billing postal code", "zip code", "zip", "postal code"],
  shipping: ["shipping address", "ship to", "ship to address", "ship address"],
  shipLine2: ["ship to 2", "ship address 2", "shipping address line 2"],
  shipLine3: ["ship to 3", "ship address 3", "shipping address line 3"],
  shipLine4: ["ship to 4", "ship address 4"],
  shipLine5: ["ship to 5", "ship address 5"],
  shipStreet: ["ship to street", "shipping street", "ship street", "ship to 1", "shipping address line 1"],
  shipCity: ["ship to city", "shipping city", "ship city"],
  shipState: ["ship to state", "shipping state", "ship state"],
  shipZip: ["ship to zip", "shipping zip", "ship zip", "ship to postal code"],
  notes: ["notes", "note", "memo", "customer notes"],
};

function normHeader(value) {
  return String(value || "").toLowerCase().replace(/[_/]+/g, " ").replace(/[^a-z0-9 .]+/g, " ").replace(/\s+/g, " ").trim();
}

function digits(value) {
  const d = String(value || "").replace(/\D/g, "");
  return d.length >= 10 ? d.slice(-10) : d;
}

export function parseWorkbook(buffer) {
  const book = XLSX.read(buffer, { type: "buffer", cellDates: false });
  const sheet = book.Sheets[book.SheetNames[0]];
  if (!sheet) throw httpError(400, "That file has no sheets.");
  const grid = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: "" });
  const rows = grid.map((row) => (Array.isArray(row) ? row.map((cell) => String(cell ?? "").trim()) : []));
  let headerIndex = -1;
  for (let i = 0; i < Math.min(rows.length, 25); i += 1) {
    const hits = rows[i].filter((cell) => Object.values(ALIASES).some((names) => names.includes(normHeader(cell)))).length;
    if (hits >= 2) {
      headerIndex = i;
      break;
    }
  }
  if (headerIndex < 0) throw httpError(400, "Could not find a customer header row. Export the customer list from QuickBooks and try again.");
  const headers = rows[headerIndex].map((cell, index) => cell || `Column ${index + 1}`);
  const data = rows.slice(headerIndex + 1).filter((row) => row.some((cell) => cell));
  return { headers, rows: data, headerIndex };
}

export function suggestMapping(headers) {
  const mapping = {};
  headers.forEach((header, index) => {
    const key = normHeader(header);
    for (const [field, names] of Object.entries(ALIASES)) {
      if (names.includes(key) && mapping[field] == null) mapping[field] = index;
    }
  });
  if (mapping.name == null && mapping.company != null) mapping.name = mapping.company;
  return mapping;
}

function cell(row, mapping, field) {
  const index = mapping[field];
  if (index == null || index < 0) return "";
  return String(row[index] || "").trim();
}

function joinSpace(parts) {
  return parts.map((part) => String(part || "").trim()).filter(Boolean).join(" ");
}

// "+12532602466" or "253-260-2466" become "(253) 260-2466". Anything odd (extensions, letters) is left alone.
function tidyPhone(value) {
  const raw = String(value || "").trim();
  if (!raw || !/^[+\d\s().-]+$/.test(raw)) return raw;
  let d = raw.replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("1")) d = d.slice(1);
  return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : raw;
}

function joinAddress(parts) {
  return parts.map((part) => String(part || "").trim()).filter(Boolean).join(", ");
}

export function rowToCustomer(row, mapping) {
  const first = cell(row, mapping, "first");
  const last = cell(row, mapping, "last");
  let name = cell(row, mapping, "name") || joinSpace([first, last]) || cell(row, mapping, "company");
  const company = cell(row, mapping, "company");
  let contact = cell(row, mapping, "contact") || joinSpace([first, last]);
  if (contact === name) contact = "";
  // QuickBooks Desktop puts the address on "Bill to 1..5" lines; line 1 is usually just the customer's name.
  const notName = (value) => (value && ![name, company].some((n) => n && n.toLowerCase() === value.toLowerCase()) ? value : "");
  const billing = cell(row, mapping, "billing") || joinAddress([
    notName(cell(row, mapping, "billStreet")),
    cell(row, mapping, "billLine2"),
    cell(row, mapping, "billLine3"),
    cell(row, mapping, "billLine4"),
    cell(row, mapping, "billLine5"),
    cell(row, mapping, "billCity"),
    joinSpace([cell(row, mapping, "billState"), cell(row, mapping, "billZip")]),
  ]);
  const shipping = cell(row, mapping, "shipping") || joinAddress([
    notName(cell(row, mapping, "shipStreet")),
    cell(row, mapping, "shipLine2"),
    cell(row, mapping, "shipLine3"),
    cell(row, mapping, "shipLine4"),
    cell(row, mapping, "shipLine5"),
    cell(row, mapping, "shipCity"),
    joinSpace([cell(row, mapping, "shipState"), cell(row, mapping, "shipZip")]),
  ]);
  let siteLabel = "";
  if (name.includes(":")) {
    const [parent, ...rest] = name.split(":");
    name = parent.trim();
    siteLabel = rest.join(":").trim();
  }
  const sites = [];
  if (shipping) sites.push({ label: siteLabel || "Ship to", address: shipping });
  else if (siteLabel) sites.push({ label: siteLabel, address: siteLabel });
  else if (billing && notName(cell(row, mapping, "billStreet"))) sites.push({ label: "Address", address: billing });
  return {
    name,
    company: company && company !== name ? company : company,
    contact,
    phone: tidyPhone(cell(row, mapping, "phone")),
    mobile: tidyPhone(cell(row, mapping, "mobile")),
    email: cell(row, mapping, "email"),
    billingAddress: billing,
    notes: cell(row, mapping, "notes"),
    sites,
  };
}

function mapCustomer(row, sites) {
  return {
    id: row.id,
    name: row.name,
    company: row.company,
    contact: row.contact,
    phone: row.phone,
    mobile: row.mobile,
    email: row.email,
    billingAddress: row.billing_address,
    notes: row.notes,
    sample: !!row.sample,
    customerKind: row.customer_kind || "not_set",
    billingContactName: row.billing_contact_name || "",
    billingContactEmail: row.billing_contact_email || "",
    poRequired: !!row.po_required,
    siteAccessNotes: row.site_access_notes || "",
    sites: sites.map(mapSite),
  };
}

export function mapSite(site) {
  return {
    id: site.id,
    customerId: site.customer_id,
    label: site.label,
    address: site.address,
    notes: site.notes,
    poNumber: site.po_number || "",
    contactName: site.contact_name || "",
    contactPhone: site.contact_phone || "",
    status: site.status === "closed" ? "closed" : "active",
    lat: site.lat ?? null,
    lng: site.lng ?? null,
    leedProject: !!site.leed_project,
    leedProjectName: site.leed_project_name || "",
    leedProjectNumber: site.leed_project_number || "",
    leedTargetPct: site.leed_target_pct != null ? Number(site.leed_target_pct) : null,
  };
}

export function listCustomers() {
  const rows = db.prepare("SELECT * FROM customers ORDER BY name COLLATE NOCASE").all();
  const sites = db.prepare("SELECT * FROM customer_sites ORDER BY (status = 'closed'), label COLLATE NOCASE, address").all();
  return rows.map((row) => mapCustomer(row, sites.filter((site) => site.customer_id === row.id)));
}

export function getCustomer(id) {
  const row = db.prepare("SELECT * FROM customers WHERE id = ?").get(id);
  if (!row) return null;
  const sites = db.prepare("SELECT * FROM customer_sites WHERE customer_id = ? ORDER BY (status = 'closed'), label COLLATE NOCASE").all(id);
  return mapCustomer(row, sites);
}

const SITE_ID = /^[A-Za-z0-9-]{8,64}$/;

function cleanSite(input, existing = null) {
  const pick = (key, fallback) => (input[key] !== undefined ? input[key] : fallback);
  const address = text(pick("address", existing?.address), 240, { label: "Site address" });
  const status = pick("status", existing?.status || "active");
  if (!["active", "closed"].includes(status)) throw httpError(400, "Site status must be Active or Closed.");
  const leedProject = input.leedProject !== undefined ? (input.leedProject ? 1 : 0) : (existing?.leed_project ? 1 : 0);
  const rawTarget = pick("leedTargetPct", existing?.leed_target_pct ?? null);
  let leedTargetPct = null;
  if (rawTarget !== null && rawTarget !== undefined && rawTarget !== "") {
    const n = Number(rawTarget);
    if (!Number.isFinite(n) || n < 0 || n > 100) throw httpError(400, "LEED target % must be between 0 and 100.");
    leedTargetPct = Math.round(n * 10) / 10;
  }
  return {
    address,
    label: text(pick("label", existing?.label), 80, { label: "Site name" }),
    poNumber: text(pick("poNumber", existing?.po_number), 60, { label: "PO #" }),
    contactName: text(pick("contactName", existing?.contact_name), 120, { label: "Site contact" }),
    contactPhone: text(pick("contactPhone", existing?.contact_phone), 40, { label: "Site phone" }),
    notes: text(pick("notes", existing?.notes), 500, { label: "Site notes" }),
    status,
    leedProject,
    leedProjectName: text(pick("leedProjectName", existing?.leed_project_name), 120, { label: "LEED project name" }),
    leedProjectNumber: text(pick("leedProjectNumber", existing?.leed_project_number), 80, { label: "LEED project #" }),
    leedTargetPct,
  };
}

// Saves a customer's list of sites in place: sites keep their id (so jobs stay linked). A site left off the list is
// deleted only if nothing references it, otherwise it is closed and kept for history.
function writeSites(customerId, sites) {
  const stamp = nowIso();
  const keep = new Set();
  for (const input of sites || []) {
    const existing = input.id ? db.prepare("SELECT * FROM customer_sites WHERE id = ? AND customer_id = ?").get(input.id, customerId) : null;
    const fields = cleanSite(input, existing);
    if (!fields.address) continue;
    if (existing) {
      const moved = normAddr(fields.address) !== normAddr(existing.address);
      db.prepare(
        `UPDATE customer_sites SET label=?, address=?, po_number=?, contact_name=?, contact_phone=?, notes=?, status=?,
           leed_project=?, leed_project_name=?, leed_project_number=?, leed_target_pct=?,
           lat=CASE WHEN ? THEN NULL ELSE lat END, lng=CASE WHEN ? THEN NULL ELSE lng END, updated_at=? WHERE id=?`,
      ).run(fields.label, fields.address, fields.poNumber, fields.contactName, fields.contactPhone, fields.notes, fields.status, fields.leedProject, fields.leedProjectName, fields.leedProjectNumber, fields.leedTargetPct, moved ? 1 : 0, moved ? 1 : 0, stamp, existing.id);
      keep.add(existing.id);
    } else {
      const id = input.id && SITE_ID.test(input.id) && !db.prepare("SELECT 1 FROM customer_sites WHERE id = ?").get(input.id) ? input.id : randomUUID();
      db.prepare(
        `INSERT INTO customer_sites (id, customer_id, label, address, notes, po_number, contact_name, contact_phone, status, leed_project, leed_project_name, leed_project_number, leed_target_pct, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, customerId, fields.label, fields.address, fields.notes, fields.poNumber, fields.contactName, fields.contactPhone, fields.status, fields.leedProject, fields.leedProjectName, fields.leedProjectNumber, fields.leedTargetPct, stamp, stamp);
      keep.add(id);
    }
  }
  for (const row of db.prepare("SELECT id FROM customer_sites WHERE customer_id = ?").all(customerId)) {
    if (keep.has(row.id)) continue;
    const used = db.prepare("SELECT 1 FROM jobs WHERE site_id = ? LIMIT 1").get(row.id);
    if (used) db.prepare("UPDATE customer_sites SET status = 'closed', updated_at = ? WHERE id = ?").run(stamp, row.id);
    else db.prepare("DELETE FROM customer_sites WHERE id = ?").run(row.id);
  }
}

const normAddr = normAddress;

export function getSite(id) {
  const row = db.prepare("SELECT * FROM customer_sites WHERE id = ?").get(id);
  return row ? mapSite(row) : null;
}

// Quick add (customer page or the new-load form). A client-chosen id makes a queued offline add safe to replay.
export function createSite(customerId, input) {
  if (!db.prepare("SELECT id FROM customers WHERE id = ?").get(customerId)) throw httpError(404, "Customer not found.");
  if (input.id && SITE_ID.test(String(input.id))) {
    const already = db.prepare("SELECT * FROM customer_sites WHERE id = ? AND customer_id = ?").get(input.id, customerId);
    if (already) return mapSite(already);
  }
  const fields = cleanSite(input);
  if (!fields.address) throw httpError(400, "Site address is required.");
  const id = input.id && SITE_ID.test(String(input.id)) && !db.prepare("SELECT 1 FROM customer_sites WHERE id = ?").get(input.id) ? input.id : randomUUID();
  const stamp = nowIso();
  db.prepare(
    `INSERT INTO customer_sites (id, customer_id, label, address, notes, po_number, contact_name, contact_phone, status, leed_project, leed_project_name, leed_project_number, leed_target_pct, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, customerId, fields.label, fields.address, fields.notes, fields.poNumber, fields.contactName, fields.contactPhone, fields.status, fields.leedProject, fields.leedProjectName, fields.leedProjectNumber, fields.leedTargetPct, stamp, stamp);
  return getSite(id);
}

export function updateSite(id, input) {
  const existing = db.prepare("SELECT * FROM customer_sites WHERE id = ?").get(id);
  if (!existing) throw httpError(404, "Site not found.");
  const fields = cleanSite(input, existing);
  if (!fields.address) throw httpError(400, "Site address is required.");
  const moved = normAddr(fields.address) !== normAddr(existing.address);
  db.exec("BEGIN");
  try {
    db.prepare(
      `UPDATE customer_sites SET label=?, address=?, po_number=?, contact_name=?, contact_phone=?, notes=?, status=?,
         leed_project=?, leed_project_name=?, leed_project_number=?, leed_target_pct=?,
         lat=CASE WHEN ? THEN NULL ELSE lat END, lng=CASE WHEN ? THEN NULL ELSE lng END, updated_at=? WHERE id=?`,
    ).run(fields.label, fields.address, fields.poNumber, fields.contactName, fields.contactPhone, fields.notes, fields.status, fields.leedProject, fields.leedProjectName, fields.leedProjectNumber, fields.leedTargetPct, moved ? 1 : 0, moved ? 1 : 0, nowIso(), id);
    // Optional: carry a changed PO onto loads that have not happened yet. Finished loads keep the PO they were booked with.
    if (input.applyToOpenLoads && fields.poNumber !== (existing.po_number || "")) {
      db.prepare(
        `UPDATE jobs SET po_number = ?, updated_at = ? WHERE site_id = ? AND status IN ('scheduled','en_route') AND (po_number = ? OR po_number = '')`,
      ).run(fields.poNumber, nowIso(), id, existing.po_number || "");
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return getSite(id);
}

export function openLoadsForSite(id) {
  return db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE site_id = ? AND status IN ('scheduled','en_route')").get(id).n;
}

// Fills in map coordinates for sites that have none (new or moved). Safe to call any time; it respects GEOCODE_DISABLED.
export async function geocodeSites(customerId) {
  const rows = customerId
    ? db.prepare("SELECT id, address FROM customer_sites WHERE customer_id = ? AND lat IS NULL").all(customerId)
    : db.prepare("SELECT id, address FROM customer_sites WHERE lat IS NULL LIMIT 20").all();
  for (const row of rows) {
    const pin = await geocode(row.address).catch(() => null);
    if (pin) db.prepare("UPDATE customer_sites SET lat = ?, lng = ? WHERE id = ? AND address = ?").run(pin.lat, pin.lng, row.id, row.address);
  }
}

export function createCustomer(input, { sample = 0 } = {}) {
  const name = text(input.name || input.company, 120, { required: true, label: "Customer name" });
  const id = randomUUID();
  const stamp = nowIso();
  const kind = ["contractor", "homeowner", "not_set"].includes(input.customerKind) ? input.customerKind : "not_set";
  db.prepare(
    `INSERT INTO customers (id, name, company, contact, phone, mobile, email, billing_address, notes, sample, created_at, updated_at,
      customer_kind, billing_contact_name, billing_contact_email, po_required, site_access_notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id, name, text(input.company, 120), text(input.contact, 120), text(input.phone, 40), text(input.mobile, 40),
    text(input.email, 120), text(input.billingAddress, 300), text(input.notes, 2000), sample, stamp, stamp,
    kind, text(input.billingContactName, 120), text(input.billingContactEmail, 120), input.poRequired ? 1 : 0, text(input.siteAccessNotes, 500),
  );
  writeSites(id, input.sites);
  return getCustomer(id);
}

export function updateCustomer(id, input) {
  const existing = getCustomer(id);
  if (!existing) throw httpError(404, "Customer not found.");
  const name = input.name !== undefined ? text(input.name, 120, { required: true, label: "Customer name" }) : existing.name;
  const kind = input.customerKind !== undefined
    ? (["contractor", "homeowner", "not_set"].includes(input.customerKind) ? input.customerKind : existing.customerKind)
    : existing.customerKind;
  db.prepare(
    `UPDATE customers SET name=?, company=?, contact=?, phone=?, mobile=?, email=?, billing_address=?, notes=?,
      customer_kind=?, billing_contact_name=?, billing_contact_email=?, po_required=?, site_access_notes=?, updated_at=? WHERE id=?`,
  ).run(
    name,
    input.company !== undefined ? text(input.company, 120) : existing.company,
    input.contact !== undefined ? text(input.contact, 120) : existing.contact,
    input.phone !== undefined ? text(input.phone, 40) : existing.phone,
    input.mobile !== undefined ? text(input.mobile, 40) : existing.mobile,
    input.email !== undefined ? text(input.email, 120) : existing.email,
    input.billingAddress !== undefined ? text(input.billingAddress, 300) : existing.billingAddress,
    input.notes !== undefined ? text(input.notes, 2000) : existing.notes,
    kind || "not_set",
    input.billingContactName !== undefined ? text(input.billingContactName, 120) : existing.billingContactName,
    input.billingContactEmail !== undefined ? text(input.billingContactEmail, 120) : existing.billingContactEmail,
    input.poRequired !== undefined ? (input.poRequired ? 1 : 0) : (existing.poRequired ? 1 : 0),
    input.siteAccessNotes !== undefined ? text(input.siteAccessNotes, 500) : existing.siteAccessNotes,
    nowIso(),
    id,
  );
  if (input.sites) writeSites(id, input.sites);
  return getCustomer(id);
}

function sameCustomer(candidate, existing) {
  const name = candidate.name.toLowerCase();
  const email = candidate.email.toLowerCase();
  const phone = digits(candidate.phone || candidate.mobile);
  if (name && existing.name.toLowerCase() === name) return "name";
  if (email && existing.email.toLowerCase() === email) return "email";
  const existingPhone = digits(existing.phone || existing.mobile);
  // A shared phone only means "same customer" when the names do not clearly differ (a couple can share a landline).
  const other = existing.name.toLowerCase();
  const compatible = !name || !other || name.includes(other) || other.includes(name);
  if (phone && existingPhone && phone === existingPhone && compatible) return "phone";
  return "";
}

export function previewImport(buffer, mappingOverride) {
  const parsed = parseWorkbook(buffer);
  const mapping = mappingOverride && mappingOverride.name != null ? mappingOverride : suggestMapping(parsed.headers);
  const existing = listCustomers();
  const rows = parsed.rows.map((row, index) => {
    const customer = rowToCustomer(row, mapping);
    const match = existing.find((item) => sameCustomer(customer, item));
    return {
      index,
      ...customer,
      duplicateOf: match?.id || null,
      matchReason: match ? sameCustomer(customer, match) : "",
    };
  }).filter((row) => row.name);
  return { headers: parsed.headers, mapping, rows, fields: Object.keys(ALIASES) };
}

export function commitImport(buffer, mapping, decisions = []) {
  const parsed = parseWorkbook(buffer);
  const byIndex = new Map(decisions.map((item) => [item.index, item.action || "create"]));
  let created = 0;
  let merged = 0;
  let skipped = 0;
  const existing = listCustomers();
  db.exec("BEGIN");
  try {
    parsed.rows.forEach((row, index) => {
      const customer = rowToCustomer(row, mapping);
      if (!customer.name) return;
      let match = existing.find((item) => item.id === decisions.find((d) => d.index === index)?.mergeId)
        || existing.find((item) => sameCustomer(customer, item));
      let action = byIndex.get(index) || (match ? "skip" : "create");
      if (action === "create") {
        const already = existing.find((item) => sameCustomer(customer, item));
        if (already) {
          action = "merge";
          match = already;
        }
      }
      if (action === "merge" && !match) action = "create";
      if (action === "skip") {
        skipped += 1;
        return;
      }
      if (action === "merge" && match) {
        const sites = [...match.sites];
        for (const site of customer.sites) {
          if (!sites.some((item) => item.address.toLowerCase() === site.address.toLowerCase())) sites.push(site);
        }
        const longer = customer.name.length > match.name.length && customer.name.toLowerCase().includes(match.name.toLowerCase());
        const otherEmail = customer.email && match.email && customer.email.toLowerCase() !== match.email.toLowerCase() ? `Other email: ${customer.email}` : "";
        updateCustomer(match.id, {
          name: longer ? customer.name : match.name,
          company: match.company || customer.company,
          contact: match.contact || customer.contact,
          phone: match.phone || customer.phone,
          mobile: match.mobile || customer.mobile,
          email: match.email || customer.email,
          billingAddress: match.billingAddress || customer.billingAddress,
          notes: [match.notes, customer.notes, otherEmail].filter(Boolean).join("\n"),
          sites,
        });
        merged += 1;
        return;
      }
      const made = createCustomer(customer);
      existing.push(made);
      created += 1;
    });
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return { created, merged, skipped };
}

export function customersCsv() {
  const lines = [["Name", "Company", "Contact", "Phone", "Mobile", "Email", "Billing address", "Billing contact", "Billing email", "Customer type", "PO required", "Site access notes", "Sites", "Notes"]];
  for (const customer of listCustomers()) {
    lines.push([
      customer.name,
      customer.company,
      customer.contact,
      customer.phone,
      customer.mobile,
      customer.email,
      customer.billingAddress,
      customer.billingContactName,
      customer.billingContactEmail,
      customer.customerKind === "contractor" ? "Contractor" : customer.customerKind === "homeowner" ? "Homeowner" : "Not set",
      customer.poRequired ? "Yes" : "No",
      customer.siteAccessNotes,
      customer.sites.map((site) => `${site.label}: ${site.address}${site.poNumber ? ` (${/^p\.?\s*o\b|^po#/i.test(site.poNumber) ? site.poNumber : `PO ${site.poNumber}`})` : ""}${site.status === "closed" ? " [closed]" : ""}`).join(" | "),
      customer.notes,
    ]);
  }
  return lines.map((line) => line.map((value) => `"${String(value ?? "").replaceAll('"', '""')}"`).join(",")).join("\n");
}
