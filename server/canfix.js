// Driver corrects a wrongly assigned dumpster ("Wrong dumpster? Change").
import { randomUUID } from "node:crypto";
import { db } from "./db.js";
import { httpError, nowIso, companyToday, companyDate, daysBetween, normAddress } from "./util.js";
import { recordDumpsterStatus } from "./cantrack.js";

const PICKUPS = new Set(["swap", "pickup_return", "straight_pickup"]);

function canRow(id) {
  return id ? db.prepare("SELECT * FROM dumpsters WHERE id = ?").get(id) : null;
}
function numberOf(id) {
  return canRow(id)?.number || "";
}
function defaultYardRow() {
  return db.prepare("SELECT * FROM yards WHERE is_default = 1 LIMIT 1").get() || db.prepare("SELECT * FROM yards WHERE active = 1 ORDER BY sort_order LIMIT 1").get();
}
const STATE_COLS = ["status", "customer_name", "customer_id", "address", "lat", "lng", "facility_id", "yard_id", "location_since", "dropped_at", "rental_started_at", "site_id"];
function snapshotState(can) {
  return JSON.stringify(Object.fromEntries(STATE_COLS.map((k) => [k, can[k] ?? null])));
}
function restoreState(canId, state) {
  const s = JSON.parse(state);
  db.prepare(`UPDATE dumpsters SET ${STATE_COLS.map((k) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`)
    .run(...STATE_COLS.map((k) => s[k] ?? null), nowIso(), canId);
  recordDumpsterStatus(canId, "canfix");
}

// Called right before a stop's completion moves its cans.
export function snapshotBeforeEffect(jobId, fields) {
  if (fields.jobType === "hourly") return;
  const stamp = nowIso();
  for (const [slot, id] of [["main", fields.dumpsterId], ["empty", fields.jobType === "swap" ? fields.emptyDumpsterId : null]]) {
    const can = canRow(id);
    if (!can) continue;
    db.prepare("INSERT INTO job_can_snapshots (job_id, dumpster_id, slot, state, taken_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(job_id, dumpster_id) DO UPDATE SET state = excluded.state, slot = excluded.slot, taken_at = excluded.taken_at")
      .run(jobId, id, slot, snapshotState(can), stamp);
  }
}
// A stop moved back from done forgets its snapshots.
export function clearSnapshots(jobId) {
  db.prepare("DELETE FROM job_can_snapshots WHERE job_id = ?").run(jobId);
}

function sameSite(can, job) {
  if (can.status !== "on_site") return false;
  if (job.site_id && can.site_id) return can.site_id === job.site_id;
  if (job.customer_id && can.customer_id && can.customer_id === job.customer_id) return true;
  return normAddress(can.address || "") === normAddress(job.address || "")
    || (!!can.customer_name && can.customer_name.trim().toLowerCase() === String(job.customer_name || "").trim().toLowerCase());
}

// Put a can back in the yard (used when its earlier state isn't recorded).
function sendToYard(canId) {
  const y = defaultYardRow();
  db.prepare(`UPDATE dumpsters SET status='in_yard', yard_id=?, customer_name='', customer_id=NULL, address=?, lat=?, lng=?, facility_id=NULL,
    location_since=?, dropped_at=NULL, rental_started_at=NULL, site_id=NULL, updated_at=? WHERE id=?`)
    .run(y?.id || null, y?.address || "", y?.lat ?? null, y?.lng ?? null, companyToday(), nowIso(), canId);
  recordDumpsterStatus(canId, "canfix");
}

function placeAtJob(canId, job, stamp, keepStart) {
  const existing = canRow(canId);
  const started = keepStart ? (existing?.rental_started_at || existing?.dropped_at || stamp) : stamp;
  db.prepare(`UPDATE dumpsters SET status='on_site', yard_id=NULL, customer_name=?, address=?, lat=?, lng=?, facility_id=NULL,
    location_since=?, dropped_at=?, rental_started_at=?, updated_at=?, site_id=?, customer_id=COALESCE(?, customer_id) WHERE id=?`)
    .run(job.customer_name, job.address, job.lat, job.lng, companyDate(stamp), stamp, started, nowIso(), job.site_id || null, job.customer_id || null, canId);
  recordDumpsterStatus(canId, "canfix");
}

function yardForJob(job) {
  const id = job.return_yard_id || (job.truck_id ? db.prepare("SELECT yard_id FROM trucks WHERE id = ?").get(job.truck_id)?.yard_id : null);
  return (id && db.prepare("SELECT * FROM yards WHERE id = ?").get(id)) || defaultYardRow();
}
function sendToReturnYard(canId, job) {
  const y = yardForJob(job);
  db.prepare(`UPDATE dumpsters SET status='in_yard', yard_id=?, customer_name='', customer_id=NULL, address=?, lat=?, lng=?, facility_id=NULL,
    location_since=?, dropped_at=NULL, rental_started_at=NULL, site_id=NULL, updated_at=? WHERE id=?`)
    .run(y?.id || null, y?.address || "", y?.lat ?? null, y?.lng ?? null, companyToday(), nowIso(), canId);
  recordDumpsterStatus(canId, "canfix");
}

// Another finished stop used this can after this one: don't undo that later move.
function movedLater(canId, job) {
  const since = job.completed_at || job.updated_at;
  return !!db.prepare(`SELECT id FROM jobs WHERE id != ? AND status = 'done' AND effect_applied = 1
    AND (dumpster_id = ? OR empty_dumpster_id = ?) AND completed_at > ? LIMIT 1`).get(job.id, canId, canId, since);
}

export function listCanChanges(jobId) {
  return db.prepare("SELECT * FROM job_can_changes WHERE job_id = ? ORDER BY changed_at").all(jobId).map((r) => ({
    id: r.id, slot: r.slot, oldNumber: r.old_number, newNumber: r.new_number, by: r.changed_by_name, role: r.changed_by_role,
    at: r.changed_at, jobStatus: r.job_status, effectsMoved: !!r.effects_moved, note: r.note,
  }));
}

export function correctCan(jobId, input, user) {
  const job = db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId);
  if (!job) throw httpError(404, "That stop no longer exists.");
  if (user.role === "driver" && job.driver_id !== user.driverId) throw httpError(403, "That stop is on someone else's route.");
  if (job.status === "cancelled") throw httpError(409, "This stop was canceled.");
  if (job.job_type === "hourly") throw httpError(400, "Hourly stops don't have a dumpster.");
  const clientId = input.clientId ? String(input.clientId).slice(0, 80) : null;
  if (clientId) {
    const prior = db.prepare("SELECT id FROM job_can_changes WHERE client_id = ? AND job_id = ?").get(clientId, jobId);
    if (prior) return { ok: true, replayed: true, changes: listCanChanges(jobId) };
  }
  const slot = input.slot === "empty" ? "empty" : "main";
  if (slot === "empty" && job.job_type !== "swap") throw httpError(400, "Only a swap has an empty can.");
  const raw = String(input.dumpsterNumber || "").trim();
  const next = input.dumpsterId
    ? canRow(String(input.dumpsterId))
    : db.prepare("SELECT * FROM dumpsters WHERE lower(replace(number, '-', '')) = lower(replace(?, '-', '')) AND retired = 0").get(raw);
  if (!next) throw httpError(400, raw ? `No can numbered ${raw}.` : "Pick the right can.");
  if (next.retired) throw httpError(400, `Can ${next.number} is retired.`);
  const oldId = slot === "empty" ? job.empty_dumpster_id : job.dumpster_id;
  if (oldId === next.id) throw httpError(400, `Can ${next.number} is already the can on this stop.`);
  const otherId = slot === "empty" ? job.dumpster_id : job.empty_dumpster_id;
  if (otherId && otherId === next.id) throw httpError(400, "The empty can has to be a different number than the full one.");
  // Size: drops and pickups keep the booked size unless the driver confirms a different size.
  if (job.size_id && next.size_id !== job.size_id && !input.allowOtherSize) {
    const label = db.prepare("SELECT label FROM sizes WHERE id = ?").get(next.size_id)?.label || "different size";
    const err = httpError(409, `Can ${next.number} is a ${label}, not the size booked for this stop. Change it anyway?`);
    err.extra = { needsSizeConfirm: true };
    throw err;
  }
  const done = job.status === "done" && !!job.effect_applied;
  const notes = [];
  let moved = 0;
  db.exec("BEGIN");
  try {
    if (done) {
      const stamp = job.completed_at || nowIso();
      const old = canRow(oldId);
      // 1. Put the wrong can back where it was before this stop was completed.
      if (old) {
        if (movedLater(old.id, job)) {
          notes.push(`Can ${old.number} was moved by a later finished stop, so its location was left as it is. Check it on the Dumpsters page.`);
        } else {
          const snap = db.prepare("SELECT state FROM job_can_snapshots WHERE job_id = ? AND dumpster_id = ?").get(jobId, old.id);
          if (snap) {
            restoreState(old.id, snap.state);
            moved = 1;
          } else if (job.job_type === "dropoff" || (job.job_type === "swap" && slot === "empty")) {
            // This stop put it on site. If it is still there, send it back to the yard.
            if (sameSite(old, job)) { sendToYard(old.id); moved = 1; notes.push(`Where can ${old.number} was before this stop wasn't recorded, so it was put back in the yard.`); }
            else notes.push(`Can ${old.number} isn't on site here any more, so its location was left as it is.`);
          } else if (job.job_type === "pickup_return") {
            if (sameSite(old, job)) notes.push(`Can ${old.number} is still on site here.`);
            else notes.push(`Where can ${old.number} was before this pickup wasn't recorded. If it should be back on site, use Update location.`);
          } else {
            // straight pickup or swap full can: it went back to the yard. Put it back on site if it's still in the yard.
            if (old.status === "in_yard") {
              placeAtJob(old.id, job, stamp, true);
              db.prepare("UPDATE dumpsters SET dropped_at = NULL, rental_started_at = NULL WHERE id = ?").run(old.id);
              moved = 1;
              notes.push(`Where can ${old.number} was before this pickup wasn't recorded, so it was put back on site here.`);
            } else notes.push(`Can ${old.number} isn't in the yard, so its location was left as it is.`);
          }
        }
      }
      // 2. Apply this stop's effect to the right can, dated when the stop was completed.
      const before = canRow(next.id);
      db.prepare("INSERT INTO job_can_snapshots (job_id, dumpster_id, slot, state, taken_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(job_id, dumpster_id) DO NOTHING")
        .run(jobId, next.id, slot, snapshotState(before), nowIso());
      if (slot === "empty") placeAtJob(next.id, job, stamp, false);
      else if (job.job_type === "dropoff") placeAtJob(next.id, job, stamp, false);
      else if (job.job_type === "pickup_return") placeAtJob(next.id, job, stamp, true);
      else sendToReturnYard(next.id, job);
      if (PICKUPS.has(job.job_type) && slot === "main") {
        const start = before?.rental_started_at || before?.dropped_at;
        db.prepare("UPDATE jobs SET pickup_days_on_site = ? WHERE id = ?").run(start ? Math.max(0, daysBetween(companyDate(start), companyDate(stamp))) : null, jobId);
      }
      // Tickets, photos and dump trips recorded against the wrong can on this stop follow the right can.
      if (oldId) {
        db.prepare("UPDATE attachments SET dumpster_id = ? WHERE job_id = ? AND dumpster_id = ?").run(next.id, jobId, oldId);
        db.prepare("UPDATE dump_trips SET dumpster_id = ? WHERE job_id = ? AND dumpster_id = ?").run(next.id, jobId, oldId);
      }
      moved = 1;
    }
    db.prepare(`UPDATE jobs SET ${slot === "empty" ? "empty_dumpster_id" : "dumpster_id"} = ?, updated_at = ? WHERE id = ?`).run(next.id, nowIso(), jobId);
    db.prepare(`INSERT INTO job_can_changes (id, job_id, slot, old_dumpster_id, new_dumpster_id, old_number, new_number, changed_by_id, changed_by_name, changed_by_role, job_status, effects_moved, note, client_id, changed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(randomUUID(), jobId, slot, oldId || null, next.id, numberOf(oldId) || "(none)", next.number, user.id || null, user.name || "", user.role || "", job.status, moved, notes.join(" "), clientId, nowIso());
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return { ok: true, oldNumber: numberOf(oldId), newNumber: next.number, warning: notes.join(" ") || null, changes: listCanChanges(jobId) };
}

// Log a can change the driver made while finishing the stop (typed a different can at "Confirm can").
export function logCompletionCanChange(jobId, slot, oldId, newId, user, jobStatus) {
  if (!oldId || !newId || oldId === newId) return;
  db.prepare(`INSERT INTO job_can_changes (id, job_id, slot, old_dumpster_id, new_dumpster_id, old_number, new_number, changed_by_id, changed_by_name, changed_by_role, job_status, effects_moved, note, changed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'Changed while finishing the stop.', ?)`)
    .run(randomUUID(), jobId, slot, oldId, newId, numberOf(oldId), numberOf(newId), user.id || null, user.name || "", user.role || "", jobStatus, nowIso());
}
