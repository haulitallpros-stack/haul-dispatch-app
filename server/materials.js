// Materials hauled away: the list the driver picks from, and the admin's list management.
import { randomUUID } from "node:crypto";
import { db } from "./db.js";
import { httpError, text } from "./util.js";

const map = (r) => ({ id: r.id, name: r.name, hidden: !!r.hidden, sortOrder: r.sort_order });

export function listMaterials({ includeHidden = true } = {}) {
  return db.prepare(`SELECT * FROM materials ${includeHidden ? "" : "WHERE hidden = 0"} ORDER BY sort_order, name`).all().map(map);
}
export function materialById(id) {
  const r = id ? db.prepare("SELECT * FROM materials WHERE id = ?").get(id) : null;
  return r ? map(r) : null;
}
// A material a driver or the office picks for a load. Hidden materials can't be picked for new loads,
// but a load that already has one keeps it.
export function checkMaterial(id, { current = null } = {}) {
  if (id === null || id === "") return null;
  const m = materialById(String(id));
  if (!m) throw httpError(400, "That material is not on the list.");
  if (m.hidden && m.id !== current) throw httpError(400, `${m.name} is hidden. Pick another material.`);
  return m.id;
}
function cleanName(name) {
  const n = text(name, 60, { label: "Material name" }).trim();
  if (!n) throw httpError(400, "Type a material name.");
  return n;
}
function assertUnique(name, exceptId = null) {
  const dup = db.prepare("SELECT id FROM materials WHERE lower(name) = lower(?)").get(name);
  if (dup && dup.id !== exceptId) throw httpError(409, `${name} is already on the list.`);
}
export function createMaterial(input = {}) {
  const name = cleanName(input.name);
  const hiddenSame = db.prepare("SELECT id FROM materials WHERE lower(name) = lower(?) AND hidden = 1").get(name);
  if (hiddenSame) {
    db.prepare("UPDATE materials SET hidden = 0 WHERE id = ?").run(hiddenSame.id);
    return materialById(hiddenSame.id);
  }
  assertUnique(name);
  const order = (db.prepare("SELECT MAX(sort_order) AS m FROM materials").get().m ?? -1) + 1;
  const id = randomUUID();
  db.prepare("INSERT INTO materials (id, name, hidden, sort_order, created_at) VALUES (?, ?, 0, ?, ?)").run(id, name, order, new Date().toISOString());
  return materialById(id);
}
export function updateMaterial(id, input = {}) {
  const cur = materialById(id);
  if (!cur) throw httpError(404, "Material not found.");
  if (input.name !== undefined) {
    const name = cleanName(input.name);
    assertUnique(name, id);
    db.prepare("UPDATE materials SET name = ? WHERE id = ?").run(name, id);
  }
  if (input.hidden !== undefined) db.prepare("UPDATE materials SET hidden = ? WHERE id = ?").run(input.hidden ? 1 : 0, id);
  return materialById(id);
}
export function materialName(id) {
  return materialById(id)?.name || "";
}
