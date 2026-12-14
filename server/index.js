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
import { monthlyReport, periodReport } from "./reports.js";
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
  return { id: row.id, role: row.role, name: row.name, username: row.username, driverId: row.driver_id };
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
  return { id: user.id, role: user.role, name: user.name, username: user.username || null, driverId: user.driverId || null };
}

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
    res.json({ report: periodReport(q) });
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
  const user = userById(row.id);
  res.json({ user: publicUser({ ...user, driverId: user.driver_id }) });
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
  return server;
}

const invoked = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invoked) start();

export { app };
