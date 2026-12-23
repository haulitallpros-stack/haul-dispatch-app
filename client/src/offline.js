const DB_NAME = "haul-it-all";

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
      if (!db.objectStoreNames.contains("queue")) db.createObjectStore("queue", { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export async function cacheRoute(data) {
  const db = await openDb();
  const tx = db.transaction("kv", "readwrite");
  const store = tx.objectStore("kv");
  if (data?.date) store.put(data, `route:${data.date}`);
  // The plain "route" slot always holds today's route, so opening the app offline still shows today.
  if (!data?.date || !data?.today || data.date === data.today) store.put(data, "route");
  await txDone(tx);
}

function kvGet(tx, key) {
  return new Promise((resolve, reject) => {
    const request = tx.objectStore("kv").get(key);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });
}

// Reads the saved route for one day. With no date (or today's date) it falls back to the plain "route" slot.
// Returns null when that day was never saved on this phone, so another day's stops are never shown as this day's.
export async function readRoute(date = "") {
  const db = await openDb();
  const tx = db.transaction("kv", "readonly");
  const byDay = date ? await kvGet(tx, `route:${date}`) : null;
  const plain = await kvGet(tx, "route");
  await txDone(tx);
  if (byDay) return byDay;
  if (!plain) return null;
  if (!date || plain.date === date) return plain;
  return null;
}

export async function enqueue(item) {
  const db = await openDb();
  const tx = db.transaction("queue", "readwrite");
  tx.objectStore("queue").put({ ...item, id: item.id || crypto.randomUUID(), createdAt: Date.now() });
  await txDone(tx);
}

export async function pendingCount() {
  const items = await listQueue();
  return items.length;
}

export async function listQueue() {
  const db = await openDb();
  const tx = db.transaction("queue", "readonly");
  const items = await new Promise((resolve, reject) => {
    const request = tx.objectStore("queue").getAll();
    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error);
  });
  await txDone(tx);
  // Pre-trips always sync first so queued job actions that follow them are accepted by the server.
  const rank = (item) => (item.path === "/api/inspections" && item.method === "POST" ? 0 : 1);
  return items.sort((a, b) => rank(a) - rank(b) || a.createdAt - b.createdAt);
}

async function removeQueue(id) {
  const db = await openDb();
  const tx = db.transaction("queue", "readwrite");
  tx.objectStore("queue").delete(id);
  await txDone(tx);
}

export function classifySyncError(status) {
  if (!status || status >= 500) return "retry";
  if (status === 401) return "auth";
  return "conflict";
}

export async function flushQueue(send) {
  const items = await listQueue();
  const results = [];
  for (const item of items) {
    try {
      await send(item);
      await removeQueue(item.id);
      results.push({ id: item.id, ok: true });
    } catch (err) {
      const kind = err.offline ? "retry" : classifySyncError(err.status);
      if (kind === "retry" || kind === "auth") {
        results.push({ id: item.id, ok: false, kind, error: err.message });
        break;
      }
      await removeQueue(item.id);
      results.push({ id: item.id, ok: false, kind: "conflict", error: err.message });
    }
  }
  return results;
}

export async function readProofDrafts() {
  const db = await openDb();
  const tx = db.transaction("kv", "readonly");
  const all = await kvGet(tx, "proof-drafts");
  await txDone(tx);
  return all && typeof all === "object" ? all : {};
}

export async function saveProofDraft(jobId, photo) {
  const db = await openDb();
  const tx = db.transaction("kv", "readwrite");
  const cur = (await kvGet(tx, "proof-drafts")) || {};
  if (photo) cur[jobId] = photo; else delete cur[jobId];
  tx.objectStore("kv").put(cur, "proof-drafts");
  await txDone(tx);
}
