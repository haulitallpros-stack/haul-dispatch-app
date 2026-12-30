import path from "node:path";
import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import express from "express";
import { db, rootDir } from "./db.js";
import { safeUploadPath } from "./files.js";
import { readTicket } from "./ocr.js";
import { onChange, findDriverUser, findUserByUsername, signaturePath, userById } from "./store.js";
import * as store from "./store.js";
import * as customers from "./customers.js";
import { reverseGeocode, searchAddresses } from "./geocode.js";
import { verifySecret } from "./util.js";
import { monthlyReport, periodReport, periodWithInsights } from "./reports.js";
import * as features from "./features.js";
import { geocode } from "./geocode.js";
import { satelliteMapConfig } from "./mapTiles.js";
import { buildPdf } from "./pdf.js";
import { correctCan } from "./canfix.js";
import * as access from "./access.js";
import * as routing from "./routing.js";
import * as leed from "./leed.js";
import * as leedDocs from "./leedDocs.js";
import * as calendar from "./calendar.js";
import * as contracts from "./contracts.js";
import * as customerDocs from "./customerDocs.js";
import * as repeats from "./repeats.js";
import * as weather from "./weather.js";
import * as materials from "./materials.js";
import fs from "node:fs";
import { validateArchive, PENDING_RESTORE } from "./restore.js";
import { dataDir } from "./db.js";
import { hasValidBackupToken, startNightlyBackups, streamBackup } from "./backup.js";

function fileBuffer(body) {
  const raw = String(body.file || "");
  const b64 = raw.includes(",") ? raw.slice(raw.indexOf(",") + 1) : raw;
  const buf = Buffer.from(b64.replace(/\s/g, ""), "base64");
  if (buf.length < 8) {
    const err = new Error("Upload a QuickBooks customer export (.csv, .xls, or .xlsx).");
    err.status = 400;
    throw err;
  }
  return buf;
}

const app = express();
app.disable("x-powered-by");
// A signed DVIR can carry a signature, a review signature and several defect photos.
app.use("/api/inspections", express.json({ limit: "30mb" }));
app.use(express.json({ limit: "25mb" }));
app.use("/api", (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

const clients = new Set();
onChange(() => {
  const payload = `data: ${JSON.stringify({ type: "change", at: Date.now() })}\n\n`;
  for (const res of clients) res.write(payload);
});
setInterval(() => {
  for (const res of clients) res.write(": ping\n\n");
}, 25000).unref();

function cookies(req) {
  const header = req.headers.cookie || "";
  const out = {};
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    out[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return out;
}

function setSessionCookie(res, token) {
  const parts = ["sid=" + token, "HttpOnly", "SameSite=Lax", "Path=/", "Max-Age=1209600"];
  if (process.env.COOKIE_SECURE === "1") parts.push("Secure");
  res.setHeader("Set-Cookie", parts.join("; "));
}

function clearSessionCookie(res) {
  res.setHeader("Set-Cookie", "sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0");
}

function loadUser(req) {
  const token = cookies(req).sid;
  if (!token) return null;
  const row = db.prepare(
    `SELECT u.id, u.role, u.name, u.username, u.driver_id, s.expires_at
     FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?`,
  ).get(token);
  if (!row) return null;
  if (row.expires_at < new Date().toISOString()) {
    db.prepare("DELETE FROM sessions WHERE token = ?").run(token);
    return null;
  }
  const base = { id: row.id, role: row.role, name: row.name, username: row.username, driverId: row.driver_id };
  return access.applyView({ sessionToken: token }, base);
}

function sessionTokenOf(req) {
  return cookies(req).sid || "";
}

function requireUser(req, res, next) {
  const user = loadUser(req);
  if (!user) return res.status(401).json({ error: "Sign in again." });
  req.user = user;
  next();
}

function requireAdmin(req, res, next) {
  requireUser(req, res, () => {
    if (req.user?.role !== "admin") return res.status(403).json({ error: "Only the office can do that." });
    next();
  });
}

function asyncRoute(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

function publicUser(user) {
  return {
    id: user.id, role: user.role, name: user.name, username: user.username || null, driverId: user.driverId || null,
    accountRole: user.accountRole || user.role, view: user.view || (user.role === "admin" ? "office" : "driver"),
    canOffice: user.canOffice ?? user.role === "admin", canDriver: user.canDriver ?? user.role === "driver",
    dual: !!(user.canOffice && user.canDriver),
  };
}

// One-tap switch between Dispatch and Driver view. Same session: no password or PIN again.
app.post("/api/auth/view", requireUser, (req, res) => {
  const token = sessionTokenOf(req);
  access.switchView({ sessionToken: token }, { id: req.user.id, role: req.user.accountRole, driverId: req.user.accountRole === "driver" ? req.user.driverId : null }, req.body?.view);
  const user = loadUser(req);
  res.json({ user: user ? publicUser(user) : null });
});

// Office: who may use both Dispatch and Driver view.
app.get("/api/access", requireAdmin, (_req, res) => res.json(access.listAccess()));
app.patch("/api/access/admins/:id", requireAdmin, (req, res) => {
  const out = access.setAdminDriverAccess(req.params.id, { enabled: !!req.body?.enabled, driverId: req.body?.driverId || null });
  store.changed();
  res.json(out);
});
app.patch("/api/access/drivers/:id", requireAdmin, (req, res) => {
  const out = access.setDriverOfficeAccess(req.params.id, !!req.body?.enabled);
  store.changed();
  res.json(out);
});

app.get("/api/public/jobs/:token", (req, res) => {
  const job = store.publicJob(req.params.token);
  if (!job) return res.status(404).json({ error: "That link is not active." });
  res.json({ job });
});
app.post("/api/public/jobs/:token/requests", (req, res, next) => {
  try {
    res.status(201).json({ request: store.createCustomerRequest(req.params.token, req.body || {}) });
  } catch (err) {
    next(err);
  }
});
app.get("/api/public/map-config", (_req, res) => {
  res.json(satelliteMapConfig());
});
const publicGeoHits = new Map();
function publicGeoOk(ip) {
  const now = Date.now();
  const list = (publicGeoHits.get(ip) || []).filter((t) => now - t < 60 * 60 * 1000);
  if (list.length >= 30) { publicGeoHits.set(ip, list); return false; }
  list.push(now);
  publicGeoHits.set(ip, list);
  if (publicGeoHits.size > 5000) publicGeoHits.clear();
  return true;
}
app.get("/api/public/geocode", asyncRoute(async (req, res) => {
  const ip = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || req.socket.remoteAddress || "unknown";
  if (!publicGeoOk(ip)) return res.status(429).json({ error: "Too many address lookups. Please try again later." });
  const q = String(req.query.q || "").trim().slice(0, 240);
  if (q.length < 3) return res.json({ lat: null, lng: null });
  const pin = await geocode(q);
  res.json({ lat: pin?.lat ?? null, lng: pin?.lng ?? null });
}));
// Health check for Render and uptime monitors. Touches the database so a broken disk fails the check.
app.get("/api/health", (_req, res) => {
  try {
    db.prepare("SELECT 1").get();
    res.json({ ok: true });
  } catch {
    res.status(503).json({ ok: false });
  }
});

app.get("/api/reports/monthly", requireAdmin, (req, res, next) => {
  try {
    res.json({ report: monthlyReport(req.query.month ? String(req.query.month) : null) });
  } catch (err) {
    next(err);
  }
});

// Day / Month / YTD / Custom range report. Read-only; same counting rules as the monthly report.
app.get("/api/reports/period", requireAdmin, (req, res, next) => {
  try {
    const q = {};
    for (const k of ["period", "date", "month", "year", "from", "to"]) if (req.query[k] != null && req.query[k] !== "") q[k] = String(req.query[k]);
    res.json({ report: periodWithInsights(q) });
  } catch (err) {
    next(err);
  }
});

// Admin-only backup download. A nightly pull job can use BACKUP_TOKEN as a Bearer token instead of a session.
app.get("/api/admin/backup", (req, res, next) => {
  if (hasValidBackupToken(req)) return next();
  return requireAdmin(req, res, next);
}, (_req, res, next) => {
  streamBackup(res).catch((err) => {
    if (res.headersSent) return;
    next(err);
  });
});

// Authenticated restore upload. The body is the raw .tar.gz from the backup download. It is checked completely
// first (paths, integrity, tables), parked on the disk, and applied at the next start (the app restarts itself
// a moment after answering). On Render the service restarts automatically. After a restore, ADMIN_PASSWORD (if set)
// becomes the admin password again and every sign-in session is ended.
app.post("/api/admin/restore", (req, res, next) => {
  if (hasValidBackupToken(req)) return next();
  return requireAdmin(req, res, next);
}, (req, res, next) => {
  const maxBytes = (Number(process.env.RESTORE_MAX_MB) || 200) * 1024 * 1024;
  if (Number(req.headers["content-length"] || 0) > maxBytes) {
    req.resume();
    return res.status(413).json({ error: `That file is over the ${Math.round(maxBytes / 1048576)} MB limit.` });
  }
  fs.mkdirSync(dataDir, { recursive: true });
  const tmp = path.join(dataDir, `.upload-${randomBytes(6).toString("hex")}.tar.gz`);
  const out = fs.createWriteStream(tmp);
  let size = 0;
  let aborted = false;
  const drop = () => fs.rmSync(tmp, { force: true });
  req.on("data", (chunk) => {
    size += chunk.length;
    if (size > maxBytes && !aborted) {
      aborted = true;
      req.unpipe(out);
      out.destroy();
      drop();
      res.status(413).json({ error: `That file is over the ${Math.round(maxBytes / 1048576)} MB limit.` });
      req.resume();
    }
  });
  req.pipe(out);
  out.on("error", (err) => { drop(); if (!aborted) next(err); });
  out.on("finish", () => {
    if (aborted) return;
    if (!size) { drop(); return res.status(400).json({ error: "No file was sent. Send the .tar.gz backup as the request body." }); }
    let counts;
    try {
      counts = validateArchive(tmp, dataDir);
      fs.renameSync(tmp, path.join(dataDir, PENDING_RESTORE));
    } catch (err) {
      drop();
      return res.status(err.status || 500).json({ error: err.status ? err.message : "Could not check that backup." });
    }
    res.status(202).json({ ok: true, restarting: true, found: counts, message: "Backup accepted. The app is restarting to apply it. Sign in again in a minute." });
    res.on("finish", () => setTimeout(() => process.exit(0), 400));
  });
});

app.get("/api/auth/drivers", (_req, res) => {
  // The demo sign-in buttons only show outside production (or when SHOW_SAMPLE_LOGINS=1 for a demo server).
  res.json({ drivers: store.publicDrivers(), sampleLogins: process.env.NODE_ENV !== "production" || process.env.SHOW_SAMPLE_LOGINS === "1" });
});

app.post("/api/auth/login", (req, res) => {
  const body = req.body || {};
  let row = null;
  if (body.driverId) {
    row = findDriverUser(body.driverId);
    if (!row || !row.driver_active) return res.status(401).json({ error: "That driver is off the active list." });
    if (!verifySecret(body.pin || "", row.password_hash)) return res.status(401).json({ error: "That PIN doesn't match." });
  } else {
    row = findUserByUsername(String(body.username || "").trim());
    if (!row || row.role !== "admin" || !verifySecret(body.password || "", row.password_hash)) {
      return res.status(401).json({ error: "Those office credentials don't match." });
    }
  }
  const token = randomBytes(32).toString("hex");
  const expires = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString();
  db.prepare("INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)").run(token, row.id, expires);
  setSessionCookie(res, token);
  const user = loadUser({ headers: { cookie: `sid=${token}` } });
  res.json({ user: user ? publicUser(user) : null });
});

app.post("/api/auth/logout", (req, res) => {
  const token = cookies(req).sid;
  if (token) db.prepare("DELETE FROM sessions WHERE token = ?").run(token);
  clearSessionCookie(res);
  res.json({ ok: true });
});

app.get("/api/auth/me", (req, res) => {
  const user = loadUser(req);
  res.json({ user: user ? publicUser(user) : null });
});

app.get("/api/events", (req, res) => {
  const user = loadUser(req);
  if (!user) return res.status(401).end();
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  res.write(": ok\n\n");
  clients.add(res);
  req.on("close", () => clients.delete(res));
});

app.get("/api/state", requireAdmin, (req, res) => {
  res.json(store.state(req.query.date || ""));
});

app.get("/api/my/route", requireUser, (req, res) => {
  if (req.user.role !== "driver") return res.status(403).json({ error: "Driver routes are for drivers." });
  res.json(store.driverRoute(req.user.driverId, req.query.date || ""));
});

app.get("/api/customers/:id/history", requireAdmin, (req, res) => {
  res.json(store.customerHistory(req.params.id, { from: req.query.from || "", to: req.query.to || "" }));
});
app.get("/api/tickets/search", requireAdmin, (req, res) => {
  res.json({ results: store.searchTickets(req.query.q || "") });
});
app.get("/api/notifications", requireAdmin, (req, res) => {
  res.json(store.listNotifications(req.user));
});
app.post("/api/notifications/read-all", requireAdmin, (req, res) => {
  res.json(store.markAllNotificationsRead(req.user));
});
app.post("/api/notifications/:id/read", requireAdmin, (req, res) => {
  res.json(store.markNotificationRead(req.user, req.params.id));
});

app.get("/api/customers.csv", requireAdmin, (_req, res) => {
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", "attachment; filename=\"customers.csv\"");
  res.send(customers.customersCsv());
});
app.get("/api/customers", requireAdmin, (_req, res) => res.json({ customers: customers.listCustomers() }));
app.post("/api/customers", requireAdmin, asyncRoute(async (req, res) => {
  const customer = customers.createCustomer(req.body || {});
  await customers.geocodeSites(customer.id);
  store.touch();
  res.status(201).json({ customer: customers.getCustomer(customer.id) });
}));
app.patch("/api/customers/:id", requireAdmin, asyncRoute(async (req, res) => {
  const customer = customers.updateCustomer(req.params.id, req.body || {});
  await customers.geocodeSites(customer.id);
  store.touch();
  res.json({ customer: customers.getCustomer(customer.id) });
}));
// Job sites: quick add from the customer page or the new-load form, edit the PO #, close or reopen.
app.post("/api/customers/:id/sites", requireAdmin, asyncRoute(async (req, res) => {
  const site = customers.createSite(req.params.id, req.body || {});
  await customers.geocodeSites(req.params.id);
  store.touch();
  res.status(201).json({ site: customers.getSite(site.id) });
}));
app.patch("/api/sites/:id", requireAdmin, asyncRoute(async (req, res) => {
  const site = customers.updateSite(req.params.id, req.body || {});
  await customers.geocodeSites(site.customerId);
  store.touch();
  res.json({ site: customers.getSite(site.id) });
}));
app.get("/api/sites/:id/open-loads", requireAdmin, (req, res) => res.json({ count: customers.openLoadsForSite(req.params.id) }));
app.post("/api/customers/import/preview", requireAdmin, (req, res, next) => {
  try {
    res.json(customers.previewImport(fileBuffer(req.body || {}), req.body?.mapping));
  } catch (err) { next(err); }
});
app.post("/api/customers/import", requireAdmin, (req, res, next) => {
  try {
    const body = req.body || {};
    const result = customers.commitImport(fileBuffer(body), body.mapping, body.decisions || []);
    store.touch();
    res.json(result);
  } catch (err) { next(err); }
});
app.post("/api/trucks", requireAdmin, (req, res) => res.json({ truck: store.createTruck(req.body || {}) }));
app.patch("/api/trucks/:id", requireAdmin, (req, res) => res.json({ truck: store.updateTruck(req.params.id, req.body || {}) }));

app.post("/api/drivers", requireAdmin, (req, res) => res.json({ driver: store.createDriver(req.body || {}) }));
app.patch("/api/drivers/:id", requireAdmin, (req, res) => res.json({ driver: store.updateDriver(req.params.id, req.body || {}) }));

app.post("/api/sizes", requireAdmin, (req, res) => res.json({ size: store.createSize(req.body || {}) }));
app.patch("/api/sizes/:id", requireAdmin, (req, res) => res.json({ size: store.updateSize(req.params.id, req.body || {}) }));

app.post("/api/facilities", requireAdmin, asyncRoute(async (req, res) => {
  res.json({ facility: await store.createFacility(req.body || {}) });
}));
app.patch("/api/facilities/:id", requireAdmin, asyncRoute(async (req, res) => {
  res.json({ facility: await store.updateFacility(req.params.id, req.body || {}) });
}));
app.post("/api/facilities/:id/certificate", requireAdmin, (req, res) => {
  res.json({ facility: store.saveFacilityCertificate(req.params.id, req.body || {}) });
});
app.get("/api/facilities/:id/certificate", requireAdmin, (req, res) => {
  const cert = store.getFacilityCertificate(req.params.id);
  res.setHeader("Content-Type", cert.mime);
  res.setHeader("Content-Disposition", `inline; filename="${cert.originalName.replace(/"/g, "")}"`);
  res.sendFile(cert.filePath);
});
app.delete("/api/facilities/:id/certificate", requireAdmin, (req, res) => {
  res.json({ facility: store.deleteFacilityCertificate(req.params.id) });
});

app.get("/api/yards", requireUser, (req, res) => res.json({ yards: store.listYards() }));
app.post("/api/yards", requireAdmin, asyncRoute(async (req, res) => {
  res.json({ yard: await store.createYard(req.body || {}) });
}));
app.patch("/api/yards/:id", requireAdmin, asyncRoute(async (req, res) => {
  res.json({ yard: await store.updateYard(req.params.id, req.body || {}) });
}));
app.post("/api/yards/:id/default", requireAdmin, (req, res) => {
  res.json({ yard: store.setDefaultYard(req.params.id) });
});

app.post("/api/dumpsters/rename", requireAdmin, (req, res) => {
  res.json({ dumpsters: store.renameDumpsters(req.body?.changes) });
});
app.post("/api/dumpsters", requireAdmin, asyncRoute(async (req, res) => {
  res.json({ dumpster: await store.createDumpster(req.body || {}) });
}));
app.patch("/api/dumpsters/:id", requireAdmin, asyncRoute(async (req, res) => {
  res.json({ dumpster: await store.updateDumpster(req.params.id, req.body || {}) });
}));
app.post("/api/dumpsters/:id/retired", requireAdmin, (req, res) => {
  res.json({ dumpster: store.setDumpsterRetired(req.params.id, req.body?.retired !== false) });
});
app.delete("/api/dumpsters/:id", requireAdmin, (req, res) => {
  res.json(store.deleteDumpster(req.params.id));
});

// Update location: office and drivers can record where a can really is, without a job.
app.post("/api/dumpsters/:id/location", requireUser, asyncRoute(async (req, res) => {
  res.json(await store.updateDumpsterLocation(req.params.id, req.body || {}, req.user));
}));
app.get("/api/dumpsters/:id/location-history", requireUser, (req, res) => {
  res.json({ history: store.locationHistory(req.params.id) });
});
app.get("/api/geocode/reverse", requireUser, asyncRoute(async (req, res) => {
  const lat = Number(req.query.lat);
  const lng = Number(req.query.lng);
  res.json({ address: await reverseGeocode(lat, lng) });
}));
app.get("/api/geocode/search", requireUser, asyncRoute(async (req, res) => {
  res.json({ results: await searchAddresses(String(req.query.q || "")) });
}));
app.get("/api/geocode/locate", requireUser, asyncRoute(async (req, res) => {
  const pin = await geocode(String(req.query.q || ""));
  res.json({ lat: pin?.lat ?? null, lng: pin?.lng ?? null });
}));

app.post("/api/jobs/:id/timer", requireUser, (req, res) => {
  res.json({ job: store.timerAction(req.params.id, req.body || {}, req.user) });
});
app.put("/api/jobs/:id/time", requireAdmin, (req, res) => {
  res.json({ job: store.replaceTimeSegments(req.params.id, req.body?.segments || []) });
});
app.get("/api/hours.csv", requireAdmin, (_req, res) => {
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", "attachment; filename=\"hours.csv\"");
  res.send(store.hoursCsv());
});
app.get("/api/jobs/:id", requireAdmin, (req, res) => {
  res.json({ job: store.getJob(req.params.id) });
});
app.post("/api/jobs/reorder", requireAdmin, (req, res) => {
  res.json(store.reorderJobs(req.body?.date, req.body?.columns));
});
app.post("/api/jobs", requireAdmin, asyncRoute(async (req, res) => {
  res.status(201).json(await store.createJob(req.body || {}));
}));
// Driver (own stop) or office corrects a wrongly assigned can. Works from the offline queue (clientId makes replays safe).
app.post("/api/jobs/:id/correct-can", requireUser, (req, res) => {
  const out = correctCan(req.params.id, req.body || {}, req.user);
  store.changed();
  res.json(out);
});

app.patch("/api/jobs/:id", requireUser, asyncRoute(async (req, res) => {
  res.json(await store.updateJob(req.params.id, req.body || {}, req.user));
}));

// Cancel keeps the load in history with a "Canceled" badge. Restore (Undo) is office only.
app.post("/api/jobs/:id/cancel", requireUser, (req, res) => res.json(store.cancelJob(req.params.id, req.body || {}, req.user)));
app.post("/api/jobs/:id/issue", requireUser, (req, res) => res.json(store.reportJobIssue(req.params.id, req.body || {}, req.user)));
app.post("/api/jobs/:id/issue/clear", requireAdmin, (req, res) => res.json(store.clearJobIssue(req.params.id, req.body || {}, req.user)));
app.post("/api/jobs/:id/restore", requireAdmin, (req, res) => res.json(store.restoreJob(req.params.id, req.user)));
app.get("/api/jobs/:id/delete-info", requireAdmin, (req, res) => res.json(store.jobDeleteInfo(req.params.id)));
app.delete("/api/jobs/:id", requireAdmin, (req, res) => res.json(store.deleteJob(req.params.id, req.body || {}, req.user)));

app.get("/api/job-series", requireAdmin, (_req, res) => {
  res.json({ series: repeats.listSeries(), horizonDays: repeats.HORIZON_DAYS });
});
app.get("/api/job-series/:id", requireAdmin, (req, res) => {
  res.json({ series: repeats.getSeries(req.params.id), jobs: repeats.seriesJobs(req.params.id) });
});
app.patch("/api/job-series/:id", requireAdmin, (req, res) => {
  const series = repeats.updateSeries(req.params.id, req.body || {});
  store.changed();
  res.json({ series });
});
app.post("/api/job-series/:id/pause", requireAdmin, (req, res) => {
  const series = repeats.pauseSeries(req.params.id);
  store.changed();
  res.json({ series });
});
app.post("/api/job-series/:id/resume", requireAdmin, (req, res) => {
  const series = repeats.resumeSeries(req.params.id);
  store.changed();
  res.json({ series });
});
app.post("/api/job-series/:id/stop", requireAdmin, (req, res) => {
  const series = repeats.stopSeries(req.params.id, { user: req.user });
  store.changed();
  res.json({ series });
});

app.get("/api/dump-trips", requireUser, (_req, res) => res.json({ trips: store.listDumpTrips() }));
app.get("/api/dump-trips/:id", requireUser, (req, res) => res.json({ trip: store.getDumpTrip(req.params.id) }));
app.post("/api/dump-trips", requireUser, (req, res) => {
  res.status(201).json({ trip: store.createDumpTrip(req.body || {}, req.user) });
});

app.get("/api/checklist", requireUser, (_req, res) => res.json({ items: store.listChecklist() }));
app.post("/api/checklist", requireAdmin, (req, res) => res.status(201).json({ item: store.createChecklistItem(req.body || {}) }));
app.patch("/api/checklist/:id", requireAdmin, (req, res) => res.json({ item: store.updateChecklistItem(req.params.id, req.body || {}) }));
app.post("/api/checklist/reorder", requireAdmin, (req, res) => res.json({ items: store.reorderChecklist(req.body?.ids) }));
app.get("/api/checklist/sections", requireUser, (_req, res) => res.json({ sections: store.listChecklistSections() }));
app.post("/api/checklist/sections", requireAdmin, (req, res) => res.status(201).json({ section: store.createChecklistSection(req.body || {}) }));
app.post("/api/checklist/sections/reorder", requireAdmin, (req, res) => res.json({ sections: store.reorderChecklistSections(req.body?.ids) }));
app.patch("/api/checklist/sections/:id", requireAdmin, (req, res) => res.json({ section: store.updateChecklistSection(req.params.id, req.body || {}) }));

app.get("/api/inspections", requireAdmin, (req, res) => {
  res.json({
    inspections: store.listInspections({
      truckId: req.query.truckId || "",
      driverId: req.query.driverId || "",
      date: req.query.date || "",
      from: req.query.from || "",
      to: req.query.to || "",
    }),
  });
});
app.get("/api/inspections/:id/signature", requireUser, (req, res) => {
  const filename = signaturePath(req.params.id);
  const full = filename && safeUploadPath(filename);
  if (!full) return res.status(404).end();
  res.sendFile(full);
});
app.get("/api/inspections/:id/review-signature", requireUser, (req, res) => {
  const filename = store.reviewSignaturePath(req.params.id);
  const full = filename && safeUploadPath(filename);
  if (!full) return res.status(404).end();
  res.sendFile(full);
});
app.get("/api/defects/:id/signature", requireUser, (req, res) => {
  const filename = store.defectSignaturePath(req.params.id);
  const full = filename && safeUploadPath(filename);
  if (!full) return res.status(404).end();
  res.sendFile(full);
});
app.get("/api/defects", requireAdmin, (req, res) => res.json({ defects: store.listDefects(req.query.status || "") }));
app.get("/api/inspections/:id", requireUser, (req, res) => res.json({ inspection: store.getInspection(req.params.id) }));
app.post("/api/defects/:id/repair", requireAdmin, (req, res) => {
  res.json({ defect: store.repairDefect(req.params.id, req.body || {}, req.user) });
});
app.post("/api/requests/:id/approve", requireAdmin, asyncRoute(async (req, res) => {
  res.json({ request: await store.resolveRequest(req.params.id, "approve", req.user) });
}));
app.post("/api/requests/:id/decline", requireAdmin, asyncRoute(async (req, res) => {
  res.json({ request: await store.resolveRequest(req.params.id, "decline", req.user) });
}));
app.post("/api/inspections", requireUser, asyncRoute(async (req, res) => {
  res.status(201).json({ inspection: await store.submitInspection(req.body || {}, req.user) });
}));

app.get("/api/attachments", requireUser, (req, res) => {
  if (req.user.role === "driver" && req.query.jobId) store.assertDriverPretripUnlocked(req.user);
  res.json({
    attachments: store.listAttachments({
      jobId: req.query.jobId || "",
      dumpsterId: req.query.dumpsterId || "",
      inspectionId: req.query.inspectionId || "",
      dumpTripId: req.query.dumpTripId || "",
    }),
  });
});
app.post("/api/ocr", requireUser, asyncRoute(async (req, res) => {
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(String(req.body?.file || ""));
  if (!match) return res.status(400).json({ ok: false, error: "Upload a PNG, JPEG, or WebP photo of the ticket.", fields: {} });
  const buffer = Buffer.from(match[2].replace(/\s/g, ""), "base64");
  if (!buffer.length || buffer.length > 3_000_000) {
    return res.status(400).json({ ok: false, error: "Photo must be 3 MB or smaller.", fields: {} });
  }
  res.json(await readTicket(buffer));
}));
app.post("/api/attachments", requireUser, (req, res) => {
  res.status(201).json({ attachment: store.createAttachment(req.body || {}, req.user) });
});
app.delete("/api/attachments/:id", requireUser, (req, res) => {
  res.json(store.deleteAttachment(req.params.id, req.user));
});

app.get("/api/files/:id", requireUser, (req, res) => {
  const row = store.attachmentFile(req.params.id);
  const full = row && safeUploadPath(row.filename);
  if (!full) return res.status(404).end();
  res.setHeader("Content-Type", row.mime);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.sendFile(full);
});


// ----- Feature batch -----
const reportQuery = (req) => {
  const q = {};
  for (const k of ["period", "date", "month", "year", "from", "to"]) if (req.query[k] != null && req.query[k] !== "") q[k] = String(req.query[k]);
  return q;
};
function reportKey(r) {
  if (r.period === "day") return r.selection.date;
  if (r.period === "month") return r.selection.month;
  if (r.period === "ytd") return `ytd-${r.selection.year}`;
  return `${r.selection.from}-to-${r.selection.to}`;
}
const csvCell = (v) => { const s = String(v ?? ""); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const f2 = (n) => (n == null ? "" : Number(n).toFixed(2));
const f1 = (n) => (n == null ? "" : Number(n).toFixed(1));

function usageCsvRows(usage) {
  if (!usage) return [];
  const f = usage.fleet || {};
  return [
    ["Dumpster usage"],
    ["How counted", "Loads = swap (full can), pickup-and-return, or straight pickup. Days on site / idle / shop / at dump use end-of-day status. Unknown days are not counted as idle."],
    ...(usage.notes || []).map((n) => ["Note", n]),
    ["Cans counted", f.cans], ["Recorded loads", f.loads], ["Average recorded loads per can", f.avgLoads == null ? (f.avgLoadsNote || "") : f.avgLoads],
    ["On-site can-days", f.onSiteDays], ["Idle can-days", f.idleDays], ["Shop can-days", f.shopDays], ["At-dump can-days", f.dumpDays],
    ["Unknown can-days", f.unknownDays], ["Known can-days", f.knownDays],
    ["Share of can-days in use", usage.historyEnough && f.inUseShare != null ? `${f.inUseShare}%` : (usage.headline || "Not enough history yet")],
    ["In-use share note", usage.headlineNote || f.inUseShareNote || ""],
    ["Tracking started", usage.trackedFrom || ""], [],
    ["Dumpster usage by size"], ["Can size", "Cans", "Recorded loads", "Avg recorded loads", "On site days", "Idle days", "Shop days", "At dump days", "Unknown days", "In use"],
    ...(usage.bySize || []).map((x) => [x.label, x.cans, x.loads, x.avgLoads == null ? "" : x.avgLoads, x.onSiteDays, x.idleDays, x.shopDays, x.dumpDays, x.unknownDays, x.historyEnough && x.inUseShare != null ? `${x.inUseShare}%` : "Not enough history yet"]), [],
    ["Dumpster usage by can"], ["Can", "Size", "Recorded loads", "On site days", "Idle days", "Shop days", "At dump days", "Unknown days", "Place on known days"],
    ...(usage.cans || []).map((x) => [x.number, x.sizeLabel, x.loads, x.onSiteDays, x.idleDays, x.shopDays, x.dumpDays, x.unknownDays, x.wording || ""]),
  ];
}

function usagePdfSections(usage) {
  if (!usage) return [];
  const f = usage.fleet || {};
  return [
    { heading: "Dumpster usage", columns: ["Item", "Value"], rows: [
      ["Cans counted", f.cans], ["Recorded loads", f.loads], ["Average recorded loads per can", f.avgLoads == null ? (f.avgLoadsNote || "No data") : f.avgLoads],
      ["On-site can-days", f.onSiteDays], ["Idle can-days (in the yard)", f.idleDays], ["Shop can-days", f.shopDays], ["At-dump can-days", f.dumpDays],
      ["Unknown can-days", f.unknownDays], ["Share of can-days in use", usage.historyEnough && f.inUseShare != null ? `${f1(f.inUseShare)}%` : (usage.headline || "Not enough history yet")],
      ["History", usage.headlineNote || ""],
      ["Tracking started", usage.trackedFrom || ""],
      ...(usage.notes || []).map((n) => ["Note", n]),
    ] },
    { heading: "Dumpster usage by size", columns: ["Can size", "Cans", "Loads", "On site", "Idle", "Unknown", "In use"], rows: (usage.bySize || []).map((x) => [x.label, x.cans, x.loads, x.onSiteDays, x.idleDays, x.unknownDays, x.historyEnough && x.inUseShare != null ? `${f1(x.inUseShare)}%` : "Not enough history yet"]) },
    { heading: "Dumpster usage by can", columns: ["Can", "Loads", "On site", "Idle", "Unknown"], rows: (usage.cans || []).map((x) => [`${x.number} ${x.sizeLabel}`, x.loads, x.onSiteDays, x.idleDays, x.unknownDays]), empty: "No cans counted in this period." },
  ];
}

// Whole selected report as one CSV (totals, facilities, customers, sites, insights).
app.get("/api/reports/export.csv", requireAdmin, (req, res, next) => {
  try {
    const r = periodWithInsights(reportQuery(req));
    const t = r.totals;
    const rows = [["Report", r.label], [],
      ["Totals"], ["Jobs completed", t.jobs], ["Tons hauled", f2(t.tons)], ["Dumps", t.dumps], ["Hourly trucking hours", f2(t.hourlyHours)],
      ["Avg days on site", t.avgDaysOnSite == null ? "" : t.avgDaysOnSite], ["Ticket fees paid", f2(t.ticketFees)], [],
      ["Tons and ticket fees by facility"], ["Facility", "Tickets", "Dumps", "Tons", "Ticket fees"],
      ...r.facilities.map((x) => [x.name, x.tickets, x.dumps, f2(x.tons), f2(x.fees)]), [],
      ["Jobs by customer"], ["Customer", "Jobs", ...r.typeOrder, "Tons"],
      ...r.customers.map((c) => [c.name, c.jobs, ...r.typeOrder.map((k) => c.types[k] || 0), f2(c.tons)]), [],
      ["Jobs by site and PO #"], ["Customer", "Site", "PO #", "Jobs", "Tons"],
      ...r.customers.flatMap((c) => (c.sites || []).map((x) => [c.name, x.label || "", x.poNumber || "", x.jobs, f2(x.tons)])), [],
      ["By material (net tons)"], ["Material", "Loads", "Tons", "Avg net tons"],
      ...(r.byMaterial || []).map((x) => [x.name, x.loads, f2(x.tons), f2(x.avgTons)]), [],
      ["Average net tons by can size"], ["Can size", "Loads", "Tons", "Avg net tons"],
      ...r.insights.bySize.map((x) => [x.label, x.loads, f2(x.tons), f2(x.avgTons)]), [],
      ["Heaviest sites"], ["Customer", "Site", "Loads", "Tons"],
      ...r.insights.heaviestSites.map((x) => [x.customerName, x.site, x.loads, f2(x.tons)]), [],
      ["Tons by landfill"], ["Landfill / dump", "Dumps", "Tons"],
      ...r.insights.byLandfill.map((x) => [x.name, x.dumps, f2(x.tons)]), [],
      ...usageCsvRows(r.usage)];
    const body = rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="haul-report-${reportKey(r)}.csv"`);
    res.setHeader("Cache-Control", "no-store");
    res.send(`\ufeff${body}\r\n`);
  } catch (err) { next(err); }
});

// Local weather for the Driver app (any signed-in user).
app.get("/api/weather", requireUser, asyncRoute(async (req, res) => {
  res.json(await weather.getWeather(req.query || {}));
}));

// Dispatch calendar: jobs, pending booking requests, office meetings/notes, LEED cert expirations (office only).
app.get("/api/calendar", requireAdmin, (req, res) => {
  res.json(calendar.calendarRange(req.query || {}));
});
app.post("/api/calendar/items", requireAdmin, (req, res) => {
  const item = calendar.createCalendarItem(req.body || {}, req.user);
  store.changed();
  res.status(201).json({ item });
});
app.patch("/api/calendar/items/:id", requireAdmin, (req, res) => {
  const item = calendar.updateCalendarItem(req.params.id, req.body || {});
  store.changed();
  res.json({ item });
});
app.delete("/api/calendar/items/:id", requireAdmin, (req, res) => {
  const out = calendar.deleteCalendarItem(req.params.id);
  store.changed();
  res.json(out);
});

// LEED Construction & Demolition Waste Management report, CSV, and GC-ready PDF (office only).
app.get("/api/reports/leed", requireAdmin, (req, res) => {
  res.json({ report: leed.leedReport(req.query || {}) });
});
// LEED paperwork: import/scan PDFs and photos and file them under a LEED project (office only).
app.get("/api/leed/documents", requireAdmin, (req, res) => {
  const siteId = String(req.query.siteId || "").trim() || null;
  res.json({ documents: leedDocs.listLeedDocuments({ siteId }), docTypes: leedDocs.DOC_TYPES });
});
app.post("/api/leed/documents/scan", requireAdmin, asyncRoute(async (req, res) => {
  res.json(await leedDocs.scanLeedDocument(req.body || {}));
}));
app.post("/api/leed/documents", requireAdmin, (req, res) => {
  const document = leedDocs.saveLeedDocument(req.body || {}, req.user);
  store.changed();
  res.status(201).json({ document });
});
app.get("/api/leed/documents/:id/file", requireAdmin, (req, res) => {
  const f = leedDocs.leedDocumentFile(req.params.id);
  res.setHeader("Content-Type", f.mime);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Disposition", `inline; filename="${f.originalName.replace(/[^\x20-\x7e]|["\\]/g, "")}"`);
  res.sendFile(f.filePath);
});
app.delete("/api/leed/documents/:id", requireAdmin, (req, res) => {
  const out = leedDocs.deleteLeedDocument(req.params.id);
  store.changed();
  res.json(out);
});

app.get("/api/reports/leed.csv", requireAdmin, (req, res) => {
  const r = leed.leedReport(req.query || {});
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="haul-leed-diversion-${r.period.fileKey}.csv"`);
  res.send(leed.leedCsv(r));
});
app.get("/api/reports/leed.pdf", requireAdmin, (req, res) => {
  const r = leed.leedReport(req.query || {});
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="haul-leed-diversion-${r.period.fileKey}.pdf"`);
  res.send(leed.leedPdf(r));
});

app.get("/api/reports/export.pdf", requireAdmin, (req, res, next) => {
  try {
    const r = periodWithInsights(reportQuery(req));
    const t = r.totals;
    const pdf = buildPdf({
      title: `Haul It All Pros - ${r.label}`,
      subtitle: `Net tons. Report days use Pacific time. Generated ${new Date().toLocaleString("en-US", { timeZone: r.timezone, dateStyle: "medium", timeStyle: "short" })}`,
      sections: [
        { heading: "Totals", columns: ["Item", "Value"], rows: [["Jobs completed", t.jobs], ["Tons hauled (net)", f2(t.tons)], ["Dumps", t.dumps], ["Hourly trucking hours", f2(t.hourlyHours)], ["Avg days on site", t.avgDaysOnSite == null ? "No data" : t.avgDaysOnSite.toFixed(1)], ["Ticket fees paid", `$${f2(t.ticketFees)}`]] },
        { heading: "Tons and ticket fees by facility", columns: ["Facility", "Tickets", "Dumps", "Tons", "Fees"], rows: r.facilities.map((x) => [x.name, x.tickets, x.dumps, f2(x.tons), `$${f2(x.fees)}`]) },
        { heading: "Jobs by customer", columns: ["Customer", "Jobs", "Tons"], rows: r.customers.map((c) => [c.name, c.jobs, f2(c.tons)]) },
        { heading: "Jobs by site and PO #", columns: ["Customer - site - PO #", "Jobs", "Tons"], rows: r.customers.flatMap((c) => (c.sites || []).map((x) => [`${c.name} - ${x.label || "(no site)"}${x.poNumber ? ` - PO ${x.poNumber}` : ""}`, x.jobs, f2(x.tons)])) },
        { heading: "By material (net tons)", columns: ["Material", "Loads", "Tons", "Avg net tons"], rows: (r.byMaterial || []).map((x) => [x.name, x.loads, f2(x.tons), f2(x.avgTons)]) },
        { heading: "Average net tons by can size", columns: ["Can size", "Loads", "Tons", "Avg net tons"], rows: r.insights.bySize.map((x) => [x.label, x.loads, f2(x.tons), f2(x.avgTons)]) },
        { heading: "Heaviest sites", columns: ["Customer - site", "Loads", "Tons"], rows: r.insights.heaviestSites.map((x) => [`${x.customerName} - ${x.site}`, x.loads, f2(x.tons)]) },
        { heading: "Tons by landfill", columns: ["Landfill / dump", "Dumps", "Tons"], rows: r.insights.byLandfill.map((x) => [x.name, x.dumps, f2(x.tons)]) },
        ...usagePdfSections(r.usage),
      ],
    });
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="haul-report-${reportKey(r)}.pdf"`);
    res.setHeader("Cache-Control", "no-store");
    res.send(pdf);
  } catch (err) { next(err); }
});

// Settings: photo requirement toggle and route start.
// Materials hauled away. The list (with hidden ones) is office only; drivers get the visible list in their route.
app.get("/api/materials", requireAdmin, (_req, res) => res.json({ materials: materials.listMaterials() }));
app.post("/api/materials", requireAdmin, (req, res) => { const m = materials.createMaterial(req.body || {}); store.changed(); res.status(201).json({ material: m }); });
app.patch("/api/materials/:id", requireAdmin, (req, res) => { const m = materials.updateMaterial(req.params.id, req.body || {}); store.changed(); res.json({ material: m }); });
// Office sets or clears the material on a finished or open load.
app.patch("/api/jobs/:id/material", requireAdmin, (req, res) => {
  const out = store.setJobMaterial(req.params.id, req.body?.materialId ?? null);
  res.json(out);
});

const settingsOut = () => ({ ...features.appSettings(), ...routing.routingStatus() });
app.get("/api/settings", requireAdmin, (_req, res) => res.json({ settings: settingsOut() }));
app.patch("/api/settings", requireAdmin, (req, res) => {
  const body = { ...(req.body || {}) };
  features.updateSettings(body);
  if (body.googleMapsApiKey !== undefined) routing.saveGoogleKey(body.googleMapsApiKey);
  store.changed();
  res.json({ settings: settingsOut() });
});

// Drive times for dump suggestions (Google live traffic -> OSRM real roads -> offline estimate). Drivers and office.
app.post("/api/routing/dump-times", requireUser, asyncRoute(async (req, res) => {
  res.json(await routing.dumpDriveTimes(req.body || {}));
}));

// Map: fill missing pins (geocoded, cached) and manual pin fixes.
app.post("/api/map/geocode-missing", requireAdmin, asyncRoute(async (_req, res) => { const out = await features.fillMissingPins(geocode); store.changed(); res.json(out); }));
app.post("/api/dumpsters/:id/pin", requireAdmin, (req, res) => { const out = features.setManualPin(req.params.id, req.body || {}); store.changed(); res.json(out); });

// Driver stop order: suggestion is computed only; it is saved only when the driver/office applies it.
function myDriverId(req, res) {
  if (req.user.role === "driver" && req.user.driverId) return req.user.driverId;
  if (req.user.role === "admin" && req.query.driverId) return String(req.query.driverId);
  res.status(403).json({ error: "Driver routes are for drivers." });
  return null;
}
app.get("/api/my/route/suggest", requireUser, (req, res) => {
  const id = myDriverId(req, res);
  if (id) res.json(features.suggestDriverOrder(id, req.query.date ? String(req.query.date) : ""));
});
app.post("/api/my/route/order", requireUser, (req, res) => {
  const id = myDriverId(req, res);
  if (!id) return;
  const out = features.saveDriverOrder(id, req.body?.date, req.body?.jobIds, req.body?.source);
  store.changed();
 
  res.json(out);
});

// Truck log.
app.get("/api/truck-log", requireAdmin, (req, res) => {
  res.json({ ...features.listTruckLog({ from: String(req.query.from || ""), to: String(req.query.to || ""), truckId: String(req.query.truckId || "") }), trucks: features.trucksForLog() });
});
app.post("/api/truck-log", requireAdmin, (req, res) => { const entry = features.saveTruckLog(req.body || {}, req.user); store.changed(); res.status(201).json({ entry }); });
app.patch("/api/truck-log/:id", requireAdmin, (req, res) => { const entry = features.saveTruckLog(req.body || {}, req.user, req.params.id); store.changed(); res.json({ entry }); });
app.delete("/api/truck-log/:id", requireAdmin, (req, res) => { const out = features.deleteTruckLog(req.params.id); store.changed(); res.json(out); });

// Booking requests: public submit (honeypot + rate limit, returns nothing but ok), office inbox.
function clientIp(req) {
  const fwd = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return fwd || req.socket.remoteAddress || "unknown";
}
const publicSignHits = new Map();
function publicSignOk(ip) {
  const now = Date.now();
  const list = (publicSignHits.get(ip) || []).filter((t) => now - t < 15 * 60 * 1000);
  if (list.length >= 30) { publicSignHits.set(ip, list); return false; }
  list.push(now);
  publicSignHits.set(ip, list);
  if (publicSignHits.size > 5000) publicSignHits.clear();
  return true;
}
function requirePublicSign(req, res) {
  if (!publicSignOk(clientIp(req))) {
    res.status(429).json({ error: "Too many tries. Please wait and try again." });
    return false;
  }
  return true;
}

app.get("/api/public/contracts/copy/:copyToken", (req, res, next) => {
  try {
    if (!requirePublicSign(req, res)) return;
    const file = contracts.publicCopy(req.params.copyToken);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${file.filename}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.sendFile(file.filePath);
  } catch (err) { next(err); }
});
app.get("/api/public/contracts/:token", (req, res, next) => {
  try {
    if (!requirePublicSign(req, res)) return;
    res.json({ packet: contracts.publicPacket(req.params.token) });
  } catch (err) { next(err); }
});
app.post("/api/public/contracts/:token/sign", (req, res, next) => {
  try {
    if (!requirePublicSign(req, res)) return;
    const out = contracts.customerSignByToken(req.params.token, req.body || {});
    store.changed();
    res.json(out);
  } catch (err) { next(err); }
});

app.get("/api/contracts/status", requireAdmin, (req, res) => {
  contracts.ensureReminders();
  res.json(contracts.statusBoard({ filter: String(req.query.filter || ""), q: String(req.query.q || "") }));
});
app.get("/api/contracts/settings", requireAdmin, (_req, res) => res.json(contracts.getContractSettings()));
app.post("/api/contracts/settings/wording", requireAdmin, (req, res) => {
  const out = contracts.saveWording(req.body?.wording, req.user);
  store.changed();
  res.json(out);
});
app.post("/api/contracts/settings/reviewed", requireAdmin, (req, res) => {
  const out = contracts.markAttorneyReviewed(req.user);
  store.changed();
  res.json(out);
});
app.post("/api/contracts", requireAdmin, (req, res) => {
  const out = contracts.createPacket(req.body || {}, req.user);
  store.changed();
  res.status(201).json(out);
});
app.get("/api/contracts/:id", requireAdmin, (req, res) => res.json({ contract: contracts.getOfficeContract(req.params.id) }));
app.get("/api/customers/:id/contracts", requireAdmin, (req, res) => res.json({ contracts: contracts.listCustomerContracts(req.params.id) }));
app.post("/api/contracts/:id/link", requireAdmin, (req, res) => {
  const out = contracts.issueLink(req.params.id);
  store.changed();
  res.json(out);
});
app.post("/api/contracts/:id/link/cancel", requireAdmin, (req, res) => {
  const out = contracts.cancelLink(req.params.id);
  store.changed();
  res.json(out);
});
app.post("/api/contracts/:id/cancel", requireAdmin, (req, res) => {
  const out = contracts.cancelPacket(req.params.id);
  store.changed();
  res.json(out);
});
app.get("/api/contracts/:id/in-person", requireAdmin, (req, res) => res.json({ packet: contracts.inPersonView(req.params.id) }));
app.post("/api/contracts/:id/customer-sign", requireAdmin, (req, res) => {
  const out = contracts.customerSignInPerson(req.params.id, req.body || {});
  store.changed();
  res.json(out);
});
app.post("/api/contracts/:id/company-sign", requireAdmin, (req, res) => {
  const out = contracts.companySign(req.params.id, req.body || {}, req.user);
  store.changed();
  res.json(out);
});
app.get("/api/contracts/:id/pdf", requireAdmin, (req, res) => {
  const file = contracts.officePdf(req.params.id);
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `inline; filename="${file.filename}"`);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.sendFile(file.filePath);
});

app.get("/api/customers/:id/documents", requireAdmin, (req, res) => {
  res.json({
    documents: customerDocs.listDocuments(req.params.id, { history: req.query.history === "1" }),
    reseller: customerDocs.resellerHint(""),
  });
});
app.post("/api/customers/:id/documents", requireAdmin, (req, res) => {
  const document = customerDocs.addDocument(req.params.id, req.body || {}, req.user);
  store.changed();
  res.status(201).json({ document });
});
app.patch("/api/customer-documents/:id", requireAdmin, (req, res) => {
  const document = customerDocs.updateDocument(req.params.id, req.body || {});
  store.changed();
  res.json({ document });
});
app.post("/api/customer-documents/:id/replace", requireAdmin, (req, res) => {
  const out = customerDocs.replaceDocument(req.params.id, req.body || {}, req.user);
  store.changed();
  res.json(out);
});
app.post("/api/customer-documents/:id/remove", requireAdmin, (req, res) => {
  const out = customerDocs.removeDocument(req.params.id);
  store.changed();
  res.json(out);
});
app.get("/api/customer-documents/:id/file", requireAdmin, (req, res) => {
  const file = customerDocs.documentFile(req.params.id);
  res.setHeader("Content-Type", file.mime);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Disposition", `inline; filename="${String(file.filename).replace(/"/g, "")}"`);
  res.sendFile(file.filePath);
});

app.post("/api/public/booking-requests", (req, res) => {
  if (!features.bookingRateOk(clientIp(req))) return res.status(429).json({ error: "Too many requests. Please try again later or call us." });
  const out = features.createBookingRequest(req.body || {}); store.changed(); res.status(201).json(out);
});
app.get("/api/booking-requests", requireAdmin, (_req, res) => { res.json(features.listBookingRequests()); });
app.get("/api/booking-requests/count", requireAdmin, (_req, res) => { res.json({ newCount: features.bookingRequestCount() }); });
app.post("/api/booking-requests/:id/accept", requireAdmin, (req, res) => { { const out = features.decideBookingRequest(req.params.id, "accepted", req.user); store.changed(); res.json(out); } });
app.post("/api/booking-requests/:id/decline", requireAdmin, (req, res) => { { const out = features.decideBookingRequest(req.params.id, "declined", req.user); store.changed(); res.json(out); } });
app.post("/api/booking-requests/:id/job", requireAdmin, (req, res) => { features.linkBookingJob(req.params.id, String(req.body?.jobId || "")); res.json({ ok: true }); });

app.use("/api", (_req, res) => {
  res.status(404).json({ error: "Not found." });
});

if (process.env.NODE_ENV === "production") {
  const dist = path.join(rootDir, "dist");
  app.use(express.static(dist));
  app.use((req, res, next) => {
    if (req.method !== "GET" || req.path.startsWith("/api")) return next();
    res.sendFile(path.join(dist, "index.html"), (err) => (err ? next() : undefined));
  });
}

app.use((err, _req, res, _next) => {
  if (err.type === "entity.too.large") {
    return res.status(413).json({ error: "That upload is too big for the server. Take the photo again (the app shrinks new photos) or use a smaller one." });
  }
  if (err.type === "entity.parse.failed") return res.status(400).json({ error: "The app sent a garbled request. Refresh and try again." });
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? "Something went wrong on the server." : err.message, ...(err.extra || {}) });
});

export function start() {
  const port = Number(process.env.PORT || 3000);
  const server = app.listen(port, "0.0.0.0", () => {
    const addr = server.address();
    console.log(`LISTENING ${addr.port}`);
  });
  startNightlyBackups();
  try { contracts.seedContractWording(); contracts.ensureReminders(); } catch (err) { console.error("Contract setup:", err.message); }
  setInterval(() => { try { contracts.ensureReminders(); } catch { /* keep serving */ } }, 60 * 60 * 1000).unref();
  repeats.startRepeatScheduler();
  if ((process.env.GEOCODE_DISABLED !== "1" && process.env.NODE_ENV !== "test") || process.env.GEOCODE_MOCK_JSON) {
    setTimeout(() => {
      features.fillMissingPins(geocode).then((out) => { if (out?.filled) store.changed(); }).catch(() => {});
    }, 1500);
  }
  return server;
}

const invoked = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invoked) start();

export { app };
