process.env.NODE_ENV = "production";
const fs = await import("node:fs");
const path = await import("node:path");
const { fileURLToPath } = await import("node:url");

// One-shot restore on boot: copy the backup onto the disk, set RESTORE_FROM to its path, redeploy, then remove RESTORE_FROM.
// The current data is moved aside (never deleted) and the backup is checked before anything is swapped.
const restoreFrom = process.env.RESTORE_FROM;
if (restoreFrom) {
  const dataDir = process.env.DATA_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data");
  if (fs.existsSync(restoreFrom)) {
    const { restoreFromArchive } = await import("./restore.js");
    try {
      const { aside, adminReset } = restoreFromArchive(restoreFrom, dataDir);
      fs.renameSync(restoreFrom, `${restoreFrom}.restored`);
      console.log(`RESTORED from ${restoreFrom}. Previous data kept in ${aside}. Admin password reset from ADMIN_PASSWORD: ${adminReset}. Remove the RESTORE_FROM setting now.`);
    } catch (err) {
      console.error(`RESTORE FAILED, nothing was changed: ${err.message}`);
      process.exit(1);
    }
  } else {
    console.log(`RESTORE_FROM is set but ${restoreFrom} does not exist. Starting normally. Remove the RESTORE_FROM setting.`);
  }
}

// A restore uploaded through POST /api/admin/restore is waiting on the disk: apply it now, before the database opens.
{
  const dataDir = process.env.DATA_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data");
  const pending = path.join(dataDir, "restore-pending.tar.gz");
  if (fs.existsSync(pending)) {
    const { restoreFromArchive } = await import("./restore.js");
    try {
      const { aside, counts, adminReset } = restoreFromArchive(pending, dataDir);
      fs.rmSync(pending, { force: true });
      console.log(`RESTORED uploaded backup (${JSON.stringify(counts)}). Previous data kept in ${aside}. Admin password reset from ADMIN_PASSWORD: ${adminReset}.`);
    } catch (err) {
      fs.renameSync(pending, `${pending}.failed`);
      console.error(`Uploaded restore failed, nothing was changed: ${err.message}`);
    }
  }
}

const { start } = await import("./index.js");
start();
