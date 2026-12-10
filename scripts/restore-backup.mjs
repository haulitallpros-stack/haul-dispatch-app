#!/usr/bin/env node
// Usage: node scripts/restore-backup.mjs <backup.tar.gz> [--data-dir=/path]
// STOP THE APP FIRST. The current haul.db and uploads/ are moved to pre-restore-<time>/ inside the data folder.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { restoreFromArchive } from "../server/restore.js";

const archive = process.argv[2];
const dirArg = process.argv.find((a) => a.startsWith("--data-dir="))?.slice("--data-dir=".length);
if (!archive || archive.startsWith("--")) {
  console.error("Usage: node scripts/restore-backup.mjs <backup.tar.gz> [--data-dir=/path]");
  process.exit(1);
}
const here = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(dirArg || process.env.DATA_DIR || path.join(here, "..", "data"));
try {
  const { aside } = restoreFromArchive(path.resolve(archive), dataDir);
  console.log(`Restored ${archive} into ${dataDir}.\nThe previous data was kept in ${aside}. Start the app again.`);
} catch (err) {
  console.error(`Restore failed. Nothing was changed. ${err.message}`);
  process.exit(1);
}
