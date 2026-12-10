// Temporary: screenshots of the live "Piano della giornata" (Nic's real data).
import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
const URL = "https://sorare-lineup-builder-five.vercel.app/?u=nic.cariglia";
mkdirSync("shots", { recursive: true });
let t = Date.now();
const r = await fetch("https://sorare-lineup-builder-five.vercel.app/api/plan?slug=football-11-15-dec-2026", { signal: AbortSignal.timeout(300_000) });
const body = await r.text();
console.log("api/plan", r.status, (Date.now() - t) / 1000, "s", body.slice(0, 300));
const b = await chromium.launch();
for (const [name, vp] of [["desk", { width: 1300, height: 900 }], ["phone", { width: 400, height: 860 }]]) {
  const p = await b.newPage({ viewport: vp, deviceScaleFactor: 2 });
  t = Date.now();
  await p.goto(URL, { timeout: 300_000, waitUntil: "domcontentloaded" });
  await p.getByRole("button", { name: "Piano della giornata" }).click({ timeout: 300_000 });
  await p.locator(".plansum").waitFor({ timeout: 300_000 });
  console.log(name, "loaded in", (Date.now() - t) / 1000, "s");
  await p.waitForTimeout(3000);
  await p.locator(".plansum").screenshot({ path: `shots/${name}-1-riepilogo.png` });
  writeFileSync(`shots/${name}-testo.txt`, await p.locator(".plan").innerText());
  const cards = p.locator(".plan article");
  const n = await cards.count();
  for (let i = 0; i < n; i++) await cards.nth(i).screenshot({ path: `shots/${name}-${i + 2}.png` });
  await p.close();
}
await b.close();
