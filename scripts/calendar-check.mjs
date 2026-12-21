// Checks for the dispatch calendar: auth, meetings/notes CRUD merged with jobs, validation, and safe idempotent migration.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
function startServer(dir, extraEnv = {}) {
  const child = spawn(process.execPath, ["server/index.js"], {
    cwd: root,
    env: { ...process.env, DATA_DIR: dir, PORT: "0", GEOCODE_DISABLED: "1", ROUTING_DISABLED: "1", NODE_ENV: "test", SEED_SAMPLE_DATA: "1", ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  child.stdout.on("data", (b) => { logs += b; });
  child.stderr.on("data", (b) => { logs += b; });
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("server did not start\n" + logs)), 15000);
    child.stdout.on("data", () => { const m = logs.match(/LISTENING (\d+)/); if (m) { clearTimeout(t); resolve({ child, base: `http://127.0.0.1:${m[1]}` }); } });
    child.on("exit", (c) => reject(new Error("server exited " + c + "\n" + logs)));
  });
}
function client(base) {
  let cookie = "";
  return async (pathname, opts = {}) => {
    const res = await fetch(base + pathname, {
      method: opts.method || "GET",
      headers: { ...(opts.body ? { "Content-Type": "application/json" } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    const set = res.headers.getSetCookie?.() || [];
    if (set[0]) cookie = set[0].split(";")[0];
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
    if (opts.raw) return { status: res.status, data };
    if (!res.ok) { const e = new Error(`${opts.method || "GET"} ${pathname} -> ${res.status} ${data?.error || ""}`); e.status = res.status; throw e; }
    return data;
  };
}
function assert(c, m) { if (!c) throw new Error(m); }
const shift = (iso, days) => { const [y, m, d] = iso.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10); };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "haul-cal-"));
let srv = await startServer(dir);
try {
  const anon = client(srv.base);
  const driver = client(srv.base);
  const admin = client(srv.base);
  await driver("/api/auth/login", { method: "POST", body: { driverId: "driver-maria", pin: "1234" } });
  await admin("/api/auth/login", { method: "POST", body: { username: "admin", password: process.env.ADMIN_PASSWORD || "dispatch" } });
  const st = await admin("/api/state");
  const today = st.today;

  // 1. Auth: unauthenticated 401, driver-only 403
  const calls = [
    ["/api/calendar?start=" + today + "&end=" + today, {}],
    ["/api/calendar/items", { method: "POST", body: { itemType: "note", title: "x", itemDate: today } }],
    ["/api/calendar/items/cal-sample-permit", { method: "PATCH", body: { title: "x" } }],
    ["/api/calendar/items/cal-sample-permit", { method: "DELETE" }],
  ];
  for (const [ep, opts] of calls) {
    assert((await anon(ep, { ...opts, raw: true })).status === 401, `anon ${opts.method || "GET"} ${ep} -> 401`);
    assert((await driver(ep, { ...opts, raw: true })).status === 403, `driver ${opts.method || "GET"} ${ep} -> 403`);
  }

  // 2. Sample calendar items seeded in sample mode
  const start = shift(today, -10), end = shift(today, 20);
  let cal = await admin(`/api/calendar?start=${start}&end=${end}`);
  assert(cal.items.some((i) => i.id === "cal-sample-walk" && i.itemType === "meeting"), "sample meeting seeded");
  assert(cal.items.some((i) => i.itemType === "note"), "sample note seeded");
  assert(cal.jobs.length > 0 && cal.jobs.every((j) => j.scheduledDate && j.customerName !== undefined), "jobs in range returned");
  assert(cal.jobs.every((j) => !Object.keys(j).some((k) => /price|charge|amount|rate|billing|invoice/i.test(k))), "no billing fields on jobs");
  assert(Array.isArray(cal.requests) && Array.isArray(cal.certExpirations), "requests and cert expirations arrays");

  // 3. Create meeting + note
  const cust = st.customers?.[0] || (await admin("/api/customers")).customers[0];
  const { item: meeting } = await admin("/api/calendar/items", { method: "POST", body: { itemType: "meeting", title: "GC walkthrough", itemDate: today, startTime: "08:00", endTime: "08:45", location: "Site trailer", notes: "Bring site plan", customerId: cust.id } });
  assert(meeting.itemType === "meeting" && meeting.startTime === "08:00" && meeting.customerName === cust.name, "meeting created with customer name");
  const { item: note } = await admin("/api/calendar/items", { method: "POST", body: { itemType: "note", title: "Order extra liner", itemDate: shift(today, 2) } });
  assert(note.itemType === "note" && note.startTime === "", "note created");
  cal = await admin(`/api/calendar?start=${today}&end=${today}`);
  assert(cal.items.some((i) => i.id === meeting.id), "meeting listed in its date range");
  assert(!cal.items.some((i) => i.id === note.id), "note outside range not listed");
  assert(cal.jobs.some((j) => j.scheduledDate === today), "jobs merged for the same day");

  // 4. Edit
  const { item: edited } = await admin(`/api/calendar/items/${note.id}`, { method: "PATCH", body: { itemType: "meeting", title: "Liner delivery", itemDate: today, startTime: "13:00" } });
  assert(edited.itemType === "meeting" && edited.title === "Liner delivery" && edited.itemDate === today && edited.startTime === "13:00", "note edited into meeting");
  cal = await admin(`/api/calendar?start=${today}&end=${today}`);
  const todays = cal.items.filter((i) => i.itemDate === today && i.startTime).map((i) => i.startTime);
  assert(todays.join(",") === [...todays].sort().join(","), "timed items sorted chronologically");

  // 5. Validation
  const bad = [
    { itemType: "meeting", title: "", itemDate: today },
    { itemType: "party", title: "x", itemDate: today },
    { itemType: "note", title: "x", itemDate: "2026-02-30" },
    { itemType: "note", title: "x", itemDate: "12/21/2026" },
    { itemType: "meeting", title: "x", itemDate: today, startTime: "25:00" },
    { itemType: "meeting", title: "x", itemDate: today, startTime: "10:00", endTime: "09:00" },
    { itemType: "note", title: "x", itemDate: today, customerId: "nope" },
  ];
  for (const body of bad) assert((await admin("/api/calendar/items", { method: "POST", body, raw: true })).status === 400, `reject ${JSON.stringify(body)}`);
  assert((await admin(`/api/calendar/items/${meeting.id}`, { method: "PATCH", body: { itemDate: "bad" }, raw: true })).status === 400, "reject bad date on edit");
  for (const q of ["start=bad&end=" + today, `start=${end}&end=${start}`, `start=${today}&end=${shift(today, 90)}`, ""]) {
    assert((await admin(`/api/calendar?${q}`, { raw: true })).status === 400, `reject range ${q}`);
  }

  // 6. Delete
  assert((await admin(`/api/calendar/items/${meeting.id}`, { method: "DELETE" })).ok, "meeting deleted");
  await admin(`/api/calendar/items/${note.id}`, { method: "DELETE" });
  cal = await admin(`/api/calendar?start=${today}&end=${today}`);
  assert(!cal.items.some((i) => i.id === meeting.id || i.id === note.id), "deleted items gone");
  assert((await admin(`/api/calendar/items/${meeting.id}`, { method: "DELETE", raw: true })).status === 404, "delete missing -> 404");

  // 7. Booking request shows up on its desired date
  const pub = await anon("/api/public/booking-requests", { method: "POST", body: { name: "Sample Request Person", phone: "555-0100", address: "1 Sample St", desiredDate: shift(today, 4), sizeYards: 20 }, raw: true });
  assert(pub.status < 300, `public booking request created (${pub.status})`);
  cal = await admin(`/api/calendar?start=${today}&end=${end}`);
  assert(cal.requests.some((r) => r.name === "Sample Request Person" && r.desiredDate === shift(today, 4)), "pending booking request in range");
  // 8. Restart keeps items and does not duplicate sample seeds (idempotent)
  const { item: keep } = await admin("/api/calendar/items", { method: "POST", body: { itemType: "note", title: "Survives restart", itemDate: today } });
  await new Promise((r) => { srv.child.on("exit", r); srv.child.kill(); });
  srv = await startServer(dir);
  const admin2 = client(srv.base);
  await admin2("/api/auth/login", { method: "POST", body: { username: "admin", password: process.env.ADMIN_PASSWORD || "dispatch" } });
  cal = await admin2(`/api/calendar?start=${start}&end=${end}`);
  assert(cal.items.some((i) => i.id === keep.id), "items persist across restart");
  assert(cal.items.filter((i) => i.id.startsWith("cal-sample-")).length === 3, "sample seed not duplicated on restart");
  srv.child.kill();

  // 9. Safe migration on an existing live-like DB: table added, existing data kept, no sample items seeded
  const migDir = fs.mkdtempSync(path.join(os.tmpdir(), "haul-cal-mig-"));
  const legacy = new DatabaseSync(path.join(migDir, "haul.db"));
  legacy.exec(`
    CREATE TABLE facilities (id TEXT PRIMARY KEY, name TEXT NOT NULL, address TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '', hours TEXT NOT NULL DEFAULT '', materials TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '', lat REAL, lng REAL, active INTEGER NOT NULL DEFAULT 1, sample INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL);
    CREATE TABLE customers (id TEXT PRIMARY KEY, name TEXT NOT NULL, company TEXT NOT NULL DEFAULT '', contact TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '', mobile TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', billing_address TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '', sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    INSERT INTO facilities VALUES ('live-f1', 'Pierce Transfer', '100 Main St, Tacoma, WA', '', '', '', '', 47.25, -122.44, 1, 0, '2026-01-01T00:00:00Z');
    INSERT INTO customers VALUES ('live-c1', 'Live GC', '', '', '', '', '', '', '', 0, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
  `);
  legacy.close();
  for (let run = 0; run < 2; run++) {
    const mig = spawn(process.execPath, ["-e", `
      import("./server/db.js").then(async ({ db }) => {
        const cal = await import("./server/calendar.js");
        console.log(JSON.stringify({
          tables: db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='calendar_items'").all().length,
          items: db.prepare("SELECT COUNT(*) AS n FROM calendar_items").get().n,
          facs: db.prepare("SELECT COUNT(*) AS n FROM facilities WHERE id='live-f1'").get().n,
          custs: db.prepare("SELECT COUNT(*) AS n FROM customers WHERE id='live-c1'").get().n,
          range: cal.calendarRange({ start: "2026-12-01", end: "2026-12-31" }),
        }));
      });
    `], { cwd: root, env: { ...process.env, DATA_DIR: migDir, NODE_ENV: "production", SEED_SAMPLE_DATA: "0", ADMIN_PASSWORD: "live-migration-check-password" }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    mig.stdout.on("data", (b) => { out += b; });
    mig.stderr.on("data", (b) => { err += b; });
    const code = await new Promise((r) => mig.on("exit", r));
    assert(code === 0, `migration run ${run} failed: ${err}`);
    const m = JSON.parse(out.trim().split("\n").pop());
    assert(m.tables === 1 && m.items === 0, "live DB gets empty calendar_items, no sample items");
    assert(m.facs === 1 && m.custs === 1, "live data preserved");
  }
  fs.rmSync(migDir, { recursive: true, force: true });

  console.log("calendar-check ok");
} finally {
  try { srv.child.kill(); } catch {}
  fs.rmSync(dir, { recursive: true, force: true });
}
