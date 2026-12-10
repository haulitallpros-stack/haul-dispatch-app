// Restores a backup made by GET /api/admin/backup (a .tar.gz holding haul.db and uploads/).
// Runs BEFORE the app opens the database. The current data is moved aside, never deleted.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";

export function restoreFromArchive(archivePath, dataDir) {
  if (!fs.existsSync(archivePath)) throw new Error(`Backup file not found: ${archivePath}`);
  fs.mkdirSync(dataDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const work = path.join(dataDir, `.restore-${stamp}`);
  fs.mkdirSync(work, { recursive: true });
  try {
    const untar = spawnSync("tar", ["-xzf", archivePath, "-C", work], { encoding: "utf8" });
    if (untar.status !== 0) throw new Error(`Could not unpack the backup: ${untar.stderr.trim()}`);
    const newDb = path.join(work, "haul.db");
    if (!fs.existsSync(newDb)) throw new Error("That archive has no haul.db. Is it a backup from this app?");
    const check = new DatabaseSync(newDb, { readOnly: true });
    try {
      const integrity = check.prepare("PRAGMA integrity_check").get().integrity_check;
      if (integrity !== "ok") throw new Error(`The backup database failed its integrity check: ${integrity}`);
      for (const table of ["jobs", "dumpsters", "users"]) check.prepare(`SELECT COUNT(*) FROM ${table}`).get();
    } finally {
      check.close();
    }
    // Everything checks out. Move the current data aside, then move the backup in.
    const aside = path.join(dataDir, `pre-restore-${stamp}`);
    fs.mkdirSync(aside, { recursive: true });
    for (const name of ["haul.db", "haul.db-wal", "haul.db-shm", "uploads"]) {
      const from = path.join(dataDir, name);
      if (fs.existsSync(from)) fs.renameSync(from, path.join(aside, name));
    }
    fs.renameSync(newDb, path.join(dataDir, "haul.db"));
    const uploads = path.join(work, "uploads");
    if (fs.existsSync(uploads)) fs.renameSync(uploads, path.join(dataDir, "uploads"));
    return { aside };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
