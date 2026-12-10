import { useEffect, useRef, useState } from "react";
import { navUrl, preferredProvider } from "../model.js";

const NAMES = { apple: "Apple Maps", google: "Google Maps" };

// "Navigate" opens turn-by-turn directions in the saved maps app. The small arrow picks the other one.
export default function NavigateButton({ address, lat, lng, label = "Navigate", className = "", onGo }) {
  const [provider, setProvider] = useState(preferredProvider);
  const [menu, setMenu] = useState(false);
  const box = useRef(null);
  useEffect(() => {
    if (!menu) return undefined;
    const close = (e) => { if (!box.current?.contains(e.target)) setMenu(false); };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [menu]);
  if (!address && (lat == null || lng == null)) return null;
  const other = provider === "apple" ? "google" : "apple";
  function pick(next) {
    setProvider(next);
    try { localStorage.setItem("hiap-nav-provider", next); } catch { /* ignore */ }
    setMenu(false);
  }
  return (
    <span className={`nav-btn ${className}`} ref={box}>
      <a className="nav-go" href={navUrl(provider, { address, lat, lng })} target="_blank" rel="noopener noreferrer" aria-label={`${label} with ${NAMES[provider]}`} onClick={() => onGo?.()}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2 4.5 20.3a.8.8 0 0 0 1.1 1L12 18l6.4 3.3a.8.8 0 0 0 1.1-1z" /></svg>
        {label}
      </a>
      <button type="button" className="nav-more" aria-haspopup="menu" aria-expanded={menu} aria-label="Choose maps app" onClick={() => setMenu((m) => !m)}>▾</button>
      {menu ? (
        <span className="nav-menu" role="menu">
          <a role="menuitem" href={navUrl(other, { address, lat, lng })} target="_blank" rel="noopener noreferrer" onClick={() => { pick(other); onGo?.(); }}>Open in {NAMES[other]}</a>
          <button type="button" role="menuitem" onClick={() => pick(other)}>Use {NAMES[other]} by default</button>
          <span className="nav-note">Now: {NAMES[provider]}</span>
        </span>
      ) : null}
    </span>
  );
}
