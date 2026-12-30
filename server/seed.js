import fs from "node:fs";
import path from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { COMPANY, addDays, companyToday, hashSecret, nowIso } from "./util.js";
import { sampleCard } from "./png.js";

const YARD = {
  address: COMPANY.yardAddress,
  lat: COMPANY.yardLat,
  lng: COMPANY.yardLng,
};

const PLACES = {
  capitol: { address: "400 E 11th Ave, Denver, CO 80203", lat: 39.733615, lng: -104.981499 },
  rino: { address: "3455 Ringsby Ct, Denver, CO 80216", lat: 39.7718067, lng: -104.9821934 },
  highlands: { address: "3400 Tejon St, Denver, CO 80211", lat: 39.764584, lng: -105.0109892 },
  cherry: { address: "201 University Blvd, Denver, CO 80206", lat: 39.7198153, lng: -104.9598461 },
  washpark: { address: "600 S Downing St, Denver, CO 80209", lat: 39.705548, lng: -104.973267 },
  aurora: { address: "15400 E 32nd Ave, Aurora, CO 80011", lat: 39.7618507, lng: -104.8090848 },
  baker: { address: "100 S Broadway, Denver, CO 80209", lat: 39.714655, lng: -104.98742 },
  colfax: { address: "900 E Colfax Ave, Denver, CO 80218", lat: 39.7397927, lng: -104.9761807 },
  sixteenth: { address: "500 16th St, Denver, CO 80202", lat: 39.7435723, lng: -104.9912263 },
  east: { address: "3500 S Gun Club Rd, Aurora, CO 80018", lat: 39.7158094, lng: -104.7160826 },
  north: { address: "5200 E 72nd Ave, Commerce City, CO 80022", lat: 39.8271563, lng: -104.9024154 },
  valverde: { address: "2500 W Alameda Ave, Denver, CO 80219", lat: 39.7109601, lng: -105.0171441 },
  wewatta: { address: "1550 Wewatta St, Denver, CO 80202", lat: 39.7526187, lng: -105.002321 },
  mississippi: { address: "4100 E Mississippi Ave, Denver, CO 80246", lat: 39.6966603, lng: -104.9395729 },
  santafe: { address: "1200 S Santa Fe Dr, Denver, CO 80223", lat: 39.6945444, lng: -104.9920666 },
  sunnyside: { address: "2899 W 44th Ave, Denver, CO 80211", lat: 39.776723, lng: -105.023846 },
  blake: { address: "1625 Blake St, Denver, CO 80202", lat: 39.7511666, lng: -104.9988938 },
};

const CHECKLIST = [
  ["item-brakes", "Service brakes", "Pedal pressure holds and the truck does not pull"],
  ["item-parking", "Parking brake", "Sets and holds on a grade"],
  ["item-tires", "Tires and wheels", "Tread, pressure, lug nuts, no cuts or bulges"],
  ["item-lights", "Lights and reflectors", "Head, tail, brake, turn, markers, and plate light"],
  ["item-horn", "Horn", "Audible from the cab"],
  ["item-mirrors", "Mirrors", "Clean, tight, and a full view"],
  ["item-wipers", "Windshield and wipers", "Glass clear, blades wipe, washer works"],
  ["item-fluids", "Fluids", "Oil, coolant, and hydraulic fluid. No fresh leaks"],
  ["item-hoist", "Hoist and hydraulics", "Cylinders, hoses, no drift, controls respond"],
  ["item-cables", "Cables and chains", "Hoist cable, container chains, hooks not stretched"],
  ["item-tarp", "Tarp and tie-downs", "Tarp intact, straps on the truck"],
  ["item-extinguisher", "Fire extinguisher", "Charged, pin intact, mounted in reach"],
  ["item-alarm", "Backup alarm", "Sounds in reverse"],
  ["item-steering", "Steering and suspension", "No excess play, springs and mounts intact"],
  ["item-emergency", "Emergency gear", "Triangles or flares, and the accident packet"],
];

export function seedIfEmpty(db, uploadDir) {
  const count = db.prepare("SELECT COUNT(*) AS n FROM trucks").get().n;
  if (count > 0) return;

  const today = companyToday();
  const yesterday = addDays(today, -1);
  const tomorrow = addDays(today, 1);
  const stamp = nowIso();
  const since = (days) => addDays(today, -days);

  const production = process.env.NODE_ENV === "production";
  const adminUser = process.env.ADMIN_USER || "admin";
  const adminPassword = process.env.ADMIN_PASSWORD || "dispatch";
  if (production && (!process.env.ADMIN_PASSWORD || adminPassword.length < 8 || adminPassword.toLowerCase() === "dispatch")) {
    console.error(
      "FIRST BOOT STOPPED: this is a brand new database and ADMIN_PASSWORD is not set (or is too weak).\n" +
      "Set the ADMIN_PASSWORD environment variable to a strong password of at least 8 characters, then start again.",
    );
    process.exit(1);
  }
  // Sample drivers, jobs, customers and facilities are for demos and tests only.
  // Production starts clean unless SEED_SAMPLE_DATA=1. Development and tests default to sample data.
  const withSample = process.env.SEED_SAMPLE_DATA ? process.env.SEED_SAMPLE_DATA === "1" : !production;
  const pinMaria = hashSecret("1234");
  const pinDerek = hashSecret("2345");
  const pinAisha = hashSecret("3456");
  const pinPat = hashSecret("4567");
  const adminHash = hashSecret(adminPassword);

  const insertSize = db.prepare(
    "INSERT INTO sizes (id, yards, label, active, sort_order, updated_at) VALUES (?, ?, ?, 1, ?, ?)",
  );
  const insertTruck = db.prepare(
    "INSERT INTO trucks (id, name, type, status, notes, sample, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?)",
  );
  const insertDriver = db.prepare(
    "INSERT INTO drivers (id, name, phone, truck_id, active, pin_hash, sample, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)",
  );
  const insertUser = db.prepare(
    "INSERT INTO users (id, role, username, name, password_hash, driver_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  const insertFacility = db.prepare(
    `INSERT INTO facilities (
      id, name, address, phone, hours, materials, notes, lat, lng, active, sample, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?)`,
  );
  const insertDumpster = db.prepare(
    `INSERT INTO dumpsters (
      id, number, size_id, status, customer_name, address, lat, lng, facility_id, location_since, notes, sample, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
  );
  const insertJob = db.prepare(
    `INSERT INTO jobs (
      id, customer_name, customer_phone, address, lat, lng, job_type, size_id,
      scheduled_date, notes, driver_notes, driver_id, truck_id, dumpster_id, facility_id,
      status, route_order, effect_applied, completed_at, sample, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
  );
  const insertTrip = db.prepare(
    `INSERT INTO dump_trips (
      id, trip_date, facility_id, dumpster_id, job_id, tonnage, notes, created_by, sample, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
  );
  const insertItem = db.prepare(
    "INSERT INTO checklist_items (id, label, details, sort_order, active, updated_at) VALUES (?, ?, ?, ?, 1, ?)",
  );
  const insertInspection = db.prepare(
    `INSERT INTO inspections (
      id, truck_id, driver_id, inspection_date, odometer, notes, signature_name, signature_file, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
  );
  const insertResult = db.prepare(
    "INSERT INTO inspection_results (id, inspection_id, item_id, result, note) VALUES (?, ?, ?, 'pass', '')",
  );
  const insertAttachment = db.prepare(
    `INSERT INTO attachments (
      id, kind, job_id, dumpster_id, inspection_id, dump_trip_id, caption, photo_label,
      ticket_number, facility_id, gross_lb, tare_lb, net_lb, ticket_fee, filename, mime, byte_size,
      created_by, sample, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'image/png', ?, 'user-admin', 1, ?)`,
  );

  // Owner's painted numbers. 20-yard cans use the 21- prefix. 15-03 and 21-14 are not in the fleet.
  const yardCan = (number, sizeId, days, note) => [number, sizeId, "in_yard", "", YARD, null, since(days), note];
  const cans = [
    yardCan("15-00", "size-15", 2, "In the yard. 15 yard."),
    yardCan("15-01", "size-15", 4, "In the yard. Staged for the Cherry Creek drop."),
    yardCan("15-02", "size-15", 6, "In the yard. On tomorrow's Valverde pickup once it is delivered."),
    ...Array.from({ length: 14 }, (_, index) => {
      const number = `21-${String(index).padStart(2, "0")}`;
      return yardCan(number, "size-20", (index % 8) + 1, "In the yard. 20 yard. The painted number uses the 21- prefix.");
    }),
    yardCan("30-00", "size-30", 5, "In the yard. 30 yard. On today's Highlands swap once it is dropped."),
    yardCan("30-01", "size-30", 8, "In the yard. 30 yard. On tomorrow's clinic drop."),
  ];

  const jobs = [
    job("job-capitol", "Capitol Hill Remodel", "(303) 555-0174", PLACES.capitol, "straight_pickup", "size-15", today,
      "Sample job. Final pickup of can 15-00. It goes to East Dump, then back to the yard.", "",
      "driver-maria", "truck-1", "dump-15-00", "fac-east", "scheduled", 0, 0, null),
    job("job-rino", "RiNo Buildout", "(303) 555-0188", PLACES.rino, "dropoff", "size-20", today,
      "Sample job. Place 21-01 on the alley side, not the street.", "",
      "driver-maria", "truck-1", "dump-21-01", null, "en_route", 1, 0, null),
    job("job-highlands", "Highlands Kitchen", "(303) 555-0133", PLACES.highlands, "pickup_return", "size-30", today,
      "Sample job. Dump can 30-00 and bring the same can back. They cook tonight.", "",
      "driver-maria", "truck-1", "dump-30-00", "fac-east", "scheduled", 2, 0, null),
    job("job-cherry", "Cherry Creek Dental", "(303) 555-0160", PLACES.cherry, "dropoff", "size-15", today,
      "Sample job. Suite remodel. Gate code 4412.", "",
      "driver-derek", "truck-1", "dump-15-01", null, "scheduled", 0, 0, null),
    job("job-wash", "Wash Park Cleanout", "(303) 555-0191", PLACES.washpark, "hourly", null, today,
      "Sample job. Truck hired by the hour. No can. Rate is only a note, not a bill.", "",
      "driver-derek", "truck-1", null, "fac-north", "scheduled", 1, 0, null),
    job("job-aurora", "Aurora Warehouse", "(303) 555-0128", PLACES.aurora, "straight_pickup", "size-20", today,
      "Sample job. Confirm can 21-08. Call 10 minutes out.", "",
      "driver-derek", "truck-1", "dump-21-08", "fac-east", "scheduled", 2, 0, null),
    job("job-baker", "Baker Office Rehab", "(303) 555-0155", PLACES.baker, "swap", "size-20", today,
      "Sample job. Pull can 21-04, leave empty can 21-05. Full can ends in the yard.", "",
      "driver-aisha", "truck-1", "dump-21-04", "fac-east", "scheduled", 0, 0, null),
    job("job-sunny", "Sunnyside Duplex", "(303) 555-0170", PLACES.sunnyside, "straight_pickup", "size-20", today,
      "Sample job. Confirm can 21-02. It is on the north side once dropped.", "",
      "driver-aisha", "truck-1", "dump-21-02", "fac-north", "scheduled", 1, 0, null),
    job("job-colfax", "Colfax Apartment Cleanout", "(303) 555-0148", PLACES.colfax, "hourly", null, today,
      "Sample job. Called this morning. No driver yet.", "",
      null, null, null, null, "scheduled", 0, 0, null),
    job("job-16th", "16th Street Retail", "(303) 555-0122", PLACES.sixteenth, "dropoff", "size-20", today,
      "Sample job. Needs a 20 yard and a driver. Loading dock closes at 3.", "",
      null, null, null, null, "scheduled", 1, 0, null),
    job("job-virginia", "Virginia Village Clinic", "(303) 555-0182", PLACES.mississippi, "dropoff", "size-30", tomorrow,
      "Sample job. Tomorrow morning, before patients arrive.", "",
      "driver-maria", "truck-1", "dump-30-01", null, "scheduled", 0, 0, null),
    job("job-valverde", "Valverde Remodel", "(303) 555-0119", PLACES.valverde, "straight_pickup", "size-15", tomorrow,
      "Sample job. They texted that the 15 is full.", "",
      "driver-derek", "truck-1", "dump-15-02", "fac-east", "scheduled", 0, 0, null),
    job("job-overland", "Overland Garage Clear-out", "(303) 555-0164", PLACES.santafe, "hourly", null, tomorrow,
      "Sample job. Tomorrow, still unassigned.", "",
      null, null, null, null, "scheduled", 0, 0, null),
  ];

  db.exec("BEGIN");
  try {
    insertSize.run("size-15", 15, "15 yard", 15, stamp);
    insertSize.run("size-20", 20, "20 yard", 20, stamp);
    insertSize.run("size-30", 30, "30 yard", 30, stamp);

    insertTruck.run("truck-1", "Unit 1", "Roll-off", "available", "The company's roll-off truck.", stamp);
    db.prepare(
      `UPDATE trucks SET registration_expires=?, insurance_expires=?, inspection_expires=?,
        oil_interval_miles=3000, service_interval_miles=10000, last_oil_odometer=80000, last_oil_at=?,
        last_service_odometer=78000, last_service_at=? WHERE id='truck-1'`,
    ).run(addDays(today, 12), addDays(today, 120), addDays(today, -5), addDays(today, -80), addDays(today, -200));

    if (withSample) {
    insertDriver.run("driver-maria", "Maria Santos", "(303) 555-0142", "truck-1", 1, pinMaria, stamp);
    insertDriver.run("driver-derek", "Derek Alvarez", "(303) 555-0198", null, 1, pinDerek, stamp);
    insertDriver.run("driver-aisha", "Aisha Rahman", "(303) 555-0166", null, 1, pinAisha, stamp);
    insertDriver.run("driver-pat", "Pat Nguyen", "(303) 555-0110", null, 0, pinPat, stamp);
    insertUser.run("user-maria", "driver", null, "Maria Santos", pinMaria, "driver-maria", stamp);
    insertUser.run("user-derek", "driver", null, "Derek Alvarez", pinDerek, "driver-derek", stamp);
    insertUser.run("user-aisha", "driver", null, "Aisha Rahman", pinAisha, "driver-aisha", stamp);
    insertUser.run("user-pat", "driver", null, "Pat Nguyen", pinPat, "driver-pat", stamp);
    }
    insertUser.run("user-admin", "admin", adminUser, "Yard Office", adminHash, null, stamp);

    if (withSample) {
    insertFacility.run(
      "fac-east",
      "Sample — East Dump",
      PLACES.east.address,
      "(303) 555-0190",
      "Mon–Fri 7:00–17:00, Sat 7:00–12:00",
      "Construction debris, household junk, yard waste. No hazardous waste, liquids, or tires.",
      "Sample facility. Posted gate rate is about $58 a ton, $25 minimum. Not a customer charge.",
      PLACES.east.lat,
      PLACES.east.lng,
      stamp,
    );
    insertFacility.run(
      "fac-north",
      "Sample — North Transfer",
      PLACES.north.address,
      "(303) 555-0177",
      "Mon–Sat 6:30–16:30",
      "Household trash and construction debris. No appliances with freon.",
      "Sample facility. Posted gate rate is about $64 a ton.",
      PLACES.north.lat,
      PLACES.north.lng,
      stamp,
    );
    }

    for (const [number, sizeId, status, customer, place, facilityId, locationSince, notes] of cans) {
      insertDumpster.run(
        `dump-${number}`,
        number,
        sizeId,
        status,
        customer,
        place.address,
        place.lat,
        place.lng,
        facilityId,
        locationSince,
        notes,
        stamp,
      );
    }

    const setToken = db.prepare("UPDATE jobs SET request_token = ? WHERE id = ?");
    if (withSample) {
    for (const row of jobs) {
      insertJob.run(...row, stamp, stamp);
      setToken.run(randomBytes(9).toString("hex"), row[0]);
    }
    // Sample placement pin for the driver's current drop-off. Does not change the address coordinates.
    db.prepare("UPDATE jobs SET placement_lat = ?, placement_lng = ?, placement_note = ? WHERE id = 'job-rino'")
      .run(39.77192, -104.98205, "Alley side, not the street");

    insertTrip.run(
      "trip-capitol",
      today,
      "fac-east",
      "dump-15-00",
      "job-capitol",
      1.8,
      "Sample trip log only. Can 15-00 is still in the yard.",
      "user-maria",
      stamp,
    );

    }

    CHECKLIST.forEach(([id, label, details], index) => {
      insertItem.run(id, label, details, (index + 1) * 10, stamp);
    });

    if (withSample) {

    insertInspection.run(
      "insp-yesterday",
      "truck-1",
      "driver-maria",
      yesterday,
      84150,
      "Sample inspection from yesterday. All items passed.",
      "Maria Santos",
      stamp,
      stamp,
    );
    for (const [id] of CHECKLIST) insertResult.run(randomUUID(), "insp-yesterday", id);

    const photoCan = sampleCard({
      title: "CAN 21-04",
      lines: ["BAKER OFFICE", "STREET SIDE", "BEFORE SWAP"],
      accent: [29, 93, 140],
    });
    const photoJob = sampleCard({
      title: "PICKUP PHOTO",
      lines: ["CAPITOL HILL", "CAN 15-00", "AS FOUND"],
      accent: [28, 122, 74],
    });
    const ticket = sampleCard({
      title: "SCALE TICKET",
      lines: ["TICKET SAMPLE-1001", "GROSS 28400 LB", "TARE 10200  NET 18200", "FEE 96.00 AT EAST DUMP"],
      accent: [161, 92, 7],
    });
    const photoName = "sample-can-20-04.png";
    const jobName = "sample-job-capitol.png";
    const ticketName = "sample-ticket-capitol.png";
    fs.writeFileSync(path.join(uploadDir, photoName), photoCan);
    fs.writeFileSync(path.join(uploadDir, jobName), photoJob);
    fs.writeFileSync(path.join(uploadDir, ticketName), ticket);

    insertAttachment.run(
      "att-can-21-04", "photo", null, "dump-21-04", null, null,
      "Sample photo. Can at Baker Office, street side.", "before",
      "", null, null, null, null, null, photoName, photoCan.length, stamp,
    );
    insertAttachment.run(
      "att-job-capitol", "photo", "job-capitol", "dump-15-00", null, null,
      "Sample photo. Can as found before pickup.", "before",
      "", null, null, null, null, null, jobName, photoJob.length, stamp,
    );
    insertAttachment.run(
      "att-ticket-capitol", "weight_ticket", "job-capitol", null, null, "trip-capitol",
      "Sample scale ticket from East Dump.", "",
      "SAMPLE-1001", "fac-east", 28400, 10200, 18200, 96, ticketName, ticket.length, stamp,
    );

    const insertCustomer = db.prepare(
      `INSERT INTO customers (id, name, company, contact, phone, mobile, email, billing_address, notes, sample, created_at, updated_at)
       VALUES (?, ?, '', '', ?, '', '', ?, 'Sample customer', 1, ?, ?)`,
    );
    const insertSite = db.prepare(
      "INSERT INTO customer_sites (id, customer_id, label, address, notes) VALUES (?, ?, 'Job site', ?, '')",
    );
    const linkJob = db.prepare("UPDATE jobs SET customer_id = ? WHERE id = ?");
    const seen = new Map();
    for (const row of jobs) {
      const name = row[1];
      const phone = row[2];
      const address = row[3];
      const jobId = row[0];
      if (!seen.has(name)) {
        const id = `cust-${jobId}`;
        insertCustomer.run(id, name, phone, address, stamp, stamp);
        insertSite.run(`site-${jobId}`, id, address);
        seen.set(name, id);
      } else {
        insertSite.run(`site-${jobId}`, seen.get(name), address);
      }
      linkJob.run(seen.get(name), jobId);
    }
    db.prepare("UPDATE jobs SET hourly_rate=125, timer_status='running' WHERE id='job-wash'").run();
    db.prepare("INSERT INTO time_segments (id, job_id, started_at, ended_at) VALUES ('seg-wash', 'job-wash', ?, NULL)").run(new Date(Date.now() - 75 * 60000).toISOString());
    db.prepare(
      `INSERT INTO defects (id, truck_id, inspection_id, item_label, status, notes, opened_by, opened_at, repair_notes)
       VALUES ('defect-alarm', 'truck-1', 'insp-yesterday', 'Backup alarm', 'open', 'Sample. Did not sound in reverse yesterday.', 'user-maria', ?, '')`,
    ).run(stamp);
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

function job(id, customer, phone, place, type, sizeId, date, notes, driverNotes, driver, truck, dumpster, facility, status, order, effect, completed) {
  return [
    id, customer, phone, place.address, place.lat, place.lng, type, sizeId, date, notes, driverNotes,
    driver, truck, dumpster, facility, status, order, effect, completed,
  ];
}
