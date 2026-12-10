#!/usr/bin/env node
// Removes the demo ("sample") data before the company goes live.
//
//   node scripts/clear-sample-data.mjs                 DRY RUN. Prints what would be removed. Changes nothing.
//   node scripts/clear-sample-data.mjs --apply         Takes its own backup first, then removes the sample data.
//   --data-dir=/path       Use another data folder (default: $DATA_DIR or ./data)
//   --keep-facilities      Keep facilities even if they are flagged as sample
//
// KEPT: all dumpsters (cans), sizes, trucks (Unit 1), yards, the DVIR checklist, settings, the office login.
// REMOVED: everything flagged sample (drivers and their logins, customers and sites, jobs, hourly time segments,
// job requests, dump trips, photos and scale tickets, inspections, defects, notifications, flagged facilities),
// and anything that only exists because of them. Real records that point at removed rows are detached, not deleted.
// Stop the app before using --apply.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name) => args.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);
const here = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(opt("--data-dir") || process.env.DATA_DIR || path.join(here, "..", "data"));
const apply = flag("--apply");
const keepFacilities = flag("--keep-facilities");
const dbFile = path.join(dataDir, "haul.db");

if (!fs.existsSync(dbFile)) {
  console.error(`No database at ${dbFile}`);
  process.exit(1);
}

const db = new DatabaseSync(dbFile);
db.exec("PRAGMA foreign_keys = ON");

const hasCol = (table, col) => db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);
const hasTable = (table) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
const marks = (list) => list.map(() => "?").join(",");
const rows = (sql, ...p) => db.prepare(sql).all(...p);
const ids = (sql, ...p) => rows(sql, ...p).map((r) => Object.values(r)[0]);
const inList = (col, list) => (list.length ? `${col} IN (${marks(list)})` : "0");

// ---------- find everything to remove ----------
const jobs = ids("SELECT id FROM jobs WHERE sample = 1");
const drivers = ids("SELECT id FROM drivers WHERE sample = 1");
const customers = ids("SELECT id FROM customers WHERE sample = 1");
const facilities = keepFacilities ? [] : ids("SELECT id FROM facilities WHERE sample = 1");
const users = drivers.length ? ids(`SELECT id FROM users WHERE ${inList("driver_id", drivers)}`, ...drivers) : [];
const sessions = users.length ? ids(`SELECT token FROM sessions WHERE ${inList("user_id", users)}`, ...users) : [];

const sampleInsp = new Set();
if (hasCol("inspections", "sample")) for (const id of ids("SELECT id FROM inspections WHERE sample = 1")) sampleInsp.add(id);
else for (const id of ids("SELECT id FROM inspections WHERE id = 'insp-yesterday'")) sampleInsp.add(id);
if (drivers.length) for (const id of ids(`SELECT id FROM inspections WHERE ${inList("driver_id", drivers)}`, ...drivers)) sampleInsp.add(id);
const inspections = [...sampleInsp];

const trips = ids(
  `SELECT id FROM dump_trips WHERE sample = 1 OR ${inList("job_id", jobs)} OR ${inList("facility_id", facilities)}`,
  ...jobs, ...facilities,
);

const defectWhere = [`${inList("inspection_id", inspections)}`];
const defectParams = [...inspections];
if (hasCol("defects", "sample")) defectWhere.push("sample = 1");
else { defectWhere.push("id = 'defect-alarm'"); }
const defects = ids(`SELECT id FROM defects WHERE ${defectWhere.join(" OR ")}`, ...defectParams);

const attachments = rows(
  `SELECT id, filename FROM attachments WHERE sample = 1 OR ${inList("job_id", jobs)} OR ${inList("dump_trip_id", trips)} OR ${inList("inspection_id", inspections)}`,
  ...jobs, ...trips, ...inspections,
);
const reviews = hasTable("dvir_reviews") && inspections.length ? ids(`SELECT id FROM dvir_reviews WHERE ${inList("inspection_id", inspections)}`, ...inspections) : [];
const requests = hasTable("job_requests") ? ids(`SELECT id FROM job_requests WHERE ${inList("job_id", jobs)}`, ...jobs) : [];
const segments = ids(`SELECT id FROM time_segments WHERE ${inList("job_id", jobs)}`, ...jobs);
const notifications = hasTable("notifications")
  ? ids(
    `SELECT id FROM notifications WHERE ${inList("job_id", jobs)} OR ${inList("dump_trip_id", trips)} OR ${inList("driver_id", drivers)} OR ${inList("customer_id", customers)} OR ${inList("facility_id", facilities)}`,
    ...jobs, ...trips, ...drivers, ...customers, ...facilities,
  )
  : [];
const sites = customers.length ? ids(`SELECT id FROM customer_sites WHERE ${inList("customer_id", customers)}`, ...customers) : [];

// Real records that point at rows about to go: detached (never deleted).
const keptJobs = rows("SELECT id, customer_name, driver_id, customer_id, facility_id FROM jobs WHERE sample = 0");
const detach = {
  jobsDriver: jobs.length || drivers.length ? ids(`SELECT id FROM jobs WHERE sample = 0 AND ${inList("driver_id", drivers)}`, ...drivers) : [],
  jobsCustomer: ids(`SELECT id FROM jobs WHERE sample = 0 AND ${inList("customer_id", customers)}`, ...customers),
  jobsFacility: ids(`SELECT id FROM jobs WHERE sample = 0 AND ${inList("facility_id", facilities)}`, ...facilities),
  cansFacility: ids(`SELECT id FROM dumpsters WHERE ${inList("facility_id", facilities)}`, ...facilities),
  cansCustomer: hasCol("dumpsters", "customer_id") ? ids(`SELECT id FROM dumpsters WHERE ${inList("customer_id", customers)}`, ...customers) : [],
  ticketsFacility: ids(`SELECT id FROM attachments WHERE ${inList("facility_id", facilities)}`, ...facilities).filter((id) => !attachments.some((a) => a.id === id)),
};
const cansToYard = ids(
  `SELECT id FROM dumpsters WHERE status != 'in_yard' AND (${inList("customer_id", customers)} OR ${inList("facility_id", facilities)})`,
  ...customers, ...facilities,
);

const files = new Set();
for (const a of attachments) if (a.filename) files.add(a.filename);
if (inspections.length) {
  for (const r of rows(`SELECT signature_file FROM inspections WHERE ${inList("id", inspections)}`, ...inspections)) if (r.signature_file) files.add(r.signature_file);
}
if (defects.length) {
  for (const r of rows(`SELECT photo_file, cert_signature_file FROM defects WHERE ${inList("id", defects)}`, ...defects)) {
    if (r.photo_file) files.add(r.photo_file);
    if (r.cert_signature_file) files.add(r.cert_signature_file);
  }
}
if (reviews.length) for (const r of rows(`SELECT signature_file FROM dvir_reviews WHERE ${inList("id", reviews)}`, ...reviews)) if (r.signature_file) files.add(r.signature_file);

const keepCount = (sql) => db.prepare(sql).get().n;
const summary = [
  ["Drivers", drivers.length],
  ["Driver logins (users)", users.length],
  ["Signed-in sessions of those drivers", sessions.length],
  ["Customers", customers.length],
  ["Customer sites", sites.length],
  ["Jobs", jobs.length],
  ["Hourly time segments", segments.length],
  ["Customer job requests", requests.length],
  ["Dump trips", trips.length],
  ["Photos and scale tickets (database rows)", attachments.length],
  ["Inspections (DVIRs)", inspections.length],
  ["Office DVIR reviews", reviews.length],
  ["Defects", defects.length],
  ["Notifications", notifications.length],
  ["Facilities", facilities.length],
];

console.log(`Data folder: ${dataDir}`);
console.log(apply ? "MODE: APPLY (a backup is taken first)\n" : "MODE: DRY RUN (nothing is changed; add --apply to do it)\n");
console.log("Will remove:");
for (const [label, n] of summary) console.log(`  ${String(n).padStart(4)}  ${label}`);
console.log(`  ${String(files.size).padStart(4)}  Files in uploads/ tied to those rows`);
console.log("\nWill detach (kept, but unlinked from removed rows):");
console.log(`  ${String(new Set([...detach.jobsDriver, ...detach.jobsCustomer, ...detach.jobsFacility]).size).padStart(4)}  Real jobs (kept: ${keptJobs.map((j) => `"${j.customer_name}"`).join(", ") || "none"})`);
console.log(`  ${String(new Set([...detach.cansFacility, ...detach.cansCustomer]).size).padStart(4)}  Cans linked to a removed customer or facility`);
console.log(`  ${String(cansToYard.length).padStart(4)}  Of those cans away from the yard that go back to the yard`);
console.log("\nStays untouched:");
console.log(`  ${String(keepCount("SELECT COUNT(*) AS n FROM dumpsters")).padStart(4)}  Cans (dumpsters)`);
console.log(`  ${String(keepCount("SELECT COUNT(*) AS n FROM sizes")).padStart(4)}  Sizes`);
console.log(`  ${String(keepCount("SELECT COUNT(*) AS n FROM trucks")).padStart(4)}  Trucks`);
console.log(`  ${String(keepCount("SELECT COUNT(*) AS n FROM yards")).padStart(4)}  Yards`);
console.log(`  ${String(keepCount("SELECT COUNT(*) AS n FROM checklist_items")).padStart(4)}  DVIR checklist items`);
console.log(`  ${String(keepCount("SELECT COUNT(*) AS n FROM settings")).padStart(4)}  Settings`);
console.log(`  ${String(keepCount("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'")).padStart(4)}  Office logins`);

if (!apply) {
  console.log("\nDry run only. Nothing was changed.");
  process.exit(0);
}

// ---------- backup first ----------
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const backupRoot = path.join(dataDir, "backups");
fs.mkdirSync(backupRoot, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "clear-sample-"));
const snap = path.join(tmp, "haul.db");
db.exec(`VACUUM INTO '${snap.replace(/'/g, "''")}'`);
const archive = path.join(backupRoot, `before-clear-sample-${stamp}.tar.gz`);
const tarArgs = ["-czf", archive, "-C", tmp, "haul.db"];
if (fs.existsSync(path.join(dataDir, "uploads"))) tarArgs.push("-C", dataDir, "uploads");
const tar = spawnSync("tar", tarArgs, { encoding: "utf8" });
fs.rmSync(tmp, { recursive: true, force: true });
if (tar.status !== 0) {
  console.error(`Backup failed, nothing was changed: ${tar.stderr}`);
  process.exit(1);
}
console.log(`\nBackup written: ${archive} (${(fs.statSync(archive).size / 1024).toFixed(0)} KB)`);

// ---------- apply, all or nothing ----------
const del = (table, col, list) => (list.length ? db.prepare(`DELETE FROM ${table} WHERE ${inList(col, list)}`).run(...list).changes : 0);
const nul = (table, col, list, setCol = col) => (list.length ? db.prepare(`UPDATE ${table} SET ${setCol} = NULL WHERE ${inList("id", list)}`).run(...list).changes : 0);
db.exec("BEGIN");
try {
  nul("jobs", "id", detach.jobsDriver, "driver_id");
  nul("jobs", "id", detach.jobsCustomer, "customer_id");
  nul("jobs", "id", detach.jobsFacility, "facility_id");
  nul("dumpsters", "id", detach.cansFacility, "facility_id");
  if (hasCol("dumpsters", "customer_id")) nul("dumpsters", "id", detach.cansCustomer, "customer_id");
  nul("attachments", "id", detach.ticketsFacility, "facility_id");
  if (cansToYard.length) {
    const yard = db.prepare("SELECT id, address, lat, lng FROM yards WHERE active = 1 ORDER BY is_default DESC, sort_order LIMIT 1").get();
    const today = new Date().toISOString().slice(0, 10);
    for (const id of cansToYard) {
      db.prepare(
        `UPDATE dumpsters SET status='in_yard', yard_id=?, customer_name='', customer_id=NULL, address=?, lat=?, lng=?, facility_id=NULL,
          location_since=?, dropped_at=NULL, rental_started_at=NULL WHERE id=?`,
      ).run(yard?.id || null, yard?.address || "", yard?.lat ?? null, yard?.lng ?? null, today, id);
    }
  }
  // Real attachments that hang off a removed trip lose the link only.
  if (trips.length) db.prepare(`UPDATE attachments SET dump_trip_id = NULL WHERE ${inList("dump_trip_id", trips)}`).run(...trips);

  if (reviews.length) del("dvir_review_defects", "review_id", reviews);
  del("dvir_reviews", "id", reviews);
  del("attachments", "id", attachments.map((a) => a.id));
  del("notifications", "id", notifications);
  del("job_requests", "id", requests);
  del("time_segments", "id", segments);
  del("dump_trips", "id", trips);
  del("defects", "id", defects);
  del("inspections", "id", inspections);
  del("jobs", "id", jobs);
  del("sessions", "token", sessions);
  del("users", "id", users);
  del("drivers", "id", drivers);
  del("customer_sites", "id", sites);
  del("customers", "id", customers);
  del("facilities", "id", facilities);
  const bad = db.prepare("PRAGMA foreign_key_check").all();
  if (bad.length) throw new Error(`Foreign key problems after cleanup: ${JSON.stringify(bad.slice(0, 3))}`);
  db.exec("COMMIT");
} catch (err) {
  db.exec("ROLLBACK");
  console.error(`Nothing was changed. ${err.message}`);
  console.error(`Backup kept at ${archive}`);
  process.exit(1);
}

// Files only go after the database change is safely committed, and only if no remaining row uses them.
let removedFiles = 0;
const stillUsed = new Set(ids("SELECT filename FROM attachments"));
for (const name of files) {
  if (!/^[a-zA-Z0-9._-]+$/.test(name) || stillUsed.has(name)) continue;
  const full = path.join(dataDir, "uploads", name);
  if (fs.existsSync(full)) { fs.rmSync(full); removedFiles += 1; }
}
console.log(`Done. Removed the rows above and ${removedFiles} files from uploads/.`);
console.log(`To undo, restore ${archive} (see README: Restore from a backup).`);
