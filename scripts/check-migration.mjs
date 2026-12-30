// Proves the job-sites/PO and driver-app v2 migrations are safe on a database: runs it on a COPY (never the source), then checks
// nothing was lost or changed and that booting again is a no-op.
//
//   node scripts/check-migration.mjs <data-dir> [--downgrade]
//
// <data-dir> holds haul.db (+ -wal/-shm). It is only read. --downgrade first strips the new columns from the copy,
// so a database that was already migrated can be tested as if it were the old version.
import { DatabaseSync } from "node:sqlite";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = path.resolve(process.argv[2] || "");
const downgrade = process.argv.includes("--downgrade");
if (!process.argv[2] || !fs.existsSync(path.join(src, "haul.db"))) {
  console.error("usage: node scripts/check-migration.mjs <data-dir containing haul.db> [--downgrade]");
  process.exit(2);
}

const NEW_COLUMNS = {
  customer_sites: ["po_number", "contact_name", "contact_phone", "status", "lat", "lng", "created_at", "updated_at"],
  jobs: ["site_id", "site_label", "po_number", "arrived_at", "issue_reason", "issue_note", "issue_at", "issue_by", "issue_photo_id", "issue_client_id", "series_id", "occurrence_date", "series_detached"],
  dumpsters: ["site_id"],
  job_requests: ["po_number"],
  attachments: ["client_id"],
  notifications: ["detail"],
};
const MARKER = "sites_po_backfill_v1";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "haul-migration-"));
const failures = [];
const fail = (msg) => failures.push(msg);
try {
  fs.cpSync(src, tmp, { recursive: true });
  const dbPath = path.join(tmp, "haul.db");

  if (downgrade) {
    const db = new DatabaseSync(dbPath);
    db.prepare("DELETE FROM settings WHERE key = ?").run(MARKER);
    for (const name of ["idx_jobs_site", "idx_jobs_po", "idx_attachments_client", "idx_jobs_series_occurrence", "idx_jobs_series"]) db.exec(`DROP INDEX IF EXISTS ${name}`);
    db.exec("DROP TABLE IF EXISTS job_series_skips");
    db.exec("DROP TABLE IF EXISTS job_series");
    for (const [table, cols] of Object.entries(NEW_COLUMNS)) {
      const have = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
      for (const col of cols) if (have.has(col)) db.exec(`ALTER TABLE ${table} DROP COLUMN ${col}`);
    }
    db.close();
  }

  const newCols = new Set(Object.entries(NEW_COLUMNS).flatMap(([t, cols]) => cols.map((c) => `${t}.${c}`)));
  const snapshot = (onlyOld) => {
    const db = new DatabaseSync(dbPath);
    const out = {};
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((t) => t.name);
    for (const table of tables) {
      let cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
      if (onlyOld) cols = cols.filter((c) => !newCols.has(`${table}.${c}`));
      const rows = db.prepare(`SELECT ${cols.map((c) => `"${c}"`).join(", ")} FROM ${table} ORDER BY rowid`).all();
      const hash = createHash("sha256");
      for (const row of rows) hash.update(JSON.stringify(row));
      out[table] = { count: rows.length, hash: hash.digest("hex"), cols: new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name)) };
    }
    const extra = {
      jobs: db.prepare("SELECT COUNT(*) AS n FROM jobs").get().n,
    };
    db.close();
    return { tables: out, extra };
  };

  const boot = () => {
    const res = spawnSync(process.execPath, ["--no-warnings", "--input-type=module", "-e", 'await import("./server/db.js"); process.exit(0)'], {
      cwd: root,
      env: { ...process.env, DATA_DIR: tmp, NODE_ENV: "production", SEED_SAMPLE_DATA: "", GEOCODE_DISABLED: "1" },
      encoding: "utf8",
    });
    if (res.status !== 0) { fail("boot failed: " + (res.stderr || res.stdout).slice(0, 400)); }
  };

  const before = snapshot(true);
  boot();
  const after = snapshot(false);
  const afterOld = snapshot(true);

  for (const [table, b] of Object.entries(before.tables)) {
    const a = afterOld.tables[table];
    if (!a) { fail(`table ${table} disappeared`); continue; }
    if (table === "settings") {
      if (a.count < b.count) fail("settings lost rows");
      continue;
    }
    if (a.count !== b.count) fail(`${table}: ${b.count} rows before, ${a.count} after`);
    else if (a.hash !== b.hash) fail(`${table}: existing column values changed`);
  }
  for (const [table, cols] of Object.entries(NEW_COLUMNS)) {
    for (const col of cols) if (!after.tables[table]?.cols.has(col)) fail(`missing new column ${table}.${col}`);
  }

  const db = new DatabaseSync(dbPath);
  const marker = db.prepare("SELECT value FROM settings WHERE key = ?").get(MARKER);
  if (!marker) fail("backfill marker not written");
  const linked = db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE site_id IS NOT NULL").get().n;
  const dangling = db.prepare("SELECT COUNT(*) AS n FROM jobs j WHERE j.site_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM customer_sites s WHERE s.id = j.site_id)").get().n;
  if (dangling) fail(`${dangling} jobs point at a site that does not exist`);
  const wrongOwner = db.prepare("SELECT COUNT(*) AS n FROM jobs j JOIN customer_sites s ON s.id = j.site_id WHERE j.customer_id IS NOT NULL AND s.customer_id != j.customer_id").get().n;
  if (wrongOwner) fail(`${wrongOwner} jobs linked to another customer's site`);
  const badStatus = db.prepare("SELECT COUNT(*) AS n FROM customer_sites WHERE status NOT IN ('active','closed')").get().n;
  if (badStatus) fail("site with an invalid status");
  const siteCount = db.prepare("SELECT COUNT(*) AS n FROM customer_sites").get().n;
  db.close();

  boot();
  const again = snapshot(false);
  for (const [table, a] of Object.entries(after.tables)) {
    const b = again.tables[table];
    if (!b || b.count !== a.count || b.hash !== a.hash) fail(`second boot changed ${table}`);
  }

  const lines = Object.entries(before.tables).map(([t, b]) => `${t}: ${b.count} -> ${after.tables[t].count}`);
  console.log(lines.join("\n"));
  console.log(`customer_sites: ${siteCount}; jobs linked to a site by the backfill: ${linked} of ${before.extra.jobs}`);
  console.log(`new columns present: ${Object.entries(NEW_COLUMNS).map(([t, c]) => `${t}(${c.length})`).join(", ")}`);
  if (failures.length) {
    console.error("MIGRATION CHECK FAILED\n- " + failures.join("\n- "));
    process.exitCode = 1;
  } else {
    console.log("MIGRATION OK: nothing lost or changed, backfill marker set, second boot is a no-op.");
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
