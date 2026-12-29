// The "TV show" director: stages each GM reply with the camera. A new area fades through black
// and flies in; then every act gets a shot (the speaker, both fighters, the one who fell…) held
// long enough to read its caption; shots in the same place glide into each other, a far jump
// cuts through a short dip to black; at the end the camera settles back into the party's eyes,
// facing where the action was. Any input from the player ends the show (yield).
//
// A new reply always replaces the last one's shots (no stale captions). If it lands while the
// player is exploring, its shots wait behind a "Watch what happened" button (watch()) and only
// start on their own once the player has been idle for a few seconds.
//
// Camera spots are chosen, not computed blind: around each subject a ring of candidate angles
// and distances is scored for a clear line of sight (against `solid`), room from walls and room
// from other tokens (findSpot, pure and tested).
//
// Every act is staged by its family (lexicon.familyOf): a talk is a push-in on the speaker with
// the line as a subtitle (held long enough to read), an attack or a shot frames both sides, a
// flight trails the runner, a summoning or an explosion gets a wide shot. Pacing follows the
// mood (mood.pace), and so does the framing: low heroic angles for "epic", slow push-ins for
// "eerie"/"sad"/"romantic"/"mysterious", a handheld wobble for "chaotic", wider shots for
// "calm"/"joyful". Effects an act implies (lexicon.actFx) and the reply's own `fx` lines fire
// through engine.effect at the right moment of the shot; a big one (an explosion) gets its own
// quick shot. A new area opens with an establishing shot chosen for the place: high and wide over
// a city, low and looking up at towers, from above into a room.
//
// Pure logic: it reads token positions from the engine and writes a CameraPose; no DOM.
import { actSound, effectSound, type SceneAudio } from "./audio";
import { actFx, caption, familyOf } from "./lexicon";
import type { Act, ActFamily, CameraPose, Director, FxKind, SceneEngine, WorldModel } from "./types";
import { blocksCamera } from "./world";

export interface DirectorOptions {
  /** Cut instead of flying: no establishing glide, no blends or push-ins. */
  reducedMotion?: boolean;
  audio?: Pick<SceneAudio, "play" | "setAmbience">;
}

export interface UpdateOptions {
  /** False for a re-send of the same reply (same stamp): don't cancel what's playing. Default true. */
  fresh?: boolean;
}

export interface SceneDirector extends Director {
  onUpdate(prev: WorldModel | null, next: WorldModel, acts: Act[], opts?: UpdateOptions): void;
  /** `idle`: seconds since the player last steered (Infinity if unknown). Waiting shots auto-play past IDLE_AUTOPLAY. */
  update(pose: CameraPose, dt: number, engine: SceneEngine, idle?: number): boolean;
  /** True during the fade-out before a new area: the view keeps drawing the old world until it clears. */
  readonly holding: boolean;
  /** Shots still waiting after the current one (for tests and the debug readout). */
  readonly queued: number;
  /** Acts of the latest reply waiting for the player (shown as "▶ Watch what happened"); 0 while playing. */
  readonly waiting: number;
  /** Play the waiting acts now. */
  watch(): void;
}

type V3 = { x: number; y: number; z: number };
type XZ = { x: number; z: number };

interface ShotFx {
  kind: FxKind;
  /** Where it goes off (ground level; null skips it: its token vanished). */
  at: (eng: SceneEngine) => V3 | null;
  /** Seconds into the shot (after any dip). */
  time: number;
  done?: boolean;
}

interface Shot {
  kind: "black" | "establish" | "act" | "look" | "home" | "fx";
  dur: number;
  caption: string;
  act?: Act;
  /** Seconds into the shot to call engine.animate(act). */
  beat?: number;
  fired?: boolean;
  /** Effects to fire during the shot. */
  fx?: ShotFx[];
  /** Shake the lens on this many seconds in (an impact), by the mood's shake. */
  hit?: number;
  hitDone?: boolean;
  /** How long to blend from where the camera was into the shot's framing (0 = cut). Set on start for act/home shots. */
  blend: number;
  /** Decide blend vs. dip-cut from the camera jump when the shot starts. */
  auto?: boolean;
  /** A dip to black of this many seconds at the start: hold, black, cut, clear. */
  dip?: number;
  /** Fade envelope over the shot, 0..1 of dur -> 0..1 black. */
  fade?: (u: number) => number;
  /** The framing at shot progress u (0..1); null ends the shot (its subject vanished). */
  frame: (u: number, eng: SceneEngine) => CameraPose | null;
  /** Filled in when the shot starts. */
  from?: CameraPose;
  /** Only steer position and fov (the player already has the look): the blend back after yield(). */
  posOnly?: boolean;
}

const TAU = Math.PI * 2;
const EYE = 1.0;
const HEAD = 0.9; // where on a token sprite to aim: roughly its face
const FOV = 70;
/** Shots hold this long (scaled by caption length) so the caption can be read. */
export const SHOT_MIN = 2.2;
export const SHOT_MAX = 3.2;
/** Spoken lines stay up this long per character (never under SHOT_MIN), up to LINE_MAX. */
export const LINE_RATE = 0.06;
export const LINE_MAX = 10;
/** Camera jumps longer than this cut (through a short dip) instead of gliding. */
export const CUT_DIST = 9;
export const DIP = 0.15;
/** A reply that lands while the player explores waits until they've been idle this long. */
export const IDLE_AUTOPLAY = 4;
/** Keep the camera at least this far from walls / from tokens it isn't framing. */
export const WALL_GAP = 0.6;
export const TOKEN_GAP = 1.8;
/** Effects big enough to get their own shot (and to shake the lens). */
export const BIG_FX = new Set<FxKind>(["explosion", "lightning", "quake", "portal", "fire", "darkness"]);

/** When in the shot (fraction of its length) the act's animation starts. */
const BEAT: Record<ActFamily, number> = {
  talk: 0.12, shout: 0.1, attack: 0.3, shoot: 0.3, throw: 0.3, cast: 0.3, heal: 0.25, defend: 0.2, hurt: 0.12, fall: 0.12,
  die: 0.15, rise: 0.2, flee: 0.08, move: 0.1, sneak: 0.1, use: 0.25, open: 0.25, give: 0.25, emote: 0.2, celebrate: 0.15,
  grieve: 0.15, bow: 0.2, summon: 0.25, vanish: 0.3, appear: 0.2, transform: 0.25, explode: 0.25, sleep: 0.15, eat: 0.15,
};
/** Seconds after the beat that the act's effect lands (the bolt's flight, the spell's travel). */
const FX_DELAY: Partial<Record<ActFamily, number>> = { shoot: 0.12, throw: 0.55, cast: 0.35, heal: 0.2, summon: 0.1, vanish: 0.15, appear: 0.05, transform: 0.2, explode: 0, die: 0.6 };
/** Families whose effect lands on the target rather than on the one acting. */
const AT_TARGET = new Set<ActFamily>(["shoot", "throw", "cast", "heal"]);
/** Bigger moments hold a little longer, small reactions a little shorter. */
const FAMILY_K: Partial<Record<ActFamily, number>> = { die: 1.25, explode: 1.2, transform: 1.2, summon: 1.2, appear: 1.1, vanish: 1.05, celebrate: 1.1, hurt: 0.92, emote: 0.92, bow: 0.92, eat: 0.92 };

/** How each family is shot. */
type Framing = "speak" | "two" | "single" | "trail" | "pov" | "wide";
const SHOT_OF: Record<ActFamily, Framing> = {
  talk: "speak", shout: "speak", attack: "two", shoot: "two", throw: "two", cast: "two", heal: "two", give: "two", defend: "single",
  hurt: "single", fall: "single", die: "single", rise: "single", grieve: "single", sleep: "single", eat: "single", bow: "single",
  emote: "single", celebrate: "single", flee: "trail", move: "trail", sneak: "trail", use: "pov", open: "pov",
  summon: "wide", vanish: "wide", appear: "wide", transform: "wide", explode: "wide",
};

const ease = (u: number) => (u <= 0 ? 0 : u >= 1 ? 1 : u < 0.5 ? 2 * u * u : 1 - (-2 * u + 2) ** 2 / 2);
const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const wrap = (a: number) => ((((a + Math.PI) % TAU) + TAU) % TAU) - Math.PI;
const lerpAngle = (a: number, b: number, t: number) => a + wrap(b - a) * t;
const copy = (p: CameraPose): CameraPose => ({ x: p.x, y: p.y, z: p.z, yaw: p.yaw, pitch: p.pitch, fov: p.fov });

/**
 * How long a shot with this caption holds. A spoken line stays up ~0.06 s a character (never under
 * SHOT_MIN); anything else 2.2-3.2 s by length, a bit longer for big moments, and faster or slower
 * by the mood's pace.
 */
export function shotLength(cap: string, o: { line?: boolean; family?: ActFamily; pace?: number } = {}) {
  const pace = o.pace && o.pace > 0 ? o.pace : 1;
  if (o.line) return clamp(LINE_RATE * cap.length, SHOT_MIN, LINE_MAX) / Math.min(1, pace);
  const base = clamp(1.7 + 0.045 * cap.length, SHOT_MIN, SHOT_MAX) * ((o.family && FAMILY_K[o.family]) || 1);
  return Math.max(1.5, base / pace);
}

export function blendPose(a: CameraPose, b: CameraPose, t: number): CameraPose {
  return {
    x: lerp(a.x, b.x, t),
    y: lerp(a.y, b.y, t),
    z: lerp(a.z, b.z, t),
    yaw: wrap(lerpAngle(a.yaw, b.yaw, t)),
    pitch: lerp(a.pitch, b.pitch, t),
    fov: lerp(a.fov, b.fov, t),
  };
}

/** Yaw/pitch that look from `from` at `to` (yaw 0 = -Z, grows turning left). */
export function aim(from: V3, to: V3): { yaw: number; pitch: number } {
  const dx = to.x - from.x, dz = to.z - from.z;
  const h = Math.hypot(dx, dz);
  return { yaw: Math.atan2(-dx, -dz), pitch: Math.atan2(to.y - from.y, Math.max(1e-4, h)) };
}

/** Plain-words caption for an act (the lexicon's): "Mira attacks Wolf", or "Tom: “Run!”" for a spoken line. */
export function captionFor(a: Act): string {
  return caption(a);
}

// ---- where the camera may stand ------------------------------------------------------------------

/** Does tile (tx, tz) stop the camera and sight? Off the map and indoor void count as solid. */
function tileBlocked(w: WorldModel, tx: number, tz: number): boolean {
  const n = w.size;
  if (tx < 0 || tz < 0 || tx >= n || tz >= n) return true;
  const i = tz * n + tx;
  return !!w.solid[i] || (w.indoor && w.ground[i] === "void");
}
export const blockedAt = (w: WorldModel, x: number, z: number) => tileBlocked(w, Math.floor(x), Math.floor(z));

// Tiles a standing object covers (a statue, a sarcophagus, a car, a console…): the camera must not
// end up inside one. Trees are left out (a whole forest would leave no room), as are flat things.
const PROP_FREE = new Set(["tree", "pine", "palm", "jungletree", "deadtree", "kelp", "flower", "crop", "rug", "rubble", "debris", "bones", "lavaglow", "acidglow", "roof"]);
const propTiles = new WeakMap<WorldModel, Uint8Array>();
function propCover(w: WorldModel): Uint8Array {
  let m = propTiles.get(w);
  if (m) return m;
  const n = w.size;
  m = new Uint8Array(n * n);
  for (const p of w.props ?? []) {
    if (p.h < 0.9 || PROP_FREE.has(p.kind)) continue;
    const hw = Math.max(p.w, p.d) / 2 + 0.15;
    for (let z = Math.floor(p.z - hw); z <= Math.floor(p.z + hw); z++)
      for (let x = Math.floor(p.x - hw); x <= Math.floor(p.x + hw); x++)
        if (x >= 0 && z >= 0 && x < n && z < n) m[z * n + x] = 1;
  }
  propTiles.set(w, m);
  return m;
}

/** May the camera not stand here? Solid tiles, and things sight passes but a lens shouldn't sit in (glass, hedges, machines, standing objects…). */
function camTileBlocked(w: WorldModel, tx: number, tz: number): boolean {
  if (tileBlocked(w, tx, tz)) return true;
  if (blocksCamera(w.ground[tz * w.size + tx])) return true;
  return !!propCover(w)[tz * w.size + tx];
}
export const camBlockedAt = (w: WorldModel, x: number, z: number) => camTileBlocked(w, Math.floor(x), Math.floor(z));

/** Distance from a point to the nearest solid tile, capped at `reach`. */
export function wallDistance(w: WorldModel, x: number, z: number, reach = 2): number {
  let best = reach;
  const x0 = Math.floor(x), z0 = Math.floor(z);
  const r = Math.ceil(reach);
  for (let tz = z0 - r; tz <= z0 + r; tz++)
    for (let tx = x0 - r; tx <= x0 + r; tx++) {
      if (!camTileBlocked(w, tx, tz)) continue;
      const dx = x < tx ? tx - x : x > tx + 1 ? x - tx - 1 : 0;
      const dz = z < tz ? tz - z : z > tz + 1 ? z - tz - 1 : 0;
      const d = Math.hypot(dx, dz);
      if (d < best) best = d;
    }
  return best;
}

/** Is there a clear line on the ground plan between two points (no solid tile in between)? */
export function lineOfSight(w: WorldModel, a: XZ, b: XZ): boolean {
  const d = Math.hypot(b.x - a.x, b.z - a.z);
  for (let s = 0; s < d - 0.45; s += 0.2) {
    const k = s / d;
    if (blockedAt(w, a.x + (b.x - a.x) * k, a.z + (b.z - a.z) * k)) return false;
  }
  return true;
}

export interface SpotQuery {
  /** The point the camera orbits (a subject, or the middle of two). */
  around: XZ;
  /** Preferred direction from `around` to the camera. */
  dir: XZ;
  /** Preferred distance from `around`. */
  dist: number;
  /** Never closer than this (default 1.6). */
  minDist?: number;
  /** Points the camera must see. */
  look: XZ[];
  /** Tokens the camera may come close to (its subjects). */
  near?: string[];
  /** Keep at least this far from the look points too, so a subject doesn't fill the lens (default 2). */
  minLook?: number;
}
export interface Spot {
  x: number;
  z: number;
  /** Line of sight to every look point, WALL_GAP from walls, TOKEN_GAP from other tokens. */
  clean: boolean;
  score: number;
}

const ANGLES = [0, 20, -20, 40, -40, 60, -60, 90, -90, 120, -120, 150, -150, 180].map((d) => (d * Math.PI) / 180);

/**
 * Walk a ring of candidate spots around `q.around` (angles off the preferred direction, a few
 * distances) and keep the best: clear sight to the subjects, room from walls, no stranger's
 * sprite in the lens, as close to the preferred framing as that allows.
 */
export function findSpot(w: WorldModel, q: SpotQuery, tokens: { name: string; x: number; z: number }[] = []): Spot {
  const l = Math.hypot(q.dir.x, q.dir.z);
  const ux = l > 1e-6 ? q.dir.x / l : 0, uz = l > 1e-6 ? q.dir.z / l : 1;
  const minD = q.minDist ?? 1.6;
  const dists = [...new Set([q.dist, q.dist * 0.8, q.dist * 0.64, q.dist * 1.2, q.dist * 0.5].map((r) => Math.max(minD, r)))];
  const near = new Set(q.near ?? []);
  const others = tokens.filter((t) => !near.has(t.name));
  let best: Spot | null = null;
  for (const a of ANGLES) {
    const c = Math.cos(a), s = Math.sin(a);
    const vx = c * ux - s * uz, vz = s * ux + c * uz;
    for (const r of dists) {
      const x = q.around.x + vx * r, z = q.around.z + vz * r;
      if (camBlockedAt(w, x, z)) continue;
      const wall = wallDistance(w, x, z);
      let score = Math.abs(a) * 0.9 + (Math.abs(r - q.dist) / q.dist) * 1.5 - Math.min(wall, 1.5) * 0.4;
      let clean = true;
      if (wall < WALL_GAP) {
        score += 8 + (WALL_GAP - wall) * 10;
        clean = false;
      }
      for (const t of others) {
        const d = Math.hypot(t.x - x, t.z - z);
        if (d < TOKEN_GAP) {
          score += 6 + (TOKEN_GAP - d) * 6;
          clean = false;
        }
      }
      const minLook = q.minLook ?? 2;
      for (const p of q.look) {
        if (!lineOfSight(w, { x, z }, p)) {
          score += 14;
          clean = false;
        }
        const d = Math.hypot(p.x - x, p.z - z);
        if (d < minLook) score += 3 + (minLook - d) * 4;
      }
      if (!best || score < best.score) best = { x, z, clean, score };
    }
  }
  return best ?? { x: q.around.x + ux * minD, z: q.around.z + uz * minD, clean: false, score: Infinity };
}

/** The ground height of a world at a point. */
function groundOf(w: WorldModel, x: number, z: number) {
  const n = w.size;
  const cx = clamp(x, 0, n), cz = clamp(z, 0, n);
  const x0 = Math.min(n - 1, Math.floor(cx)), z0 = Math.min(n - 1, Math.floor(cz));
  const fx = cx - x0, fz = cz - z0;
  const h = (xx: number, zz: number) => w.heights[zz * (n + 1) + xx] ?? 0;
  return lerp(lerp(h(x0, z0), h(x0 + 1, z0), fx), lerp(h(x0, z0 + 1), h(x0 + 1, z0 + 1), fx), fz);
}

export function createDirector(opts: DirectorOptions = {}): SceneDirector {
  const rm = !!opts.reducedMotion;
  let world: WorldModel | null = null;
  let queue: Shot[] = [];
  let cur: Shot | null = null;
  let t = 0;
  let fade = 0;
  let caption = "";
  /** Where the camera goes when the show ends; null = wherever the player stood when it started. */
  let home: CameraPose | null = null;
  let pendingHome: CameraPose | null = null;
  let last: CameraPose | null = null;
  /** Acts held back while the player explores, and whether idleness may start them. */
  let waiting: Act[] = [];
  let waitAuto = false;
  let idle = Infinity;
  /** A reply's effects that go off without a shot (the player is exploring): fired next update. */
  let loose: WorldModel["fx"] = [];
  /** Lens shake left (0..1), and a clock for the handheld wobble. */
  let shake = 0;
  let clock = 0;

  const mood = () => world?.mood;
  const pace = () => mood()?.pace ?? 1;
  const framing = () => (rm ? "normal" : mood()?.framing ?? "normal");

  const tokenAt = (name: string, eng: SceneEngine): V3 | null => {
    const p = eng.tokenPos(name);
    if (p) return p;
    const tp = world?.tokens.find((k) => k.name === name);
    return tp ? { x: tp.x, y: tp.y, z: tp.z } : null;
  };
  const tokensNow = (eng: SceneEngine) => (world?.tokens ?? []).map((k) => ({ name: k.name, ...(eng.tokenPos(k.name) ?? k) }));
  const ground = (x: number, z: number) => (world ? groundOf(world, x, z) : 0);
  /** How big a token stands (a dragon, a giant): shots aim higher and stand farther back. */
  const sizeOf = (name: string) => {
    const f = world?.tokens.find((k) => k.name === name)?.figure;
    const sc = f && Number.isFinite(f.scale) ? f.scale : 1;
    return { k: sc > 1.2 ? 0.6 + sc * 0.35 : 1, up: (sc > 1.2 ? sc * 0.8 : 1) * HEAD + (f?.floats ? 0.4 : 0) };
  };
  const headOf = (name: string, p: V3): V3 => ({ x: p.x, y: p.y + sizeOf(name).up, z: p.z });

  /** Safety net: pull a camera spot toward its subject until it's out of walls, and above the ground. */
  function clear(cam: V3, subject: XZ): V3 {
    const c = { ...cam };
    if (world) {
      for (let i = 0; i < 200 && camBlockedAt(world, c.x, c.z); i++) {
        const dx = subject.x - c.x, dz = subject.z - c.z;
        const d = Math.hypot(dx, dz);
        if (d < 0.3) break;
        const s = Math.min(0.2, d) / d;
        c.x += dx * s;
        c.z += dz * s;
      }
      c.y = Math.max(c.y, ground(c.x, c.z) + 0.5);
    }
    return c;
  }
  const poseAt = (cam: V3, target: V3, fov = FOV): CameraPose => ({ ...cam, ...aim(cam, target), fov });

  /**
   * An act's framing, styled by the mood: low and looking up (epic), a slow push toward the
   * subject (eerie, sad…), wider and higher (calm, joyful). The handheld wobble is added per frame.
   */
  function moodPose(cam: V3, target: V3, fov: number, u: number): CameraPose {
    const f = framing();
    let c = { ...cam };
    if (f === "low") {
      c.y = ground(c.x, c.z) + 0.5;
      fov += 4;
    } else if (f === "wide") {
      c = clear({ x: target.x + (c.x - target.x) * 1.3, y: c.y + 0.5, z: target.z + (c.z - target.z) * 1.3 }, target);
      fov += 8;
    } else if (f === "push") {
      const k = 0.28 * ease(u);
      c = { x: lerp(c.x, target.x, k), y: lerp(c.y, target.y, k * 0.5), z: lerp(c.z, target.z, k) };
      fov -= 6 * ease(u);
    }
    return poseAt(c, target, fov);
  }

  /** The party's first-person pose: home, or else where the camera was when the show began. */
  const homePose = (): CameraPose => home ?? last ?? { x: 0, y: EYE, z: 0, yaw: 0, pitch: 0, fov: FOV };
  const homeFwd = (): XZ => {
    const h = homePose();
    return { x: -Math.sin(h.yaw), z: -Math.cos(h.yaw) };
  };

  /**
   * A camera that orbits a moving anchor: the spot is chosen once (findSpot) when the shot first
   * frames, then kept as an offset from the anchor so it follows without jumping.
   */
  function orbit() {
    let off: XZ | null = null;
    return (anchor: XZ, q: () => Omit<SpotQuery, "around">, eng: SceneEngine, pull = 0): XZ => {
      if (!off) {
        const s = world ? findSpot(world, { around: anchor, ...q() }, tokensNow(eng)) : { x: anchor.x, z: anchor.z + 3 };
        off = { x: s.x - anchor.x, z: s.z - anchor.z };
      }
      const l = Math.hypot(off.x, off.z) || 1;
      const k = Math.max(1.2, l - pull) / l;
      const c = clear({ x: anchor.x + off.x * k, y: 0, z: anchor.z + off.z * k }, anchor);
      return { x: c.x, z: c.z };
    };
  }

  /** The effect an act implies, placed on its target (a shot, a spell) or on / in front of the actor. */
  function actEffects(a: Act, fam: ActFamily, beat: number): ShotFx[] {
    const kind = actFx(fam, a.verb);
    if (!kind) return [];
    const onTarget = AT_TARGET.has(fam) && !!a.at;
    return [{
      kind,
      time: beat + (FX_DELAY[fam] ?? 0.2),
      at: (eng) => {
        const A = tokenAt(a.who, eng);
        if (!A) return null;
        if (onTarget) return tokenAt(a.at!, eng);
        if (fam === "summon") {
          // In front of the summoner: toward the target, else toward the camera's home.
          const B = a.at ? tokenAt(a.at, eng) : null;
          const h = homePose();
          let dx = (B ? B.x : h.x) - A.x, dz = (B ? B.z : h.z) - A.z;
          const d = Math.hypot(dx, dz);
          if (d < 0.5) ({ x: dx, z: dz } = { x: 0, z: 1 });
          else {
            dx /= d;
            dz /= d;
          }
          const r = B ? Math.min(1.5, d / 2) : 1.4;
          return { x: A.x + dx * r, y: ground(A.x + dx * r, A.z + dz * r), z: A.z + dz * r };
        }
        return A;
      },
    }];
  }

  function actShot(a: Act): Shot {
    const fam = familyOf(a.verb);
    const cap = captionFor(a);
    const line = !!(a.line && a.line.trim());
    const dur = shotLength(cap, { line, family: fam, pace: pace() });
    const beat = dur * BEAT[fam];
    const hit = fam === "attack" || fam === "shoot" || fam === "explode" || fam === "shout" ? beat + (fam === "shoot" ? 0.12 : fam === "attack" ? 0.2 : 0.05) : undefined;
    const base = { kind: "act" as const, act: a, dur, caption: cap, beat, blend: rm ? 0 : 0.8, auto: true, fx: actEffects(a, fam, beat), hit };
    const near = [a.who, ...(a.at ? [a.at] : [])];
    const spot = orbit();
    const big = sizeOf(a.who).k;
    let shot = SHOT_OF[fam];
    if (shot === "two" && !a.at) shot = "single";
    switch (shot) {
      case "speak": {
        // The speaker, seen from the party's side, a slow push-in. A shout comes in closer.
        const loud = fam === "shout";
        return {
          ...base,
          frame: (u, eng) => {
            const S = tokenAt(a.who, eng);
            if (!S) return null;
            const h = homePose();
            const d = Math.hypot(h.x - S.x, h.z - S.z);
            const c = spot(S, () => {
              // The party itself speaks: from in front of them.
              if (d < 1.2) return { dir: homeFwd(), dist: 3.2 * big, look: [S], near };
              const ux = (h.x - S.x) / d, uz = (h.z - S.z) / d;
              const r = 0.22; // a little off the party's line: over the shoulder
              const dist = clamp(d * 0.8, 2.6, 3.4) * big * (loud ? 0.85 : 1);
              return { dir: { x: ux * Math.cos(r) - uz * Math.sin(r), z: ux * Math.sin(r) + uz * Math.cos(r) }, dist, look: [S], near };
            }, eng, rm ? 0 : (loud ? 0.8 : 0.5) * ease(u));
            const head = headOf(a.who, S);
            return moodPose({ x: c.x, y: ground(c.x, c.z) + 1.15 + (head.y - S.y - HEAD) * 0.7, z: c.z }, head, (d < 1.2 ? 55 : 50) - (rm ? 0 : (loud ? 9 : 6) * ease(u)), u);
          },
        };
      }
      case "two":
        // Both in frame, from the side nearer the party, looking at the middle; far apart: the one
        // who acts, from the side they face (a shot, a spell across a hall).
        return {
          ...base,
          frame: (u, eng) => {
            const A = tokenAt(a.who, eng);
            const B = a.at ? tokenAt(a.at, eng) : null;
            if (!A) return null;
            const T = B ?? A;
            let dx = T.x - A.x, dz = T.z - A.z;
            const d = Math.hypot(dx, dz);
            if (d < 1e-3) ({ x: dx, z: dz } = homeFwd());
            else {
              dx /= d;
              dz /= d;
            }
            const kk = Math.max(big, a.at ? sizeOf(a.at).k : 1);
            if (d > 6) {
              // (Behind them their sprite fills the lens and the target is a speck.)
              const c = spot(A, () => ({ dir: { x: dx * 0.9 - dz * 0.45, z: dz * 0.9 + dx * 0.45 }, dist: 3.2 * big, look: [A], near }), eng);
              return moodPose({ x: c.x, y: ground(c.x, c.z) + 1.3, z: c.z }, headOf(a.who, A), 55, u);
            }
            const up = Math.max(sizeOf(a.who).up, a.at ? sizeOf(a.at).up : HEAD) * 0.8;
            const mid = { x: (A.x + T.x) / 2, y: (A.y + T.y) / 2 + up, z: (A.z + T.z) / 2 };
            const c = spot(mid, () => {
              const h = homePose();
              const nx = -dz, nz = dx;
              const side = (h.x - mid.x) * nx + (h.z - mid.z) * nz >= 0 ? 1 : -1;
              return { dir: { x: nx * side - dx * 0.15, z: nz * side - dz * 0.15 }, dist: Math.max(3.6, d * 0.9 + 2.2) * kk, minDist: d / 2 + 1.8, look: [A, T], near };
            }, eng);
            return moodPose({ x: c.x, y: ground(c.x, c.z) + 1.5 + (kk - 1) * 1.2, z: c.z }, mid, d > 3 ? 70 : 60, u);
          },
        };
      case "single": {
        // One subject, from the party's side. Lying down (fall, die, sleep) is seen from higher up;
        // a celebration a little wider; a death slower and farther.
        const low = fam === "fall" || fam === "die" || fam === "sleep";
        const dist = (fam === "celebrate" ? 4 : fam === "die" ? 3.6 : 3.2) * big;
        return {
          ...base,
          frame: (u, eng) => {
            const V = tokenAt(a.who, eng);
            if (!V) return null;
            const h = homePose();
            const d = Math.hypot(h.x - V.x, h.z - V.z);
            const c = spot(V, () => ({ dir: d < 0.8 ? homeFwd() : { x: h.x - V.x, z: h.z - V.z }, dist, look: [V], near }), eng, rm ? 0 : (fam === "die" ? 0.7 : 0.4) * ease(u));
            const aimAt = low ? { x: V.x, y: V.y + 0.3, z: V.z } : headOf(a.who, V);
            return moodPose({ x: c.x, y: ground(c.x, c.z) + (low ? 1.6 + (fam === "die" ? 0.4 : 0) : 1.2 + (big - 1)), z: c.z }, aimAt, fam === "celebrate" ? 62 : 55, u);
          },
        };
      }
      case "trail":
        // Trail whoever goes, from behind the way they head (toward their target, else away from the party).
        return {
          ...base,
          frame: (u, eng) => {
            const V = tokenAt(a.who, eng);
            if (!V) return null;
            const h = homePose();
            const G = fam !== "flee" && a.at ? tokenAt(a.at, eng) : null;
            const c = spot(V, () => {
              let dx: number, dz: number;
              if (G) {
                dx = G.x - V.x;
                dz = G.z - V.z;
              } else {
                const F = fam === "flee" && a.at ? tokenAt(a.at, eng) : null;
                dx = V.x - (F ?? h).x;
                dz = V.z - (F ?? h).z;
              }
              const d = Math.hypot(dx, dz);
              const away = d > 0.5 ? { x: dx / d, z: dz / d } : homeFwd();
              return { dir: { x: -away.x, z: -away.z }, dist: 3 * big, look: [V], near };
            }, eng);
            return moodPose({ x: c.x, y: ground(c.x, c.z) + (fam === "sneak" ? 0.9 : 1.6), z: c.z }, headOf(a.who, V), fam === "sneak" ? 58 : 65, u);
          },
        };
      case "wide": {
        // Something big happens: stand well back so it all fits.
        const dist = (fam === "explode" ? 6.5 : 5.2) * big;
        return {
          ...base,
          frame: (u, eng) => {
            const V = tokenAt(a.who, eng);
            if (!V) return null;
            const h = homePose();
            const d = Math.hypot(h.x - V.x, h.z - V.z);
            const c = spot(V, () => ({ dir: d < 0.8 ? homeFwd() : { x: h.x - V.x, z: h.z - V.z }, dist, minDist: 3, look: [V], near, minLook: 3 }), eng, rm ? 0 : 0.6 * ease(u));
            return moodPose({ x: c.x, y: ground(c.x, c.z) + 2.1 + (big - 1), z: c.z }, { x: V.x, y: V.y + sizeOf(a.who).up * 0.8, z: V.z }, 62, u);
          },
        };
      }
      default:
        // use / open: from the party's eyes, look at who does it (or, at the party, from in front).
        return {
          ...base,
          frame: (u, eng) => {
            const W = tokenAt(a.who, eng);
            if (!W) return null;
            const h = homePose();
            if (Math.hypot(W.x - h.x, W.z - h.z) < 1) {
              const c = spot(W, () => ({ dir: homeFwd(), dist: 3.2, look: [W], near }), eng);
              return moodPose({ x: c.x, y: ground(c.x, c.z) + 1.3, z: c.z }, headOf(a.who, W), 55, u);
            }
            return poseAt(h, headOf(a.who, W), FOV - (rm ? 0 : 14 * ease(u)));
          },
        };
    }
  }

  /** A quick shot that frames a reply's effects (an explosion, a lightning strike) and sets them off. */
  function fxShot(list: WorldModel["fx"]): Shot {
    const c = { x: 0, y: 0, z: 0 };
    for (const f of list) {
      c.x += f.x / list.length;
      c.y += f.y / list.length;
      c.z += f.z / list.length;
    }
    const spread = Math.max(0, ...list.map((f) => Math.hypot(f.x - c.x, f.z - c.z)));
    const big = list.some((f) => BIG_FX.has(f.kind));
    const spot = orbit();
    return {
      kind: "fx",
      dur: Math.max(1.4, (big ? 2.3 : 1.7) / pace()) + list.length * 0.1,
      caption: "",
      blend: rm ? 0 : 0.5,
      auto: true,
      fx: list.map((f, i) => ({ kind: f.kind, time: 0.35 + i * 0.12, at: () => ({ x: f.x, y: f.y, z: f.z }) })),
      hit: big ? 0.4 : undefined,
      frame: (u, eng) => {
        const h = homePose();
        const d = Math.hypot(h.x - c.x, h.z - c.z);
        const p = spot(c, () => ({ dir: d < 0.8 ? homeFwd() : { x: h.x - c.x, z: h.z - c.z }, dist: clamp(5 + spread, 5, 11), minDist: 3.5, look: [c], minLook: 3 }), eng, rm ? 0 : 0.5 * ease(u));
        return poseAt({ x: p.x, y: ground(p.x, p.z) + (big ? 2.8 : 2.2), z: p.z }, { x: c.x, y: c.y + 0.8, z: c.z }, 64);
      },
    };
  }

  /** Back to the party's eyes, turned toward where the action was (the last act's subject not at the party). */
  function homeShot(acts: Act[], dur = 1.4, lookAt?: V3): Shot {
    const names: string[] = [];
    for (const a of [...acts].reverse()) names.push(...(a.at ? [a.at, a.who] : [a.who]));
    return {
      kind: "home",
      dur,
      caption: "",
      blend: rm ? 0 : dur,
      auto: true,
      frame: (_u, eng) => {
        const h = copy(homePose());
        const pts = [...names.map((n) => tokenAt(n, eng)), lookAt ?? null];
        for (const p of pts) {
          if (p && Math.hypot(p.x - h.x, p.z - h.z) > 1.5) {
            const a = aim(h, { x: p.x, y: p.y + HEAD, z: p.z });
            h.yaw = a.yaw;
            h.pitch = clamp(a.pitch, -0.2, 0.2);
            break;
          }
        }
        return h;
      },
    };
  }

  /**
   * The opening glide onto a new area, from a spot that shows what kind of place it is: low and
   * looking up when towers stand near, high and wide over a town or city, from above into a room,
   * sinking down through the water undersea, swinging in from the side in space.
   */
  function establish(spawn: CameraPose, first: boolean): Shot[] {
    const fx = -Math.sin(spawn.yaw), fz = -Math.cos(spawn.yaw);
    const n = world?.size ?? 64;
    let back = 7, up = 7.5, fov = 65, side = 0;
    let look: V3 = { x: spawn.x + fx * 3, y: spawn.y - 0.6, z: spawn.z + fz * 3 };
    const near = (r: number) => (world?.props ?? []).filter((p) => Math.hypot(p.x - spawn.x, p.z - spawn.z) < r);
    const towers = near(16).filter((p) => p.kind === "tower" || (p.kind === "building" && p.h > 4.5));
    const houses = near(22).filter((p) => p.kind === "building" || p.kind === "tower").length;
    const st = world?.style;
    if (world?.indoor) {
      back = 4;
      up = 5.5;
    } else if (towers.length) {
      // Low, looking up at the tallest one near.
      const top = towers.reduce((a, b) => (b.y + b.h > a.y + a.h ? b : a));
      back = 6;
      up = 0.7;
      fov = 72;
      look = { x: top.x, y: top.y + top.h * 0.75, z: top.z };
    } else if (houses >= 6 && st && ["modern", "cyberpunk", "western", "eastern", "steampunk", "fantasy", "desert", "postapoc"].includes(st.id)) {
      back = 13;
      up = 12;
      fov = 72;
    } else if (st?.underwater) {
      back = 3.5;
      up = 9;
    } else if (st?.id === "space") {
      back = 8;
      up = 3.5;
      side = 0.9;
      fov = 70;
    }
    const bx = fx * Math.cos(side) - fz * Math.sin(side), bz = fz * Math.cos(side) + fx * Math.sin(side);
    let sx = clamp(spawn.x - bx * back, 0.5, n - 0.5), sz = clamp(spawn.z - bz * back, 0.5, n - 0.5);
    if (up < 3) {
      // Down at street level the start must be somewhere the camera may stand.
      const c = clear({ x: sx, y: 0, z: sz }, spawn);
      sx = c.x;
      sz = c.z;
    }
    const high: V3 = { x: sx, y: ground(sx, sz) + up, z: sz };
    const startPose = poseAt(high, look, fov);
    // Fade to black while the camera holds still (the view keeps the old world up meanwhile).
    const black: Shot = {
      kind: "black",
      dur: first ? 0.15 : 0.45,
      caption: "",
      blend: 0,
      fade: (u) => (first ? 1 : u),
      frame: () => copy(black.from ?? homePose()),
    };
    const flyDur = rm ? 0.6 : 3 / Math.max(0.8, Math.min(1.2, pace()));
    const fly: Shot = {
      kind: "establish",
      dur: flyDur,
      caption: "",
      blend: 0,
      fade: (u) => {
        const s = u * flyDur;
        return s < 0.12 ? 1 : Math.max(0, 1 - (s - 0.12) / 0.6);
      },
      frame: (u) => (rm ? copy(spawn) : blendPose(startPose, spawn, ease(u))),
    };
    return [black, fly];
  }

  function lookShot(target: V3, glideTo: CameraPose | null): Shot {
    return {
      kind: "look",
      dur: 1.5,
      caption: "",
      blend: rm ? 0 : 1.5,
      frame: () => {
        const h = glideTo ?? homePose();
        const a = aim(h, { x: target.x, y: target.y + HEAD, z: target.z });
        return { ...h, yaw: a.yaw, pitch: clamp(a.pitch, -0.35, 0.35) };
      },
    };
  }

  /** The heroes' centre in a world, or null. */
  function party(w: WorldModel) {
    const hs = w.tokens.filter((k) => k.kind === "hero");
    if (!hs.length) return null;
    const x = hs.reduce((s, k) => s + k.x, 0) / hs.length, z = hs.reduce((s, k) => s + k.z, 0) / hs.length;
    return { x, z };
  }

  function start(s: Shot, pose: CameraPose, eng: SceneEngine) {
    cur = s;
    t = 0;
    s.from = copy(pose);
    caption = s.caption;
    if (s.auto && !rm) {
      // Same place: glide over (longer for a longer move). Far away: a quick cut through black.
      const f = s.frame(0, eng);
      const jump = f ? Math.hypot(f.x - pose.x, f.y - pose.y, f.z - pose.z) : 0;
      if (jump > CUT_DIST) {
        s.blend = 0;
        s.dip = DIP;
        s.dur += DIP;
      } else if (s.kind === "act" || s.kind === "fx") s.blend = clamp(0.55 + jump * 0.08, 0.6, 1.1);
    }
  }

  const isIntro = (s: Shot) => s.kind === "black" || s.kind === "establish";
  /** Queue the shots for some acts, with this reply's effects: a big one gets its own shot first. */
  const play = (acts: Act[], fx: WorldModel["fx"] = []) => {
    const shots = acts.map(actShot);
    const big = fx.some((f) => BIG_FX.has(f.kind));
    if (fx.length && (big || !shots.length)) shots.unshift(fxShot(fx));
    else if (fx.length) shots[0].fx = [...(shots[0].fx ?? []), ...fx.map((f, i) => ({ kind: f.kind, time: 0.3 + i * 0.1, at: () => ({ x: f.x, y: f.y, z: f.z }) }))];
    if (!shots.length) return;
    const c = fx.length ? { x: fx[0].x, y: fx[0].y, z: fx[0].z } : undefined;
    queue.push(...shots, homeShot(acts, 1.4, c));
  };

  /** Fire a shot's effects (and its impact shake) that are due. */
  function fire(s: Shot, tt: number, eng: SceneEngine, pose: CameraPose) {
    if (s.act && !s.fired && tt >= (s.beat ?? 0)) {
      s.fired = true;
      eng.animate(s.act);
      const family = familyOf(s.act.verb);
      const implied = actFx(family, s.act.verb);
      // A spell or explosion with the same sound lands just once, at the effect's position.
      if (opts.audio && (!implied || effectSound[implied] !== actSound[family])) {
        const actor = tokenAt(s.act.who, eng);
        if (actor) opts.audio.play(actSound[family], actor, pose);
      }
    }
    for (const f of s.fx ?? []) {
      if (f.done || tt < f.time) continue;
      f.done = true;
      const p = f.at(eng);
      if (!p) continue;
      eng.effect(f.kind, p.x, p.y, p.z);
      opts.audio?.play(effectSound[f.kind], p, pose);
      if (BIG_FX.has(f.kind)) shake = Math.max(shake, 0.35 + (mood()?.shake ?? 0.3) * 0.65);
    }
    if (s.hit !== undefined && !s.hitDone && tt >= s.hit) {
      s.hitDone = true;
      shake = Math.max(shake, (mood()?.shake ?? 0.3) * 0.5);
    }
  }

  const api: SceneDirector = {
    onUpdate(prev, next, acts, o = {}) {
      const fresh = o.fresh ?? true;
      const first = !world;
      const newArea = !prev || prev.name !== next.name || first;
      world = next;
      opts.audio?.setAmbience(next.weather, next.mood.id);
      const fx = fresh ? (next.fx ?? []).filter((f) => f && Number.isFinite(f.x) && Number.isFinite(f.z)) : [];
      const names = new Set(next.tokens.map((k) => k.name));
      const good = (acts ?? []).filter((a) => a && names.has(a.who) && (!a.at || names.has(a.at)));
      if (newArea) {
        queue = [];
        cur = null;
        caption = "";
        waiting = [];
        loose = [];
        home = copy(next.spawn);
        pendingHome = null;
        queue.push(...establish(next.spawn, first || !prev));
        play(good, fx);
        return;
      }
      if (fresh) {
        // A new reply: the last one's shots are stale. Drop them (keeping an area's fade-in);
        // the new first shot blends from wherever the camera is now.
        if (cur && !isIntro(cur)) {
          cur = null;
          caption = "";
        }
        queue = queue.filter(isIntro);
        waiting = [];
        loose = [];
      }
      // Same area. Did the party move? Then the show ends where they now stand.
      const before = party(prev!), after = party(next);
      let moved: CameraPose | null = null;
      if (before && after && Math.hypot(after.x - before.x, after.z - before.z) > 1) {
        const y = ground(after.x, after.z) + EYE;
        const a = aim({ x: before.x, y, z: before.z }, { x: after.x, y, z: after.z });
        moved = { x: after.x, y, z: after.z, yaw: a.yaw, pitch: 0, fov: FOV };
      }
      const showing = !!cur || queue.length > 0;
      const exploring = !showing && idle < IDLE_AUTOPLAY;
      if (good.length) {
        if (moved) pendingHome = moved;
        if (exploring) {
          // The player is exploring: don't yank the camera. Offer the shots instead (the
          // effects still go off where they are: they only happen once).
          waiting = good;
          waitAuto = true;
          loose = fx;
          return;
        }
        play(good, fx);
        return;
      }
      if (fx.length) {
        if (moved) pendingHome = moved;
        if (exploring) loose = fx;
        else play([], fx);
        return;
      }
      // No acts: a gentle look toward what changed (or a glide to where the party went).
      const old = new Map(prev!.tokens.map((k) => [k.name, k]));
      let best: { p: V3; d: number } | null = null;
      for (const k of next.tokens) {
        if (k.kind === "hero") continue;
        const o2 = old.get(k.name);
        const d = o2 ? Math.hypot(k.x - o2.x, k.z - o2.z) : 99;
        if (d > 0.5 && (!best || d > best.d)) best = { p: { x: k.x, y: k.y, z: k.z }, d };
      }
      if (exploring) {
        // Exploring: leave the camera alone.
        if (moved) pendingHome = moved;
        return;
      }
      if (moved) {
        pendingHome = moved;
        queue = queue.filter((s) => s.kind !== "home" && s.kind !== "look");
        queue.push({ ...homeShot([], 1.5), auto: false });
        if (best) queue.push(lookShot(best.p, moved));
      } else if (best && !cur && !queue.length) {
        queue.push(lookShot(best.p, null));
      }
    },

    update(pose, dt, engine, idleFor = Infinity) {
      idle = idleFor;
      clock += dt;
      if (loose.length) {
        for (const f of loose) {
          engine.effect(f.kind, f.x, f.y, f.z);
          opts.audio?.play(effectSound[f.kind], f, pose);
        }
        loose = [];
      }
      if (!cur && !queue.length && waiting.length && waitAuto && idle >= IDLE_AUTOPLAY) api.watch();
      if (!cur) {
        const s = queue.shift();
        if (!s) {
          fade = 0;
          caption = "";
          shake = 0;
          last = copy(pose);
          return false;
        }
        // A show begins: remember where the player stood (unless it ends somewhere set already).
        if (!home) home = copy(pose);
        if (pendingHome) {
          home = pendingHome;
          pendingHome = null;
        }
        start(s, pose, engine);
      }
      t += dt;
      let s = cur!;
      while (t >= s.dur) {
        const over = t - s.dur;
        // Whatever this shot still owed goes off now (a long frame must not swallow an explosion).
        fire(s, Infinity, engine, pose);
        if (s.kind === "home" || s.kind === "look" || s.kind === "establish") {
          // Land exactly on the final framing before moving on.
          const f = s.frame(1, engine);
          if (f && s.posOnly) Object.assign(pose, { x: f.x, y: f.y, z: f.z, fov: f.fov });
          else if (f) Object.assign(pose, f);
        }
        const nx = queue.shift();
        if (!nx) {
          cur = null;
          caption = "";
          fade = 0;
          shake = 0;
          last = copy(pose);
          home = null;
          return true;
        }
        start(nx, pose, engine);
        t = over;
        s = nx;
      }
      const dip = s.dip ?? 0;
      const tt = Math.max(0, t - dip);
      const u = clamp(tt / (s.dur - dip), 0, 1);
      fire(s, tt, engine, pose);
      if (dip && t < dip / 2) {
        // Dip: hold the old picture while it goes dark.
        Object.assign(pose, s.from);
        fade = t / (dip / 2);
        return true;
      }
      const f = s.frame(u, engine);
      if (!f) {
        // The subject vanished: skip to the next shot next frame.
        t = s.dur;
        return true;
      }
      if (s.posOnly) {
        pose.x = f.x;
        pose.y = f.y;
        pose.z = f.z;
        pose.fov = f.fov;
      } else {
        const k = s.blend > 0 ? ease(Math.min(1, t / s.blend)) : 1;
        Object.assign(pose, s.from && k < 1 ? blendPose(s.from, f, k) : f);
        if (!rm && (s.kind === "act" || s.kind === "fx")) {
          // A handheld camera breathes; an impact jolts it.
          const hand = framing() === "handheld" ? 1 : 0;
          const j = hand * 0.012 + shake * 0.03;
          if (j > 0) {
            pose.yaw += j * (Math.sin(clock * 7.3) + 0.6 * Math.sin(clock * 17.9 + 1.3) + shake * Math.sin(clock * 41));
            pose.pitch += j * 0.8 * (Math.sin(clock * 5.1 + 0.7) + 0.5 * Math.sin(clock * 13.7) + shake * Math.sin(clock * 37 + 2));
          }
        }
      }
      shake = Math.max(0, shake - dt * 1.6);
      if (dip && t < dip) fade = 1 - (t - dip / 2) / (dip / 2);
      else fade = s.fade ? clamp(s.fade(u), 0, 1) : 0;
      return true;
    },

    yield() {
      if (!cur && !queue.length) return;
      if ((cur?.posOnly && !queue.length) || (!cur && queue.length === 1 && queue[0].posOnly)) return;
      // What was still to come can be watched later from the button (never on its own).
      const left = [...(cur?.kind === "act" && cur.act ? [cur.act] : []), ...queue.filter((s) => s.kind === "act" && s.act).map((s) => s.act!)];
      if (left.length) {
        waiting = left;
        waitAuto = false;
      }
      // Effects that hadn't gone off yet still happen (they're part of the story), just unframed.
      for (const s of [...(cur ? [cur] : []), ...queue]) {
        if (s.kind !== "fx") continue;
        for (const f of s.fx ?? []) {
          if (f.done) continue;
          f.done = true;
          const p = f.at({ tokenPos: () => null } as unknown as SceneEngine);
          if (p) loose.push({ kind: f.kind, x: p.x, y: p.y, z: p.z });
        }
      }
      queue = [];
      caption = "";
      fade = 0;
      shake = 0;
      if (pendingHome) {
        home = pendingHome;
        pendingHome = null;
      }
      const target = copy(homePose());
      // A quick blend of position back to the party; where you look is yours straight away.
      const blendBack: Shot = {
        kind: "home",
        dur: rm ? 0.01 : 0.3,
        caption: "",
        blend: 0,
        posOnly: true,
        frame: (u) => {
          const from = blendBack.from!;
          const k = ease(u);
          return { ...from, x: lerp(from.x, target.x, k), y: lerp(from.y, target.y, k), z: lerp(from.z, target.z, k), fov: lerp(from.fov, target.fov, k) };
        },
      };
      cur = null;
      queue = [blendBack];
    },

    watch() {
      if (!waiting.length) return;
      const acts = waiting;
      waiting = [];
      // Replay from where the player stands now (the show returns them here).
      if (!cur && !queue.length) home = null;
      else if (cur?.posOnly) {
        cur = null;
        queue = [];
        home = null;
      }
      play(acts);
    },

    get caption() {
      return caption;
    },
    get fade() {
      return fade;
    },
    get playing() {
      return !!cur || queue.length > 0;
    },
    get holding() {
      return cur?.kind === "black" || (!cur && queue[0]?.kind === "black");
    },
    get queued() {
      return queue.length;
    },
    get waiting() {
      return cur || queue.length ? 0 : waiting.length;
    },
  };
  return api;
}
