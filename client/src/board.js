function sortJobs(list) {
  return [...list].sort((a, b) => a.routeOrder - b.routeOrder || a.customerName.localeCompare(b.customerName));
}

export function groupJobs(jobs, drivers) {
  const buckets = new Map();
  for (const driver of drivers) {
    if (driver.active) buckets.set(driver.id, []);
  }
  const unassigned = [];
  for (const job of sortJobs(jobs)) {
    if (!job.driverId) unassigned.push(job);
    else {
      if (!buckets.has(job.driverId)) buckets.set(job.driverId, []);
      buckets.get(job.driverId).push(job);
    }
  }
  const columns = [{ driverId: null, driver: null, jobs: unassigned }];
  const seen = new Set();
  for (const driver of drivers) {
    if (!buckets.has(driver.id)) continue;
    columns.push({ driverId: driver.id, driver, jobs: buckets.get(driver.id) });
    seen.add(driver.id);
  }
  for (const [id, list] of buckets) {
    if (!seen.has(id)) columns.push({ driverId: id, driver: null, jobs: list });
  }
  return columns;
}

export function moveJob(jobs, drivers, jobId, toDriverId, beforeId) {
  const moving = jobs.find((job) => job.id === jobId);
  if (!moving) return jobs;
  const to = toDriverId || null;
  const from = moving.driverId || null;
  const strip = (id) => jobs.filter((job) => job.id !== jobId && (job.driverId || null) === id).sort((a, b) => a.routeOrder - b.routeOrder);
  const source = strip(from);
  const dest = from === to ? source : strip(to);
  let index = dest.length;
  if (beforeId && beforeId !== jobId) {
    const at = dest.findIndex((job) => job.id === beforeId);
    if (at >= 0) index = at;
  }
  dest.splice(index, 0, { ...moving, driverId: to });
  const updates = new Map();
  if (from !== to) source.forEach((job, i) => updates.set(job.id, { routeOrder: i, driverId: from }));
  dest.forEach((job, i) => updates.set(job.id, { routeOrder: i, driverId: to }));
  return jobs.map((job) => {
    const update = updates.get(job.id);
    if (!update) return job;
    const next = { ...job, routeOrder: update.routeOrder, driverId: update.driverId };
    if (job.id === jobId && from !== to) {
      const driver = drivers.find((item) => item.id === to);
      next.truckId = driver?.truckId || null;
      next.truckName = driver?.truckName || null;
      next.driverName = driver?.name || null;
    }
    return next;
  });
}

export function nudgeJob(jobs, drivers, jobId, direction) {
  const job = jobs.find((item) => item.id === jobId);
  if (!job) return jobs;
  const siblings = jobs
    .filter((item) => (item.driverId || null) === (job.driverId || null))
    .sort((a, b) => a.routeOrder - b.routeOrder);
  const index = siblings.findIndex((item) => item.id === jobId);
  const target = index + direction;
  if (target < 0 || target >= siblings.length) return jobs;
  if (direction < 0) return moveJob(jobs, drivers, jobId, job.driverId, siblings[target].id);
  const after = siblings[target + 1];
  return moveJob(jobs, drivers, jobId, job.driverId, after ? after.id : null);
}
