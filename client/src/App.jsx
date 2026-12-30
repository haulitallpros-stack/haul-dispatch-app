import { useCallback, useEffect, useState } from "react";
import { api } from "./api.js";
import { YardProvider } from "./yard.jsx";
import Login from "./pages/Login.jsx";
import Dispatch from "./pages/Dispatch.jsx";
import Jobs from "./pages/Jobs.jsx";
import Dumpsters from "./pages/Dumpsters.jsx";
import MapPage from "./pages/MapPage.jsx";
import Yards from "./pages/Yards.jsx";
import Facilities from "./pages/Facilities.jsx";
import Inspections from "./pages/Inspections.jsx";
import Trucks from "./pages/Trucks.jsx";
import Drivers from "./pages/Drivers.jsx";
import Customers from "./pages/Customers.jsx";
import Reports from "./pages/Reports.jsx";
import Settings from "./pages/Settings.jsx";
import DriverDay from "./pages/DriverDay.jsx";
import CustomerRequest from "./pages/CustomerRequest.jsx";
import DvirPrint from "./pages/DvirPrint.jsx";
import BookingRequest from "./pages/BookingRequest.jsx";
import Requests from "./pages/Requests.jsx";
import TruckLog from "./pages/TruckLog.jsx";
import Calendar from "./pages/Calendar.jsx";
import Contracts from "./pages/Contracts.jsx";
import SignContract from "./pages/SignContract.jsx";
import Repeats from "./pages/Repeats.jsx";
import JobDrawer from "./components/JobDrawer.jsx";
import Shell from "./components/Shell.jsx";
import { useYard } from "./yard.jsx";

function useRoute() {
  const [path, setPath] = useState(window.location.pathname);
  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  const navigate = useCallback((to) => {
    window.history.pushState({}, "", to);
    setPath(to);
  }, []);
  return [path, navigate];
}

export default function App() {
  const [user, setUser] = useState(undefined);
  const [path, navigate] = useRoute();
  const [focus, setFocus] = useState(null);
  const [bookingDraft, setBookingDraft] = useState(null); // accepted online request -> prefilled new job draft // { jobId } | { customerId } opened from search / notifications
  useEffect(() => {
    const out = () => setUser(null);
    window.addEventListener("haul:unauthorized", out);
    api("/api/auth/me").then((d) => setUser(d.user)).catch(() => setUser(null));
    return () => window.removeEventListener("haul:unauthorized", out);
  }, []);
  async function logout() {
    await api("/api/auth/logout", { method: "POST" }).catch(() => {});
    setUser(null);
    navigate("/");
  }
  if (path.startsWith("/r/")) return <CustomerRequest token={path.split("/")[2]} />;
  // Public booking request page. Never loads app data.
  if (path === "/request" || path === "/request/") return <BookingRequest />;
  // Private signing link. Shows only this contract. No office data.
  if (path.startsWith("/sign/")) return <SignContract token={path.split("/")[2]} />;
  if (user === undefined) return <div className="boot">Loading the yard…</div>;
  if (!user) return <Login onLogin={setUser} />;
  if (path.startsWith("/dvir/")) return <DvirPrint id={path.split("/")[2]} />;
  // In-person signing covers the office app so the customer cannot open other customers.
  if (path.startsWith("/sign-here/")) {
    return (
      <SignContract
        inPerson
        contractId={path.split("/")[2]}
        onHandBack={() => { window.location.assign("/contracts"); }}
      />
    );
  }
  const switchView = async (view) => {
    try {
      const d = await api("/api/auth/view", { method: "POST", body: { view } });
      if (d.user) { setUser(d.user); navigate("/"); window.scrollTo({ top: 0 }); }
    } catch (err) {
      window.alert(err.offline ? "You're offline. Switching views needs a signal." : err.message);
      api("/api/auth/me").then((d) => setUser(d.user)).catch(() => {});
    }
  };
  if (user.view ? user.view === "driver" : user.role === "driver") return <DriverDay user={user} onLogout={logout} onSwitchView={user.dual ? () => switchView("office") : null} />;
  const page = path.startsWith("/repeats") ? <Repeats onOpenJob={({ jobId }) => { setFocus({ jobId }); navigate("/jobs"); }} />
    : path.startsWith("/jobs") ? <Jobs focusJobId={focus?.jobId || ""} onFocusDone={() => setFocus(null)} />
    : path.startsWith("/dumpsters") ? <Dumpsters />
    : path.startsWith("/map") ? <MapPage />
    : path.startsWith("/yards") ? <Yards />
    : path.startsWith("/facilities") ? <Facilities focusTripId={focus?.tripId || ""} onFocusDone={() => setFocus(null)} />
    : path.startsWith("/inspections") ? <Inspections />
    : path.startsWith("/trucks") ? <Trucks />
    : path.startsWith("/drivers") ? <Drivers />
    : path.startsWith("/reports") ? <Reports />
    : path.startsWith("/settings") ? <Settings />
    : path.startsWith("/requests") ? <Requests onDraftJob={(draft) => setBookingDraft(draft)} />
    : path.startsWith("/truck-log") ? <TruckLog />
    : path.startsWith("/calendar") ? <Calendar navigate={navigate} onOpenJob={({ jobId }) => { setFocus({ jobId }); navigate("/jobs"); }} />
    : path.startsWith("/customers") ? <Customers focusCustomerId={focus?.customerId || ""} onFocusDone={() => setFocus(null)} onOpenJob={({ jobId }) => { setFocus({ jobId }); navigate("/jobs"); }} />
    : path.startsWith("/contracts") ? <Contracts onOpenCustomer={(customerId) => { setFocus({ customerId }); navigate("/customers"); }} />
    : <Dispatch navigate={navigate} onOpenJob={({ jobId }) => { setFocus({ jobId }); navigate("/jobs"); }} onOpenTrip={(tripId) => { setFocus({ tripId }); navigate("/facilities"); }} />;
  return (
    <YardProvider>
      <Shell
        user={user}
        path={path}
        navigate={navigate}
        onLogout={logout}
        onOpenJob={({ jobId }) => { setFocus({ jobId }); navigate("/jobs"); }}
        onOpenTrip={(tripId) => { setFocus({ tripId }); navigate("/facilities"); }}
        onOpenCustomer={(customerId) => { setFocus({ customerId }); navigate("/customers"); }}
        onSwitchView={user.dual ? () => switchView("driver") : null}
      >{page}</Shell>
      {bookingDraft ? <BookingDraft draft={bookingDraft} onClose={() => setBookingDraft(null)} /> : null}
    </YardProvider>
  );
}

function BookingDraft({ draft, onClose }) {
  const { data } = useYard();
  if (!data) return null;
  const size = draft.sizeYards ? (data.sizes || []).find((s) => Number(s.yards) === Number(draft.sizeYards)) : null;
  const prefill = { ...draft, sizeId: size?.id || "" };
  return (
    <JobDrawer job={null} defaultDate={data.today || data.date} prefill={prefill} onClose={onClose}
      onSaved={(result) => { if (result?.job?.id) api(`/api/booking-requests/${draft.bookingRequestId}/job`, { method: "POST", body: { jobId: result.job.id } }).catch(() => {}); }} />
  );
}
