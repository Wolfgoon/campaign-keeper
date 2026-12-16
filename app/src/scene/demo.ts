// The Scene view's dev-only demo page (/scene-demo.html under `npm run dev`). It mounts Scene.svelte
// full-window on the sample worlds in fixtures.ts, with a small bar to pick a world, step a turn,
// toggle art and change time and weather. URL params deep-link for tests:
//   ?fixture=crypt&art=1&quality=low&time=night&weather=rain
//   ?fixture=all  tours every world: each one's opening reply, then its next turns, then the next
//                 world (genre worlds first). &turns=2 plays more turns per world, &loop=0 stops after one round.
// `window.__scene` drives it from automation (tests/scene-perf.mjs): setFixture, nextTurn, tour(),
// stopTour(), busy() (is the director still showing something?), stats(), acts(), errors().

import { mount, unmount } from "svelte";
import "../app.css";
import Scene from "../views/Scene.svelte";
import { FIXTURES, GENRES, nextTurn, withArt } from "./fixtures";
import { liveProps } from "./demo-props.svelte";
import type { EngineStats, QualityTier, TileMapView, TimeOfDay, Weather } from "./types";

const params = new URLSearchParams(location.search);
const touringAtStart = params.get("fixture") === "all";
/** Tour order: the genre worlds, then the classic fantasy ones. */
const TOUR = [...GENRES, ...Object.keys(FIXTURES).filter((k) => !GENRES.includes(k))];
let fixture = FIXTURES[params.get("fixture") ?? ""] ? params.get("fixture")! : touringAtStart ? TOUR[0] : "village";
let art = params.get("art") !== "0";
const quality = (params.get("quality") ?? "auto") as QualityTier | "auto";
let timeOverride = (params.get("time") ?? "") as TimeOfDay | "";
let weatherOverride = (params.get("weather") ?? "") as Weather | "";

let base: TileMapView = FIXTURES[fixture].make();
const acts: string[] = [];
const errors: string[] = [];
window.addEventListener("error", (e) => errors.push(String(e.message)));
window.addEventListener("unhandledrejection", (e) => errors.push(String(e.reason)));

// --- The bar --------------------------------------------------------------------------------

const css = document.createElement("style");
css.textContent = `
  html, body { margin: 0; height: 100%; overflow: hidden; background: #07070b; color: var(--ink); font: 13px var(--ui); }
  #bar { position: fixed; top: 0; left: 0; right: 0; z-index: 50; display: flex; flex-wrap: wrap; gap: 6px; align-items: center;
         padding: 6px 10px; background: rgb(10 14 12 / 85%); border-bottom: 1px solid var(--line); }
  #bar select, #bar button { font: inherit; padding: 3px 8px; width: auto; }
  #bar .grow { flex: 1; }
  #bar .log { max-width: 40vw; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--gold); }
  #bar .stats { font: 11px var(--mono); color: var(--ink-2); }
  #stage { position: fixed; inset: 38px 0 0 0; display: flex; flex-direction: column; }
  @media (max-width: 700px) { #bar { gap: 4px; padding: 4px 6px; } #bar .stats { display: none; } #bar .log { max-width: 90vw; } }
`;
document.head.append(css);

const bar = document.getElementById("bar")!;
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] => {
  const n = Object.assign(document.createElement(tag), props) as HTMLElementTagNameMap[K];
  n.append(...kids);
  return n;
};
const options = (sel: HTMLSelectElement, list: [string, string][], value: string) => {
  for (const [v, t] of list) sel.append(el("option", { value: v, textContent: t, selected: v === value }));
  return sel;
};

const pickFixture = options(el("select", { title: "Sample world" }), Object.entries(FIXTURES).map(([k, f]) => [k, f.title]), fixture);
pickFixture.onchange = () => setFixture(pickFixture.value);
const next = el("button", { textContent: "⏭ Next turn", onclick: () => api.nextTurn() });
const artBox: HTMLInputElement = el("input", { type: "checkbox", checked: art });
artBox.onchange = () => api.setArt(artBox.checked);
const pickTime = options(el("select", { title: "Time of day" }), [["", "time: fixture"], ["dawn", "dawn"], ["day", "day"], ["dusk", "dusk"], ["night", "night"]], timeOverride);
pickTime.onchange = () => api.setTime(pickTime.value as TimeOfDay | "");
const WEATHERS: Weather[] = ["clear", "rain", "fog", "snow", "storm", "sandstorm", "blizzard", "ash", "wind", "leaves", "embers", "spores"];
const pickWeather = options(el("select", { title: "Weather" }), [["", "weather: fixture"], ...WEATHERS.map((w): [string, string] => [w, w])], weatherOverride);
pickWeather.onchange = () => api.setWeather(pickWeather.value as Weather | "");
const log = el("span", { className: "log", textContent: "onAct: (none yet)" });
const statLine = el("span", { className: "stats" });
const tourBtn = el("button", { textContent: "▶ Tour", title: "Play every world in turn", onclick: () => (touring ? api.stopTour() : void api.tour()) });
bar.append(pickFixture, next, tourBtn, el("label", {}, artBox, " art"), pickTime, pickWeather, el("span", { className: "grow" }), log, statLine);

// --- The scene ------------------------------------------------------------------------------

/** What's shown now: the base world with the bar's overrides on top. */
function current(): TileMapView {
  let v: TileMapView = { ...base };
  if (timeOverride) v.time = timeOverride;
  if (weatherOverride) v.weather = weatherOverride;
  if (art) v = withArt(v);
  return v;
}

// A $state object (from demo-props.svelte.ts): changing it updates the mounted Scene in place.
const props = liveProps((text: string) => onAct(text));

function onAct(text: string) {
  acts.push(text);
  log.textContent = `onAct: ${text}`;
  console.info("[scene-demo] onAct:", text);
}

const stage = document.getElementById("stage")!;
// The bar wraps on a phone: keep the stage just under it, however tall it gets.
new ResizeObserver(() => (stage.style.top = `${bar.offsetHeight}px`)).observe(bar);
let app: Record<string, any> | null = null;

function render() {
  props.data = current();
  props.entryText = props.data?.now ?? "";
  if (app) unmount(app);
  app = mount(Scene, { target: stage, props }) as Record<string, any>;
  applyQuality();
}

function applyQuality() {
  if (quality === "auto") return;
  // Scene.svelte may expose setQuality; else the engine may be reachable from the window.
  const tries = 40;
  let n = 0;
  const go = () => {
    const f = app?.setQuality ?? (window as any).__sceneEngine?.setQuality?.bind((window as any).__sceneEngine);
    if (f) return f(quality);
    if (++n < tries) setTimeout(go, 250);
  };
  go();
}

/** Hand the mounted Scene a new view in place, as the host would on a `tilemap` event. */
function push() {
  props.data = current();
  props.entryText = props.data?.now ?? "";
}

function setFixture(name: string) {
  if (!FIXTURES[name]) throw new Error(`no fixture ${name}`);
  fixture = name;
  pickFixture.value = name;
  base = FIXTURES[name].make();
  push();
}

// --- Measurement ----------------------------------------------------------------------------

// The page's own frame counter, so fps is known even if the component exposes nothing.
let frames: number[] = [];
(function tick(t: number) {
  frames.push(t);
  while (frames.length && t - frames[0] > 2000) frames.shift();
  requestAnimationFrame(tick);
})(performance.now());
const pageFps = () => (frames.length > 1 ? ((frames.length - 1) * 1000) / (frames[frames.length - 1] - frames[0]) : 0);

function stats(): Partial<EngineStats> & { pageFps: number; source: string } {
  const engine = app?.stats?.() ?? (window as any).__sceneEngine?.stats?.();
  if (engine) return { ...engine, pageFps: Math.round(pageFps() * 10) / 10, source: "engine" };
  const cv = stage.querySelector("canvas");
  return { pageFps: Math.round(pageFps() * 10) / 10, fps: Math.round(pageFps()), backend: undefined, source: cv ? "page" : "no-canvas" };
}

setInterval(() => {
  const s = stats();
  statLine.textContent = `${s.backend ?? "?"} ${s.tier ?? ""} ${s.fps ?? "?"}fps x${s.scale?.toFixed?.(2) ?? "?"} dc${s.drawCalls ?? "?"} tri${s.triangles ?? "?"}`;
}, 500);

// --- The tour -------------------------------------------------------------------------------

let touring = false;
let tourRun = 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const busy = (): boolean => !!(app?.busy?.() ?? false);

/** Wait until the director has shown everything (and a beat more), within [min, max] ms. */
async function settle(run: number, min = 3500, max = 32000, rest = 1400) {
  const t0 = performance.now();
  let calmSince = -1;
  while (touring && tourRun === run) {
    const t = performance.now() - t0;
    if (busy()) calmSince = -1;
    else if (calmSince < 0) calmSince = t;
    if ((t > min && calmSince >= 0 && t - calmSince > rest) || t > max) return;
    await sleep(100);
  }
}

async function tour(list: string[] = TOUR, turns = Number(params.get("turns") ?? 1) || 1, loop = params.get("loop") !== "0") {
  const run = ++tourRun;
  touring = true;
  tourBtn.textContent = "■ Stop";
  do {
    for (const name of list) {
      if (!touring || tourRun !== run) return;
      setFixture(name);
      await settle(run);
      for (let k = 0; k < turns && touring && tourRun === run; k++) {
        api.nextTurn();
        await settle(run);
      }
    }
  } while (loop && touring && tourRun === run);
  if (tourRun === run) api.stopTour();
}

// --- Automation -----------------------------------------------------------------------------

const api = {
  fixtures: Object.keys(FIXTURES),
  genres: [...GENRES],
  setFixture,
  /** Play every world (or `list`) in turn: opening reply, `turns` more, next world. */
  tour,
  stopTour() {
    touring = false;
    tourRun++;
    tourBtn.textContent = "▶ Tour";
  },
  /** Is the director still showing something (a fly-in, acts)? */
  busy,
  nextTurn() {
    base = nextTurn(base);
    push();
    return base.acts;
  },
  setArt(on: boolean) {
    art = on;
    artBox.checked = on;
    push();
  },
  setTime(t: TimeOfDay | "") {
    timeOverride = t;
    pickTime.value = t;
    push();
  },
  setWeather(w: Weather | "") {
    weatherOverride = w;
    pickWeather.value = w;
    push();
  },
  setQuality(q: QualityTier | "auto") {
    (app?.setQuality ?? (window as any).__sceneEngine?.setQuality?.bind((window as any).__sceneEngine))?.(q);
  },
  view: () => current(),
  stats,
  acts: () => [...acts],
  errors: () => [...errors],
};
(window as any).__scene = api;

render();
if (touringAtStart) setTimeout(() => void tour(), 300);
