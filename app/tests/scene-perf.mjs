// Scene view performance sweep. Opens the dev-only demo page (/scene-demo.html) for every sample
// world on a desktop and a phone profile, optionally with the CPU slowed down 4x and 6x, lets each
// run ~8 s, then reads `window.__scene.stats()` (fps, tier, scale, draw calls, triangles, backend)
// and any console errors, and prints a table. A last pass blocks WebGL to prove the Canvas2D
// fallback draws.
//
// Run (dev server first):
//   npm run dev                                   # serves http://localhost:1420
//   node tests/scene-perf.mjs                     # all fixtures, desktop + phone, no throttle
//   node tests/scene-perf.mjs --throttle          # also 4x and 6x CPU throttling
//   node tests/scene-perf.mjs --fixtures=crypt,village --secs=5 --headed --art=0
//   node tests/scene-perf.mjs --shots=/some/dir  # also save a screenshot of each run
//   BASE=http://localhost:5173 node tests/scene-perf.mjs
//
// Playwright isn't a project dependency. This finds it if it's installed anywhere reachable
// (`npm i --no-save playwright`, or a copy npx already cached: `npx playwright --version` once).
// Chromium must be installed too (`npx playwright install chromium`).
// Without Node Playwright, do the same by hand with the Playwright MCP tools: navigate to
// /scene-demo.html?fixture=<name>&art=1, resize to 1440x900 (or 390x844), wait 8 s, then
// evaluate `window.__scene.stats()` and `window.__scene.errors()`.

import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const arg = (k, d) => {
  const a = process.argv.find((x) => x === `--${k}` || x.startsWith(`--${k}=`));
  return a === undefined ? d : a.includes("=") ? a.split("=")[1] : true;
};
const BASE = process.env.BASE ?? "http://localhost:1420";
const SECS = Number(arg("secs", 8));
const FIXTURES = String(arg("fixtures", "village,crypt,pass,marsh,coast")).split(",");
const THROTTLE = arg("throttle", false) ? [1, 4, 6] : [1];
const ART = String(arg("art", "1"));
const HEADED = !!arg("headed", false);
/** Save a screenshot of every run into this folder. */
const SHOTS = arg("shots", "");

async function loadPlaywright() {
  try {
    return await import("playwright");
  } catch {
    const npx = join(homedir(), ".npm", "_npx");
    for (const d of existsSync(npx) ? readdirSync(npx) : []) {
      const p = join(npx, d, "node_modules", "playwright", "index.mjs");
      if (existsSync(p)) return await import(pathToFileURL(p).href);
    }
    console.error("Playwright not found. Run `npm i --no-save playwright && npx playwright install chromium`, or see the comment at the top of this file.");
    process.exit(2);
  }
}

const PROFILES = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1" },
};

async function run(browser, { fixture, profile, throttle, noWebgl = false }) {
  const ctx = await browser.newContext(PROFILES[profile]);
  const page = await ctx.newPage();
  const errors = [];
  // Failed requests are reported by URL below (a missing favicon isn't the Scene's problem).
  page.on("console", (m) => m.type() === "error" && !m.text().startsWith("Failed to load resource") && errors.push(m.text()));
  page.on("response", (r) => r.status() >= 400 && !r.url().endsWith("favicon.ico") && errors.push(`${r.status()} ${r.url()}`));
  page.on("pageerror", (e) => errors.push(String(e)));
  if (noWebgl) {
    // Pretend the device has no WebGL at all: the Scene must fall back to the Canvas2D raycaster.
    await page.addInitScript(() => {
      const orig = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
        if (/webgl/i.test(type)) return null;
        return orig.call(this, type, ...rest);
      };
      if (typeof OffscreenCanvas !== "undefined") {
        const o = OffscreenCanvas.prototype.getContext;
        OffscreenCanvas.prototype.getContext = function (type, ...rest) {
          if (/webgl/i.test(type)) return null;
          return o.call(this, type, ...rest);
        };
      }
    });
  }
  if (throttle > 1) {
    const cdp = await ctx.newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: throttle });
  }
  const row = { fixture, profile, cpu: `${throttle}x`, webgl: noWebgl ? "off" : "on" };
  try {
    await page.goto(`${BASE}/scene-demo.html?fixture=${fixture}&art=${ART}`, { waitUntil: "load", timeout: 30_000 });
    await page.waitForFunction(() => !!window.__scene, null, { timeout: 15_000 });
    // Half-way through, play a turn so walk tweens and the director run during the measurement.
    await page.waitForTimeout((SECS * 1000) / 2);
    await page.evaluate(() => window.__scene.nextTurn());
    await page.waitForTimeout((SECS * 1000) / 2);
    const s = await page.evaluate(() => window.__scene.stats());
    if (SHOTS) await page.screenshot({ path: join(String(SHOTS), `scene-${fixture}-${profile}-cpu${throttle}${noWebgl ? "-nowebgl" : ""}.png`) });
    Object.assign(row, {
      fps: s.fps, pageFps: s.pageFps, tier: s.tier ?? "-", scale: s.scale?.toFixed?.(2) ?? "-",
      drawCalls: s.drawCalls ?? "-", triangles: s.triangles ?? "-", backend: s.backend ?? "-", source: s.source,
    });
    if (noWebgl && s.backend && s.backend !== "canvas") errors.push(`expected the canvas fallback, got ${s.backend}`);
    const pageErrors = await page.evaluate(() => window.__scene.errors());
    errors.push(...pageErrors);
  } catch (e) {
    errors.push(String(e).split("\n")[0]);
  }
  row.errors = errors.length ? errors.slice(0, 3).join(" | ").slice(0, 160) : "";
  await ctx.close();
  return row;
}

const { chromium } = await loadPlaywright();
const launch = {
  headless: !HEADED,
  // A real GPU path when there is one (headless Chromium otherwise falls back to SwiftShader).
  args: ["--enable-gpu", "--ignore-gpu-blocklist", "--use-angle=default", "--enable-unsafe-swiftshader"],
};
// Playwright's own Chromium if it's downloaded for this version, else the installed Google Chrome.
const browser = await chromium.launch(launch).catch(() => chromium.launch({ ...launch, channel: "chrome" }));
const rows = [];
for (const fixture of FIXTURES)
  for (const profile of Object.keys(PROFILES))
    for (const throttle of THROTTLE) {
      const r = await run(browser, { fixture, profile, throttle });
      rows.push(r);
      console.log(`${fixture.padEnd(8)} ${profile.padEnd(7)} cpu ${r.cpu.padEnd(3)} ${String(r.backend).padEnd(7)} ${String(r.tier).padEnd(7)} ${r.fps ?? "?"} fps${r.errors ? "  ERR " + r.errors : ""}`);
    }
// No WebGL: the Canvas2D fallback must still draw.
for (const profile of Object.keys(PROFILES)) rows.push(await run(browser, { fixture: FIXTURES[0], profile, throttle: 1, noWebgl: true }));
await browser.close();

console.log();
console.table(rows);
const bad = rows.filter((r) => r.errors);
if (bad.length) {
  console.log(`${bad.length} run(s) had errors.`);
  process.exitCode = 1;
}
