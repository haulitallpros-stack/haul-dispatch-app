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
    notify.timer = window.setTimeout(() => setToast(""), 4200);
  };
  return (
    <YardContext.Provider value={{ data, error, date: date || data?.date || "", setDate, reload: () => load(dateRef.current), live, notify }}>
      {children}
      <OfficeSync />
      {toast ? <div className="banner" role="status" style={{ position: "fixed", bottom: 16, left: 16, right: 16, zIndex: 70 }}>{toast}</div> : null}
    </YardContext.Provider>
  );
}
