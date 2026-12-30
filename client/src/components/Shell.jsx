import { useEffect, useRef, useState } from "react";
import { api } from "../api.js";
import { useYard } from "../yard.jsx";
import TicketSearch from "./TicketSearch.jsx";
import { Bell, NotificationPanel, NotificationToast, useNotifications } from "./Notifications.jsx";

const LINKS = [
  ["/ ", "Dispatch"],
  ["/calendar", "Calendar"],
  ["/jobs", "Jobs"],
  ["/repeats", "Repeats"],
  ["/dumpsters", "Dumpsters"],
  ["/map", "Map"],
  ["/facilities", "Facilities"],
  ["/yards", "Yards"],
  ["/inspections", "Inspections"],
  ["/trucks", "Trucks"],
  ["/truck-log", "Truck log"],
  ["/drivers", "Drivers"],
  ["/customers", "Customers"],
  ["/contracts", "Contracts"],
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
  const [menu, setMenu] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const menuRef = useRef(null);
  const searchRef = useRef(null);
  // Close the account menu and the phone search on outside tap, Escape, or moving to another page.
  useEffect(() => { setMenu(false); setSearchOpen(false); }, [path]);
  useEffect(() => {
    if (!menu && !searchOpen) return undefined;
    const onDown = (e) => {
      if (menu && menuRef.current && !menuRef.current.contains(e.target)) setMenu(false);
      if (searchOpen && searchRef.current && !searchRef.current.contains(e.target) && !e.target.closest?.(".search-toggle")) setSearchOpen(false);
    };
    const onKey = (e) => { if (e.key === "Escape") { setMenu(false); setSearchOpen(false); } };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("touchstart", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("touchstart", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menu, searchOpen]);
  const liveText = live ? "Live" : "Reconnecting";
  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      <header className="topbar office-topbar">
        <div className="top-utility">
          <div className="brand-wrap">
            <a className="brand" href="/" onClick={(e) => { e.preventDefault(); navigate("/"); }}>
              <img src="/brand/hiap-logo.png" alt="Haul It All Pros" width="104" height="36" />
            </a>
            <span className={live ? "live-dot on" : "live-dot"} role="img" aria-label={live ? "Live" : "Reconnecting"} title={liveText} />
          </div>
          <div className="header-search desktop-search"><TicketSearch onPick={(r) => { if (r.jobId && onOpenJob) onOpenJob({ jobId: r.jobId }); }} /></div>
          <div className="top-actions">
            {onSwitchView ? <button className="btn tiny view-switch" type="button" onClick={onSwitchView}>Driver view</button> : null}
            <button type="button" className="icon-btn search-toggle" aria-label={searchOpen ? "Close search" : "Search"} aria-expanded={searchOpen} aria-controls="phone-search" onClick={() => { setSearchOpen((o) => !o); setMenu(false); }}>
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
            </button>
            {user.role === "admin" ? <Bell count={notif.unread} onClick={() => setPanel(true)} /> : null}
            <div className="account-menu" ref={menuRef}>
              <button type="button" className="icon-btn menu-toggle" aria-label="Account menu" aria-haspopup="menu" aria-expanded={menu} onClick={() => { setMenu((m) => !m); setSearchOpen(false); }}>
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
              </button>
              {menu ? (
                <div className="account-pop" role="menu" aria-label="Account">
                  <div className="account-head">
                    <strong>{user.name}</strong>
                    <span className={live ? "live on" : "live"}><i />{liveText}</span>
                  </div>
                  <a role="menuitem" href="/settings" aria-current={path.startsWith("/settings") ? "page" : undefined} onClick={(e) => { e.preventDefault(); setMenu(false); navigate("/settings"); }}>Settings</a>
                  <button role="menuitem" type="button" onClick={() => { setMenu(false); onLogout(); }}>Sign out</button>
                </div>
              ) : null}
            </div>
          </div>
        </div>
        {searchOpen ? (
          <div className="phone-search" id="phone-search" ref={searchRef}>
            <TicketSearch autoFocus onEscape={() => setSearchOpen(false)} onPick={(r) => { setSearchOpen(false); if (r.jobId && onOpenJob) onOpenJob({ jobId: r.jobId }); }} />
            <button type="button" className="btn tiny secondary" onClick={() => setSearchOpen(false)}>Close</button>
          </div>
        ) : null}
        <nav className="nav" aria-label="Office">
          {LINKS.map(([href, label]) => {
            const to = href.trim();
            const current = to === "/" ? path === "/" : path.startsWith(to);
            return <a key={to} href={to} aria-current={current ? "page" : undefined} onClick={(e) => { if (e.metaKey || e.ctrlKey || e.button !== 0) return; e.preventDefault(); navigate(to); }}>{label}</a>;
          })}
        </nav>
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
