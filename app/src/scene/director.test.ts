import { describe, expect, it } from "vitest";
import { aim, captionFor, createDirector, findSpot, IDLE_AUTOPLAY, lineOfSight, SHOT_MAX, SHOT_MIN, TOKEN_GAP, WALL_GAP, wallDistance } from "./director";
import { figureFor, moodFor, styleFor } from "./lexicon";
import type { Act, CameraPose, FxKind, SceneEngine, TokenKind, WorldModel } from "./types";

const N = 16;

function world(name: string, tokens: [string, TokenKind, number, number][], solid: [number, number][] = []): WorldModel {
  const s = new Uint8Array(N * N);
  for (const [x, z] of solid) s[z * N + x] = 1;
  const walkable = new Uint8Array(N * N).map((_, i) => (s[i] ? 0 : 1));
  const hero = tokens.find((t) => t[1] === "hero");
  return {
    size: N,
    name,
    heights: new Float32Array((N + 1) * (N + 1)),
    ground: Array(N * N).fill("grass"),
    walkable,
    solid: s,
    props: [],
    water: [],
    tokens: tokens.map(([n, kind, x, z]) => ({ name: n, kind, x: x + 0.5, z: z + 0.5, y: 0, figure: figureFor(kind, n) })),
    labels: [],
    indoor: false,
    time: "day",
    weather: "clear",
    style: styleFor(""),
    mood: moodFor(""),
    fx: [],
    spawn: { x: (hero?.[2] ?? 8) + 0.5, y: 1, z: (hero?.[3] ?? 8) + 0.5, yaw: 0, pitch: 0, fov: 70 },
  };
}

function fakeEngine(w: () => WorldModel) {
  const animated: Act[] = [];
  const effects: { kind: FxKind; x: number; y: number; z: number; at: number }[] = [];
  let clock = 0;
  const moved = new Map<string, { x: number; y: number; z: number }>();
  const eng: SceneEngine = {
    setWorld() {},
    setCamera() {},
    animate: (a) => void animated.push(a),
    effect: (kind, x, y, z) => void effects.push({ kind, x, y, z, at: clock }),
    pick: () => null,
    tokenPos: (name) => moved.get(name) ?? (w().tokens.find((t) => t.name === name) ? { ...w().tokens.find((t) => t.name === name)! } : null),
    resize() {},
    frame(dt) {
      clock += dt;
    },
    setQuality() {},
    stats: () => ({ fps: 60, scale: 1, tier: "high", drawCalls: 0, triangles: 0, backend: "canvas" }),
    dispose() {},
  };
  return { eng, animated, moved, effects, tick: (dt: number) => (clock += dt) };
}

const pose = (): CameraPose => ({ x: 8.5, y: 1, z: 8.5, yaw: 0, pitch: 0, fov: 70 });

/** Run the director until it stops, recording the caption and fade each frame. */
function run(d: ReturnType<typeof createDirector>, p: CameraPose, eng: SceneEngine, max = 30, dt = 1 / 30) {
  const caps: string[] = [];
  const fades: number[] = [];
  const poses: CameraPose[] = [];
  for (let t = 0; t < max; t += dt) {
    const moved = d.update(p, dt, eng);
    if (d.caption && caps[caps.length - 1] !== d.caption) caps.push(d.caption);
    fades.push(d.fade);
    poses.push({ ...p });
    if (!moved && !d.playing) break;
  }
  return { caps, fades, poses };
}

const BASE: [string, TokenKind, number, number][] = [
  ["Mira", "hero", 8, 8],
  ["Old Tom", "npc", 8, 4],
  ["Wolf", "enemy", 11, 5],
];

describe("director", () => {
  it("fades and flies in on the first world, ending at the spawn pose", () => {
    const w = world("Village", BASE);
    const { eng } = fakeEngine(() => w);
    const d = createDirector();
    d.onUpdate(null, w, []);
    expect(d.playing).toBe(true);
    const p = { ...pose(), x: 1, z: 1 };
    const { fades, poses } = run(d, p, eng);
    expect(fades[0]).toBe(1);
    expect(Math.max(...fades)).toBe(1);
    expect(fades[fades.length - 1]).toBe(0);
    // Starts high above the party, ends at eye height on the spawn.
    expect(Math.max(...poses.map((q) => q.y))).toBeGreaterThan(5);
    expect(p.x).toBeCloseTo(w.spawn.x, 5);
    expect(p.z).toBeCloseTo(w.spawn.z, 5);
    expect(p.y).toBeCloseTo(w.spawn.y, 5);
    expect(d.playing).toBe(false);
  });

  it("fades out then in (0 -> 1 -> 0, about 1.2 s) when the area changes, holding the old world while dark", () => {
    const a = world("Village", BASE);
    const b = world("Crypt", BASE);
    let cur = a;
    const { eng } = fakeEngine(() => cur);
    const d = createDirector();
    const p = pose();
    d.onUpdate(null, a, []);
    run(d, p, eng);
    cur = b;
    d.onUpdate(a, b, []);
    expect(d.holding).toBe(true);
    const dt = 1 / 60;
    const fades: number[] = [];
    let blackAt = -1;
    for (let i = 0; i < 400; i++) {
      d.update(p, dt, eng);
      fades.push(d.fade);
      if (blackAt < 0 && d.fade >= 0.999) blackAt = i * dt;
    }
    expect(fades[0]).toBeLessThan(0.2);
    expect(blackAt).toBeGreaterThan(0.3);
    const clearAt = fades.findIndex((f, i) => i * dt > blackAt && f === 0) * dt;
    expect(clearAt).toBeGreaterThan(0.9);
    expect(clearAt).toBeLessThan(1.5);
    expect(d.holding).toBe(false);
  });

  it("plays one shot per act in order with plain captions, animates each, then glides home", () => {
    const w = world("Village", BASE);
    const { eng, animated } = fakeEngine(() => w);
    const d = createDirector();
    const p = pose();
    d.onUpdate(null, w, []);
    run(d, p, eng);
    const home = { ...p };
    const acts: Act[] = [
      { verb: "talk", who: "Old Tom" },
      { verb: "attack", who: "Mira", at: "Wolf" },
      { verb: "hurt", who: "Wolf" },
    ];
    d.onUpdate(w, w, acts);
    expect(d.playing).toBe(true);
    const { caps } = run(d, p, eng);
    expect(caps).toEqual(["Old Tom talks", "Mira attacks Wolf", "Wolf is hurt"]);
    expect(animated.map((a) => a.verb)).toEqual(["talk", "attack", "hurt"]);
    expect(d.playing).toBe(false);
    expect(d.caption).toBe("");
    expect(p.x).toBeCloseTo(home.x, 5);
    expect(p.z).toBeCloseTo(home.z, 5);
    // ...facing where the action was: the Wolf, north-east of the party.
    expect(p.yaw).toBeCloseTo(-Math.PI / 4, 5);
  });

  it("frames an attack from the side, looking at the midpoint of both fighters", () => {
    const w = world("Field", [["Mira", "hero", 8, 8], ["Wolf", "enemy", 8, 4]]);
    const { eng } = fakeEngine(() => w);
    const d = createDirector({ reducedMotion: true });
    const p = pose();
    d.onUpdate(null, w, []);
    run(d, p, eng);
    d.onUpdate(w, w, [{ verb: "attack", who: "Mira", at: "Wolf" }]);
    for (let i = 0; i < 30; i++) d.update(p, 1 / 30, eng);
    expect(d.caption).toBe("Mira attacks Wolf");
    // Fighters lie along Z at x = 8.5: the camera stands off to one side in X.
    expect(Math.abs(p.x - 8.5)).toBeGreaterThan(2);
    const want = aim(p, { x: 8.5, y: p.y, z: 6.5 });
    expect(Math.abs(Math.atan2(Math.sin(p.yaw - want.yaw), Math.cos(p.yaw - want.yaw)))).toBeLessThan(0.15);
  });

  it("skips acts that name unknown tokens", () => {
    const w = world("Village", BASE);
    const { eng, animated } = fakeEngine(() => w);
    const d = createDirector();
    const p = pose();
    d.onUpdate(null, w, []);
    run(d, p, eng);
    d.onUpdate(w, w, [
      { verb: "talk", who: "Nobody" },
      { verb: "attack", who: "Mira", at: "Ghost" },
      { verb: "fall", who: "Wolf" },
    ]);
    const { caps } = run(d, p, eng);
    expect(caps).toEqual(["Wolf falls"]);
    expect(animated).toHaveLength(1);
  });

  it("yield() ends the current shot within ~0.3 s and clears the queue", () => {
    const w = world("Village", BASE);
    const { eng, animated } = fakeEngine(() => w);
    const d = createDirector();
    const p = pose();
    d.onUpdate(null, w, []);
    run(d, p, eng);
    const home = { ...p };
    d.onUpdate(w, w, [
      { verb: "talk", who: "Old Tom" },
      { verb: "attack", who: "Mira", at: "Wolf" },
      { verb: "flee", who: "Wolf" },
    ]);
    for (let i = 0; i < 20; i++) d.update(p, 1 / 30, eng);
    expect(d.caption).toBe("Old Tom talks");
    d.yield();
    expect(d.caption).toBe("");
    // The player now looks somewhere of their own; the blend must not take that away.
    p.yaw = 1.0;
    let t = 0;
    while (d.playing && t < 1) {
      d.update(p, 1 / 60, eng);
      t += 1 / 60;
    }
    expect(t).toBeLessThanOrEqual(0.35);
    expect(d.playing).toBe(false);
    expect(p.x).toBeCloseTo(home.x, 5);
    expect(p.z).toBeCloseTo(home.z, 5);
    expect(p.yaw).toBe(1.0);
    expect(animated.map((a) => a.verb)).toEqual(["talk"]);
    // Nothing left to play.
    expect(d.update(p, 1 / 60, eng)).toBe(false);
  });

  it("yield during a new area's fade drops the black at once and settles on the spawn", () => {
    const a = world("Village", BASE);
    const b = world("Crypt", [["Mira", "hero", 3, 3]]);
    let cur = a;
    const { eng } = fakeEngine(() => cur);
    const d = createDirector();
    const p = pose();
    d.onUpdate(null, a, []);
    run(d, p, eng);
    cur = b;
    d.onUpdate(a, b, []);
    d.update(p, 0.2, eng);
    expect(d.fade).toBeGreaterThan(0);
    d.yield();
    expect(d.fade).toBe(0);
    expect(d.holding).toBe(false);
    run(d, p, eng);
    expect(p.x).toBeCloseTo(b.spawn.x, 5);
    expect(p.z).toBeCloseTo(b.spawn.z, 5);
  });

  it("with no acts in the same area, turns gently toward a token that moved", () => {
    const a = world("Village", BASE);
    const b = world("Village", [["Mira", "hero", 8, 8], ["Old Tom", "npc", 8, 4], ["Wolf", "enemy", 2, 8]]);
    let cur = a;
    const { eng } = fakeEngine(() => cur);
    const d = createDirector();
    const p = pose();
    d.onUpdate(null, a, []);
    run(d, p, eng);
    cur = b;
    d.onUpdate(a, b, []);
    expect(d.playing).toBe(true);
    let t = 0;
    while (d.playing && t < 3) {
      d.update(p, 1 / 60, eng);
      t += 1 / 60;
    }
    expect(t).toBeGreaterThan(1.4);
    expect(t).toBeLessThan(1.7);
    // Wolf is due west (-X): yaw +90°.
    expect(p.yaw).toBeCloseTo(Math.PI / 2, 2);
    expect(p.x).toBeCloseTo(8.5, 5);
  });

  it("keeps the camera out of walls by pulling it toward the subject", () => {
    // Walls fill every tile west of x = 8 except the subject's: the side shot must slide in.
    const walls: [number, number][] = [];
    for (let z = 0; z < N; z++) for (let x = 0; x < 8; x++) walls.push([x, z]);
    for (let z = 0; z < N; z++) for (let x = 10; x < N; x++) walls.push([x, z]);
    const w = world("Hall", [["Mira", "hero", 8, 10], ["Wolf", "enemy", 8, 4]], walls);
    const { eng } = fakeEngine(() => w);
    const d = createDirector({ reducedMotion: true });
    const p = pose();
    d.onUpdate(null, w, []);
    run(d, p, eng);
    d.onUpdate(w, w, [{ verb: "attack", who: "Mira", at: "Wolf" }]);
    for (let i = 0; i < 40; i++) {
      d.update(p, 1 / 30, eng);
      expect(w.solid[Math.floor(p.z) * N + Math.floor(p.x)]).toBe(0);
    }
  });

  it("writes plain captions for every verb", () => {
    expect(captionFor({ verb: "attack", who: "Mira", at: "the Wolf" })).toBe("Mira attacks the Wolf");
    expect(captionFor({ verb: "talk", who: "Old Tom" })).toBe("Old Tom talks");
    expect(captionFor({ verb: "cast", who: "Mira" })).toBe("Mira casts a spell");
    expect(captionFor({ verb: "flee", who: "Wolf" })).toBe("Wolf flees");
    expect(captionFor({ verb: "open", who: "Mira", at: "Chest" })).toBe("Mira opens Chest");
  });

  it("cuts instead of flying when motion is reduced", () => {
    const w = world("Village", BASE);
    const { eng } = fakeEngine(() => w);
    const d = createDirector({ reducedMotion: true });
    d.onUpdate(null, w, []);
    const p = { ...pose(), x: 1, z: 1 };
    const { poses } = run(d, p, eng);
    expect(Math.max(...poses.map((q) => q.y))).toBeLessThan(1.5);
  });
});

describe("director: a new reply replaces the old one", () => {
  it("drops the previous reply's shots at once: no stale captions, no stale animations", () => {
    const w = world("Village", [["Mira", "hero", 8, 8], ["Ilsa", "hero", 9, 9], ["Old Tom", "npc", 8, 4], ["Wolf", "enemy", 11, 5]]);
    const { eng, animated } = fakeEngine(() => w);
    const d = createDirector();
    const p = pose();
    d.onUpdate(null, w, []);
    run(d, p, eng);
    d.onUpdate(w, w, [
      { verb: "cast", who: "Ilsa", at: "Wolf" },
      { verb: "flee", who: "Ilsa" },
      { verb: "talk", who: "Old Tom" },
    ]);
    for (let i = 0; i < 30; i++) d.update(p, 1 / 30, eng);
    expect(d.caption).toBe("Ilsa casts a spell at Wolf");
    const before = { ...p };
    animated.length = 0;
    d.onUpdate(w, w, [{ verb: "attack", who: "Wolf", at: "Mira" }]);
    // The old caption is gone straight away...
    expect(d.caption).toBe("");
    const caps: string[] = [];
    let maxStep = 0;
    let q = { ...p };
    for (let i = 0; i < 600 && (d.playing || i === 0); i++) {
      d.update(p, 1 / 60, eng);
      if (d.caption && caps[caps.length - 1] !== d.caption) caps.push(d.caption);
      maxStep = Math.max(maxStep, Math.hypot(p.x - q.x, p.z - q.z));
      q = { ...p };
    }
    // ...only the new reply plays, and the camera eases over from where it was (no snap).
    expect(caps).toEqual(["Wolf attacks Mira"]);
    expect(animated.map((a) => a.verb)).toEqual(["attack"]);
    expect(maxStep).toBeLessThan(0.4);
    expect(Math.hypot(before.x - 8.5, before.z - 8.5)).toBeGreaterThan(0.5);
  });

  it("a re-send of the same reply (fresh: false) leaves the show alone", () => {
    const w = world("Village", BASE);
    const { eng } = fakeEngine(() => w);
    const d = createDirector();
    const p = pose();
    d.onUpdate(null, w, []);
    run(d, p, eng);
    d.onUpdate(w, w, [{ verb: "talk", who: "Old Tom" }, { verb: "fall", who: "Wolf" }]);
    for (let i = 0; i < 20; i++) d.update(p, 1 / 30, eng);
    d.onUpdate(w, w, [], { fresh: false });
    expect(d.caption).toBe("Old Tom talks");
    expect(run(d, p, eng).caps).toEqual(["Old Tom talks", "Wolf falls"]);
  });
});

describe("director: pacing", () => {
  it("holds each shot long enough to read (2.2-3.2 s by caption length) and never snaps the camera", () => {
    const w = world("Village", BASE);
    const { eng } = fakeEngine(() => w);
    const d = createDirector();
    const p = pose();
    d.onUpdate(null, w, []);
    run(d, p, eng);
    d.onUpdate(w, w, [
      { verb: "fall", who: "Wolf" },
      { verb: "talk", who: "Old Tom", at: "Mira" },
      { verb: "attack", who: "Mira", at: "Wolf" },
    ]);
    const dt = 1 / 60;
    const spans = new Map<string, number>();
    let maxStep = 0;
    let q = { ...p };
    for (let i = 0; i < 1200 && d.playing; i++) {
      d.update(p, dt, eng);
      if (d.caption) spans.set(d.caption, (spans.get(d.caption) ?? 0) + dt);
      maxStep = Math.max(maxStep, Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z));
      q = { ...p };
    }
    expect([...spans.keys()]).toEqual(["Wolf falls", "Old Tom talks to Mira", "Mira attacks Wolf"]);
    for (const s of spans.values()) {
      expect(s).toBeGreaterThanOrEqual(SHOT_MIN - 0.05);
      expect(s).toBeLessThanOrEqual(SHOT_MAX + 0.05);
    }
    // The longer caption holds longer.
    expect(spans.get("Old Tom talks to Mira")!).toBeGreaterThan(spans.get("Wolf falls")!);
    // Same place: glides, no hard cuts (at 60 fps a step stays well under half a tile).
    expect(maxStep).toBeLessThan(0.35);
  });

  it("cuts through a short dip to black when the next subject is far away", () => {
    const w = world("Field", [["Mira", "hero", 1, 14], ["Wolf", "enemy", 1, 10], ["Crow", "monster", 14, 1]]);
    const { eng } = fakeEngine(() => w);
    const d = createDirector();
    const p = { ...pose(), x: 1.5, z: 14.5 };
    d.onUpdate(null, w, []);
    run(d, p, eng);
    d.onUpdate(w, w, [{ verb: "hurt", who: "Wolf" }, { verb: "fall", who: "Crow" }]);
    const fades: number[] = [];
    let crowAt = -1;
    for (let i = 0; i < 900 && d.playing; i++) {
      d.update(p, 1 / 60, eng);
      fades.push(d.fade);
      if (crowAt < 0 && d.caption === "Crow falls") crowAt = i;
    }
    expect(crowAt).toBeGreaterThan(0);
    const dip = fades.slice(crowAt, crowAt + 12);
    expect(Math.max(...dip)).toBeGreaterThan(0.8);
    expect(fades.slice(crowAt + 12, crowAt + 60).every((f) => f === 0)).toBe(true);
  });
});

describe("director: camera spots", () => {
  // A hand-made room: an 11x11 world, solid border, a pillar at (5, 3).
  function room(pillar: [number, number][] = [], indoorVoid = false): WorldModel {
    const n = 11;
    const solid = new Uint8Array(n * n);
    const ground = Array(n * n).fill("floor");
    for (let z = 0; z < n; z++)
      for (let x = 0; x < n; x++) {
        const edge = x === 0 || z === 0 || x === n - 1 || z === n - 1;
        if (edge) {
          if (indoorVoid) ground[z * n + x] = "void";
          else solid[z * n + x] = 1;
        }
      }
    for (const [x, z] of pillar) solid[z * n + x] = 1;
    return {
      size: n, name: "Room", heights: new Float32Array((n + 1) * (n + 1)), ground, walkable: solid.map((v) => 1 - v), solid,
      props: [], water: [], tokens: [], labels: [], indoor: indoorVoid, time: "night", weather: "clear", style: styleFor(""), mood: moodFor(""), fx: [],
      spawn: { x: 5.5, y: 1, z: 5.5, yaw: 0, pitch: 0, fov: 70 },
    };
  }

  it("measures wall distance and line of sight on the tile grid", () => {
    const w = room([[5, 3]]);
    expect(wallDistance(w, 5.5, 5.5)).toBeCloseTo(1.5, 5); // pillar's south face at z = 4
    expect(wallDistance(w, 1.2, 5.5)).toBeCloseTo(0.2, 5);
    expect(lineOfSight(w, { x: 5.5, z: 1.5 }, { x: 5.5, z: 5.5 })).toBe(false);
    expect(lineOfSight(w, { x: 3.5, z: 1.5 }, { x: 3.5, z: 5.5 })).toBe(true);
  });

  it("walks round the subject when the preferred spot is behind a pillar", () => {
    const w = room([[5, 3]]);
    const subject = { x: 5.5, z: 5.5 };
    const s = findSpot(w, { around: subject, dir: { x: 0, z: -1 }, dist: 3.5, look: [subject] });
    expect(s.clean).toBe(true);
    expect(lineOfSight(w, s, subject)).toBe(true);
    expect(wallDistance(w, s.x, s.z)).toBeGreaterThanOrEqual(WALL_GAP);
    // Still roughly from the preferred side (north half), just off the pillar's shadow.
    expect(s.z).toBeLessThan(subject.z);
  });

  it("keeps off walls, counting indoor void as solid, and pulls in rather than press against the wall", () => {
    const w = room([], true);
    const subject = { x: 5.5, z: 2.5 };
    const s = findSpot(w, { around: subject, dir: { x: 0, z: -1 }, dist: 3.2, look: [subject] });
    expect(s.clean).toBe(true);
    expect(wallDistance(w, s.x, s.z)).toBeGreaterThanOrEqual(WALL_GAP);
  });

  it("keeps clear of other tokens' sprites but may stand near its subjects", () => {
    const w = room();
    const subject = { x: 5.5, z: 7.5 };
    const ally = { name: "Ally", x: 5.5, z: 4.5 };
    const s = findSpot(w, { around: subject, dir: { x: 0, z: -1 }, dist: 3, look: [subject], near: ["Hero"] }, [ally, { name: "Hero", ...subject }]);
    expect(s.clean).toBe(true);
    expect(Math.hypot(s.x - ally.x, s.z - ally.z)).toBeGreaterThanOrEqual(TOKEN_GAP);
  });

  it("in a cramped crypt, no act shot puts the camera on an ally or against a wall", () => {
    // A 6x5 chamber (x 4..9, z 4..8) in void, the party bunched at its south end.
    const w = world("Crypt", [["Mira", "hero", 6, 7], ["Bram", "ally", 7, 7], ["Ilsa", "hero", 5, 7], ["Ghoul", "monster", 6, 5]]);
    w.indoor = true;
    for (let z = 0; z < N; z++)
      for (let x = 0; x < N; x++) if (x < 4 || x > 9 || z < 4 || z > 8) w.ground[z * N + x] = "void";
    const { eng } = fakeEngine(() => w);
    const d = createDirector();
    const p = pose();
    d.onUpdate(null, w, [
      { verb: "talk", who: "Ghoul" },
      { verb: "attack", who: "Ghoul", at: "Mira" },
      { verb: "hurt", who: "Mira" },
    ]);
    let checked = 0;
    let sinceCap = 0;
    let lastCap = "";
    for (let i = 0; i < 1200 && d.playing; i++) {
      d.update(p, 1 / 60, eng, Infinity);
      sinceCap = d.caption === lastCap ? sinceCap + 1 / 60 : 0;
      lastCap = d.caption;
      if (!d.caption || sinceCap < 1.2) continue; // past the blend into the shot
      checked++;
      expect(wallDistance(w, p.x, p.z)).toBeGreaterThanOrEqual(WALL_GAP - 1e-6);
      const subjects = d.caption.startsWith("Ghoul attacks") ? ["Ghoul", "Mira"] : [d.caption.split(" ")[0]];
      for (const k of w.tokens) if (!subjects.includes(k.name)) expect(Math.hypot(k.x - p.x, k.z - p.z)).toBeGreaterThanOrEqual(TOKEN_GAP - 0.25);
    }
    expect(checked).toBeGreaterThan(60);
  });
});

describe("director: don't yank the camera from an exploring player", () => {
  it("holds a reply behind the Watch button while the player explores, then auto-plays after idling", () => {
    const w = world("Village", BASE);
    const { eng } = fakeEngine(() => w);
    const d = createDirector();
    const p = pose();
    d.onUpdate(null, w, []);
    run(d, p, eng);
    d.update(p, 1 / 60, eng, 0.5); // the player just moved
    d.onUpdate(w, w, [{ verb: "talk", who: "Old Tom" }, { verb: "fall", who: "Wolf" }]);
    expect(d.playing).toBe(false);
    expect(d.waiting).toBe(2);
    // Still exploring: nothing moves the camera.
    for (let i = 0; i < 60; i++) expect(d.update(p, 1 / 60, eng, 1 + i / 60)).toBe(false);
    expect(d.playing).toBe(false);
    // Idle past the limit: it plays on its own.
    d.update(p, 1 / 60, eng, IDLE_AUTOPLAY + 0.1);
    expect(d.playing).toBe(true);
    expect(d.waiting).toBe(0);
    expect(d.caption).toBe("Old Tom talks");
  });

  it("watch() plays the waiting shots at once; a newer reply replaces them", () => {
    const w = world("Village", BASE);
    const { eng } = fakeEngine(() => w);
    const d = createDirector();
    const p = pose();
    d.onUpdate(null, w, []);
    run(d, p, eng);
    d.update(p, 1 / 60, eng, 0);
    d.onUpdate(w, w, [{ verb: "talk", who: "Old Tom" }]);
    d.onUpdate(w, w, [{ verb: "fall", who: "Wolf" }]);
    expect(d.waiting).toBe(1);
    const start = { ...p };
    d.watch();
    expect(d.playing).toBe(true);
    const caps: string[] = [];
    for (let i = 0; i < 600 && d.playing; i++) {
      d.update(p, 1 / 60, eng, 0.1);
      if (d.caption && caps[caps.length - 1] !== d.caption) caps.push(d.caption);
    }
    expect(caps).toEqual(["Wolf falls"]);
    // Back where the player stood.
    expect(p.x).toBeCloseTo(start.x, 5);
    expect(p.z).toBeCloseTo(start.z, 5);
  });

  it("after yield(), what was left can be watched from the button but never starts by itself", () => {
    const w = world("Village", BASE);
    const { eng } = fakeEngine(() => w);
    const d = createDirector();
    const p = pose();
    d.onUpdate(null, w, []);
    run(d, p, eng);
    d.onUpdate(w, w, [{ verb: "talk", who: "Old Tom" }, { verb: "fall", who: "Wolf" }]);
    for (let i = 0; i < 20; i++) d.update(p, 1 / 30, eng);
    d.yield();
    for (let i = 0; i < 60; i++) d.update(p, 1 / 30, eng, 10);
    expect(d.playing).toBe(false);
    expect(d.waiting).toBe(2);
    d.watch();
    expect(d.playing).toBe(true);
  });
});

describe("director: staging by family, mood, effects", () => {
  /** Play a reply after the intro; returns per-caption spans, poses and the engine's records. */
  function stage(w: WorldModel, acts: Act[], opts: { mood?: string; fresh?: boolean } = {}) {
    if (opts.mood) w.mood = moodFor(opts.mood);
    const fe = fakeEngine(() => w);
    const d = createDirector();
    const p = pose();
    d.onUpdate(null, w, []);
    run(d, p, fe.eng);
    fe.effects.length = 0;
    d.onUpdate(w, w, acts);
    const spans = new Map<string, number>();
    const poses: (CameraPose & { cap: string; t: number })[] = [];
    let t = 0;
    for (let i = 0; i < 3000 && d.playing; i++) {
      d.update(p, 1 / 60, fe.eng);
      fe.tick(1 / 60);
      t += 1 / 60;
      if (d.caption) spans.set(d.caption, (spans.get(d.caption) ?? 0) + 1 / 60);
      poses.push({ ...p, cap: d.caption, t });
    }
    return { ...fe, d, p, spans, poses };
  }

  it("shows a spoken line as a subtitle and holds it ~0.06 s a character", () => {
    const line = "The bandits will come at dusk, and they will not be asking for bread this time.";
    const w = world("Village", BASE);
    const { spans } = stage(w, [{ verb: "talk", who: "Old Tom", at: "Mira", line }]);
    const cap = `Old Tom: “${line}”`;
    expect([...spans.keys()]).toEqual([cap]);
    expect(spans.get(cap)!).toBeGreaterThanOrEqual(0.06 * cap.length - 0.05);
    // A short line still stays up long enough to read.
    const s2 = stage(world("Village", BASE), [{ verb: "shout", who: "Old Tom", line: "Run!" }]).spans;
    expect(s2.get("Old Tom: “Run!”")!).toBeGreaterThanOrEqual(SHOT_MIN - 0.05);
  });

  it("fires an act's effect on its target after the animation starts", () => {
    const w = world("Village", BASE);
    const { effects, animated } = stage(w, [{ verb: "fireball", who: "Mira", at: "Wolf" }]);
    expect(animated.map((a) => a.verb)).toEqual(["fireball"]);
    expect(effects).toHaveLength(1);
    expect(effects[0]).toMatchObject({ kind: "fire", x: 11.5, z: 5.5 });
  });

  it("summons in front of the summoner, explodes on the one who explodes, and nothing for a plain talk", () => {
    const w = world("Village", BASE);
    const s = stage(w, [{ verb: "summon", who: "Wolf" }, { verb: "explode", who: "Wolf" }, { verb: "talk", who: "Old Tom" }]);
    expect(s.effects.map((e) => e.kind)).toEqual(["portal", "explosion"]);
    const portal = s.effects[0];
    expect(Math.hypot(portal.x - 11.5, portal.z - 5.5)).toBeGreaterThan(0.8);
    expect(s.effects[1]).toMatchObject({ x: 11.5, z: 5.5 });
  });

  it("frames an explosion wide", () => {
    const w = world("Field", [["Mira", "hero", 8, 12], ["Bomb", "enemy", 8, 6]]);
    const { poses } = stage(w, [{ verb: "explode", who: "Bomb" }]);
    const held = poses.filter((q) => q.cap.startsWith("Bomb"));
    const last = held[Math.floor(held.length * 0.7)];
    expect(Math.hypot(last.x - 8.5, last.z - 6.5)).toBeGreaterThan(4);
  });

  it("plays the reply's own fx once: a big one gets its own quick shot first", () => {
    const w = world("Village", BASE);
    w.fx = [{ kind: "explosion", x: 11.5, y: 0, z: 2.5 }];
    const fe = fakeEngine(() => w);
    const d = createDirector();
    const p = pose();
    d.onUpdate(null, world("Village", BASE), []);
    run(d, p, fe.eng);
    d.onUpdate(w, w, [{ verb: "talk", who: "Old Tom" }]);
    let firstCapAt = -1, boomAt = -1;
    for (let i = 0; i < 1200 && d.playing; i++) {
      d.update(p, 1 / 60, fe.eng);
      if (boomAt < 0 && fe.effects.length) boomAt = i;
      if (firstCapAt < 0 && d.caption) firstCapAt = i;
    }
    expect(fe.effects.map((e) => e.kind)).toEqual(["explosion"]);
    expect(boomAt).toBeGreaterThanOrEqual(0);
    expect(boomAt).toBeLessThan(firstCapAt);
    // A re-send of the same reply does not set it off again.
    d.onUpdate(w, w, [], { fresh: false });
    run(d, p, fe.eng);
    expect(fe.effects).toHaveLength(1);
  });

  it("sets a reply's effects off where they are when the player is exploring, without moving the camera", () => {
    const w = world("Village", BASE);
    const fe = fakeEngine(() => w);
    const d = createDirector();
    const p = pose();
    d.onUpdate(null, w, []);
    run(d, p, fe.eng);
    d.update(p, 1 / 60, fe.eng, 0.2);
    const w2 = world("Village", BASE);
    w2.fx = [{ kind: "lightning", x: 3.5, y: 0, z: 3.5 }];
    d.onUpdate(w, w2, [{ verb: "fall", who: "Wolf" }]);
    const before = { ...p };
    expect(d.update(p, 1 / 60, fe.eng, 0.3)).toBe(false);
    expect(fe.effects.map((e) => e.kind)).toEqual(["lightning"]);
    expect(p).toEqual(before);
    expect(d.waiting).toBe(1);
  });

  it("an epic mood shoots from low down; a chaotic one is handheld and cuts faster", () => {
    const acts: Act[] = [{ verb: "attack", who: "Mira", at: "Wolf" }];
    const epic = stage(world("Village", BASE), acts, { mood: "epic" });
    const mid = epic.poses.filter((q) => q.cap).slice(-30);
    for (const q of mid) expect(q.y).toBeLessThan(0.75);
    const calm = stage(world("Village", BASE), acts, { mood: "" });
    const chaos = stage(world("Village", BASE), acts, { mood: "chaotic" });
    expect(chaos.spans.get("Mira attacks Wolf")!).toBeLessThan(calm.spans.get("Mira attacks Wolf")! - 0.3);
    // The handheld camera never quite settles.
    const yaws = chaos.poses.filter((q) => q.cap).slice(-40).map((q) => q.yaw);
    expect(Math.max(...yaws) - Math.min(...yaws)).toBeGreaterThan(0.004);
    const steady = calm.poses.filter((q) => q.cap).slice(-40).map((q) => q.yaw);
    expect(Math.max(...steady) - Math.min(...steady)).toBeLessThan(0.01);
  });

  it("pushes in slowly in an eerie mood, and stands wider in a calm one", () => {
    const acts: Act[] = [{ verb: "grieve", who: "Old Tom" }];
    const dist = (s: ReturnType<typeof stage>) => {
      const held = s.poses.filter((q) => q.cap);
      return [held[Math.floor(held.length * 0.35)], held[held.length - 1]].map((q) => Math.hypot(q.x - 8.5, q.z - 4.5));
    };
    const [e0, e1] = dist(stage(world("Village", BASE), acts, { mood: "eerie" }));
    expect(e1).toBeLessThan(e0 - 0.3);
    const [, n1] = dist(stage(world("Village", BASE), acts));
    const [, c1] = dist(stage(world("Village", BASE), acts, { mood: "peaceful" }));
    expect(c1).toBeGreaterThan(n1 + 0.4);
  });

  it("stands farther back from a towering dragon than from a person", () => {
    const shotDist = (look: string) => {
      const w = world("Field", [["Mira", "hero", 8, 13], ["Beast", "monster", 8, 6]]);
      w.tokens[1].figure = figureFor("monster", "Beast", look);
      const held = stage(w, [{ verb: "roar", who: "Beast" }]).poses.filter((q) => q.cap);
      const q = held[Math.floor(held.length * 0.5)];
      return { d: Math.hypot(q.x - 8.5, q.z - 6.5), pitch: q.pitch };
    };
    const man = shotDist("a man"), dragon = shotDist("towering red dragon");
    expect(dragon.d).toBeGreaterThan(man.d + 1);
  });

  it("opens a city low, looking up at the towers", () => {
    const w = world("Downtown", [["Mira", "hero", 8, 12]]);
    w.props.push({ kind: "tower", x: 8.5, z: 4.5, y: 0, w: 2, d: 2, h: 10, rot: 0, seed: 0.5 });
    w.spawn = { x: 8.5, y: 1, z: 12.5, yaw: 0, pitch: 0, fov: 70 };
    const { eng } = fakeEngine(() => w);
    const d = createDirector();
    d.onUpdate(null, w, []);
    const { poses } = run(d, { ...pose() }, eng);
    const start = poses.reduce((a, b) => (b.y < a.y ? b : a));
    expect(start.y).toBeLessThan(1.5);
    expect(start.pitch).toBeGreaterThan(0.3);
  });

  it("opens a big town high and wide", () => {
    const w = world("Market Town", [["Mira", "hero", 8, 8]]);
    w.style = styleFor("modern city");
    for (let k = 0; k < 8; k++) w.props.push({ kind: "building", x: 2 + k * 1.5, z: 2.5, y: 0, w: 1, d: 1, h: 3, rot: 0, seed: 0.5 });
    const { eng } = fakeEngine(() => w);
    const d = createDirector();
    d.onUpdate(null, w, []);
    const { poses } = run(d, { ...pose() }, eng);
    expect(Math.max(...poses.map((q) => q.y))).toBeGreaterThan(10);
  });

  it("never parks the camera inside a hedge or a machine", () => {
    const w = world("Garden", [["Mira", "hero", 8, 12], ["Gardener", "npc", 8, 6]]);
    for (let z = 0; z < N; z++) for (let x = 0; x < N; x++) if ((x + z) % 3 === 0 && !(x === 8 && (z === 12 || z === 6))) w.ground[z * N + x] = x % 2 ? "hedge" : "machine";
    const { poses } = stage(w, [{ verb: "talk", who: "Gardener" }, { verb: "wave", who: "Gardener", at: "Mira" }]);
    const bad = poses.filter((q, i) => q.cap && i >= 70 && poses[i - 70].cap === q.cap).map((q) => [q.cap, w.ground[Math.floor(q.z) * N + Math.floor(q.x)], q.x.toFixed(2), q.z.toFixed(2)]);
    expect(bad.length).toBeGreaterThan(30);
    expect(bad.filter((b) => b[1] === "hedge" || b[1] === "machine")).toEqual([]);
  });
});

import { camBlockedAt } from "./director";
import { compileWorld } from "./world";
describe("the camera keeps out of standing objects", () => {
  it("a statue's tile is off limits, a rug's is not", () => {
    const rows = Array.from({ length: 64 }, () => ".".repeat(64));
    const w = compileWorld({ size: 64, name: "Yard", now: "", rows, terrain: { ".": "grass" }, tokens: {}, labels: {}, notes: [], art: {},
      props: [{ kind: "statue", x: 10, y: 10 }, { kind: "rug", x: 20, y: 20 }] });
    expect(camBlockedAt(w, 10.5, 10.5)).toBe(true);
    expect(camBlockedAt(w, 20.5, 20.5)).toBe(false);
    expect(camBlockedAt(w, 30.5, 30.5)).toBe(false);
  });
});
