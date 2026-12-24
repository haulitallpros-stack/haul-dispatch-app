// The driver app walks one stop at a time through a few steps. This file decides which step a stop is on,
// what the one big button says, and which stop comes next. No React here, so the self-check can test it.

export const TICKET_TYPES = new Set(["swap", "pickup_return", "straight_pickup"]);
export const NEEDS_DUMP_SITE = TICKET_TYPES;

const NAMES = {
  dropoff: "drop off",
  swap: "swap",
  pickup_return: "pickup & return",
  straight_pickup: "pickup",
  hourly: "hourly job",
};
export const jobWord = (type) => NAMES[type] || String(type || "stop").replaceAll("_", " ");

export const ISSUE_CHOICES = [
  { id: "blocked_can", label: "Can is blocked" },
  { id: "no_access", label: "Can't get in" },
  { id: "overloaded", label: "Overloaded" },
  { id: "not_ready", label: "Not ready" },
  { id: "other", label: "Other" },
];

// start → arrive → photo → confirm → done (+ ticket for swaps and pickups). Hourly: start → stop → finish.
export function stepFor(job, { proof = null, requirePhotos = true } = {}) {
  if (!job) return "none";
  if (job.status === "done") return "done";
  if (job.jobType === "hourly") {
    if (job.timerStatus === "running") return "hourly_running";
    if (job.timerStatus === "paused") return "hourly_paused";
    if (job.timerStatus === "stopped") return "hourly_stopped";
    return "hourly_idle";
  }
  if (job.status === "scheduled" && !job.arrivedAt) return "start";
  // Photos optional (Settings → Require photos off): go straight to the can check; a photo can still be added.
  if (!proof && requirePhotos) return job.arrivedAt ? "photo" : "arrive";
  if (!proof && !job.arrivedAt) return "arrive";
  return "confirm";
}

export function mainLabel(job, step, { full = "", empty = "", editing = false, requirePhotos = true } = {}) {
  const word = jobWord(job?.jobType);
  switch (step) {
    case "start": return { title: "Navigate & start", sub: `directions to this ${word}` };
    case "arrive": return { title: "Arrived", sub: requirePhotos ? "take the proof photo" : "then confirm the can" };
    case "photo": return { title: "Take proof photo", sub: `for this ${word}` };
    case "confirm":
      if (job.jobType === "swap") {
        return full && empty
          ? { title: "Finish site work", sub: `full can ${full} picked up · empty can ${empty} left` }
          : { title: "Finish site work", sub: "confirm the full can and the empty can" };
      }
      if (TICKET_TYPES.has(job.jobType)) {
        return full ? { title: "Finish site work", sub: `can ${full} · then the dump` } : { title: "Finish site work", sub: "enter the can number" };
      }
      if (full && editing) return { title: `Finish ${word}`, sub: `can ${full}` };
      return full ? { title: `Can ${full} — tap to confirm`, sub: `finish ${word}` } : { title: `Finish ${word}`, sub: "enter the can number" };
    case "hourly_idle": return { title: "Start timer", sub: "hourly job" };
    case "hourly_running": return { title: "Stop timer", sub: "hourly job" };
    case "hourly_paused": return { title: "Resume timer", sub: "hourly job" };
    case "hourly_stopped": return { title: "Finish hourly job", sub: "timer stopped" };
    default: return { title: "Done", sub: "" };
  }
}

const isFlagged = (job) => !!job?.issue;

// The stop in focus: one the driver tapped, else the first open stop in route order that isn't flagged
// (a stop already under way wins), else the first flagged one.
export function pickFocus(jobs = [], focusId = null) {
  const open = jobs.filter((j) => j.status !== "done" && j.status !== "cancelled");
  const chosen = focusId ? open.find((j) => j.id === focusId) : null;
  if (chosen) return chosen;
  return open.find((j) => !isFlagged(j) && (j.status === "en_route" || j.arrivedAt || j.timerStatus === "running"))
    || open.find((j) => !isFlagged(j))
    || open[0]
    || null;
}

export function nextAfter(jobs = [], id) {
  return pickFocus(jobs.filter((j) => j.id !== id), null);
}

export function hasTicket(job, attachments = []) {
  return attachments.some((a) => a.jobId === job.id && a.kind === "weight_ticket");
}

export function ticketMissing(job, attachments = []) {
  return job.status === "done" && TICKET_TYPES.has(job.jobType) && !hasTicket(job, attachments);
}

export function doneMessage(job, effect) {
  if (effect) return effect;
  const word = jobWord(job.jobType);
  const can = job.dumpsterNumber ? ` · can ${job.dumpsterNumber}` : "";
  return `${word[0].toUpperCase()}${word.slice(1)} done${can}`;
}

// The fewest taps in the app (not counting the phone's own camera shutter) to finish each kind of stop
// when the office already picked the can(s) and dump site. Navigate counts as the first tap: it also marks
// the stop en route. The self-check walks the same steps to keep this honest.
export const TAPS = {
  dropoff: ["Navigate & start", "Arrived · take proof photo", "Can — tap to confirm"],
  swap: ["Navigate & start", "Arrived · photo, cans, and material", "Finish site work", "Take ticket photo", "Save ticket"],
  pickup_return: ["Navigate & start", "Arrived · photo, can, and material", "Finish site work", "Take ticket photo", "Save ticket"],
  straight_pickup: ["Navigate & start", "Arrived · photo, can, and material", "Finish site work", "Take ticket photo", "Save ticket"],
  hourly: ["Start timer", "Stop timer", "Finish hourly job"],
};

// ----- After the dump: "where next?" choices and the per-stop completion summary -----

export const LEG_LABELS = {
  return: "Returning to customer site",
  next: "Heading to next stop",
  yard: "Heading back to yard",
};

function yardFor(job, data = {}) {
  const yards = (data.yards || []).filter((y) => y.active !== false);
  const truck = (data.trucks || []).find((t) => t.id === job.truckId);
  return (job.returnYardId && yards.find((y) => y.id === job.returnYardId))
    || (job.effectiveReturnYardName && yards.find((y) => y.name === job.effectiveReturnYardName))
    || (truck?.yardId && yards.find((y) => y.id === truck.yardId))
    || yards.find((y) => y.isDefault)
    || yards[0]
    || (data.company?.yardLat != null ? { name: data.company.yardName || "Yard", address: data.company.yardAddress, lat: data.company.yardLat, lng: data.company.yardLng } : null);
}

// Next open stop after this one in route order (wraps to earlier open stops if this is last in order).
export function nextOpenStop(jobs = [], jobId) {
  const open = jobs.filter((j) => j.status !== "done" && j.status !== "cancelled");
  const idx = open.findIndex((j) => j.id === jobId);
  const others = open.filter((j) => j.id !== jobId);
  if (!others.length) return null;
  if (idx === -1) return others[0];
  return open.slice(idx + 1).find((j) => j.id !== jobId) || others[0];
}

// Destination choices for "At the dump — where next?", with one marked recommended.
export function dumpNextChoices(job, jobs = [], data = {}) {
  if (!job || !TICKET_TYPES.has(job.jobType)) return [];
  const next = nextOpenStop(jobs, job.id);
  const yard = yardFor(job, data);
  const choices = [];
  if (job.jobType === "pickup_return") {
    choices.push({ id: "return", title: "Return to customer site", name: job.customerName, address: job.address, lat: job.lat ?? null, lng: job.lng ?? null, detail: `${jobLabelSafe(job.jobType)} · bring the can back` });
  }
  if (next) {
    choices.push({ id: "next", title: "Drop off at next location", name: next.customerName, address: next.address, lat: next.lat ?? null, lng: next.lng ?? null, detail: jobLabelSafe(next.jobType), nextJobId: next.id });
  }
  if (yard) {
    choices.push({ id: "yard", title: "Back to the yard", name: yard.name || "Yard", address: yard.address || "", lat: yard.lat ?? null, lng: yard.lng ?? null, detail: job.jobType === "pickup_return" ? "" : "Leave the can at the yard" });
  }
  let recommended = null;
  if (job.jobType === "pickup_return") recommended = "return";
  else if (job.jobType === "swap" && next) recommended = "next";
  else if (job.jobType === "straight_pickup" || !next) recommended = yard ? "yard" : (next ? "next" : null);
  else if (next) recommended = "next";
  return choices.map((c) => ({ ...c, recommended: c.id === recommended }));
}

function jobLabelSafe(type) {
  return ({ dropoff: "Drop off", swap: "Swap", pickup_return: "Pickup & return", straight_pickup: "Pickup", hourly: "Hourly" })[type] || String(type || "").replaceAll("_", " ");
}

export function legBannerText(leg) {
  if (!leg) return "";
  if (leg.choice === "next") return `Heading to next stop: ${leg.name || ""}`.trim();
  return LEG_LABELS[leg.choice] || "";
}

// One plain line of what completing this stop will do to the can(s).
export function completionSummary(job, { full = "", empty = "" } = {}) {
  const can = full || job?.dumpsterNumber || "";
  const c = (n) => (n ? `Can ${n}` : "The can");
  switch (job?.jobType) {
    case "dropoff": return `${c(can)} will be marked On site`;
    case "straight_pickup": return `${c(can)} will be marked Back in yard`;
    case "pickup_return": return `${c(can)} dumped and returned · will be marked On site`;
    case "swap": return `${c(can)} back in yard · ${empty ? `Can ${empty}` : "empty can"} on site`;
    case "hourly": return "Hourly job will be marked complete";
    default: return "This stop will be marked complete";
  }
}

// Effective proof photo for a stop: an un-uploaded local photo wins, else the latest saved photo on the stop.
export function proofFor(job, proofs = {}, attachments = []) {
  if (!job) return null;
  if (proofs?.[job.id]) return proofs[job.id];
  const saved = [...(attachments || [])].reverse().find((a) => a.jobId === job.id && a.kind === "photo");
  if (!saved) return null;
  return { file: saved.url, takenAt: saved.takenAt || saved.createdAt || null, lat: saved.gpsLat ?? null, lng: saved.gpsLng ?? null, saved: true };
}
