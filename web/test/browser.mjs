import { chromium } from "playwright-core";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const candidates = [
  process.env.CHROME,
  path.join(process.env.HOME || "", ".cache/ms-playwright/chromium-1255/chrome-linux64/chrome"),
  "/usr/bin/chromium",
  "/usr/bin/google-chrome",
].filter(Boolean);
const chrome = candidates.find((p) => fs.existsSync(p));
if (!chrome) {
  console.log("Kein Chromium gefunden. Setze CHROME=/pfad/zu/chrome.");
  process.exit(2);
}
const url = "file://" + path.resolve(__dirname, "../index.html");

const browser = await chromium.launch({
  executablePath: chrome,
  headless: true,
  args: ["--no-sandbox", "--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
const logs = [];
page.on("console", (m) => logs.push(`${m.type()}: ${m.text()}`));
page.on("pageerror", (e) => logs.push(`PAGEERROR: ${e.message}`));
await page.goto(url, { waitUntil: "load" });
try {
  await page.waitForFunction(() => {
    const t = document.querySelector("#statusLeft")?.textContent || "";
    return t.includes("Bauteile") && !t.includes("Berechne");
  }, { timeout: 60000 });
} catch (e) {
  console.log("WAIT TIMEOUT");
}
await page.waitForTimeout(1500);
const info = await page.evaluate(() => ({
  status: document.querySelector("#statusLeft")?.textContent,
  statusRight: document.querySelector("#statusRight")?.textContent,
  partCount: document.querySelector("#partCount")?.textContent,
  parts: [...document.querySelectorAll(".part-row .part-name")].slice(0, 6).map(e => e.textContent),
  summary: document.querySelector("#summary")?.innerText.slice(0, 500),
  canvas: !!document.querySelector("canvas"),
  canvasSize: (() => { const c = document.querySelector("canvas"); return c ? [c.width, c.height] : null; })(),
  webgl: (() => { const c = document.querySelector("canvas"); const gl = c?.getContext("webgl2") || c?.getContext("webgl"); return gl ? gl.getParameter(gl.VERSION) : null; })(),
  error: document.querySelector("#errorCard")?.hidden === false ? document.querySelector("#errorText")?.textContent : null,
  progressHidden: document.querySelector("#progress")?.hidden,
}));
console.log(JSON.stringify(info, null, 2));
console.log("console logs:", logs.length);
for (const l of logs.slice(0, 40)) console.log(" ", l);
await page.screenshot({ path: path.resolve(__dirname, "screen.png"), fullPage: false });
await page.locator(".part-row").nth(2).click();
await page.waitForTimeout(800);
await page.screenshot({ path: path.resolve(__dirname, "screen-part.png"), fullPage: false });
// Explode + wireframe
await page.evaluate(() => {
  const r = document.querySelector('#cfg-explode');
  if (r) { r.value = '80'; r.dispatchEvent(new Event('input', { bubbles: true })); }
});
await page.waitForTimeout(600);
await page.screenshot({ path: path.resolve(__dirname, "screen-explode.png"), fullPage: false });
console.log("final logs:", logs.length);
for (const l of logs.slice(-10)) console.log(" ", l);
await browser.close();
