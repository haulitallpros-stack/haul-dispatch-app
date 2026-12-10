import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { api } from "./api.js";
import { OfficeSync } from "./officeSync.jsx";

const YardContext = createContext(null);
export function useYard() {
  const ctx = useContext(YardContext);
  if (!ctx) throw new Error("Yard data is not ready.");
  return ctx;
}

export function YardProvider({ children }) {
  const [date, setDate] = useState("");
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [live, setLive] = useState(false);
  const [toast, setToast] = useState("");
  const dateRef = useRef("");
  dateRef.current = date;
  const load = useCallback(async (nextDate) => {
    const day = nextDate ?? dateRef.current;
    const body = await api("/api/state" + (day ? `?date=${encodeURIComponent(day)}` : ""));
    setData(body);
    setError("");
    if (!dateRef.current) setDate(body.date);
    return body;
  }, []);
  useEffect(() => {
    let cancel = false;
    load(date).catch((err) => { if (!cancel) setError(err.message); });
    return () => { cancel = true; };
  }, [date, load]);
  useEffect(() => {
    const es = new EventSource("/api/events");
    es.onopen = () => setLive(true);
    es.onerror = () => setLive(false);
    es.onmessage = () => {
      const day = dateRef.current;
      api("/api/state" + (day ? `?date=${encodeURIComponent(day)}` : "")).then((body) => { setData(body); setError(""); }).catch(() => {});
    };
    return () => es.close();
  }, []);
  const notify = (message) => {
    setToast(message);
    window.clearTimeout(notify.timer);
    notify.timer = window.setTimeout(() => setToast(""), String(message || "").length > 60 ? 8000 : 4200);
  };
  // Safety net: an action that fails without its own error handling still shows its message on screen.
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  useEffect(() => {
    const onReject = (event) => {
      const reason = event.reason;
      if (!reason || reason.name === "AbortError" || !reason.message) return;
      notifyRef.current(reason.offline ? "You're offline. Try again when you have signal." : reason.message);
    };
    window.addEventListener("unhandledrejection", onReject);
    return () => window.removeEventListener("unhandledrejection", onReject);
  }, []);
  return (
    <YardContext.Provider value={{ data, error, date: date || data?.date || "", setDate, reload: () => load(dateRef.current), live, notify }}>
      {children}
      <OfficeSync />
      {toast ? <div className="banner" role="status" style={{ position: "fixed", bottom: 16, left: 16, right: 16, zIndex: 70 }}>{toast}</div> : null}
    </YardContext.Provider>
  );
}
