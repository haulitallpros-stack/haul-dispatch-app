import { useEffect, useRef, useState } from "react";
import { useYard } from "./yard.jsx";
import { api } from "./api.js";
import { flushQueue, pendingCount } from "./offline.js";

// Office screens: replay changes that were saved while offline (same queue the driver app uses).
export function OfficeSync() {
  const { reload, notify } = useYard();
  const [pending, setPending] = useState(0);
  const [offline, setOffline] = useState(typeof navigator !== "undefined" && !navigator.onLine);
  const reloadRef = useRef(reload);
  const notifyRef = useRef(notify);
  reloadRef.current = reload;
  notifyRef.current = notify;
  useEffect(() => {
    let stop = false;
    const count = () => pendingCount().then((n) => { if (!stop) setPending(n); }).catch(() => {});
    async function sync() {
      if (!navigator.onLine) { setOffline(true); return; }
      const queued = await pendingCount().catch(() => 0);
      if (queued) {
        const results = await flushQueue((item) => api(item.path, { method: item.method, body: item.body })).catch(() => []);
        if (stop) return;
        const conflicts = results.filter((r) => r.kind === "conflict");
        if (conflicts.length) notifyRef.current(conflicts.map((c) => c.error).join(" "));
        if (results.some((r) => r.ok)) await reloadRef.current().catch(() => {});
      }
      if (!stop) setOffline(false);
      count();
    }
    const off = () => setOffline(true);
    window.addEventListener("online", sync);
    window.addEventListener("offline", off);
    sync();
    const timer = window.setInterval(count, 5000);
    return () => { stop = true; window.removeEventListener("online", sync); window.removeEventListener("offline", off); window.clearInterval(timer); };
  }, []);
  if (!pending && !offline) return null;
  return <div className="offline-note" role="status">{offline ? "Offline" : "Online"}{pending ? ` · ${pending} change${pending === 1 ? "" : "s"} waiting to sync` : ""}</div>;
}
