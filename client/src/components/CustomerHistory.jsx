import { tonsText, toTons } from "../tons.js";
import { poText } from "../po.js";
import { useEffect, useState } from "react";
import { api } from "../api.js";
import { formatStamp, jobLabel } from "../model.js";
import { Drawer } from "./Shell.jsx";
import { Gallery } from "./Gallery.jsx";
import { CanceledBadge } from "./CancelDelete.jsx";
import { SiteTag } from "./Sites.jsx";
import { canChangeText } from "./CanFix.jsx";

function statusText(s) {
  return { scheduled: "Scheduled", en_route: "En route", done: "Done", cancelled: "Cancelled" }[s] || s;
}

export default function CustomerHistory({ customer, onClose, onOpenJob }) {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [siteFilter, setSiteFilter] = useState(""); // "" = all, "none" = not tied to a site, else a site id
  useEffect(() => {
    const params = new URLSearchParams();
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    api(`/api/customers/${customer.id}/history?${params}`).then((d) => { setData(d); setError(""); }).catch((e) => setError(e.message));
  }, [customer.id, from, to]);
  return (
    <Drawer title={customer.name} onClose={onClose}>
      <p className="muted" style={{ marginTop: -8 }}>Job history · read-only</p>
      <div className="hist-filter">
        <label className="field">From<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="field">To<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        {from || to ? <button className="btn secondary tiny" type="button" onClick={() => { setFrom(""); setTo(""); }}>Clear</button> : null}
      </div>
      {error ? <p className="error">{error}</p> : null}
      {data ? (
        <>
          <div className="tiles hist-tiles">
            <div className="tile"><b>{data.summary.jobs}</b>Jobs</div>
            <div className="tile"><b>{tonsText(data.summary.totalTons, null, { unit: false })}</b>Total tons</div>
            <div className="tile"><b>{data.summary.cansOnSite.length}</b>Cans on site now</div>
          </div>
          {(() => {
            const { sites, unassigned } = data.summary;
            const multi = sites.length > 1 || (sites.length === 1 && (unassigned.jobs || unassigned.cans.length));
            const showSites = sites.length > 0;
            return (
              <>
                {showSites ? (
                  <div className="site-groups" aria-label="Job sites">
                    {sites.map((site) => (
                      <section key={site.id} className={`site-group ${site.status === "closed" ? "closed" : ""} ${siteFilter === site.id ? "picked" : ""}`}>
                        <button type="button" className="site-group-head" aria-pressed={siteFilter === site.id} onClick={() => setSiteFilter(siteFilter === site.id ? "" : site.id)}>
                          <strong>{site.label || site.address}</strong>
                          {site.poNumber ? <span className="po-chip">{poText(site.poNumber)}</span> : <span className="muted">No PO</span>}
                          {site.status === "closed" ? <span className="chip">Closed</span> : null}
                        </button>
                        <div className="muted">{site.address}</div>
                        <div className="site-stats">{site.jobs} {site.jobs === 1 ? "load" : "loads"} · {tonsText(site.tons)}{site.openJobs ? ` · ${site.openJobs} open` : ""}</div>
                        {site.cans.map((c) => (
                          <div key={c.id} className="site-can"><span className="can-no">{c.number}</span> · {c.sizeLabel} · {c.daysOnSite} {c.daysOnSite === 1 ? "day" : "days"} on site</div>
                        ))}
                      </section>
                    ))}
                    {unassigned.jobs || unassigned.cans.length ? (
                      <section className={`site-group ${siteFilter === "none" ? "picked" : ""}`}>
                        <button type="button" className="site-group-head" aria-pressed={siteFilter === "none"} onClick={() => setSiteFilter(siteFilter === "none" ? "" : "none")}>
                          <strong>Other addresses</strong><span className="muted">not tied to a saved site</span>
                        </button>
                        <div className="site-stats">{unassigned.jobs} {unassigned.jobs === 1 ? "load" : "loads"} · {tonsText(unassigned.tons)}</div>
                        {unassigned.cans.map((c) => (
                          <div key={c.id} className="site-can"><span className="can-no">{c.number}</span> · {c.sizeLabel} · {c.daysOnSite} {c.daysOnSite === 1 ? "day" : "days"} on site<div className="muted">{c.address}</div></div>
                        ))}
                      </section>
                    ) : null}
                  </div>
                ) : data.summary.cansOnSite.length ? (
                  <div className="panel hist-cans">
                    <strong>Cans on site with this customer</strong>
                    {data.summary.cansOnSite.map((c) => (
                      <div key={c.id}><span className="can-no">{c.number}</span> · {c.sizeLabel} · {c.daysOnSite} {c.daysOnSite === 1 ? "day" : "days"} on site<div className="muted">{c.address}</div></div>
                    ))}
                  </div>
                ) : null}
                {multi ? <p className="muted site-hint">Tap a site to show only its loads.</p> : null}
              </>
            );
          })()}
          <div className="list">
            {data.jobs.filter((job) => !siteFilter || (siteFilter === "none" ? !job.siteId || !data.summary.sites.some((x) => x.id === job.siteId) : job.siteId === siteFilter)).map((job) => {
              const tickets = job.attachments.filter((a) => a.kind === "weight_ticket");
              const photos = job.attachments.filter((a) => a.kind !== "weight_ticket");
              return (
                <article key={job.id} className="can hist-job">
                  <div className="row-actions"><span className={`chip ${job.jobType}`}>{jobLabel(job.jobType)}</span>{job.status === "cancelled" ? <CanceledBadge job={job} /> : <span className="chip">{statusText(job.status)}</span>}</div>
                  <strong>{job.scheduledDate}</strong>
                  <div>{job.address}</div>
                  <SiteTag job={job} />
                  <div className="can-no">{job.sizeLabel ? `${job.sizeLabel} · ` : ""}{job.dumpsterNumber ? `Can ${job.dumpsterNumber}` : "No can"}{job.driverName ? ` · ${job.driverName}` : " · Unassigned"}{job.canChanges?.length ? <span className="chip can-changed"> Can changed</span> : null}</div>
                  {["swap", "pickup_return", "straight_pickup"].includes(job.jobType) && job.status === "done" ? <div className="muted hist-material">Material: {job.materialName || "Not recorded"}</div> : null}
                  {(() => { const net = tickets.reduce((sum, t) => sum + (toTons(t.netTons, t.netLb) || 0), 0); return tickets.length ? <div className="hist-net">Net {tonsText(Math.round(net * 100) / 100)} this job</div> : null; })()}
                  {tickets.length ? (
                    <div className="hist-tickets">
                      <div className="hist-sub">Weight tickets</div>
                      {tickets.map((t) => <TicketRow key={t.id} t={t} all={job.attachments} />)}
                    </div>
                  ) : null}
                  {photos.length ? (
                    <div className="hist-photos">
                      <div className="hist-sub">Photos</div>
                      <Gallery attachments={photos} />
                    </div>
                  ) : null}
                  {onOpenJob ? <button className="btn secondary tiny" type="button" onClick={() => onOpenJob(job)}>Open job</button> : null}
                </article>
              );
            })}
            {!data.jobs.length ? <p className="muted">No jobs for this customer{from || to ? " in this date range" : ""}.</p> : null}
          </div>
        </>
      ) : <p className="loading">Loading history…</p>}
    </Drawer>
  );
}

function TicketRow({ t }) {
  const [open, setOpen] = useState(false);
  const tons = toTons(t.netTons, t.netLb);
  return (
    <>
      <button type="button" className="hist-ticket" onClick={() => setOpen(true)}>
        <img src={t.url} alt="" />
        <span>
          <strong>Ticket #{t.ticketNumber || "—"}</strong>
          {t.poNumber || t.siteLabel ? <span className="muted">{t.siteLabel}{t.siteLabel && t.poNumber ? " · " : ""}{t.poNumber ? `${poText(t.poNumber)}` : ""}</span> : null}
          <span className="muted">{tons != null ? `${tonsText(tons)} net` : "Net weight not read"}</span>
          <span className="muted">{t.ticketFee != null ? `Ticket fee $${Number(t.ticketFee).toFixed(2)}` : "No fee on ticket"}</span>
        </span>
      </button>
      {open ? (
        <div className="lightbox" onClick={() => setOpen(false)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <img src={t.url} alt="Weight ticket" />
            <p><strong>Ticket #{t.ticketNumber || "—"}</strong>{t.poNumber ? ` · ${poText(t.poNumber)}` : ""}{t.siteLabel ? ` · ${t.siteLabel}` : ""}</p>
            <p>Net {tonsText(t.netTons, t.netLb)} · Fee {t.ticketFee ?? "—"}{t.facilityName ? ` · ${t.facilityName}` : ""}</p>
            <button className="btn secondary" type="button" onClick={() => setOpen(false)}>Close</button>
          </div>
        </div>
      ) : null}
    </>
  );
}
