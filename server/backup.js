// Consistent backups. The database is copied with VACUUM INTO (a transaction-safe snapshot that is
// correct even while the app is writing in WAL mode). A raw file copy of haul.db is NOT safe.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { timingSafeEqual } from "node:crypto";
import { db, dataDir, uploadDir } from "./db.js";
import { COMPANY } from "./util.js";

export const backupDir = path.join(dataDir, "backups");

function sqlString(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

/** Writes a consistent single-file copy of the database to destPath (must not exist yet). */
export function snapshotDatabase(destPath) {
  if (fs.existsSync(destPath)) throw new Error(`Refusing to overwrite ${destPath}`);
  db.exec(`VACUUM INTO ${sqlString(destPath)}`);
  return destPath;
}

function pacificParts(date = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: COMPANY.tz, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(date).map((p) => [p.type, p.value]),
  );
  return parts;
}

export function backupFilename(date = new Date()) {
  const p = pacificParts(date);
  return `haul-backup-${p.year}-${p.month}-${p.day}-${p.hour}${p.minute}.tar.gz`;
}

/** True when the Authorization header carries the configured BACKUP_TOKEN. Always false if the var is unset. */
export function hasValidBackupToken(req) {
  const expected = process.env.BACKUP_TOKEN;
  if (!expected || expected.length < 16) return false;
  const header = String(req.headers.authorization || "");
  if (!header.startsWith("Bearer ")) return false;
  const given = Buffer.from(header.slice(7).trim());
  const want = Buffer.from(expected);
  return given.length === want.length && timingSafeEqual(given, want);
}

/**
 * Streams a .tar.gz containing haul.db (consistent snapshot) and uploads/ into the response.
 * Resolves when finished. The temp snapshot is always removed.
 */
export function streamBackup(res, date = new Date()) {
  return new Promise((resolve, reject) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "haul-backup-"));
    const cleanup = () => fs.rmSync(tmp, { recursive: true, force: true });
    try {
      snapshotDatabase(path.join(tmp, "haul.db"));
      fs.writeFileSync(
        path.join(tmp, "BACKUP-INFO.txt"),
        `Haul It All Pros backup\nCreated: ${date.toISOString()} (UTC)\nContains: haul.db (consistent snapshot) and uploads/ (photos, tickets, signatures).\nRestore: see README.md, "Restore from a backup".\n`,
      );
    } catch (err) {
      cleanup();
      return reject(err);
    }
    const args = ["-czf", "-", "-C", tmp, "haul.db", "BACKUP-INFO.txt"];
    if (fs.existsSync(uploadDir)) args.push("-C", dataDir, "uploads");
    const tar = spawn("tar", args, { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    tar.stderr.on("data", (chunk) => { stderr += chunk; });
    res.setHeader("Content-Type", "application/gzip");
    res.setHeader("Content-Disposition", `attachment; filename="${backupFilename(date)}"`);
    res.setHeader("Cache-Control", "no-store");
    tar.stdout.pipe(res);
    tar.on("error", (err) => { cleanup(); reject(err); });
    tar.on("close", (code) => {
      cleanup();
      if (code !== 0 && !res.writableEnded) {
        res.destroy(new Error(`tar failed: ${stderr.trim()}`));
        return reject(new Error(`tar failed: ${stderr.trim()}`));
      }
      resolve();
    });
    res.on("close", () => { if (!tar.killed && tar.exitCode === null) tar.kill(); });
  });
}

// ---------- Optional nightly local snapshot ----------
export function listLocalSnapshots() {
  if (!fs.existsSync(backupDir)) return [];
  return fs.readdirSync(backupDir).filter((name) => /^haul-\d{4}-\d{2}-\d{2}\.db$/.test(name)).sort();
}

export function pruneLocalSnapshots(keep = 7) {
  const all = listLocalSnapshots();
  const drop = all.slice(0, Math.max(0, all.length - keep));
  for (const name of drop) fs.rmSync(path.join(backupDir, name), { force: true });
  return drop;
}

/** Makes today's snapshot if it does not exist yet, then prunes to the newest `keep`. */
export function runNightlySnapshot({ keep = 7, now = new Date() } = {}) {
  const p = pacificParts(now);
  const name = `haul-${p.year}-${p.month}-${p.day}.db`;
  fs.mkdirSync(backupDir, { recursive: true });
  const dest = path.join(backupDir, name);
  let created = false;
  if (!fs.existsSync(dest)) {
    const tmpDest = path.join(backupDir, `.${name}.partial`);
    fs.rmSync(tmpDest, { force: true });
    snapshotDatabase(tmpDest);
    fs.renameSync(tmpDest, dest);
    created = true;
  }
  const pruned = pruneLocalSnapshots(keep);
  return { file: dest, created, pruned };
}

/** BACKUP_NIGHTLY=1 turns it on. BACKUP_HOUR (Pacific, default 2) is the earliest hour; BACKUP_KEEP defaults to 7. */
export function startNightlyBackups() {
  if (process.env.BACKUP_NIGHTLY !== "1") return null;
  const keep = Math.max(1, Number(process.env.BACKUP_KEEP) || 7);
  const hour = Number.isInteger(Number(process.env.BACKUP_HOUR)) ? Number(process.env.BACKUP_HOUR) : 2;
  const tick = () => {
    try {
      if (Number(pacificParts().hour) < hour) return;
      const result = runNightlySnapshot({ keep });
      if (result.created) console.log(`Nightly backup written: ${result.file}`);
    } catch (err) {
      console.error("Nightly backup failed:", err.message);
    }
  };
  tick();
  const timer = setInterval(tick, 15 * 60 * 1000);
  timer.unref();
  return timer;
}
