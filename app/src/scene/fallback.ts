// The Scene view for devices without WebGL: a Canvas2D raycaster in the Wolfenstein / voxel
// tradition. It draws into a small pixel buffer (about 320 px wide) and lets the browser scale it
// up with image-rendering: pixelated, so it holds 30-60 fps on a slow phone CPU.
//
// Per screen column it walks the grid (DDA): each open cell paints its strip of textured floor,
// each raised cell (wall, house, tower, hull, cliff, and the low ones: fences, hedges, machines,
// broken walls) its textured face and, when the camera is above it, its top; nearer cells clip
// farther ones, so a high camera (the establishing shot) works too. Glass is a see-through tinted
// pane laid over whatever is behind it. Trees, props and tokens are billboards tested against a
// per-pixel depth buffer: props are small procedural pictures by kind (a console, a car, a
// tombstone…), lit ones glow and brighten the ground around them; tokens without art are drawn
// from their Figure, at its size. Sky, fog and light follow the time of day, the style (space
// shows stars, undersea is murky blue) and the weather (rain, snow, sandstorm, embers…).
// effect() bursts particles and flashes; act animations follow lexicon.familyOf.
import { drawFigure } from "./atlas";
import { STAND_IN, slug, tile, token as tokenArt, variantAt } from "../lib/tiles";
import { familyOf } from "./lexicon";
import type { Act, ActFamily, CameraPose, EngineStats, Figure, FxKind, PropKind, QualityTier, SceneEngine, TokenKind, WorldModel } from "./types";

const TEX = 64;
const WIDTH: Record<QualityTier, number> = { ultra: 480, high: 400, medium: 320, low: 256, potato: 200 };
/** How tall each raised ground stands (buildings and towers take their prop's height). */
const RAISED: Record<string, number> = {
  wall: 2.2, building: 2.6, cave: 2.6, mountain: 3.4, hull: 2.6, tower: 8, shelf: 1.9, cliff: 2.5,
  fence: 0.9, hedge: 1.3, machine: 1.25, ruins: 1.1,
};
const GLASS_H = 2.4;
/** Walls that take the style's wall tint. */
const TINTED = new Set(["wall", "building", "tower", "hull"]);
/** Props the world raises as cells or doesn't draw standing up. */
const NOT_BILLBOARD = new Set<PropKind>(["wall", "building", "roof", "tower", "hull", "glass", "shelf", "cliff", "fence", "hedge", "machine", "ruin", "door", "bridge", "crop", "lavaglow", "acidglow", "mountain", "rug"]);

interface Flakes {
  n: number;
  /** Packed ABGR colours, picked per flake. */
  cols: number[];
  /** Drift in pixels per second at 320 px wide (x right, y down). */
  vx: number;
  vy: number;
  size: number;
  twinkle: boolean;
}

interface Env {
  top: number[];
  horizon: number[];
  fog: number[];
  light: number;
  far: number;
  indoor: boolean;
  rain: number;
  snow: number;
  storm: boolean;
  flakes: Flakes | null;
  stars: boolean;
}

const hex = (h: string) => {
  const m = /^#?([0-9a-f]{6})$/i.exec((h ?? "").trim());
  const n = m ? parseInt(m[1], 16) : 0x808080;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const pack = (c: number[]) => (0xff000000 | (c[2] << 16) | (c[1] << 8) | c[0]) >>> 0;
const mixTo = (c: number[], to: number[], k: number) => c.map((v, i) => Math.round(v + (to[i] - v) * k));
const SKY: Record<string, [string, string, string, number]> = {
  // top, horizon, fog, light
  dawn: ["#4b5a92", "#f1a77c", "#d39c86", 0.86],
  day: ["#3a7bd5", "#b4dcf7", "#bcd3e2", 1],
  dusk: ["#29285a", "#e27a48", "#9c5e58", 0.7],
  night: ["#04060e", "#18213e", "#0b1020", 0.4],
};

const flakes = (n: number, cols: string[], vx: number, vy: number, size = 1, twinkle = false): Flakes => ({ n, cols: cols.map((c) => pack(hex(c))), vx, vy, size, twinkle });

export function envFor(w: WorldModel): Env {
  const [t, h, f, light] = SKY[w.time] ?? SKY.day;
  const e: Env = { top: hex(t), horizon: hex(h), fog: hex(f), light, far: 26, indoor: w.indoor, rain: 0, snow: 0, storm: false, flakes: null, stars: false };
  const st = w.style;
  // The style's own sky and fog, dimmed by the time of day.
  if (st?.sky) {
    const k = st.id === "space" ? 1 : Math.max(0.35, light);
    e.top = mixTo(e.top, hex(st.sky.zenith).map((v) => v * k), 0.8);
    e.horizon = mixTo(e.horizon, hex(st.sky.horizon).map((v) => v * k), 0.8);
  }
  if (st?.fog) e.fog = mixTo(e.fog, hex(st.fog).map((v) => v * Math.max(0.4, light)), 0.75);
  if (st) e.far = Math.max(8, Math.min(34, e.far / Math.max(0.3, st.fogDensity)));
  if (st?.underwater) {
    e.far = 11;
    e.horizon = e.fog;
  }
  const grey = [128, 134, 140];
  switch (w.weather) {
    case "fog":
      e.far = 9;
      e.fog = mixTo(e.fog, [180, 184, 188].map((v) => v * Math.max(0.35, light)), 0.7);
      e.horizon = e.fog;
      e.top = mixTo(e.top, e.fog, 0.6);
      break;
    case "rain":
      e.far = Math.min(e.far, 17);
      e.light *= 0.78;
      e.rain = 70;
      e.fog = mixTo(e.fog, grey.map((v) => v * light), 0.6);
      e.top = mixTo(e.top, grey.map((v) => v * light * 0.7), 0.7);
      e.horizon = mixTo(e.horizon, e.fog, 0.7);
      break;
    case "storm":
      e.far = 13;
      e.light *= 0.6;
      e.rain = 130;
      e.storm = true;
      e.fog = mixTo(e.fog, grey.map((v) => v * light * 0.6), 0.7);
      e.top = mixTo(e.top, [40, 44, 52], 0.8);
      e.horizon = mixTo(e.horizon, e.fog, 0.8);
      break;
    case "snow":
      e.far = 15;
      e.snow = 90;
      e.fog = mixTo(e.fog, [222, 228, 236].map((v) => v * Math.max(0.4, light)), 0.6);
      e.horizon = mixTo(e.horizon, e.fog, 0.6);
      break;
    case "blizzard":
      e.far = 7;
      e.snow = 60;
      e.flakes = flakes(220, ["#ffffff", "#e8eef6"], 150, 90);
      e.fog = mixTo(e.fog, [226, 232, 240].map((v) => v * Math.max(0.45, light)), 0.85);
      e.horizon = e.fog;
      e.top = mixTo(e.top, e.fog, 0.8);
      break;
    case "sandstorm":
      e.far = 7;
      e.light *= 0.85;
      e.flakes = flakes(180, ["#e0b878", "#c89858", "#f0d098"], 240, 26);
      e.fog = mixTo(e.fog, [204, 160, 98].map((v) => v * Math.max(0.45, light)), 0.85);
      e.horizon = e.fog;
      e.top = mixTo(e.top, e.fog, 0.75);
      break;
    case "ash":
      e.far = Math.min(e.far, 14);
      e.light *= 0.75;
      e.flakes = flakes(100, ["#9a9490", "#6a6460", "#c8c0b8"], 10, 14);
      e.fog = mixTo(e.fog, [90, 84, 80].map((v) => v * Math.max(0.5, light)), 0.6);
      e.top = mixTo(e.top, e.fog, 0.5);
      break;
    case "wind":
      e.flakes = flakes(36, ["#e8e4d8", "#c8c4b8"], 300, 6);
      break;
    case "leaves":
      e.flakes = flakes(55, ["#e0802a", "#c8a02a", "#8a4a1a", "#6a9a2a"], 45, 26, 2);
      break;
    case "embers":
      e.flakes = flakes(80, ["#ff8a2a", "#ffc04a", "#ff5a1a"], 12, -34, 1, true);
      e.fog = mixTo(e.fog, [90, 30, 14], 0.3);
      break;
    case "spores":
      e.flakes = flakes(70, ["#d0ffb0", "#a0f0ff", "#f0c0ff"], 6, -7, 1, true);
      break;
  }
  // The style's always-on particles, when the weather brings none.
  if (!e.flakes && !e.rain && !e.snow && st && !w.indoor) {
    switch (st.ambient) {
      case "fireflies": e.flakes = flakes(30, ["#f8f070", "#d0ff80"], 4, -3, 1, true); break;
      case "embers": e.flakes = flakes(50, ["#ff8a2a", "#ffc04a"], 10, -26, 1, true); break;
      case "bubbles": e.flakes = flakes(45, ["#cfefff", "#a0d8f0"], 3, -22, 1, true); break;
      case "dust": e.flakes = flakes(26, ["#d8c8a0"], 8, 2); break;
      case "motes": e.flakes = flakes(30, ["#e8f0ff", "#c0e0ff"], 2, -4, 1, true); break;
      case "ash": e.flakes = flakes(60, ["#9a9490", "#6a6460"], 8, 12); break;
      case "snowfall": e.snow = 45; break;
      case "rain": e.rain = 60; break;
    }
  }
  if (w.time === "night") e.far = Math.min(e.far, 15);
  e.stars = !!st?.stars || (w.time === "night" && (w.weather === "clear" || w.weather === "wind") && !st?.underwater);
  if (w.indoor) {
    e.top = [5, 5, 9];
    e.horizon = [10, 10, 16];
    // Torch-lit: bright near you, falling off into warm dark.
    e.fog = [14, 9, 6];
    e.far = 13;
    e.light = Math.max(0.85, e.light);
    e.rain = e.snow = 0;
    e.storm = false;
    e.flakes = null;
    e.stars = false;
  }
  return e;
}

interface Tex {
  px: Uint32Array;
  w: number;
  h: number;
}

interface Tok {
  name: string;
  kind: TokenKind;
  figure: Figure | null;
  x: number;
  z: number;
  fx: number;
  fz: number;
  tx: number;
  tz: number;
  t: number;
  dur: number;
  tex: Tex;
  /** World size of the billboard (its figure's scale). */
  wW: number;
  wH: number;
  anim: { fam: ActFamily; t: number; dx: number; dz: number; len: number } | null;
  fallen: number;
  /** 0 = alive, rising to 1 as it dies (then drawn faded and lying down). */
  dead: number;
  /** Seconds left hidden after vanishing (fading back in after). */
  hidden: number;
  /** 0..1 fade-in after appearing. */
  fadeIn: number;
}

interface Rect {
  name: string;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  depth: number;
}

interface Bill {
  x: number;
  z: number;
  y: number;
  h: number;
  w: number;
  tex: Tex;
  lit: boolean;
}

interface Particle {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  max: number;
  col: number;
  size: number;
  /** Gravity (+ falls, - rises). */
  g: number;
}

// ---------------------------------------------------------------------------------------------
// Procedural billboard art (the tile art is top-down, so it can't be reused standing up).

const PROP_COLOR: Partial<Record<PropKind, string>> = {
  table: "#8a5a30", chair: "#7a4a28", bench: "#8a6038", bed: "#a04848", barrel: "#7a4a24", crate: "#a07840", statue: "#a8a49c",
  altar: "#c8c0b0", throne: "#c8a040", console: "#4a5868", screen: "#2a3440", hologram: "#40e8ff", car: "#c83a2a", cart: "#8a5a30",
  boat: "#7a5030", tent: "#c8b080", sign: "#8a6038", bones: "#e8e0cc", cage: "#5a5a60", anvil: "#3a3a40", cauldron: "#2a2a30",
  bush: "#3a7a30", banner: "#b02a2a", pipe: "#7a8088", tank: "#8a949e", portal: "#b070ff", counter: "#8a5a30", cannon: "#2e2e34",
  debris: "#6a645a", vase: "#c0784a", stairs: "#8a8478", bookcase: "#6b4a2e", stalagmite: "#7a7068", log: "#6a4424", thing: "#b8a070",
  fountain: "#b8c0c8", well: "#8a8478", grave: "#8a8a84", pillar: "#d0c8b8", crystal: "#8ae0ff", coral: "#e0785c", kelp: "#3a8a4a",
  flower: "#e8433a", rubble: "#7a746a", mushroom: "#d04848", palm: "#2f8a2a", deadtree: "#5a4a3a", jungletree: "#1f6a26",
  tree: "#2f6b2a", pine: "#245a32", rock: "#6d6a66", fire: "#ff8a2a", torch: "#ffa040", lamp: "#ffe0a0", candle: "#fff0c0",
};

function billboard(kind: PropKind, tint: string | undefined, lit: boolean): HTMLCanvasElement {
  const c = document.createElement("canvas");
  const W = 32, H = 48;
  c.width = W;
  c.height = H;
  const g = c.getContext("2d")!;
  const col = tint ?? PROP_COLOR[kind] ?? "#b8a070";
  const [r0, g0, b0] = hex(col);
  const sh = (k: number) => `rgb(${Math.min(255, r0 * k) | 0},${Math.min(255, g0 * k) | 0},${Math.min(255, b0 * k) | 0})`;
  const rect = (x: number, y: number, w: number, h: number, s: string) => ((g.fillStyle = s), g.fillRect(x, y, w, h));
  const ell = (x: number, y: number, rx: number, ry: number, s: string) => ((g.fillStyle = s), g.beginPath(), g.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2), g.fill());
  const poly = (pts: number[], s: string) => {
    g.fillStyle = s;
    g.beginPath();
    g.moveTo(pts[0], pts[1]);
    for (let i = 2; i < pts.length; i += 2) g.lineTo(pts[i], pts[i + 1]);
    g.fill();
  };
  const trunk = (s = "#5a3b1f") => rect(14, 30, 4, 18, s);
  const flame = (x: number, y: number, s: number) => {
    poly([x - 4 * s, y, x, y - 12 * s, x + 4 * s, y], "#ff7a1a");
    poly([x - 2 * s, y, x, y - 7 * s, x + 2 * s, y], "#ffe070");
  };
  switch (kind) {
    case "tree":
      trunk();
      for (const [x, y, r, k] of [[16, 22, 13, 1], [10, 18, 8, 1.2], [22, 15, 8, 1.2], [15, 10, 7, 1.4]] as const) ell(x, y, r, r, sh(k));
      break;
    case "pine":
      trunk();
      for (const [y, w, k] of [[30, 15, 0.8], [21, 12, 1], [12, 9, 1.15], [5, 5, 1.3]] as const) poly([16 - w, y + 9, 16 + w, y + 9, 16, y - 6], sh(k));
      break;
    case "palm":
      rect(15, 14, 3, 34, "#8a6a3a");
      for (const a of [-2.6, -2, -1.1, -0.5]) poly([16, 12, 16 + Math.cos(a) * 15, 12 - Math.sin(a) * 9 + 8, 16 + Math.cos(a) * 9, 10 - Math.sin(a) * 6], sh(1));
      for (const a of [2.6, 2, 1.1, 0.5]) poly([16, 12, 16 - Math.cos(a) * 15, 12 + 8 - Math.sin(-a) * 9, 16 - Math.cos(a) * 9, 10], sh(1.2));
      break;
    case "deadtree":
      g.strokeStyle = sh(1);
      g.lineWidth = 3;
      g.beginPath();
      g.moveTo(16, 48); g.lineTo(16, 18); g.lineTo(8, 8); g.moveTo(16, 24); g.lineTo(25, 12); g.moveTo(16, 30); g.lineTo(9, 22); g.moveTo(21, 17); g.lineTo(27, 18);
      g.stroke();
      break;
    case "jungletree":
      rect(14, 20, 4, 28, "#4a3a22");
      for (const [x, y, r, k] of [[16, 14, 15, 0.9], [7, 20, 8, 1.1], [25, 18, 8, 1.1], [16, 6, 9, 1.3], [9, 30, 5, 1.2]] as const) ell(x, y, r, r * 0.8, sh(k));
      break;
    case "mushroom":
      rect(13, 22, 6, 26, "#e8e0cc");
      ell(16, 20, 15, 10, sh(1));
      for (const [x, y] of [[10, 17], [20, 14], [17, 22]]) ell(x, y, 2, 2, "#fff8e0");
      break;
    case "rock": case "rubble": case "debris":
      ell(16, 40, 14, 8, sh(0.85));
      ell(12, 37, 8, 5, sh(1.15));
      if (kind === "debris") rect(18, 30, 10, 3, sh(0.6));
      break;
    case "crystal": case "stalagmite":
      poly([8, 48, 12, 14, 17, 48], sh(1));
      poly([14, 48, 19, 2, 25, 48], sh(1.25));
      poly([20, 48, 26, 22, 30, 48], sh(0.85));
      break;
    case "coral":
      for (const [x, w] of [[8, 4], [15, 5], [23, 4]]) rect(x, 18 + w * 2, w, 30 - w * 2, sh(1));
      for (const [x, y, r] of [[10, 18, 6], [17, 12, 7], [25, 20, 6]]) ell(x, y, r, r, sh(1.2));
      break;
    case "kelp":
      g.strokeStyle = sh(1);
      g.lineWidth = 5;
      g.beginPath();
      g.moveTo(16, 48);
      for (let y = 48; y > 0; y -= 6) g.lineTo(16 + Math.sin(y / 5) * 5, y);
      g.stroke();
      break;
    case "grave":
      rect(8, 16, 16, 32, sh(1));
      ell(16, 16, 8, 8, sh(1));
      rect(11, 22, 10, 2, sh(0.6));
      rect(15, 18, 2, 12, sh(0.6));
      break;
    case "flower": case "bush":
      ell(16, 38, 14, 10, kind === "bush" ? sh(1) : "#3a7a30");
      if (kind === "flower") for (const [x, y] of [[8, 34], [16, 30], [24, 35], [12, 40], [21, 41]]) ell(x, y, 3, 3, sh(1));
      break;
    case "pillar":
      rect(9, 4, 14, 40, sh(1));
      rect(6, 0, 20, 5, sh(1.15));
      rect(6, 43, 20, 5, sh(0.85));
      for (const x of [12, 16, 20]) rect(x, 5, 1, 38, sh(0.8));
      break;
    case "statue":
      rect(8, 40, 16, 8, sh(0.8));
      ell(16, 12, 5, 5, sh(1.1));
      poly([10, 40, 12, 18, 20, 18, 22, 40], sh(1));
      break;
    case "fire": case "torch": case "candle":
      if (kind === "torch") rect(15, 16, 3, 32, "#5a3b1f");
      if (kind === "candle") rect(13, 28, 6, 20, "#f0e8d0");
      if (kind === "fire") for (const x of [6, 12, 18, 22]) rect(x, 42, 6, 4, "#5a3b1f");
      flame(16, kind === "fire" ? 44 : kind === "torch" ? 18 : 30, kind === "fire" ? 2.4 : 1.2);
      break;
    case "lamp":
      rect(15, 8, 3, 40, "#3a3a40");
      ell(16, 7, 6, 6, lit ? "#fff0b0" : sh(1));
      break;
    case "table": case "counter": case "altar":
      rect(2, 22, 28, 6, sh(1.1));
      if (kind === "table") for (const x of [4, 25]) rect(x, 28, 3, 20, sh(0.8));
      else rect(4, 28, 24, 20, sh(0.85));
      break;
    case "chair": case "throne": case "bench":
      rect(4, 28, 24, 5, sh(1.1));
      for (const x of [5, 24]) rect(x, 33, 3, 15, sh(0.8));
      if (kind !== "bench") rect(5, kind === "throne" ? 0 : 10, 22, kind === "throne" ? 28 : 18, sh(kind === "throne" ? 1 : 0.95));
      if (kind === "throne") for (const x of [6, 15, 24]) poly([x - 2, 2, x, -2, x + 2, 2], "#ffe070");
      break;
    case "bed":
      rect(2, 30, 28, 12, sh(1));
      rect(2, 24, 8, 10, "#e8e8e0");
      rect(2, 42, 3, 6, "#5a3b1f"), rect(27, 42, 3, 6, "#5a3b1f");
      break;
    case "barrel": case "tank": case "vase": case "cauldron":
      ell(16, kind === "cauldron" ? 36 : 26, 13, kind === "vase" ? 14 : 20, sh(1));
      if (kind !== "vase") for (const y of [14, 26, 38]) rect(4, y, 24, 2, sh(0.6));
      if (kind === "cauldron") ell(16, 26, 12, 3, lit ? "#7cff6a" : sh(0.5));
      break;
    case "crate": case "thing":
      rect(3, 18, 26, 30, sh(1));
      g.strokeStyle = sh(0.6);
      g.lineWidth = 2;
      g.strokeRect(4, 19, 24, 28);
      g.beginPath(); g.moveTo(4, 19); g.lineTo(28, 47); g.stroke();
      break;
    case "bookcase":
      rect(2, 2, 28, 46, sh(1));
      for (const y of [4, 15, 26, 37]) for (let x = 4; x < 28; x += 3) rect(x, y, 2, 9, ["#a83a2a", "#2a5aa8", "#c8a040", "#3a8a4a"][(x + y) % 4]);
      break;
    case "console": case "screen":
      if (kind === "console") rect(4, 26, 24, 22, sh(1));
      rect(3, kind === "console" ? 10 : 8, 26, kind === "console" ? 16 : 26, "#0c1420");
      rect(5, kind === "console" ? 12 : 10, 22, kind === "console" ? 12 : 22, lit ? "#50c8ff" : "#2a6a8a");
      if (kind === "screen") rect(14, 34, 4, 14, sh(0.8));
      break;
    case "hologram":
      rect(6, 40, 20, 8, "#3a4450");
      for (let y = 4; y < 40; y += 3) rect(16 - (40 - y) / 4, y, (40 - y) / 2, 1, "#60f0ff");
      break;
    case "portal":
      g.strokeStyle = sh(1.2);
      g.lineWidth = 5;
      g.beginPath();
      g.ellipse(16, 24, 12, 22, 0, 0, Math.PI * 2);
      g.stroke();
      ell(16, 24, 8, 18, sh(0.7));
      break;
    case "car":
      rect(1, 26, 30, 14, sh(1));
      rect(6, 16, 20, 11, sh(0.9));
      rect(8, 18, 16, 7, "#9fd0e6");
      for (const x of [7, 25]) ell(x, 41, 4, 4, "#1a1a1e");
      break;
    case "cart":
      rect(2, 24, 28, 12, sh(1));
      for (const x of [8, 24]) ell(x, 38, 6, 6, "#4a3020");
      break;
    case "boat":
      poly([0, 30, 32, 30, 26, 44, 6, 44], sh(1));
      rect(15, 6, 2, 24, "#5a3b1f");
      poly([17, 8, 28, 26, 17, 26], "#e8e0cc");
      break;
    case "tent":
      poly([0, 48, 16, 8, 32, 48], sh(1));
      poly([12, 48, 16, 30, 20, 48], sh(0.5));
      break;
    case "sign":
      rect(15, 24, 3, 24, "#5a3b1f");
      rect(3, 8, 26, 16, sh(1));
      for (const y of [12, 16, 20]) rect(6, y, 20, 1, sh(0.5));
      break;
    case "banner":
      rect(4, 0, 3, 48, "#5a4a3a");
      poly([7, 2, 30, 2, 30, 30, 18, 24, 7, 30], sh(1));
      break;
    case "bones":
      for (const [x, y] of [[8, 44], [18, 42], [24, 45]]) rect(x - 5, y, 10, 2, sh(1));
      ell(14, 40, 5, 4, sh(1));
      break;
    case "cage":
      rect(3, 6, 26, 3, sh(1));
      rect(3, 45, 26, 3, sh(1));
      for (let x = 4; x < 29; x += 5) rect(x, 6, 2, 42, sh(1));
      break;
    case "anvil":
      rect(4, 28, 24, 6, sh(1.2));
      rect(10, 34, 12, 14, sh(0.9));
      break;
    case "pipe":
      rect(11, 0, 10, 48, sh(1));
      for (const y of [8, 26, 40]) rect(9, y, 14, 3, sh(0.7));
      break;
    case "cannon":
      rect(4, 30, 26, 8, sh(1));
      for (const x of [8, 24]) ell(x, 42, 5, 5, "#4a3020");
      break;
    case "fountain": case "well":
      ell(16, 40, 15, 7, sh(1));
      rect(1, 34, 30, 7, sh(0.9));
      if (kind === "fountain") rect(14, 12, 4, 24, sh(1.1)), ell(16, 12, 6, 3, "#bfe8ff");
      else rect(3, 10, 3, 26, "#5a3b1f"), rect(26, 10, 3, 26, "#5a3b1f"), rect(1, 8, 30, 4, "#7a4a24");
      break;
    case "stairs":
      for (let k = 0; k < 4; k++) rect(2, 36 - k * 10, 28, 12 + k * 10, sh(1 - k * 0.08));
      break;
    case "log":
      rect(0, 36, 32, 12, sh(1));
      ell(29, 42, 3, 6, sh(1.4));
      break;
    default:
      rect(6, 20, 20, 28, sh(1));
  }
  return c;
}

/** A plain stand-in for a terrain without art: its colour with a little texture so it reads. */
function groundStandIn(name: string): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = c.height = TEX;
  const g = c.getContext("2d")!;
  const base = STAND_IN[name] ?? "#07070b";
  g.fillStyle = base;
  g.fillRect(0, 0, TEX, TEX);
  const [r, gg, b] = hex(base);
  const s = (k: number) => `rgb(${Math.min(255, r * k) | 0},${Math.min(255, gg * k) | 0},${Math.min(255, b * k) | 0})`;
  let seed = name.length * 7919;
  const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  for (let k = 0; k < 90; k++) {
    g.fillStyle = s(0.85 + rnd() * 0.3);
    g.fillRect((rnd() * 32 | 0) * 2, (rnd() * 32 | 0) * 2, 2, 2);
  }
  const grid = (cw: number, ch: number, k = 0.7) => {
    g.fillStyle = s(k);
    for (let y = 0; y < TEX; y += ch) g.fillRect(0, y, TEX, 1);
    for (let x = 0; x < TEX; x += cw) g.fillRect(x, 0, 1, TEX);
  };
  switch (name) {
    case "metal": case "hull": grid(32, 32, 0.6); g.fillStyle = s(1.3); for (const [x, y] of [[3, 3], [35, 3], [3, 35], [35, 35]]) g.fillRect(x, y, 2, 2); break;
    case "tiles": grid(16, 16, 0.8); break;
    case "marble": case "stone": grid(32, 16, 0.75); break;
    case "planks": case "fence": case "shelf": g.fillStyle = s(0.65); for (let y = 0; y < TEX; y += 8) g.fillRect(0, y, TEX, 1); break;
    case "tower": case "building":
      // Rows of windows (lit at random, so a night city glitters).
      for (let y = 4; y < TEX; y += 16) for (let x = 4; x < TEX; x += 12) { g.fillStyle = rnd() < 0.45 ? "#f8e098" : "#2a3440"; g.fillRect(x, y, 6, 8); }
      break;
    case "machine": grid(16, 16, 0.5); g.fillStyle = "#50c8ff"; g.fillRect(8, 8, 4, 2); g.fillStyle = "#ff5a3a"; g.fillRect(40, 24, 3, 3); break;
    case "glass": g.fillStyle = s(1.25); g.fillRect(6, 0, 4, TEX); break;
    case "space": g.fillStyle = "#04040a"; g.fillRect(0, 0, TEX, TEX); for (let k = 0; k < 14; k++) { g.fillStyle = rnd() < 0.3 ? "#c8dcff" : "#787896"; g.fillRect(rnd() * TEX, rnd() * TEX, 1, 1); } break;
    case "asphalt": g.fillStyle = "#d8c860"; g.fillRect(30, 0, 3, 18); g.fillRect(30, 40, 3, 18); break;
  }
  return c;
}

/** A token's stand-in drawn from its figure (atlas.drawFigure when the renderer has it, else a simple shape). */
function figureCanvas(kind: string, f: Figure | null): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d")!;
  if (f) {
    try {
      drawFigure(g, f);
      return c;
    } catch {
      g.clearRect(0, 0, 128, 128);
    }
  }
  const col = f?.color ?? "#cccccc";
  g.fillStyle = "#111";
  g.beginPath();
  g.ellipse(64, 76, 30, 50, 0, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = col;
  g.beginPath();
  g.ellipse(64, 76, 26, 46, 0, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = f?.accent ?? "#444";
  g.fillRect(52, 50, 8, 8);
  g.fillRect(68, 50, 8, 8);
  void kind;
  return c;
}

/** How long a family's animation runs, seconds. */
const ANIM_LEN: Partial<Record<ActFamily, number>> = { celebrate: 1.3, die: 1.2, transform: 1.2, vanish: 0.8, appear: 0.8, flee: 1, summon: 1.1, sleep: 1.6, eat: 1.4 };

/** Effect colours and shapes. */
const FX: Record<FxKind, { cols: string[]; n: number; speed: number; up: number; g: number; life: number; size: number; flash?: [string, number]; shake?: number }> = {
  explosion: { cols: ["#ffe070", "#ff8a2a", "#ff4a1a", "#5a5050"], n: 90, speed: 4.5, up: 3, g: 4, life: 0.9, size: 0.16, flash: ["#ffd080", 0.5], shake: 0.6 },
  fire: { cols: ["#ffe070", "#ff8a2a", "#ff4a1a"], n: 60, speed: 0.8, up: 2.2, g: -1, life: 1.2, size: 0.12 },
  smoke: { cols: ["#8a8480", "#6a6460", "#a8a4a0"], n: 50, speed: 0.6, up: 1, g: -0.6, life: 1.8, size: 0.2 },
  magic: { cols: ["#c08aff", "#8ad0ff", "#ffffff"], n: 50, speed: 1.4, up: 1.6, g: -0.4, life: 1.1, size: 0.08 },
  lightning: { cols: ["#ffffff", "#c8e0ff"], n: 40, speed: 3, up: 1, g: 2, life: 0.4, size: 0.08, flash: ["#e8f0ff", 0.85], shake: 0.3 },
  portal: { cols: ["#b070ff", "#7040ff", "#e0c0ff"], n: 70, speed: 0.4, up: 0.3, g: -0.2, life: 2.2, size: 0.1 },
  heal: { cols: ["#7aff8a", "#c8ffd0", "#ffffff"], n: 40, speed: 0.5, up: 1.4, g: -0.8, life: 1.3, size: 0.08 },
  blood: { cols: ["#b01a1a", "#7a0a0a"], n: 30, speed: 2, up: 1.5, g: 6, life: 0.6, size: 0.07 },
  sparks: { cols: ["#ffe070", "#fff8c0", "#ff9a2a"], n: 34, speed: 3.5, up: 1.5, g: 6, life: 0.45, size: 0.05 },
  splash: { cols: ["#e8f8ff", "#9cc8f0", "#ffffff"], n: 60, speed: 1.6, up: 4, g: 8, life: 0.9, size: 0.09 },
  quake: { cols: ["#8a7a62", "#a89878"], n: 60, speed: 2.5, up: 0.8, g: 5, life: 0.9, size: 0.12, shake: 1 },
  flash: { cols: ["#ffffff", "#fff8d0"], n: 30, speed: 2, up: 1, g: 0, life: 0.35, size: 0.1, flash: ["#ffffff", 0.6] },
  darkness: { cols: ["#140a1e", "#2a1438", "#000000"], n: 70, speed: 1.2, up: 1, g: -0.3, life: 1.6, size: 0.22, flash: ["#000000", 0.45] },
  light: { cols: ["#fff4c0", "#ffffff", "#ffe080"], n: 50, speed: 1, up: 2.5, g: -1, life: 1.4, size: 0.09, flash: ["#fff8e0", 0.4] },
  ice: { cols: ["#c8f0ff", "#ffffff", "#8ad0ff"], n: 50, speed: 2.2, up: 1.6, g: 5, life: 0.9, size: 0.08 },
  poison: { cols: ["#8cff4a", "#4a8a1a", "#c8ff8a"], n: 50, speed: 0.8, up: 1, g: -0.5, life: 1.5, size: 0.12 },
};

export function createFallback(canvas: HTMLCanvasElement): SceneEngine {
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new Error("No 2D canvas");
  canvas.style.imageRendering = "pixelated";

  const scratch = document.createElement("canvas");
  scratch.width = scratch.height = TEX;
  const sctx = scratch.getContext("2d", { willReadFrequently: true })!;
  const pixels = (src: CanvasImageSource, w = TEX, h = TEX): Tex => {
    if (scratch.width !== w || scratch.height !== h) {
      scratch.width = w;
      scratch.height = h;
    }
    sctx.clearRect(0, 0, w, h);
    sctx.imageSmoothingEnabled = false;
    sctx.drawImage(src, 0, 0, w, h);
    return { px: new Uint32Array(sctx.getImageData(0, 0, w, h).data.buffer), w, h };
  };

  // ---- textures -------------------------------------------------------------------------------
  const texes = new Map<string, Tex>();
  const loading = new Map<string, string>();
  let art: Record<string, string> = {};
  /** A texture by key: its own art when the campaign has it (loaded async), else the stand-in now. */
  function tex(key: string, url: string | undefined, standIn: () => CanvasImageSource, w = TEX, h = TEX, after?: (t: Tex) => void): Tex {
    let t = texes.get(key);
    if (!t) {
      texes.set(key, (t = pixels(standIn(), w, h)));
      after?.(t);
    }
    if (url && loading.get(key) !== url && url.startsWith("data:image/")) {
      loading.set(key, url);
      const img = new Image();
      img.onload = () => {
        if (disposed || loading.get(key) !== url) return;
        const p = pixels(img, w, h);
        t!.px = p.px; // patched in place: everything holding t sees the art
        after?.(t!);
      };
      img.src = url;
    }
    return t;
  }
  /** Multiply a texture toward a tint (walls take the style's wall colour). */
  const tintTex = (t: Tex, tint: number[]) => {
    const p = t.px;
    const [tr, tg, tb] = tint.map((v) => 0.45 + (v / 255) * 0.55);
    for (let i = 0; i < p.length; i++) {
      const c = p[i];
      p[i] = ((c & 0xff000000) | (Math.min(255, ((c >> 16) & 255) * tb) << 16) | (Math.min(255, ((c >> 8) & 255) * tg) << 8) | Math.min(255, (c & 255) * tr)) >>> 0;
    }
  };
  const groundTex = (name: string, variant: number, tint?: string): Tex => {
    const names = [name, `${name}~1`, `${name}~2`, `${name}~3`].filter((n) => art[n]);
    const pick = names.length ? names[variant % names.length] : name;
    const plain = !art[pick] && !(name in { grass: 1, forest: 1, water: 1, deep: 1, sand: 1, road: 1, dirt: 1, floor: 1, wall: 1, mountain: 1, snow: 1, swamp: 1, lava: 1, bridge: 1, door: 1, building: 1, cave: 1, farm: 1, rock: 1, void: 1 });
    const make = () => (plain ? groundStandIn(name) : tile(name, 0));
    return tint ? tex(`tile:${pick}:${tint}`, art[pick], make, TEX, TEX, (t) => tintTex(t, hex(tint))) : tex(`tile:${pick}`, art[pick], make);
  };
  const tokenTex = (name: string, kind: string, figure: Figure | null): Tex => {
    const own = art[`token:${slug(name)}`];
    if (own) return tex(`tok:${name}`, own, () => tokenArt(kind, name));
    if (art[kind]) return tex(`kind:${kind}`, art[kind], () => tokenArt(kind, ""));
    const key = figure ? `fig:${figure.body}|${figure.color}|${figure.accent}|${figure.glow ?? ""}|${[...(figure.gear ?? [])].sort().join(",")}` : `kind:${kind}`;
    return tex(key, undefined, () => figureCanvas(kind, figure), TEX, TEX);
  };
  const billTex = (kind: PropKind, tint: string | undefined, lit: boolean) => tex(`bill:${kind}:${tint ?? ""}:${lit ? 1 : 0}`, undefined, () => billboard(kind, tint, lit), 32, 48);

  // ---- state ------------------------------------------------------------------------------------
  let world: WorldModel | null = null;
  let env: Env = { top: [0, 0, 0], horizon: [0, 0, 0], fog: [0, 0, 0], light: 1, far: 20, indoor: false, rain: 0, snow: 0, storm: false, flakes: null, stars: false };
  let cellTex: Tex[] = [];
  let cellSolid = new Uint8Array(0);
  let cellH = new Float32Array(0);
  let cellLight = new Float32Array(0);
  let glass = new Uint8Array(0);
  let water = new Uint8Array(0);
  let maxH = 3.4;
  let glassCol = [190, 225, 240];
  let bills: Bill[] = [];
  const toks = new Map<string, Tok>();
  const parts: Particle[] = [];
  const cam: CameraPose = { x: 32, y: 1, z: 32, yaw: 0, pitch: 0, fov: 70 };
  let cssW = 320, cssH = 180;
  let W = 320, H = 180;
  let img = ctx.createImageData(W, H);
  let buf = new Uint32Array(img.data.buffer);
  let zbuf = new Float32Array(W * H);
  let rowDist = new Float32Array(H);
  let skyRow = new Uint32Array(H);
  let rects: Rect[] = [];
  let tier: QualityTier = "medium";
  let auto = true;
  let fps = 30;
  let slow = 0, fast = 0;
  let time = 0;
  let flash = 0;
  /** A coloured full-screen flash from an effect (colour, strength 0..1), and lens shake left. */
  let tint = { col: [255, 255, 255], k: 0 };
  let shake = 0;
  let disposed = false;
  let seed = 1;
  const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  // Stars: fixed directions (azimuth, elevation) on the sky dome.
  const stars: [number, number, number][] = [];
  for (let i = 0; i < 160; i++) stars.push([rand() * Math.PI * 2, 0.03 + Math.pow(rand(), 0.8) * 1.2, rand() < 0.2 ? 0xfffff0e0 : rand() < 0.5 ? 0xffc8c8d8 : 0xff8a8a9a]);

  let scaleAuto = 1;
  function alloc() {
    W = Math.max(120, Math.round(WIDTH[tier] * (auto ? scaleAuto : 1)));
    H = Math.max(68, Math.min(600, Math.round((W * cssH) / Math.max(1, cssW))));
    canvas.width = W;
    canvas.height = H;
    img = ctx!.createImageData(W, H);
    buf = new Uint32Array(img.data.buffer);
    zbuf = new Float32Array(W * H);
    rowDist = new Float32Array(H);
    skyRow = new Uint32Array(H);
  }

  const groundAt = (x: number, z: number) => {
    if (!world) return 0;
    const n = world.size;
    const cx = Math.min(n, Math.max(0, x)), cz = Math.min(n, Math.max(0, z));
    const x0 = Math.min(n - 1, Math.floor(cx)), z0 = Math.min(n - 1, Math.floor(cz));
    const fx = cx - x0, fz = cz - z0, h = world.heights, s = n + 1;
    const a = h[z0 * s + x0] + (h[z0 * s + x0 + 1] - h[z0 * s + x0]) * fx;
    const b = h[(z0 + 1) * s + x0] + (h[(z0 + 1) * s + x0 + 1] - h[(z0 + 1) * s + x0]) * fx;
    return a + (b - a) * fz;
  };

  // ---- the engine -------------------------------------------------------------------------------
  function setWorld(w: WorldModel, a: Record<string, string>) {
    const sameArea = world && world.name === w.name && world.size === w.size;
    world = w;
    art = a ?? {};
    env = envFor(w);
    const n = w.size;
    cellTex = new Array(n * n);
    cellSolid = new Uint8Array(n * n);
    cellH = new Float32Array(n * n);
    cellLight = new Float32Array(n * n);
    glass = new Uint8Array(n * n);
    water = new Uint8Array(n * n);
    glassCol = w.style?.id === "space" || w.style?.neon ? [150, 200, 255] : [190, 225, 240];
    // Indoors, the void around the rooms is solid rock, drawn like the area's walls.
    let walls = 0, caves = 0, hulls = 0;
    for (const g of w.ground) {
      if (g === "wall") walls++;
      else if (g === "cave") caves++;
      else if (g === "hull") hulls++;
    }
    const voidAs = hulls > walls && hulls > caves ? "hull" : caves > walls ? "cave" : "wall";
    // Buildings and towers stand as tall as their props say.
    const propH = new Float32Array(n * n);
    for (const p of w.props) {
      if (p.kind !== "building" && p.kind !== "tower" && p.kind !== "ruin" && p.kind !== "machine" && p.kind !== "cliff") continue;
      const top = p.y + p.h + (p.kind === "building" ? 0.6 : 0);
      for (let z = Math.floor(p.z - p.d / 2 + 0.01); z < p.z + p.d / 2 - 0.01; z++)
        for (let x = Math.floor(p.x - p.w / 2 + 0.01); x < p.x + p.w / 2 - 0.01; x++) if (x >= 0 && z >= 0 && x < n && z < n) propH[z * n + x] = Math.max(propH[z * n + x], top);
    }
    const wallTint = w.style && w.style.id !== "fantasy" ? w.style.wallTint : undefined;
    maxH = 3.4;
    for (let z = 0; z < n; z++)
      for (let x = 0; x < n; x++) {
        const i = z * n + x, g0 = w.ground[i] ?? "void";
        const voidRock = g0 === "void" && w.indoor;
        const g = voidRock ? voidAs : g0;
        const raised = g in RAISED && (!!w.solid[i] || g === "mountain" || voidRock || g === "fence" || g === "hedge" || g === "machine" || g === "ruins" || g === "cliff");
        cellTex[i] = groundTex(g === "glass" ? "metal" : g, variantAt(x, z), raised && TINTED.has(g) ? wallTint : undefined);
        const solid = raised || !!w.solid[i];
        cellSolid[i] = solid ? 1 : 0;
        cellH[i] = solid ? propH[i] || (g === "wall" && w.indoor ? 2.6 : RAISED[g] ?? 2) : 0;
        if (cellH[i] > maxH) maxH = cellH[i];
        glass[i] = g === "glass" ? 1 : 0;
        water[i] = g === "water" || g === "deep" || g === "lava" || g === "acid" ? 1 : 0;
      }
    // Billboards: trees, rocks and every prop that stands up; lights brighten the ground near them.
    bills = [];
    for (const p of w.props) {
      if (p.light) {
        const r = Math.min(7, p.light.radius);
        for (let z = Math.max(0, Math.floor(p.z - r)); z <= Math.min(n - 1, Math.floor(p.z + r)); z++)
          for (let x = Math.max(0, Math.floor(p.x - r)); x <= Math.min(n - 1, Math.floor(p.x + r)); x++) {
            const d = Math.hypot(x + 0.5 - p.x, z + 0.5 - p.z);
            if (d < r) cellLight[z * n + x] = Math.min(1.6, cellLight[z * n + x] + (1 - d / r) * 0.9);
          }
      }
      if (NOT_BILLBOARD.has(p.kind) || p.h < 0.08) continue;
      const lit = !!p.light;
      const tall = Math.max(0.15, Math.min(14, p.h));
      bills.push({ x: p.x, z: p.z, y: p.y, h: tall, w: Math.max(0.3, Math.min(2.2, Math.max(p.w, p.d))), tex: billTex(p.kind, p.tint, lit), lit });
    }
    // Tokens: keep the ones still here and walk them to their new spots.
    const seen = new Set<string>();
    for (const tp of w.tokens) {
      seen.add(tp.name);
      const old = sameArea ? toks.get(tp.name) : undefined;
      const fig = tp.figure ?? null;
      const t = tokenTex(tp.name, tp.kind, fig);
      const own = !!art[`token:${slug(tp.name)}`] || !!art[tp.kind];
      const sc = fig && Number.isFinite(fig.scale) ? fig.scale : 1;
      // Drawn figures are squarer than a person sprite and have room around them.
      const wH = own ? sc : 1.15 * sc, wW = own ? sc : 1.15 * sc;
      if (old) {
        old.kind = tp.kind;
        old.figure = fig;
        old.tex = t;
        old.wW = wW;
        old.wH = wH;
        if (Math.hypot(old.tx - tp.x, old.tz - tp.z) > 0.01) {
          old.fx = old.x;
          old.fz = old.z;
          old.tx = tp.x;
          old.tz = tp.z;
          old.t = 0;
          old.dur = Math.min(3, Math.max(0.3, Math.hypot(tp.x - old.x, tp.z - old.z) / 2.6));
        }
      } else toks.set(tp.name, { name: tp.name, kind: tp.kind, figure: fig, x: tp.x, z: tp.z, fx: tp.x, fz: tp.z, tx: tp.x, tz: tp.z, t: 1, dur: 1, tex: t, wW, wH, anim: null, fallen: 0, dead: 0, hidden: 0, fadeIn: 1 });
    }
    for (const k of [...toks.keys()]) if (!seen.has(k)) toks.delete(k);
    if (!sameArea) parts.length = 0;
  }

  function animate(a: Act) {
    const t = toks.get(a.who);
    if (!t) return;
    const fam = familyOf(a.verb);
    let dx = 0, dz = 0;
    const o = a.at ? toks.get(a.at) : null;
    if (o) {
      const d = Math.hypot(o.x - t.x, o.z - t.z) || 1;
      dx = (o.x - t.x) / d;
      dz = (o.z - t.z) / d;
    } else {
      // No target: toward the camera (fleeing: away from it).
      const d = Math.hypot(cam.x - t.x, cam.z - t.z) || 1;
      dx = (cam.x - t.x) / d;
      dz = (cam.z - t.z) / d;
    }
    t.anim = { fam, t: 0, dx, dz, len: ANIM_LEN[fam] ?? 0.9 };
    if (fam === "fall") t.fallen = 6;
    if (fam === "die") t.dead = 0.001;
    if (fam === "rise") {
      t.fallen = 0;
      t.dead = 0;
    }
    if (fam === "vanish") t.hidden = 6;
    if (fam === "appear") {
      t.hidden = 0;
      t.fadeIn = 0;
    }
    if (fam === "cast" && env.storm) flash = 0.15;
  }

  /** Fire a one-off effect: a burst of particles, and for big ones a flash and a shake. */
  function effect(kind: FxKind, x: number, y: number, z: number) {
    const spec = FX[kind] ?? FX.magic;
    const cols = spec.cols.map((c) => pack(hex(c)));
    const room = Math.max(0, 600 - parts.length);
    const n = Math.min(room, Math.round(spec.n * (tier === "potato" ? 0.4 : tier === "low" ? 0.6 : 1)));
    const base = (Number.isFinite(y) ? y : groundAt(x, z)) + 0.4;
    for (let i = 0; i < n; i++) {
      const a = rand() * Math.PI * 2, s = spec.speed * (0.3 + rand() * 0.7);
      const ring = kind === "portal";
      const life = spec.life * (0.6 + rand() * 0.5);
      parts.push({
        x: x + (ring ? Math.cos(a) * 0.7 : (rand() - 0.5) * 0.3),
        y: base + (ring ? 0.6 + Math.sin(a) * 0.9 : rand() * 0.4),
        z: z + (ring ? Math.sin(a) * 0.2 : (rand() - 0.5) * 0.3),
        vx: ring ? -Math.sin(a) * 0.6 : Math.cos(a) * s,
        vy: ring ? Math.cos(a) * 0.6 : spec.up * (0.4 + rand() * 0.8),
        vz: ring ? 0 : Math.sin(a) * s,
        life,
        max: life,
        col: cols[(rand() * cols.length) | 0],
        size: spec.size * (0.6 + rand() * 0.8),
        g: spec.g,
      });
    }
    if (kind === "lightning") {
      // A bolt: a jagged column of white from the sky down to the point.
      let bx = x, bz = z;
      for (let h = 9; h > 0 && parts.length < 640; h -= 0.18) {
        bx += (rand() - 0.5) * 0.25;
        bz += (rand() - 0.5) * 0.25;
        parts.push({ x: bx, y: base + h, z: bz, vx: 0, vy: 0, vz: 0, life: 0.25, max: 0.25, col: 0xffffffff, size: 0.09, g: 0 });
      }
      flash = Math.max(flash, 0.15);
    }
    if (spec.flash) {
      const d = Math.hypot(x - cam.x, z - cam.z);
      const k = spec.flash[1] * Math.max(0.25, 1 - d / 30);
      if (k > tint.k) tint = { col: hex(spec.flash[0]), k };
    }
    if (spec.shake) shake = Math.max(shake, spec.shake * Math.max(0.2, 1 - Math.hypot(x - cam.x, z - cam.z) / 25));
  }

  function stepTokens(dt: number) {
    for (const t of toks.values()) {
      if (t.t < t.dur) {
        t.t = Math.min(t.dur, t.t + dt);
        const u = t.t / t.dur, k = u < 0.5 ? 2 * u * u : 1 - (-2 * u + 2) ** 2 / 2;
        t.x = t.fx + (t.tx - t.fx) * k;
        t.z = t.fz + (t.tz - t.fz) * k;
      }
      if (t.anim) {
        t.anim.t += dt;
        if (t.anim.t > t.anim.len) t.anim = null;
      }
      if (t.fallen > 0) t.fallen = Math.max(0, t.fallen - dt);
      if (t.dead > 0 && t.dead < 1) t.dead = Math.min(1, t.dead + dt / 1.2);
      if (t.hidden > 0) {
        t.hidden = Math.max(0, t.hidden - dt);
        if (t.hidden === 0) t.fadeIn = 0;
      }
      if (t.fadeIn < 1 && t.hidden === 0) t.fadeIn = Math.min(1, t.fadeIn + dt / 0.7);
    }
  }

  function stepParts(dt: number) {
    let j = 0;
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      p.life -= dt;
      if (p.life <= 0) continue;
      p.vy -= p.g * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      p.vx *= 0.97;
      p.vz *= 0.97;
      parts[j++] = p;
    }
    parts.length = j;
  }

  function frame(dt: number) {
    if (disposed) return;
    dt = Math.min(0.1, Math.max(0, dt));
    time += dt;
    if (dt > 0) fps += (1 / dt - fps) * 0.08;
    stepTokens(dt);
    stepParts(dt);
    tint.k = Math.max(0, tint.k - dt * 1.6);
    shake = Math.max(0, shake - dt * 1.4);
    if (auto) govern(dt);
    render();
    ctx!.putImageData(img, 0, 0);
  }

  function govern(dt: number) {
    if (fps < 27) slow += dt;
    else slow = Math.max(0, slow - dt * 0.5);
    if (fps > 50) fast += dt;
    else fast = 0;
    if (slow > 1.5 && scaleAuto > 0.5) {
      scaleAuto = Math.max(0.5, scaleAuto * 0.85);
      slow = 0;
      alloc();
    } else if (fast > 4 && scaleAuto < 1.25) {
      scaleAuto = Math.min(1.25, scaleAuto * 1.1);
      fast = 0;
      alloc();
    }
  }

  function render() {
    const w = world;
    const top = env.top, hor = env.horizon, fog = env.fog;
    if (env.storm) {
      if (flash <= 0 && rand() < 0.003) flash = 0.12;
    }
    flash = Math.max(0, flash - 1 / 60);
    const light = env.light * (flash > 0 ? 1.8 : 1);
    const far = env.far, near = far * 0.3, invFog = 1 / (far - near);
    const fr = fog[0], fg = fog[1], fb = fog[2];
    const fov = ((cam.fov || 70) * Math.PI) / 180;
    const tanV = Math.tan(fov / 2);
    const proj = H / 2 / tanV;
    const plane = (tanV * W) / H;
    const yaw = cam.yaw + (shake > 0 ? Math.sin(time * 53) * 0.02 * shake : 0);
    const sy = Math.sin(yaw), cy = Math.cos(yaw);
    const dX = -sy, dZ = -cy, rX = cy, rZ = -sy;
    const px = cam.x, pz = cam.z;
    const camGround = groundAt(px, pz);
    const eye = Math.max(0.2, cam.y - camGround);
    let horizon = H / 2 + Math.tan(Math.max(-1.4, Math.min(1.4, cam.pitch))) * proj + (shake > 0 ? Math.sin(time * 61) * 3 * shake : 0);
    horizon = Math.max(-H, Math.min(2 * H, horizon));

    // Sky gradient per row, fog colour below the horizon (the far ground fades into it).
    const fogCol = 0xff000000 | (fb << 16) | (fg << 8) | fr;
    for (let y = 0; y < H; y++) {
      if (y >= horizon) {
        skyRow[y] = fogCol;
        rowDist[y] = (eye * proj) / (y + 0.5 - horizon);
      } else {
        const k = Math.min(1, (horizon - y) / (H * 0.7));
        const m = flash > 0 ? 1.4 : 1;
        const r = Math.min(255, (hor[0] + (top[0] - hor[0]) * k) * m), g = Math.min(255, (hor[1] + (top[1] - hor[1]) * k) * m), b = Math.min(255, (hor[2] + (top[2] - hor[2]) * k) * m);
        skyRow[y] = 0xff000000 | (b << 16) | (g << 8) | r;
        rowDist[y] = 1e9;
      }
    }

    const n = w ? w.size : 0;
    const L = Math.round(light * 256);
    // Lit places stay lit at night: the boost matters more the darker it is.
    const glowK = Math.max(0.25, 1.15 - light) * 256;
    // Shade one texel: light it, then mix toward the fog by distance.
    const shade = (c: number, d: number, k: number) => {
      let f = (d - near) * invFog;
      f = f < 0 ? 0 : f > 1 ? 1 : f;
      const m = (k * (1 - f)) | 0, fm = f * 256;
      let r = ((c & 255) * m + fr * fm) >> 8, g = (((c >> 8) & 255) * m + fg * fm) >> 8, b = (((c >> 16) & 255) * m + fb * fm) >> 8;
      if (r > 255) r = 255;
      if (g > 255) g = 255;
      if (b > 255) b = 255;
      return 0xff000000 | (b << 16) | (g << 8) | r;
    };
    const waterShift = (time * 6) | 0;
    const gl = glassCol;
    const glassSpans: number[] = [];

    for (let col = 0; col < W; col++) {
      const cx = (2 * (col + 0.5)) / W - 1;
      const rx = dX + rX * plane * cx, rz = dZ + rZ * plane * cx;
      let yClip = H; // rows at and below this are drawn
      let mapX = Math.floor(px), mapZ = Math.floor(pz);
      const ddx = rx === 0 ? 1e30 : Math.abs(1 / rx), ddz = rz === 0 ? 1e30 : Math.abs(1 / rz);
      const stepX = rx < 0 ? -1 : 1, stepZ = rz < 0 ? -1 : 1;
      let sideX = rx < 0 ? (px - mapX) * ddx : (mapX + 1 - px) * ddx;
      let sideZ = rz < 0 ? (pz - mapZ) * ddz : (mapZ + 1 - pz) * ddz;
      let tIn = 0.02, side = 0;
      glassSpans.length = 0;
      for (let guard = 0; guard < 400 && yClip > 0 && tIn < far + 1; guard++) {
        const tOut = sideX < sideZ ? sideX : sideZ;
        if (mapX < 0 || mapZ < 0 || mapX >= n || mapZ >= n) break;
        const i = mapZ * n + mapX;
        const t = cellTex[i];
        const tp = t.px;
        const lk = L + cellLight[i] * glowK;
        if (cellSolid[i] && tIn > 0.05) {
          const h = cellH[i];
          // Front face.
          const yb = horizon + (eye * proj) / tIn, yt = horizon + ((eye - h) * proj) / tIn;
          const y0 = Math.max(0, Math.ceil(yt)), y1 = Math.min(yClip, Math.ceil(yb));
          if (y1 > y0) {
            const hx = px + rx * tIn, hz = pz + rz * tIn;
            let u = side === 0 ? hz - Math.floor(hz) : hx - Math.floor(hx);
            if ((side === 0 && rx > 0) || (side === 1 && rz < 0)) u = 1 - u;
            const tu = Math.min(TEX - 1, (u * TEX) | 0);
            const k = lk * (side ? 0.78 : 1);
            const vPer = h / (yb - yt);
            for (let y = y0; y < y1; y++) {
              const wy = h - (y + 0.5 - yt) * vPer; // height up the wall
              const tv = (TEX - 1 - ((((wy % 1) + 1) % 1) * TEX)) | 0;
              const o = y * W + col;
              buf[o] = shade(tp[tv * TEX + tu], tIn, k);
              zbuf[o] = tIn;
            }
          }
          // Its top, when the camera is above it.
          if (eye > h) {
            const ytOut = horizon + ((eye - h) * proj) / tOut;
            const a = Math.max(0, Math.ceil(ytOut)), b = Math.min(yClip, y0);
            const ph = (eye - h) * proj;
            for (let y = b - 1; y >= a; y--) {
              const d = ph / (y + 0.5 - horizon);
              const fx = px + rx * d, fz = pz + rz * d;
              const tu = ((fx - Math.floor(fx)) * TEX) | 0, tv = ((fz - Math.floor(fz)) * TEX) | 0;
              const o = y * W + col;
              buf[o] = shade(tp[(tv & 63) * TEX + (tu & 63)], d, lk * 0.9);
              zbuf[o] = d;
            }
            yClip = Math.min(yClip, Math.max(0, a));
          } else yClip = Math.min(yClip, y0);
        } else {
          // Floor strip of this cell.
          const yFar = Math.max(0, Math.ceil(horizon + (eye * proj) / tOut));
          const yNear = Math.min(yClip, Math.ceil(horizon + (eye * proj) / tIn));
          const wet = water[i];
          for (let y = yNear - 1; y >= yFar; y--) {
            const d = rowDist[y];
            const fx = px + rx * d, fz = pz + rz * d;
            let tu = ((fx - Math.floor(fx)) * TEX) | 0, tv = ((fz - Math.floor(fz)) * TEX) | 0;
            if (wet) tu += waterShift;
            const o = y * W + col;
            buf[o] = shade(tp[(tv & 63) * TEX + (tu & 63)], d, lk);
            zbuf[o] = d + 0.4;
          }
          // A glass pane stands here: remember its face to lay over what's behind.
          if (glass[i] && tIn > 0.05 && glassSpans.length < 12) {
            const yb = horizon + (eye * proj) / tIn, yt = horizon + ((eye - GLASS_H) * proj) / tIn;
            glassSpans.push(Math.max(0, Math.ceil(yt)), Math.min(yClip, Math.ceil(yb)), tIn);
          }
          if (yFar < yClip) yClip = yFar;
        }
        // Nothing farther can show: the tallest thing in the world would still be hidden.
        if (eye < maxH && yClip <= horizon + ((eye - maxH) * proj) / tOut) break;
        if (sideX < sideZ) {
          sideX += ddx;
          mapX += stepX;
          side = 0;
        } else {
          sideZ += ddz;
          mapZ += stepZ;
          side = 1;
        }
        tIn = tOut;
      }
      for (let y = 0; y < yClip; y++) {
        const o = y * W + col;
        buf[o] = skyRow[y];
        zbuf[o] = 1e9;
      }
      // Glass: a pale tint (and a glint line) over everything behind the pane.
      for (let k = glassSpans.length - 3; k >= 0; k -= 3) {
        const g0 = glassSpans[k], g1 = glassSpans[k + 1], d = glassSpans[k + 2];
        for (let y = g0; y < g1; y++) {
          const o = y * W + col;
          if (zbuf[o] <= d) continue;
          const c = buf[o];
          const glint = (y - g0) < 1 || ((col + y) & 31) === 0 ? 0.45 : 0.22;
          buf[o] = (0xff000000 | ((((c >> 16) & 255) * (1 - glint) + gl[2] * glint) << 16) | ((((c >> 8) & 255) * (1 - glint) + gl[1] * glint) << 8) | ((c & 255) * (1 - glint) + gl[0] * glint)) >>> 0;
        }
      }
    }

    // Stars on what's left of the sky.
    if (env.stars && horizon > 0) {
      const hf = fov * (W / H);
      for (const [az, el, c] of stars) {
        let rel = az - yaw;
        rel = ((rel + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
        if (Math.abs(rel) > hf / 2 + 0.1) continue;
        const sx = (W / 2 - Math.tan(rel) * proj) | 0;
        const sy2 = (horizon - Math.tan(el - Math.max(-1.4, Math.min(1.4, cam.pitch)) * 0) * proj) | 0;
        if (sx < 0 || sx >= W || sy2 < 0 || sy2 >= H) continue;
        const o = sy2 * W + sx;
        if (zbuf[o] >= 1e9 && ((time * 2 + az * 9) % 7 > 0.4)) buf[o] = c;
      }
    }

    // Billboards: trees, props, then tokens, far to near.
    const sprites: { d: number; draw: () => void }[] = [];
    const sprite = (tx: Tex, x: number, z: number, base: number, wH: number, wW: number, k: number, opt: { mix?: number; mixK?: number; alpha?: number; name?: string; flipU?: number } = {}) => {
      const relx = x - px, relz = z - pz;
      const depth = relx * dX + relz * dZ;
      if (depth < (opt.name ? 0.45 : 0.8) || depth > far + 1) return;
      const lat = relx * rX + relz * rZ;
      const sx = W / 2 + (lat * proj) / depth;
      const hPx = (wH * proj) / depth, wPx = (Math.abs(wW * (opt.flipU ?? 1)) * proj) / depth;
      if (sx + wPx / 2 < 0 || sx - wPx / 2 >= W || wPx < 0.5) return;
      sprites.push({
        d: depth,
        draw: () => {
          const yb = horizon + ((eye - base) * proj) / depth, yt = yb - hPx;
          const x0 = Math.max(0, Math.ceil(sx - wPx / 2)), x1 = Math.min(W, Math.ceil(sx + wPx / 2));
          const y0 = Math.max(0, Math.ceil(yt)), y1 = Math.min(H, Math.ceil(yb));
          const tw = tx.w, th = tx.h, p = tx.px;
          const alpha = opt.alpha ?? 1;
          const mk = opt.mixK ?? 0, mc = opt.mix ?? 0;
          const flip = (opt.flipU ?? 1) < 0;
          for (let c = x0; c < x1; c++) {
            let tu = Math.min(tw - 1, (((c + 0.5 - (sx - wPx / 2)) / wPx) * tw) | 0);
            if (flip) tu = tw - 1 - tu;
            for (let y = y0; y < y1; y++) {
              const o = y * W + c;
              if (depth >= zbuf[o]) continue;
              if (alpha < 1 && (((c & 1) + ((y & 1) << 1)) + 0.5) / 4 > alpha) continue;
              const tv = Math.min(th - 1, (((y + 0.5 - yt) / hPx) * th) | 0);
              let px2 = p[tv * tw + tu];
              if (px2 >>> 24 < 128) continue;
              if (mk) px2 = (0xff000000 | ((((px2 >> 16) & 255) * (1 - mk) + ((mc >> 16) & 255) * mk) << 16) | ((((px2 >> 8) & 255) * (1 - mk) + ((mc >> 8) & 255) * mk) << 8) | ((px2 & 255) * (1 - mk) + (mc & 255) * mk)) >>> 0;
              buf[o] = shade(px2, depth, k);
            }
          }
          if (opt.name) rects.push({ name: opt.name, x0, x1, y0, y1, depth });
        },
      });
    };
    const maxBills = tier === "potato" ? 70 : tier === "low" ? 120 : tier === "medium" ? 200 : 300;
    let nb = 0;
    for (const b of bills) {
      const dd = Math.abs(b.x - px) + Math.abs(b.z - pz);
      if (dd > far * 1.4) continue;
      if (nb++ > maxBills) break;
      const i = n ? Math.min(n * n - 1, Math.max(0, Math.floor(b.z) * n + Math.floor(b.x))) : 0;
      const k = b.lit ? Math.max(L, 300) * (0.92 + 0.08 * Math.sin(time * 13 + b.x * 3)) : L + (cellLight[i] ?? 0) * glowK;
      sprite(b.tex, b.x, b.z, b.y - camGround, b.h, b.w, k);
    }
    const RED = 0xff2020e0, BLUE = 0xffd08040, GREEN = 0xff60ff70, GOLD = 0xff60e0ff;
    for (const t of toks.values()) {
      // Your own party at your shoulder would fill the screen: in first person they're "you".
      if (t.kind === "hero" && Math.hypot(t.x - px, t.z - pz) < 1.3 && eye < 2) continue;
      if (t.hidden > 0 && !(t.anim && t.anim.fam === "vanish")) continue;
      let x = t.x, z = t.z, hop = 0, wH = t.wH, wW = t.wW, flipU = 1;
      let k = L + (n ? cellLight[Math.min(n * n - 1, Math.max(0, Math.floor(z) * n + Math.floor(x)))] * glowK : 0);
      let mix = 0, mixK = 0, alpha = t.fadeIn;
      if (t.figure?.glow) k = Math.max(k, 290);
      if (t.figure?.floats) hop += 0.35 + Math.sin(time * 2 + x) * 0.06;
      const walking = t.t < t.dur;
      if (walking) hop += Math.abs(Math.sin(time * 11)) * 0.07;
      const a = t.anim;
      if (a) {
        const u = a.t, p = Math.min(1, u / a.len);
        const bump = Math.sin(p * Math.PI);
        switch (a.fam) {
          case "attack": case "move": case "give": {
            const s = Math.sin(Math.min(1, u / 0.5) * Math.PI) * (a.fam === "attack" ? 0.45 : 0.3);
            x += a.dx * s;
            z += a.dz * s;
            if (a.fam === "move") hop += Math.abs(Math.sin(u * 12)) * 0.08;
            break;
          }
          case "shoot": case "throw": {
            // Recoil away from the target.
            const s = Math.max(0, 1 - u / 0.25) * 0.15;
            x -= a.dx * s;
            z -= a.dz * s;
            if (a.fam === "throw") hop += bump * 0.1;
            break;
          }
          case "cast": case "summon":
            k = Math.max(k, L) * (1 + 0.8 * Math.max(0, 1 - u / 0.6));
            hop += Math.sin(Math.min(1, u / 0.6) * Math.PI) * 0.15;
            mix = GOLD;
            mixK = 0.35 * bump;
            break;
          case "heal":
            mix = GREEN;
            mixK = 0.4 * bump;
            break;
          case "defend":
            wW *= 1 + 0.12 * bump;
            wH *= 1 - 0.1 * bump;
            mix = 0xffffffff;
            mixK = u < 0.15 ? 0.5 : 0;
            break;
          case "hurt":
            if (u < 0.5) {
              mix = RED;
              mixK = 0.55;
            }
            x += Math.sin(u * 60) * 0.04 * (1 - p);
            break;
          case "flee": {
            const s = Math.sin(p * Math.PI) * 0.6;
            x -= a.dx * s;
            z -= a.dz * s;
            hop += Math.abs(Math.sin(u * 14)) * 0.08;
            break;
          }
          case "sneak":
            wH *= 0.75;
            alpha = Math.min(alpha, 0.5 + 0.5 * (1 - bump));
            break;
          case "celebrate":
            hop += Math.abs(Math.sin(p * Math.PI * 2)) * 0.35;
            break;
          case "grieve":
            wH *= 1 - 0.15 * bump;
            mix = BLUE;
            mixK = 0.35 * bump;
            break;
          case "bow":
            wH *= 1 - 0.18 * bump;
            break;
          case "vanish":
            alpha = Math.min(alpha, 1 - p);
            mix = 0xffffffff;
            mixK = 0.6 * (1 - p);
            break;
          case "appear":
            mix = 0xffffffff;
            mixK = 0.6 * (1 - p);
            break;
          case "transform":
            flipU = Math.cos(p * Math.PI * 4);
            wH *= 1 + 0.25 * bump;
            mix = 0xffffffff;
            mixK = 0.4 * bump;
            break;
          case "explode":
            wW *= 1 + 0.3 * bump;
            wH *= 1 + 0.3 * bump;
            mix = 0xff40a0ff;
            mixK = 0.5 * bump;
            break;
          case "sleep":
            wH *= 1 - 0.35 * Math.min(1, p * 3);
            break;
          case "eat":
            hop += Math.abs(Math.sin(u * 9)) * 0.05;
            break;
          case "shout":
            hop += Math.abs(Math.sin(u * 20)) * 0.06 * (1 - p);
            x += Math.sin(u * 50) * 0.02 * (1 - p);
            break;
          case "fall": case "die": case "rise":
            break;
          default:
            hop += Math.abs(Math.sin(Math.min(1, u / 0.6) * Math.PI * 2)) * 0.18;
        }
      }
      if (t.fallen > 0) {
        // Tip over (squash) quickly, lie there, get back up at the end.
        const into = Math.min(1, (6 - t.fallen) / 0.4), out = t.fallen < 0.5 ? 1 - t.fallen / 0.5 : 0;
        wH *= 1 - 0.65 * into * (1 - out);
      }
      if (t.dead > 0) {
        wH *= 1 - 0.65 * Math.min(1, t.dead * 3);
        alpha = Math.min(alpha, 1 - 0.6 * t.dead);
      }
      const base = groundAt(x, z) - camGround + hop;
      sprite(t.tex, x, z, base, wH, wW, k, { mix, mixK, alpha, name: t.name, flipU });
    }
    sprites.sort((a, b) => b.d - a.d);
    rects = [];
    for (const s of sprites) s.draw();
    rects.reverse(); // nearest first, for pick()

    // Effect particles: little squares sized by distance, depth tested.
    for (const p of parts) {
      const relx = p.x - px, relz = p.z - pz;
      const depth = relx * dX + relz * dZ;
      if (depth < 0.3 || depth > far + 2) continue;
      const lat = relx * rX + relz * rZ;
      const sx = W / 2 + (lat * proj) / depth;
      const sy2 = horizon + ((eye - (p.y - camGround)) * proj) / depth;
      const s = Math.max(1, Math.min(6, (p.size * proj) / depth)) | 0;
      const fade = p.life / p.max;
      if (fade < 0.25 && ((sx | 0) + (sy2 | 0)) & 1) continue;
      for (let yy = (sy2 - s / 2) | 0, ye = yy + s; yy < ye; yy++) {
        if (yy < 0 || yy >= H) continue;
        for (let xx = (sx - s / 2) | 0, xe = xx + s; xx < xe; xx++) {
          if (xx < 0 || xx >= W) continue;
          const o = yy * W + xx;
          if (depth >= zbuf[o]) continue;
          buf[o] = p.col;
        }
      }
    }

    // Weather in screen space.
    if (env.rain) {
      const streak = 0xffc8ccd4 >>> 0;
      for (let i = 0; i < env.rain * (W / 320); i++) {
        const x = (rand() * W) | 0, y0 = (rand() * H) | 0, len = 3 + ((rand() * 5) | 0);
        for (let y = y0; y < Math.min(H, y0 + len); y++) {
          const o = y * W + Math.min(W - 1, x + ((y - y0) >> 2));
          const c = buf[o];
          buf[o] = 0xff000000 | (((((c >> 16) & 255) + ((streak >> 16) & 255)) >> 1) << 16) | (((((c >> 8) & 255) + ((streak >> 8) & 255)) >> 1) << 8) | (((c & 255) + (streak & 255)) >> 1);
        }
      }
    }
    if (env.snow) {
      for (let i = 0; i < env.snow * (W / 320); i++) {
        // Flakes drift with time; each keeps its own column so they read as falling.
        const sx = (i * 97.3 + Math.sin(time + i) * 6 - cam.yaw * W * 0.5) % W;
        const x = ((sx + W) % W) | 0, y = (((i * 53.7 + time * (18 + (i % 7) * 4)) % H) + H) % H | 0;
        buf[y * W + x] = 0xfff4f4f8;
      }
    }
    const fl = env.flakes;
    if (fl) {
      const sc = W / 320;
      for (let i = 0; i < fl.n * sc; i++) {
        if (fl.twinkle && Math.sin(time * 3 + i * 1.7) < -0.2) continue;
        const sp = 0.6 + ((i * 37) % 10) / 25;
        const sx = (i * 97.3 + time * fl.vx * sp * sc + Math.sin(time * 1.3 + i) * 4 - cam.yaw * W * 0.5) % W;
        const x = ((sx + W) % W) | 0;
        const y = ((((i * 53.7 + time * fl.vy * sp * sc) % H) + H) % H) | 0;
        const c = fl.cols[i % fl.cols.length];
        for (let yy = y; yy < Math.min(H, y + fl.size); yy++) for (let xx = x; xx < Math.min(W, x + fl.size + (Math.abs(fl.vx) > 150 ? 2 : 0)); xx++) buf[yy * W + xx] = c;
      }
    }
    // An effect's flash over everything.
    if (tint.k > 0.01) {
      const k = Math.min(0.85, tint.k), [cr, cg, cb] = tint.col;
      for (let o = 0; o < W * H; o++) {
        const c = buf[o];
        buf[o] = (0xff000000 | ((((c >> 16) & 255) * (1 - k) + cb * k) << 16) | ((((c >> 8) & 255) * (1 - k) + cg * k) << 8) | ((c & 255) * (1 - k) + cr * k)) >>> 0;
      }
    }
  }

  function pick(cx: number, cy: number): string | null {
    const bx = (cx * W) / Math.max(1, cssW), by = (cy * H) / Math.max(1, cssH);
    for (const r of rects) {
      if (bx >= r.x0 - 1 && bx <= r.x1 + 1 && by >= r.y0 - 1 && by <= r.y1 + 1) return r.name;
    }
    return null;
  }

  return {
    setWorld,
    setCamera(p) {
      Object.assign(cam, p);
    },
    animate,
    effect,
    pick,
    tokenPos(name) {
      const t = toks.get(name);
      return t ? { x: t.x, y: groundAt(t.x, t.z), z: t.z } : null;
    },
    resize(w, h) {
      cssW = Math.max(1, w);
      cssH = Math.max(1, h);
      alloc();
    },
    frame,
    setQuality(q) {
      auto = q === "auto";
      if (auto) {
        tier = "medium";
        scaleAuto = 1;
      } else tier = q as QualityTier;
      alloc();
    },
    stats(): EngineStats {
      const dpr = typeof devicePixelRatio === "number" ? devicePixelRatio : 1;
      return { fps: Math.round(fps), scale: Math.round((W / (cssW * dpr)) * 100) / 100, tier, drawCalls: 1, triangles: 0, backend: "canvas" };
    },
    dispose() {
      disposed = true;
      toks.clear();
      texes.clear();
      parts.length = 0;
    },
  };
}
