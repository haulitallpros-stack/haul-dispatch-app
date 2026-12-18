// Dual Dispatch + Driver access, granted per person by the office. No app-wide toggle.
import { db } from "./db.js";
import { httpError } from "./util.js";

const setting = (k) => db.prepare("SELECT value FROM settings WHERE key = ?").get(k)?.value ?? null;
const setSetting = (k, v) => db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(k, String(v));
const norm = (s) => String(s || "").trim().toLowerCase().replace(/\s+/g, " ");

function driverActive(id) {
  return !!id && !!db.prepare("SELECT id FROM drivers WHERE id = ? AND active = 1").get(id);
}

// What this signed-in account may open.
export function accessFor(user) {
  if (!user) return null;
  if (user.role === "admin") {
    const row = db.prepare("SELECT driver_access, linked_driver_id FROM users WHERE id = ?").get(user.id) || {};
    const linked = row.driver_access && driverActive(row.linked_driver_id) ? row.linked_driver_id : null;
    return { office: true, driver: !!linked, driverId: linked };
  }
  const row = db.prepare("SELECT office_access FROM users WHERE id = ?").get(user.id) || {};
  const active = driverActive(user.driverId);
  return { office: !!row.office_access, driver: active, driverId: active ? user.driverId : null };
}

// The view this request acts in. The session remembers the last switch, so reloads and the offline queue
// (which replays with the same cookie) stay in the view the person chose.
export function viewFor(req, user, access) {
  const token = req.sessionToken;
  const saved = token ? db.prepare("SELECT view FROM sessions WHERE token = ?").get(token)?.view || "" : "";
  if (saved === "driver" && access.driver) return "driver";
  if (saved === "office" && access.office) return "office";
  return user.role === "admin" ? (access.office ? "office" : "driver") : (access.driver ? "driver" : "office");
}

export function setView(token, view) {
  db.prepare("UPDATE sessions SET view = ? WHERE token = ?").run(view, token);
}

// Apply the chosen view to the request's user: in Driver view a dual office user acts as their linked driver,
// and in Dispatch view a dual driver acts as the office. Everything else in the app keeps checking role.
export function applyView(req, user) {
  const access = accessFor(user);
  const view = viewFor(req, user, access);
  const out = { ...user, accountRole: user.role, view, canOffice: access.office, canDriver: access.driver, linkedDriverId: access.driverId };
  if (view === "driver" && access.driver) {
    out.role = "driver";
    out.driverId = access.driverId;
    if (user.role === "admin") out.name = db.prepare("SELECT name FROM drivers WHERE id = ?").get(access.driverId)?.name || user.name;
  } else if (view === "office" && access.office) {
    out.role = "admin";
  }
  return out;
}

export function switchView(req, user, view) {
  const access = accessFor(user);
  if (view !== "driver" && view !== "office") throw httpError(400, "Pick Driver view or Dispatch view.");
  if (view === "driver" && !access.driver) throw httpError(403, "Driver view isn't turned on for you.");
  if (view === "office" && !access.office) throw httpError(403, "Dispatch isn't turned on for you.");
  setView(req.sessionToken, view);
}

// ---------- office: who has dual access ----------
export function listAccess() {
  const admins = db.prepare("SELECT id, username, name, driver_access, linked_driver_id FROM users WHERE role = 'admin' ORDER BY created_at").all()
    .map((a) => ({ userId: a.id, username: a.username, name: a.name, driverAccess: !!a.driver_access && driverActive(a.linked_driver_id), linkedDriverId: a.linked_driver_id || null }));
  const drivers = db.prepare(`SELECT d.id, d.name, d.active, u.office_access FROM drivers d LEFT JOIN users u ON u.driver_id = d.id AND u.role = 'driver' ORDER BY d.active DESC, d.name`).all()
    .map((d) => ({ driverId: d.id, name: d.name, active: !!d.active, officeAccess: !!d.office_access }));
  return { admins, drivers, driversForLink: drivers.filter((d) => d.active).map((d) => ({ driverId: d.driverId, name: d.name })) };
}

export function setAdminDriverAccess(userId, { enabled, driverId }) {
  const admin = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'admin'").get(userId);
  if (!admin) throw httpError(404, "Office login not found.");
  if (!enabled) {
    db.prepare("UPDATE users SET driver_access = 0 WHERE id = ?").run(userId);
  } else {
    const link = driverId || admin.linked_driver_id;
    if (!link) throw httpError(400, "Pick which driver profile this office login drives as.");
    if (!db.prepare("SELECT id FROM drivers WHERE id = ?").get(link)) throw httpError(400, "That driver is not on the list.");
    db.prepare("UPDATE users SET driver_access = 1, linked_driver_id = ? WHERE id = ?").run(link, userId);
  }
  // Sessions fall back to the account's own view when the saved view is no longer allowed.
  return listAccess();
}

export function setDriverOfficeAccess(driverId, enabled) {
  const u = db.prepare("SELECT id FROM users WHERE driver_id = ? AND role = 'driver'").get(driverId);
  if (!u) throw httpError(404, "Driver not found.");
  db.prepare("UPDATE users SET office_access = ? WHERE id = ?").run(enabled ? 1 : 0, u.id);
  return listAccess();
}

// One-time link for the owner. Runs once per database (remembered in settings), so a later revoke sticks.
// - Exactly one driver named "Harrison Anderson": link the office login to that driver profile and turn on
//   Driver view for the office login, and Dispatch for that driver's own PIN login.
// - No driver with that name, or more than one: nothing changes; the office can set it up in Settings.
// Never creates a driver and never touches passwords, PINs, or existing sessions.
export function migrateOwnerDualAccess() {
  if (setting("dual_access_owner_migrated")) return null;
  const matches = db.prepare("SELECT id, name FROM drivers").all().filter((d) => norm(d.name) === "harrison anderson");
  let result = "no match";
  if (matches.length === 1) {
    const driverId = matches[0].id;
    const admins = db.prepare("SELECT id FROM users WHERE role = 'admin' ORDER BY created_at").all();
    for (const a of admins) db.prepare("UPDATE users SET driver_access = 1, linked_driver_id = ? WHERE id = ?").run(driverId, a.id);
    db.prepare("UPDATE users SET office_access = 1 WHERE role = 'driver' AND driver_id = ?").run(driverId);
    result = `linked ${admins.length} office login(s) to driver ${driverId}`;
  } else if (matches.length > 1) result = "more than one driver named Harrison Anderson; left for Settings";
  setSetting("dual_access_owner_migrated", result);
  return result;
}
