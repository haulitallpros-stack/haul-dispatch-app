import { useState } from "react";
import { api } from "../api.js";
import { useYard } from "../yard.jsx";
import TicketSearch from "./TicketSearch.jsx";
import { Bell, NotificationPanel, NotificationToast, useNotifications } from "./Notifications.jsx";

const LINKS = [
  ["/ ", "Dispatch"],
  ["/jobs", "Jobs"],
  ["/dumpsters", "Dumpsters"],
  ["/map", "Map"],
  ["/facilities", "Facilities"],
  ["/yards", "Yards"],
  ["/inspections", "Inspections"],
  ["/trucks", "Trucks"],
  ["/truck-log", "Truck log"],
  ["/drivers", "Drivers"],
  ["/customers", "Customers"],
  ["/requests", "Requests"],
  ["/reports", "Reports"],
];

export default function Shell({ user, path, navigate, onLogout, onSwitchView, onOpenJob, onOpenCustomer, onOpenTrip, children }) {
  const { live } = useYard();
  const notif = useNotifications(user.role === "admin");
  const [panel, setPanel] = useState(false);
  function openNotification(n) {
    setPanel(false);
    notif.clearFresh();
    if (n.jobId && onOpenJob) onOpenJob({ jobId: n.jobId });
    else if (n.dumpTripId && onOpenTrip) onOpenTrip(n.dumpTripId);
    else if (n.customerId && onOpenCustomer) onOpenCustomer(n.customerId);
  }
  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      <header className="topbar">
        <a className="brand" href="/" onClick={(e) => { e.preventDefault(); navigate("/"); }}>
          <img src="/brand/hiap-logo.png" alt="Haul It All Pros" width="104" height="36" />
        </a>
        <nav className="nav" aria-label="Office">
          {LINKS.map(([href, label]) => {
            const to = href.trim();
            const current = to === "/" ? path === "/" : path.startsWith(to);
            return <a key={to} href={to} aria-current={current ? "page" : undefined} onClick={(e) => { if (e.metaKey || e.ctrlKey || e.button !== 0) return; e.preventDefault(); navigate(to); }}>{label}</a>;
          })}
        </nav>
        <div className="header-search"><TicketSearch onPick={(r) => { if (r.jobId && onOpenJob) onOpenJob({ jobId: r.jobId }); }} /></div>
        {user.role === "admin" ? <Bell count={notif.unread} onClick={() => setPanel(true)} /> : null}
        <div className="userchip">
          <span className={live ? "live on" : "live"}><i />{live ? "Live" : "Reconnecting"}</span>
          <a className="settings-link" href="/settings" aria-current={path.startsWith("/settings") ? "page" : undefined} onClick={(e) => { if (e.metaKey || e.ctrlKey || e.button !== 0) return; e.preventDefault(); navigate("/settings"); }}>Settings</a>
          <span>{user.name}</span>
          {onSwitchView ? <button className="btn tiny view-switch" type="button" onClick={onSwitchView}>Driver view</button> : null}
          <button className="btn tiny secondary" type="button" onClick={onLogout}>Sign out</button>
        </div>
      </header>
      <main id="main" className="page">{children}</main>
      {panel ? (
        <NotificationPanel
          notifications={notif.notifications}
          unread={notif.unread}
          onClose={() => setPanel(false)}
          onOpen={openNotification}
          onRead={(id) => api(`/api/notifications/${id}/read`, { method: "POST" }).then(() => notif.reload())}
          onReadAll={() => api("/api/notifications/read-all", { method: "POST" }).then(() => notif.reload())}
        />
      ) : null}
      {path === "/" ? <NotificationToast item={notif.fresh} onOpen={openNotification} onClose={notif.clearFresh} /> : null}
    </>
  );
}

// onBackdrop: what a tap on the dimmed area outside does (defaults to onClose).
export function Drawer({ title, onClose, onBackdrop, children }) {
  return (
    <div className="drawer-back" onMouseDown={onBackdrop || onClose}>
      <div className="drawer" role="dialog" aria-modal="true" aria-label={title} onMouseDown={(e) => e.stopPropagation()}>
        <div className="page-head">
          <h2 style={{ fontFamily: "var(--display)", fontSize: 36, margin: 0 }}>{title}</h2>
          <button className="btn secondary tiny" type="button" onClick={onClose}>Close</button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Field({ label, hint, children }) {
  return <label className="field"><span>{label}</span>{children}{hint ? <small>{hint}</small> : null}</label>;
}
