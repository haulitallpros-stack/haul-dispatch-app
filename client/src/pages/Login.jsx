import { useEffect, useState } from "react";
import { api } from "../api.js";

export default function Login({ onLogin }) {
  const [mode, setMode] = useState("office");
  const [drivers, setDrivers] = useState([]);
  const [driverId, setDriverId] = useState("");
  const [pin, setPin] = useState("");
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("dispatch");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const [showSample, setShowSample] = useState(false);
  useEffect(() => {
    api("/api/auth/drivers").then((d) => { setDrivers(d.drivers); setShowSample(!!d.sampleLogins); }).catch(() => {});
  }, []);

  async function office(event) {
    event?.preventDefault();
    setBusy(true);
    setError("");
    try {
      const data = await api("/api/auth/login", { method: "POST", body: { username, password } });
      onLogin(data.user);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function driver(nextPin = pin, id = driverId) {
    if (!id || nextPin.length < 4) return;
    setBusy(true);
    setError("");
    try {
      const data = await api("/api/auth/login", { method: "POST", body: { driverId: id, pin: nextPin } });
      onLogin(data.user);
    } catch (err) {
      setError(err.message);
      setPin("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login">
      <section className="brand-panel">
        <h1><img className="brand-logo" src="/brand/hiap-logo.png" alt="Haul It All Pros" width="300" height="104" /></h1>
        <p>Roll-off dispatch for the day you're actually having. One board in the office. One route sheet on the phone.</p>
      </section>
      <section className="login-panel">
        <div className="login-card">
          <h2 className="login-title">Sign in</h2>
        <div className="tabs" role="tablist">
          <button type="button" role="tab" aria-selected={mode === "office"} onClick={() => setMode("office")}>Office</button>
          <button type="button" role="tab" aria-selected={mode === "driver"} onClick={() => setMode("driver")}>Driver</button>
        </div>
        {error ? <p className="error">{error}</p> : null}
        {mode === "office" ? (
          <form onSubmit={office}>
            <label className="field">Username<input autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} /></label>
            <label className="field">Password<input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
            <button className="btn block" disabled={busy} type="submit">Sign in</button>
          </form>
        ) : (
          <div>
            <div className="stack">
              {drivers.map((d) => (
                <button key={d.id} type="button" className="btn secondary" aria-pressed={driverId === d.id} onClick={() => { setDriverId(d.id); setPin(""); }}>
                  {d.name}{d.truckName ? ` · ${d.truckName}` : ""}
                </button>
              ))}
            </div>
            {driverId ? (
              <>
                <p className="dots">{pin.padEnd(4, "·")}</p>
                <div className="pinpad">
                  {"123456789".split("").map((n) => (
                    <button key={n} type="button" onClick={() => { const next = (pin + n).slice(0, 4); setPin(next); if (next.length === 4) driver(next); }}>{n}</button>
                  ))}
                  <button type="button" onClick={() => setPin("")}>Clear</button>
                  <button type="button" onClick={() => { const next = (pin + "0").slice(0, 4); setPin(next); if (next.length === 4) driver(next); }}>0</button>
                  <button type="button" onClick={() => setPin(pin.slice(0, -1))}>⌫</button>
                </div>
              </>
            ) : null}
          </div>
        )}
        </div>
        {showSample ? <div className="sample-box">
          <h2>Sample logins</h2>
          <div className="sample-actions">
            <button className="btn" type="button" onClick={() => { setUsername("admin"); setPassword("dispatch"); office(); }}>Office · admin / dispatch</button>
            <button className="btn secondary" type="button" onClick={() => driver("1234", "driver-maria")}>Maria Santos · 1234</button>
            <button className="btn secondary" type="button" onClick={() => driver("2345", "driver-derek")}>Derek Alvarez · 2345</button>
            <button className="btn secondary" type="button" onClick={() => driver("3456", "driver-aisha")}>Aisha Rahman · 3456</button>
          </div>
        </div> : null}
      </section>
    </div>
  );
}
