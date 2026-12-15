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
    case "start": return { title: "Start driving", sub: `to this ${word}` };
    case "arrive": return { title: "Arrived", sub: requirePhotos ? "take the proof photo" : "then confirm the can" };
    case "photo": return { title: "Take proof photo", sub: `for this ${word}` };
    case "confirm":
      if (job.jobType === "swap") {
        return full && empty
          ? { title: `Finish swap`, sub: `${full} out · ${empty} in` }
          : { title: "Finish swap", sub: "confirm both cans" };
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
  dropoff: ["Navigate (marks en route)", "Arrived · take proof photo", "Can — tap to confirm"],
  swap: ["Navigate (marks en route)", "Arrived · take proof photo", "Finish swap (both cans preselected)", "Take ticket photo", "Save ticket"],
  pickup_return: ["Navigate (marks en route)", "Arrived · take proof photo", "Can — tap to confirm", "Take ticket photo", "Save ticket"],
  straight_pickup: ["Navigate (marks en route)", "Arrived · take proof photo", "Can — tap to confirm", "Take ticket photo", "Save ticket"],
  hourly: ["Start timer", "Stop timer", "Finish hourly job"],
};
