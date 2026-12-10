import fs from "node:fs";
const qbCsv = fs.readFileSync("/tmp/qb/customers.csv", "utf8");
import puppeteer from "puppeteer-core";

const out = "/opt/cursor/artifacts";
fs.mkdirSync(out, { recursive: true });
const base = "http://127.0.0.1:3000";
const shots = [];

const browser = await puppeteer.launch({
  executablePath: "/usr/bin/google-chrome",
  headless: "new",
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
const page = await browser.newPage();

async function shot(name, fullPage = false) {
  const path = `${out}/${name}.png`;
  await page.screenshot({ path, fullPage });
  shots.push(path);
  console.log("saved", path);
}

async function goto(url, text) {
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20000 });
  await page.waitForFunction((needle) => document.body.innerText.includes(needle), { timeout: 15000 }, text);
}

async function loginOffice() {
  await page.goto(base, { waitUntil: "domcontentloaded", timeout: 20000 });
  await new Promise((r) => setTimeout(r, 800));
  await page.click("button[type=submit]");
  await page.waitForFunction(() => document.body.innerText.includes("Add stop"), { timeout: 15000 });
}

await loginOffice();
await page.evaluate(async () => {
  const dropped = new Date(Date.now() - 6 * 86400000).toISOString();
  const started = new Date(Date.now() - 20 * 86400000).toISOString();
  await fetch("/api/dumpsters/dump-21-04", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      status: "on_site",
      customerName: "Baker Office Rehab",
      address: "100 S Broadway, Denver, CO 80209",
      droppedAt: dropped,
      rentalStartedAt: started,
      locationSince: started.slice(0, 10),
    }),
  });
  await fetch("/api/jobs/job-wash", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ hourlyRate: 125 }),
  });
});

await page.setViewport({ width: 1440, height: 900 });
await goto(base, "Add stop");
await shot("desktop_dispatch_board", true);

await page.setViewport({ width: 390, height: 844 });
await page.goto(base, { waitUntil: "domcontentloaded", timeout: 20000 });
await new Promise((r) => setTimeout(r, 600));
await shot("phone_dispatch_board", true);
await page.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent.includes("Add stop"))?.click());
await page.waitForFunction(() => document.body.innerText.includes("Drop Off"));
await shot("phone_quick_add", true);

await page.setViewport({ width: 1440, height: 900 });
await goto(`${base}/dumpsters`, "15-00");
await shot("desktop_dumpster_inventory", true);
await page.setViewport({ width: 390, height: 844 });
await shot("phone_dumpster_inventory", true);

await page.setViewport({ width: 1440, height: 900 });
await page.goto(`${base}/map`, { waitUntil: "domcontentloaded", timeout: 20000 });
await new Promise((r) => setTimeout(r, 2500));
await shot("desktop_map");
await page.setViewport({ width: 390, height: 844 });
await shot("phone_map");

await page.setViewport({ width: 1440, height: 900 });
await goto(`${base}/trucks`, "Backup alarm");
await shot("desktop_truck_maintenance", true);

await page.setViewport({ width: 390, height: 844 });
await goto(`${base}/customers`, "Import QuickBooks");
await shot("phone_customers", true);
await page.evaluate((text) => {
  const input = document.querySelector("input[type=file]");
  const file = new File([text], "customers.csv", { type: "text/csv" });
  const transfer = new DataTransfer();
  transfer.items.add(file);
  input.files = transfer.files;
  input.dispatchEvent(new Event("change", { bubbles: true }));
}, qbCsv);
await page.waitForFunction(() => document.body.innerText.includes("Peak Roofing") || document.body.innerText.includes("Could not") || document.body.innerText.includes("header"), { timeout: 20000 });
await shot("phone_quickbooks_import_preview", true);

await page.setViewport({ width: 1280, height: 900 });
await goto(`${base}/jobs`, "Capitol Hill");
await page.evaluate(() => {
  const buttons = [...document.querySelectorAll("button")];
  const open = buttons.find((b) => b.textContent === "Open" && b.closest("article")?.innerText.includes("Capitol Hill"));
  open?.click();
});
await page.waitForFunction(() => document.body.innerText.includes("Photos and tickets"));
const thumb = await page.$(".gallery button");
if (thumb) {
  await thumb.click();
  await page.waitForSelector(".lightbox");
}
await shot("desktop_weight_ticket");

await goto(base, "Sign out");
await page.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent === "Sign out")?.click());
await page.waitForFunction(() => document.body.innerText.includes("Maria Santos"));
await page.setViewport({ width: 390, height: 844 });
await page.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent.includes("Maria Santos"))?.click());
await page.waitForFunction(() => document.body.innerText.includes("Pre-trip") || document.body.innerText.includes("Service brakes"), { timeout: 15000 });
await shot("phone_driver_pretrip_gate");
await page.evaluate(() => window.scrollTo(0, 700));
await shot("phone_pretrip_checklist");

await goto(base, "Sign out");
await page.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent === "Sign out")?.click());
await page.waitForFunction(() => document.body.innerText.includes("Derek Alvarez"));
await page.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent.includes("Derek Alvarez"))?.click());
await page.waitForFunction(() => document.body.innerText.includes("Timer") || document.body.innerText.includes("Wash Park"), { timeout: 15000 });
await page.evaluate(() => {
  const el = [...document.querySelectorAll("h2, strong")].find((n) => n.textContent.includes("Timer") || n.textContent.includes("Wash Park"));
  el?.scrollIntoView({ block: "center" });
});
await shot("phone_hourly_timer");

await browser.close();
console.log(JSON.stringify(shots, null, 2));
