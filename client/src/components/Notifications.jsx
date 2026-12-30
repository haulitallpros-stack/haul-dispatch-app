import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api.js";
import { formatStamp } from "../model.js";
import { tonsText as formatTons } from "../tons.js";

function tonsText(n) {
  if (n.netLb != null || n.netTons != null) return `${formatTons(n.netTons, n.netLb)} net`;
  if (n.tons != null) return formatTons(n.tons);
  return "";
}

// Two kinds: a dump finished, and a driver's "Couldn't complete" flag.
export function notifTitle(n) {
  if (n.kind === "job_issue") return `Couldn't complete${n.customerName ? ` · ${n.customerName}` : ""}`;
  if (n.kind === "contract_expiring") return `Contract expiring soon${n.customerName ? ` · ${n.customerName}` : ""}`;
  if (n.kind === "contract_expired") return `Contract expired${n.customerName ? ` · ${n.customerName}` : ""}`;
  if (n.kind === "document_expiring") return `Paperwork expiring soon${n.customerName ? ` · ${n.customerName}` : ""}`;
  if (n.kind === "document_expired") return `Paperwork expired${n.customerName ? ` · ${n.customerName}` : ""}`;
  if (n.kind === "permit_verify") return `Verify reseller permit${n.customerName ? ` · ${n.customerName}` : ""}`;
  return `Dump completed${n.canNumber ? ` · Can ${n.canNumber}` : ""}`;
}

export function useNotifications(enabled) {
  const [state, setState] = useState({ notifications: [], unread: 0 });
  const [fresh, setFresh] = useState(null);
  const seen = useRef(null);
  const load = useCallback(async () => {
    if (!enabled) return;
    try {
      const body = await api("/api/notifications");
      if (seen.current !== null) {
        const known = seen.current;
        const added = body.notifications.find((n) => !known.has(n.id));
        if (added) setFresh(added);
      }
      seen.current = new Set(body.notifications.map((n) => n.id));
      setState(body);
    } catch {
      // ignore transient errors; next poll retries
    }
  }, [enabled]);
  useEffect(() => {
    if (!enabled) return undefined;
    load();
    const id = setInterval(load, 45000);
    const es = new EventSource("/api/events");
    es.onmessage = () => load();
    return () => { clearInterval(id); es.close(); };
  }, [enabled, load]);
  return { ...state, reload: load, fresh, clearFresh: () => setFresh(null) };
}

export function Bell({ count, onClick }) {
  return (
    <button type="button" className="bell" onClick={onClick} aria-label={count ? `Notifications, ${count} unread` : "Notifications"}>
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
        <path d="M13.7 21a2 2 0 0 1-3.4 0" />
      </svg>
      {count ? <span className="bell-badge">{count > 99 ? "99+" : count}</span> : null}
    </button>
  );
}

export function NotificationPanel({ notifications, unread, onClose, onOpen, onReadAll, onRead }) {
  return (
    <div className="sheet-back" onMouseDown={onClose}>
      <div className="sheet notif-panel" role="dialog" aria-modal="true" aria-label="Notifications" onMouseDown={(e) => e.stopPropagation()}>
        <div className="sheet-handle" aria-hidden="true" />
        <div className="sheet-head">
          <div>
            <h2>Notifications</h2>
            <p className="muted">{unread ? `${unread} unread` : "All caught up"} · dumps, driver flags, and yearly reminders</p>
          </div>
          <button className="btn secondary tiny" type="button" onClick={onClose}>Close</button>
        </div>
        {unread ? <button className="btn secondary block" type="button" onClick={onReadAll}>Mark all read</button> : null}
        <div className="list" style={{ marginTop: 12 }}>
          {notifications.map((n) => (
            <button
              key={n.id}
              type="button"
              className={`${n.read ? "notif-item" : "notif-item unread"}${n.kind === "job_issue" ? " issue" : ""}`}
              onClick={() => { if (!n.read) onRead(n.id); onOpen(n); }}
            >
              <div className="notif-top">
                <strong>{notifTitle(n)}</strong>
                {!n.read ? <span className="notif-dot" aria-label="Unread" /> : null}
              </div>
              {n.kind === "dump_completed" || n.kind === "job_issue" ? <div>{n.driverName ? `${n.driverName}` : "Driver"}{n.facilityName ? ` · ${n.facilityName}` : ""}</div> : null}
              {(n.kind === "job_issue" || String(n.kind || "").includes("contract") || String(n.kind || "").includes("document") || n.kind === "permit_verify") && n.detail ? <div>{n.detail}</div> : null}
              {n.customerName && n.kind !== "job_issue" && !String(n.kind || "").includes("contract") && !String(n.kind || "").includes("document") && n.kind !== "permit_verify" ? <div>Customer: {n.customerName}</div> : null}
              {n.ticketNumber || tonsText(n) ? <div className="muted">{n.ticketNumber ? `Ticket #${n.ticketNumber}` : ""}{n.ticketNumber && tonsText(n) ? " · " : ""}{tonsText(n)}</div> : null}
              <div className="muted">{formatStamp(n.occurredAt)}</div>
            </button>
          ))}
          {!notifications.length ? <p className="muted">No notifications yet.</p> : null}
        </div>
      </div>
    </div>
  );
}

export function NotificationToast({ item, onOpen, onClose }) {
  useEffect(() => {
    const id = setTimeout(onClose, 7000);
    return () => clearTimeout(id);
  }, [item, onClose]);
  if (!item) return null;
  return (
    <div className="notif-toast" role="status">
      <button type="button" className="notif-toast-body" onClick={() => onOpen(item)}>
        <strong>{notifTitle(item)}</strong>
        <span>{item.kind === "job_issue" || String(item.kind || "").includes("contract") || String(item.kind || "").includes("document") || item.kind === "permit_verify" ? [item.customerName, item.detail].filter(Boolean).join(" · ") : [item.driverName, item.facilityName].filter(Boolean).join(" · ")}</span>
      </button>
      <button type="button" className="notif-toast-close" onClick={onClose} aria-label="Dismiss">×</button>
    </div>
  );
}
