// Restores a backup made by GET /api/admin/backup (a .tar.gz holding haul.db and uploads/).
// Runs BEFORE the app opens the database. The current data is moved aside, never deleted.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { hashSecret } from "./util.js";

export const PENDING_RESTORE = "restore-pending.tar.gz";

function fail(message) {
  const err = new Error(message);
  err.status = 400;
  return err;
}

// Only haul.db, BACKUP-INFO.txt and uploads/ files are allowed. No absolute paths, no "..", no links or devices.
export function checkArchiveEntries(archivePath) {
  const list = spawnSync("tar", ["-tvzf", archivePath], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (list.status !== 0) throw fail("That file is not a readable .tar.gz backup.");
  let hasDb = false;
  for (const line of list.stdout.split("\n").filter(Boolean)) {
    const type = line[0];
    if (type !== "-" && type !== "d") throw fail("The backup contains links or special files, so it was refused.");
    const name = line.split(/\s+/).slice(5).join(" ").replace(/^\.\//, "");
    if (name.startsWith("/") || name.split("/").includes("..")) throw fail("The backup has unsafe file paths, so it was refused.");
    if (name === "haul.db") hasDb = true;
    else if (name !== "BACKUP-INFO.txt" && name !== "uploads/" && !name.startsWith("uploads/")) throw fail(`Unexpected file in the backup: ${name.slice(0, 60)}`);
  }
  if (!hasDb) throw fail("That archive has no haul.db. Is it a backup from this app?");
}

function unpackAndCheck(archivePath, dataDir) {
  checkArchiveEntries(archivePath);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const work = path.join(dataDir, `.restore-${stamp}-${process.pid}`);
  fs.mkdirSync(work, { recursive: true });
  try {
    const untar = spawnSync("tar", ["-xzf", archivePath, "-C", work, "--no-same-owner"], { encoding: "utf8" });
    if (untar.status !== 0) throw fail(`Could not unpack the backup: ${untar.stderr.trim()}`);
    const newDb = path.join(work, "haul.db");
    if (!fs.existsSync(newDb)) throw fail("That archive has no haul.db.");
    const check = new DatabaseSync(newDb, { readOnly: true });
    const counts = {};
    try {
      const integrity = check.prepare("PRAGMA integrity_check").get().integrity_check;
      if (integrity !== "ok") throw fail(`The backup database failed its integrity check: ${integrity}`);
      for (const table of ["jobs", "dumpsters", "users", "customers", "facilities", "drivers"]) {
        try { counts[table] = check.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n; } catch { if (["jobs", "dumpsters", "users"].includes(table)) throw fail("That database is not from this app."); }
      }
    } finally {
      check.close();
    }
    return { work, stamp, counts };
  } catch (err) {
    fs.rmSync(work, { recursive: true, force: true });
    throw err;
  }
}

/** Checks an archive fully without changing anything. Returns row counts. */
export function validateArchive(archivePath, dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const { work, counts } = unpackAndCheck(archivePath, dataDir);
  fs.rmSync(work, { recursive: true, force: true });
  return counts;
}

// After a restore the box's old admin login must not survive on another machine.
// If ADMIN_PASSWORD is set, the admin's password becomes that. Every restored sign-in session is ended.
function resetAdminAfterRestore(dbFile) {
  const password = process.env.ADMIN_PASSWORD;
  const db = new DatabaseSync(dbFile);
  try {
    db.exec("DELETE FROM sessions");
    if (!password) return false;
    const username = process.env.ADMIN_USER || "admin";
    const row = db.prepare("SELECT id FROM users WHERE role = 'admin' AND username = ?").get(username)
      || db.prepare("SELECT id FROM users WHERE role = 'admin' ORDER BY created_at LIMIT 1").get();
    if (!row) return false;
    db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hashSecret(password), row.id);
    return true;
  } finally {
    db.close();
  }
}

export function restoreFromArchive(archivePath, dataDir) {
  if (!fs.existsSync(archivePath)) throw new Error(`Backup file not found: ${archivePath}`);
  fs.mkdirSync(dataDir, { recursive: true });
  const { work, stamp, counts } = unpackAndCheck(archivePath, dataDir);
  try {
    // Everything checks out. Move the current data aside, then move the backup in.
    const aside = path.join(dataDir, `pre-restore-${stamp}`);
    fs.mkdirSync(aside, { recursive: true });
    for (const name of ["haul.db", "haul.db-wal", "haul.db-shm", "uploads"]) {
      const from = path.join(dataDir, name);
      if (fs.existsSync(from)) fs.renameSync(from, path.join(aside, name));
    }
    fs.renameSync(path.join(work, "haul.db"), path.join(dataDir, "haul.db"));
    const uploads = path.join(work, "uploads");
    if (fs.existsSync(uploads)) fs.renameSync(uploads, path.join(dataDir, "uploads"));
    const adminReset = resetAdminAfterRestore(path.join(dataDir, "haul.db"));
    return { aside, counts, adminReset };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
