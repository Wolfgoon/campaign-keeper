// The Scene view's shared contract. Every module in src/scene builds against these types, so the
// pieces (world compiler, renderer, controls, director, fallback, Svelte view) can be written and
// tested on their own. See README.md in this folder for the design.
//
// COORDINATES. One world unit = one map tile. World X = tile x, world Z = tile y, Y is up.
// Tile (x, y) covers X in [x, x+1), Z in [y, y+1); its centre is (x + 0.5, y + 0.5).
// Yaw 0 looks toward -Z (north, up the 2-D map); yaw grows turning LEFT (counter-clockwise seen
// from above), same as three.js rotation.y. Pitch 0 is level, positive looks up.

/** What the host sends: `tilemap::view` in src-tauri/src/tilemap.rs (also inside table snapshots). */
export interface TileMapView {
  size: number;
  name: string;
  now: string;
  /** `size` strings of `size` terrain letters; `terrain` maps letter -> name ("grass", "wall", …). */
  rows: string[];
  terrain: Record<string, string>;
  tokens: Record<string, { x: number; y: number; kind: TokenKind; look?: string }>;
  labels: Record<string, [number, number]>;
  notes: { text: string; at: number }[];
  /** name -> PNG data URL; tiles ("grass", "grass~1"), kinds ("hero") and named tokens ("token:<slug>"). */
  art: Record<string, string>;
  /** Added for the Scene view; older hosts leave them out (treat as "day", "clear", []). */
  time?: TimeOfDay;
  weather?: Weather;
  /** What happened in the latest reply, oldest first, for the director to stage. Replaced on every update. */
  acts?: Act[];
  /** Changes on every map update; the director uses it to tell a new reply from a re-send. */
  stamp?: number;
  /** Objects standing on tiles (`prop <word> <x> <y>`). `kind` is the model's own word; lexicon.propFor maps it. */
  props?: { kind: string; x: number; y: number }[];
  /** Free words for the kind of world ("sci-fi space station", "haunted victorian manor"); lexicon.styleFor reads it. */
  setting?: string;
  /** One word for the feeling ("tense", "eerie", "joyful"); lexicon.moodFor reads it. */
  mood?: string;
  /** One-off effects in the latest reply (`fx <word> <x> <y>`), replaced on every update like acts. */
  fx?: { kind: string; x: number; y: number }[];
}

export type TokenKind =
  | "hero" | "ally" | "npc" | "enemy" | "monster" | "item" | "chest" | "camp" | "quest"
  | "animal" | "undead" | "spirit" | "robot" | "vehicle" | "boss";
export type TimeOfDay = "dawn" | "day" | "dusk" | "night";
export type Weather =
  | "clear" | "rain" | "fog" | "snow" | "storm"
  | "sandstorm" | "blizzard" | "ash" | "wind" | "leaves" | "embers" | "spores";
/** Any single word the model wrote ("talk", "shoot", "hug", "teleport"…); lexicon.familyOf groups it. */
export type ActVerb = string;
export interface Act {
  verb: ActVerb;
  /** Token name of who does it. */
  who: string;
  /** Token name it is aimed at, when there is one. */
  at?: string;
  /** What they said, for talk-like acts (`act talk Tom -> Wren : Bandits come at dusk`). Shown as a subtitle. */
  line?: string;
}

/** How an act is staged. Every verb maps to one (unknown verbs -> "emote"). */
export type ActFamily =
  | "talk" | "shout" | "attack" | "shoot" | "throw" | "cast" | "heal" | "defend" | "hurt" | "fall" | "die" | "rise"
  | "flee" | "move" | "sneak" | "use" | "open" | "give" | "emote" | "celebrate" | "grieve" | "bow" | "summon"
  | "vanish" | "appear" | "transform" | "explode" | "sleep" | "eat";

/** One-off visual effects (fx lines, and the ones acts imply). */
export type FxKind =
  | "explosion" | "fire" | "smoke" | "magic" | "lightning" | "portal" | "heal" | "blood" | "sparks" | "splash"
  | "quake" | "flash" | "darkness" | "light" | "ice" | "poison";

/** A whole look for the world, picked from `setting` (and the area name / ground when it's missing). */
export type StyleId =
  | "fantasy" | "scifi" | "space" | "modern" | "cyberpunk" | "horror" | "western" | "pirate" | "steampunk"
  | "postapoc" | "underwater" | "arctic" | "desert" | "jungle" | "fey" | "infernal" | "celestial" | "eastern";
export interface Style {
  id: StyleId;
  /** How a `building` tile is raised. */
  building: "house" | "tower" | "module" | "adobe" | "pagoda" | "shack" | "manor" | "igloo" | "hut";
  roof: "gable" | "flat" | "dome" | "curved" | "none";
  /** What `forest` / `jungle` tiles grow. */
  tree: "broadleaf" | "pine" | "palm" | "dead" | "glow" | "alien" | "coral" | "jungle";
  /** CSS colours. Walls/buildings are tinted toward wallTint. */
  wallTint: string;
  /** Sky override (null = the time of day's own sky). */
  sky: { zenith: string; horizon: string } | null;
  /** Fog colour override and a multiplier on the usual fog density. */
  fog: string | null;
  fogDensity: number;
  /** Colour grade applied to the final light (tint is multiplied in lightly). */
  grade: { tint: string; saturation: number; contrast: number };
  /** Always-on ambient particles. */
  ambient: "none" | "fireflies" | "embers" | "bubbles" | "dust" | "motes" | "snowfall" | "ash" | "rain";
  /** Stars even by day (space), a water-filled world (underwater), lit windows and signs (cyberpunk/modern night). */
  stars: boolean;
  underwater: boolean;
  neon: boolean;
}

export type MoodId = "calm" | "tense" | "eerie" | "epic" | "sad" | "joyful" | "romantic" | "mysterious" | "chaotic" | "neutral";
export interface Mood {
  id: MoodId;
  /** Multiplied into the style grade. */
  grade: { tint: string; saturation: number; contrast: number };
  /** Director pacing: <1 holds shots longer, >1 cuts faster. */
  pace: number;
  /** Camera shake amount 0..1 on hits and explosions. */
  shake: number;
  /** Shot preference: low heroic angles (epic), slow push-ins (eerie/sad), handheld (chaotic). */
  framing: "normal" | "low" | "push" | "handheld" | "wide";
}

/** How a token is drawn when it has no art of its own (and how big it stands even when it does). */
export type Archetype =
  | "humanoid" | "small" | "giant" | "quadruped" | "serpent" | "winged" | "bird" | "spider" | "insect" | "blob"
  | "ghost" | "skeleton" | "robot" | "drone" | "vehicle" | "ship" | "fish" | "plant" | "object" | "chest" | "camp" | "flag";
export interface Figure {
  body: Archetype;
  /** Height multiplier on the kind's usual size (tiny 0.5 … colossal 3.5). */
  scale: number;
  /** Main and accent colours (CSS), from colour words or the kind. */
  color: string;
  accent: string;
  /** A glow colour when the look says glowing/burning/ghostly, else null. */
  glow: string | null;
  /** Things carried or worn that stand-ins draw: sword staff bow gun shield cloak hood hat crown wings horns tail armor robe. */
  gear: string[];
  /** Hovers above the ground (ghost, drone, bird, winged when not landed). */
  floats: boolean;
}

/** Light a prop gives off (renderer adds a glow sprite / point light; fallback brightens nearby columns). */
export interface PropLight {
  color: string;
  radius: number;
  flicker: boolean;
}

/** The 3-D shape of one area, compiled from a TileMapView by world.ts. Pure data, no three.js. */
export interface WorldModel {
  size: number;
  name: string;
  /** (size+1)^2 corner heights, row-major by z then x: height of corner (x, z) = heights[z*(size+1)+x]. */
  heights: Float32Array;
  /** size^2 terrain names per tile, row-major (tile (x,y) -> ground[y*size+x]). */
  ground: string[];
  /** size^2: can someone stand on this tile (not wall, building, deep water, mountain, void, lava…). */
  walkable: Uint8Array;
  /** size^2: does this tile stop sight (walls, buildings, cave rock)? Used by the fallback raycaster. */
  solid: Uint8Array;
  /** Raised pieces placed on tiles. Renderer instances them by `kind`. */
  props: Prop[];
  /** Water surfaces (a flat animated plane per connected body is fine). */
  water: { x: number; z: number; w: number; d: number; level: number; deep: boolean }[];
  tokens: TokenPlace[];
  labels: { text: string; x: number; z: number }[];
  /** Indoors (an area mostly void around floor) gets a ceiling-less dark sky and no weather. */
  indoor: boolean;
  time: TimeOfDay;
  weather: Weather;
  style: Style;
  mood: Mood;
  /** Effects to fire when this world is shown for a new reply (world coords, tile centres). */
  fx: { kind: FxKind; x: number; z: number; y: number }[];
  /** Where the camera should start: the party's centre, facing the most interesting thing. */
  spawn: CameraPose;
}

export type PropKind =
  // From terrain (world.ts raises these from tiles).
  | "wall" | "building" | "roof" | "tree" | "pine" | "rock" | "mountain" | "door" | "bridge" | "crop" | "lavaglow"
  | "tower" | "hull" | "glass" | "machine" | "shelf" | "pillar" | "fence" | "hedge" | "cliff" | "crystal" | "coral"
  | "grave" | "ruin" | "flower" | "rubble" | "palm" | "deadtree" | "jungletree" | "mushroom" | "acidglow" | "kelp"
  // From `prop` lines (lexicon.propFor maps the model's word to one of these).
  | "table" | "chair" | "bed" | "barrel" | "crate" | "statue" | "altar" | "fire" | "torch" | "lamp" | "fountain"
  | "well" | "throne" | "console" | "car" | "cart" | "boat" | "tent" | "sign" | "bones" | "cage" | "anvil"
  | "cauldron" | "bush" | "banner" | "pipe" | "tank" | "hologram" | "portal" | "candle" | "bench" | "counter"
  | "cannon" | "debris" | "vase" | "rug" | "stairs" | "bookcase" | "screen" | "stalagmite" | "log" | "thing";
export interface Prop {
  kind: PropKind;
  /** Centre of the prop's footprint on the ground. */
  x: number;
  z: number;
  /** Base height (ground level under it). */
  y: number;
  /** Size: footprint w (along X), d (along Z), height h. */
  w: number;
  d: number;
  h: number;
  /** Yaw in radians, for things that face a way (doors, roofs). */
  rot: number;
  /** Stable 0..1 random for variety (tint, sway phase). */
  seed: number;
  /** Tile art name to texture it with (e.g. "wall", "building"), or none for flat colour. */
  tex?: string;
  /** A tint (CSS) from the style or the prop word ("red banner"), or none. */
  tint?: string;
  /** Light it gives off (lexicon.lightOf), or none. */
  light?: PropLight;
}

export interface TokenPlace {
  name: string;
  kind: TokenKind;
  /** The model's description ("towering red dragon"), and what lexicon.figureFor made of it. */
  look?: string;
  figure: Figure;
  /** Tile centre (x + 0.5, y + 0.5) and the ground height there. */
  x: number;
  z: number;
  y: number;
}

/** The camera, as everything outside the renderer sees it. x/z in tiles, y = eye height in world units. */
export interface CameraPose {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  /** Vertical field of view in degrees. */
  fov: number;
}

export type QualityTier = "ultra" | "high" | "medium" | "low" | "potato";

export interface EngineStats {
  fps: number;
  /** Fraction of the device's pixel ratio being rendered (dynamic resolution). */
  scale: number;
  tier: QualityTier;
  drawCalls: number;
  triangles: number;
  /** "webgl2", "webgl", or "canvas" (the raycaster fallback). */
  backend: "webgl2" | "webgl" | "canvas";
}

/** What renderer.ts (WebGL) and fallback.ts (Canvas2D raycaster) both implement. */
export interface SceneEngine {
  /** Rebuild or patch the world. Tokens added/moved/removed between calls animate (walk, fade). */
  setWorld(world: WorldModel, art: Record<string, string>): void;
  /** Called every frame by the view with the pose controls/director computed. */
  setCamera(pose: CameraPose): void;
  /** Play a short animation on a token, staged by lexicon.familyOf(act.verb): attack lunges toward `at`, hurt flashes, fall tips over… */
  animate(act: Act): void;
  /** Fire a one-off effect at a world point (explosions, spells, lightning…). */
  effect(kind: FxKind, x: number, y: number, z: number): void;
  /** Token under a screen point (CSS pixels relative to the canvas), or null. */
  pick(px: number, py: number): string | null;
  /** Where a token is right now (mid-walk included), or null. */
  tokenPos(name: string): { x: number; y: number; z: number } | null;
  resize(cssWidth: number, cssHeight: number): void;
  /** Draw one frame; dt in seconds. The view owns the requestAnimationFrame loop. */
  frame(dt: number): void;
  /** Force a tier ("auto" lets the governor pick and keep adjusting). */
  setQuality(tier: QualityTier | "auto"): void;
  stats(): EngineStats;
  dispose(): void;
}

/** Which walkable tile a world point is on, and a collision helper, shared by controls and director. */
export interface Walk {
  walkable(x: number, z: number): boolean;
  groundAt(x: number, z: number): number;
}

/** First-person input. controls.ts. */
export interface Controls {
  /** Advance the pose by dt using held keys / sticks / touch; returns true if the user moved or looked. */
  update(pose: CameraPose, dt: number, walk: Walk): boolean;
  /** True while the player is steering (the director keeps out of the way). */
  readonly active: boolean;
  dispose(): void;
}

/** The "TV show" director. director.ts. */
export interface Director {
  /** A new view arrived. Returns nothing; queues shots for the acts and area change. */
  onUpdate(prev: WorldModel | null, next: WorldModel, acts: Act[]): void;
  /** Advance; writes the pose when a shot is running. Returns true if it moved the camera this frame. */
  update(pose: CameraPose, dt: number, engine: SceneEngine): boolean;
  /** The player took over: end the current shot smoothly. */
  yield(): void;
  /** On-screen text for the current shot, if any ("Mira attacks the wolf"). */
  readonly caption: string;
  /** 0..1 fade-to-black, for cuts between areas. */
  readonly fade: number;
  /** Is a shot playing (the view shows a "▶ Watching — press any key to play" badge)? */
  readonly playing: boolean;
}
