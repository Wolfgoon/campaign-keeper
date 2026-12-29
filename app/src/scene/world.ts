// TileMapView -> WorldModel: the 3-D shape of an area. Pure (no DOM, no three.js), deterministic
// (same view in, same world out), and forgiving: short or missing rows, unknown letters and an
// empty view all compile. See types.ts for the coordinate conventions.

import { figureFor, fxFor, lightOf, moodFor, propFor, styleFor } from "./lexicon";
import type { CameraPose, Prop, PropKind, Style, TileMapView, TokenKind, TokenPlace, Walk, Weather, WorldModel } from "./types";

/** The host's letters (src-tauri/src/tilemap.rs TERRAIN), used when a view leaves `terrain` out. */
export const DEFAULT_TERRAIN: Record<string, string> = {
  ".": "grass", T: "forest", "~": "water", W: "deep", ":": "sand", "=": "road", ",": "dirt", _: "floor", "#": "wall",
  "^": "mountain", "*": "snow", "%": "swamp", "!": "lava", H: "bridge", D: "door", B: "building", C: "cave", f: "farm",
  o: "rock", " ": "void",
  i: "ice", a: "ash", m: "mud", s: "stone", M: "marble", c: "carpet", p: "planks", X: "metal", t: "tiles", n: "concrete",
  A: "asphalt", G: "glass", h: "hull", Y: "crystal", k: "coral", b: "seabed", J: "jungle", d: "dunes", "|": "cliff", O: "pit",
  "&": "acid", r: "rubble", "+": "fence", Q: "hedge", F: "flowers", g: "grave", R: "ruins", K: "tower", Z: "machine", L: "shelf",
  P: "pillar", S: "space",
};

/** The water surface sits here; the ground under water is below it. */
export const WATER_LEVEL = -0.05;
/** Where a bridge deck's top is. */
export const BRIDGE_TOP = WATER_LEVEL + 0.32;
export const EYE_HEIGHT = 1.0;

const VOID_Y = -3;
/** Top of a cliff, and the floor of a pit. */
export const CLIFF_H = 2.5;
export const PIT_Y = -2;
/** Nothing under it: void, and open space (the starfield shows through). */
const VOIDISH = new Set(["void", "space"]);
/** Built ground: its tiles keep their corners flat. */
const FLAT = new Set(["floor", "wall", "building", "door", "road", "stone", "marble", "carpet", "planks", "metal", "tiles", "concrete", "asphalt", "glass", "hull", "tower", "machine", "shelf", "pillar"]);
const NATURAL = new Set(["grass", "forest", "sand", "dirt", "snow", "swamp", "farm", "rock", "cave", "road", "ice", "ash", "mud", "seabed", "rubble", "flowers", "grave", "jungle", "coral", "crystal", "hedge", "ruins", "fence"]);
const BLOCKED = new Set(["wall", "building", "deep", "mountain", "void", "lava", "rock", "glass", "hull", "tower", "machine", "shelf", "pillar", "fence", "hedge", "ruins", "crystal", "coral", "cliff", "pit", "acid", "space"]);
/** Stops sight (and the camera): glass is see-through, low things (fences, machines, hedges) are looked over. */
const SOLID = new Set(["wall", "building", "mountain", "hull", "tower", "shelf", "pillar", "cliff"]);
/** Where a camera must not stand even though sight passes: inside a hedge, a machine, a crystal cluster… */
const CAMERA_BLOCK = new Set([...SOLID, "glass", "machine", "hedge", "fence", "crystal", "coral", "ruins"]);
const WATERY = new Set(["water", "deep", "bridge"]);
/** Rooms: floors (stone halls, sci-fi decks, offices) with walls or bulkheads round them, in the dark. */
const INDOORISH = new Set(["void", "floor", "wall", "door", "cave", "metal", "hull", "tiles", "carpet", "marble", "shelf", "machine", "pillar", "glass"]);
const ENCLOSING = new Set(["void", "wall", "hull"]);
/** A `prop` line on one of these would be buried inside it: dropped. */
const BURIES = new Set(["wall", "building", "tower", "hull", "shelf", "cliff", "mountain", "pillar", "rock", "machine", "glass", "void"]);

/** Should the camera (director) keep out of a tile with this ground? */
export function blocksCamera(ground: string): boolean {
  return CAMERA_BLOCK.has(ground);
}

// ---------------------------------------------------------------------------------------------
// Deterministic noise.

function hashStr(s: string) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return h;
}

/** 0..1 from integer coordinates and a seed. */
export function hash01(x: number, y: number, seed = 0) {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 2246822519)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 4294967296;
}

function valueNoise(x: number, y: number, seed: number) {
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = x - x0, fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const a = hash01(x0, y0, seed), b = hash01(x0 + 1, y0, seed), c = hash01(x0, y0 + 1, seed), d = hash01(x0 + 1, y0 + 1, seed);
  return (a + (b - a) * sx) + ((c + (d - c) * sx) - (a + (b - a) * sx)) * sy;
}

/** About -1..1, two octaves, gentle. */
function fbm(x: number, y: number, seed: number) {
  return (valueNoise(x / 7, y / 7, seed) * 0.7 + valueNoise(x / 2.5, y / 2.5, seed + 1) * 0.3) * 2 - 1;
}

/** Height of a house's walls: one or two storeys whatever the footprint (big blocks get wider, not taller). */
export function houseHeight(w: number, d: number, seed: number) {
  return Math.min(3.1, 2.2 + Math.min(1, (Math.max(w, d) - 1) / 5) * 0.5 + seed * 0.4);
}

/**
 * How a door tile is built. "inset": in the line of a house's wall (the house covers the tile and the
 * door is a leaf on its face). "porch": next to a house, outside it (a leaf on the house's face).
 * "frame": anywhere else (an opening with posts and a lintel in a wall run).
 */
export function doorStyle(at: (x: number, y: number) => string, x: number, y: number): "inset" | "porch" | "frame" {
  const b = (g: string) => g === "building";
  if ((b(at(x - 1, y)) && b(at(x + 1, y))) || (b(at(x, y - 1)) && b(at(x, y + 1)))) return "inset";
  const wall = (g: string) => g === "wall";
  if (wall(at(x - 1, y)) || wall(at(x + 1, y)) || wall(at(x, y - 1)) || wall(at(x, y + 1))) return "frame";
  if (b(at(x - 1, y)) || b(at(x + 1, y)) || b(at(x, y - 1)) || b(at(x, y + 1))) return "porch";
  return "frame";
}

// ---------------------------------------------------------------------------------------------

function readGround(view: TileMapView): { size: number; ground: string[] } {
  const size = Math.max(1, Math.min(256, Math.floor(Number(view?.size) || (view?.rows?.length ?? 0) || 64)));
  const table = view?.terrain && Object.keys(view.terrain).length ? view.terrain : DEFAULT_TERRAIN;
  const rows = Array.isArray(view?.rows) ? view.rows : [];
  const ground: string[] = new Array(size * size);
  for (let y = 0; y < size; y++) {
    const row = typeof rows[y] === "string" ? rows[y] : "";
    for (let x = 0; x < size; x++) {
      const ch = row[x];
      // Past the end of a row is nothing; a letter we don't know is plain ground (the host does the same).
      ground[y * size + x] = ch === undefined ? "void" : (table[ch] ?? DEFAULT_TERRAIN[ch] ?? "grass");
    }
  }
  return { size, ground };
}

/** Distance (in tiles, 4-neighbour) from each tile in `set` to the nearest tile outside it. */
function insideDistance(size: number, inSet: (i: number) => boolean) {
  const d = new Int32Array(size * size);
  const q: number[] = [];
  for (let i = 0; i < size * size; i++) {
    if (!inSet(i)) continue;
    const x = i % size, y = (i / size) | 0;
    let edge = false;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= size || ny >= size || !inSet(ny * size + nx)) edge = true;
    }
    if (edge) { d[i] = 1; q.push(i); }
  }
  for (let h = 0; h < q.length; h++) {
    const i = q[h], x = i % size, y = (i / size) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
      const j = ny * size + nx;
      if (inSet(j) && d[j] === 0) { d[j] = d[i] + 1; q.push(j); }
    }
  }
  return d;
}

/** Greedy rectangles covering every tile for which `take` is true (each tile in exactly one). */
export function greedyRects(size: number, take: (x: number, y: number) => boolean) {
  const used = new Uint8Array(size * size);
  const out: { x: number; y: number; w: number; h: number }[] = [];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (used[y * size + x] || !take(x, y)) continue;
      let w = 1;
      while (x + w < size && !used[y * size + x + w] && take(x + w, y)) w++;
      let h = 1;
      grow: while (y + h < size) {
        for (let k = 0; k < w; k++) if (used[(y + h) * size + x + k] || !take(x + k, y + h)) break grow;
        h++;
      }
      for (let j = 0; j < h; j++) for (let k = 0; k < w; k++) used[(y + j) * size + x + k] = 1;
      out.push({ x, y, w, h });
    }
  }
  return out;
}

/** Runs of tiles: horizontal runs of 2+, then whatever is left as vertical runs. */
function runs(size: number, take: (x: number, y: number) => boolean) {
  const used = new Uint8Array(size * size);
  const out: { x: number; y: number; w: number; h: number }[] = [];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (used[y * size + x] || !take(x, y)) continue;
      let w = 1;
      while (x + w < size && take(x + w, y)) w++;
      if (w < 2) continue;
      for (let k = 0; k < w; k++) used[y * size + x + k] = 1;
      out.push({ x, y, w, h: 1 });
    }
  }
  for (let x = 0; x < size; x++) {
    for (let y = 0; y < size; y++) {
      if (used[y * size + x] || !take(x, y)) continue;
      let h = 1;
      while (y + h < size && !used[(y + h) * size + x] && take(x, y + h)) h++;
      for (let k = 0; k < h; k++) used[(y + k) * size + x] = 1;
      out.push({ x, y, w: 1, h });
    }
  }
  return out;
}

const KINDS = new Set<string>(["hero", "ally", "npc", "enemy", "monster", "item", "chest", "camp", "quest", "animal", "undead", "spirit", "robot", "vehicle", "boss"]);
const WEATHERS = new Set<string>(["clear", "rain", "fog", "snow", "storm", "sandstorm", "blizzard", "ash", "wind", "leaves", "embers", "spores"]);

/** Footprint and height (w along X, d along Z, h) of each prop kind a `prop` line can make. */
export const PROP_SIZE: Partial<Record<PropKind, [number, number, number]>> = {
  table: [1, 0.7, 0.8], chair: [0.5, 0.5, 0.9], bed: [0.9, 0.95, 0.55], barrel: [0.5, 0.5, 0.7], crate: [0.6, 0.6, 0.6],
  statue: [0.6, 0.6, 1.9], altar: [1, 0.6, 0.9], fire: [0.6, 0.6, 0.5], torch: [0.15, 0.15, 1.4], lamp: [0.25, 0.25, 2.4],
  fountain: [1, 1, 1.1], well: [0.9, 0.9, 1], throne: [0.8, 0.7, 1.6], console: [0.9, 0.5, 1.1], car: [0.9, 1.8, 0.8],
  cart: [0.8, 1.3, 0.9], boat: [0.9, 1.9, 0.7], tent: [1, 1, 1.2], sign: [0.6, 0.15, 1.2], bones: [0.6, 0.5, 0.2],
  cage: [0.8, 0.8, 1.4], anvil: [0.5, 0.3, 0.5], cauldron: [0.6, 0.6, 0.6], bush: [0.8, 0.8, 0.7], banner: [0.5, 0.1, 2.2],
  pipe: [0.35, 0.35, 2.2], tank: [0.9, 0.9, 1.8], hologram: [0.6, 0.6, 1.4], portal: [1, 0.3, 2.2], candle: [0.15, 0.15, 0.4],
  bench: [0.9, 0.35, 0.45], counter: [1, 0.5, 1], cannon: [0.6, 1.1, 0.6], debris: [0.8, 0.8, 0.4], vase: [0.3, 0.3, 0.5],
  rug: [0.95, 0.95, 0.02], stairs: [0.9, 0.9, 0.9], bookcase: [0.9, 0.35, 1.9], screen: [1, 0.12, 1.3], stalagmite: [0.4, 0.4, 1.3],
  log: [0.9, 0.3, 0.3], tree: [1.1, 1.1, 2.3], pine: [0.9, 0.9, 2.8], palm: [1, 1, 3], deadtree: [1, 1, 2.2], jungletree: [1.3, 1.3, 3.2],
  mushroom: [0.6, 0.6, 0.7], rock: [0.7, 0.6, 0.5], crystal: [0.5, 0.5, 1.1], coral: [0.6, 0.6, 0.8], kelp: [0.3, 0.3, 1.8],
  pillar: [0.5, 0.5, 2.6], grave: [0.5, 0.18, 0.7], fence: [1, 0.12, 0.9], machine: [0.9, 0.9, 1.3], flower: [0.5, 0.5, 0.3],
  hedge: [1, 0.5, 1.2], rubble: [0.5, 0.5, 0.3], ruin: [1, 0.35, 1.2], thing: [0.5, 0.5, 0.6],
};
/** Props that have a front: they turn their back to a wall (or face the party). */
const FACING = new Set<PropKind>(["console", "screen", "throne", "bookcase", "altar", "sign", "statue", "bench", "chair", "counter", "bed", "portal", "banner", "stairs"]);
/** Props with a long axis: they line up with the road they stand on. */
const ALONG = new Set<PropKind>(["car", "cart", "boat", "log", "table", "bench"]);

const CORAL_TINTS = ["#e0785c", "#f09cc0", "#ffb060", "#c070e0", "#f2d36a"];
const FLOWER_TINTS = ["#e8433a", "#f2c42e", "#f08ac8", "#9a6af0", "#ffffff", "#ff8a3a"];
const GLOW_TINTS = ["#7affd0", "#d08aff", "#8ad0ff"];
const ALIEN_TINTS = ["#4fd1c5", "#b26ae0", "#e0c94f"];

/** Split a rectangle into pieces no bigger than `m` x `m` (a block of towers is several towers). */
function chunks(r: { x: number; y: number; w: number; h: number }, m: number) {
  const out: typeof r[] = [];
  for (let y = r.y; y < r.y + r.h; y += m) for (let x = r.x; x < r.x + r.w; x += m) out.push({ x, y, w: Math.min(m, r.x + r.w - x), h: Math.min(m, r.y + r.h - y) });
  return out;
}

export function compileWorld(view: TileMapView): WorldModel {
  const { size, ground } = readGround(view);
  const name = typeof view?.name === "string" ? view.name : "";
  const seed = hashStr(name) & 0xffff;
  const N = size * size;
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= size || y >= size ? "void" : ground[y * size + x]);

  const counts: Record<string, number> = {};
  let indoorish = 0, enclosing = 0;
  for (const g of ground) {
    counts[g] = (counts[g] ?? 0) + 1;
    if (INDOORISH.has(g)) indoorish++;
    if (ENCLOSING.has(g)) enclosing++;
  }
  const style: Style = styleFor(typeof view?.setting === "string" ? view.setting : "", name, counts);
  // Out in space you see the stars even from inside a ship: never the dark indoor sky there.
  const indoor = style.id !== "space" && indoorish / N >= 0.7 && enclosing / N >= 0.25;

  // Per-tile target heights.
  const mountDist = insideDistance(size, (i) => ground[i] === "mountain");
  const tileH = new Float32Array(N);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x, g = ground[i];
      const n = fbm(x, y, seed);
      let h: number;
      if (VOIDISH.has(g)) h = VOID_Y;
      else if (g === "water" || g === "bridge") h = WATER_LEVEL - 0.35;
      else if (g === "deep") h = WATER_LEVEL - 0.9;
      else if (g === "mountain") h = Math.min(6, 1.4 + 1.15 * (mountDist[i] - 1) + n * 0.6 + hash01(x, y, seed + 7) * 0.5);
      else if (g === "lava" || g === "acid") h = 0.02;
      else if (g === "cliff") h = CLIFF_H + n * 0.12;
      else if (g === "pit") h = PIT_Y;
      else if (g === "dunes") h = 0.2 + valueNoise(x / 4, y / 6, seed + 3) * 0.55 + Math.sin((x + y * 0.6) / 2.2) * 0.12;
      else if (FLAT.has(g) || indoor) h = g === "cave" ? 0.05 + n * 0.08 : 0.1;
      else if (NATURAL.has(g)) h = g === "ice" ? 0.12 + n * 0.04 : 0.18 + n * 0.22 + (g === "rock" ? 0.12 : 0) + (g === "swamp" || g === "mud" ? -0.12 : 0);
      else h = 0.15;
      tileH[i] = h;
    }
  }
  // Soften mountain slopes a little (one blur pass over mountain tiles only).
  const blurred = tileH.slice();
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      if (ground[i] !== "mountain") continue;
      let s = 0, c = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= size || ny >= size || VOIDISH.has(ground[ny * size + nx])) continue;
        const w = dx === 0 && dy === 0 ? 2 : 1;
        s += tileH[ny * size + nx] * w; c += w;
      }
      blurred[i] = Math.max(1.2, s / c);
    }
  }

  // Corner heights: average of the touching tiles, ignoring void unless all four are void (so floors
  // don't slope down into the dark), and keeping flat built ground flat. Cliff tops and pit floors
  // only pull a corner when they are most of what touches it, so the ground beside them stays
  // level and the drop happens inside the cliff / pit tile.
  const S1 = size + 1;
  const heights = new Float32Array(S1 * S1);
  for (let z = 0; z <= size; z++) {
    for (let x = 0; x <= size; x++) {
      let s = 0, c = 0, sp = 0, spc = 0, flatMin = Infinity, anyWater = false, anyDry = false;
      for (const [tx, tz] of [[x - 1, z - 1], [x, z - 1], [x - 1, z], [x, z]]) {
        if (tx < 0 || tz < 0 || tx >= size || tz >= size) continue;
        const i = tz * size + tx, g = ground[i];
        if (VOIDISH.has(g)) continue;
        if (g === "cliff" || g === "pit") {
          sp += blurred[i]; spc++;
          continue;
        }
        if (WATERY.has(g)) anyWater = true;
        else anyDry = true;
        if (FLAT.has(g) && g !== "road") flatMin = Math.min(flatMin, blurred[i]);
        s += blurred[i]; c++;
      }
      let h: number;
      if (spc > c) h = sp / spc;
      else {
        h = c ? s / c : VOID_Y;
        // Built ground (walls, houses, floors) wants its own corners flat; water still wins at shores.
        if (flatMin !== Infinity && !anyWater) h = flatMin;
        // A shore corner (water and dry land meet) sits just above the water, so the surface meets
        // the bank on the slope inside the water tile instead of ending in a hard edge in mid air.
        if (anyWater && anyDry) h = Math.max(h, WATER_LEVEL + 0.04);
      }
      heights[z * S1 + x] = h;
    }
  }

  const walkable = new Uint8Array(N);
  const solid = new Uint8Array(N);
  // A door in the line of a house's wall is part of the house (its leaf is drawn on the face).
  const insetDoor = (x: number, y: number) => at(x, y) === "door" && doorStyle(at, x, y) === "inset";
  for (let i = 0; i < N; i++) {
    const g = ground[i];
    const inset = g === "door" && insetDoor(i % size, (i / size) | 0);
    walkable[i] = BLOCKED.has(g) || inset ? 0 : 1;
    // Indoors the void around the rooms is solid rock: sight and the camera treat it as such.
    solid[i] = SOLID.has(g) || inset || (indoor && (g === "rock" || g === "void")) ? 1 : 0;
  }

  // ---- props
  const props: Prop[] = [];
  const cornerMin = (x0: number, z0: number, w: number, d: number) => {
    let m = Infinity;
    for (let z = z0; z <= z0 + d; z++) for (let x = x0; x <= x0 + w; x++) m = Math.min(m, heights[z * S1 + x]);
    return m === Infinity ? 0 : m;
  };
  const tileGround = (x: number, z: number) => cornerMin(x, z, 1, 1);
  const gAt = (x: number, z: number) => groundAtRaw(heights, size, x, z);
  const is = (g: string) => (x: number, y: number) => at(x, y) === g;

  // Walls (and the other walls: glass panes, sci-fi bulkheads, shelving, fences, hedges): merged runs.
  const wallH = indoor ? 2.6 : 2.2;
  const RUNS: [string, PropKind, number][] = [["wall", "wall", wallH], ["glass", "glass", 2.4], ["hull", "hull", Math.max(wallH, 2.6)], ["shelf", "shelf", 1.9], ["fence", "fence", 0.9], ["hedge", "hedge", 1.3]];
  for (const [g, kind, h] of RUNS) {
    for (const r of runs(size, is(g))) {
      props.push({ kind, x: r.x + r.w / 2, z: r.y + r.h / 2, y: cornerMin(r.x, r.y, r.w, r.h), w: r.w, d: r.h, h, rot: 0, seed: hash01(r.x, r.y, seed + 11), tex: g });
    }
  }

  // Buildings: connected building tiles as few rectangles as possible, each one house with a roof.
  // A city style builds them up into blocks of flats; elsewhere one or two storeys.
  const houseTop = new Float32Array(N);
  const city = style.building === "tower";
  for (const r of greedyRects(size, (x, y) => at(x, y) === "building" || insetDoor(x, y))) {
    const s = hash01(r.x, r.y, seed + 13);
    const h = city ? 3.4 + s * 3.2 : houseHeight(r.w, r.h, s);
    const y = cornerMin(r.x, r.y, r.w, r.h);
    const cx = r.x + r.w / 2, cz = r.y + r.h / 2;
    props.push({ kind: "building", x: cx, z: cz, y, w: r.w, d: r.h, h, rot: 0, seed: s, tex: "building" });
    for (let j = 0; j < r.h; j++) for (let k = 0; k < r.w; k++) houseTop[(r.y + j) * size + r.x + k] = h;
    const alongX = r.w >= r.h;
    const span = alongX ? r.h : r.w;
    props.push({ kind: "roof", x: cx, z: cz, y: y + h, w: r.w + 0.3, d: r.h + 0.3, h: style.roof === "flat" || style.roof === "none" ? 0.25 : Math.min(1.9, 0.5 + span * 0.32), rot: alongX ? 0 : Math.PI / 2, seed: s, tex: "building" });
  }

  // Towers: skyscrapers, keeps, spires (the style says which); a big block is several towers.
  for (const big of greedyRects(size, is("tower"))) {
    for (const r of chunks(big, 4)) {
      const s = hash01(r.x, r.y, seed + 15);
      const h = 6 + s * 6;
      props.push({ kind: "tower", x: r.x + r.w / 2, z: r.y + r.h / 2, y: cornerMin(r.x, r.y, r.w, r.h), w: r.w, d: r.h, h, rot: 0, seed: s, tex: "tower" });
      for (let j = 0; j < r.h; j++) for (let k = 0; k < r.w; k++) houseTop[(r.y + j) * size + r.x + k] = h;
    }
  }

  // Cliff faces: a rock block on every cliff tile at the edge, up to the cliff top.
  for (const r of greedyRects(size, (x, y) => at(x, y) === "cliff" && [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => at(x + dx, y + dy) !== "cliff"))) {
    const y = cornerMin(r.x, r.y, r.w, r.h);
    props.push({ kind: "cliff", x: r.x + r.w / 2, z: r.y + r.h / 2, y, w: r.w, d: r.h, h: Math.max(0.5, CLIFF_H - y), rot: 0, seed: hash01(r.x, r.y, seed + 17), tex: "cliff" });
  }

  // Trees: forests grow the style's trees (palms, dead trees, glowing mushrooms, coral…); jungle is denser.
  const treeOf = (g: string, cold: number, x: number, y: number, k: number): { kind: PropKind; tint?: string; hk: number; wk: number } => {
    const r = hash01(x, y, seed + 29 + k);
    let t = style.tree;
    if (g === "jungle" && (t === "broadleaf" || t === "pine" || t === "palm")) t = "jungle";
    switch (t) {
      case "pine": return { kind: "pine", hk: 1, wk: 1 };
      case "palm": return { kind: "palm", hk: 1, wk: 1 };
      case "dead": return { kind: "deadtree", hk: 1, wk: 1 };
      case "jungle": return r < 0.15 ? { kind: "palm", hk: 1.1, wk: 1 } : { kind: "jungletree", hk: 1, wk: 1 };
      case "coral": return r < 0.4 ? { kind: "kelp", hk: 1.2, wk: 1 } : { kind: "coral", tint: CORAL_TINTS[Math.floor(r * 97) % CORAL_TINTS.length], hk: 1.6, wk: 1.6 };
      case "glow": return r < 0.6 ? { kind: "mushroom", tint: GLOW_TINTS[Math.floor(r * 89) % GLOW_TINTS.length], hk: 3, wk: 2.2 } : { kind: "tree", tint: GLOW_TINTS[Math.floor(r * 71) % GLOW_TINTS.length], hk: 1, wk: 1 };
      case "alien": return { kind: r < 0.3 ? "mushroom" : "tree", tint: ALIEN_TINTS[Math.floor(r * 83) % ALIEN_TINTS.length], hk: r < 0.3 ? 3 : 1, wk: r < 0.3 ? 2.2 : 1 };
      default: return { kind: cold > 2 || r < 0.18 ? "pine" : "tree", hk: 1, wk: 1 };
    }
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const g = at(x, y);
      if (g !== "forest" && g !== "jungle") continue;
      let cold = 0;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const c = at(x + dx, y + dy); if (c === "snow" || c === "mountain" || c === "ice") cold++; }
      // Deep inside a wood nobody sees the trunks: thin it out (keeps big jungles and fey woods cheap
      // and stops the camera ending up inside a wall of canopy). Edges stay full.
      let deep = true;
      for (let dy = -1; dy <= 1 && deep; dy++) for (let dx = -1; dx <= 1; dx++) { const c = at(x + dx, y + dy); if (c !== "forest" && c !== "jungle") { deep = false; break; } }
      if (deep && hash01(x, y, seed + 19) < 0.5) continue;
      const count = deep ? 1 : g === "jungle" ? (hash01(x, y, seed + 21) < 0.6 ? 1 : 2) : hash01(x, y, seed + 21) < 0.45 ? 2 : 1;
      for (let k = 0; k < count; k++) {
        const s = hash01(x * 3 + k, y * 5 - k, seed + 23);
        const spread = count === 1 ? 0.35 : 0.55;
        const jx = (hash01(x, y + k * 97, seed + 25) - 0.5) * spread;
        const jz = (hash01(x + k * 89, y, seed + 27) - 0.5) * spread;
        const ox = count === 1 ? 0 : count === 2 ? (k ? 0.2 : -0.2) : [-0.22, 0.22, 0][k];
        const oz = count === 1 ? 0 : count === 2 ? (k ? -0.15 : 0.15) : [0.18, 0.18, -0.24][k];
        const tr = treeOf(g, cold, x, y, k);
        const [bw, , bh] = PROP_SIZE[tr.kind] ?? [1, 1, 2.3];
        const px = x + 0.5 + ox + jx, pz = y + 0.5 + oz + jz;
        const sc = 0.8 + s * 0.5;
        const w = Math.min(1.6, bw * sc * tr.wk);
        const p: Prop = { kind: tr.kind, x: px, z: pz, y: gAt(px, pz) - 0.05, w, d: w, h: bh * sc * tr.hk, rot: s * Math.PI * 2, seed: s };
        if (tr.tint) p.tint = tr.tint;
        props.push(p);
      }
    }
  }

  // Rocks: a couple of boulders on rock tiles, the odd one on mountains.
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const g = at(x, y);
      if (g === "rock") {
        const count = 1 + (hash01(x, y, seed + 31) < 0.5 ? 1 : 0);
        for (let k = 0; k < count; k++) {
          const s = hash01(x + k * 7, y, seed + 33);
          const sz = (count === 1 ? 0.75 : 0.5) + s * 0.35;
          const px = x + 0.5 + (count === 1 ? 0 : (k ? 0.18 : -0.18)) + (hash01(x, y + k, seed + 35) - 0.5) * 0.2;
          const pz = y + 0.5 + (count === 1 ? 0 : (k ? -0.15 : 0.15)) + (hash01(x + k, y, seed + 37) - 0.5) * 0.2;
          props.push({ kind: "rock", x: px, z: pz, y: gAt(px, pz) - 0.1, w: sz, d: sz * (0.8 + s * 0.3), h: sz * (0.55 + s * 0.4), rot: s * Math.PI * 2, seed: s, tex: "rock" });
        }
      } else if (g === "mountain") {
        const s = hash01(x, y, seed + 41);
        if (mountDist[y * size + x] >= 2 && s < 0.33) {
          const sz = 1.0 + s * 1.6;
          props.push({ kind: "mountain", x: x + 0.5, z: y + 0.5, y: tileGround(x, y) - 0.2, w: sz, d: sz, h: 0.8 + s * 3.5, rot: s * 20, seed: s, tex: "mountain" });
        } else if (s > 0.9) {
          props.push({ kind: "rock", x: x + 0.5, z: y + 0.5, y: tileGround(x, y) - 0.1, w: 0.6, d: 0.5, h: 0.4, rot: s * 9, seed: s, tex: "rock" });
        }
      }
    }
  }

  // Small things that grow on or litter a tile: machines, pillars, broken walls, crystals, coral,
  // rubble, flowers, tombstones.
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const g = at(x, y);
      const s = hash01(x, y, seed + 51);
      const cx = x + 0.5, cz = y + 0.5;
      switch (g) {
        case "machine":
          props.push({ kind: "machine", x: cx, z: cz, y: tileGround(x, y), w: 0.9, d: 0.9, h: 1.3 * (0.8 + s * 0.4), rot: Math.floor(s * 4) * (Math.PI / 2), seed: s, tex: "machine" });
          break;
        case "pillar":
          props.push({ kind: "pillar", x: cx, z: cz, y: tileGround(x, y), w: 0.55, d: 0.55, h: indoor ? 2.6 : 3, rot: 0, seed: s, tex: "pillar" });
          break;
        case "ruins": {
          // Broken wall stubs, along the run of ruins when there is one.
          const alongX = at(x - 1, y) === "ruins" || at(x + 1, y) === "ruins" || !(at(x, y - 1) === "ruins" || at(x, y + 1) === "ruins");
          props.push({ kind: "ruin", x: cx, z: cz, y: tileGround(x, y), w: alongX ? 1 : 0.35, d: alongX ? 0.35 : 1, h: 0.6 + s * 1.2, rot: 0, seed: s, tex: "ruins" });
          if (s > 0.6) props.push({ kind: "rubble", x: cx + (s - 0.8) * 1.2, z: cz + 0.3, y: tileGround(x, y), w: 0.4, d: 0.4, h: 0.25, rot: s * 9, seed: s, tex: "rubble" });
          break;
        }
        case "crystal": {
          const n = 1 + Math.floor(s * 3);
          for (let k = 0; k < n; k++) {
            const r = hash01(x + k * 13, y - k * 7, seed + 53);
            const px = cx + (n > 1 ? Math.cos(k * 2.1 + s * 6) * 0.25 : 0), pz = cz + (n > 1 ? Math.sin(k * 2.1 + s * 6) * 0.25 : 0);
            const p: Prop = { kind: "crystal", x: px, z: pz, y: gAt(px, pz) - 0.05, w: 0.35 + r * 0.35, d: 0.35 + r * 0.35, h: 0.6 + r * 1.0, rot: r * 7, seed: r };
            // A glow on some, not all: lights are costly.
            if (k === 0 && s < 0.3) p.light = lightOf("crystal");
            props.push(p);
          }
          break;
        }
        case "coral": {
          const n = 1 + (s < 0.5 ? 1 : 0);
          for (let k = 0; k < n; k++) {
            const r = hash01(x - k * 5, y + k * 11, seed + 55);
            const px = cx + (n > 1 ? (k ? 0.2 : -0.2) : 0), pz = cz + (n > 1 ? (k ? -0.15 : 0.15) : 0);
            props.push({ kind: "coral", x: px, z: pz, y: gAt(px, pz) - 0.05, w: 0.5 + r * 0.4, d: 0.5 + r * 0.4, h: 0.5 + r * 0.7, rot: r * 7, seed: r, tint: CORAL_TINTS[Math.floor(r * 97) % CORAL_TINTS.length] });
          }
          if (s > 0.55) props.push({ kind: "kelp", x: cx + 0.3, z: cz - 0.3, y: tileGround(x, y), w: 0.3, d: 0.3, h: 1.4 + s * 1.2, rot: s * 5, seed: s });
          break;
        }
        case "rubble": {
          const n = 1 + Math.floor(s * 3);
          for (let k = 0; k < n; k++) {
            const r = hash01(x + k * 3, y + k * 17, seed + 57);
            const px = cx + (r - 0.5) * 0.6, pz = cz + (hash01(x, y, seed + 58 + k) - 0.5) * 0.6;
            props.push({ kind: "rubble", x: px, z: pz, y: gAt(px, pz) - 0.03, w: 0.3 + r * 0.25, d: 0.3 + r * 0.2, h: 0.15 + r * 0.2, rot: r * 9, seed: r, tex: "rubble" });
          }
          break;
        }
        case "flowers": {
          const n = 1 + (s < 0.5 ? 1 : 0);
          for (let k = 0; k < n; k++) {
            const r = hash01(x + k * 31, y, seed + 59);
            const px = cx + (n > 1 ? (k ? 0.22 : -0.22) : 0), pz = cz + (r - 0.5) * 0.4;
            props.push({ kind: "flower", x: px, z: pz, y: gAt(px, pz), w: 0.5, d: 0.5, h: 0.25 + r * 0.15, rot: r * 7, seed: r, tint: FLOWER_TINTS[Math.floor(r * 61) % FLOWER_TINTS.length] });
          }
          break;
        }
        case "grave":
          if (s < 0.75) props.push({ kind: "grave", x: cx + (s - 0.4) * 0.3, z: cz, y: tileGround(x, y), w: 0.5, d: 0.18, h: 0.55 + s * 0.35, rot: (s - 0.4) * 0.3, seed: s, tex: "grave" });
          break;
      }
    }
  }

  // Doors: across the tile, facing the open side (outdoors preferred). `h` is the height of the
  // wall or house the door sits in (the renderer fills above the door leaf up to it). A door next to
  // a house, outside it ("porch"), faces away from the house.
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (at(x, y) !== "door") continue;
      const dstyle = doorStyle(at, x, y);
      const blocks = (g: string) => g === "wall" || g === "building";
      const ew = blocks(at(x - 1, y)) || blocks(at(x + 1, y));
      const ns = blocks(at(x, y - 1)) || blocks(at(x, y + 1));
      let fx = 0, fz = 0, spanX: boolean;
      if (dstyle === "porch") {
        // Face away from the house next door.
        const [bx, bz] = ([[0, 1], [0, -1], [1, 0], [-1, 0]] as const).find(([dx, dz]) => at(x + dx, y + dz) === "building")!;
        fx = -bx; fz = -bz; spanX = bx === 0;
      } else {
        // Spans X (faces north/south) unless the wall runs north-south.
        spanX = dstyle === "inset" ? at(x - 1, y) === "building" && at(x + 1, y) === "building" : ew || !ns;
        const cands: [number, number][] = spanX ? [[0, 1], [0, -1]] : [[1, 0], [-1, 0]];
        const score = ([dx, dz]: [number, number]) => {
          const g = at(x + dx, y + dz);
          if (BLOCKED.has(g)) return -1;
          return g === "floor" ? 1 : 2;
        };
        [fx, fz] = score(cands[0]) >= score(cands[1]) ? cands[0] : cands[1];
      }
      let h = dstyle === "inset" ? houseTop[y * size + x] : 0;
      if (!h && dstyle === "porch") for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) h = Math.max(h, x + dx >= 0 && y + dz >= 0 && x + dx < size && y + dz < size ? houseTop[(y + dz) * size + x + dx] : 0);
      if (!h) h = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => at(x + dx, y + dz) === "wall" || at(x + dx, y + dz) === "hull") ? wallH : 2.1;
      props.push({ kind: "door", x: x + 0.5, z: y + 0.5, y: tileGround(x, y), w: spanX ? 1 : 0.22, d: spanX ? 0.22 : 1, h, rot: Math.atan2(-fx, -fz), seed: hash01(x, y, seed + 43), tex: "door" });
    }
  }

  // Bridges: decks along their runs, over the water.
  for (const r of runs(size, is("bridge"))) {
    const alongX = r.w > r.h || (r.w === 1 && r.h === 1 && WATERY.has(at(r.x, r.y - 1)) && !WATERY.has(at(r.x - 1, r.y)));
    props.push({ kind: "bridge", x: r.x + r.w / 2, z: r.y + r.h / 2, y: BRIDGE_TOP - 0.2, w: r.w, d: r.h, h: 0.75, rot: alongX ? 0 : Math.PI / 2, seed: hash01(r.x, r.y, seed + 45), tex: "bridge" });
  }

  // Farms: rows of crops, one patch per tile (rows run along the field's longer side).
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (at(x, y) !== "farm") continue;
      let hx = 0, hz = 0;
      for (let k = 1; k <= 2; k++) { if (at(x - k, y) === "farm") hx++; if (at(x + k, y) === "farm") hx++; if (at(x, y - k) === "farm") hz++; if (at(x, y + k) === "farm") hz++; }
      const s = hash01(x, y, seed + 47);
      props.push({ kind: "crop", x: x + 0.5, z: y + 0.5, y: tileGround(x, y), w: 1, d: 1, h: 0.35 + s * 0.2, rot: hx >= hz ? 0 : Math.PI / 2, seed: s });
    }
  }

  // Lava and acid glow: merged patches.
  for (const [g, kind] of [["lava", "lavaglow"], ["acid", "acidglow"]] as const) {
    for (const r of greedyRects(size, is(g))) {
      const p: Prop = { kind, x: r.x + r.w / 2, z: r.y + r.h / 2, y: 0.06, w: r.w, d: r.h, h: 0.05, rot: 0, seed: hash01(r.x, r.y, seed + 49) };
      if (kind === "acidglow") p.light = lightOf("acidglow");
      props.push(p);
    }
  }

  // ---- tokens (first: `prop` lines face the party)
  const tokens: TokenPlace[] = [];
  for (const [tname, t] of Object.entries(view?.tokens ?? {})) {
    if (!t || !Number.isFinite(t.x) || !Number.isFinite(t.y)) continue;
    const tx = Math.max(0, Math.min(size - 1, Math.floor(t.x))), ty = Math.max(0, Math.min(size - 1, Math.floor(t.y)));
    const x = tx + 0.5, z = ty + 0.5;
    const kind = (KINDS.has(t.kind) ? t.kind : "npc") as TokenKind;
    const look = typeof t.look === "string" ? t.look.trim().slice(0, 100) : "";
    const g = at(tx, ty);
    const y = g === "space" ? 0 : Math.max(gAt(x, z), g === "bridge" ? BRIDGE_TOP : -Infinity);
    const place: TokenPlace = { name: tname, kind, x, z, y, figure: figureFor(kind, tname, look) };
    if (look) place.look = look;
    tokens.push(place);
  }

  // ---- props the story placed (`prop <word> x y`)
  const heroes = tokens.filter((k) => k.kind === "hero");
  const party = heroes.length ? { x: heroes.reduce((s, k) => s + k.x, 0) / heroes.length, z: heroes.reduce((s, k) => s + k.z, 0) / heroes.length } : null;
  const ROADISH = new Set(["road", "asphalt", "concrete", "stone", "dirt", "bridge", "planks", "water", "deep"]);
  const placed = Array.isArray(view?.props) ? view.props.slice(0, 300) : [];
  for (const raw of placed) {
    if (!raw || !Number.isFinite(raw.x) || !Number.isFinite(raw.y)) continue;
    const tx = Math.floor(raw.x), ty = Math.floor(raw.y);
    if (tx < 0 || ty < 0 || tx >= size || ty >= size) continue;
    const g = at(tx, ty);
    if (BURIES.has(g) && !(g === "void" && !indoor)) continue;
    const { kind, tint } = propFor(String(raw.kind ?? ""));
    const [w, d, h] = PROP_SIZE[kind] ?? [0.6, 0.6, 0.7];
    const s = hash01(tx, ty, seed + 61 + hashStr(String(raw.kind)) % 97);
    const x = tx + 0.5, z = ty + 0.5;
    const y = g === "water" || g === "deep" ? WATER_LEVEL - 0.1 : g === "bridge" ? BRIDGE_TOP : VOIDISH.has(g) ? 0 : gAt(x, z);
    // Which way it faces.
    let rot = Math.floor(s * 4) * (Math.PI / 2);
    const open = ([dx, dz]: number[]) => !BLOCKED.has(at(tx + dx, ty + dz)) || WATERY.has(at(tx + dx, ty + dz));
    const DIRS = [[0, -1], [0, 1], [1, 0], [-1, 0]];
    if (kind === "cannon") {
      // Over the rail, at the water or the wall it guards.
      const out = DIRS.find(([dx, dz]) => !open([dx, dz]) || WATERY.has(at(tx + dx, ty + dz)));
      if (out) rot = yawTo(out[0], out[1]);
    } else if (ALONG.has(kind)) {
      const ew = ROADISH.has(at(tx - 1, ty)) && ROADISH.has(at(tx + 1, ty)), ns = ROADISH.has(at(tx, ty - 1)) && ROADISH.has(at(tx, ty + 1));
      // The long side (d, along Z at rot 0) follows the road.
      if (ew && !ns) rot = Math.PI / 2 + (s < 0.5 ? 0 : Math.PI);
      else if (ns && !ew) rot = s < 0.5 ? 0 : Math.PI;
    } else if (FACING.has(kind)) {
      const back = DIRS.find(([dx, dz]) => !open([dx, dz]) && open([-dx, -dz]));
      if (back) rot = yawTo(-back[0], -back[1]);
      else if (party && Math.hypot(party.x - x, party.z - z) > 0.5) {
        // Toward the party, snapped to a quarter turn.
        rot = Math.round(yawTo(party.x - x, party.z - z) / (Math.PI / 2)) * (Math.PI / 2);
      }
    }
    const p: Prop = { kind, x, z, y, w, d, h, rot, seed: s };
    if (tint) p.tint = tint;
    const light = lightOf(kind);
    if (light) p.light = { ...light };
    props.push(p);
  }

  // ---- labels
  const labels: WorldModel["labels"] = [];
  for (const [text, p] of Object.entries(view?.labels ?? {})) {
    if (!Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
    labels.push({ text, x: Math.max(0, Math.min(size - 1, Math.floor(p[0]))) + 0.5, z: Math.max(0, Math.min(size - 1, Math.floor(p[1]))) + 0.5 });
  }

  // ---- this reply's one-off effects
  const fx: WorldModel["fx"] = [];
  for (const f of Array.isArray(view?.fx) ? view.fx.slice(0, 12) : []) {
    if (!f || !Number.isFinite(f.x) || !Number.isFinite(f.y)) continue;
    const tx = Math.max(0, Math.min(size - 1, Math.floor(f.x))), ty = Math.max(0, Math.min(size - 1, Math.floor(f.y)));
    const g = at(tx, ty);
    fx.push({ kind: fxFor(String(f.kind ?? "")), x: tx + 0.5, z: ty + 0.5, y: VOIDISH.has(g) ? 0 : Math.max(gAt(tx + 0.5, ty + 0.5), WATER_LEVEL) });
  }

  const time = view?.time && ["dawn", "day", "dusk", "night"].includes(view.time) ? view.time : "day";
  const weather: Weather = view?.weather && WEATHERS.has(view.weather) ? view.weather : "clear";
  const mood = moodFor(typeof view?.mood === "string" ? view.mood : "");

  const world: WorldModel = { size, name, heights, ground, walkable, solid, props, water: [], tokens, labels, indoor, time, weather, style, mood, fx, spawn: { x: size / 2, y: EYE_HEIGHT, z: size / 2, yaw: 0, pitch: 0, fov: 70 } };
  // ---- water bodies
  for (const r of greedyRects(size, (x, y) => at(x, y) === "water" || at(x, y) === "bridge")) world.water.push({ x: r.x, z: r.y, w: r.w, d: r.h, level: WATER_LEVEL, deep: false });
  for (const r of greedyRects(size, is("deep"))) world.water.push({ x: r.x, z: r.y, w: r.w, d: r.h, level: WATER_LEVEL, deep: true });
  world.spawn = spawnPose(world);
  return world;
}

/** Height of the terrain mesh at a point (matches the renderer's triangle split: (0,0)-(1,1) diagonal). */
function groundAtRaw(heights: Float32Array, size: number, x: number, z: number) {
  const S1 = size + 1;
  const cx = Math.max(0, Math.min(size - 1e-6, x)), cz = Math.max(0, Math.min(size - 1e-6, z));
  const x0 = Math.floor(cx), z0 = Math.floor(cz);
  const fx = cx - x0, fz = cz - z0;
  const h00 = heights[z0 * S1 + x0], h10 = heights[z0 * S1 + x0 + 1], h01 = heights[(z0 + 1) * S1 + x0], h11 = heights[(z0 + 1) * S1 + x0 + 1];
  // Triangles (00,11,10) when fx > fz, else (00,01,11).
  return fx > fz ? h00 + (h10 - h00) * fx + (h11 - h10) * fz : h00 + (h01 - h00) * fz + (h11 - h01) * fx;
}

function spawnPose(w: WorldModel): CameraPose {
  const walk = makeWalk(w);
  const heroes = w.tokens.filter((t) => t.kind === "hero");
  const group = heroes.length ? heroes : w.tokens;
  let x = w.size / 2, z = w.size / 2;
  if (group.length) {
    x = group.reduce((s, t) => s + t.x, 0) / group.length;
    z = group.reduce((s, t) => s + t.z, 0) / group.length;
  }
  // Stand somewhere you can stand: the nearest walkable tile centre, if the centroid isn't.
  if (!walk.walkable(x, z)) {
    let best: [number, number] | null = null, bd = Infinity;
    for (let ty = 0; ty < w.size; ty++) for (let tx = 0; tx < w.size; tx++) {
      if (!w.walkable[ty * w.size + tx]) continue;
      const d = (tx + 0.5 - x) ** 2 + (ty + 0.5 - z) ** 2;
      if (d < bd) { bd = d; best = [tx + 0.5, ty + 0.5]; }
    }
    if (best && bd < 64) [x, z] = best;
  }
  // Face the nearest thing worth looking at: someone not in the party, else a label, else the map centre.
  const nearest = (pool: { x: number; z: number }[]) => {
    let best: { x: number; z: number } | null = null, bd = Infinity;
    for (const t of pool) {
      const d = (t.x - x) ** 2 + (t.z - z) ** 2;
      if (d > 0.25 && d < bd) { bd = d; best = t; }
    }
    return best;
  };
  let yaw = 0;
  let tgt = nearest(w.tokens.filter((t) => t.kind !== "hero")) ?? nearest(w.labels);
  if (!tgt && ((w.size / 2 - x) ** 2 + (w.size / 2 - z) ** 2) > 4) tgt = { x: w.size / 2, z: w.size / 2 };
  if (tgt) yaw = yawTo(tgt.x - x, tgt.z - z);
  return { x, y: walk.groundAt(x, z) + EYE_HEIGHT, z, yaw, pitch: -0.06, fov: 70 };
}

/** Yaw that looks along (dx, dz): yaw 0 looks toward -Z, growing to the left (counter-clockwise from above). */
export function yawTo(dx: number, dz: number) {
  return Math.atan2(-dx, -dz);
}

export function makeWalk(w: WorldModel): Walk {
  const size = w.size;
  return {
    walkable(x: number, z: number) {
      if (!(x >= 0 && z >= 0 && x < size && z < size)) return false;
      return w.walkable[Math.floor(z) * size + Math.floor(x)] === 1;
    },
    groundAt(x: number, z: number) {
      const tx = Math.floor(x), tz = Math.floor(z);
      const g = tx >= 0 && tz >= 0 && tx < size && tz < size ? w.ground[tz * size + tx] : "void";
      if (g === "bridge") return BRIDGE_TOP;
      const h = groundAtRaw(w.heights, size, x, z);
      // Wading: you don't sink to the river bed.
      if (g === "water") return Math.max(h, WATER_LEVEL - 0.25);
      return h;
    },
  };
}
