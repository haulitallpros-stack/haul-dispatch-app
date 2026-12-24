import { spawn, spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import * as XLSX from "xlsx";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "haul-check-"));
const child = spawn(process.execPath, ["server/index.js"], {
  cwd: root,
  env: { ...process.env, DATA_DIR: dir, PORT: "0", GEOCODE_DISABLED: "1", NODE_ENV: "test", BACKUP_TOKEN: "selfcheck-backup-token-1234", RESTORE_MAX_MB: "1" },
  stdio: ["ignore", "pipe", "pipe"],
});

let logs = "";
child.stdout.on("data", (buf) => {
  logs += buf.toString();
});
child.stderr.on("data", (buf) => {
  logs += buf.toString();
});

const port = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("server did not start\n" + logs)), 15000);
  child.stdout.on("data", () => {
    const match = logs.match(/LISTENING (\d+)/);
    if (match) {
      clearTimeout(timer);
      resolve(match[1]);
    }
  });
  child.on("exit", (code) => {
    clearTimeout(timer);
    reject(new Error("server exited " + code + "\n" + logs));
  });
});

const base = `http://127.0.0.1:${port}`;
function client() {
  let cookie = "";
  return async function request(pathname, opts = {}) {
    const res = await fetch(base + pathname, {
      method: opts.method || "GET",
      headers: {
        ...(opts.body ? { "Content-Type": "application/json" } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    const set = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
    if (set[0]) cookie = set[0].split(";")[0];
    const text = await res.text();
    const type = res.headers.get("content-type") || "";
    const data = type.includes("json") && text ? JSON.parse(text) : { raw: true, bytes: text.length };
    if (!res.ok) {
      const err = new Error(`${opts.method || "GET"} ${pathname} -> ${res.status} ${data?.error || text}`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  };
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

const tinyPng = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

try {
  const admin = client();
  await admin("/api/auth/login", { method: "POST", body: { username: "admin", password: "dispatch" } });
  const state = await admin("/api/state");
  assert(state.trucks.length === 1 && state.trucks[0].name === "Unit 1", "one real truck");
  assert(state.dumpsters.length === 19, "19 dumpsters");
  assert(state.dumpsters.every((d) => d.status === "in_yard" && !d.retired), "every can starts in the yard");
  const numbers = new Set(state.dumpsters.map((d) => d.number));
  for (const number of ["15-00", "15-01", "15-02", "21-00", "21-13", "30-00", "30-01"]) {
    assert(numbers.has(number), "missing " + number);
  }
  assert(!numbers.has("15-03") && !numbers.has("21-14") && !numbers.has("20-01"), "old numbers removed");
  const yards = Object.fromEntries(state.sizes.map((s) => [s.yards, state.dumpsters.filter((d) => d.sizeYards === s.yards).length]));
  assert(yards[15] === 3 && yards[20] === 14 && yards[30] === 2, "size counts " + JSON.stringify(yards));
  const unit = state.pretrip.trucks.find((t) => t.truckName === "Unit 1");
  assert(unit.rollup === "missing", "unit 1 pre-trip missing");
  for (const name of ["Maria Santos", "Derek Alvarez", "Aisha Rahman"]) {
    const row = unit.drivers.find((d) => d.driverName === name);
    assert(row && row.status === "missing", name + " missing on the truck");
    const driverRow = state.pretrip.drivers.find((d) => d.driverName === name);
    assert(driverRow.trucks.some((t) => t.truckName === "Unit 1" && t.status === "missing"), name + " column missing");
  }

  const maria = client();
  await maria("/api/auth/login", { method: "POST", body: { driverId: "driver-maria", pin: "1234" } });
  let blocked = false;
  try {
    await maria("/api/jobs/job-rino", { method: "PATCH", body: { status: "done" } });
  } catch (err) {
    blocked = [400, 403].includes(err.status) && /pre-trip/i.test(err.data.error);
  }
  assert(blocked, "maria blocked before pre-trip");
  const lockedRoute = await maria("/api/my/route");
  assert(lockedRoute.pretripLock.locked && lockedRoute.jobs.length === 0 && lockedRoute.lockedJobs > 0, "loads are hidden until the pre-trip is signed");
  assert(lockedRoute.checklist.length >= 35, "DVIR checklist is served to the driver");
  assert(lockedRoute.checklist.every((item) => item.sectionName), "every item has a section");

  const checklist = lockedRoute.checklist;
  const dvir = (truckId, items, { fails = {}, ...over } = {}) => ({
    truckId,
    odometer: 84220,
    confirmed: true,
    signatureImage: tinyPng,
    performedAt: new Date().toISOString(),
    clientId: randomUUID(),
    results: items.map((item) => (fails[item.id]
      ? { itemId: item.id, result: "fail", note: fails[item.id].note ?? "Needs a look", outOfService: !!fails[item.id].oos, photos: fails[item.id].photos || [] }
      : { itemId: item.id, result: "pass", note: "" })),
    ...over,
  });
  const post = (who, body) => who("/api/inspections", { method: "POST", body });
  async function rejects(promise, pattern, label) {
    try {
      await promise;
    } catch (err) {
      assert(err.status && /./.test(err.data.error) && pattern.test(err.data.error), `${label}: ${err.data?.error}`);
      return;
    }
    throw new Error(`${label}: expected a rejection`);
  }
  // the seeded demo report left a backup-alarm defect open on Unit 1: the next driver must acknowledge it first
  const priorAlarm = lockedRoute.dvirReview["truck-1"];
  assert(priorAlarm.length === 1 && priorAlarm[0].itemLabel === "Backup alarm" && priorAlarm[0].status === "open", "prior open defect is shown before the pre-trip");
  const ack = (list) => ({ reviewedDefectIds: list.map((d) => d.id), reviewConfirmed: true, reviewSignatureImage: tinyPng });
  await rejects(post(maria, dvir("truck-1", checklist)), /Review the last report/, "unreviewed prior defect");
  // every item must be answered, a fail needs a note, odometer and signature are required
  await rejects(post(maria, dvir("truck-1", checklist.slice(1))), /every item/i, "unanswered item");
  await rejects(post(maria, dvir("truck-1", checklist, { fails: { "item-horn": { note: "" } } })), /Describe the defect/, "fail without note");
  await rejects(post(maria, dvir("truck-1", checklist, { odometer: "" })), /odometer/i, "no odometer");
  await rejects(post(maria, dvir("truck-1", checklist, { signatureImage: "" })), /signature/i, "no signature");
  await rejects(post(maria, dvir("truck-1", checklist, { confirmed: false })), /certify/i, "no certification");
  const mariaBody = dvir("truck-1", checklist, { ...ack(priorAlarm), notes: "Morning check", gps: { lat: 47.185, lng: -122.29, accuracy: 12 } });
  const first = await post(maria, mariaBody);
  assert(first.inspection.outcome === "no_defects" && first.inspection.results.length === checklist.length, "all-pass DVIR has no defects");
  assert(first.inspection.results.every((r) => r.section && r.result === "pass"), "every item recorded Pass with its section");
  assert(first.inspection.gps && first.inspection.signatureUrl.includes("/signature"), "gps and signature saved");
  const again = await post(maria, mariaBody);
  assert(again.inspection.id === first.inspection.id, "a retried sync does not duplicate the DVIR");
  await rejects(post(maria, dvir("truck-1", checklist, ack(priorAlarm))), /already submitted/, "second DVIR same truck and day");
  let needsNumber = false;
  try {
    await maria("/api/jobs/job-rino", { method: "PATCH", body: { status: "done" } });
  } catch (err) {
    needsNumber = /Confirm the can number/.test(err.data.error);
  }
  assert(needsNumber, "driver must confirm the can number");
  const proof = { file: tinyPng, takenAt: new Date().toISOString(), lat: 39.7511, lng: -104.9988 };
  let needsPhoto = false;
  try {
    await maria("/api/jobs/job-rino", { method: "PATCH", body: { status: "done", dumpsterNumber: "21-01" } });
  } catch (err) {
    needsPhoto = /proof photo/.test(err.data.error);
  }
  assert(needsPhoto, "drop requires a proof photo");
  const done = await maria("/api/jobs/job-rino", { method: "PATCH", body: { status: "done", dumpsterNumber: "21-01", proof } });
  assert(done.effect.includes("21-01") && done.effect.includes("on site"), done.effect);
  const after = await admin("/api/state");
  const can = after.dumpsters.find((d) => d.number === "21-01");
  assert(can.status === "on_site" && can.address.includes("Ringsby") && can.droppedAt && can.daysOnSite === 0, "dropoff stamps the drop time");
  const mariaRow = after.pretrip.drivers.find((d) => d.driverName === "Maria Santos").trucks.find((t) => t.truckId === "truck-1");
  assert(mariaRow.status === "done", "maria pre-trip done");
  const derekRow = after.pretrip.trucks.find((t) => t.truckId === "truck-1").drivers.find((d) => d.driverName === "Derek Alvarez");
  assert(derekRow.status === "missing", "derek still missing after maria passed the same truck");

  const derek = client();
  await derek("/api/auth/login", { method: "POST", body: { driverId: "driver-derek", pin: "2345" } });
  let derekBlocked = false;
  try {
    await derek("/api/jobs/job-wash", { method: "PATCH", body: { status: "en_route" } });
  } catch (err) {
    derekBlocked = /pre-trip/i.test(err.data.error);
  }
  assert(derekBlocked, "derek blocked even though maria passed Unit 1");
  // an out-of-service failure (brakes) with a photo
  const derekDvir = await post(derek, dvir("truck-1", checklist, { ...ack(priorAlarm), odometer: 84221, fails: { "item-brakes": { note: "Pedal sinks slowly", photos: [tinyPng] } } }));
  assert(derekDvir.inspection.outcome === "defects_found" && derekDvir.inspection.outOfService, "brakes fail is defects found and out of service");
  const brakeRow = derekDvir.inspection.results.find((r) => r.itemId === "item-brakes");
  assert(brakeRow.outOfService && brakeRow.photos.length === 1 && brakeRow.defectId, "brake defect is flagged out of service with its photo");
  assert(derekDvir.inspection.defects.length === 1 && derekDvir.inspection.defects[0].status === "open", "failed item opened a defect");
  let failBlocked = false;
  try {
    await derek("/api/jobs/job-wash", { method: "PATCH", body: { status: "en_route" } });
  } catch (err) {
    failBlocked = err.status === 403 && /out-of-service defect \(Service brakes/.test(err.data.error);
  }
  assert(failBlocked, "an out-of-service failure keeps the loads locked");
  const derekRoute = await derek("/api/my/route");
  assert(derekRoute.pretripLock.locked && derekRoute.jobs.length === 0, "derek's loads are hidden");
  const failedBoard = await admin("/api/state");
  const failedTruck = failedBoard.pretrip.trucks.find((t) => t.truckId === "truck-1");
  assert(failedTruck.rollup === "failed", "truck rollup failed");
  assert(failedTruck.drivers.find((d) => d.driverName === "Derek Alvarez").status === "failed", "derek failed on the board");
  const openDefect = failedBoard.defects.find((d) => d.itemId === "item-brakes");
  assert(openDefect && openDefect.outOfService && openDefect.status === "open", "defect is listed open for the office");

  // repair certification (396.11(a)(3)) needs the office or a mechanic, a signature, and a reason when no repair is needed
  await rejects(derek(`/api/defects/${openDefect.id}/repair`, { method: "POST", body: { certification: "repaired", signerName: "Derek", signatureImage: tinyPng } }), /office/i, "driver cannot certify");
  await rejects(admin(`/api/defects/${openDefect.id}/repair`, { method: "POST", body: { certification: "repaired", signerName: "Shop Mike", signerRole: "mechanic" } }), /Sign/, "certification needs a signature");
  await rejects(admin(`/api/defects/${openDefect.id}/repair`, { method: "POST", body: { certification: "not_needed", signerName: "Shop Mike", signerRole: "mechanic", signatureImage: tinyPng } }), /why/i, "not_needed needs a reason");
  const certified = await admin(`/api/defects/${openDefect.id}/repair`, {
    method: "POST",
    body: { certification: "repaired", notes: "Replaced the brake chamber", signerName: "Shop Mike", signerRole: "mechanic", signatureImage: tinyPng },
  });
  assert(certified.defect.status === "repaired" && certified.defect.certification === "repaired" && certified.defect.certName === "Shop Mike" && certified.defect.certSignatureUrl, "repair certification saved");
  await rejects(admin(`/api/defects/${openDefect.id}/repair`, { method: "POST", body: { certification: "repaired", signerName: "X", signatureImage: tinyPng } }), /already/, "cannot certify twice");
  await derek("/api/jobs/job-wash", { method: "PATCH", body: { status: "en_route" } });
  assert(!(await derek("/api/my/route")).pretripLock.locked, "loads unlock once the defect is certified repaired");

  // next driver on the same truck must acknowledge the prior report and its repair certification (396.13(b))
  const aisha = client();
  await aisha("/api/auth/login", { method: "POST", body: { driverId: "driver-aisha", pin: "3456" } });
  const aishaRoute = await aisha("/api/my/route");
  const pending = aishaRoute.dvirReview["truck-1"];
  const brakes = pending.find((d) => d.itemId === "item-brakes");
  assert(pending.length === 2 && brakes.certName === "Shop Mike" && brakes.status === "repaired", "next driver is shown the open defect and the new repair certification");
  await rejects(post(aisha, dvir("truck-1", checklist)), /Review the last report/, "must review the last report");
  await rejects(post(aisha, dvir("truck-1", checklist, { reviewedDefectIds: pending.map((d) => d.id) })), /acknowledge/, "must sign the acknowledgement");
  const aishaDvir = await post(aisha, dvir("truck-1", checklist, {
    fails: { "item-horn": { note: "Weak horn", oos: false } },
    ...ack(pending),
  }));
  assert(aishaDvir.inspection.review && aishaDvir.inspection.review.defects.length === 2 && aishaDvir.inspection.review.signatureUrl, "acknowledgement signature is stored with the report");
  assert(!aishaDvir.inspection.outOfService, "a non-out-of-service failure is not flagged out of service");
  const aishaAfter = await aisha("/api/my/route");
  assert(!aishaAfter.pretripLock.locked, "a non-out-of-service failure does not lock the loads");
  assert(aishaAfter.openDefects.some((d) => d.itemId === "item-horn" && !d.outOfService), "the minor defect is still shown");
  assert((aishaAfter.dvirReview["truck-1"] || []).some((d) => d.itemId === "item-horn"), "the minor defect is shown to the next driver");
  assert(!(aishaAfter.dvirReview["truck-1"] || []).some((d) => d.itemId === "item-brakes"), "an acknowledged repair is not shown again");

  // records: filters, detail, and no way to delete
  const byTruck = await admin("/api/inspections?truckId=truck-1");
  assert(byTruck.inspections.length === 4, "three new DVIRs plus the earlier sample on Unit 1");
  assert(byTruck.inspections.some((r) => !r.version), "the earlier-format report stays readable");
  const byDriver = await admin("/api/inspections?driverId=driver-derek");
  assert(byDriver.inspections.length === 1 && byDriver.inspections[0].outOfService, "filter by driver");
  const today = failedBoard.today;
  assert((await admin(`/api/inspections?from=${today}&to=${today}`)).inspections.length === 3, "filter by date range");
  assert((await admin("/api/inspections?from=2000-01-01&to=2000-01-02")).inspections.length === 0, "date filter excludes other days");
  const detail = (await admin(`/api/inspections/${derekDvir.inspection.id}`)).inspection;
  assert(detail.defects[0].certification === "repaired" && detail.results.length === checklist.length, "printable report has results and the repair certification");
  const legacy = (await admin("/api/inspections/insp-yesterday")).inspection;
  assert(legacy.results.length > 0 && legacy.results.every((r) => r.label && r.section), "an earlier-format report still opens with its labels");
  let noDelete = false;
  try {
    await admin(`/api/inspections/${derekDvir.inspection.id}`, { method: "DELETE" });
  } catch (err) {
    noDelete = err.status === 404;
  }
  assert(noDelete, "DVIRs cannot be deleted through the app");

  // checklist admin: sections and items, out-of-service flag
  const sectionAdd = await admin("/api/checklist/sections", { method: "POST", body: { name: "Yard checks" } });
  const itemAdd = await admin("/api/checklist", { method: "POST", body: { label: "Yard gate latch", sectionId: sectionAdd.section.id, unsafeIfFailed: true } });
  assert(itemAdd.item.unsafeIfFailed && itemAdd.item.sectionName === "Yard checks", "office can add a section and an item");
  const secs = (await admin("/api/checklist/sections")).sections;
  await admin("/api/checklist/sections/reorder", { method: "POST", body: { ids: [sectionAdd.section.id, ...secs.filter((x) => x.id !== sectionAdd.section.id).map((x) => x.id)] } });
  assert((await admin("/api/checklist/sections")).sections[0].id === sectionAdd.section.id, "sections reorder");
  await admin(`/api/checklist/${itemAdd.item.id}`, { method: "PATCH", body: { active: false } });

  const truck = await admin("/api/trucks", { method: "POST", body: { name: "Unit 9", type: "Roll-off", status: "available" } });
  const sam = await admin("/api/drivers", {
    method: "POST",
    body: { name: "Sam Lee", phone: "(303) 555-0100", pin: "6789", truckId: truck.truck.id, active: true },
  });
  const size20 = state.sizes.find((s) => s.yards === 20);
  const created = await admin("/api/jobs", {
    method: "POST",
    body: {
      customerName: "Switch Test",
      customerPhone: "(303) 555-0101",
      address: "100 Test St, Denver, CO",
      jobType: "hourly",
      scheduledDate: state.today,
      driverId: "driver-maria",
      truckId: truck.truck.id,
      notes: "Mid-day truck switch",
    },
  });
  let switchBlocked = false;
  try {
    await maria("/api/jobs/" + created.job.id, { method: "PATCH", body: { status: "en_route" } });
  } catch (err) {
    switchBlocked = /pre-trip/i.test(err.data.error);
  }
  assert(switchBlocked, "switching trucks requires a new pre-trip");
  const checklistNow = (await maria("/api/my/route")).checklist;
  await post(maria, dvir(truck.truck.id, checklistNow, { odometer: 10 }));
  await maria("/api/jobs/" + created.job.id, { method: "PATCH", body: { status: "en_route" } });

  const samClient = client();
  await samClient("/api/auth/login", { method: "POST", body: { driverId: sam.driver.id, pin: "6789" } });
  const samJob = await admin("/api/jobs", {
    method: "POST",
    body: {
      customerName: "New Driver Haul",
      address: "200 Test St, Denver, CO",
      jobType: "dropoff",
      sizeId: size20.id,
      dumpsterId: "dump-21-05",
      scheduledDate: state.today,
      driverId: sam.driver.id,
      truckId: truck.truck.id,
    },
  });
  let samBlocked = false;
  try {
    await samClient("/api/jobs/" + samJob.job.id, { method: "PATCH", body: { status: "en_route" } });
  } catch (err) {
    samBlocked = /pre-trip/i.test(err.data.error);
  }
  assert(samBlocked, "a driver added later is not exempt");
  await post(samClient, dvir(truck.truck.id, checklistNow, { odometer: 11 }));
  const dropped = await samClient("/api/jobs/" + samJob.job.id, {
    method: "PATCH",
    body: { status: "done", dumpsterNumber: "21-05", proof: { file: tinyPng, takenAt: new Date().toISOString(), lat: 39.74, lng: -104.99 } },
  });
  assert(dropped.effect.includes("on site"), dropped.effect);

  const size10 = await admin("/api/sizes", { method: "POST", body: { yards: 10, label: "10 yard" } });
  const can10 = await admin("/api/dumpsters", {
    method: "POST",
    body: { number: "10-01", sizeId: size10.size.id, status: "in_yard" },
  });
  assert(can10.dumpster.number === "10-01" && can10.dumpster.sizeYards === 10, "new size and can");
  await admin("/api/sizes/" + size10.size.id, { method: "PATCH", body: { active: false } });
  let retired = false;
  try {
    await admin("/api/dumpsters", { method: "POST", body: { number: "10-02", sizeId: size10.size.id, status: "in_yard" } });
  } catch (err) {
    retired = err.status === 400;
  }
  assert(retired, "retired size cannot be used");

  const photo = await admin("/api/attachments", {
    method: "POST",
    body: { kind: "photo", jobId: "job-highlands", caption: "Placement", photoLabel: "after", file: tinyPng },
  });
  const file = await fetch(base + "/api/files/" + photo.attachment.id, { headers: { Cookie: "sid=no" } });
  assert(file.status === 401, "files require auth");
  const authed = await admin("/api/files/" + photo.attachment.id);
  assert(authed, "admin can fetch");
  const ticket = await maria("/api/attachments", {
    method: "POST",
    body: {
      kind: "weight_ticket",
      jobId: "job-capitol",
      dumpTripId: "trip-capitol",
      file: tinyPng,
      ticketNumber: "T-42",
      facilityId: "fac-east",
      grossLb: 20000,
      tareLb: 8000,
      ticketFee: 88,
      caption: "Scale ticket",
    },
  });
  assert(ticket.attachment.netLb === 12000 && ticket.attachment.ticketFee === 88, "ticket math");
  assert(ticket.attachment.netTons === 6 && ticket.attachment.grossTons === 10, "tickets read back in tons");

  // ---- weights by the ton: entry in tons, stored as lb, old lb tickets still read right ----
  {
    const tonTicket = await maria("/api/attachments", { method: "POST", body: { kind: "weight_ticket", jobId: "job-capitol", file: tinyPng, ticketNumber: "T-TONS", grossTons: "15.78", tareTons: "12.33" } });
    assert(tonTicket.attachment.netTons === 3.45 && tonTicket.attachment.netLb === 6900, "tons entry: net = gross - tare, kept as 6900 lb: " + JSON.stringify(tonTicket.attachment));
    const rounded = await maria("/api/attachments", { method: "POST", body: { kind: "weight_ticket", jobId: "job-capitol", file: tinyPng, ticketNumber: "T-ROUND", grossTons: "14.20", tareTons: "5.10", netTons: "9.11" } });
    assert(rounded.attachment.netTons === 9.11, "a 0.01 ton rounding difference is accepted");
    const mismatch = await maria("/api/attachments", { method: "POST", body: { kind: "weight_ticket", jobId: "job-capitol", file: tinyPng, grossTons: "14.20", tareTons: "5.10", netTons: "7" } });
    assert(mismatch.attachment.netTons === 7, "net-only: a net that doesn't match gross - tare is saved as entered (no gross check)");
    await rejects(maria("/api/attachments", { method: "POST", body: { kind: "weight_ticket", jobId: "job-capitol", file: tinyPng, netTons: "6900" } }), /in tons/, "pounds typed into a tons box");
    const { parseTicketText } = await import("../shared/ticketParse.js");
    const lbOnly = parseTicketText("TICKET 1001\nGROSS 28,400 LB\nTARE 10200  NET 18200\nFEE 96.00");
    assert(lbOnly.grossTons === 14.2 && lbOnly.tareTons === 5.1 && lbOnly.netTons === 9.1 && lbOnly.weightSource === "lb", "OCR: pounds-only ticket converts ÷ 2000");
    const both = parseTicketText("Ticket # 55821\nGross Wt: 31,560 lb   15.79 TN\nTare Wt: 24,660 lb   12.33 TN\nNet Wt:   6,900 lb    3.46 TN");
    assert(both.netTons === 3.46 && both.grossTons === 15.79 && both.weightSource === "tons", "OCR: an explicit tons value wins over pounds");
    const tonsOnly = parseTicketText("TICKET 9981\nGROSS TONS 15.78\nTARE TONS 12.33\nNET TONS: 3.45\nAMOUNT $ 210.45");
    assert(tonsOnly.netTons === 3.45 && tonsOnly.netLb === 6900 && tonsOnly.ticketFee === 210.45, "OCR: tons-only ticket");
    const noUnit = parseTicketText("Ticket: A-77\nGross 31560\nTare 24660");
    assert(noUnit.netTons === 3.45, "OCR: unlabelled big numbers are pounds, net computed");
    assert(parseTicketText("Network status ok\nNet 6,900#").netTons === 3.45, "OCR: '#' means pounds and 'Network' is not a net weight");
  }

  // ---- drop off / swap / hourly completion from the driver's phone (the "won't complete" bug) ----
  {
    const st0 = await admin("/api/state");
    const size0 = st0.sizes.find((s) => s.active && s.yards === 20);
    const yard = st0.dumpsters.filter((d) => d.status === "in_yard" && !d.retired && d.sizeYards === 20);
    const mkJob = async (body) => (await admin("/api/jobs", { method: "POST", body: { customerName: "Complete Test Co", address: "9 Finish Ln, Puyallup, WA", sizeId: size0.id, scheduledDate: st0.today, driverId: "driver-maria", truckId: "truck-1", ...body } }));
    const proof5 = { file: "data:image/jpeg;base64," + Buffer.alloc(5_000_000, 7).toString("base64"), takenAt: new Date().toISOString(), lat: 47.19, lng: -122.29 };
    // drop off: can typed without the dash, a ~5 MB phone photo
    const [c1, c2, c3] = yard;
    const drop = (await mkJob({ jobType: "dropoff", dumpsterId: c1.id })).job;
    const dropDone = await maria(`/api/jobs/${drop.id}`, { method: "PATCH", body: { status: "done", dumpsterNumber: c1.number.replace(/-/g, ""), proof: proof5 } });
    assert(dropDone.job.status === "done" && dropDone.effect.includes(c1.number), "drop off completes with a 5 MB photo and the can typed without a dash: " + dropDone.effect);
    // swap: the full can goes back to the yard, the empty can is left on site
    const swapCreated = await mkJob({ jobType: "swap", dumpsterId: c1.id, emptyDumpsterId: c2.id, facilityId: st0.facilities.find((f) => f.active !== false)?.id });
    assert(swapCreated.job.emptyDumpsterId === c2.id, "the office's empty can is saved on a new swap");
    const swap = swapCreated.job;
    await rejects(maria(`/api/jobs/${swap.id}`, { method: "PATCH", body: { status: "done", dumpsterNumber: c1.number, proof: { ...proof5, file: tinyPng } } }), /empty can/i, "swap without the empty can");
    const swapDone = await maria(`/api/jobs/${swap.id}`, { method: "PATCH", body: { status: "done", dumpsterNumber: c1.number, emptyDumpsterNumber: c2.number, proof: { ...proof5, file: tinyPng } } });
    assert(swapDone.job.status === "done", "driver swap completes once both cans are confirmed");
    const st1 = await admin("/api/state");
    const byId = Object.fromEntries(st1.dumpsters.map((d) => [d.id, d]));
    assert(byId[c2.id].status === "on_site" && byId[c1.id].status !== "on_site", "swap leaves the empty can on site and brings the full one back");
    // hourly trucking: no can and no photo needed
    const hourly = (await mkJob({ jobType: "hourly" })).job;
    const hourlyDone = await maria(`/api/jobs/${hourly.id}`, { method: "PATCH", body: { status: "done" } });
    assert(hourlyDone.job.status === "done", "hourly job finishes without a can or photo");
    // a can already booked on another open load warns the office
    const b1 = (await mkJob({ jobType: "dropoff", dumpsterId: c3.id })).job;
    const b2 = await mkJob({ jobType: "dropoff", dumpsterId: c3.id });
    assert(/also on Complete Test Co/.test(b2.warning || ""), "double-booked can warns: " + b2.warning);
    await admin(`/api/jobs/${b1.id}`, { method: "DELETE", body: {} });
    await admin(`/api/jobs/${b2.job.id}`, { method: "DELETE", body: {} });
    // HEIC gets a clear message; a body over the limit gets a JSON 413, not an HTML page
    await rejects(maria("/api/attachments", { method: "POST", body: { kind: "photo", jobId: "job-capitol", file: "data:image/heic;base64,AAAA" } }), /HEIC/, "HEIC upload");
    const huge = await fetch(base + "/api/attachments", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "photo", file: "x".repeat(27_000_000) }) });
    const hugeBody = await huge.json();
    assert(huge.status === 413 && /too big/i.test(hugeBody.error), "oversized upload answers 413 with a readable message: " + huge.status + " " + JSON.stringify(hugeBody));
  }
  // ---- driver redesign v2: arrived, couldn't complete, offline replays, late tickets ----
  {
    const { stepFor, mainLabel, pickFocus, ticketMissing, nextAfter } = await import("../client/src/driverFlow.js");
    const st = await admin("/api/state");
    const size = st.sizes.find((s) => s.active && s.yards === 20);
    const fac = st.facilities.find((f) => f.active !== false)?.id;
    const free = st.dumpsters.filter((d) => d.status === "in_yard" && !d.retired && d.sizeYards === 20);
    assert(free.length >= 2, "two cans in the yard for the v2 checks");
    const mk = async (body) => (await admin("/api/jobs", { method: "POST", body: { customerName: "Flow Test Co", address: "3 Flow St, Puyallup, WA", sizeId: size.id, scheduledDate: st.today, driverId: "driver-maria", truckId: "truck-1", ...body } })).job;
    const photo = { file: tinyPng, takenAt: new Date().toISOString(), lat: 47.19, lng: -122.29 };

    // Arrived: a scheduled stop goes en route and gets a time
    const pick = await mk({ jobType: "pickup_return", dumpsterId: free[0].id, facilityId: fac });
    assert(stepFor(pick) === "start" && /Navigate & start/.test(mainLabel(pick, "start").title), "flow: a new stop starts with Navigate & start");
    const arrived = (await maria(`/api/jobs/${pick.id}`, { method: "PATCH", body: { arrived: true } })).job;
    assert(arrived.status === "en_route" && arrived.arrivedAt, "Arrived marks the stop en route with a time");
    assert(stepFor(arrived) === "photo" && stepFor(arrived, { proof: true }) === "confirm", "flow: after Arrived comes the photo, then confirm");
    const again = (await maria(`/api/jobs/${pick.id}`, { method: "PATCH", body: { arrived: true } })).job;
    assert(again.arrivedAt === arrived.arrivedAt, "a second Arrived keeps the first time");

    // Couldn't complete: flags the load, never cancels it
    await rejects(maria(`/api/jobs/${pick.id}/issue`, { method: "POST", body: { reason: "bogus" } }), /Pick why/, "unknown reason");
    await rejects(maria(`/api/jobs/${pick.id}/issue`, { method: "POST", body: { reason: "other" } }), /note/i, "Other without a note");
    const flagged = (await maria(`/api/jobs/${pick.id}/issue`, { method: "POST", body: { reason: "blocked_can", note: "Truck in the way", clientId: "issue-1", photo } })).job;
    assert(flagged.status === "en_route" && flagged.issue?.reason === "blocked_can" && flagged.issue.photoUrl, "couldn't complete flags the load with a photo and keeps it open");
    const replay = (await maria(`/api/jobs/${pick.id}/issue`, { method: "POST", body: { reason: "blocked_can", note: "Truck in the way", clientId: "issue-1", photo } })).job;
    assert(replay.issue.at === flagged.issue.at, "a replayed flag from the offline queue is a no-op");
    const notes = await admin("/api/notifications");
    const issueNotes = (notes.notifications || notes).filter((n) => n.kind === "job_issue" && n.jobId === pick.id);
    assert(issueNotes.length === 1 && /Can is blocked — Truck in the way/.test(issueNotes[0].detail), "the office gets one notification with the reason: " + JSON.stringify(issueNotes.map((n) => n.detail)));
    const issuePhotos = (await admin(`/api/attachments?jobId=${pick.id}`)).attachments.filter((a) => /Couldn't complete/.test(a.caption || ""));
    assert(issuePhotos.length === 1, "the flag photo is saved once");
    const otherJob = await mk({ jobType: "hourly" });
    await rejects(derek(`/api/jobs/${otherJob.id}/issue`, { method: "POST", body: { reason: "not_ready" } }), /someone else/, "a driver can't flag another driver's stop");
    await rejects(maria(`/api/jobs/${pick.id}/issue/clear`, { method: "POST", body: {} }), /./, "a driver can't clear a flag");
    const retried = (await admin(`/api/jobs/${pick.id}/issue/clear`, { method: "POST", body: { retry: true } })).job;
    assert(!retried.issue && retried.status === "scheduled" && !retried.arrivedAt, "office Retry clears the flag and resets the stop");
    await maria(`/api/jobs/${pick.id}/issue`, { method: "POST", body: { reason: "other", note: "Gate locked" } });

    // finishing clears the flag; a replayed finish does not add a second proof photo
    const doneBody = { status: "done", dumpsterNumber: free[0].number, facilityId: fac, proof: photo };
    const done = (await maria(`/api/jobs/${pick.id}`, { method: "PATCH", body: doneBody })).job;
    assert(done.status === "done" && !done.issue, "finishing the stop clears the flag");
    await maria(`/api/jobs/${pick.id}`, { method: "PATCH", body: doneBody });
    const proofs = (await admin(`/api/attachments?jobId=${pick.id}`)).attachments.filter((a) => a.kind === "photo" && !/Couldn't complete/.test(a.caption || ""));
    assert(proofs.length === 1, "a replayed finish keeps one proof photo: " + proofs.length);
    await rejects(maria(`/api/jobs/${pick.id}/issue`, { method: "POST", body: { reason: "not_ready" } }), /already finished/, "can't flag a finished stop");
    assert(ticketMissing(done, []) && !ticketMissing({ ...done, jobType: "dropoff" }, []), "flow: a pickup with no ticket shows ticket missing, a drop off never does");

    // ticket added later (offline queue replays it twice): saved once, fills the office's dump notification
    const t1 = await maria("/api/attachments", { method: "POST", body: { kind: "weight_ticket", jobId: pick.id, file: tinyPng, ticketNumber: "LATE-1", netTons: "2.5", clientId: "tkt-1" } });
    const t2 = await maria("/api/attachments", { method: "POST", body: { kind: "weight_ticket", jobId: pick.id, file: tinyPng, ticketNumber: "LATE-1", netTons: "2.5", clientId: "tkt-1" } });
    assert(t1.attachment.id === t2.attachment.id, "a replayed ticket upload is saved once");
    const tix = (await admin(`/api/attachments?jobId=${pick.id}`)).attachments.filter((a) => a.kind === "weight_ticket");
    assert(tix.length === 1 && !ticketMissing(done, tix), "ticket missing clears once the ticket is in");
    const dumpNote = ((await admin("/api/notifications")).notifications || []).find((n) => n.kind === "dump_completed" && n.jobId === pick.id);
    assert(dumpNote && dumpNote.ticketNumber === "LATE-1" && Math.abs(dumpNote.netTons - 2.5) < 0.01, "the late ticket fills the dump notification: " + JSON.stringify(dumpNote));

    // cancel still works and clears a flag
    const drop = await mk({ jobType: "dropoff", dumpsterId: free[1].id });
    await maria(`/api/jobs/${drop.id}/issue`, { method: "POST", body: { reason: "no_access" } });
    const cancelled = (await maria(`/api/jobs/${drop.id}/cancel`, { method: "POST", body: { reason: "Customer cancelled" } })).job;
    assert(cancelled.status === "cancelled" && !cancelled.issue, "cancel is still there and clears the flag");

    // pure flow helpers
    assert(mainLabel({ jobType: "dropoff", status: "en_route" }, "confirm", { full: "21-00" }).title === "Can 21-00 — tap to confirm", "flow: the preselected can is one tap");
    assert(mainLabel({ jobType: "dropoff", status: "en_route" }, "confirm", { full: "21-09", editing: true }).title === "Finish drop off", "flow: a different can turns the button into Finish drop off");
    assert(mainLabel({ jobType: "swap", status: "en_route" }, "confirm", { full: "21-08", empty: "21-07" }).title === "Finish site work" && /full can 21-08 picked up/.test(mainLabel({ jobType: "swap", status: "en_route" }, "confirm", { full: "21-08", empty: "21-07" }).sub) && /empty can 21-07 left/.test(mainLabel({ jobType: "swap", status: "en_route" }, "confirm", { full: "21-08", empty: "21-07" }).sub), "flow: swap confirm finishes site work and names the full can picked up and the empty can left");
    const day = [{ id: "a", status: "done", sortOrder: 1 }, { id: "b", status: "scheduled", sortOrder: 2 }, { id: "c", status: "en_route", sortOrder: 3 }];
    assert(pickFocus(day, null)?.id === "c" && pickFocus(day, "b")?.id === "b", "flow: an en-route stop is in focus unless the driver tapped another");
    assert(stepFor({ jobType: "hourly", status: "en_route", timerStatus: "running" }) === "hourly_running", "flow: hourly running step");
    void nextAfter;
    await admin(`/api/jobs/${otherJob.id}`, { method: "DELETE", body: {} });
  }
  const trip = await admin("/api/dump-trips", {
    method: "POST",
    body: { facilityId: "fac-north", dumpsterId: "dump-21-07", tonnage: 1.2, placeCan: true, notes: "Check" },
  });
  const moved = (await admin("/api/state")).dumpsters.find((d) => d.number === "21-07");
  assert(moved.status === "at_dump" && moved.facilityId === "fac-north", "dump trip places the can");
  assert(trip.trip.id, "trip id");

  const fresh = await admin("/api/state");
  const unit9 = fresh.pretrip.trucks.find((t) => t.truckName === "Unit 9");
  assert(unit9 && unit9.drivers.some((d) => d.status === "done"), "new truck shows on the board");
  const spare = fresh.dumpsters.find((d) => d.number === "21-13");
  assert(spare, "21-13 is in the seed fleet");
  const parked = await admin(`/api/dumpsters/${spare.id}/retired`, { method: "POST", body: { retired: true } });
  assert(parked.dumpster.retired && parked.dumpster.number === "21-13", "retire keeps the number");
  await admin(`/api/dumpsters/${spare.id}`, { method: "DELETE" });
  const gone = await admin("/api/state");
  assert(!gone.dumpsters.some((d) => d.number === "21-13"), "deleted can is gone");
  assert(gone.dumpsters.some((d) => d.number === "21-12"), "other cans stay");
  assert(!gone.overdue && Array.isArray(gone.availability) && gone.availability.length === 14, "lookahead is scheduled jobs only");
  assert(gone.reminders.some((item) => /oil change|inspection expired/.test(item.text)), "maintenance reminders");
  const backdated = new Date(Date.now() - 10 * 86400000).toISOString();
  const edited = await admin(`/api/dumpsters/dump-21-01`, { method: "PATCH", body: { droppedAt: backdated } });
  assert(edited.dumpster.daysOnSite === 10 && edited.dumpster.droppedAt, "admin can correct the drop time");
  const highlands = gone.jobs.find((job) => job.id === "job-highlands");
  const asked = await fetch(`${base}/api/public/jobs/${highlands.requestToken}/requests`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind: "swap", note: "Need it emptied" }),
  });
  const askedBody = await asked.json();
  assert(asked.ok, askedBody.error);
  await admin(`/api/requests/${askedBody.request.id}/approve`, { method: "POST" });
  const afterAsk = await admin("/api/state");
  assert(afterAsk.jobs.some((job) => job.jobType === "swap" && /Customer asked for a swap/.test(job.notes)), "approved request creates a job");
  const csv = [
    "Customer Contact List",
    "December 8, 2026",
    "",
    "Customer,Company,Main Phone,Main Email,Bill to,Ship to,Notes",
    "Peak Roofing,Peak Roofing,(303) 555-2222,ada@peak.test,\"10 Market St, Denver, CO\",\"400 E 11th Ave, Denver, CO\",Sample import",
    "Peak Roofing:Capitol Hill,,(303) 555-2222,,,\"400 E 11th Ave, Denver, CO\",Sub site",
    "Capitol Hill Remodel,,(303) 555-0174,office@hill.test,\"400 E 11th Ave, Denver, CO\",,Already seeded",
  ].join("\n");
  const imported = await admin("/api/customers/import/preview", { method: "POST", body: { file: Buffer.from(csv).toString("base64") } });
  assert(imported.rows.some((row) => row.name === "Peak Roofing" && row.sites.some((site) => site.address.includes("11th"))), "sub-customer becomes a site");
  const duplicate = imported.rows.find((row) => row.name === "Capitol Hill Remodel");
  assert(duplicate?.duplicateOf, "seeded customer flagged as a duplicate");
  const decisions = imported.rows.map((row) => ({ index: row.index, action: row.duplicateOf ? "merge" : "create", mergeId: row.duplicateOf }));
  const result = await admin("/api/customers/import", { method: "POST", body: { file: Buffer.from(csv).toString("base64"), mapping: imported.mapping, decisions } });
  assert(result.created >= 1 && result.merged >= 1, "import creates and merges");
  const people = await admin("/api/customers");
  const peak = people.customers.find((customer) => customer.name === "Peak Roofing");
  assert(peak && peak.sites.some((site) => site.address.includes("11th")), "imported parent and sub-customer site");
  const exported = await admin("/api/customers.csv");
  assert(exported.bytes > 40, "customer csv export");

  // ---------- go-live: QuickBooks import (Online and Desktop exports, .xlsx) ----------
  const qboRows = [
    ["Customer", "Phone Numbers", "Email", "Full Name", "Billing Address", "Shipping Address"],
    ["Rainier Concrete", "(253) 555-0100", "office@rainier.test", "Dana Lee", "PO Box 9, Puyallup, WA 98371", "88 River Rd, Puyallup, WA 98371"],
  ];
  const qboBook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(qboBook, XLSX.utils.aoa_to_sheet(qboRows), "Customers");
  const qboXlsx = XLSX.write(qboBook, { type: "buffer", bookType: "xlsx" }).toString("base64");
  const qboPreview = await admin("/api/customers/import/preview", { method: "POST", body: { file: qboXlsx } });
  const qboRow = qboPreview.rows.find((row) => row.name === "Rainier Concrete");
  assert(qboRow && qboRow.phone === "(253) 555-0100" && qboRow.email === "office@rainier.test", "QuickBooks Online xlsx maps name, phone and email");
  assert(qboRow.billingAddress.includes("Puyallup") && qboRow.sites.some((site) => site.address.includes("River Rd")), "QuickBooks Online xlsx maps billing and ship-to");
  const deskRows = [
    ["Customer Contact List"], ["December 9, 2026"], [],
    ["Customer", "Balance Total", "Company", "First Name", "Last Name", "Phone", "Alt. Phone", "Email", "Bill to 1", "Bill to 2", "Bill to 3", "Ship to 1", "Ship to 2", "Ship to 3"],
    ["Summit Framing", "0", "Summit Framing LLC", "Joe", "Ruiz", "(253) 555-0111", "(253) 555-0112", "joe@summit.test", "Summit Framing", "12 Meridian Ave", "Puyallup, WA 98371", "Summit Framing", "300 Shaw Rd", "Puyallup, WA 98372"],
  ];
  const deskBook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(deskBook, XLSX.utils.aoa_to_sheet(deskRows), "Sheet1");
  const deskXlsx = XLSX.write(deskBook, { type: "buffer", bookType: "xlsx" }).toString("base64");
  const deskPreview = await admin("/api/customers/import/preview", { method: "POST", body: { file: deskXlsx } });
  const deskRow = deskPreview.rows.find((row) => row.name === "Summit Framing");
  assert(deskRow && deskRow.mobile === "(253) 555-0112", "QuickBooks Desktop xlsx finds the header under title rows");
  assert(deskRow.billingAddress === "12 Meridian Ave, Puyallup, WA 98371", `Desktop bill-to lines join without repeating the name: ${deskRow?.billingAddress}`);
  assert(deskRow.sites.some((site) => site.address === "300 Shaw Rd, Puyallup, WA 98372"), "Desktop ship-to lines become a site");
  const deskDone = await admin("/api/customers/import", { method: "POST", body: { file: deskXlsx, mapping: deskPreview.mapping, decisions: deskPreview.rows.map((row) => ({ index: row.index, action: "create" })) } });
  assert(deskDone.created === 1, "Desktop xlsx imports");

  // QuickBooks CSV with split address columns, shared phones and duplicates
  const qbCsv = [
    "first_name,last_name,email,phone,customer_type,company_name,address_line1,city,state,zip_code,notes",
    ",,acct@acme.test,+12532602466,,Acme Framing,,Lakewood,WA,98499,",
    "duane,,d@k.test,+12067932394,,,,,,,",
    "Duane,Klinge,d@k.test,+12067932394,,,,,,,",
    "Igor,Dotsenko,i1@x.test,(425) 598-3187,,,,,,,",
    "Igor,Naumchik,i2@x.test,(425) 598-3187,,,4457 185th ave e,Lake Tapps,WA,98391,",
  ].join("\n");
  const qbPrev = await admin("/api/customers/import/preview", { method: "POST", body: { file: Buffer.from(qbCsv).toString("base64") } });
  const qbRes = await admin("/api/customers/import", { method: "POST", body: { file: Buffer.from(qbCsv).toString("base64"), mapping: qbPrev.mapping, decisions: qbPrev.rows.map((row) => ({ index: row.index, action: "create" })) } });
  assert(qbRes.created === 4 && qbRes.merged === 1, `csv import counts ${JSON.stringify(qbRes)}`);
  const qbPeople = (await admin("/api/customers")).customers;
  const acme = qbPeople.find((c) => c.name === "Acme Framing");
  assert(acme && acme.phone === "(253) 260-2466" && acme.billingAddress === "Lakewood, WA 98499", "company name, tidy phone and city/state/zip address");
  assert(qbPeople.find((c) => c.name === "Duane Klinge") && !qbPeople.find((c) => c.name === "duane"), "duplicate merged under the fuller name");
  assert(qbPeople.filter((c) => c.name.startsWith("Igor ")).length === 2, "different people sharing a phone stay separate");
  assert(qbPeople.find((c) => c.name === "Igor Naumchik").sites[0].address === "4457 185th ave e, Lake Tapps, WA 98391", "street address becomes a site");

  // ---------- go-live: monthly report ----------
  const sizesNow = (await admin("/api/state")).sizes;
  const size20b = sizesNow.find((x) => x.yards === 20);
  const reportJob = async (body) => (await admin("/api/jobs", { method: "POST", body: { customerName: "Report Test Co", address: "1 Report Way, Puyallup, WA", sizeId: size20b.id, scheduledDate: state.today, ...body } })).job;
  const dropReport = await reportJob({ jobType: "dropoff", dumpsterId: "dump-21-12" });
  await admin(`/api/jobs/${dropReport.id}`, { method: "PATCH", body: { status: "done" } });
  const rawDb = new DatabaseSync(path.join(dir, "haul.db"));
  const fiveAgo = new Date(Date.now() - 5 * 86400000).toISOString();
  rawDb.prepare("UPDATE dumpsters SET rental_started_at = ?, dropped_at = ? WHERE id = 'dump-21-12'").run(fiveAgo, fiveAgo);
  const pickReport = await reportJob({ jobType: "straight_pickup", dumpsterId: "dump-21-12", facilityId: "fac-east" });
  await admin(`/api/jobs/${pickReport.id}`, { method: "PATCH", body: { status: "done" } });
  assert(rawDb.prepare("SELECT pickup_days_on_site AS d FROM jobs WHERE id = ?").get(pickReport.id).d === 5, "pickup records days on site");
  const rep = (await admin("/api/reports/monthly")).report;
  const thisMonth = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit" }).format(new Date()).slice(0, 7);
  assert(rep.month === thisMonth, `report defaults to the current Pacific month (${rep.month} vs ${thisMonth})`);
  const afterState = await admin("/api/state");
  const monthOf = (iso) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit" }).format(new Date(iso)).slice(0, 7);
  const doneThisMonth = afterState.jobs.filter((job) => job.status === "done" && job.completedAt && monthOf(job.completedAt) === rep.month);
  assert(rep.totals.jobs === doneThisMonth.length && doneThisMonth.length >= 2, `report counts completed jobs (${rep.totals.jobs} vs ${doneThisMonth.length})`);
  assert(rep.customers.reduce((sum, c) => sum + c.jobs, 0) === rep.totals.jobs, "customer rows add up to the job total");
  const reportCustomer = rep.customers.find((c) => c.name === "Report Test Co");
  assert(reportCustomer && reportCustomer.jobs === 2 && reportCustomer.types.dropoff === 1 && reportCustomer.types.straight_pickup === 1, "jobs by customer and type");
  assert(rep.customers[0].jobs >= rep.customers[rep.customers.length - 1].jobs, "customers sorted by most jobs");
  assert(rep.totals.cansWithDays >= 1 && rep.totals.avgDaysOnSite >= 0, "average days on site is reported");
  const east = rep.facilities.find((f) => f.name.includes("East"));
  assert(east && east.tickets >= 1 && east.fees >= 88 && east.tons >= 6 && east.dumps >= 1, "facility tons, fees and tickets");
  assert(Math.abs(rep.facilities.reduce((sum, f) => sum + f.tons, 0) - rep.totals.tons) < 0.02, "facility tons add up");
  assert(rep.totals.ticketFees === Math.round(rep.facilities.reduce((sum, f) => sum + f.fees, 0) * 100) / 100, "fees add up");
  const prevMonth = (await admin("/api/reports/monthly?month=2020-01")).report;
  assert(prevMonth.totals.jobs === 0 && prevMonth.facilities.length === 0, "an empty month is empty");
  let badMonth = 0;
  try { await admin("/api/reports/monthly?month=banana"); } catch (err) { badMonth = err.status; }
  assert(badMonth === 400, "bad month rejected");
  let driverReport = 0;
  try { await maria("/api/reports/monthly"); } catch (err) { driverReport = err.status; }
  assert(driverReport === 403, "drivers cannot open reports");

  // ---------- go-live: backup ----------
  const rawFetch = (pathname, headers = {}) => fetch(base + pathname, { headers });
  assert((await rawFetch("/api/admin/backup")).status === 401, "backup needs a login");
  assert((await rawFetch("/api/admin/backup", { Authorization: "Bearer nope" })).status === 401, "wrong backup token rejected");
  let driverBackup = 0;
  try { await maria("/api/admin/backup"); } catch (err) { driverBackup = err.status; }
  assert(driverBackup === 403, "drivers cannot download a backup");
  const tokenRes = await rawFetch("/api/admin/backup", { Authorization: "Bearer selfcheck-backup-token-1234" });
  assert(tokenRes.status === 200 && /gzip/.test(tokenRes.headers.get("content-type")), "backup token downloads a gzip");
  assert(/attachment; filename="haul-backup-\d{4}-\d{2}-\d{2}-\d{4}\.tar\.gz"/.test(tokenRes.headers.get("content-disposition")), "backup filename");
  const archive = Buffer.from(await tokenRes.arrayBuffer());
  const restoreDir = fs.mkdtempSync(path.join(os.tmpdir(), "haul-restore-"));
  fs.writeFileSync(path.join(restoreDir, "b.tar.gz"), archive);
  const untar = spawnSync("tar", ["-xzf", "b.tar.gz"], { cwd: restoreDir, encoding: "utf8" });
  assert(untar.status === 0, `backup extracts: ${untar.stderr}`);
  const restored = new DatabaseSync(path.join(restoreDir, "haul.db"), { readOnly: true });
  assert(restored.prepare("PRAGMA integrity_check").get().integrity_check === "ok", "backup database is intact");
  const liveJobs = rawDb.prepare("SELECT COUNT(*) AS n FROM jobs").get().n;
  assert(restored.prepare("SELECT COUNT(*) AS n FROM jobs").get().n === liveJobs, "backup has every job");
  assert(!fs.existsSync(path.join(restoreDir, "haul.db-wal")), "backup is a single consistent file");
  assert(fs.existsSync(path.join(restoreDir, "uploads")) && fs.readdirSync(path.join(restoreDir, "uploads")).length > 0, "backup includes uploads");
  restored.close();
  // Restore into a clean folder with the CLI and confirm the data round-trips.
  const restoreTarget = fs.mkdtempSync(path.join(os.tmpdir(), "haul-restore-target-"));
  fs.writeFileSync(path.join(restoreTarget, "haul.db"), "stale");
  const cli = spawnSync(process.execPath, ["scripts/restore-backup.mjs", path.join(restoreDir, "b.tar.gz"), `--data-dir=${restoreTarget}`], { cwd: root, encoding: "utf8" });
  assert(cli.status === 0, `restore script: ${cli.stderr}${cli.stdout}`);
  const roundTrip = new DatabaseSync(path.join(restoreTarget, "haul.db"), { readOnly: true });
  assert(roundTrip.prepare("SELECT COUNT(*) AS n FROM jobs").get().n === rawDb.prepare("SELECT COUNT(*) AS n FROM jobs").get().n, "restore round-trips the jobs");
  roundTrip.close();
  assert(fs.readdirSync(restoreTarget).some((name) => name.startsWith("pre-restore-")), "restore keeps the previous data aside");
  const bad = spawnSync(process.execPath, ["scripts/restore-backup.mjs", path.join(restoreDir, "haul.db"), `--data-dir=${restoreTarget}`], { cwd: root, encoding: "utf8" });
  assert(bad.status !== 0, "restore refuses a file that is not a backup");
  const sessionRes = await (async () => {
    const login = await fetch(base + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "admin", password: "dispatch" }) });
    const cookie = login.headers.getSetCookie()[0].split(";")[0];
    return fetch(base + "/api/admin/backup", { headers: { Cookie: cookie } });
  })();
  assert(sessionRes.status === 200 && (await sessionRes.arrayBuffer()).byteLength > 1000, "admin session downloads a backup");
  rawDb.close();
  // ---------- go-live: authenticated restore upload ----------
  const upload = (pathname, headers, body, port0 = port) => fetch(`http://127.0.0.1:${port0}${pathname}`, { method: "POST", headers, body });
  const tokenHdr = { Authorization: "Bearer selfcheck-backup-token-1234", "Content-Type": "application/gzip" };
  assert((await upload("/api/admin/restore", { "Content-Type": "application/gzip" }, archive)).status === 401, "restore needs a login");
  assert((await upload("/api/admin/restore", { Authorization: "Bearer nope", "Content-Type": "application/gzip" }, archive)).status === 401, "restore rejects a wrong token");
  let driverRestore = 0;
  try { await maria("/api/admin/restore", { method: "POST" }); } catch (err) { driverRestore = err.status; }
  assert(driverRestore === 403, "drivers cannot restore");
  assert((await upload("/api/admin/restore", tokenHdr, Buffer.from("this is not a backup"))).status === 400, "garbage upload refused");
  assert((await upload("/api/admin/restore", tokenHdr, Buffer.alloc(2 * 1024 * 1024, 1))).status === 413, "oversize upload refused");
  assert((await upload("/api/admin/restore", tokenHdr, Buffer.alloc(0))).status === 400, "empty upload refused");
  const rs_evil = fs.mkdtempSync(path.join(os.tmpdir(), "haul-rs_evil-"));
  fs.copyFileSync(path.join(restoreDir, "haul.db"), path.join(rs_evil, "haul.db"));
  fs.symlinkSync("/etc/passwd", path.join(rs_evil, "uploads-link"));
  spawnSync("tar", ["-czf", path.join(rs_evil, "rs_evil.tar.gz"), "-C", rs_evil, "haul.db", "uploads-link"]);
  assert((await upload("/api/admin/restore", tokenHdr, fs.readFileSync(path.join(rs_evil, "rs_evil.tar.gz")))).status === 400, "archive with a link or stray file refused");
  const rs_traversal = fs.mkdtempSync(path.join(os.tmpdir(), "haul-trav-"));
  fs.mkdirSync(path.join(rs_traversal, "x"));
  fs.copyFileSync(path.join(restoreDir, "haul.db"), path.join(rs_traversal, "haul.db"));
  spawnSync("tar", ["-czf", path.join(rs_traversal, "t.tar.gz"), "-C", rs_traversal, "--transform=s,^haul.db,../haul.db,", "haul.db"]);
  assert((await upload("/api/admin/restore", tokenHdr, fs.readFileSync(path.join(rs_traversal, "t.tar.gz")))).status === 400, "archive with .. paths refused");
  assert(!fs.existsSync(path.join(dir, "restore-pending.tar.gz")), "a refused upload leaves nothing pending");

  // Full cycle on a separate production-mode server: upload, it restarts itself, the next start applies it.
  const rs_prodDir = fs.mkdtempSync(path.join(os.tmpdir(), "haul-prod-"));
  const rs_prodEnv = { ...process.env, DATA_DIR: rs_prodDir, PORT: "0", GEOCODE_DISABLED: "1", ADMIN_PASSWORD: "Render-Test-Pass-42", BACKUP_TOKEN: "selfcheck-backup-token-1234" };
  delete rs_prodEnv.NODE_ENV;
  const rs_boot = (env) => new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ["server/start.js"], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let started = false;
    const exited = new Promise((done) => proc.on("exit", (code) => { done(code); if (!started) reject(new Error(`prod server exited ${code}: ${out}`)); }));
    const timer = setTimeout(() => { proc.kill(); reject(new Error("prod server did not start: " + out)); }, 20000);
    const onData = (buf) => { out += buf; const m = out.match(/LISTENING (\d+)/); if (m && !started) { started = true; clearTimeout(timer); resolve({ proc, exited, port: m[1], log: () => out }); } };
    proc.stdout.on("data", onData);
    proc.stderr.on("data", (b) => { out += b; });
  });
  const rs_first = await rs_boot(rs_prodEnv);
  const rs_firstBefore = rs_first.exited;
  const rs_upRes = await upload("/api/admin/restore", tokenHdr, archive, rs_first.port);
  const rs_upBody = await rs_upRes.json();
  assert(rs_upRes.status === 202 && rs_upBody.found.jobs === liveJobs, `valid restore accepted ${JSON.stringify(rs_upBody)}`);
  assert((await rs_firstBefore) === 0, "the app restarts itself after accepting a restore");
  assert(fs.existsSync(path.join(rs_prodDir, "restore-pending.tar.gz")), "restore is parked until the next start");
  const rs_second = await rs_boot(rs_prodEnv);
  assert(/RESTORED uploaded backup/.test(rs_second.log()), "next start applies the restore");
  assert(!fs.existsSync(path.join(rs_prodDir, "restore-pending.tar.gz")), "pending file consumed");
  assert(fs.readdirSync(rs_prodDir).some((n) => n.startsWith("pre-restore-")), "old data kept aside");
  const rs_login = (pw, port0) => fetch(`http://127.0.0.1:${port0}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "admin", password: pw }) });
  assert((await rs_login("dispatch", rs_second.port)).status === 401, "the restored database's old admin password does not survive");
  const rs_newLogin = await rs_login("Render-Test-Pass-42", rs_second.port);
  assert(rs_newLogin.status === 200, "ADMIN_PASSWORD becomes the admin password after a restore");
  rs_second.proc.kill();
  await rs_second.exited;
  const rs_prodDb = new DatabaseSync(path.join(rs_prodDir, "haul.db"), { readOnly: true });
  assert(rs_prodDb.prepare("SELECT COUNT(*) AS n FROM jobs").get().n === liveJobs, "restored jobs are present");
  assert(rs_prodDb.prepare("SELECT COUNT(*) AS n FROM sessions").get().n <= 1, "restored sign-in sessions were ended");
  rs_prodDb.close();

  // With BACKUP_TOKEN unset, a bearer header must not open the endpoint.
  const noTokenDir = fs.mkdtempSync(path.join(os.tmpdir(), "haul-notoken-"));
  const env2 = { ...process.env, DATA_DIR: noTokenDir, PORT: "0", GEOCODE_DISABLED: "1", NODE_ENV: "test" };
  delete env2.BACKUP_TOKEN;
  const child2 = spawn(process.execPath, ["server/index.js"], { cwd: root, env: env2, stdio: ["ignore", "pipe", "pipe"] });
  const port2 = await new Promise((resolve, reject) => {
    let out = "";
    const timer = setTimeout(() => reject(new Error("second server did not start")), 15000);
    child2.stdout.on("data", (buf) => { out += buf; const m = out.match(/LISTENING (\d+)/); if (m) { clearTimeout(timer); resolve(m[1]); } });
  });
  const open = await fetch(`http://127.0.0.1:${port2}/api/admin/backup`, { headers: { Authorization: "Bearer " } });
  const emptyBearer = await fetch(`http://127.0.0.1:${port2}/api/admin/backup`, { headers: { Authorization: "Bearer selfcheck-backup-token-1234" } });
  child2.kill();
  assert(open.status === 401 && emptyBearer.status === 401, "bearer auth is off when BACKUP_TOKEN is unset");
  assert((await rawFetch("/api/health")).status === 200, "health check");

  // ---------- cancel / delete loads ----------
  {
    const rawDb = new DatabaseSync(path.join(dir, "haul.db"));
    const st = await admin("/api/state");
    const size = st.sizes.find((x) => x.active);
    const cans = st.dumpsters.filter((c) => !c.retired && c.sizeId === size.id && c.status === "in_yard");
    const mk = async (extra = {}) => (await admin("/api/jobs", { method: "POST", body: { customerName: "Cancel Test Co", address: "5 Cancel Rd, Puyallup, WA", jobType: "dropoff", sizeId: size.id, scheduledDate: st.today, ...extra } })).job;
    const j1 = await mk({ dumpsterId: cans[0].id });
    const lookBefore = (await admin("/api/state")).availability[0].sizes.find((x) => x.sizeId === size.id).free;
    const c1 = await admin(`/api/jobs/${j1.id}/cancel`, { method: "POST", body: { reason: "Customer called it off" } });
    assert(c1.job.status === "cancelled" && c1.job.cancelReason === "Customer called it off" && c1.job.cancelledAt, "cancel marks the load canceled and keeps the reason");
    assert(!c1.job.dumpsterId && c1.released.includes(cans[0].number), "cancel releases the suggested can");
    const lookAfter = (await admin("/api/state")).availability[0].sizes.find((x) => x.sizeId === size.id).free;
    assert(lookAfter === lookBefore + 1, "canceled load leaves the look-ahead");
    const again = await admin(`/api/jobs/${j1.id}/cancel`, { method: "POST", body: {} });
    assert(again.job.status === "cancelled", "cancel is idempotent (offline replay)");
    const r1 = await admin(`/api/jobs/${j1.id}/restore`, { method: "POST", body: {} });
    assert(r1.job.status === "scheduled" && r1.job.dumpsterId === cans[0].id && !r1.job.cancelledAt, "undo restores status and the released can");

    // Finished load: cans are not moved, a warning is returned.
    const j2 = await mk({ dumpsterId: cans[1].id });
    await admin(`/api/jobs/${j2.id}`, { method: "PATCH", body: { status: "done" } });
    const canBefore = (await admin("/api/state")).dumpsters.find((c) => c.id === cans[1].id).status;
    const c2 = await admin(`/api/jobs/${j2.id}/cancel`, { method: "POST", body: {} });
    const canAfter = (await admin("/api/state")).dumpsters.find((c) => c.id === cans[1].id).status;
    assert(c2.job.status === "cancelled" && /already finished/.test(c2.warning || "") && canBefore === canAfter && c2.job.dumpsterId === cans[1].id, "canceling a finished load warns and does not move cans");
    const r2 = await admin(`/api/jobs/${j2.id}/restore`, { method: "POST", body: {} });
    assert(r2.job.status === "done", "undo of a finished load returns it to done");

    // Driver rules
    let dstat = 0;
    try { await maria(`/api/jobs/${j1.id}/cancel`, { method: "POST", body: {} }); } catch (err) { dstat = err.status; }
    assert(dstat === 403, "driver cannot cancel someone else's stop");
    dstat = 0;
    try { await maria(`/api/jobs/${j1.id}`, { method: "DELETE" }); } catch (err) { dstat = err.status; }
    assert(dstat === 403, "driver cannot delete a load");
    dstat = 0;
    try { await maria(`/api/jobs/${j1.id}/restore`, { method: "POST", body: {} }); } catch (err) { dstat = err.status; }
    assert(dstat === 403, "driver cannot undo a cancel");
    assert((await fetch(base + `/api/jobs/${j1.id}/cancel`, { method: "POST" })).status === 401, "cancel needs a login");

    // Report excludes canceled loads
    const month = st.today.slice(0, 7);
    const repBefore = (await admin(`/api/reports/monthly?month=${month}`)).report.totals.jobs;
    const j3 = await mk({ dumpsterId: cans[2] ? cans[2].id : null });
    await admin(`/api/jobs/${j3.id}`, { method: "PATCH", body: { status: "done" } });
    const repDone = (await admin(`/api/reports/monthly?month=${month}`)).report.totals.jobs;
    assert(repDone === repBefore + 1, "finished load counts in the report");
    await admin(`/api/jobs/${j3.id}/cancel`, { method: "POST", body: {} });
    assert((await admin(`/api/reports/monthly?month=${month}`)).report.totals.jobs === repBefore, "canceled load is left out of report totals");

    // Delete
    const j4 = await mk();
    const del = await admin(`/api/jobs/${j4.id}`, { method: "DELETE" });
    assert(del.deleted === true, "office deletes a plain load");
    let gone = 0;
    try { await admin(`/api/jobs/${j4.id}`); } catch (err) { gone = err.status; }
    assert(gone === 404, "deleted load is gone");
    assert((await admin(`/api/jobs/${j4.id}`, { method: "DELETE" })).alreadyGone === true, "delete replay is harmless");

    const j5 = await mk();
    await admin("/api/attachments", { method: "POST", body: { kind: "weight_ticket", jobId: j5.id, file: tinyPng, ticketNumber: "T-77" } });
    const info = await admin(`/api/jobs/${j5.id}/delete-info`);
    assert(info.records.tickets === 1, "delete-info counts tickets");
    let blocked = null;
    try { await admin(`/api/jobs/${j5.id}`, { method: "DELETE", body: {} }); } catch (err) { blocked = err; }
    assert(blocked && blocked.status === 409 && blocked.data.needsConfirm, "delete with a ticket needs a second confirm");
    assert((await admin(`/api/jobs/${j5.id}`)).job.id === j5.id, "blocked delete keeps the load");
    const forced = await admin(`/api/jobs/${j5.id}`, { method: "DELETE", body: { confirmRecords: true } });
    assert(forced.deleted && forced.keptRecords.tickets === 1, "confirmed delete removes the load");
    assert(rawDb.prepare("SELECT COUNT(*) AS n FROM attachments WHERE ticket_number = 'T-77' AND job_id IS NULL").get().n === 1, "the ticket itself is kept, unlinked");
  }

  // ---------- job sites + PO # ----------
  {
    const rawDb = new DatabaseSync(path.join(dir, "haul.db"));
    const st = await admin("/api/state");
    const size = st.sizes.find((x) => x.active && x.yards === 20);
    const yardCans = st.dumpsters.filter((c) => !c.retired && c.sizeId === size.id && c.status === "in_yard");
    const getCust = async (id) => (await admin("/api/customers")).customers.find((c) => c.id === id);
    const cust = (await admin("/api/customers", { method: "POST", body: { name: "Smith Builders", phone: "253-555-0101" } })).customer;
    assert(cust.sites.length === 0, "a customer can start with no site");
    // two sites at once, one created with a client id (so an offline create can be replayed safely)
    const clientId = randomUUID();
    const s1 = (await admin(`/api/customers/${cust.id}/sites`, { method: "POST", body: { id: clientId, label: "Smith Remodel – 123 Main", address: "123 Main St, Puyallup, WA", poNumber: "PO-1001", contactName: "Sam", contactPhone: "253-555-0111", notes: "Gate code 55" } })).site;
    assert(s1.id === clientId && s1.poNumber === "PO-1001" && s1.status === "active" && s1.contactName === "Sam", "site is created with its PO, contact and status");
    const replay = await admin(`/api/customers/${cust.id}/sites`, { method: "POST", body: { id: clientId, label: "Smith Remodel – 123 Main", address: "123 Main St, Puyallup, WA", poNumber: "PO-1001" } });
    assert(replay.site.id === s1.id && rawDb.prepare("SELECT COUNT(*) AS n FROM customer_sites WHERE customer_id = ?").get(cust.id).n === 1, "replaying a queued site create does not duplicate it");
    const s2 = (await admin(`/api/customers/${cust.id}/sites`, { method: "POST", body: { label: "Smith Spec House – 9 Oak", address: "9 Oak Ave, Sumner, WA", poNumber: "7788" } })).site;
    await rejects(admin(`/api/customers/${cust.id}/sites`, { method: "POST", body: { label: "No address" } }), /address/i, "a site needs an address");
    assert((await admin(`/api/customers/${cust.id}/sites`, { method: "POST", body: { id: "bad id!", label: "Odd", address: "1 A St, Tacoma, WA" } })).site.id !== "bad id!", "an unsafe client id is replaced");
    assert((await getCust(cust.id)).sites.length === 3, "site list shows every site");
    assert((await maria(`/api/customers/${cust.id}/sites`, { method: "POST", body: { label: "x", address: "1 A St" } }).then(() => false, (e) => e.status)) === 403, "drivers cannot add sites");

    // booking: PO fills from the site, site address is the default
    const j1 = (await admin("/api/jobs", { method: "POST", body: { customerName: cust.name, customerId: cust.id, siteId: s1.id, jobType: "dropoff", sizeId: size.id, scheduledDate: st.today, dumpsterId: yardCans[0].id } })).job;
    assert(j1.siteId === s1.id && j1.poNumber === "PO-1001" && j1.address === s1.address && j1.siteLabel === s1.label, "job takes the site's address, label and PO");
    // per-job override
    const j2 = (await admin("/api/jobs", { method: "POST", body: { customerName: cust.name, customerId: cust.id, siteId: s1.id, poNumber: "OVR-5", jobType: "dropoff", sizeId: size.id, scheduledDate: st.today } })).job;
    assert(j2.poNumber === "OVR-5", "a load can override the site's PO");
    const j3 = (await admin("/api/jobs", { method: "POST", body: { customerName: cust.name, customerId: cust.id, siteId: s2.id, jobType: "dropoff", sizeId: size.id, scheduledDate: st.today } })).job;
    assert(j3.poNumber === "7788" && j3.siteLabel.includes("Oak"), "second site on the same customer keeps its own PO");
    // mismatches and closed sites are refused
    const other = (await admin("/api/customers", { method: "POST", body: { name: "Other Co", sites: [{ label: "Yard", address: "1 Other Rd, Tacoma, WA" }] } })).customer;
    await rejects(admin("/api/jobs", { method: "POST", body: { customerName: "Other Co", customerId: other.id, siteId: s1.id, jobType: "dropoff", sizeId: size.id, scheduledDate: st.today } }), /site/i, "site of another customer is refused");
    await rejects(admin("/api/jobs", { method: "POST", body: { customerName: cust.name, siteId: "nope-nope", jobType: "dropoff", sizeId: size.id, scheduledDate: st.today } }), /site/i, "unknown site is refused");

    // PO is a snapshot: editing the site PO leaves loads alone unless asked
    const upd = await admin(`/api/sites/${s1.id}`, { method: "PATCH", body: { poNumber: "PO-2002" } });
    assert(upd.site.poNumber === "PO-2002", "site PO is editable");
    assert((await admin(`/api/jobs/${j1.id}`)).job.poNumber === "PO-1001", "existing load keeps the PO it was booked with");
    const open = await admin(`/api/sites/${s1.id}/open-loads`);
    assert(open.count >= 1, "open-loads counts loads that could take a new PO");
    await admin(`/api/jobs/${j1.id}`, { method: "PATCH", body: { status: "done" } });
    const apply = await admin(`/api/sites/${s1.id}`, { method: "PATCH", body: { poNumber: "PO-3003", applyToOpenLoads: true } });
    assert((await admin(`/api/jobs/${j1.id}`)).job.poNumber === "PO-1001", "finished load keeps its PO even when open loads are updated");
    assert((await admin(`/api/jobs/${j2.id}`)).job.poNumber === "OVR-5", "a per-load override is not overwritten");
    const j4 = (await admin("/api/jobs", { method: "POST", body: { customerName: cust.name, customerId: cust.id, siteId: s1.id, jobType: "pickup_return", sizeId: size.id, scheduledDate: st.today } })).job;
    assert(j4.poNumber === "PO-3003", "new load takes the current site PO");
    await admin(`/api/sites/${s1.id}`, { method: "PATCH", body: { poNumber: "PO-4004", applyToOpenLoads: true } });
    assert((await admin(`/api/jobs/${j4.id}`)).job.poNumber === "PO-4004", "open load follows the site PO when asked");
    // editing the load
    const e1 = (await admin(`/api/jobs/${j4.id}`, { method: "PATCH", body: { poNumber: "MANUAL" } })).job;
    assert(e1.poNumber === "MANUAL" && e1.siteId === s1.id, "PO can be edited on the load");
    const e2 = (await admin(`/api/jobs/${j4.id}`, { method: "PATCH", body: { siteId: s2.id } })).job;
    assert(e2.siteId === s2.id && e2.poNumber === "7788" && e2.address === s2.address, "moving a load to another site takes that site's address and PO");
    const e3 = (await admin(`/api/jobs/${j4.id}`, { method: "PATCH", body: { notes: "call first" } })).job;
    assert(e3.poNumber === "7788" && e3.siteLabel === s2.label, "unrelated edits keep PO and site");

    // close / reopen
    await admin(`/api/sites/${s2.id}`, { method: "PATCH", body: { status: "closed" } });
    const closedList = (await getCust(cust.id)).sites;
    assert(closedList[closedList.length - 1].id === s2.id && closedList.at(-1).status === "closed", "closed site sorts last and stays in the list");
    await rejects(admin("/api/jobs", { method: "POST", body: { customerName: cust.name, customerId: cust.id, siteId: s2.id, jobType: "dropoff", sizeId: size.id, scheduledDate: st.today } }), /closed/i, "closed site cannot take a new load");
    const stillThere = (await admin(`/api/jobs/${j3.id}`)).job;
    assert(stillThere.siteId === s2.id && stillThere.siteStatus === "closed" && stillThere.poNumber === "7788", "history on a closed site is kept");
    await admin(`/api/customers/${cust.id}`, { method: "PATCH", body: { notes: "saved without touching sites" } });
    assert((await getCust(cust.id)).sites.length === 3, "saving a customer keeps its sites");
    await admin(`/api/sites/${s2.id}`, { method: "PATCH", body: { status: "active" } });
    assert((await admin(`/api/jobs`, { method: "POST", body: { customerName: cust.name, customerId: cust.id, siteId: s2.id, jobType: "dropoff", sizeId: size.id, scheduledDate: st.today } })).job.siteId === s2.id, "reopened site can be booked");
    // customer save with sites list keeps ids; a used site left off is closed, not deleted
    const kept = (await admin(`/api/customers/${cust.id}`, { method: "PATCH", body: { sites: [(await getCust(cust.id)).sites.find((x) => x.id === s1.id)] } })).customer.sites;
    assert(kept.find((x) => x.id === s1.id) && kept.find((x) => x.id === s2.id)?.status === "closed", "a site with loads that is dropped from a list is closed, not deleted");
    await admin(`/api/sites/${s2.id}`, { method: "PATCH", body: { status: "active" } });

    // ticket search by PO and by site name
    const ticketJob = (await admin("/api/jobs", { method: "POST", body: { customerName: cust.name, customerId: cust.id, siteId: s1.id, poNumber: "PO-TICKET-9", jobType: "dropoff", sizeId: size.id, scheduledDate: st.today } })).job;
    await admin("/api/attachments", { method: "POST", body: { kind: "weight_ticket", jobId: ticketJob.id, file: tinyPng, ticketNumber: "SITE-T-1", netLb: 4000 } });
    const byPo = (await admin("/api/tickets/search?q=ticket-9")).results;
    assert(byPo.length === 1 && byPo[0].poNumber === "PO-TICKET-9" && byPo[0].siteLabel === s1.label, "ticket search finds a ticket by PO #");
    const bySite = (await admin("/api/tickets/search?q=" + encodeURIComponent("Remodel"))).results;
    assert(bySite.some((r) => r.ticketNumber === "SITE-T-1"), "ticket search finds a ticket by site name");
    assert((await admin("/api/tickets/search?q=SITE-T-1")).results.length === 1, "ticket number search still works");
    assert((await admin("/api/tickets/search?q=%25")).results.length === 0, "search wildcards are not special");
    const att = (await admin(`/api/jobs/${ticketJob.id}`)).job;
    assert(att.poNumber === "PO-TICKET-9", "job detail shows the PO");

    // can on site -> customer page groups by site
    const can = yardCans[2];
    const dropJob = (await admin("/api/jobs", { method: "POST", body: { customerName: cust.name, customerId: cust.id, siteId: s2.id, jobType: "dropoff", sizeId: size.id, scheduledDate: st.today, dumpsterId: can.id } })).job;
    await admin(`/api/jobs/${dropJob.id}`, { method: "PATCH", body: { status: "done" } });
    const placed = (await admin("/api/state")).dumpsters.find((c) => c.id === can.id);
    assert(placed.status === "on_site" && placed.siteId === s2.id, "a dropped can is tied to its job site");
    const hist = await admin(`/api/customers/${cust.id}/history`);
    const hs = hist.summary.sites.find((x) => x.id === s2.id);
    assert(hs && hs.poNumber === "7788" && hs.cans.length === 1 && hs.cans[0].number === can.number && hs.cans[0].daysOnSite >= 0, "history groups the can under its site with days on site");
    assert(hist.summary.sites.find((x) => x.id === s1.id).cans.length === 1, "each can is listed under its own site only");
    assert(hist.summary.sites.reduce((n, x) => n + x.jobs, 0) + hist.summary.unassigned.jobs === hist.summary.jobs, "every load is counted under exactly one site");
    const hjob = hist.jobs.find((x) => x.id === ticketJob.id);
    assert(hjob.attachments[0].poNumber === "PO-TICKET-9" && hjob.attachments[0].siteLabel === s1.label, "weight tickets carry the PO and site");
    // pickup returns the can to the yard and clears its site
    const pick = (await admin("/api/jobs", { method: "POST", body: { customerName: cust.name, customerId: cust.id, siteId: s2.id, jobType: "straight_pickup", sizeId: size.id, scheduledDate: st.today, dumpsterId: can.id, facilityId: st.facilities[0].id } })).job;
    await admin(`/api/jobs/${pick.id}`, { method: "PATCH", body: { status: "done" } });
    { const after = (await admin("/api/state")).dumpsters.find((c) => c.id === can.id); assert(after.siteId == null, "a picked-up can no longer belongs to a site: " + JSON.stringify({ s: after.status, site: after.siteId })); }

    // monthly report: customer -> site -> PO
    await admin(`/api/jobs/${ticketJob.id}`, { method: "PATCH", body: { status: "done", dumpsterId: yardCans[1].id } });
    const rep = (await admin(`/api/reports/monthly?month=${st.today.slice(0, 7)}`)).report;
    const rc = rep.customers.find((c) => c.name === cust.name);
    assert(rc && rc.sites.length >= 2 && rc.sites.every((x) => "poNumber" in x && "label" in x && "jobs" in x && "tons" in x), "report breaks a customer down by site and PO");
    assert(rc.sites.reduce((n, x) => n + x.jobs, 0) === rc.jobs, "site rows add up to the customer's jobs");
    const tk = rc.sites.find((x) => x.poNumber === "PO-TICKET-9");
    assert(tk && tk.tons === 2 && tk.label === s1.label, "tons land on the site and PO of the load");

    // public customer request link: optional PO
    const link = (await admin("/api/jobs/" + ticketJob.id)).job;
    assert(link.requestToken, "job has a request link");
    const pub = (await (await fetch(`${base}/api/public/jobs/${link.requestToken}`)).json()).job;
    assert(pub.poNumber === "PO-TICKET-9" && pub.siteLabel === s1.label, "customer link shows the site and PO");
    const made = await fetch(`${base}/api/public/jobs/${link.requestToken}/requests`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "early_pickup", note: "done early", poNumber: "REQ-PO-1" }) });
    assert(made.status === 201, "request with a PO is accepted");
    const reqs = (await admin("/api/state")).requests;
    const mine = reqs.find((r) => r.poNumber === "REQ-PO-1");
    assert(mine && mine.siteLabel === s1.label, "the request shows its PO and site to the office");
    const approved = await admin(`/api/requests/${mine.id}/approve`, { method: "POST" });
    const created = rawDb.prepare("SELECT site_id FROM jobs WHERE po_number = 'REQ-PO-1' AND id != ?").get(ticketJob.id);
    assert(created && created.site_id === s1.id, "an approved request creates a load on the same site with the requested PO");

    // driver route carries the PO and site
    const bare = await admin("/api/customers", { method: "POST", body: { name: "No Site Co" } });
    const plain = (await admin("/api/jobs", { method: "POST", body: { customerName: "No Site Co", address: "77 Plain Rd, Tacoma, WA", jobType: "dropoff", sizeId: size.id, scheduledDate: st.today } })).job;
    assert(plain.siteId === null && plain.poNumber === "" && plain.address === "77 Plain Rd, Tacoma, WA", "loads without a site still work as before");
    assert(typeof bare.customer.id === "string", "customer without a site is fine");
    // csv export keeps working
    assert((await fetch(base + "/api/customers.csv", { headers: { Cookie: "" } })).status === 401, "customer csv still needs login");
    rawDb.close();
  }

  // ---------- migration of an existing (pre-sites) database ----------
  {
    const legacy = fs.mkdtempSync(path.join(os.tmpdir(), "haul-legacy-"));
    const boot = (dataDir) => spawnSync(process.execPath, ["--no-warnings", "--input-type=module", "-e", 'await import("./server/db.js"); process.exit(0)'], { cwd: root, env: { ...process.env, DATA_DIR: dataDir, NODE_ENV: "test", GEOCODE_DISABLED: "1" }, encoding: "utf8" });
    { const first = boot(legacy); assert(first.status === 0, "fresh db boots: " + first.stderr); }
    const ldb = new DatabaseSync(path.join(legacy, "haul.db"));
    const now = new Date().toISOString();
    const size = ldb.prepare("SELECT id FROM sizes LIMIT 1").get();
    ldb.prepare("INSERT INTO customers (id, name, created_at, updated_at) VALUES ('c-old-1', 'Legacy Roofing', ?, ?), ('c-old-2', 'Legacy Paving', ?, ?)").run(now, now, now, now);
    const addSite = ldb.prepare("INSERT INTO customer_sites (id, customer_id, label, address, notes) VALUES (?, ?, ?, ?, ?)");
    addSite.run("site-old-1", "c-old-1", "Main job", "500 Pine St., Puyallup, WA", "");
    addSite.run("site-old-2", "c-old-1", "Second job", "12 Elm Ave, Tacoma, WA", "gate");
    addSite.run("site-old-3", "c-old-2", "Paving yard", "9 Cedar Rd, Sumner, WA", "");
    const addJob = ldb.prepare("INSERT INTO jobs (id, customer_name, customer_id, address, job_type, size_id, scheduled_date, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'dropoff', ?, '2026-01-05', ?, ?, ?)");
    addJob.run("job-old-1", "Legacy Roofing", "c-old-1", "500 pine st puyallup wa", size.id, "done", now, now); // same place, different punctuation
    addJob.run("job-old-2", "Legacy Roofing", null, "12 Elm Ave, Tacoma, WA", size.id, "scheduled", now, now); // no customer id: matched by exact name
    addJob.run("job-old-3", "Legacy Roofing", "c-old-1", "77 Somewhere Else, WA", size.id, "done", now, now); // not a saved site: stays as typed
    addJob.run("job-old-4", "Legacy Paving", "c-old-2", "12 Elm Ave, Tacoma, WA", size.id, "done", now, now); // another customer's site address: not linked
    ldb.prepare("DELETE FROM settings WHERE key = 'sites_po_backfill_v1'").run(); // make the next boot run the backfill again
    ldb.close();
    const run = spawnSync(process.execPath, ["scripts/check-migration.mjs", legacy, "--downgrade"], { cwd: root, encoding: "utf8" });
    assert(run.status === 0 && /MIGRATION OK/.test(run.stdout), "migration check passes on a legacy database: " + run.stdout + run.stderr);
    // and on the real thing, for real: the copy is migrated in place so we can look at the rows
    assert(boot(legacy).status === 0, "legacy db boots with the new code");
    const mdb = new DatabaseSync(path.join(legacy, "haul.db"));
    const rows = Object.fromEntries(mdb.prepare("SELECT id, site_id, site_label, address, po_number FROM jobs").all().map((r) => [r.id, r]));
    assert(rows["job-old-1"].site_id === "site-old-1" && rows["job-old-1"].address === "500 pine st puyallup wa" && rows["job-old-1"].site_label === "Main job", "punctuation-only differences link; the job keeps its own address");
    assert(rows["job-old-2"].site_id === "site-old-2", "a load with no customer id links by exact customer name");
    assert(rows["job-old-3"].site_id === null && rows["job-old-4"].site_id === null, "addresses that are not that customer's site are left alone");
    assert(rows["job-old-1"].po_number === "", "existing loads start with no PO");
    assert(mdb.prepare("SELECT COUNT(*) AS n FROM customer_sites WHERE id LIKE 'site-old-%' AND status = 'active' AND po_number = ''").get().n === 3, "existing sites become active with no PO");
    mdb.close();
    fs.rmSync(legacy, { recursive: true, force: true });
  }

  // ---- driver day picker: the driver's route for another day ----
  {
    const { addDays } = await import("../server/util.js");
    const st = await admin("/api/state");
    const tomorrow = addDays(st.today, 1);
    const yesterday = addDays(st.today, -1);
    const size = st.sizes.find((s) => s.active && s.yards === 20);
    const mk = async (body) => (await admin("/api/jobs", { method: "POST", body: { customerName: "Day Picker Co", address: "5 Day Rd, Puyallup, WA", sizeId: size.id, driverId: "driver-maria", truckId: "truck-1", jobType: "hourly", ...body } })).job;
    const tJob = await mk({ scheduledDate: tomorrow, customerName: "Tomorrow Day Co" });
    const yJob = await mk({ scheduledDate: yesterday, customerName: "Yesterday Day Co" });
    const todayRoute = await maria("/api/my/route");
    const tRoute = await maria(`/api/my/route?date=${tomorrow}`);
    const yRoute = await maria(`/api/my/route?date=${yesterday}`);
    assert(tRoute.date === tomorrow && tRoute.today === st.today, "driver route accepts a date and still reports today");
    assert(tRoute.jobs.some((j) => j.id === tJob.id) && !tRoute.jobs.some((j) => j.id === yJob.id), "tomorrow's route lists tomorrow's stops only");
    assert(yRoute.jobs.some((j) => j.id === yJob.id) && !yRoute.jobs.some((j) => j.id === tJob.id), "yesterday's route lists yesterday's stops only");
    assert(!todayRoute.jobs.some((j) => j.id === tJob.id || j.id === yJob.id), "today's route leaves out other days");
    assert(tRoute.jobs.every((j) => j.scheduledDate === tomorrow) && yRoute.jobs.every((j) => j.scheduledDate === yesterday), "every stop on a picked day is scheduled that day");
    assert(JSON.stringify(tRoute.pretripLock) === JSON.stringify(todayRoute.pretripLock), "the pre-trip lock is today's on another day");
    const truckToday = todayRoute.pretrip.trucks.find((t) => t.truckId === "truck-1")?.status;
    assert(tRoute.pretrip.trucks.find((t) => t.truckId === "truck-1")?.status === truckToday && truckToday === "done", "pre-trip status on another day is today's");
    assert(!tRoute.pretripLock.locked, "maria is unlocked today");
    const done = await maria(`/api/jobs/${yJob.id}`, { method: "PATCH", body: { status: "done" } });
    assert(done.job.status === "done", "a driver who did today's DVIR can finish a stop scheduled on another day");
    await rejects(maria("/api/my/route?date=2026-13-40"), /day|date/i, "a bad date is refused");
  }

  // ---- net tons only: lbs toggle, OCR unit detection, no gross needed ----
  {
    const { netLbFromEntry, netFromOcr } = await import("../client/src/tons.js");
    assert(netLbFromEntry("6900", "lb") === 6900 && netLbFromEntry("3.45", "ton") === 6900, "lbs and tons entry both give 6900 lb");
    assert(netLbFromEntry("8,740", "lb") === 8740 && netLbFromEntry("", "ton") === null && Number.isNaN(netLbFromEntry("abc", "lb")), "commas ok; blank is null; text is invalid");
    const lbTicket = await maria("/api/attachments", { method: "POST", body: { kind: "weight_ticket", jobId: "job-capitol", file: tinyPng, ticketNumber: "T-LBS", netLb: 8740 } });
    assert(lbTicket.attachment.netLb === 8740 && lbTicket.attachment.netTons === 4.37, "net entered in lbs is kept as lb and read back as 4.37 tons: " + JSON.stringify({ lb: lbTicket.attachment.netLb, t: lbTicket.attachment.netTons }));
    const netOnly = await maria("/api/attachments", { method: "POST", body: { kind: "weight_ticket", jobId: "job-capitol", file: tinyPng, ticketNumber: "T-NET", netTons: "2.5" } });
    assert(netOnly.attachment.netTons === 2.5 && netOnly.attachment.grossLb == null && netOnly.attachment.tareLb == null, "a ticket with only net saves, no gross/tare needed");
    const { parseTicketText } = await import("../shared/ticketParse.js");
    const cases = [
      ["TICKET 1\nNET 6,900 LBS", "lb", 6900, 3.45],
      ["NET 4.37 TONS", "ton", 4.37, 4.37],
      ["NET 8740", "lb", 8740, 4.37],
      ["NET 3.45", "ton", 3.45, 3.45],
      ["GROSS 28,400 LB\nTARE 19,660 LB", "lb", 8740, 4.37],
      ["GROSS TONS 15.78\nTARE TONS 12.33", "ton", 3.45, 3.45],
      ["Gross Wt: 31,560 lb   15.79 TN\nTare Wt: 24,660 lb   12.33 TN\nNet Wt: 6,900 lb   3.46 TN", "ton", 3.46, 3.46],
    ];
    for (const [text, unit, entry, tons] of cases) {
      const r = parseTicketText(text);
      assert(r.netUnit === unit && r.netEntry === entry && Math.abs(r.netTons - tons) < 1e-6, `OCR unit: ${JSON.stringify(text)} -> ${unit} ${entry} (${tons} tons), got ${r.netUnit} ${r.netEntry} ${r.netTons}`);
      const form = netFromOcr(r);
      assert(form.netUnit === unit && Number(form.netValue) === entry, "OCR fills the net box in the ticket's unit: " + JSON.stringify(form));
    }
  }

  // ---- reports: Day / Month / YTD / Custom range, Pacific day boundaries ----
  {
    const raw = new DatabaseSync(path.join(dir, "haul.db"));
    const period = async (q) => (await admin(`/api/reports/period?${q}`)).report;
    // Month view of the period report matches the existing monthly report exactly.
    for (const m of ["", `?month=${thisMonth}`, "?month=2020-01"]) {
      const monthly = (await admin(`/api/reports/monthly${m}`)).report;
      const pm = await period(`period=month${m ? `&month=${m.slice(7)}` : ""}`);
      assert(pm.selection.month === monthly.month, "period month selects the same month");
      for (const k of ["label", "totals", "facilities", "customers", "typeOrder"]) {
        assert(JSON.stringify(pm[k]) === JSON.stringify(monthly[k]), `period month matches monthly report: ${k} ${m}`);
      }
    }
    assert((await period("")).period === "month", "period report defaults to Month");

    // Fixed history in 2024 (PST in winter, PDT in summer), written straight to the test DB.
    const mkJob = (id, type, status, completedAt, customer = "Period Test Co") => raw.prepare(
      "INSERT INTO jobs (id, customer_name, address, job_type, scheduled_date, status, completed_at, created_at, updated_at) VALUES (?, ?, '1 Test Rd', ?, ?, ?, ?, ?, ?)",
    ).run(id, customer, type, completedAt.slice(0, 10), status, completedAt, completedAt, completedAt);
    const mkTicket = (id, jobId, netLb, createdAt) => raw.prepare(
      "INSERT INTO attachments (id, kind, job_id, net_lb, filename, mime, byte_size, created_at) VALUES (?, 'weight_ticket', ?, ?, 'x.png', 'image/png', 1, ?)",
    ).run(id, jobId, netLb, createdAt);
    mkJob("pt-a", "dropoff", "done", "2024-01-16T07:59:59.000Z");          // Jan 15, 11:59:59 PM PT
    mkJob("pt-b", "swap", "done", "2024-01-16T08:00:00.000Z");             // Jan 16, 12:00:00 AM PT
    mkJob("pt-c", "straight_pickup", "done", "2024-07-01T06:59:59.000Z");  // Jun 30, 11:59:59 PM PDT
    mkJob("pt-d", "hourly", "done", "2024-07-01T07:00:00.000Z");           // Jul 1, 12:00:00 AM PDT
    mkJob("pt-x", "pickup_return", "cancelled", "2024-01-16T20:00:00.000Z");
    mkJob("pt-prev", "dropoff", "done", "2023-06-10T19:00:00.000Z");
    mkTicket("pt-t1", "pt-a", 2000, "2024-01-16T07:59:59.000Z");  // 1.00 ton on Jan 15 PT
    mkTicket("pt-t2", "pt-b", 4000, "2024-01-16T08:00:00.000Z");  // 2.00 tons on Jan 16 PT
    mkTicket("pt-t3", "pt-c", 6000, "2024-07-01T06:59:59.000Z");  // 3.00 tons on Jun 30 PT
    mkTicket("pt-t4", "pt-x", 9000, "2024-01-16T20:00:00.000Z");  // canceled load: never counted
    mkTicket("pt-t5", "pt-prev", 1000, "2023-06-10T19:00:00.000Z"); // 0.50 ton in 2023

    const jan15 = await period("period=day&date=2024-01-15");
    assert(jan15.totals.jobs === 1 && jan15.totals.tons === 1 && jan15.byType.dropoff === 1, "day: 11:59:59 PM PT stays on that Pacific day (winter): " + JSON.stringify(jan15.totals));
    assert(jan15.label === "Monday, January 15, 2024" && jan15.start === "2024-01-15" && jan15.end === "2024-01-15", "day label and bounds");
    assert(jan15.nav.prev === "2024-01-14" && jan15.nav.next === "2024-01-16", "day arrows move one day");
    const jan16 = await period("period=day&date=2024-01-16");
    assert(jan16.totals.jobs === 1 && jan16.totals.tons === 2 && jan16.byType.swap === 1, "day: 12:00 AM PT starts the next Pacific day; canceled load left out: " + JSON.stringify(jan16.totals));
    assert(jan16.compare.label === "the day before" && jan16.compare.tons === 1 && jan16.compare.tonsPct === 100, "day compares with the day before: " + JSON.stringify(jan16.compare));
    assert(jan16.chart.buckets.length === 7 && jan16.chart.buckets[6].key === "2024-01-16" && jan16.chart.buckets[6].selected && jan16.chart.buckets[5].tons === 1, "day chart shows the 7 days ending on that day");
    const jun30 = await period("period=day&date=2024-06-30");
    const jul1 = await period("period=day&date=2024-07-01");
    assert(jun30.totals.jobs === 1 && jun30.totals.tons === 3 && jul1.totals.jobs === 1 && jul1.totals.tons === 0, "day edges hold in summer time (PDT): " + JSON.stringify([jun30.totals.tons, jul1.totals.tons]));

    const jan = await period("period=month&month=2024-01");
    assert(jan.totals.jobs === 2 && jan.totals.tons === 3 && jan.start === "2024-01-01" && jan.end === "2024-01-31", "month totals: " + JSON.stringify(jan.totals));
    assert(jan.compare.tonsPct === null || typeof jan.compare.tonsPct === "number", "month comparison present");

    const ytdPast = await period("period=ytd&year=2024");
    assert(ytdPast.start === "2024-01-01" && ytdPast.end === "2024-12-31" && ytdPast.totals.jobs === 4 && ytdPast.totals.tons === 6, "YTD of an earlier year is the full year: " + JSON.stringify([ytdPast.end, ytdPast.totals]));
    assert(ytdPast.chart.unit === "month" && ytdPast.chart.buckets.length === 12 && ytdPast.chart.buckets[0].tons === 3 && ytdPast.chart.buckets[5].tons === 3, "YTD chart is by month");
    assert(ytdPast.compare.label === "the same time in 2023" && ytdPast.compare.tons === 0.5 && ytdPast.compare.tonsPct === 1100, "YTD compares with the same time last year: " + JSON.stringify(ytdPast.compare));
    assert(ytdPast.avgTonsPerLoad === 2, "average tons per load: " + ytdPast.avgTonsPerLoad);
    const ytdNow = await period("period=ytd");
    const ptToday = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    assert(ytdNow.start === `${ptToday.slice(0, 4)}-01-01` && ytdNow.end === ptToday && ytdNow.through === ptToday, "YTD this year runs Jan 1 to today (Pacific): " + JSON.stringify([ytdNow.start, ytdNow.end]));
    const ytdNext = await period(`period=ytd&year=${Number(ptToday.slice(0, 4)) + 1}`);
    assert(ytdNext.totals.jobs === 0 && ytdNext.totals.tons === 0, "YTD of a future year is empty");

    const range = await period("period=custom&from=2024-01-15&to=2024-06-30");
    assert(range.totals.jobs === 3 && range.totals.tons === 6 && range.label === "Jan 15 – Jun 30, 2024", "custom range is inclusive of both days: " + JSON.stringify([range.label, range.totals]));
    assert(range.chart.unit === "month", "a long custom range charts by month");
    const shortRange = await period("period=custom&from=2024-01-15&to=2024-01-16");
    assert(shortRange.totals.jobs === 2 && shortRange.chart.unit === "day" && shortRange.chart.buckets.length === 2, "a short custom range charts by day");
    assert(shortRange.nav.prev.from === "2024-01-13" && shortRange.nav.prev.to === "2024-01-14" && shortRange.nav.next.from === "2024-01-17" && shortRange.nav.next.to === "2024-01-18", "custom arrows move by the length of the range");
    assert(shortRange.compare.label === "the 2 days before", "custom compares with the same number of days before");
    const cross = await period("period=custom&from=2023-12-31&to=2024-01-16");
    assert(cross.totals.jobs === 2 && cross.label === "Dec 31, 2023 – Jan 16, 2024", "custom range across a year boundary: " + cross.label);

    assert(Array.isArray(jan16.cansOut.cans) && jan16.cansOut.count === jan16.cansOut.cans.length, "cans out right now is listed");
    for (const [q, why] of [["period=day&date=2024-02-30", "bad day"], ["period=day&date=banana", "bad day text"], ["period=ytd&year=20x4", "bad year"], ["period=custom&from=2024-02-02&to=2024-02-01", "end before start"], ["period=custom&from=2024-02-02&to=nope", "bad end day"]]) {
      let st = 0;
      try { await period(q); } catch (err) { st = err.status; }
      assert(st === 400, `period report rejects ${why}`);
    }
    let driverPeriod = 0;
    try { await maria("/api/reports/period?period=day"); } catch (err) { driverPeriod = err.status; }
    assert(driverPeriod === 403, "drivers cannot open period reports");
    raw.close();
  }

  console.log("selfcheck ok");
} catch (err) {
  console.error(err);
  console.error(logs);
  process.exitCode = 1;
} finally {
  child.kill("SIGTERM");
  setTimeout(() => process.exit(process.exitCode || 0), 200);
}
