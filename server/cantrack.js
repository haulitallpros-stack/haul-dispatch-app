// Records every dumpster status change from this release forward, so usage reports
// can count days on site without guessing. Additive table; nothing existing is rewritten.
import { randomUUID } from "node:crypto";
import { db } from "./db.js";
import { companyDate, nowIso } from "./util.js";

function ensureTrackColumns() {
  db.exec(`CREATE TABLE IF NOT EXISTS dumpster_status_events (
    id TEXT PRIMARY KEY,
    dumpster_id TEXT NOT NULL,
    at TEXT NOT NULL,
    day TEXT NOT NULL,
    status TEXT NOT NULL,
    retired INTEGER NOT NULL DEFAULT 0,
    source TEXT NOT NULL DEFAULT '',
    job_id TEXT,
    note TEXT NOT NULL DEFAULT ''
  )`);
  const cols = new Set(db.prepare("PRAGMA table_info(dumpster_status_events)").all().map((c) => c.name));
  if (!cols.has("location_since")) db.exec("ALTER TABLE dumpster_status_events ADD COLUMN location_since TEXT");
  if (!cols.has("dropped_at")) db.exec("ALTER TABLE dumpster_status_events ADD COLUMN dropped_at TEXT");
  if (!cols.has("rental_started_at")) db.exec("ALTER TABLE dumpster_status_events ADD COLUMN rental_started_at TEXT");
  db.exec("CREATE INDEX IF NOT EXISTS idx_can_status_events_can ON dumpster_status_events(dumpster_id, at)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_can_status_events_day ON dumpster_status_events(day)");
}

export function recordDumpsterStatus(dumpsterId, source, extra = {}) {
  if (!dumpsterId) return;
  ensureTrackColumns();
  const can = db.prepare("SELECT id, status, retired, location_since, dropped_at, rental_started_at FROM dumpsters WHERE id = ?").get(dumpsterId);
  if (!can) return;
  const at = extra.at || nowIso();
  db.prepare(
    `INSERT INTO dumpster_status_events (
      id, dumpster_id, at, day, status, retired, source, job_id, note, location_since, dropped_at, rental_started_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    randomUUID(),
    dumpsterId,
    at,
    companyDate(at),
    can.status,
    can.retired ? 1 : 0,
    source || "edit",
    extra.jobId || null,
    extra.note || "",
    can.location_since || null,
    can.dropped_at || null,
    can.rental_started_at || null,
  );
}

export function recordDumpsterStatuses(ids, source, extra = {}) {
  for (const id of ids) recordDumpsterStatus(id, source, extra);
}

// First boot of this release: snapshot every can as it sits now. Past days are reconstructed
// from jobs and manual location history; they are not filled in as idle.
export function startCanTracking() {
  ensureTrackColumns();
  const cols = db.prepare("PRAGMA table_info(dumpsters)").all();
  if (!cols.some((col) => col.name === "created_at")) db.exec("ALTER TABLE dumpsters ADD COLUMN created_at TEXT");

  if (db.prepare("SELECT value FROM settings WHERE key = 'can_status_tracking_v1'").get()) return;
  const stamp = nowIso();
  db.exec("BEGIN");
  try {
    const cans = db.prepare("SELECT id, status, retired, location_since, dropped_at, rental_started_at FROM dumpsters").all();
    const ins = db.prepare(
      `INSERT INTO dumpster_status_events (
        id, dumpster_id, at, day, status, retired, source, job_id, note, location_since, dropped_at, rental_started_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'snapshot', NULL, 'Status when usage tracking started.', ?, ?, ?)`,
    );
    for (const can of cans) {
      ins.run(randomUUID(), can.id, stamp, companyDate(stamp), can.status, can.retired ? 1 : 0, can.location_since || null, can.dropped_at || null, can.rental_started_at || null);
    }
    db.prepare("INSERT INTO settings (key, value) VALUES ('can_status_tracking_v1', ?)").run(stamp);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function trackingStartedAt() {
  return db.prepare("SELECT value FROM settings WHERE key = 'can_status_tracking_v1'").get()?.value || null;
}
