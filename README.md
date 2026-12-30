# Haul It All Pros

Dispatch for one roll-off truck: cans, stops, drivers, and customers. The office and the phones share one database.

## Run

Node 22 or newer.

```bash
npm install
npm start
```

Open http://localhost:3000

Development (API on port 3000, UI with reload on port 5173):

```bash
npm run dev
```

Reset the demo by stopping the server and deleting `data/`. The next start loads the sample yard again. (Sample data is only loaded outside production, or when `SEED_SAMPLE_DATA=1`. A production first boot starts clean.)

## Sign in

Office: the `admin` login (change `ADMIN_USER` / `ADMIN_PASSWORD` before the first start; in production `ADMIN_PASSWORD` is required). Drivers pick their name and enter a 4-digit PIN. The office sets or resets a PIN on **Drivers > Edit > New PIN**; drivers cannot change their own PIN.

Development and tests only (not in production, unless `SHOW_SAMPLE_LOGINS=1`): the sign-in screen shows demo buttons, and a fresh non-production database loads sample data with the office login `admin` / `dispatch` and demo driver PINs. Production never shows these and never loads sample data unless `SEED_SAMPLE_DATA=1`.

Set `COMPANY_TZ` (default `America/Los_Angeles`, stored in the `settings` table as `company_tz`). Data lives in `data/haul.db` plus `data/uploads/`.

## Customers

The Customers page stores name, company, contact, phones, email, billing address, job sites, and notes. Stops can be tied to a customer, and Add stop can pick that customer and a saved site.

## Contracts and paperwork

Mark each customer as a contractor, a homeowner, or leave the type as **Not set**. Contractors sign once a year; that yearly contract covers all of their jobs. Homeowners sign for each job. From a customer or a job, **Get contract ready**, then share a private signing link yourself or hand over the phone so the customer can sign in person. The customer reads the full agreement, fills in their details, initials sections 11 and 12, agrees to sign electronically, and signs. The office then signs for the company, including the company initials in section 11. Neither signature is filled in unless that person signs.

A signed copy is saved as a PDF with the wording that was signed, both signatures and initials, Pacific dates and times, and a short signing record. Editing the contract later in Settings does not change a signed copy. The year runs from the Pacific date both sides signed. Renewing keeps the earlier copies.

**Contracts** lists who needs attention. Reminders appear in the office bell starting 30 days before a yearly contract expires, and again when it has expired. The same reminders cover expiring reseller permits, insurance, and licenses. The app never messages a customer.

On each customer you can add paperwork by phone photo or PDF: reseller permit, certificate of insurance, contractor license, tax exemption, W-9, signed quote or price list, or other. Removing or replacing a file keeps the older copy. W-9 lists never show the file contents. Drivers see only whether a drop-off is signed, plus site access notes. A missing contract warns on Dispatch and in the driver view and does not block the job.

Import a QuickBooks customer list (.csv, .xls, or .xlsx) from QuickBooks Online (Customer list, Export to Excel) or QuickBooks Desktop (Customer Contact List). The importer skips title lines, maps common column names, and turns `Parent:Job` into a site under the parent. Review the preview, fix the column mapping, then skip or merge duplicates. Export is Customers → Export CSV. There is no invoicing.

## Navigate

## Placement pin

The address pin is where the truck navigates. The **placement pin** is where the can should sit on the property, such as the left side of the driveway. They are stored separately. Dropping or clearing a placement pin never changes the address pin, a can's Fix pin, or routing.

Office: on Add stop or Edit, the satellite map opens on the address. Tap or drag a pin, add a short note, or clear the pin. Customers can do the same optional pin and note on the public request page and the customer request link. The office still has to accept and save; nothing books itself. The driver sees the satellite view and note on the stop before pulling in.

Satellite imagery defaults to the USGS National Map **USGSImageryOnly** tiles (`https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}`). USGS says map services from The National Map are free and in the public domain, with no restrictions, and asks for the credit: "Map services and data available from U.S. Geological Survey, National Geospatial Program." The imagery is mostly USDA NAIP. No account or key is required. Close-up zooms stay on USGS because that cache has no tiles past zoom 16. Washington State's sharper 2017 NAIP ImageServer is listed under a custom license and "for viewing only," which does not clearly allow this commercial dispatch use, so it is not used. The map notes that the picture may be several years old. To use a different permitted source later, set `SATELLITE_TILE_URL` and `SATELLITE_TILE_ATTRIBUTION` (optional `SATELLITE_MAX_ZOOM` / `SATELLITE_MAX_NATIVE_ZOOM`). Do not put a paid key in the repo.

Every stop on the driver's phone has a **Navigate** button, and so do the dump facility and return yard lines on a stop, the driver's "Dump sites and yards" list, and the office stop details and Edit stop drawer. It opens turn-by-turn directions to the address (using the saved latitude and longitude when there is one). Apple Maps opens on iPhone and iPad, Google Maps everywhere else. The small arrow next to the button picks the other app and remembers it on that phone.

## Days on site colors

Office Map and Dumpsters color on-site cans by how long they have been sitting, using the same days-on-site count as the rest of the app. Default groups are 0–14 days green, 15–30 days yellow, and 31 or more days red. The two day limits are on **Settings**. Cans in the yard, at a dump, or in repair keep their usual status color. Each colored can also shows the day count, and both pages have a small legend plus filters for each color group.

## Monthly report

Office only: **Reports** in the top menu. Pick a month (it opens on the current month, Pacific time). It shows jobs completed, tons, dumps, hourly trucking hours, the average days on site for cans picked up that month, tons and ticket fees per facility (with ticket counts), and jobs per customer by job type with tons, most jobs first. Each table has an Export CSV button, and Print gives a clean one-page-per-section layout. Ticket fees are what the company paid at the scale. Nothing here bills a customer.

Notes on the numbers: a "dump" is one dump trip or ticketed job (a ticket and its trip are counted once). Tons come from the scale ticket's net pounds, or the trip's tonnage if there is no ticket. Days on site is saved on the job at the moment a can is picked up (the pickup clears the can's drop date), so jobs finished before this release have no days on site and are left out of that average.

**Dumpster usage** (same period picker) shows, for each can, recorded loads and days on site versus days in the yard, plus the fleet share of can-days in use, average recorded loads per can, and a breakdown by size. A load is a finished swap (the full can), pickup-and-return, or straight pickup. Days use the can's end-of-day place in Pacific time. Days in the shop and at the dump are not idle. Today counts through the current status; future days are left out. From this release the app records every can status change. Earlier days are filled only from finished jobs, manual location changes, and the can's drop or yard date. Missing stretches are marked unknown and are never counted as idle. An in-use percentage is shown only when at least 70% of the period's can-days are known; otherwise the report says there is not enough history yet and when tracking started. The same rule applies to size figures, CSV, and PDF. Cans that sat in the yard are listed separately from cans that stayed out on a job. The same figures are in the period CSV and PDF. No dollar amounts.

## Backups

**Download backup** is on the Settings page (office login). It downloads one `.tar.gz` with a consistent snapshot of the database (made with SQLite `VACUUM INTO`, safe while the app is running) and the whole `uploads/` folder (photos, scale tickets, signatures). Never copy a live `haul.db` file by hand: the database runs in WAL mode and a raw copy can be torn.

Same file from a script, for a nightly pull job from another computer:

```bash
curl -fsS -H "Authorization: Bearer $BACKUP_TOKEN" -o "haul-$(date +%F).tar.gz" https://YOUR-SITE.onrender.com/api/admin/backup
```

`BACKUP_TOKEN` (16 or more random characters) turns the bearer login on. If it is not set, only a signed-in office session can download, and a bearer header does nothing. Admin sessions always work.

Optional on-disk snapshots: set `BACKUP_NIGHTLY=1` and the app writes `data/backups/haul-YYYY-MM-DD.db` once a night after 2 a.m. Pacific (`BACKUP_HOUR` changes the hour) and keeps the newest 7 (`BACKUP_KEEP`). These are database-only and live on the same disk, so they protect against a bad edit, not a lost disk. Keep off-site copies too.

### Restore by upload (no SSH needed)

`POST /api/admin/restore` takes the backup `.tar.gz` as the raw request body. It needs an admin sign-in or `Authorization: Bearer <BACKUP_TOKEN>`.
It refuses anything over `RESTORE_MAX_MB` (default 200), links, odd file names and databases that fail the integrity check. If all is well it answers 202, parks the file on the disk, and the app restarts itself (Render brings it back automatically; elsewhere start it again). The next start swaps the data in (old data stays in `pre-restore-<time>/`), ends every restored sign-in session, and if `ADMIN_PASSWORD` is set makes it the admin password again, so the old login from the source machine never carries over.

```
curl -sS -X POST --data-binary @haul-backup.tar.gz -H "Content-Type: application/gzip" -H "Authorization: Bearer $BACKUP_TOKEN" https://YOUR-SERVICE.onrender.com/api/admin/restore
```

### Restore from a backup

Every restore moves the current data aside to `pre-restore-<time>/` inside the data folder first, and refuses an archive that is not a valid backup. Nothing is deleted.

**On your own computer or server (app stopped):**

```bash
npm start   # stop it with Ctrl+C first
node scripts/restore-backup.mjs haul-backup-2026-12-09-0215.tar.gz          # uses ./data or $DATA_DIR
node scripts/restore-backup.mjs backup.tar.gz --data-dir=/var/data           # another folder
```

**On Render (disk at /var/data):**

1. Copy the backup onto the disk (SSH key setup is in Render's "SSH" docs): `scp -s haul-backup.tar.gz srv-XXXX@ssh.oregon.render.com:/var/data/restore.tar.gz` (the exact `srv-XXXX@ssh...` text is under the service's Connect > SSH).
2. In the service's Environment tab add `RESTORE_FROM` = `/var/data/restore.tar.gz` and save. Render redeploys.
3. The log shows `RESTORED from /var/data/restore.tar.gz`. Open the site and check your data.
4. Delete the `RESTORE_FROM` variable (it is harmless if left, the archive is renamed to `restore.tar.gz.restored`, but remove it anyway).
5. To undo a restore, restore the backup you took just before (same steps). The replaced files also stay in `/var/data/pre-restore-<time>/`.

## Going live checklist

1. Back up first (Settings > Download backup), even though the script below takes its own.
2. See what would be removed: `node scripts/clear-sample-data.mjs` (a dry run, changes nothing).
3. Stop the app, then `node scripts/clear-sample-data.mjs --apply`. It writes `data/backups/before-clear-sample-<time>.tar.gz` first, removes only rows flagged sample (demo drivers and their PIN logins, customers, jobs, job requests, dump trips, photos and tickets, inspections, defects, notifications, flagged facilities), and keeps every can, size, truck, yard, the DVIR checklist, settings and the office login. Real records that pointed at demo rows are kept and unlinked. Add `--keep-facilities` to keep demo facilities, `--data-dir=...` for another folder.
4. Add your real drivers (Drivers), facilities, and customers. **Customers > Import QuickBooks** takes the customer list from QuickBooks Online (Customers, Export to Excel) or QuickBooks Desktop (Reports > Customer Contact List > Export to Excel), as .csv, .xls or .xlsx. It skips title rows, maps the columns (including Desktop's "Bill to 1-5" lines and Online's "Phone Numbers"), and shows a preview where you fix the mapping and skip or merge duplicates before anything is saved.
5. Open **Yards** and set the real yard address (a fresh install uses the `YARD_*` settings below).

## Deploy to Render

One process, one disk. Never run two copies against the same SQLite file (the Blueprint uses one instance).

**What the app needs**

| Setting | Value |
| --- | --- |
| `ADMIN_PASSWORD` | **Required on the first boot** of an empty disk (8+ characters, not `dispatch`). The app refuses to start without it. Used only to create the office login the first time. |
| `COOKIE_SECURE` | `1` (already set in the Dockerfile and `render.yaml`). Sign-in cookies are HTTPS-only. |
| `DATA_DIR` | `/var/data` (set in the Dockerfile). Must be the persistent disk. |
| `NODE_ENV` | `production` |
| `COMPANY_TZ` | `America/Los_Angeles` |
| `BACKUP_TOKEN` | Optional. Enables bearer-token backup pulls. |
| `BACKUP_NIGHTLY` | Optional. `1` keeps 7 nightly snapshots on the disk. `BACKUP_KEEP`, `BACKUP_HOUR` tune it. |
| `ADMIN_USER` | Optional. Default `admin`. First boot only. |
| `SEED_SAMPLE_DATA` | Optional. `1` loads demo data. Production defaults to clean. |
| `YARD_NAME`, `YARD_ADDRESS`, `YARD_LAT`, `YARD_LNG` | Optional. First boot only. Otherwise set the yard on the Yards page. |
| `RESTORE_FROM` | Only for a restore (see above). |
| `PORT` | Render sets it. The app listens on it. |

A brand-new disk starts with the 3 can sizes, Unit 1, the 19 cans, the DVIR checklist and the office login, and no demo drivers, customers or jobs. To carry over what is on the box today, clear the sample data, download a backup, and restore it onto Render as described above.

**Exact steps (git deploy)**

1. Put the code on GitHub (or GitLab/Bitbucket). `data/` is already ignored, so no customer data is committed:
   ```bash
   git remote add origin git@github.com:YOUR-ORG/haul-it-all-pros.git
   git push -u origin master
   ```
2. In the Render dashboard: **New > Blueprint**, connect the repo, pick the branch. Render reads `render.yaml`: a Docker web service named `haul-it-all-pros`, **Starter** plan, a **1 GB disk mounted at `/var/data`**, health check `/api/health`.
3. When it asks for the secret values, enter `ADMIN_PASSWORD` (and `BACKUP_TOKEN` if you want scripted pulls). Click **Apply**.
4. Wait for the first build (a few minutes) and for the service to show Live. Open the `https://haul-it-all-pros.onrender.com` address and sign in as `admin` with your password.
5. Go to **Yards** and set the yard address, add **Drivers**, import **Customers**.
6. Optional: Settings > Custom Domains to use your own address (Render issues the certificate).
7. Every `git push` to the branch redeploys automatically (turn off `autoDeploy` in `render.yaml` to deploy by hand). A deploy restarts the app for under a minute and keeps the disk.

Without the Blueprint: New > Web Service > Docker, plan Starter, add a disk with mount path `/var/data`, set the Health Check Path to `/api/health`, and add the environment variables above.

Run the same image anywhere: `docker build -t haul-it-all . && docker run -p 3000:3000 -v "$PWD/data:/var/data" -e ADMIN_PASSWORD=choose-one-here haul-it-all` (`COOKIE_SECURE=1` is on, so sign-in needs HTTPS or `-e COOKIE_SECURE=0` for a local test).

## Installing on a phone (PWA)

The app is an installable web app named **Haul It All Pros**, with 192 and 512 px logo icons, a maskable icon, and the charcoal theme color. It meets the install criteria over HTTPS (manifest with name, icons and `start_url`, standalone display, and a service worker). Android Chrome shows "Install app". On iPhone, open the site in Safari, tap Share, then Add to Home Screen. It will not install from plain `http://` (except `localhost`), which is another reason to deploy with the Render HTTPS address.


## Repeat jobs

Office only. On **New job** or **Edit**, set Repeat to every week, every 2 weeks, or every month, with an optional end date. Upcoming jobs are created 12 weeks ahead and show on Dispatch, Jobs, and Calendar. **Repeats** in the menu lists every series so you can pause, change, or stop it.

Changing the customer, site, notes, date, or repeat rule asks whether it is just that date or that date and the ones after it. Status, driver, drag order, and today's can apply to that one job only. Finished jobs are never rewritten. Later jobs copy the customer, site, type, size, and notes. They do not copy photos, tickets, weights, completion, or a reserved can. A repeating swap uses whichever can is on that site when the day comes. If today's can is cleared, it stays cleared. Pause takes upcoming unstarted jobs off the board and the driver's list; Resume puts back the ones from today forward.

Dates follow the company Pacific calendar, including month-end days and daylight saving. If the server was down, missed past dates are not dumped onto the board; today and the weeks ahead are filled in. The same occurrence is never created twice.

## Cancel or delete a load

- **Cancel** is on each stop card (home/dispatch board), the Jobs list, the Edit stop drawer, and the driver stop card. It asks for confirmation and an optional reason.
  A canceled load keeps a red "Canceled" badge in the Jobs list and in customer history. It leaves the boards, look-ahead and the driver's list, is left out of report totals, and its suggested can is released (a finished load's cans are not moved; you get a warning). **Undo cancel** puts it back.
- **Delete** (office only) asks "Delete permanently?". If the load has weight tickets, photos or dump trips it asks a second time. Those records are kept, only unlinked from the load. Time entries and notifications of the load are removed.
- Cancel, undo and delete are queued on the device when offline and sync when the signal returns.

## Job sites and PO #s

Many customers run several jobs at once, each with its own PO #. Each customer can have any number of **job sites**:
name (e.g. "Smith Remodel – 123 Main"), address (geocoded for maps), PO # (optional), site contact and phone, notes, and a status of **Active** or **Closed**.
Closed sites are hidden when booking but stay in history and reports.

- **Add or edit a site** from the customer card (Add site / Edit) or from inside the New job form (+ New site). Both ask only for the name, address and PO # at first.
- **Booking.** Pick the customer, then the site. If the customer has just one active site it is chosen for you. The PO # fills in from the site and can be changed for that one load.
- **The PO # is a snapshot.** The load keeps the PO # (and site name) it was booked with. Changing a site's PO # later does not rewrite old loads. When you change a PO # the app offers to update the site's **open** loads (scheduled or en route, and not ones with their own override); finished loads are never touched.
- **Where it shows.** Board and Jobs cards, the driver's stop card, the load drawer, weight tickets and photos (in history and the lightbox), customer history (grouped by site with the cans there and days on site), ticket search (type a ticket #, a PO # or a site name), the monthly report (customer → site → PO, with its own CSV), and the customer request link (optional PO # field).
- **Cans.** A can dropped for a site is tied to that site until it is picked up, so the customer page can list cans per site.
- Site changes and new loads are saved on the device when offline and sync later, in order. New sites get their id on the device, so replays never duplicate them.

### Upgrading an existing database

The upgrade runs when the server starts (on Render too). It only adds columns, so it is safe to repeat, and nothing is deleted or rewritten:
existing sites become Active with no PO, and a load with no site yet is linked to a customer's site only if its address matches that site's address exactly (ignoring case, punctuation and spacing). Loads keep their own address either way.
A marker in `settings` (`sites_po_backfill_v1`) means the link-up happens once.

To rehearse it on a copy (the source is never changed):

```
node scripts/check-migration.mjs <data-dir-with-haul.db>            # a database from the old version
node scripts/check-migration.mjs <data-dir> --downgrade             # strip the new columns first, then migrate
```

It prints row counts before and after, checks that every existing value is unchanged, and boots a second time to confirm that is a no-op. `npm test` runs this on a legacy-shaped database too.
