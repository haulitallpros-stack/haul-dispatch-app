import fs from "node:fs";
import { DVIR_ITEMS, DVIR_SECTIONS, OLD_STOCK } from "./dvirChecklist.js";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { seedIfEmpty } from "./seed.js";
import { migrateOwnerDualAccess } from "./access.js";
import { COMPANY, normAddress } from "./util.js";
import { startCanTracking } from "./cantrack.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const rootDir = path.join(__dirname, "..");
export const dataDir = process.env.DATA_DIR || path.join(rootDir, "data");
export const uploadDir = path.join(dataDir, "uploads");
fs.mkdirSync(uploadDir, { recursive: true });
export const dbPath = path.join(dataDir, "haul.db");

export const db = new DatabaseSync(dbPath);
db.exec("PRAGMA journal_mode = WAL");
db.exec("PRAGMA foreign_keys = ON");
db.exec("PRAGMA busy_timeout = 3000");

db.exec(`
CREATE TABLE IF NOT EXISTS sizes (
  id TEXT PRIMARY KEY,
  yards INTEGER NOT NULL UNIQUE,
  label TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS trucks (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('available','out_of_service')),
  notes TEXT NOT NULL DEFAULT '',
  sample INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS drivers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  truck_id TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  pin_hash TEXT NOT NULL,
  sample INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (truck_id) REFERENCES trucks(id)
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  role TEXT NOT NULL CHECK(role IN ('admin','driver')),
  username TEXT UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  driver_id TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (driver_id) REFERENCES drivers(id)
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS facilities (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  address TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  hours TEXT NOT NULL DEFAULT '',
  materials TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  lat REAL,
  lng REAL,
  active INTEGER NOT NULL DEFAULT 1,
  sample INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS dumpsters (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  size_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('in_yard','on_site','at_dump','needs_repair')),
  customer_name TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  lat REAL,
  lng REAL,
  facility_id TEXT,
  location_since TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  retired INTEGER NOT NULL DEFAULT 0,
  sample INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (size_id) REFERENCES sizes(id),
  FOREIGN KEY (facility_id) REFERENCES facilities(id)
);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL,
  lat REAL,
  lng REAL,
  job_type TEXT NOT NULL CHECK(job_type IN ('dropoff','swap','pickup_return','straight_pickup','hourly')),
  size_id TEXT,
  scheduled_date TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  driver_notes TEXT NOT NULL DEFAULT '',
  driver_id TEXT,
  truck_id TEXT,
  dumpster_id TEXT,
  facility_id TEXT,
  status TEXT NOT NULL CHECK(status IN ('scheduled','en_route','done','cancelled')),
  route_order INTEGER NOT NULL DEFAULT 0,
  effect_applied INTEGER NOT NULL DEFAULT 0,
  completed_at TEXT,
  sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (size_id) REFERENCES sizes(id),
  FOREIGN KEY (driver_id) REFERENCES drivers(id),
  FOREIGN KEY (truck_id) REFERENCES trucks(id),
  FOREIGN KEY (dumpster_id) REFERENCES dumpsters(id),
  FOREIGN KEY (facility_id) REFERENCES facilities(id)
);

CREATE TABLE IF NOT EXISTS dump_trips (
  id TEXT PRIMARY KEY,
  trip_date TEXT NOT NULL,
  facility_id TEXT NOT NULL,
  dumpster_id TEXT,
  job_id TEXT,
  tonnage REAL,
  notes TEXT NOT NULL DEFAULT '',
  created_by TEXT,
  sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  FOREIGN KEY (facility_id) REFERENCES facilities(id),
  FOREIGN KEY (dumpster_id) REFERENCES dumpsters(id),
  FOREIGN KEY (job_id) REFERENCES jobs(id)
);

CREATE TABLE IF NOT EXISTS checklist_items (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS inspections (
  id TEXT PRIMARY KEY,
  truck_id TEXT NOT NULL,
  driver_id TEXT NOT NULL,
  inspection_date TEXT NOT NULL,
  odometer INTEGER,
  notes TEXT NOT NULL DEFAULT '',
  signature_name TEXT NOT NULL,
  signature_file TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (driver_id, truck_id, inspection_date),
  FOREIGN KEY (truck_id) REFERENCES trucks(id),
  FOREIGN KEY (driver_id) REFERENCES drivers(id)
);

CREATE TABLE IF NOT EXISTS inspection_results (
  id TEXT PRIMARY KEY,
  inspection_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  result TEXT NOT NULL CHECK(result IN ('pass','fail')),
  note TEXT NOT NULL DEFAULT '',
  FOREIGN KEY (inspection_id) REFERENCES inspections(id) ON DELETE CASCADE,
  FOREIGN KEY (item_id) REFERENCES checklist_items(id)
);

CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('photo','weight_ticket')),
  job_id TEXT,
  dumpster_id TEXT,
  inspection_id TEXT,
  dump_trip_id TEXT,
  caption TEXT NOT NULL DEFAULT '',
  photo_label TEXT NOT NULL DEFAULT '',
  ticket_number TEXT NOT NULL DEFAULT '',
  facility_id TEXT,
  gross_lb REAL,
  tare_lb REAL,
  net_lb REAL,
  ticket_fee REAL,
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  created_by TEXT,
  sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  FOREIGN KEY (job_id) REFERENCES jobs(id),
  FOREIGN KEY (dumpster_id) REFERENCES dumpsters(id),
  FOREIGN KEY (inspection_id) REFERENCES inspections(id),
  FOREIGN KEY (dump_trip_id) REFERENCES dump_trips(id),
  FOREIGN KEY (facility_id) REFERENCES facilities(id)
);

CREATE TABLE IF NOT EXISTS geocode_cache (
  address TEXT PRIMARY KEY,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_jobs_date ON jobs(scheduled_date);
CREATE INDEX IF NOT EXISTS idx_jobs_driver_date ON jobs(driver_id, scheduled_date);
CREATE INDEX IF NOT EXISTS idx_dumpsters_status ON dumpsters(status);
CREATE INDEX IF NOT EXISTS idx_trips_date ON dump_trips(trip_date);
CREATE INDEX IF NOT EXISTS idx_inspections_truck_date ON inspections(truck_id, inspection_date);
CREATE INDEX IF NOT EXISTS idx_attachments_job ON attachments(job_id);
CREATE INDEX IF NOT EXISTS idx_attachments_dumpster ON attachments(dumpster_id);
CREATE INDEX IF NOT EXISTS idx_attachments_trip ON attachments(dump_trip_id);
CREATE INDEX IF NOT EXISTS idx_attachments_inspection ON attachments(inspection_id);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS defects (
  id TEXT PRIMARY KEY,
  truck_id TEXT NOT NULL,
  inspection_id TEXT,
  item_label TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('open','repaired')),
  notes TEXT NOT NULL DEFAULT '',
  photo_file TEXT,
  opened_by TEXT,
  opened_at TEXT NOT NULL,
  repaired_by TEXT,
  repaired_at TEXT,
  repair_notes TEXT NOT NULL DEFAULT '',
  FOREIGN KEY (truck_id) REFERENCES trucks(id)
);

CREATE TABLE IF NOT EXISTS job_requests (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('early_pickup','extra_days','swap')),
  extra_days INTEGER,
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK(status IN ('pending','approved','declined')),
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  FOREIGN KEY (job_id) REFERENCES jobs(id)
);
`);

function ensureColumn(table, name, ddl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some((col) => col.name === name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${ddl}`);
}

ensureColumn("dumpsters", "dropped_at", "TEXT");
ensureColumn("dumpsters", "rental_started_at", "TEXT");
ensureColumn("jobs", "request_token", "TEXT");
ensureColumn("jobs", "empty_dumpster_id", "TEXT");
ensureColumn("jobs", "hourly_rate", "REAL");
ensureColumn("jobs", "timer_status", "TEXT NOT NULL DEFAULT 'idle'");

const jobSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'jobs'").get()?.sql || "";
if (jobSql && !jobSql.includes("'hourly'")) {
  db.exec("PRAGMA foreign_keys = OFF");
  db.exec(`CREATE TABLE jobs_new (
    id TEXT PRIMARY KEY,
    customer_name TEXT NOT NULL,
    customer_phone TEXT NOT NULL DEFAULT '',
    address TEXT NOT NULL,
    lat REAL,
    lng REAL,
    job_type TEXT NOT NULL CHECK(job_type IN ('dropoff','swap','pickup_return','straight_pickup','hourly')),
    size_id TEXT,
    scheduled_date TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    driver_notes TEXT NOT NULL DEFAULT '',
    driver_id TEXT,
    truck_id TEXT,
    dumpster_id TEXT,
    empty_dumpster_id TEXT,
    facility_id TEXT,
    status TEXT NOT NULL CHECK(status IN ('scheduled','en_route','done','cancelled')),
    route_order INTEGER NOT NULL DEFAULT 0,
    effect_applied INTEGER NOT NULL DEFAULT 0,
    completed_at TEXT,
    sample INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    request_token TEXT,
    hourly_rate REAL,
    timer_status TEXT NOT NULL DEFAULT 'idle'
  )`);
  db.exec(`INSERT INTO jobs_new (
      id, customer_name, customer_phone, address, lat, lng, job_type, size_id, scheduled_date, notes, driver_notes,
      driver_id, truck_id, dumpster_id, facility_id, status, route_order, effect_applied, completed_at, sample, created_at, updated_at, request_token
    )
    SELECT id, customer_name, customer_phone, address, lat, lng,
      CASE job_type WHEN 'junk' THEN 'hourly' WHEN 'pickup' THEN 'straight_pickup' ELSE job_type END,
      size_id, scheduled_date, notes, driver_notes, driver_id, truck_id, dumpster_id, facility_id, status, route_order,
      effect_applied, completed_at, sample, created_at, updated_at, request_token
    FROM jobs`);
  db.exec("DROP TABLE jobs");
  db.exec("ALTER TABLE jobs_new RENAME TO jobs");
  db.exec("PRAGMA foreign_keys = ON");
}

db.exec(`CREATE TABLE IF NOT EXISTS time_segments (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  FOREIGN KEY (job_id) REFERENCES jobs(id)
)`);
db.exec("CREATE INDEX IF NOT EXISTS idx_segments_job ON time_segments(job_id)");
ensureColumn("trucks", "registration_expires", "TEXT");
ensureColumn("trucks", "insurance_expires", "TEXT");
ensureColumn("trucks", "inspection_expires", "TEXT");
ensureColumn("trucks", "oil_interval_miles", "INTEGER");
ensureColumn("trucks", "service_interval_miles", "INTEGER");
ensureColumn("trucks", "last_oil_odometer", "INTEGER");
ensureColumn("trucks", "last_oil_at", "TEXT");
ensureColumn("trucks", "last_service_odometer", "INTEGER");
ensureColumn("trucks", "last_service_at", "TEXT");
ensureColumn("attachments", "taken_at", "TEXT");
ensureColumn("attachments", "gps_lat", "REAL");
ensureColumn("attachments", "gps_lng", "REAL");
ensureColumn("inspections", "defects_ack", "INTEGER NOT NULL DEFAULT 0");
ensureColumn("jobs", "customer_id", "TEXT");
db.exec(`CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  company TEXT NOT NULL DEFAULT '',
  contact TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  mobile TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  billing_address TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`);
db.exec(`CREATE TABLE IF NOT EXISTS customer_sites (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
)`);
db.exec("CREATE INDEX IF NOT EXISTS idx_sites_customer ON customer_sites(customer_id)");
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_request_token ON jobs(request_token) WHERE request_token IS NOT NULL");
// Placement pin: where the can should sit on the property. Separate from the address pin (jobs.lat/lng).
ensureColumn("jobs", "placement_lat", "REAL");
ensureColumn("jobs", "placement_lng", "REAL");
ensureColumn("jobs", "placement_note", "TEXT NOT NULL DEFAULT ''");
ensureColumn("job_requests", "placement_lat", "REAL");
ensureColumn("job_requests", "placement_lng", "REAL");
ensureColumn("job_requests", "placement_note", "TEXT NOT NULL DEFAULT ''");
seedIfEmpty(db, uploadDir);

// Location-update feature: history of manual "Update location" changes (additive only).
db.exec(`CREATE TABLE IF NOT EXISTS dumpster_location_history (
  id TEXT PRIMARY KEY,
  dumpster_id TEXT NOT NULL,
  changed_at TEXT NOT NULL,
  changed_by_id TEXT,
  changed_by_name TEXT NOT NULL DEFAULT '',
  changed_by_role TEXT NOT NULL DEFAULT '',
  place_kind TEXT NOT NULL CHECK(place_kind IN ('site','yard','facility')),
  status TEXT NOT NULL,
  customer_id TEXT,
  customer_name TEXT NOT NULL DEFAULT '',
  facility_id TEXT,
  address TEXT NOT NULL DEFAULT '',
  lat REAL,
  lng REAL,
  note TEXT NOT NULL DEFAULT '',
  drop_reset INTEGER NOT NULL DEFAULT 0,
  dropped_at TEXT,
  prev_status TEXT,
  prev_customer_name TEXT NOT NULL DEFAULT '',
  prev_address TEXT NOT NULL DEFAULT '',
  FOREIGN KEY (dumpster_id) REFERENCES dumpsters(id) ON DELETE CASCADE
)`);
db.exec("CREATE INDEX IF NOT EXISTS idx_loc_history_dumpster ON dumpster_location_history(dumpster_id, changed_at)");
ensureColumn("dumpsters", "customer_id", "TEXT");

// Company timezone: one source of truth, stored in settings (update-only migration, no data reset).
// The business is in Puyallup, WA, so the company day is Pacific time.
{
  const row = db.prepare("SELECT value FROM settings WHERE key = 'company_tz'").get();
  if (!row) {
    db.prepare("INSERT INTO settings (key, value) VALUES ('company_tz', 'America/Los_Angeles')").run();
  } else if (row.value === "America/Denver") {
    db.prepare("UPDATE settings SET value = 'America/Los_Angeles' WHERE key = 'company_tz'").run();
  }
}
{
  const row = db.prepare("SELECT value FROM settings WHERE key = 'company_tz'").get();
  if (row?.value && !process.env.COMPANY_TZ) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: row.value });
      COMPANY.tz = row.value;
    } catch {
      // keep the default if the stored zone is invalid
    }
  }
}

// Dump-completed notifications for office users (additive only).
db.exec(`CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'dump_completed',
  created_at TEXT NOT NULL,
  job_id TEXT,
  dump_trip_id TEXT,
  dumpster_id TEXT,
  can_number TEXT NOT NULL DEFAULT '',
  driver_id TEXT,
  driver_name TEXT NOT NULL DEFAULT '',
  facility_id TEXT,
  facility_name TEXT NOT NULL DEFAULT '',
  customer_id TEXT,
  customer_name TEXT NOT NULL DEFAULT '',
  ticket_number TEXT NOT NULL DEFAULT '',
  net_lb REAL,
  tons REAL,
  occurred_at TEXT NOT NULL
)`);
db.exec(`CREATE TABLE IF NOT EXISTS notification_reads (
  notification_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  read_at TEXT NOT NULL,
  PRIMARY KEY (notification_id, user_id),
  FOREIGN KEY (notification_id) REFERENCES notifications(id) ON DELETE CASCADE
)`);
db.exec("CREATE INDEX IF NOT EXISTS idx_notifications_created ON notifications(created_at)");

// ---------- Managed yards (additive) ----------
db.exec(`CREATE TABLE IF NOT EXISTS yards (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  lat REAL,
  lng REAL,
  notes TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  is_default INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`);
ensureColumn("dumpsters", "yard_id", "TEXT");
ensureColumn("trucks", "yard_id", "TEXT");
ensureColumn("jobs", "return_yard_id", "TEXT");
ensureColumn("dumpster_location_history", "yard_id", "TEXT");
ensureColumn("dumpster_location_history", "yard_name", "TEXT NOT NULL DEFAULT ''");
{
  const stamp = new Date().toISOString();
  if (!db.prepare("SELECT id FROM yards LIMIT 1").get()) {
    // Migrate the single configured yard into the table as the default "Main Yard".
    db.prepare(
      `INSERT INTO yards (id, name, address, lat, lng, notes, active, is_default, sort_order, created_at, updated_at)
       VALUES ('yard-main', ?, ?, ?, ?, '', 1, 1, 0, ?, ?)`,
    ).run(process.env.YARD_NAME || "Main Yard", COMPANY.yardAddress, COMPANY.yardLat, COMPANY.yardLng, stamp, stamp);
  }
  const def = db.prepare("SELECT id FROM yards WHERE is_default = 1 AND active = 1 ORDER BY sort_order LIMIT 1").get()
    || db.prepare("SELECT id FROM yards WHERE active = 1 ORDER BY sort_order, created_at LIMIT 1").get();
  if (def) {
    db.prepare("UPDATE yards SET is_default = CASE WHEN id = ? THEN 1 ELSE 0 END WHERE is_default != (CASE WHEN id = ? THEN 1 ELSE 0 END)").run(def.id, def.id);
    // Every can sitting in a yard (or in the shop) that has no yard yet goes to the default yard.
    db.prepare("UPDATE dumpsters SET yard_id = ? WHERE yard_id IS NULL AND status IN ('in_yard','needs_repair')").run(def.id);
  }
}

// ---------- DVIR (driver vehicle inspection report) rebuild, additive ----------
db.exec(`CREATE TABLE IF NOT EXISTS checklist_sections (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
)`);
ensureColumn("checklist_items", "section_id", "TEXT");
ensureColumn("checklist_items", "unsafe_if_failed", "INTEGER NOT NULL DEFAULT 0");
ensureColumn("checklist_items", "reg_ref", "TEXT NOT NULL DEFAULT ''");
ensureColumn("inspection_results", "item_label", "TEXT");
ensureColumn("inspection_results", "section_name", "TEXT");
ensureColumn("inspection_results", "out_of_service", "INTEGER NOT NULL DEFAULT 0");
ensureColumn("inspection_results", "defect_id", "TEXT");
ensureColumn("inspections", "dvir_version", "INTEGER NOT NULL DEFAULT 0");
ensureColumn("inspections", "performed_at", "TEXT");
ensureColumn("inspections", "gps_lat", "REAL");
ensureColumn("inspections", "gps_lng", "REAL");
ensureColumn("inspections", "gps_accuracy", "REAL");
ensureColumn("inspections", "outcome", "TEXT");
ensureColumn("inspections", "esign_consent_at", "TEXT");
ensureColumn("inspections", "client_id", "TEXT");
ensureColumn("attachments", "result_item_id", "TEXT");
ensureColumn("defects", "out_of_service", "INTEGER NOT NULL DEFAULT 0");
ensureColumn("defects", "item_id", "TEXT");
ensureColumn("defects", "certification", "TEXT");
ensureColumn("defects", "cert_name", "TEXT");
ensureColumn("defects", "cert_role", "TEXT");
ensureColumn("defects", "cert_signature_file", "TEXT");
db.exec(`CREATE TABLE IF NOT EXISTS dvir_reviews (
  id TEXT PRIMARY KEY,
  inspection_id TEXT NOT NULL,
  driver_id TEXT NOT NULL,
  truck_id TEXT NOT NULL,
  signature_name TEXT NOT NULL,
  signature_file TEXT,
  reviewed_at TEXT NOT NULL,
  FOREIGN KEY (inspection_id) REFERENCES inspections(id)
)`);
db.exec(`CREATE TABLE IF NOT EXISTS dvir_review_defects (
  review_id TEXT NOT NULL,
  defect_id TEXT NOT NULL,
  defect_state TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (review_id, defect_id),
  FOREIGN KEY (review_id) REFERENCES dvir_reviews(id)
)`);
db.exec("CREATE INDEX IF NOT EXISTS idx_inspections_date ON inspections(inspection_date)");
db.exec("CREATE INDEX IF NOT EXISTS idx_defects_truck_status ON defects(truck_id, status)");
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_inspections_client ON inspections(client_id) WHERE client_id IS NOT NULL");
if (!db.prepare("SELECT value FROM settings WHERE key = 'dvir_checklist_v1'").get()) {
  const stamp = new Date().toISOString();
  db.exec("BEGIN");
  try {
    // Freeze the wording of history before any item text is refreshed.
    db.exec(`UPDATE inspection_results SET item_label = (SELECT label FROM checklist_items c WHERE c.id = inspection_results.item_id) WHERE item_label IS NULL`);
    db.exec(`UPDATE defects SET item_id = (SELECT id FROM checklist_items c WHERE c.label = defects.item_label LIMIT 1) WHERE item_id IS NULL`);
    DVIR_SECTIONS.forEach(([id, name], index) => {
      db.prepare("INSERT OR IGNORE INTO checklist_sections (id, name, sort_order, active, updated_at) VALUES (?, ?, ?, 1, ?)").run(id, name, (index + 1) * 10, stamp);
    });
    db.prepare("INSERT OR IGNORE INTO checklist_sections (id, name, sort_order, active, updated_at) VALUES ('sec-other', 'Other items', 900, 1, ?)").run(stamp);
    const known = new Set(DVIR_ITEMS.map((row) => row[0]));
    DVIR_ITEMS.forEach(([id, sectionId, label, details, unsafe, ref], index) => {
      const order = (index + 1) * 10;
      const row = db.prepare("SELECT * FROM checklist_items WHERE id = ?").get(id);
      const stock = OLD_STOCK[id];
      if (!row) {
        db.prepare(
          "INSERT INTO checklist_items (id, label, details, sort_order, active, updated_at, section_id, unsafe_if_failed, reg_ref) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)",
        ).run(id, label, details, order, stamp, sectionId, unsafe, ref);
      } else if (stock && row.label === stock[0] && row.details === stock[1]) {
        db.prepare(
          "UPDATE checklist_items SET label=?, details=?, sort_order=?, section_id=?, unsafe_if_failed=?, reg_ref=?, updated_at=? WHERE id=?",
        ).run(label, details, order, sectionId, unsafe, ref, stamp, id);
      } else {
        // The office edited this item. Keep its wording, just file it in a section.
        db.prepare("UPDATE checklist_items SET sort_order=?, section_id=?, reg_ref=?, updated_at=? WHERE id=?").run(order, sectionId, ref, stamp, id);
      }
    });
    // Items the office added themselves go in "Other items" at the end.
    const extra = db.prepare("SELECT id FROM checklist_items WHERE section_id IS NULL ORDER BY sort_order").all();
    extra.forEach((row, index) => {
      if (known.has(row.id)) return;
      db.prepare("UPDATE checklist_items SET section_id='sec-other', sort_order=?, updated_at=? WHERE id=?").run(10000 + index * 10, stamp, row.id);
    });
    db.prepare("INSERT INTO settings (key, value) VALUES ('dvir_checklist_v1', ?)").run(stamp);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

// ---------- Go-live (additive) ----------
// Flag demo inspections/defects so the clear-sample-data script can find them, and remember how long
// each can sat on site at the moment it was picked up (the drop date is cleared by the pickup).
ensureColumn("inspections", "sample", "INTEGER NOT NULL DEFAULT 0");
ensureColumn("defects", "sample", "INTEGER NOT NULL DEFAULT 0");
ensureColumn("jobs", "pickup_days_on_site", "INTEGER");
db.exec("UPDATE inspections SET sample = 1 WHERE id = 'insp-yesterday' AND sample = 0");
db.exec("UPDATE defects SET sample = 1 WHERE id = 'defect-alarm' AND sample = 0");
db.exec("CREATE INDEX IF NOT EXISTS idx_jobs_scheduled ON jobs(scheduled_date)");

// ---------- Cancel / delete loads (additive) ----------
// A canceled load stays in history with a "Canceled" badge. We remember the status it had before,
// and any suggested can we released, so Undo can put things back.
ensureColumn("jobs", "cancelled_at", "TEXT");
ensureColumn("jobs", "cancel_reason", "TEXT NOT NULL DEFAULT ''");
ensureColumn("jobs", "cancelled_by", "TEXT NOT NULL DEFAULT ''");
ensureColumn("jobs", "status_before_cancel", "TEXT");
ensureColumn("jobs", "released_dumpster_id", "TEXT");
ensureColumn("jobs", "released_empty_dumpster_id", "TEXT");

// ---------- Job sites with PO numbers (additive, idempotent) ----------
// Each customer can have many job sites, each with its own PO #. A job remembers the site and a snapshot of the
// site label and PO # at booking time, so history stays right if the site is edited later.
ensureColumn("customer_sites", "po_number", "TEXT NOT NULL DEFAULT ''");
ensureColumn("customer_sites", "contact_name", "TEXT NOT NULL DEFAULT ''");
ensureColumn("customer_sites", "contact_phone", "TEXT NOT NULL DEFAULT ''");
ensureColumn("customer_sites", "status", "TEXT NOT NULL DEFAULT 'active'");
ensureColumn("customer_sites", "lat", "REAL");
ensureColumn("customer_sites", "lng", "REAL");
ensureColumn("customer_sites", "created_at", "TEXT");
ensureColumn("customer_sites", "updated_at", "TEXT");
ensureColumn("jobs", "site_id", "TEXT");
ensureColumn("jobs", "site_label", "TEXT NOT NULL DEFAULT ''");
ensureColumn("jobs", "po_number", "TEXT NOT NULL DEFAULT ''");
ensureColumn("dumpsters", "site_id", "TEXT");
ensureColumn("job_requests", "po_number", "TEXT NOT NULL DEFAULT ''");
// Driver app v2: "Arrived" step, "Couldn't complete" flag, offline-safe uploads, notification detail.
// All additive and safe to run on every boot.
ensureColumn("jobs", "arrived_at", "TEXT");
ensureColumn("jobs", "issue_reason", "TEXT");
ensureColumn("jobs", "issue_note", "TEXT NOT NULL DEFAULT ''");
ensureColumn("jobs", "issue_at", "TEXT");
ensureColumn("jobs", "issue_by", "TEXT NOT NULL DEFAULT ''");
ensureColumn("jobs", "issue_photo_id", "TEXT");
ensureColumn("jobs", "issue_client_id", "TEXT");
ensureColumn("attachments", "client_id", "TEXT");
ensureColumn("notifications", "detail", "TEXT NOT NULL DEFAULT ''");
db.exec("CREATE INDEX IF NOT EXISTS idx_attachments_client ON attachments(client_id)");
db.exec("CREATE INDEX IF NOT EXISTS idx_jobs_site ON jobs(site_id)");
db.exec("CREATE INDEX IF NOT EXISTS idx_jobs_po ON jobs(po_number)");
{
  const stamp = new Date().toISOString();
  db.prepare("UPDATE customer_sites SET created_at = ? WHERE created_at IS NULL").run(stamp);
  db.prepare("UPDATE customer_sites SET updated_at = ? WHERE updated_at IS NULL").run(stamp);
}

// One-time link of existing jobs to their customer's site when the job address matches a site address.
// The job keeps its own address. Nothing is deleted or rewritten except the new site_id / site_label columns.
if (!db.prepare("SELECT value FROM settings WHERE key = 'sites_po_backfill_v1'").get()) {
  db.exec("BEGIN");
  try {
    const sites = db.prepare("SELECT id, customer_id, label, address FROM customer_sites ORDER BY created_at, id").all();
    if (sites.length) {
      const byCustomer = new Map();
      for (const site of sites) {
        const list = byCustomer.get(site.customer_id) || [];
        list.push({ ...site, key: normAddress(site.address) });
        byCustomer.set(site.customer_id, list);
      }
      const byName = new Map();
      for (const c of db.prepare("SELECT id, name FROM customers").all()) {
        const key = c.name.trim().toLowerCase();
        byName.set(key, byName.has(key) ? null : c.id); // ambiguous names are skipped
      }
      const link = db.prepare("UPDATE jobs SET site_id = ?, site_label = ? WHERE id = ? AND site_id IS NULL");
      for (const job of db.prepare("SELECT id, customer_id, customer_name, address FROM jobs WHERE site_id IS NULL").all()) {
        const customerId = job.customer_id || byName.get(String(job.customer_name || "").trim().toLowerCase()) || null;
        const key = normAddress(job.address);
        const hit = customerId && key ? (byCustomer.get(customerId) || []).find((s) => s.key === key) : null;
        if (hit) link.run(hit.id, hit.label || "", job.id);
      }
    }
    db.prepare("INSERT INTO settings (key, value) VALUES ('sites_po_backfill_v1', ?)").run(new Date().toISOString());
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

// Feature batch (map pins, stop order, photo toggle, truck log, booking requests). Additive only; safe on every boot.
db.exec(`CREATE TABLE IF NOT EXISTS truck_log (
  id TEXT PRIMARY KEY,
  truck_id TEXT,
  log_date TEXT NOT NULL,
  kind TEXT NOT NULL,
  miles REAL,
  gallons REAL,
  cost REAL,
  category TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`);
db.exec("CREATE INDEX IF NOT EXISTS idx_truck_log_date ON truck_log(log_date)");
db.exec(`CREATE TABLE IF NOT EXISTS booking_requests (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  size_yards REAL,
  desired_date TEXT,
  notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'new',
  job_id TEXT,
  decided_at TEXT,
  decided_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
)`);
db.exec("CREATE INDEX IF NOT EXISTS idx_booking_requests_status ON booking_requests(status)");
ensureColumn("booking_requests", "placement_lat", "REAL");
ensureColumn("booking_requests", "placement_lng", "REAL");
ensureColumn("booking_requests", "placement_note", "TEXT NOT NULL DEFAULT ''");
// Manual map pin for a can: set by hand on the map and kept until the can moves.
ensureColumn("dumpsters", "pin_manual", "INTEGER NOT NULL DEFAULT 0");
// Stop order source for a driver's day: 'manual' (owner/driver moved stops) or 'suggested'. Only informational.
ensureColumn("jobs", "route_order_source", "TEXT NOT NULL DEFAULT ''");
// A manual map pin is dropped once the can moves somewhere else (its address or place changes).
db.exec(`CREATE TRIGGER IF NOT EXISTS dumpsters_clear_manual_pin
AFTER UPDATE OF status, address, yard_id, facility_id ON dumpsters
WHEN NEW.pin_manual = 1 AND (NEW.status IS NOT OLD.status OR NEW.address IS NOT OLD.address OR NEW.yard_id IS NOT OLD.yard_id OR NEW.facility_id IS NOT OLD.facility_id)
BEGIN
  UPDATE dumpsters SET pin_manual = 0 WHERE id = NEW.id;
END;
`);

// Driver can corrections ("Wrong dumpster? Change"). Additive only.
db.exec(`CREATE TABLE IF NOT EXISTS job_can_changes (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  slot TEXT NOT NULL DEFAULT 'main',
  old_dumpster_id TEXT,
  new_dumpster_id TEXT,
  old_number TEXT NOT NULL DEFAULT '',
  new_number TEXT NOT NULL DEFAULT '',
  changed_by_id TEXT,
  changed_by_name TEXT NOT NULL DEFAULT '',
  changed_by_role TEXT NOT NULL DEFAULT '',
  job_status TEXT NOT NULL DEFAULT '',
  effects_moved INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  client_id TEXT,
  changed_at TEXT NOT NULL
)`);
db.exec("CREATE INDEX IF NOT EXISTS idx_job_can_changes_job ON job_can_changes(job_id, changed_at)");
// Where each can was just before a stop was completed, so a later correction can put the wrong can back.
db.exec(`CREATE TABLE IF NOT EXISTS job_can_snapshots (
  job_id TEXT NOT NULL,
  dumpster_id TEXT NOT NULL,
  slot TEXT NOT NULL DEFAULT 'main',
  state TEXT NOT NULL,
  taken_at TEXT NOT NULL,
  PRIMARY KEY (job_id, dumpster_id)
)`);

// Materials hauled away (Commingled, Clean Wood, Drywall, Metal, ...). Additive only.
db.exec(`CREATE TABLE IF NOT EXISTS materials (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  hidden INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
)`);
for (const [i, name] of ["Commingled", "Clean Wood", "Drywall", "Metal"].entries()) {
  const exists = db.prepare("SELECT id FROM materials WHERE lower(name) = lower(?)").get(name);
  if (!exists && !db.prepare("SELECT value FROM settings WHERE key = 'materials_seeded'").get()) {
    db.prepare("INSERT INTO materials (id, name, hidden, sort_order, created_at) VALUES (?, ?, 0, ?, ?)").run(`material-${name.toLowerCase().replace(/\s+/g, "-")}`, name, i, new Date().toISOString());
  }
}
db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('materials_seeded', '1')").run();
// The material on a load lives on the job (one material per load). Dump trips not tied to a job keep their own.
ensureColumn("jobs", "material_id", "TEXT");
ensureColumn("dump_trips", "material_id", "TEXT");

// Dual access: one person can use both Dispatch (office) and Driver views. Additive only.
// office_access: a driver login (PIN) that may also open Dispatch. driver_access + linked_driver_id: an office
// login (password) that may also open the Driver view as that driver profile.
ensureColumn("users", "office_access", "INTEGER NOT NULL DEFAULT 0");
ensureColumn("users", "driver_access", "INTEGER NOT NULL DEFAULT 0");
ensureColumn("users", "linked_driver_id", "TEXT");
ensureColumn("sessions", "view", "TEXT NOT NULL DEFAULT ''");
// Link the owner (one driver named "Harrison Anderson") once; see access.js.
migrateOwnerDualAccess();

// Dump facility pricing: default $/ton + min fee, plus optional per-material overrides or "not accepted". Additive only.
ensureColumn("facilities", "default_rate_per_ton", "REAL");
ensureColumn("facilities", "default_min_fee", "REAL");
db.exec(`CREATE TABLE IF NOT EXISTS facility_material_rates (
  facility_id TEXT NOT NULL,
  material_id TEXT NOT NULL,
  rate_per_ton REAL,
  min_fee REAL,
  not_accepted INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (facility_id, material_id),
  FOREIGN KEY (facility_id) REFERENCES facilities(id) ON DELETE CASCADE,
  FOREIGN KEY (material_id) REFERENCES materials(id) ON DELETE CASCADE
)`);
// Sample pricing ONLY when sample facilities exist (dev/demo/test databases). Live databases stay blank until entered.
if (
  !db.prepare("SELECT value FROM settings WHERE key = 'sample_dump_pricing_seeded'").get() &&
  db.prepare("SELECT 1 FROM facilities WHERE sample = 1 LIMIT 1").get()
) {
  const stamp = new Date().toISOString();
  db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('driving_cost_per_hour', '120')").run();
  db.prepare("UPDATE facilities SET default_rate_per_ton = 58, default_min_fee = 25 WHERE id = 'fac-east' AND sample = 1 AND default_rate_per_ton IS NULL").run();
  db.prepare("UPDATE facilities SET default_rate_per_ton = 82, default_min_fee = 40 WHERE id = 'fac-north' AND sample = 1 AND default_rate_per_ton IS NULL").run();
  const wood = db.prepare("SELECT id FROM materials WHERE lower(name) = 'clean wood'").get();
  if (wood) {
    db.prepare("INSERT OR IGNORE INTO facility_material_rates (facility_id, material_id, rate_per_ton, min_fee, not_accepted, updated_at) VALUES ('fac-east', ?, 38, 20, 0, ?)").run(wood.id, stamp);
    db.prepare("INSERT OR IGNORE INTO facility_material_rates (facility_id, material_id, rate_per_ton, min_fee, not_accepted, updated_at) VALUES ('fac-north', ?, NULL, NULL, 1, ?)").run(wood.id, stamp);
  }
  db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('sample_dump_pricing_seeded', '1')").run();
}

// LEED & C&D waste diversion tracking on facilities, per-material overrides, and customer job sites. Additive only.
ensureColumn("facilities", "leed_certified", "INTEGER NOT NULL DEFAULT 0");
ensureColumn("facilities", "facility_type", "TEXT NOT NULL DEFAULT ''");
ensureColumn("facilities", "default_diversion_pct", "REAL");
ensureColumn("facilities", "cert_number", "TEXT NOT NULL DEFAULT ''");
ensureColumn("facilities", "cert_expires", "TEXT NOT NULL DEFAULT ''");
ensureColumn("facilities", "cert_filename", "TEXT NOT NULL DEFAULT ''");
ensureColumn("facilities", "cert_original_name", "TEXT NOT NULL DEFAULT ''");
ensureColumn("facilities", "cert_mime", "TEXT NOT NULL DEFAULT ''");
ensureColumn("facility_material_rates", "diversion_pct", "REAL");
ensureColumn("customer_sites", "leed_project", "INTEGER NOT NULL DEFAULT 0");
ensureColumn("customer_sites", "leed_project_name", "TEXT NOT NULL DEFAULT ''");
ensureColumn("customer_sites", "leed_project_number", "TEXT NOT NULL DEFAULT ''");
ensureColumn("customer_sites", "leed_target_pct", "REAL");

// Sample LEED diversion data ONLY when sample facilities exist (dev/demo/test). Live databases stay blank.
if (
  !db.prepare("SELECT value FROM settings WHERE key = 'sample_leed_seeded'").get() &&
  db.prepare("SELECT 1 FROM facilities WHERE sample = 1 LIMIT 1").get()
) {
  const stamp = new Date().toISOString();
  db.prepare("UPDATE facilities SET facility_type = 'landfill', leed_certified = 0, default_diversion_pct = 0, cert_number = 'CO-LF-1042' WHERE id = 'fac-east' AND sample = 1 AND default_diversion_pct IS NULL").run();
  db.prepare("UPDATE facilities SET facility_type = 'mrf', leed_certified = 1, default_diversion_pct = 75, cert_number = 'RCI-MRF-2088', cert_expires = '2027-12-31' WHERE id = 'fac-north' AND sample = 1 AND default_diversion_pct IS NULL").run();
  const wood = db.prepare("SELECT id FROM materials WHERE lower(name) = 'clean wood'").get();
  if (wood) {
    db.prepare("UPDATE facility_material_rates SET diversion_pct = 100 WHERE facility_id = 'fac-east' AND material_id = ? AND diversion_pct IS NULL").run(wood.id);
  }
  const site = db.prepare("SELECT id FROM customer_sites WHERE lower(label) LIKE '%capitol%' OR lower(address) LIKE '%400 e 11th%' LIMIT 1").get();
  if (site) {
    db.prepare("UPDATE customer_sites SET leed_project = 1, leed_project_name = 'Capitol Hill LEED Remodel', leed_project_number = 'USGBC-10042819', leed_target_pct = 75, updated_at = ? WHERE id = ?").run(stamp, site.id);
  }
  db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('sample_leed_seeded', '1')").run();
}


// Dispatch calendar: office notes and meetings. Additive only (new table, nothing existing is touched).
db.exec(`CREATE TABLE IF NOT EXISTS calendar_items (
  id TEXT PRIMARY KEY,
  item_type TEXT NOT NULL CHECK(item_type IN ('meeting','note')),
  title TEXT NOT NULL,
  item_date TEXT NOT NULL,
  start_time TEXT NOT NULL DEFAULT '',
  end_time TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  customer_id TEXT,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`);
db.exec("CREATE INDEX IF NOT EXISTS idx_calendar_items_date ON calendar_items(item_date)");

// Sample calendar notes/meetings ONLY when sample data exists (dev/demo/test). Live databases stay empty.
if (
  !db.prepare("SELECT value FROM settings WHERE key = 'sample_calendar_seeded'").get() &&
  db.prepare("SELECT 1 FROM facilities WHERE sample = 1 LIMIT 1").get()
) {
  const stamp = new Date().toISOString();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: COMPANY.tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const shift = (days) => {
    const [y, m, d] = today.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
  };
  const cust = db.prepare("SELECT id FROM customers WHERE sample = 1 AND lower(name) LIKE '%capitol%' LIMIT 1").get()
    || db.prepare("SELECT id FROM customers WHERE sample = 1 ORDER BY name LIMIT 1").get();
  const ins = db.prepare(`INSERT OR IGNORE INTO calendar_items (id, item_type, title, item_date, start_time, end_time, location, notes, customer_id, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Sample', ?, ?)`);
  ins.run("cal-sample-walk", "meeting", "Site walkthrough", shift(1), "09:30", "10:30", "Sample job site", "Walk the site with the GC before the first drop.", cust?.id || null, stamp, stamp);
  ins.run("cal-sample-permit", "note", "Permit pickup reminder", shift(0), "", "", "", "Pick up the street permit before the morning drops.", null, stamp, stamp);
  ins.run("cal-sample-dispatch", "meeting", "Weekly dispatch check-in", shift(3), "15:00", "15:30", "Office", "Review next week's schedule with the drivers.", null, stamp, stamp);
  db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('sample_calendar_seeded', '1')").run();
}

// LEED paperwork: imported/scanned PDFs and photos filed under a LEED project site. Additive only.
db.exec(`CREATE TABLE IF NOT EXISTS leed_documents (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  title TEXT NOT NULL,
  doc_type TEXT NOT NULL,
  doc_date TEXT,
  notes TEXT,
  extracted_text TEXT,
  filename TEXT NOT NULL,
  original_name TEXT,
  mime TEXT NOT NULL,
  byte_size INTEGER,
  created_by TEXT,
  created_at TEXT,
  FOREIGN KEY (site_id) REFERENCES customer_sites(id) ON DELETE CASCADE
)`);
db.exec("CREATE INDEX IF NOT EXISTS idx_leed_documents_site ON leed_documents(site_id)");

// Sample LEED paperwork ONLY when sample data exists (dev/demo/test). Live databases stay empty.
if (
  !db.prepare("SELECT value FROM settings WHERE key = 'sample_leed_docs_seeded'").get() &&
  db.prepare("SELECT 1 FROM facilities WHERE sample = 1 LIMIT 1").get()
) {
  const site = db.prepare("SELECT id, leed_project_name, leed_project_number FROM customer_sites WHERE leed_project = 1 ORDER BY id LIMIT 1").get();
  if (site) {
    const stamp = new Date().toISOString();
    const pdf = (lines) => {
      const esc = (s) => s.replace(/[\\()]/g, (c) => `\\${c}`);
      const stream = `BT /F1 16 Tf 72 720 Td ${lines.map((l, i) => `${i ? "0 -26 Td " : ""}(${esc(l)}) Tj`).join(" ")} ET`;
      const objs = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
        `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
      ];
      let out = "%PDF-1.4\n";
      const offsets = [];
      objs.forEach((o, i) => { offsets.push(Buffer.byteLength(out)); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
      const xref = Buffer.byteLength(out);
      out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
      return Buffer.from(out, "latin1");
    };
    const proj = site.leed_project_name || "Sample LEED project";
    const num = site.leed_project_number || "";
    const docs = [
      { id: "leeddoc-sample-plan", title: "Construction Waste Management Plan", type: "waste_plan", date: "2026-11-02", name: "sample-waste-management-plan.pdf",
        lines: ["Construction Waste Management Plan", `Project: ${proj}`, `LEED Project #: ${num}`, "Date: 11/02/2026", "Goal: divert 75% of construction and demolition debris.", "Hauler: Haul It All Pros - Puyallup, WA"] },
      { id: "leeddoc-sample-summary", title: "Diversion Summary - November", type: "diversion_summary", date: "2026-12-01", name: "sample-diversion-summary.pdf",
        lines: ["Waste Diversion Summary", `Project: ${proj}`, `LEED Project #: ${num}`, "Date: 12/01/2026", "Weights in net tons from scale tickets."] },
    ];
    const ins = db.prepare(`INSERT OR IGNORE INTO leed_documents (id, site_id, title, doc_type, doc_date, notes, extracted_text, filename, original_name, mime, byte_size, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'application/pdf', ?, 'Sample', ?)`);
    for (const d of docs) {
      const buf = pdf(d.lines);
      const filename = `${d.id}.pdf`;
      try { fs.writeFileSync(path.join(uploadDir, filename), buf); } catch { continue; }
      ins.run(d.id, site.id, d.title, d.type, d.date, "Sample paperwork", d.lines.join("\n"), filename, d.name, buf.length, stamp);
    }
  }
  db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('sample_leed_docs_seeded', '1')").run();
}

// Can status tracking for the dumpster usage report. Additive only.
startCanTracking();

// Contract signing and customer paperwork. Additive only: new tables and columns, existing rows stay.
ensureColumn("customers", "customer_kind", "TEXT NOT NULL DEFAULT 'not_set'");
ensureColumn("customers", "billing_contact_name", "TEXT NOT NULL DEFAULT ''");
ensureColumn("customers", "billing_contact_email", "TEXT NOT NULL DEFAULT ''");
ensureColumn("customers", "po_required", "INTEGER NOT NULL DEFAULT 0");
ensureColumn("customers", "site_access_notes", "TEXT NOT NULL DEFAULT ''");
db.exec(`CREATE TABLE IF NOT EXISTS contract_versions (
  id TEXT PRIMARY KEY,
  version INTEGER NOT NULL UNIQUE,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT '',
  attorney_reviewed INTEGER NOT NULL DEFAULT 0,
  reviewed_at TEXT,
  reviewed_by TEXT NOT NULL DEFAULT ''
)`);
db.exec(`CREATE TABLE IF NOT EXISTS contracts (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  job_id TEXT,
  customer_kind TEXT NOT NULL,
  version_id TEXT NOT NULL,
  version_number INTEGER NOT NULL DEFAULT 1,
  wording TEXT NOT NULL,
  status TEXT NOT NULL,
  customer_name TEXT NOT NULL DEFAULT '',
  contact_name TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  billing_address TEXT NOT NULL DEFAULT '',
  project_address TEXT NOT NULL DEFAULT '',
  customer_initials_11 TEXT NOT NULL DEFAULT '',
  customer_initials_12 TEXT NOT NULL DEFAULT '',
  customer_esign_at TEXT,
  customer_printed_name TEXT NOT NULL DEFAULT '',
  customer_title TEXT NOT NULL DEFAULT '',
  customer_signature_file TEXT,
  customer_signed_at TEXT,
  customer_signed_via TEXT NOT NULL DEFAULT '',
  company_initials_11 TEXT NOT NULL DEFAULT '',
  company_printed_name TEXT NOT NULL DEFAULT '',
  company_title TEXT NOT NULL DEFAULT '',
  company_signature_file TEXT,
  company_signed_at TEXT,
  signed_at TEXT,
  signed_on TEXT NOT NULL DEFAULT '',
  expires_on TEXT NOT NULL DEFAULT '',
  pdf_file TEXT,
  pdf_sha256 TEXT,
  customer_pdf_file TEXT,
  token_hash TEXT,
  token_expires_at TEXT,
  token_used_at TEXT,
  token_canceled_at TEXT,
  copy_token_hash TEXT,
  copy_token_expires_at TEXT,
  copy_token_used_at TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT '',
  sample INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (customer_id) REFERENCES customers(id)
)`);
ensureColumn("contracts", "series_id", "TEXT");
db.exec("CREATE INDEX IF NOT EXISTS idx_contracts_customer ON contracts(customer_id, created_at)");
db.exec("CREATE INDEX IF NOT EXISTS idx_contracts_series ON contracts(series_id)");
db.exec("CREATE INDEX IF NOT EXISTS idx_contracts_job ON contracts(job_id)");
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_contracts_token ON contracts(token_hash) WHERE token_hash IS NOT NULL");
db.exec(`CREATE TABLE IF NOT EXISTS customer_documents (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  doc_type TEXT NOT NULL,
  doc_number TEXT NOT NULL DEFAULT '',
  expires_on TEXT NOT NULL DEFAULT '',
  last_verified_on TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  filename TEXT NOT NULL,
  original_name TEXT NOT NULL DEFAULT '',
  mime TEXT NOT NULL,
  byte_size INTEGER NOT NULL DEFAULT 0,
  replaced_by TEXT,
  superseded_at TEXT,
  removed_at TEXT,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  sample INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (customer_id) REFERENCES customers(id)
)`);
db.exec("CREATE INDEX IF NOT EXISTS idx_customer_documents_customer ON customer_documents(customer_id, created_at)");
db.exec(`CREATE TABLE IF NOT EXISTS reminder_log (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  stage TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  UNIQUE (kind, subject_id, stage)
)`);

// Repeating jobs. Additive only: new tables plus nullable columns on jobs. Existing rows stay as they are.
db.exec(`CREATE TABLE IF NOT EXISTS job_series (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK(status IN ('active','paused','stopped')),
  freq TEXT NOT NULL CHECK(freq IN ('weekly','biweekly','monthly')),
  anchor_date TEXT NOT NULL,
  end_date TEXT,
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL,
  lat REAL,
  lng REAL,
  job_type TEXT NOT NULL,
  size_id TEXT,
  notes TEXT NOT NULL DEFAULT '',
  driver_id TEXT,
  truck_id TEXT,
  facility_id TEXT,
  customer_id TEXT,
  site_id TEXT,
  site_label TEXT NOT NULL DEFAULT '',
  po_number TEXT NOT NULL DEFAULT '',
  return_yard_id TEXT,
  hourly_rate REAL,
  sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`);
db.exec(`CREATE TABLE IF NOT EXISTS job_series_skips (
  series_id TEXT NOT NULL,
  occurrence_date TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  PRIMARY KEY (series_id, occurrence_date)
)`);
ensureColumn("jobs", "series_id", "TEXT");
ensureColumn("jobs", "occurrence_date", "TEXT");
ensureColumn("jobs", "series_detached", "INTEGER NOT NULL DEFAULT 0");
ensureColumn("job_series", "placement_lat", "REAL");
ensureColumn("job_series", "placement_lng", "REAL");
ensureColumn("job_series", "placement_note", "TEXT NOT NULL DEFAULT ''");
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_series_occurrence ON jobs(series_id, occurrence_date) WHERE series_id IS NOT NULL AND occurrence_date IS NOT NULL");
db.exec("CREATE INDEX IF NOT EXISTS idx_jobs_series ON jobs(series_id)");
