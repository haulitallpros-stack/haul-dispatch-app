#!/usr/bin/env node
// Sets the office (admin) password. Run with the app stopped, or any time (SQLite handles it).
//   ADMIN_NEW_PASSWORD='something long' node scripts/set-admin-password.mjs [--data-dir=/path] [--user=admin]
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { hashSecret } from "../server/util.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = process.argv.find((a) => a.startsWith("--data-dir="))?.slice(11) || process.env.DATA_DIR || path.join(here, "..", "data");
const user = process.argv.find((a) => a.startsWith("--user="))?.slice(7) || "admin";
const password = process.env.ADMIN_NEW_PASSWORD || "";
if (password.length < 8 || password.toLowerCase() === "dispatch") {
  console.error("Set ADMIN_NEW_PASSWORD to a password of 8 or more characters (not 'dispatch').");
  process.exit(1);
}
const db = new DatabaseSync(path.join(dir, "haul.db"));
const row = db.prepare("SELECT id FROM users WHERE role = 'admin' AND username = ?").get(user);
if (!row) { console.error(`No office user named ${user}.`); process.exit(1); }
db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hashSecret(password), row.id);
db.prepare("DELETE FROM sessions WHERE user_id = ?").run(row.id);
console.log(`Password changed for ${user}. Existing sign-ins were ended.`);
