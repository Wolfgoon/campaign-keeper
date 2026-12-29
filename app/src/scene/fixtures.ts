// Sample worlds for the Scene view, so it can be built and tested without a host or a model.
// Each one is drawn with the same commands the helper model uses for the picture map
// (src-tauri/prompts/tilemap.md: new/fill/line/circle/put/token/label/now), on the real 64x64 grid,
// and comes out as the exact `TileMapView` shape `tilemap::view` sends.
//
// `withArt` paints quick procedural pixel art for every tile and token kind (as PNG data URLs, like
// the model-drawn art), so the demo looks the way a campaign with real art would. `nextTurn` fakes
// the next GM reply: the party walks, an enemy turns up, new acts and a new stamp.

import type { Act, TileMapView, TimeOfDay, TokenKind, Weather } from "./types";
import { DEFAULT_TERRAIN } from "./world";

export const SIZE = 64;

/** Same table as TERRAIN in src-tauri/src/tilemap.rs: (letter, name). */
export const TERRAIN: [string, string][] = [
  [".", "grass"], ["T", "forest"], ["~", "water"], ["W", "deep"], [":", "sand"], ["=", "road"], [",", "dirt"],
  ["_", "floor"], ["#", "wall"], ["^", "mountain"], ["*", "snow"], ["%", "swamp"], ["!", "lava"], ["H", "bridge"],
  ["D", "door"], ["B", "building"], ["C", "cave"], ["f", "farm"], ["o", "rock"], [" ", "void"],
  // The expansion's grounds (same letters as tilemap.rs / world.ts DEFAULT_TERRAIN).
  ...Object.entries(DEFAULT_TERRAIN).filter(([c]) => !".T~W:=,_#^*%!HDBCfo ".includes(c)),
];
const LETTER: Record<string, string> = Object.fromEntries(TERRAIN.map(([c, n]) => [n, c]));
const TERRAIN_MAP: Record<string, string> = Object.fromEntries(TERRAIN);
export const KINDS: TokenKind[] = ["hero", "ally", "npc", "enemy", "monster", "item", "chest", "camp", "quest", "animal", "undead", "spirit", "robot", "vehicle", "boss"];

/** A tiny stand-in for the Rust `Area`: the drawing commands, applied the same way. */
export class Area {
  grid: string[][];
  tokens: TileMapView["tokens"] = {};
  labels: TileMapView["labels"] = {};
  props: NonNullable<TileMapView["props"]> = [];
  nowText = "";

  constructor(public name: string, ground: string) {
    this.grid = Array.from({ length: SIZE }, () => Array(SIZE).fill(LETTER[ground] ?? "."));
  }

  put(x: number, y: number, t: string) {
    if (x >= 0 && y >= 0 && x < SIZE && y < SIZE) this.grid[y][x] = LETTER[t] ?? ".";
    return this;
  }
  fill(x: number, y: number, w: number, h: number, t: string) {
    for (let j = y; j < Math.min(SIZE, y + h); j++) for (let i = x; i < Math.min(SIZE, x + w); i++) this.put(i, j, t);
    return this;
  }
  /** Bresenham, like the host's `line`. */
  line(x0: number, y0: number, x1: number, y1: number, t: string) {
    const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    let x = x0, y = y0, err = dx + dy;
    for (;;) {
      this.put(x, y, t);
      if (x === x1 && y === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; x += sx; }
      if (e2 <= dx) { err += dx; y += sy; }
    }
    return this;
  }
  /** Same rounding as the host: (dx² + dy²) <= r² + r. */
  circle(cx: number, cy: number, r: number, t: string) {
    for (let j = Math.max(0, cy - r); j <= Math.min(SIZE - 1, cy + r); j++)
      for (let i = Math.max(0, cx - r); i <= Math.min(SIZE - 1, cx + r); i++)
        if ((i - cx) ** 2 + (j - cy) ** 2 <= r * r + r) this.put(i, j, t);
    return this;
  }
  /** A closed box of `edge` with `inside` in it (rooms, houses). */
  box(x: number, y: number, w: number, h: number, edge: string, inside?: string) {
    this.fill(x, y, w, h, edge);
    if (inside) this.fill(x + 1, y + 1, w - 2, h - 2, inside);
    return this;
  }
  token(kind: TokenKind, x: number, y: number, name: string, look?: string) {
    this.tokens[name] = look ? { x, y, kind, look } : { x, y, kind };
    return this;
  }
  /** `prop <word> <x> <y>`: the same tile replaces. */
  prop(word: string, x: number, y: number) {
    this.props = this.props.filter((p) => p.x !== x || p.y !== y);
    this.props.push({ kind: word, x, y });
    return this;
  }
  /** The same prop at several tiles. */
  propAll(word: string, at: [number, number][]) {
    for (const [x, y] of at) this.prop(word, x, y);
    return this;
  }
  label(x: number, y: number, text: string) {
    this.labels[text] = [x, y];
    return this;
  }
  now(text: string) {
    this.nowText = text;
    return this;
  }
  at(x: number, y: number) {
    return TERRAIN_MAP[this.grid[y]?.[x] ?? " "] ?? "void";
  }

  view(extra: { time?: TimeOfDay; weather?: Weather; acts?: Act[]; stamp?: number; notes?: string[]; setting?: string; mood?: string; fx?: TileMapView["fx"] } = {}): TileMapView {
    const at = Math.floor(Date.now() / 1000) - 600;
    const more: Partial<TileMapView> = {};
    if (this.props.length) more.props = structuredClone(this.props);
    if (extra.setting) more.setting = extra.setting;
    if (extra.mood) more.mood = extra.mood;
    if (extra.fx?.length) more.fx = extra.fx;
    return {
      ...more,
      size: SIZE,
      name: this.name,
      now: this.nowText,
      rows: this.grid.map((r) => r.join("")),
      terrain: { ...TERRAIN_MAP },
      tokens: structuredClone(this.tokens),
      labels: structuredClone(this.labels),
      notes: (extra.notes ?? []).map((text, i) => ({ text, at: at + i * 60 })),
      art: {},
      time: extra.time ?? "day",
      weather: extra.weather ?? "clear",
      acts: extra.acts ?? [],
      stamp: extra.stamp ?? 1,
    };
  }
}

/** A deterministic 0..1 random from integers, so fixtures never change between runs. */
function hash(...n: number[]) {
  let h = 2166136261;
  for (const v of n) h = Math.imul(h ^ (v | 0), 16777619) ^ (h >>> 13);
  return ((h >>> 0) % 100000) / 100000;
}

/** Scatter `t` over a rectangle with probability p, only onto tiles that are `onto` (when given). */
function scatter(a: Area, x: number, y: number, w: number, h: number, t: string, p: number, seed: number, onto?: string) {
  for (let j = y; j < y + h; j++)
    for (let i = x; i < x + w; i++) if (hash(i, j, seed) < p && (!onto || a.at(i, j) === onto)) a.put(i, j, t);
}

// ---------------------------------------------------------------------------------------------
// (a) A village on a bright day.

export function millbrook(): TileMapView {
  const a = new Area("Millbrook Village", "grass");
  // Forest edge along the north and west.
  a.fill(0, 0, 64, 7, "forest");
  a.fill(0, 7, 6, 40, "forest");
  scatter(a, 6, 7, 30, 4, "forest", 0.35, 1);
  scatter(a, 6, 7, 4, 40, "forest", 0.3, 2);
  // The river runs down the east side, a deep channel in the middle.
  a.line(46, 0, 48, 20, "water").line(47, 0, 49, 20, "water").line(48, 0, 50, 20, "water");
  a.line(48, 20, 52, 40, "water").line(49, 20, 53, 40, "water").line(50, 20, 54, 40, "water");
  a.line(52, 40, 56, 63, "water").line(53, 40, 57, 63, "water").line(54, 40, 58, 63, "water");
  a.line(47, 0, 49, 20, "deep").line(49, 20, 53, 40, "deep").line(53, 40, 57, 63, "deep");
  a.fill(44, 0, 2, 6, "sand");
  // The road comes in from the south, crosses the plaza and goes east over the bridge.
  a.line(30, 63, 30, 34, "road").line(31, 63, 31, 34, "road");
  a.line(30, 30, 62, 30, "road").line(30, 31, 62, 31, "road");
  a.fill(47, 30, 6, 2, "bridge");
  a.line(30, 30, 14, 24, "dirt");
  // The plaza with the well in the middle.
  a.circle(30, 32, 4, "road");
  a.circle(30, 32, 1, "water");
  a.put(30, 32, "rock");
  // Houses: building walls with a door toward the road.
  const house = (x: number, y: number, w: number, h: number, dx: number, dy: number) => a.fill(x, y, w, h, "building").put(dx, dy, "door");
  house(21, 22, 6, 5, 24, 26); // The Prancing Pony
  house(35, 22, 5, 5, 37, 26);
  house(22, 36, 5, 5, 24, 36);
  house(35, 36, 6, 4, 37, 36);
  house(14, 28, 4, 4, 17, 29);
  house(43, 34, 4, 4, 44, 34);
  // A fenced farm to the south-west.
  a.fill(10, 44, 14, 10, "farm");
  a.line(9, 43, 24, 43, "dirt").line(9, 43, 9, 54, "dirt");
  a.fill(25, 46, 3, 3, "building").put(26, 46, "door");
  scatter(a, 34, 44, 12, 14, "rock", 0.03, 3, "grass");
  scatter(a, 12, 10, 30, 10, "forest", 0.06, 4, "grass");
  a.label(21, 21, "The Prancing Pony").label(27, 28, "Market").label(13, 42, "Hob's Farm").label(46, 28, "Old Bridge").label(40, 3, "Whisperwood");
  a.token("hero", 29, 36, "Wren").token("hero", 31, 36, "Ilsa").token("ally", 30, 37, "Bram");
  a.token("npc", 28, 33, "Old Marta").token("npc", 24, 27, "Innkeeper Tobb").token("npc", 15, 47, "Farmer Hob");
  a.token("item", 36, 33, "Lost Satchel").token("quest", 52, 30, "The Old Bridge");
  a.now("Wren and Ilsa reach the market as Old Marta waves them over to the well.");
  return a.view({
    time: "day", weather: "clear", stamp: 101,
    acts: [{ verb: "talk", who: "Old Marta", at: "Wren" }, { verb: "emote", who: "Bram" }],
    notes: ["Marta says the bridge troll has been taking sheep", "+5 gold from the courier"],
  });
}

// (b) An indoor crypt at night.

export function crypt(): TileMapView {
  const a = new Area("The Sunken Crypt", "void");
  const room = (x: number, y: number, w: number, h: number) => a.box(x, y, w, h, "wall", "floor");
  room(4, 26, 12, 12); // Entry hall
  room(22, 24, 18, 16); // Great hall
  room(46, 8, 14, 12); // Ossuary
  room(46, 42, 14, 14); // Altar room
  room(24, 4, 12, 10); // Treasury
  // Corridors: walls on both sides with floor between.
  a.box(15, 30, 8, 4, "wall", "floor");
  a.box(39, 12, 8, 4, "wall", "floor").fill(39, 12, 4, 24, "wall").fill(40, 13, 2, 22, "floor");
  a.box(39, 46, 8, 4, "wall", "floor").fill(39, 36, 4, 14, "wall").fill(40, 36, 2, 13, "floor");
  a.box(28, 13, 4, 12, "wall", "floor");
  // Doors between rooms and corridors.
  a.put(15, 31, "door").put(15, 32, "door").put(22, 31, "door").put(22, 32, "door");
  a.put(46, 13, "door").put(46, 47, "door").put(29, 13, "door").put(29, 24, "door").put(39, 32, "door").put(39, 39, "door");
  // Pillars and rubble in the great hall, a flooded corner, a lava crack by the altar.
  for (const [px, py] of [[26, 28], [35, 28], [26, 35], [35, 35]]) a.put(px, py, "wall");
  a.fill(23, 36, 4, 3, "water");
  a.line(50, 53, 56, 50, "lava");
  scatter(a, 47, 9, 12, 10, "rock", 0.06, 7, "floor");
  a.fill(51, 46, 4, 2, "building");
  a.label(5, 25, "Entry Hall").label(25, 23, "Great Hall").label(47, 7, "Ossuary").label(47, 41, "Altar").label(25, 3, "Treasury");
  a.token("hero", 10, 31, "Wren").token("hero", 11, 33, "Ilsa").token("ally", 9, 33, "Bram");
  a.token("monster", 30, 31, "Skeleton").token("monster", 33, 33, "Skeleton Archer").token("monster", 52, 48, "The Lich");
  a.token("chest", 30, 7, "Gilded Chest").token("chest", 57, 17, "Bone Chest").token("item", 13, 28, "Torch");
  a.token("quest", 53, 44, "Black Altar");
  a.now("A skeleton lurches out of the great hall as Wren lifts her torch.");
  return a.view({
    time: "night", weather: "clear", stamp: 201,
    acts: [{ verb: "attack", who: "Skeleton", at: "Wren" }, { verb: "cast", who: "Ilsa", at: "Skeleton" }, { verb: "hurt", who: "Skeleton" }],
    notes: ["The door sealed behind you", "Ilsa: 2 spell slots left"],
  });
}

// (c) A snowy mountain pass at dusk.

export function frostfang(): TileMapView {
  const a = new Area("Frostfang Pass", "snow");
  // Mountain walls left and right with a winding pass between.
  a.fill(0, 0, 14, 64, "mountain").fill(50, 0, 14, 64, "mountain");
  for (let y = 0; y < 64; y++) {
    const w = Math.round(4 + 4 * Math.sin(y / 6));
    a.fill(14, y, w, 1, "mountain");
    a.fill(50 - Math.round(3 + 3 * Math.cos(y / 7)), y, 6, 1, "mountain");
  }
  a.line(32, 63, 30, 44, "dirt").line(30, 44, 34, 28, "dirt").line(34, 28, 31, 0, "dirt");
  a.line(33, 63, 31, 44, "dirt").line(31, 44, 35, 28, "dirt");
  scatter(a, 18, 0, 30, 64, "forest", 0.09, 11, "snow");
  scatter(a, 18, 0, 30, 64, "rock", 0.05, 12, "snow");
  a.circle(36, 46, 3, "dirt");
  a.circle(25, 20, 3, "water");
  a.circle(25, 20, 2, "deep");
  a.fill(40, 8, 4, 3, "cave");
  a.label(33, 43, "Camp").label(22, 16, "Frozen Tarn").label(39, 6, "Wolf Den");
  a.token("camp", 36, 46, "Campfire").token("hero", 34, 47, "Wren").token("hero", 37, 48, "Ilsa").token("ally", 35, 44, "Bram");
  a.token("enemy", 33, 34, "Bandit Scout").token("enemy", 35, 33, "Bandit Captain").token("monster", 41, 11, "Frost Wolf");
  a.token("item", 29, 21, "Frozen Sword");
  a.now("As the light fails, bandits step out of the pines above the camp.");
  return a.view({
    time: "dusk", weather: "snow", stamp: 301,
    acts: [{ verb: "talk", who: "Bandit Captain", at: "Wren" }, { verb: "use", who: "Bram", at: "Campfire" }],
  });
}

// (d) A foggy swamp with lava vents.

export function ashenMarsh(): TileMapView {
  const a = new Area("Ashen Marsh", "swamp");
  for (let k = 0; k < 18; k++) a.circle(Math.floor(hash(k, 1) * 60) + 2, Math.floor(hash(k, 2) * 60) + 2, 1 + Math.floor(hash(k, 3) * 4), "water");
  a.circle(42, 22, 5, "deep");
  scatter(a, 0, 0, 64, 64, "forest", 0.07, 21, "swamp");
  scatter(a, 0, 0, 64, 64, "dirt", 0.06, 22, "swamp");
  for (const [x, y] of [[20, 40], [24, 43], [50, 50], [12, 14]]) a.circle(x, y, 1, "lava").put(x, y + 2, "rock");
  a.line(0, 32, 63, 36, "dirt").line(20, 33, 20, 63, "dirt");
  a.fill(30, 33, 3, 2, "bridge");
  a.fill(54, 6, 5, 5, "building").put(56, 10, "door");
  a.label(50, 4, "Witch's Hut").label(18, 38, "Ash Vents");
  a.token("hero", 18, 34, "Wren").token("hero", 20, 35, "Ilsa").token("ally", 16, 33, "Bram");
  a.token("monster", 26, 30, "Bog Horror").token("npc", 56, 12, "Mother Gall").token("quest", 57, 12, "Witch's Hut");
  a.now("Something huge rises out of the fog beside the path.");
  return a.view({
    time: "dawn", weather: "fog", stamp: 401,
    acts: [{ verb: "attack", who: "Bog Horror", at: "Bram" }, { verb: "hurt", who: "Bram" }, { verb: "flee", who: "Ilsa" }],
  });
}

// (e) A storm on the coast.

export function stormCoast(): TileMapView {
  const a = new Area("Saltwind Cove", "grass");
  for (let y = 0; y < 64; y++) {
    const shore = Math.round(36 + 5 * Math.sin(y / 8) + 2 * Math.sin(y / 3));
    a.fill(shore, y, 3, 1, "sand").fill(shore + 3, y, 64, 1, "water").fill(shore + 8, y, 64, 1, "deep");
  }
  a.fill(0, 0, 64, 6, "rock").fill(0, 0, 8, 64, "mountain");
  scatter(a, 8, 6, 28, 58, "forest", 0.08, 31, "grass");
  scatter(a, 30, 0, 16, 64, "rock", 0.06, 32, "sand");
  a.line(10, 63, 22, 40, "road").line(22, 40, 38, 28, "road");
  // The pier and the lighthouse.
  a.fill(40, 28, 12, 2, "bridge");
  a.box(24, 12, 5, 5, "wall", "floor").put(26, 16, "door");
  a.fill(16, 34, 5, 4, "building").put(18, 37, "door");
  a.fill(14, 42, 5, 4, "building").put(16, 41, "door");
  a.label(22, 10, "Lighthouse").label(40, 26, "Old Pier").label(13, 32, "Fisher Huts");
  a.token("hero", 30, 30, "Wren").token("hero", 32, 31, "Ilsa").token("ally", 29, 32, "Bram");
  a.token("npc", 18, 39, "Old Fisher").token("enemy", 48, 28, "Drowned Raider").token("enemy", 50, 29, "Drowned Raider 2");
  a.token("monster", 58, 40, "Sea Serpent").token("chest", 51, 28, "Smuggler's Crate").token("quest", 26, 14, "Lighthouse");
  a.now("Lightning shows drowned raiders climbing onto the pier.");
  return a.view({
    time: "night", weather: "storm", stamp: 501,
    acts: [{ verb: "emote", who: "Sea Serpent" }, { verb: "attack", who: "Drowned Raider", at: "Wren" }, { verb: "cast", who: "Ilsa", at: "Drowned Raider" }],
  });
}

// ---------------------------------------------------------------------------------------------
// Genre worlds: one per kind of story the Scene must handle. Each uses the expansion's commands
// (setting, mood, look, prop, fx, act lines) and has a short script of further replies for nextTurn.

/** A scripted next reply: acts (with lines), one-off effects, tokens that move, arrive or leave. */
interface Beat {
  now: string;
  acts: Act[];
  fx?: { kind: string; x: number; y: number }[];
  move?: Record<string, [number, number]>;
  add?: Record<string, { x: number; y: number; kind: TokenKind; look?: string }>;
  remove?: string[];
  mood?: string;
  weather?: Weather;
  time?: TimeOfDay;
}
/** Area name -> the replies after its first one, played in order (and round again from the start). */
export const SCRIPTS: Record<string, Beat[]> = {};
const STARTS: Record<string, TileMapView["tokens"]> = {};
function script(a: Area, beats: Beat[]) {
  SCRIPTS[a.name] = beats;
  STARTS[a.name] = structuredClone(a.tokens);
}

// (f) A starship bridge: consoles, a holo table, robots, a window onto the stars.
export function starshipBridge(): TileMapView {
  const a = new Area("ISV Meridian — Bridge", "space");
  a.box(18, 18, 28, 26, "hull", "metal");
  a.line(22, 18, 41, 18, "glass").line(18, 22, 18, 30, "glass").line(45, 22, 45, 30, "glass");
  a.fill(28, 26, 8, 6, "carpet").fill(30, 42, 4, 1, "door");
  a.fill(19, 36, 4, 7, "machine").fill(41, 36, 4, 7, "machine");
  a.line(19, 19, 21, 19, "shelf").line(42, 19, 44, 19, "shelf");
  a.propAll("console", [[24, 20], [27, 20], [36, 20], [39, 20], [20, 25], [43, 25]]);
  a.prop("holotable", 32, 28).prop("captain chair", 32, 33).propAll("chair", [[24, 21], [27, 21], [36, 21], [39, 21]]);
  a.prop("viewscreen", 32, 19).propAll("crate", [[20, 41], [43, 41]]).prop("reactor", 32, 39).propAll("lamp", [[19, 31], [44, 31]]);
  a.label(30, 17, "Main Viewscreen").label(29, 44, "Corridor");
  a.token("hero", 32, 34, "Captain Vale", "captain in a blue uniform").token("ally", 27, 22, "Lt. Osei", "pilot in a grey flight suit");
  a.token("robot", 37, 25, "K-9", "slim silver android with blue eyes").token("robot", 29, 30, "Mop", "small hovering maintenance drone");
  a.token("enemy", 31, 41, "Boarding Bot", "hulking black combat robot with a red eye");
  a.now("Alarms blare: something has cut through the bridge door.");
  script(a, [
    { now: "K-9 slices into the boarding bot's systems while the captain draws.", acts: [{ verb: "hack", who: "K-9", at: "Boarding Bot", line: "Firewall breached. You have four seconds, Captain." }, { verb: "shoot", who: "Captain Vale", at: "Boarding Bot" }, { verb: "explode", who: "Boarding Bot" }], fx: [{ kind: "sparks", x: 30, y: 40 }] },
    { now: "The bridge falls quiet. Mop sweeps up the pieces.", acts: [{ verb: "move", who: "Mop", at: "Captain Vale" }, { verb: "talk", who: "Lt. Osei", at: "Captain Vale", line: "Hull's holding. Jump drive is warm." }, { verb: "nod", who: "Captain Vale" }], remove: ["Boarding Bot"], move: { Mop: [31, 38] }, mood: "calm" },
  ]);
  return a.view({ time: "night", weather: "clear", stamp: 1101, setting: "sci-fi starship bridge", mood: "tense",
    acts: [{ verb: "talk", who: "K-9", at: "Captain Vale", line: "Captain, hostile machine on deck." }, { verb: "shout", who: "Captain Vale", line: "Shields up! Everyone down!" }, { verb: "attack", who: "Boarding Bot", at: "Mop" }],
    fx: [{ kind: "sparks", x: 31, y: 42 }, { kind: "smoke", x: 30, y: 42 }] });
}

// (g) Outside an orbital station: open space, a platform, modules, a shuttle and a space worm.
export function spaceStation(): TileMapView {
  const a = new Area("Kepler Station — Outer Ring", "space");
  a.fill(14, 26, 36, 12, "metal").fill(22, 20, 6, 6, "hull").fill(36, 20, 6, 6, "hull").fill(28, 38, 8, 6, "metal");
  a.fill(29, 21, 6, 4, "glass").fill(14, 26, 2, 12, "machine").fill(48, 26, 2, 12, "machine");
  a.put(24, 24, "tower").put(39, 24, "tower");
  a.line(14, 32, 4, 32, "metal").line(50, 32, 60, 32, "metal");
  a.propAll("lamp", [[17, 27], [46, 27], [17, 36], [46, 36]]).propAll("tank", [[19, 28], [44, 28]]).prop("teleporter", 32, 30).propAll("crate", [[20, 35], [21, 35], [43, 35]]);
  a.label(30, 19, "Observation Dome").label(2, 30, "Docking Arm");
  a.token("hero", 30, 34, "Ensign Ray", "astronaut in a white spacesuit").token("ally", 33, 35, "Dr. Lin", "scientist in an orange spacesuit");
  a.token("vehicle", 7, 32, "Shuttle Talon", "sleek white shuttle starship").token("monster", 56, 18, "Void Leech", "huge glowing purple space worm");
  a.token("robot", 26, 30, "Welder Drone", "yellow welding drone");
  a.now("A shape uncoils out of the dark beyond the ring.");
  script(a, [
    { now: "The leech lunges; the welder drone burns it back.", acts: [{ verb: "attack", who: "Void Leech", at: "Welder Drone" }, { verb: "shoot", who: "Welder Drone", at: "Void Leech" }, { verb: "flee", who: "Void Leech" }], move: { "Void Leech": [48, 22] }, fx: [{ kind: "fire", x: 47, y: 23 }] },
    { now: "Ray hauls Dr. Lin toward the shuttle.", acts: [{ verb: "run", who: "Ensign Ray", at: "Shuttle Talon" }, { verb: "talk", who: "Dr. Lin", line: "Go, go, go! It's coming round!" }, { verb: "summon", who: "Void Leech" }], move: { "Ensign Ray": [16, 32], "Dr. Lin": [17, 33], "Void Leech": [40, 14] }, mood: "chaotic" },
  ]);
  return a.view({ time: "night", stamp: 1201, setting: "orbital space station", mood: "eerie",
    acts: [{ verb: "point", who: "Dr. Lin", at: "Void Leech", line: "Ray… tell me you see that." }, { verb: "appear", who: "Void Leech" }, { verb: "roar", who: "Void Leech" }],
    fx: [{ kind: "lightning", x: 52, y: 20 }] });
}

// (h) A neon alley at night in the rain: towers, signs, a drone, a netrunner.
export function neonAlley(): TileMapView {
  const a = new Area("Sector 9 — Neon Alley", "asphalt");
  a.fill(0, 0, 22, 64, "tower").fill(42, 0, 22, 64, "tower");
  a.fill(22, 0, 4, 64, "concrete").fill(38, 0, 4, 64, "concrete");
  a.fill(26, 30, 12, 2, "concrete").fill(22, 20, 3, 4, "building").fill(39, 40, 3, 5, "building").put(24, 22, "door").put(39, 42, "door");
  a.propAll("neon sign", [[22, 12], [41, 18], [22, 28], [41, 34], [22, 46]]).propAll("streetlamp", [[25, 10], [38, 24], [25, 38], [38, 52]]);
  a.prop("billboard screen", 41, 26).prop("hovercar", 30, 16).prop("van", 34, 44).propAll("trash", [[23, 33], [40, 30]]).propAll("vent", [[23, 40], [40, 12]]).prop("vending machine", 22, 35).prop("market stall", 39, 36);
  a.label(26, 8, "Kowloon Noodles").label(30, 54, "Corp Checkpoint");
  a.token("hero", 31, 38, "Vex", "hooded netrunner with a glowing cyber arm").token("ally", 33, 39, "Jax", "street samurai with a katana and chrome arms");
  a.token("enemy", 31, 28, "Corp Enforcer", "armored trooper with a rifle and a black helmet").token("robot", 34, 26, "Security Drone", "red security drone");
  a.token("npc", 39, 36, "Noodle Vendor", "old man in a paper hat").token("item", 30, 31, "Data Shard", "glowing blue data chip");
  a.now("The enforcer steps out of the rain, drone humming at his shoulder.");
  script(a, [
    { now: "Vex burns the drone's brain out; Jax closes the gap.", acts: [{ verb: "hack", who: "Vex", at: "Security Drone", line: "Night night, little bird." }, { verb: "fall", who: "Security Drone" }, { verb: "slash", who: "Jax", at: "Corp Enforcer" }, { verb: "hurt", who: "Corp Enforcer" }], fx: [{ kind: "lightning", x: 34, y: 26 }], move: { Jax: [32, 29] } },
    { now: "The enforcer runs. The vendor waves them over.", acts: [{ verb: "flee", who: "Corp Enforcer" }, { verb: "wave", who: "Noodle Vendor", at: "Vex" }, { verb: "talk", who: "Noodle Vendor", at: "Vex", line: "Inside, quick. Noodles are on the house." }], move: { "Corp Enforcer": [31, 14] }, remove: ["Security Drone"], mood: "calm" },
  ]);
  return a.view({ time: "night", weather: "rain", stamp: 1301, setting: "neon cyberpunk megacity", mood: "tense",
    acts: [{ verb: "talk", who: "Corp Enforcer", at: "Vex", line: "That shard is corporate property. Hand it over." }, { verb: "scan", who: "Security Drone", at: "Vex" }, { verb: "grin", who: "Vex" }] });
}

// (i) A modern street on a sunny day: cars, lamps, a dog, a kid with a balloon.
export function cityStreet(): TileMapView {
  const a = new Area("Maple Street", "concrete");
  a.fill(0, 28, 64, 6, "asphalt").fill(29, 0, 6, 64, "asphalt");
  for (const [x, y, w, h] of [[2, 4, 10, 8], [14, 4, 12, 8], [2, 16, 10, 9], [38, 4, 9, 9], [50, 4, 12, 8], [38, 38, 12, 10], [52, 38, 10, 10], [4, 38, 20, 10], [14, 16, 12, 9]]) a.fill(x, y, w, h, "building");
  a.fill(48, 16, 14, 9, "tower").fill(4, 52, 8, 8, "tower");
  a.fill(38, 16, 8, 9, "grass").fill(14, 52, 12, 8, "grass").put(20, 47, "door").put(42, 47, "door").put(43, 12, "door");
  scatter(a, 38, 16, 8, 9, "forest", 0.25, 41, "grass");
  a.propAll("car", [[30, 29], [33, 32], [10, 30], [50, 31], [31, 12]]).propAll("streetlamp", [[27, 27], [37, 27], [27, 35], [37, 35], [12, 27], [52, 35]]);
  a.propAll("bench", [[40, 26], [16, 51]]).prop("stop sign", 24, 27).prop("fountain", 19, 56).prop("hotdog stall", 36, 36).propAll("bush", [[26, 36], [37, 14]]).prop("mailbox", 28, 26);
  a.label(40, 14, "Maple Park").label(4, 2, "Diner").label(48, 14, "Tower Plaza");
  a.token("hero", 31, 37, "Sam", "detective in a tan trench coat").token("npc", 34, 38, "Officer Diaz", "police officer in blue");
  a.token("vehicle", 31, 24, "Taxi", "yellow taxi").token("animal", 36, 40, "Biscuit", "scruffy little brown dog");
  a.token("npc", 38, 37, "Kid", "little boy with a red balloon").token("npc", 20, 48, "Mrs. Okafor", "old lady with a cane");
  a.now("A warm afternoon. A taxi pulls up as Biscuit trots over to Sam.");
  script(a, [
    { now: "The dog yaps; the kid laughs; Diaz has news.", acts: [{ verb: "pet", who: "Sam", at: "Biscuit" }, { verb: "celebrate", who: "Kid" }, { verb: "talk", who: "Officer Diaz", at: "Sam", line: "They found the car. Pier 9, an hour ago." }], move: { Biscuit: [32, 38] } },
    { now: "Sam gets in the taxi.", acts: [{ verb: "board", who: "Sam", at: "Taxi" }, { verb: "drive", who: "Taxi" }, { verb: "wave", who: "Kid", at: "Taxi" }], move: { Sam: [32, 33], Taxi: [31, 4] }, mood: "joyful" },
  ]);
  return a.view({ time: "day", weather: "clear", stamp: 1401, setting: "modern city street", mood: "calm",
    acts: [{ verb: "honk", who: "Taxi" }, { verb: "run", who: "Biscuit", at: "Sam" }, { verb: "talk", who: "Mrs. Okafor", at: "Sam", line: "Detective! Is it true about the bank?" }] });
}

// (j) A haunted manor in the fog: graves, dead trees, a ghost, a zombie, candles.
export function hauntedManor(): TileMapView {
  const a = new Area("Blackwood Manor", "grass");
  scatter(a, 0, 0, 64, 64, "dirt", 0.12, 51);
  a.fill(20, 6, 24, 16, "building").put(32, 21, "door").fill(26, 22, 12, 3, "stone");
  a.fill(4, 28, 18, 18, "grave").fill(44, 30, 14, 14, "grave");
  a.line(2, 26, 24, 26, "fence").line(2, 26, 2, 48, "fence").line(2, 48, 24, 48, "fence").line(24, 26, 24, 35, "fence").line(24, 39, 24, 48, "fence");
  a.fill(30, 25, 4, 39, "stone");
  scatter(a, 0, 0, 64, 64, "forest", 0.07, 52, "grass");
  a.line(36, 50, 60, 50, "hedge").line(36, 50, 36, 60, "hedge");
  a.fill(48, 54, 6, 5, "water");
  a.propAll("lantern", [[29, 26], [34, 26], [29, 40], [34, 40]]).propAll("gargoyle statue", [[27, 23], [37, 23]]).prop("candles", 13, 36).prop("bones", 15, 38).prop("open coffin", 12, 34).prop("crypt", 10, 30);
  a.label(26, 4, "Blackwood Manor").label(6, 50, "Family Plot");
  a.token("hero", 31, 44, "Eliza", "monster hunter with a lantern and a crossbow").token("ally", 33, 45, "Father Brann", "priest in black robes");
  a.token("spirit", 31, 30, "The Grey Lady", "pale ghostly woman in a tattered gown").token("undead", 14, 37, "Groundskeeper", "shambling zombie with a shovel");
  a.token("animal", 26, 27, "Raven", "black raven");
  a.now("Fog curls between the graves. A woman in grey drifts on the path.");
  script(a, [
    { now: "The priest raises his holy symbol; the zombie lurches closer.", acts: [{ verb: "pray", who: "Father Brann", line: "By the light, return to your rest!" }, { verb: "banish", who: "Father Brann", at: "Groundskeeper" }, { verb: "die", who: "Groundskeeper" }], fx: [{ kind: "light", x: 20, y: 40 }], move: { Groundskeeper: [21, 40] } },
    { now: "The Grey Lady weeps, then is gone.", acts: [{ verb: "weep", who: "The Grey Lady" }, { verb: "talk", who: "The Grey Lady", at: "Eliza", line: "Find my ring… in the well…" }, { verb: "vanish", who: "The Grey Lady" }], remove: ["Groundskeeper"], mood: "sad" },
  ]);
  return a.view({ time: "night", weather: "fog", stamp: 1501, setting: "haunted victorian manor", mood: "eerie",
    acts: [{ verb: "appear", who: "The Grey Lady" }, { verb: "scream", who: "The Grey Lady", line: "Leave this house!" }, { verb: "rise", who: "Groundskeeper" }, { verb: "caw", who: "Raven" }],
    fx: [{ kind: "darkness", x: 31, y: 30 }] });
}

// (k) A frontier town at dusk: a showdown on main street.
export function westernTown(): TileMapView {
  const a = new Area("Dry Gulch", "sand");
  a.fill(0, 28, 64, 8, "dirt");
  for (const [x, y, w, h, dx, dy] of [[4, 18, 8, 9, 8, 26], [14, 18, 10, 9, 19, 26], [27, 18, 8, 9, 31, 26], [38, 18, 12, 9, 44, 26], [52, 20, 8, 7, 56, 26], [6, 37, 9, 8, 10, 37], [18, 37, 12, 9, 24, 37], [34, 37, 8, 8, 38, 37], [46, 37, 12, 9, 52, 37]]) a.fill(x, y, w, h, "building").put(dx, dy, "door");
  a.fill(38, 26, 12, 1, "planks").fill(18, 36, 12, 1, "planks");
  scatter(a, 0, 0, 64, 16, "rock", 0.05, 61, "sand");
  scatter(a, 0, 48, 64, 16, "rubble", 0.04, 62, "sand");
  a.propAll("barrel", [[37, 27], [50, 27], [17, 35]]).prop("saloon sign", 44, 27).prop("wagon", 8, 31).prop("well", 33, 34).prop("hitching post", 29, 27).propAll("cactus", [[12, 8], [40, 6], [56, 52]]).prop("wanted poster", 31, 27).prop("water trough", 30, 35);
  a.label(40, 16, "Saloon").label(18, 47, "Sheriff").label(2, 30, "Road to Tombstone");
  a.token("hero", 20, 32, "Marshal Cole", "gunslinger in a tan duster and stetson").token("enemy", 44, 31, "Black Bart", "outlaw in a black hat with a revolver");
  a.token("enemy", 47, 29, "Bart's Kid", "young outlaw with a rifle").token("animal", 8, 33, "Dusty", "brown horse").token("npc", 32, 27, "Undertaker", "tall thin man in a black suit");
  a.now("The sun hangs low. Bart steps off the saloon porch.");
  script(a, [
    { now: "Two shots, almost one.", acts: [{ verb: "draw", who: "Black Bart" }, { verb: "shoot", who: "Marshal Cole", at: "Black Bart" }, { verb: "shoot", who: "Black Bart", at: "Marshal Cole" }, { verb: "die", who: "Black Bart" }], fx: [{ kind: "smoke", x: 20, y: 32 }], mood: "epic" },
    { now: "The kid drops his rifle and runs. The undertaker measures.", acts: [{ verb: "flee", who: "Bart's Kid" }, { verb: "talk", who: "Undertaker", line: "Six foot two. I'll need the long box." }, { verb: "tip", who: "Marshal Cole" }], move: { "Bart's Kid": [60, 30] }, mood: "sad" },
  ]);
  return a.view({ time: "dusk", weather: "wind", stamp: 1601, setting: "wild west frontier town", mood: "tense",
    acts: [{ verb: "talk", who: "Black Bart", at: "Marshal Cole", line: "This town ain't big enough for the both of us, Marshal." }, { verb: "stare", who: "Marshal Cole", at: "Black Bart" }, { verb: "talk", who: "Marshal Cole", at: "Black Bart", line: "Then leave." }] });
}

// (l) A pirate galleon at sea: cannons, masts, a kraken.
export function pirateShip(): TileMapView {
  const a = new Area("The Crimson Gull", "deep");
  a.fill(0, 0, 64, 64, "deep").circle(32, 32, 26, "water").circle(32, 32, 20, "deep");
  for (let y = 14; y < 52; y++) {
    const half = y < 20 ? Math.round((y - 14) * 0.9) + 1 : y > 46 ? Math.round((52 - y) * 1.2) + 1 : 6;
    a.fill(32 - half, y, half * 2, 1, "planks");
    a.put(32 - half - 1, y, "fence").put(32 + half, y, "fence");
  }
  a.put(31, 13, "fence").put(32, 13, "fence");
  a.put(31, 22, "pillar").put(31, 33, "pillar").put(31, 43, "pillar");
  a.propAll("cannon", [[26, 24], [26, 28], [26, 36], [26, 40], [37, 24], [37, 28], [37, 36], [37, 40]]);
  a.propAll("barrel", [[28, 46], [29, 46], [35, 46]]).propAll("crate", [[34, 44], [34, 45]]).prop("black flag banner", 32, 15).prop("ship wheel", 32, 47).prop("rowboat", 44, 30).prop("treasure chest", 30, 47);
  a.label(29, 11, "Bowsprit").label(28, 50, "Quarterdeck");
  a.token("hero", 32, 38, "Captain Mara", "pirate captain in a red coat with a cutlass").token("ally", 29, 31, "Bosun Grim", "burly sailor with a hook");
  a.token("animal", 33, 46, "Polly", "bright green parrot").token("enemy", 35, 20, "Navy Marine", "soldier in a blue coat with a musket");
  a.token("monster", 50, 34, "Kraken", "colossal green kraken with tentacles");
  a.now("The sea boils off the starboard rail.");
  script(a, [
    { now: "Broadside!", acts: [{ verb: "shout", who: "Captain Mara", line: "Fire at will, you dogs!" }, { verb: "fire", who: "Bosun Grim", at: "Kraken" }, { verb: "hurt", who: "Kraken" }], fx: [{ kind: "explosion", x: 38, y: 28 }, { kind: "splash", x: 48, y: 33 }] },
    { now: "The kraken drags the marine overboard and sinks.", acts: [{ verb: "grab", who: "Kraken", at: "Navy Marine" }, { verb: "scream", who: "Navy Marine", line: "Mother of—" }, { verb: "vanish", who: "Navy Marine" }, { verb: "dive", who: "Kraken" }], remove: ["Navy Marine"], fx: [{ kind: "splash", x: 40, y: 22 }], mood: "joyful", weather: "clear" },
  ]);
  return a.view({ time: "day", weather: "wind", stamp: 1701, setting: "pirate galleon at sea", mood: "epic",
    acts: [{ verb: "rise", who: "Kraken" }, { verb: "squawk", who: "Polly", line: "Kraken! Kraken!" }, { verb: "attack", who: "Kraken", at: "Bosun Grim" }],
    fx: [{ kind: "splash", x: 49, y: 34 }, { kind: "splash", x: 46, y: 40 }] });
}

// (m) A sunken temple on the reef.
export function reefTemple(): TileMapView {
  const a = new Area("Sunken Temple of Ys", "seabed");
  scatter(a, 0, 0, 64, 64, "coral", 0.12, 71, "seabed");
  scatter(a, 0, 0, 64, 64, "forest", 0.06, 72, "seabed");
  a.fill(22, 10, 20, 18, "marble").box(24, 10, 16, 12, "ruins", "marble");
  for (const [x, y] of [[24, 24], [28, 24], [35, 24], [39, 24], [24, 28], [39, 28]]) a.put(x, y, "pillar");
  a.fill(31, 21, 2, 1, "marble").circle(32, 16, 1, "crystal").fill(28, 28, 8, 10, "marble");
  a.circle(50, 46, 5, "pit").circle(12, 48, 4, "rubble");
  a.propAll("statue", [[27, 14], [37, 14]]).prop("altar", 32, 13).prop("portal", 32, 12).propAll("amphora", [[26, 30], [37, 31]]).prop("treasure chest", 34, 16).propAll("kelp", [[18, 30], [45, 26], [44, 12]]);
  a.label(26, 8, "Temple of Ys").label(46, 40, "The Deep");
  a.token("hero", 31, 40, "Nell", "diver in a brass helmet").token("ally", 33, 41, "Merrow", "young merfolk with a trident");
  a.token("monster", 48, 36, "Reef Shark", "large grey shark").token("spirit", 32, 17, "Temple Guardian", "glowing blue merfolk spirit with a staff");
  a.token("animal", 20, 36, "Old Shell", "ancient green turtle");
  a.now("Light falls in green shafts across the drowned courtyard.");
  script(a, [
    { now: "The guardian wakes the portal.", acts: [{ verb: "cast", who: "Temple Guardian", at: "Nell" }, { verb: "talk", who: "Temple Guardian", at: "Nell", line: "Only the worthy pass the tide gate." }, { verb: "bow", who: "Nell" }], fx: [{ kind: "portal", x: 32, y: 12 }] },
    { now: "The shark circles in from the deep.", acts: [{ verb: "charge", who: "Reef Shark", at: "Merrow" }, { verb: "defend", who: "Merrow" }, { verb: "stab", who: "Merrow", at: "Reef Shark" }, { verb: "flee", who: "Reef Shark" }], move: { "Reef Shark": [38, 38] }, mood: "chaotic" },
  ]);
  return a.view({ time: "day", stamp: 1801, setting: "underwater reef temple", mood: "mysterious",
    acts: [{ verb: "swim", who: "Nell", at: "Temple Guardian" }, { verb: "appear", who: "Temple Guardian" }, { verb: "talk", who: "Merrow", at: "Nell", line: "It has waited a thousand years for us." }],
    fx: [{ kind: "magic", x: 32, y: 17 }] });
}

// (n) An arctic outpost in a blizzard.
export function arcticOutpost(): TileMapView {
  const a = new Area("Outpost Frostline", "snow");
  scatter(a, 0, 0, 64, 64, "ice", 0.15, 81, "snow");
  a.fill(0, 0, 64, 8, "mountain").fill(0, 0, 8, 64, "mountain").circle(50, 50, 7, "ice");
  a.fill(24, 22, 8, 6, "building").put(27, 27, "door").fill(36, 22, 6, 6, "building").put(38, 27, "door").fill(26, 14, 4, 4, "tower");
  a.fill(22, 28, 22, 6, "metal").line(20, 20, 46, 20, "fence").line(20, 20, 20, 36, "fence").line(46, 20, 46, 36, "fence");
  scatter(a, 8, 8, 56, 56, "forest", 0.04, 82, "snow");
  a.propAll("floodlight lamp", [[22, 29], [43, 29]]).prop("generator", 34, 30).prop("snowcat truck", 40, 32).propAll("fuel barrel", [[23, 32], [24, 32]]).prop("radar dish", 28, 19).propAll("crate", [[33, 33], [34, 33]]);
  a.label(24, 12, "Radio Mast").label(46, 42, "Frozen Lake");
  a.token("hero", 30, 31, "Dr. Varga", "scientist in an orange parka").token("ally", 32, 32, "Pike", "soldier in white winter armor with a rifle");
  a.token("animal", 28, 32, "Koda", "grey husky dog").token("robot", 36, 31, "Rover", "six-wheeled yellow rover robot");
  a.token("monster", 50, 44, "Yeti", "huge white yeti with blue eyes");
  a.now("The wind screams. Koda growls at something out on the ice.");
  script(a, [
    { now: "The yeti charges the fence.", acts: [{ verb: "charge", who: "Yeti", at: "Pike" }, { verb: "shoot", who: "Pike", at: "Yeti" }, { verb: "roar", who: "Yeti", line: "RRAAARGH!" }], move: { Yeti: [44, 34] }, fx: [{ kind: "ice", x: 45, y: 34 }] },
    { now: "Koda drives it off into the white.", acts: [{ verb: "bite", who: "Koda", at: "Yeti" }, { verb: "flee", who: "Yeti" }, { verb: "pet", who: "Dr. Varga", at: "Koda" }, { verb: "talk", who: "Dr. Varga", line: "Good girl. Good, good girl." }], move: { Yeti: [56, 52], Koda: [42, 33] }, mood: "calm", weather: "snow" },
  ]);
  return a.view({ time: "dusk", weather: "blizzard", stamp: 1901, setting: "arctic research outpost", mood: "tense",
    acts: [{ verb: "growl", who: "Koda", at: "Yeti" }, { verb: "talk", who: "Pike", at: "Dr. Varga", line: "Doc, get inside. That is not a bear." }, { verb: "emerge", who: "Yeti" }] });
}

// (o) Desert ruins in a sandstorm.
export function desertRuins(): TileMapView {
  const a = new Area("Ruins of Khepra", "dunes");
  a.fill(18, 16, 28, 30, "sand").fill(22, 20, 20, 22, "stone");
  a.box(24, 22, 16, 16, "ruins").put(31, 37, "stone").put(32, 37, "stone");
  for (const [x, y] of [[26, 24], [37, 24], [26, 35], [37, 35], [22, 42], [41, 42]]) a.put(x, y, "pillar");
  a.circle(31, 29, 2, "pit").fill(10, 50, 6, 4, "rubble").circle(52, 12, 3, "water").put(52, 12, "grass");
  scatter(a, 46, 6, 14, 14, "forest", 0.2, 91, "dunes");
  a.propAll("sphinx statue", [[29, 40], [34, 40]]).prop("obelisk", 31, 44).propAll("urn", [[27, 26], [36, 33]]).prop("sarcophagus", 34, 27).prop("tent", 14, 46).prop("campfire", 16, 47).propAll("bones", [[20, 30], [44, 20]]);
  a.label(26, 20, "Hall of Khepra").label(48, 6, "Oasis");
  a.token("hero", 31, 46, "Tariq", "nomad in white robes with a scimitar").token("ally", 33, 47, "Nefa", "scholar with a lantern and a book");
  a.token("monster", 40, 30, "Giant Scorpion", "giant black scorpion").token("undead", 34, 28, "Mummy Priest", "ancient mummy in gold").token("animal", 14, 48, "Camel", "tan camel");
  a.now("Sand hisses through the broken columns. The lid of the sarcophagus moves.");
  script(a, [
    { now: "The priest curses the intruders.", acts: [{ verb: "curse", who: "Mummy Priest", at: "Tariq", line: "Your bones will feed the sand." }, { verb: "hurt", who: "Tariq" }, { verb: "summon", who: "Mummy Priest" }], fx: [{ kind: "darkness", x: 31, y: 44 }, { kind: "quake", x: 31, y: 30 }] },
    { now: "Nefa reads the old words back at him.", acts: [{ verb: "read", who: "Nefa", line: "Ka-ren, sef-ta, Khepra! Sleep!" }, { verb: "cast", who: "Nefa", at: "Mummy Priest" }, { verb: "die", who: "Mummy Priest" }, { verb: "cheer", who: "Tariq" }], fx: [{ kind: "light", x: 34, y: 28 }], mood: "epic", weather: "clear" },
  ]);
  return a.view({ time: "day", weather: "sandstorm", stamp: 2001, setting: "desert ruins", mood: "mysterious",
    acts: [{ verb: "rise", who: "Mummy Priest" }, { verb: "talk", who: "Nefa", at: "Tariq", line: "Tariq… the old texts were right." }, { verb: "sting", who: "Giant Scorpion", at: "Tariq" }],
    fx: [{ kind: "smoke", x: 34, y: 27 }] });
}

// (p) A jungle temple in the rain.
export function jungleTemple(): TileMapView {
  const a = new Area("Temple of the Jaguar", "jungle");
  a.line(0, 40, 63, 46, "water").line(0, 41, 63, 47, "water").line(0, 42, 63, 48, "water");
  a.fill(22, 14, 20, 16, "stone").fill(25, 16, 14, 10, "building").put(32, 25, "door").fill(30, 26, 4, 18, "stone");
  a.fill(29, 42, 6, 3, "bridge");
  for (const [x, y] of [[23, 15], [40, 15], [23, 28], [40, 28]]) a.put(x, y, "pillar");
  a.line(22, 30, 41, 30, "ruins").put(31, 30, "stone").put(32, 30, "stone").put(33, 30, "stone");
  scatter(a, 0, 0, 64, 64, "flowers", 0.05, 101, "jungle");
  a.fill(26, 34, 12, 6, "grass").fill(30, 48, 4, 16, "dirt");
  a.propAll("jaguar statue", [[29, 27], [35, 27]]).propAll("torch", [[30, 31], [34, 31]]).prop("altar", 32, 20).prop("totem", 22, 35).prop("vines", 40, 36).prop("rope bridge sign", 34, 49);
  a.label(26, 12, "Temple of the Jaguar").label(4, 38, "Black River");
  a.token("hero", 31, 50, "Ada", "explorer with a whip and a hat").token("npc", 33, 51, "Mateo", "guide with a machete");
  a.token("animal", 36, 36, "Jaguar", "black jaguar").token("monster", 12, 44, "Giant Serpent", "colossal green serpent").token("item", 32, 20, "Jade Idol", "golden jade idol");
  a.now("Rain hammers the canopy. Something big moves in the river.");
  script(a, [
    { now: "The serpent strikes from the river.", acts: [{ verb: "lunge", who: "Giant Serpent", at: "Mateo" }, { verb: "dodge", who: "Mateo" }, { verb: "throw", who: "Ada", at: "Giant Serpent" }, { verb: "shout", who: "Mateo", line: "Run! To the temple!" }], move: { "Giant Serpent": [28, 46] }, fx: [{ kind: "splash", x: 28, y: 45 }] },
    { now: "They sprint across the bridge, the jaguar at their heels.", acts: [{ verb: "flee", who: "Ada", at: "Giant Serpent" }, { verb: "pounce", who: "Jaguar", at: "Giant Serpent" }, { verb: "hurt", who: "Giant Serpent" }], move: { Ada: [32, 36], Mateo: [31, 37] }, mood: "epic" },
  ]);
  return a.view({ time: "day", weather: "rain", stamp: 2101, setting: "jungle temple", mood: "chaotic",
    acts: [{ verb: "growl", who: "Jaguar", at: "Ada" }, { verb: "talk", who: "Mateo", at: "Ada", line: "Señora, the jaguar is a guardian. Do not look away." }, { verb: "surface", who: "Giant Serpent" }],
    fx: [{ kind: "splash", x: 12, y: 44 }] });
}

// (q) A demon lord's lava fortress.
export function infernalFortress(): TileMapView {
  const a = new Area("Fortress of Cinders", "ash");
  a.fill(0, 0, 64, 64, "lava").fill(16, 10, 32, 30, "ash").fill(28, 40, 8, 24, "stone");
  a.box(18, 10, 28, 20, "wall", "stone").put(31, 29, "door").put(32, 29, "door");
  a.fill(16, 8, 4, 4, "tower").fill(44, 8, 4, 4, "tower").fill(16, 28, 4, 4, "tower").fill(44, 28, 4, 4, "tower");
  a.fill(20, 32, 6, 6, "cliff").fill(38, 32, 6, 6, "cliff");
  a.line(20, 12, 20, 26, "pillar").line(43, 12, 43, 26, "pillar");
  a.fill(30, 12, 4, 3, "carpet").fill(31, 15, 2, 14, "carpet");
  a.propAll("brazier", [[24, 14], [39, 14], [24, 24], [39, 24], [27, 34], [36, 34]]).prop("obsidian throne", 32, 12).propAll("red banner", [[26, 11], [37, 11]]).propAll("cage", [[22, 18], [41, 18]]).propAll("bones", [[26, 20], [38, 22]]).prop("summoning circle", 32, 19);
  a.label(26, 8, "Throne of Cinders").label(28, 62, "Bridge of Sighs");
  a.token("boss", 32, 13, "Malgrath", "colossal red demon lord with horns and wings").token("enemy", 28, 20, "Imp", "tiny red imp with a pitchfork");
  a.token("enemy", 36, 21, "Hellhound", "fiery black hound").token("hero", 31, 27, "Seraphine", "paladin in golden armor with a shield").token("ally", 33, 27, "Brother Ash", "monk with a glowing staff");
  a.now("Heat shimmers off the throne. Malgrath rises.");
  script(a, [
    { now: "Fire answers fire.", acts: [{ verb: "summon", who: "Malgrath", at: "Seraphine" }, { verb: "fireball", who: "Malgrath", at: "Seraphine" }, { verb: "defend", who: "Seraphine" }, { verb: "smite", who: "Seraphine", at: "Malgrath" }], fx: [{ kind: "explosion", x: 31, y: 25 }, { kind: "fire", x: 33, y: 24 }] },
    { now: "The demon lord falls to one knee, and laughs.", acts: [{ verb: "hurt", who: "Malgrath" }, { verb: "laugh", who: "Malgrath", line: "You have only made me angry, little light." }, { verb: "transform", who: "Malgrath" }], fx: [{ kind: "quake", x: 32, y: 14 }], mood: "tense" },
  ]);
  return a.view({ time: "night", weather: "embers", stamp: 2201, setting: "infernal lava fortress", mood: "epic",
    acts: [{ verb: "rise", who: "Malgrath" }, { verb: "roar", who: "Malgrath", at: "Seraphine", line: "Kneel, mortal, or burn!" }, { verb: "talk", who: "Seraphine", at: "Malgrath", line: "I kneel to no demon." }, { verb: "heal", who: "Brother Ash", at: "Seraphine" }],
    fx: [{ kind: "fire", x: 32, y: 19 }] });
}

// (r) A fey glade under the moon.
export function feyGlade(): TileMapView {
  const a = new Area("The Moonlit Glade", "grass");
  a.fill(0, 0, 64, 64, "forest").circle(32, 32, 16, "grass").circle(32, 32, 10, "flowers").circle(32, 30, 3, "water");
  scatter(a, 16, 16, 32, 32, "flowers", 0.25, 111, "grass");
  a.circle(32, 32, 13, "grass");
  for (let k = 0; k < 12; k++) a.put(Math.round(32 + Math.cos(k / 12 * Math.PI * 2) * 12), Math.round(32 + Math.sin(k / 12 * Math.PI * 2) * 12), "crystal");
  a.fill(24, 44, 16, 2, "hedge").put(31, 44, "grass").put(32, 44, "grass");
  a.propAll("glowing mushrooms", [[26, 26], [38, 27], [27, 38], [37, 37], [22, 31], [42, 33]]).prop("throne", 32, 24).prop("ring of mushrooms", 32, 36).propAll("lantern", [[29, 40], [35, 40]]).prop("fountain", 32, 30);
  a.label(26, 18, "Throne of Thorns").label(28, 47, "The Gate of Leaves");
  a.token("npc", 32, 25, "Queen Titania", "radiant fairy queen with a crown").token("spirit", 29, 33, "Wisp", "tiny glowing blue wisp");
  a.token("animal", 37, 34, "White Stag", "great white stag").token("hero", 31, 42, "Rowan", "young ranger with a bow and a green cloak").token("ally", 33, 42, "Pip", "tiny pixie with dragonfly wings");
  a.now("Moonlight pools in the glade. The queen of the fair folk waits.");
  script(a, [
    { now: "A gift is given.", acts: [{ verb: "give", who: "Rowan", at: "Queen Titania" }, { verb: "talk", who: "Queen Titania", at: "Rowan", line: "A silver acorn. You remembered the old courtesy." }, { verb: "dance", who: "Pip" }], move: { Rowan: [32, 28] }, fx: [{ kind: "light", x: 32, y: 26 }] },
    { now: "The glade celebrates; the stag bows its head.", acts: [{ verb: "celebrate", who: "Wisp" }, { verb: "bow", who: "White Stag", at: "Rowan" }, { verb: "kiss", who: "Pip", at: "Rowan" }], mood: "joyful", fx: [{ kind: "magic", x: 30, y: 33 }, { kind: "magic", x: 35, y: 33 }] },
  ]);
  return a.view({ time: "night", weather: "spores", stamp: 2301, setting: "fey glade", mood: "romantic",
    acts: [{ verb: "bow", who: "Rowan", at: "Queen Titania" }, { verb: "talk", who: "Queen Titania", at: "Rowan", line: "Mortal. You walk where mortals are not asked." }, { verb: "giggle", who: "Pip" }],
    fx: [{ kind: "magic", x: 29, y: 33 }] });
}

// (s) An eastern temple courtyard at dawn.
export function easternTemple(): TileMapView {
  const a = new Area("Temple of the Jade Crane", "stone");
  a.fill(0, 0, 64, 8, "forest").fill(0, 0, 6, 64, "forest").fill(58, 0, 6, 64, "forest");
  a.fill(20, 8, 24, 10, "building").put(32, 17, "door").fill(8, 24, 10, 10, "building").put(17, 28, "door").fill(46, 24, 10, 10, "building").put(46, 28, "door");
  a.line(6, 20, 57, 20, "hedge").put(31, 20, "stone").put(32, 20, "stone").put(33, 20, "stone");
  a.circle(32, 44, 6, "water").fill(26, 44, 13, 1, "bridge");
  for (const [x, y] of [[24, 22], [40, 22], [24, 34], [40, 34]]) a.put(x, y, "pillar");
  a.fill(26, 26, 12, 6, "planks");
  scatter(a, 6, 36, 52, 26, "flowers", 0.06, 121, "stone");
  a.circle(14, 52, 4, "grass").circle(50, 52, 4, "grass");
  scatter(a, 10, 48, 44, 10, "forest", 0.18, 122, "grass");
  a.propAll("paper lantern", [[26, 21], [38, 21], [24, 38], [40, 38], [30, 18], [34, 18]]).propAll("stone lion statue", [[30, 19], [34, 19]]).prop("bell", 32, 24).prop("incense brazier", 32, 33).propAll("red banner", [[21, 18], [43, 18]]).prop("cherry tree", 20, 40).prop("cherry tree", 44, 41);
  a.label(26, 6, "Hall of the Crane").label(28, 50, "Koi Pond");
  a.token("hero", 32, 36, "Kenji", "samurai with a katana").token("npc", 32, 28, "Old Monk", "old monk in orange robes");
  a.token("enemy", 40, 24, "Kage", "masked ninja in black").token("animal", 30, 44, "Koi", "golden koi fish").token("npc", 26, 30, "Acolyte", "young monk with a broom");
  a.now("Dawn mist. Petals drift across the courtyard. A shadow moves on the roof.");
  script(a, [
    { now: "Steel rings in the quiet.", acts: [{ verb: "leap", who: "Kage", at: "Kenji" }, { verb: "parry", who: "Kenji" }, { verb: "slash", who: "Kenji", at: "Kage" }, { verb: "vanish", who: "Kage" }], move: { Kage: [34, 32] }, fx: [{ kind: "smoke", x: 34, y: 32 }], mood: "tense" },
    { now: "The monk smiles, as if nothing happened.", acts: [{ verb: "talk", who: "Old Monk", at: "Kenji", line: "The cut that is not made is the sharpest." }, { verb: "bow", who: "Kenji", at: "Old Monk" }, { verb: "sweep", who: "Acolyte" }], remove: ["Kage"], mood: "calm" },
  ]);
  return a.view({ time: "dawn", weather: "leaves", stamp: 2401, setting: "eastern temple courtyard", mood: "calm",
    acts: [{ verb: "bow", who: "Kenji", at: "Old Monk" }, { verb: "talk", who: "Old Monk", at: "Kenji", line: "You came. The crane said you would." }, { verb: "watch", who: "Kage", at: "Kenji" }] });
}

export const FIXTURES: Record<string, { title: string; make: () => TileMapView }> = {
  village: { title: "Millbrook Village (day, clear)", make: millbrook },
  crypt: { title: "The Sunken Crypt (night, indoor)", make: crypt },
  pass: { title: "Frostfang Pass (dusk, snow)", make: frostfang },
  marsh: { title: "Ashen Marsh (dawn, fog)", make: ashenMarsh },
  coast: { title: "Saltwind Cove (night, storm)", make: stormCoast },
  bridge: { title: "Starship bridge (sci-fi, tense)", make: starshipBridge },
  station: { title: "Space station exterior (space, eerie)", make: spaceStation },
  neon: { title: "Neon alley (cyberpunk, night rain)", make: neonAlley },
  city: { title: "Maple Street (modern city, day)", make: cityStreet },
  manor: { title: "Blackwood Manor (haunted, fog)", make: hauntedManor },
  western: { title: "Dry Gulch showdown (western, dusk)", make: westernTown },
  pirate: { title: "The Crimson Gull (pirate ship at sea)", make: pirateShip },
  reef: { title: "Sunken Temple of Ys (underwater)", make: reefTemple },
  arctic: { title: "Outpost Frostline (arctic, blizzard)", make: arcticOutpost },
  desert: { title: "Ruins of Khepra (desert, sandstorm)", make: desertRuins },
  jungle: { title: "Temple of the Jaguar (jungle, rain)", make: jungleTemple },
  infernal: { title: "Fortress of Cinders (infernal, embers)", make: infernalFortress },
  fey: { title: "The Moonlit Glade (fey, night)", make: feyGlade },
  eastern: { title: "Temple of the Jade Crane (eastern, dawn)", make: easternTemple },
};

/** The genre worlds (the expansion's showcase), in tour order. */
export const GENRES = ["bridge", "station", "neon", "city", "manor", "western", "pirate", "reef", "arctic", "desert", "jungle", "infernal", "fey", "eastern"];

// ---------------------------------------------------------------------------------------------
// The next reply: the party walks, a foe turns up, new acts.

const STANDABLE = new Set(["grass", "forest", "sand", "road", "dirt", "floor", "snow", "swamp", "bridge", "door", "cave", "farm",
  "ice", "ash", "mud", "stone", "marble", "carpet", "planks", "metal", "tiles", "concrete", "asphalt", "seabed", "jungle", "dunes", "rubble", "flowers", "grave"]);

function standable(v: TileMapView, x: number, y: number) {
  if (x < 0 || y < 0 || x >= v.size || y >= v.size) return false;
  const t = v.terrain[v.rows[y]?.[x] ?? " "] ?? "void";
  return STANDABLE.has(t) && !Object.values(v.tokens).some((k) => k.x === x && k.y === y);
}

/** A copy of `view` one GM reply later. Deterministic for a given stamp. */
export function nextTurn(view: TileMapView): TileMapView {
  const v: TileMapView = structuredClone(view);
  const turn = (v.stamp ?? 0) + 1;
  v.stamp = turn;
  delete v.fx;
  const script = SCRIPTS[v.name];
  if (script?.length) {
    // A genre world: its next scripted reply (round again after the last). Stamps start at xx01.
    const k = (((turn - 2) % 100) % script.length + script.length) % script.length;
    const b = script[k];
    // Round again: everyone back where they started.
    if (k === 0 && (turn - 2) % 100 > 0 && STARTS[v.name]) v.tokens = structuredClone(STARTS[v.name]);
    for (const n of b.remove ?? []) delete v.tokens[n];
    for (const [n, t] of Object.entries(b.add ?? {})) v.tokens[n] = { ...t };
    for (const [n, [x, y]] of Object.entries(b.move ?? {})) if (v.tokens[n]) v.tokens[n] = { ...v.tokens[n], x, y };
    v.acts = b.acts.filter((a) => v.tokens[a.who] && (!a.at || v.tokens[a.at]));
    if (b.fx) v.fx = b.fx;
    if (b.mood) v.mood = b.mood;
    if (b.weather) v.weather = b.weather;
    if (b.time) v.time = b.time;
    v.now = b.now;
    return v;
  }
  const heroes = Object.entries(v.tokens).filter(([, t]) => t.kind === "hero" || t.kind === "ally");
  // Head for the most interesting thing: a foe, else the quest marker, else wander.
  const goal = Object.values(v.tokens).find((t) => t.kind === "enemy" || t.kind === "monster") ?? Object.values(v.tokens).find((t) => t.kind === "quest");
  for (const [, t] of heroes) {
    let best = { x: t.x, y: t.y, d: Infinity };
    for (let dy = -3; dy <= 3; dy++)
      for (let dx = -3; dx <= 3; dx++) {
        const x = t.x + dx, y = t.y + dy;
        if ((dx || dy) && standable(v, x, y)) {
          const d = goal ? Math.hypot(goal.x - x, goal.y - y) + hash(x, y, turn) : hash(x, y, turn);
          if (d < best.d && Math.abs(dx) + Math.abs(dy) >= 2) best = { x, y, d };
        }
      }
    t.x = best.x;
    t.y = best.y;
  }
  // A new foe steps out a few tiles from the party.
  const lead = heroes[0]?.[1] ?? { x: 32, y: 32 };
  const foe = `Ambusher ${turn % 100}`;
  outer: for (let r = 4; r < 12; r++)
    for (let k = 0; k < 16; k++) {
      const ang = (k / 16) * Math.PI * 2 + turn;
      const x = Math.round(lead.x + Math.cos(ang) * r), y = Math.round(lead.y + Math.sin(ang) * r);
      if (standable(v, x, y)) {
        v.tokens[foe] = { x, y, kind: turn % 2 ? "enemy" : "monster" };
        break outer;
      }
    }
  const [h1, h2] = heroes.map(([n]) => n);
  const acts: Act[] = [];
  if (v.tokens[foe]) acts.push({ verb: "emote", who: foe }, { verb: "attack", who: foe, at: h1 });
  if (h1) acts.push({ verb: "hurt", who: h1 });
  if (h2 && v.tokens[foe]) acts.push({ verb: "cast", who: h2, at: foe });
  if (h1 && v.tokens[foe]) acts.push({ verb: "talk", who: h1, at: foe });
  v.acts = acts;
  v.now = v.tokens[foe] ? `${foe} leaps out at ${h1 ?? "the party"}!` : `${h1 ?? "The party"} presses on.`;
  return v;
}

// ---------------------------------------------------------------------------------------------
// Procedural stand-in art: 64x64 pixel art per terrain and token kind, as PNG data URLs.

type RGB = [number, number, number];
const hex = (s: string): RGB => [parseInt(s.slice(1, 3), 16), parseInt(s.slice(3, 5), 16), parseInt(s.slice(5, 7), 16)];

function paint(draw: (c: CanvasRenderingContext2D, px: (x: number, y: number, rgb: RGB, a?: number) => void) => void): string {
  const cv = document.createElement("canvas");
  cv.width = cv.height = SIZE;
  const c = cv.getContext("2d")!;
  const img = c.createImageData(SIZE, SIZE);
  const px = (x: number, y: number, [r, g, b]: RGB, a = 255) => {
    x = Math.floor(x); y = Math.floor(y);
    if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) return;
    const i = (y * SIZE + x) * 4;
    img.data[i] = r; img.data[i + 1] = g; img.data[i + 2] = b; img.data[i + 3] = a;
  };
  draw(c, px);
  c.putImageData(img, 0, 0);
  return cv.toDataURL("image/png");
}

const shade = ([r, g, b]: RGB, k: number): RGB => [Math.max(0, Math.min(255, r * k)), Math.max(0, Math.min(255, g * k)), Math.max(0, Math.min(255, b * k))];

/** Noise in a base colour, with a few darker/lighter specks: grass, sand, snow, dirt… */
function noisy(base: string, seed: number, amount = 0.18, specks?: string) {
  const b = hex(base);
  return paint((_, px) => {
    for (let y = 0; y < SIZE; y++)
      for (let x = 0; x < SIZE; x++) {
        // 2x2 "pixels" so it reads as pixel art.
        const n = hash(x >> 1, y >> 1, seed);
        px(x, y, shade(b, 1 - amount / 2 + n * amount));
      }
    if (specks) for (let k = 0; k < 40; k++) {
      const x = Math.floor(hash(k, seed, 1) * 31) * 2, y = Math.floor(hash(k, seed, 2) * 31) * 2;
      for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) px(x + dx, y + dy, hex(specks));
    }
  });
}

function grass(seed: number) {
  const base = hex("#4f9a3c");
  return paint((_, px) => {
    for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) px(x, y, shade(base, 0.85 + hash(x >> 1, y >> 1, seed) * 0.25));
    for (let k = 0; k < 70; k++) {
      const x = Math.floor(hash(k, seed, 3) * 62), y = Math.floor(hash(k, seed, 4) * 60) + 3;
      const c = hash(k, seed, 5) < 0.5 ? hex("#3a7a2c") : hex("#6cbf4e");
      px(x, y, c); px(x, y - 1, c); px(x + 1, y - 2, c);
    }
    if (seed % 3 === 0) for (let k = 0; k < 5; k++) px(hash(k, seed, 9) * 64, hash(k, seed, 8) * 64, hex("#f4e04d"));
  });
}

function bricks(base: string, mortar: string, bw = 16, bh = 8) {
  const b = hex(base), m = hex(mortar);
  return paint((_, px) => {
    for (let y = 0; y < SIZE; y++)
      for (let x = 0; x < SIZE; x++) {
        const row = Math.floor(y / bh), off = row % 2 ? bw / 2 : 0;
        const bx = Math.floor((x + off) / bw);
        const edge = y % bh === 0 || (x + off) % bw === 0;
        px(x, y, edge ? m : shade(b, 0.85 + hash(bx, row) * 0.3 + hash(x >> 1, y >> 1) * 0.08));
      }
  });
}

function planks(base: string, horizontal = true, w = 8) {
  const b = hex(base);
  return paint((_, px) => {
    for (let y = 0; y < SIZE; y++)
      for (let x = 0; x < SIZE; x++) {
        const [a, l] = horizontal ? [y, x] : [x, y];
        const plank = Math.floor(a / w);
        const seam = a % w === 0 || (l + plank * 23) % 48 === 0;
        const grain = Math.sin(l / 3 + plank * 7 + hash(plank) * 6) * 0.06;
        px(x, y, seam ? shade(b, 0.55) : shade(b, 0.9 + hash(plank, 4) * 0.2 + grain));
      }
    // Nails.
    for (let p = 0; p < SIZE / w; p++) for (const l of [4, 52]) horizontal ? px(l, p * w + w / 2, [40, 30, 20]) : px(p * w + w / 2, l, [40, 30, 20]);
  });
}

function water(base: string, seed: number, ripple: string) {
  const b = hex(base), r = hex(ripple);
  return paint((_, px) => {
    for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) px(x, y, shade(b, 0.92 + hash(x >> 2, y >> 2, seed) * 0.14));
    for (let k = 0; k < 14; k++) {
      const x = Math.floor(hash(k, seed, 1) * 54), y = Math.floor(hash(k, seed, 2) * 60) + 2;
      const len = 4 + Math.floor(hash(k, seed, 3) * 8);
      for (let i = 0; i < len; i++) px(x + i, y + (i > len / 2 ? 1 : 0) * (i % 2), r);
    }
  });
}

function rockTile(base: string, seed: number) {
  const b = hex(base);
  return paint((_, px) => {
    for (let y = 0; y < SIZE; y++)
      for (let x = 0; x < SIZE; x++) {
        // Voronoi-ish cobbles.
        let d1 = 99, d2 = 99;
        for (let k = 0; k < 9; k++) {
          const cx = hash(k, seed, 1) * 64, cy = hash(k, seed, 2) * 64;
          for (const [ox, oy] of [[0, 0], [64, 0], [-64, 0], [0, 64], [0, -64]]) {
            const d = Math.hypot(x - cx - ox, y - cy - oy);
            if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
          }
        }
        const crack = d2 - d1 < 1.6;
        px(x, y, crack ? shade(b, 0.55) : shade(b, 0.85 + hash(x >> 1, y >> 1, seed) * 0.25 - d1 / 120));
      }
  });
}

function trees(ground: string, leaf: string, seed: number, pine = false) {
  const g = hex(ground), l = hex(leaf);
  return paint((_, px) => {
    for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) px(x, y, shade(g, 0.85 + hash(x >> 1, y >> 1, seed) * 0.2));
    for (let k = 0; k < 4; k++) {
      const cx = 12 + hash(k, seed, 1) * 40, cy = 12 + hash(k, seed, 2) * 40, r = 8 + hash(k, seed, 3) * 6;
      for (let y = -r; y <= r; y++)
        for (let x = -r; x <= r; x++) {
          const inside = pine ? Math.abs(x) <= (y + r) / 2.2 : x * x + y * y <= r * r;
          if (inside) px(cx + x, cy + y, shade(l, 0.7 + (-x - y + r * 2) / (r * 4) * 0.6 + hash(x >> 1, y >> 1, k) * 0.1));
        }
    }
  });
}

function farm() {
  return paint((_, px) => {
    for (let y = 0; y < SIZE; y++)
      for (let x = 0; x < SIZE; x++) {
        const furrow = y % 8 < 3;
        px(x, y, furrow ? shade(hex("#6a4426"), 0.9 + hash(x >> 1, y) * 0.15) : shade(hex("#8a5a30"), 0.9 + hash(x >> 1, y) * 0.15));
        if (!furrow && y % 8 === 5 && x % 6 < 3) { px(x, y, hex("#6db33f")); px(x, y - 1, hex("#8bd35a")); }
      }
  });
}

function lava() {
  return paint((_, px) => {
    for (let y = 0; y < SIZE; y++)
      for (let x = 0; x < SIZE; x++) {
        const v = Math.sin(x / 5 + Math.sin(y / 7) * 2) + Math.sin(y / 4 + hash(x >> 3, y >> 3) * 2);
        px(x, y, v > 1 ? [255, 214, 90] : v > 0 ? [240, 110, 30] : [150, 40, 20]);
      }
  });
}

function door() {
  return paint((c, px) => {
    const wall = hex("#5a5a66"), wood = hex("#7b4a24");
    for (let y = 0; y < SIZE; y++)
      for (let x = 0; x < SIZE; x++) {
        const inDoor = x >= 14 && x < 50 && y >= 6;
        const arch = y < 6 + 18 && Math.hypot(x - 32, y - 24) > 18 && y < 24;
        if (inDoor && !arch) px(x, y, (x - 14) % 9 === 0 ? shade(wood, 0.6) : shade(wood, 0.9 + hash(x, y >> 2) * 0.15));
        else px(x, y, shade(wall, 0.85 + hash(x >> 1, y >> 1, 3) * 0.25));
      }
    for (let y = 30; y < 34; y++) for (let x = 41; x < 45; x++) px(x, y, [230, 190, 60]);
    void c;
  });
}

function building() {
  // A roof seen from above: red tiles with ridge.
  const b = hex("#a33a2a");
  return paint((_, px) => {
    for (let y = 0; y < SIZE; y++)
      for (let x = 0; x < SIZE; x++) {
        const row = y >> 2, off = row % 2 ? 4 : 0;
        const edge = y % 4 === 0 || (x + off) % 8 === 0;
        px(x, y, y === 31 || y === 32 ? shade(b, 0.55) : edge ? shade(b, 0.65) : shade(b, (y < 32 ? 1.05 : 0.85) + hash((x + off) >> 3, row) * 0.15));
      }
  });
}

function mountain() {
  const b = hex("#7d7a78");
  return paint((_, px) => {
    for (let y = 0; y < SIZE; y++)
      for (let x = 0; x < SIZE; x++) {
        const ridge = Math.abs(((x + y * 0.5) % 21) - 10) / 10;
        const snow = y < 10 + hash(x >> 2) * 8;
        px(x, y, snow ? [236, 240, 246] : shade(b, 0.7 + ridge * 0.4 + hash(x >> 1, y >> 1, 5) * 0.1));
      }
  });
}

function cave() {
  return paint((_, px) => {
    for (let y = 0; y < SIZE; y++)
      for (let x = 0; x < SIZE; x++) {
        const d = Math.hypot(x - 32, (y - 40) * 1.3);
        px(x, y, d < 22 ? shade(hex("#141218"), 0.8 + hash(x >> 1, y >> 1) * 0.4) : shade(hex("#4a444c"), 0.8 + hash(x >> 1, y >> 1, 2) * 0.4));
      }
  });
}

/** Terrain name -> art. A few natural grounds get "~1", "~2" variants like the real art. */
export function terrainArt(): Record<string, string> {
  return {
    grass: grass(1), "grass~1": grass(2), "grass~2": grass(3),
    forest: trees("#2f5f24", "#2f7f2a", 1), "forest~1": trees("#2f5f24", "#3a8a30", 2),
    water: water("#2f6fc0", 1, "#9cc8f0"), "water~1": water("#2f6fc0", 2, "#9cc8f0"),
    deep: water("#173f7a", 3, "#3f74b8"),
    sand: noisy("#e3cc8a", 4, 0.14, "#c9ae68"), "sand~1": noisy("#e3cc8a", 5, 0.14, "#f2e2b0"),
    road: rockTile("#8a8070", 6),
    dirt: noisy("#8a6238", 7, 0.22, "#6e4a26"),
    floor: bricks("#9c6b3d", "#5a3a1e", 32, 16),
    wall: bricks("#6a6a76", "#3a3a44"),
    mountain: mountain(),
    snow: noisy("#e9f0f8", 8, 0.08, "#ffffff"), "snow~1": noisy("#e9f0f8", 9, 0.08, "#cfdcec"),
    swamp: noisy("#4c5c2c", 10, 0.3, "#2e3a1a"),
    lava: lava(),
    bridge: planks("#8a5a2e", false),
    door: door(),
    building: building(),
    cave: cave(),
    farm: farm(),
    rock: rockTile("#6c6862", 11),
    void: paint((_, px) => { for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) px(x, y, [7, 7, 11]); }),
    // The expansion's grounds.
    ice: noisy("#bfe3f0", 131, 0.08, "#e8f8ff"), ash: noisy("#4a4644", 132, 0.2, "#6a6460"), mud: noisy("#5c4630", 133, 0.22, "#4a3620"),
    stone: rockTile("#8f8a80", 134), marble: bricks("#e6e2da", "#c4beb4", 32, 32), carpet: noisy("#8a2a32", 135, 0.1, "#a8404a"),
    planks: planks("#a8743e"), metal: bricks("#7c8690", "#4e5660", 32, 32), tiles: bricks("#d8dcd8", "#a4a8a4", 16, 16),
    concrete: noisy("#a3a19c", 136, 0.1, "#8e8c88"), asphalt: noisy("#3c3c40", 137, 0.12, "#55555a"), glass: noisy("#9fd0e6", 138, 0.05, "#d8f0fa"),
    hull: bricks("#5e6874", "#3a424c", 32, 16), crystal: noisy("#9fd8f0", 139, 0.3, "#e8fbff"), coral: noisy("#e0785c", 140, 0.3, "#f2a0c0"),
    seabed: noisy("#c8b48a", 141, 0.14, "#a89468"), jungle: trees("#1f4a1e", "#2a7a2a", 5), dunes: noisy("#e8c27a", 142, 0.1, "#f4d8a0"),
    cliff: rockTile("#6a5a4c", 143), pit: noisy("#0c0a0a", 144, 0.3), acid: noisy("#7cc62a", 145, 0.3, "#c0ff60"), rubble: rockTile("#7a746a", 146),
    fence: planks("#7a5a38", false, 10), hedge: trees("#24501f", "#3a8a34", 6), flowers: noisy("#6aa84a", 147, 0.2, "#f2c42e"),
    grave: noisy("#556b44", 148, 0.2, "#9a9a92"), ruins: bricks("#8a8478", "#5a554c"), tower: bricks("#7a7f8a", "#4a4f5a", 16, 16),
    machine: bricks("#6a7078", "#2a3038", 16, 16), shelf: planks("#6b4a2e", true, 16), pillar: bricks("#c8c0b0", "#a29a8a", 64, 16),
    space: paint((_, px) => {
      for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) px(x, y, [4, 4, 10]);
      for (let k = 0; k < 18; k++) px(hash(k, 149, 1) * 64, hash(k, 149, 2) * 64, hash(k, 149, 3) < 0.3 ? [200, 220, 255] : [120, 120, 150]);
    }),
  };
}

/** A little front-facing person, transparent around: body colour per kind, a head, legs, a weapon. */
function person(body: string, opts: { hat?: string; skin?: string; weapon?: "sword" | "staff" | "claw"; big?: boolean; eyes?: string } = {}) {
  const b = hex(body), skin = hex(opts.skin ?? "#f0c8a0"), dark = shade(b, 0.6), out: RGB = [20, 16, 18];
  const k = opts.big ? 1.25 : 1;
  return paint((_, px) => {
    const rect = (x0: number, y0: number, w: number, h: number, c: RGB) => {
      // Scaled up, each source pixel covers a k x k block so there are no gaps.
      for (let y = y0; y < y0 + h; y++)
        for (let x = x0; x < x0 + w; x++)
          for (let dy = 0; dy < k; dy++) for (let dx = 0; dx < k; dx++) px(32 + (x - 32) * k + dx, 63 - (63 - y) * k - dy, c);
    };
    // Outline first, then fill on top, so every piece reads against any background.
    rect(23, 7, 18, 17, out); rect(19, 22, 26, 24, out); rect(23, 45, 8, 17, out); rect(33, 45, 8, 17, out);
    rect(24, 8, 16, 15, skin); // head
    rect(27, 14, 3, 3, opts.eyes ? hex(opts.eyes) : out); rect(34, 14, 3, 3, opts.eyes ? hex(opts.eyes) : out);
    if (opts.hat) { rect(22, 4, 20, 7, out); rect(23, 5, 18, 5, hex(opts.hat)); rect(29, 1, 6, 4, hex(opts.hat)); }
    rect(20, 23, 24, 22, b); // body
    rect(20, 23, 24, 3, shade(b, 1.2));
    rect(30, 26, 4, 18, dark); // belt/seam
    rect(20, 36, 24, 3, dark);
    rect(24, 45, 6, 16, dark); rect(34, 45, 6, 16, dark); // legs
    rect(23, 59, 8, 3, out); rect(33, 59, 8, 3, out);
    rect(15, 24, 5, 16, b); rect(44, 24, 5, 16, b); // arms
    rect(15, 39, 5, 4, skin); rect(44, 39, 5, 4, skin);
    if (opts.weapon === "sword") { rect(49, 14, 3, 26, [210, 214, 224]); rect(46, 36, 9, 3, [120, 90, 40]); }
    if (opts.weapon === "staff") { rect(50, 6, 3, 50, [110, 80, 40]); rect(48, 3, 7, 7, [120, 200, 255]); }
    if (opts.weapon === "claw") { rect(10, 40, 3, 6, [240, 240, 220]); rect(51, 40, 3, 6, [240, 240, 220]); }
  });
}

function thing(kind: "item" | "chest" | "camp" | "quest") {
  return paint((_, px) => {
    const rect = (x0: number, y0: number, w: number, h: number, c: RGB) => { for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) px(x, y, c); };
    if (kind === "chest") {
      rect(13, 27, 38, 30, [30, 20, 12]); rect(15, 29, 34, 26, [150, 90, 30]); rect(15, 29, 34, 9, [180, 110, 40]);
      rect(15, 38, 34, 3, [220, 180, 60]); rect(29, 36, 6, 8, [240, 210, 80]);
    } else if (kind === "item") {
      for (let y = 0; y < 30; y++) for (let x = 0; x < 30; x++) if (Math.abs(x - 15) + Math.abs(y - 15) < 15) px(17 + x, 26 + y, Math.abs(x - 15) + Math.abs(y - 15) < 9 ? [255, 240, 140] : [245, 158, 11]);
    } else if (kind === "camp") {
      for (let y = 0; y < 26; y++) for (let x = -y; x <= y; x++) px(32 + x, 20 + y, Math.abs(x) === y ? [80, 40, 10] : x < 0 ? [230, 120, 40] : [200, 90, 30]);
      rect(28, 34, 8, 12, [60, 30, 10]);
      rect(8, 52, 16, 4, [100, 60, 30]); for (let k = 0; k < 9; k++) rect(10 + k, 44 + (k % 3) * 2, 2, 8 - (k % 3) * 2, k % 2 ? [255, 200, 60] : [240, 90, 20]);
    } else {
      rect(29, 4, 8, 34, [30, 20, 10]); rect(30, 5, 6, 32, [250, 204, 21]); rect(29, 44, 8, 8, [30, 20, 10]); rect(30, 45, 6, 6, [250, 204, 21]);
      rect(26, 58, 14, 4, [0, 0, 0]);
    }
  });
}

/** Token kind -> art. */
export function tokenArt(): Record<string, string> {
  return {
    hero: person("#3b6fd6", { hat: "#2a4a9a", weapon: "sword" }),
    ally: person("#22a052", { weapon: "staff" }),
    npc: person("#c99a1a", { hat: "#7a5a20" }),
    enemy: person("#b02a2a", { hat: "#333333", weapon: "sword", skin: "#d8b090" }),
    monster: person("#7a1a8f", { skin: "#8fb070", weapon: "claw", big: true, eyes: "#ff3030" }),
    item: thing("item"),
    chest: thing("chest"),
    camp: thing("camp"),
    quest: thing("quest"),
  };
}

let artCache: Record<string, string> | null = null;

/** Every terrain and kind's procedural art (made once, then reused). */
export function allArt(): Record<string, string> {
  if (!artCache) artCache = { ...terrainArt(), ...tokenArt() };
  return artCache;
}

/** A copy of the view with procedural pixel art for every terrain and token kind, like real model art. */
export function withArt(view: TileMapView): TileMapView {
  // Genre worlds keep only the ground's art, so their characters show their own figures (a dragon,
  // a drone, a taxi) rather than a kind's generic sprite.
  if (view.setting) {
    if (!groundCache) groundCache = terrainArt();
    return { ...view, art: groundCache };
  }
  return { ...view, art: allArt() };
}
let groundCache: Record<string, string> | null = null;
