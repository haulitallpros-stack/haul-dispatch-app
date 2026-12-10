export default function Settings() {
  return (
    <div className="settings">
      <div className="page-head">
        <div>
          <h1>Settings</h1>
          <p>Back up your data and keep a copy somewhere safe.</p>
        </div>
      </div>
      <section className="report-card">
        <h2>Backup</h2>
        <p>One file with everything: customers, jobs, cans, tickets, inspections, and every photo and signature. Download one before big changes and keep a recent copy off this computer.</p>
        <p>
          <a className="btn" href="/api/admin/backup" download>Download backup</a>
        </p>
        <p className="muted">The file is a snapshot taken while the app is running, so it is safe to download any time. It can take a moment if there are many photos. To restore, follow "Restore from a backup" in the README.</p>
      </section>
    </div>
  );
}
