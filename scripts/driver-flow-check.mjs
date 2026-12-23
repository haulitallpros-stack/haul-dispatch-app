// Checks the pure driver post-dump helpers: next-destination choices/recommendations and completion summaries.
import assert from "node:assert/strict";
import { completionSummary, dumpNextChoices, legBannerText, nextOpenStop, proofFor, stepFor } from "../client/src/driverFlow.js";

const data = {
  yards: [
    { id: "y1", name: "Main yard", address: "1 Yard Rd", lat: 1, lng: 2, isDefault: true },
    { id: "y2", name: "North yard", address: "9 North Rd", lat: 3, lng: 4 },
  ],
  trucks: [{ id: "t1", yardId: "y2" }],
};
const jobs = [
  { id: "a", jobType: "pickup_return", status: "en_route", customerName: "Sample A", address: "10 A St", dumpsterNumber: "21-04" },
  { id: "b", jobType: "swap", status: "scheduled", customerName: "Sample B", address: "20 B St", dumpsterNumber: "21-06", emptyDumpsterNumber: "21-08", truckId: "t1" },
  { id: "c", jobType: "straight_pickup", status: "scheduled", customerName: "Sample C", address: "30 C St", dumpsterNumber: "21-10" },
  { id: "d", jobType: "dropoff", status: "done", customerName: "Sample D", address: "40 D St" },
];
const ids = (cs) => cs.map((c) => c.id);
const rec = (cs) => cs.find((c) => c.recommended)?.id;
let n = 0;
const check = (name, fn) => { fn(); n += 1; console.log(`  ok ${name}`); };

check("next open stop skips done stops and wraps", () => {
  assert.equal(nextOpenStop(jobs, "a").id, "b");
  assert.equal(nextOpenStop(jobs, "c").id, "a");
  assert.equal(nextOpenStop([jobs[0], jobs[3]], "a"), null);
});
check("pickup & return recommends returning to the customer site", () => {
  const cs = dumpNextChoices(jobs[0], jobs, data);
  assert.deepEqual(ids(cs), ["return", "next", "yard"]);
  assert.equal(rec(cs), "return");
  assert.equal(cs[1].name, "Sample B");
  assert.equal(cs[1].detail, "Swap");
});
check("swap with a following stop recommends the next location", () => {
  const cs = dumpNextChoices(jobs[1], jobs, data);
  assert.deepEqual(ids(cs), ["next", "yard"]);
  assert.equal(rec(cs), "next");
  assert.equal(cs[1].name, "North yard", "truck yard used when the job has no return yard");
});
check("straight pickup recommends the yard", () => {
  const cs = dumpNextChoices(jobs[2], jobs, data);
  assert.equal(rec(cs), "yard");
  assert.equal(cs.find((c) => c.id === "yard").name, "Main yard");
});
check("job return yard wins", () => {
  const cs = dumpNextChoices({ ...jobs[2], returnYardId: "y2" }, jobs, data);
  assert.equal(cs.find((c) => c.id === "yard").name, "North yard");
});
check("swap with no other open stops recommends the yard", () => {
  const cs = dumpNextChoices(jobs[1], [jobs[1], jobs[3]], data);
  assert.deepEqual(ids(cs), ["yard"]);
  assert.equal(rec(cs), "yard");
});
check("no where-next choices for drop-off or hourly", () => {
  assert.deepEqual(dumpNextChoices({ id: "x", jobType: "dropoff" }, jobs, data), []);
  assert.deepEqual(dumpNextChoices({ id: "x", jobType: "hourly" }, jobs, data), []);
});
check("leg banner text", () => {
  assert.equal(legBannerText({ choice: "return" }), "Returning to customer site");
  assert.equal(legBannerText({ choice: "next", name: "Sample B" }), "Heading to next stop: Sample B");
  assert.equal(legBannerText({ choice: "yard" }), "Heading back to yard");
});
check("completion summaries", () => {
  assert.equal(completionSummary({ jobType: "dropoff", dumpsterNumber: "21-04" }), "Can 21-04 will be marked On site");
  assert.equal(completionSummary({ jobType: "straight_pickup", dumpsterNumber: "21-04" }), "Can 21-04 will be marked Back in yard");
  assert.equal(completionSummary({ jobType: "swap" }, { full: "21-04", empty: "21-08" }), "Can 21-04 back in yard · Can 21-08 on site");
  assert.equal(completionSummary({ jobType: "pickup_return", dumpsterNumber: "21-04" }), "Can 21-04 dumped and returned · will be marked On site");
  assert.equal(completionSummary({ jobType: "hourly" }), "Hourly job will be marked complete");
});
check("proofFor uses local draft first, then server-saved photo attachment across reloads", () => {
  const job = { id: "s1", jobType: "swap", status: "en_route", arrivedAt: "2026-12-23T10:00:00Z" };
  const savedAtts = [{ id: "a1", jobId: "s1", kind: "photo", url: "/api/files/a1", takenAt: "2026-12-23T10:01:00Z", gpsLat: 47.1, gpsLng: -122.2 }];
  assert.equal(proofFor(job, {}, []), null);
  assert.equal(stepFor(job, { proof: proofFor(job, {}, []), requirePhotos: true }), "photo");
  const fromServer = proofFor(job, {}, savedAtts);
  assert.equal(fromServer.file, "/api/files/a1");
  assert.equal(fromServer.saved, true);
  assert.equal(stepFor(job, { proof: fromServer, requirePhotos: true }), "confirm");
  const fromLocal = proofFor(job, { s1: { file: "data:image/jpeg;base64,abc", takenAt: "2026-12-23T10:05:00Z", lat: null, lng: null } }, savedAtts);
  assert.equal(fromLocal.file, "data:image/jpeg;base64,abc");
});
console.log(`driver-flow-check: ${n} checks passed`);
