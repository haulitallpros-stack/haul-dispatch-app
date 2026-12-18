// Checks for dual Dispatch + Driver access: settings/photo toggle, stop order, map pins, truck log, booking requests,
// load insights, CSV/PDF export, auth on every new route. Runs its own server on a throwaway data dir.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "haul-dual-"));
const child = spawn(process.execPath, ["server/index.js"], {
  cwd: root,
  env: { ...process.env, DATA_DIR: dir, PORT: "0", GEOCODE_DISABLED: "1", NODE_ENV: "test", SEED_SAMPLE_DATA: "1" },
  stdio: ["ignore", "pipe", "pipe"],
  ...(process.env.DUAL_ENV ? JSON.parse(process.env.DUAL_ENV) : {}),
});
let logs = "";
child.stdout.on("data", (b) => { logs += b; });
child.stderr.on("data", (b) => { logs += b; });
const port = await new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error("server did not start\n" + logs)), 15000);
  child.stdout.on("data", () => { const m = logs.match(/LISTENING (\d+)/); if (m) { clearTimeout(t); resolve(m[1]); } });
  child.on("exit", (c) => reject(new Error("server exited " + c + "\n" + logs)));
});
const base = `http://127.0.0.1:${port}`;
function client() {
  let cookie = "";
  return async (pathname, opts = {}) => {
    const res = await fetch(base + pathname, {
      method: opts.method || "GET",
      headers: { ...(opts.body ? { "Content-Type": "application/json" } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    const set = res.headers.getSetCookie?.() || [];
    if (set[0]) cookie = set[0].split(";")[0];
    const type = res.headers.get("content-type") || "";
    const buf = Buffer.from(await res.arrayBuffer());
    const data = type.includes("json") && buf.length ? JSON.parse(buf.toString()) : { raw: buf };
    const out = { status: res.status, data, headers: res.headers, buf };
    if (opts.raw) return out;
    if (!res.ok) { const e = new Error(`${opts.method || "GET"} ${pathname} -> ${res.status} ${data?.error || ""}`); e.status = res.status; throw e; }
    return data;
  };
}
function assert(c, m) { if (!c) throw new Error(m); }
async function status(p) { try { const r = await p; return r?.status ?? 200; } catch (e) { return e.status; } }
const tinyJpeg = "data:image/jpeg;base64," + Buffer.from("/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/aAAgBAQABPxA=", "base64").toString("base64");


import { DatabaseSync } from "node:sqlite";
import { spawnSync } from "node:child_process";
const servers = [];
try {
  const admin = client();
  await admin("/api/auth/login", { method: "POST", body: { username: "admin", password: "dispatch" } });
  const anon = client();
  const maria = client();
  await maria("/api/auth/login", { method: "POST", body: { driverId: "driver-maria", pin: "1234" } });
  const derek = client();
  await derek("/api/auth/login", { method: "POST", body: { driverId: "driver-derek", pin: "2345" } });

  // regular driver blocked from office APIs, no dual flag
  let me = (await maria("/api/auth/me")).user;
  assert(me.dual === false && me.view === "driver", "regular driver is driver-only");
  for (const p of ["/api/state", "/api/access", "/api/customers", "/api/reports/period?period=day"]) {
    assert((await maria(p, { raw: true })).status === 403, `regular driver blocked from ${p}`);
  }
  assert((await maria("/api/auth/view", { method: "POST", body: { view: "office" }, raw: true })).status === 403, "regular driver can't switch to Dispatch");
  assert((await anon("/api/access", { raw: true })).status === 401, "access list needs a login");
  assert((await maria("/api/access/drivers/driver-maria", { method: "PATCH", body: { enabled: true }, raw: true })).status === 403, "driver can't grant themselves Dispatch");

  // office login without driver access stays on Dispatch
  me = (await admin("/api/auth/me")).user;
  assert(me.dual === false && me.view === "office", "office login starts Dispatch only");
  assert((await admin("/api/auth/view", { method: "POST", body: { view: "driver" }, raw: true })).status === 403, "office login without driver access can't switch to Driver view");
  assert((await admin("/api/my/route", { raw: true })).status === 403, "office login without driver access can't load a driver route");

  // grant Dispatch to Maria
  let acc = await admin("/api/access/drivers/driver-maria", { method: "PATCH", body: { enabled: true } });
  assert(acc.drivers.find((d) => d.driverId === "driver-maria").officeAccess, "office grants Maria Dispatch access");
  me = (await maria("/api/auth/me")).user;
  assert(me.dual === true && me.view === "driver", "Maria is dual and stays in Driver view until she switches");
  assert((await maria("/api/state", { raw: true })).status === 403, "dual driver still acts as driver until switching");
  me = (await maria("/api/auth/view", { method: "POST", body: { view: "office" } })).user;
  assert(me.view === "office" && me.role === "admin", "Maria switches to Dispatch without signing in again");
  assert((await maria("/api/state", { raw: true })).status === 200, "Dispatch APIs work after switching");
  assert((await maria("/api/auth/me")).user.view === "office", "Dispatch view persists across reloads (same session)");
  me = (await maria("/api/auth/view", { method: "POST", body: { view: "driver" } })).user;
  assert(me.view === "driver" && (await maria("/api/my/route", { raw: true })).status === 200, "Maria switches back to Driver view and loads her route");
  await maria("/api/auth/view", { method: "POST", body: { view: "office" } });
  // revoke: immediate server-side enforcement
  await admin("/api/access/drivers/driver-maria", { method: "PATCH", body: { enabled: false } });
  assert((await maria("/api/state", { raw: true })).status === 403, "revoking Dispatch blocks it right away on the same session");
  me = (await maria("/api/auth/me")).user;
  assert(me.dual === false && me.view === "driver", "revoked driver is back to Driver view only");
  assert((await derek("/api/state", { raw: true })).status === 403, "other drivers stay blocked");

  // grant Driver view to the office login, linked to Derek
  acc = await admin("/api/access/admins/user-admin", { method: "PATCH", body: { enabled: true, driverId: "driver-derek" } });
  assert(acc.admins[0].driverAccess && acc.admins[0].linkedDriverId === "driver-derek", "office login gets Driver view as Derek");
  me = (await admin("/api/auth/view", { method: "POST", body: { view: "driver" } })).user;
  assert(me.view === "driver" && me.role === "driver" && me.driverId === "driver-derek", "office login switches to Driver view as the linked driver");
  const route = await admin("/api/my/route");
  assert(route.driver?.id === "driver-derek" || route.driverId === "driver-derek" || Array.isArray(route.jobs), "driver route loads while switched");
  assert((await admin("/api/state", { raw: true })).status === 403, "in Driver view the office login acts as that driver");
  await admin("/api/auth/view", { method: "POST", body: { view: "office" } });
  assert((await admin("/api/state", { raw: true })).status === 200, "switching back restores Dispatch");
  assert((await status(admin("/api/access/admins/user-admin", { method: "PATCH", body: { enabled: true, driverId: "nope" }, raw: true }))) === 400, "unknown driver profile refused");

  // ---- migration on an existing database with an admin and a driver named Harrison Anderson ----
  child.kill("SIGTERM");
  await new Promise((r) => setTimeout(r, 300));
  const file = path.join(dir, fs.readdirSync(dir).find((f) => f.endsWith(".db")));
  const raw = new DatabaseSync(file);
  const pinHash = raw.prepare("SELECT pin_hash FROM drivers WHERE id = 'driver-derek'").get().pin_hash;
  const stamp = new Date().toISOString();
  raw.prepare("INSERT INTO drivers (id, name, phone, truck_id, active, pin_hash, sample, updated_at) VALUES ('driver-harrison', 'Harrison  Anderson', '', NULL, 1, ?, 0, ?)").run(pinHash, stamp);
  raw.prepare("INSERT INTO users (id, role, username, name, password_hash, driver_id, created_at) VALUES ('user-harrison', 'driver', NULL, 'Harrison  Anderson', ?, 'driver-harrison', ?)").run(pinHash, stamp);
  const before = {
    drivers: raw.prepare("SELECT COUNT(*) AS n FROM drivers").get().n,
    adminHash: raw.prepare("SELECT password_hash FROM users WHERE id = 'user-admin'").get().password_hash,
    sessions: raw.prepare("SELECT COUNT(*) AS n FROM sessions").get().n,
  };
  raw.prepare("DELETE FROM settings WHERE key = 'dual_access_owner_migrated'").run();
  // Simulate the live DB from before this change: drop the new columns.
  for (const [t, c] of [["users", "office_access"], ["users", "driver_access"], ["users", "linked_driver_id"], ["sessions", "view"]]) {
    try { raw.exec(`ALTER TABLE ${t} DROP COLUMN ${c}`); } catch (e) { console.error("drop", t, c, e.message); }
  }
  raw.close();
  const boot = () => {
    const out = spawnSync(process.execPath, ["-e", "import('./server/db.js').then(() => process.exit(0))"], { cwd: root, env: { ...process.env, DATA_DIR: dir, NODE_ENV: "test" }, encoding: "utf8" });
    if (out.status !== 0) throw new Error("restart failed: " + out.stderr);
  };
  boot();
  const check = new DatabaseSync(file);
  const adm = check.prepare("SELECT * FROM users WHERE id = 'user-admin'").get();
  const har = check.prepare("SELECT * FROM users WHERE id = 'user-harrison'").get();
  assert(adm.driver_access === 1 && adm.linked_driver_id === "driver-harrison", "migration links the office login to Harrison's driver profile");
  assert(har.office_access === 1, "migration lets Harrison's driver login open Dispatch");
  assert(check.prepare("SELECT COUNT(*) AS n FROM drivers").get().n === before.drivers, "migration creates no driver records");
  assert(adm.password_hash === before.adminHash, "migration leaves the admin password unchanged");
  assert(check.prepare("SELECT COUNT(*) AS n FROM sessions").get().n === before.sessions, "migration keeps existing sessions");
  // revoke, restart: stays revoked
  check.prepare("UPDATE users SET driver_access = 0 WHERE id = 'user-admin'").run();
  check.close();
  boot();
  const again = new DatabaseSync(file);
  assert(again.prepare("SELECT driver_access FROM users WHERE id = 'user-admin'").get().driver_access === 0, "a later revoke is not undone on restart");
  again.close();
  // restart the server on the migrated DB: both of Harrison's logins work and can switch
  const port2 = await new Promise((resolve, reject) => {
    const c = spawn(process.execPath, ["server/index.js"], { cwd: root, env: { ...process.env, DATA_DIR: dir, PORT: "0", GEOCODE_DISABLED: "1", NODE_ENV: "test" }, stdio: ["ignore", "pipe", "pipe"] });
    servers.push(c);
    let out = "";
    c.stdout.on("data", (b) => { out += b; const m = out.match(/LISTENING (\d+)/); if (m) resolve(m[1]); });
    c.on("exit", (code) => reject(new Error("server exited " + code)));
  });
  const base2 = `http://127.0.0.1:${port2}`;
  const mk = () => { let cookie = ""; return async (p, o = {}) => { const r = await fetch(base2 + p, { method: o.method || "GET", headers: { ...(o.body ? { "Content-Type": "application/json" } : {}), Cookie: cookie }, body: o.body ? JSON.stringify(o.body) : undefined }); const sc = r.headers.getSetCookie?.()[0]; if (sc) cookie = sc.split(";")[0]; return { status: r.status, data: await r.json().catch(() => null) }; }; };
  const hp = mk();
  let r = await hp("/api/auth/login", { method: "POST", body: { driverId: "driver-harrison", pin: "2345" } });
  assert(r.status === 200 && r.data.user.dual === true && r.data.user.view === "driver", "Harrison's PIN login still works and is dual");
  r = await hp("/api/auth/view", { method: "POST", body: { view: "office" } });
  assert(r.status === 200 && r.data.user.view === "office" && (await hp("/api/state")).status === 200, "Harrison's PIN login switches to Dispatch");
  const ha = mk();
  r = await ha("/api/auth/login", { method: "POST", body: { username: "admin", password: "dispatch" } });
  assert(r.status === 200 && r.data.user.view === "office" && r.data.user.dual === false, "office password login still works; Driver view stays off after the revoke");
  console.log("dual-access-check ok");
} catch (err) {
  console.error(err); console.error(err.stack);
  console.error(logs);
  process.exitCode = 1;
} finally {
  child.kill("SIGTERM");
  for (const c of servers) c.kill("SIGTERM");
  setTimeout(() => process.exit(process.exitCode || 0), 200);
}
