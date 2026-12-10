// Temporary: screenshots of the "Piano della giornata" with Nic's real data (removed before merge).
import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
mkdirSync("shots", { recursive: true });
const b = await chromium.launch();
for (const [name, vp] of [["desk", { width: 1300, height: 900 }], ["phone", { width: 400, height: 860 }]]) {
  const p = await b.newPage({ viewport: vp, deviceScaleFactor: 2 });
  const t = Date.now();
  await p.goto("http://localhost:3000/?u=nic.cariglia", { timeout: 600_000, waitUntil: "domcontentloaded" });
  await p.getByRole("button", { name: "Piano della giornata" }).click({ timeout: 600_000 });
  await p.locator(".plansum").waitFor({ timeout: 600_000 });
  console.log(name, "loaded in", (Date.now() - t) / 1000, "s");
  await p.waitForTimeout(3000);
  await p.screenshot({ path: `shots/${name}-1-riepilogo.png` });
  writeFileSync(`shots/${name}-testo.txt`, await p.locator(".plan").innerText());
  const cards = p.locator(".plan article");
  const n = await cards.count();
  for (let i = 0; i < n; i++) await cards.nth(i).screenshot({ path: `shots/${name}-${i + 2}.png` });
  await p.close();
}
await b.close();
