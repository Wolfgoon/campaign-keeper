import { describe, expect, it } from "vitest";
import { blocksCamera, CLIFF_H, compileWorld, DEFAULT_TERRAIN, greedyRects, makeWalk, PIT_Y, WATER_LEVEL, yawTo } from "./world";
import type { TileMapView } from "./types";

function view(rows: string[], extra: Partial<TileMapView> = {}): TileMapView {
  const size = extra.size ?? Math.max(rows.length, ...rows.map((r) => r.length), 1);
  return { size, name: "Test", now: "", rows, terrain: DEFAULT_TERRAIN, tokens: {}, labels: {}, notes: [], art: {}, ...extra };
}

const pad = (rows: string[], size: number, fill = ".") => {
  const out = rows.map((r) => (r + fill.repeat(size)).slice(0, size));
  while (out.length < size) out.push(fill.repeat(size));
  return out;
};

describe("compileWorld", () => {
  it("does not throw on an empty view, and gives sane defaults", () => {
    const w = compileWorld(view([], { size: 64, name: "" }));
    expect(w.size).toBe(64);
    expect(w.heights.length).toBe(65 * 65);
    expect(w.ground.length).toBe(64 * 64);
    expect(w.ground.every((g) => g === "void")).toBe(true);
    expect(w.time).toBe("day");
    expect(w.weather).toBe("clear");
    expect(w.props.length).toBe(0);
    expect(Number.isFinite(w.spawn.x) && Number.isFinite(w.spawn.yaw)).toBe(true);
  });

  it("survives garbage input", () => {
    expect(() => compileWorld({} as any)).not.toThrow();
    expect(() => compileWorld(null as any)).not.toThrow();
    const w = compileWorld(view(["..", "?ZQ", ""], { size: 4, terrain: {} as any, tokens: { bad: { x: NaN, y: 1, kind: "npc" } } as any }));
    expect(w.ground[0]).toBe("grass");
    expect(w.ground[4]).toBe("grass"); // unknown letter -> plain ground
    expect(w.ground[2]).toBe("void"); // past the end of a short row
    expect(w.tokens.length).toBe(0);
  });

  it("merges runs of wall tiles into long boxes", () => {
    const rows = pad(["", " ########", " #......#", " #......#", " ########"], 12);
    const w = compileWorld(view(rows));
    const walls = w.props.filter((p) => p.kind === "wall");
    // Two horizontal runs of 8 + two vertical runs of 2.
    expect(walls.length).toBe(4);
    const cover = walls.reduce((s, p) => s + p.w * p.d, 0);
    expect(cover).toBe(8 + 8 + 2 + 2);
    expect(walls.some((p) => p.w === 8 && p.d === 1)).toBe(true);
    expect(walls.some((p) => p.w === 1 && p.d === 2)).toBe(true);
  });

  it("makes a 3x3 block of building tiles one house with one roof", () => {
    const rows = pad(["", " BBB", " BBB", " BBB"], 8);
    const w = compileWorld(view(rows));
    const houses = w.props.filter((p) => p.kind === "building");
    const roofs = w.props.filter((p) => p.kind === "roof");
    expect(houses.length).toBe(1);
    expect(roofs.length).toBe(1);
    expect(houses[0]).toMatchObject({ x: 2.5, z: 2.5, w: 3, d: 3 });
    expect(roofs[0].y).toBeCloseTo(houses[0].y + houses[0].h);
  });

  it("splits an L-shaped building into rectangles that cover it exactly", () => {
    const rows = pad(["BBB", "B..", "B.."], 6);
    const w = compileWorld(view(rows));
    const houses = w.props.filter((p) => p.kind === "building");
    expect(houses.length).toBe(2);
    expect(houses.reduce((s, p) => s + p.w * p.d, 0)).toBe(5);
  });

  it("builds the walkable and solid grids", () => {
    const rows = pad([".#~W^", "B D o", "T!H_="], 5);
    const w = compileWorld(view(rows));
    const at = (x: number, y: number) => w.walkable[y * 5 + x];
    expect(at(0, 0)).toBe(1); // grass
    expect(at(1, 0)).toBe(0); // wall
    expect(at(2, 0)).toBe(1); // shallow water: you can wade
    expect(at(3, 0)).toBe(0); // deep
    expect(at(4, 0)).toBe(0); // mountain
    expect(at(0, 1)).toBe(0); // building
    expect(at(1, 1)).toBe(0); // void
    expect(at(2, 1)).toBe(1); // door
    expect(at(4, 1)).toBe(0); // rock
    expect(at(0, 2)).toBe(1); // forest
    expect(at(1, 2)).toBe(0); // lava
    expect(at(2, 2)).toBe(1); // bridge
    expect(w.solid[1]).toBe(1);
    expect(w.solid[5]).toBe(1);
    expect(w.solid[0]).toBe(0);
    const walk = makeWalk(w);
    expect(walk.walkable(0.5, 0.5)).toBe(true);
    expect(walk.walkable(1.5, 0.5)).toBe(false);
    expect(walk.walkable(-0.1, 0.5)).toBe(false);
    expect(walk.walkable(5.1, 0.5)).toBe(false);
  });

  it("raises mountains, sinks water, drops void", () => {
    const rows = pad(["", "", "  ^^^^^", "  ^^^^^", "  ^^^^^", "  ^^^^^", "  ^^^^^"], 16);
    rows[12] = "~~~~~~~~~~~~~~~~";
    rows[13] = "WWWWWWWWWWWWWWWW";
    rows[14] = "WWWWWWWWWWWWWWWW";
    rows[15] = "                ";
    const w = compileWorld(view(rows));
    const walk = makeWalk(w);
    expect(walk.groundAt(4.5, 4.5)).toBeGreaterThan(2);
    expect(walk.groundAt(4.5, 4.5)).toBeLessThanOrEqual(6.5);
    expect(walk.groundAt(10.5, 9.5)).toBeLessThan(0.6);
    expect(walk.groundAt(5.5, 13.9)).toBeLessThan(WATER_LEVEL);
    expect(w.heights[16 * 17 + 8]).toBeLessThan(-1); // bottom corner row next to void: average of deep only
    expect(w.water.length).toBeGreaterThan(0);
    const deep = w.water.filter((b) => b.deep);
    expect(deep.reduce((s, b) => s + b.w * b.d, 0)).toBe(32);
    expect(w.water.filter((b) => !b.deep).reduce((s, b) => s + b.w * b.d, 0)).toBe(16);
  });

  it("places trees in forests, doors facing open ground, bridges and crops", () => {
    const rows = pad(["TTT", "TTT", "", "###D###", "", "~~H~~", "", "fff"], 8);
    const w = compileWorld(view(rows));
    const trees = w.props.filter((p) => p.kind === "tree" || p.kind === "pine");
    expect(trees.length).toBeGreaterThanOrEqual(6);
    expect(trees.length).toBeLessThanOrEqual(12);
    for (const t of trees) {
      expect(t.x).toBeGreaterThan(0);
      expect(t.x).toBeLessThan(3);
    }
    const door = w.props.find((p) => p.kind === "door")!;
    expect(door).toBeTruthy();
    expect(door.w).toBe(1); // spans the wall line (along X)
    // Faces north or south (yaw 0 or ±PI).
    expect(Math.abs(Math.sin(door.rot))).toBeLessThan(1e-6);
    expect(w.props.filter((p) => p.kind === "bridge").length).toBe(1);
    expect(w.props.filter((p) => p.kind === "crop").length).toBe(3);
  });

  it("indoor maps are recognised", () => {
    const rows = pad(["", " #######", " #_____#", " #_____#", " ###D###"], 16, " ");
    expect(compileWorld(view(rows)).indoor).toBe(true);
    expect(compileWorld(view(pad([], 16))).indoor).toBe(false);
  });

  it("makes indoor void solid rock, and leaves outdoor void open", () => {
    const rows = pad(["", " #######", " #_____#", " #_____#", " ###D###"], 16, " ");
    const w = compileWorld(view(rows));
    expect(w.indoor).toBe(true);
    expect(w.solid[0]).toBe(1); // void corner
    expect(w.solid[2 * 16 + 3]).toBe(0); // floor
    expect(w.walkable[0]).toBe(0);
    const out = compileWorld(view(pad(["..  .."], 8)));
    expect(out.indoor).toBe(false);
    expect(out.solid[2]).toBe(0);
  });

  it("keeps houses one or two storeys tall however big the footprint", () => {
    const rows = pad(["", " BBBBBB", " BBBBBB", " BBBBBB", " BBBBBB", " BBBBBB"], 10);
    const w = compileWorld(view(rows));
    const house = w.props.find((p) => p.kind === "building")!;
    expect(house.w * house.d).toBe(30);
    expect(house.h).toBeGreaterThanOrEqual(2.2);
    expect(house.h).toBeLessThanOrEqual(3.2);
  });

  it("builds a door in a house's wall into the house, and a door beside a house as a porch", () => {
    // Door in the middle of the house's south wall, and one standing north of it.
    const rows = pad(["  D", " BBB", " BBB", " BDB"], 6);
    const w = compileWorld(view(rows));
    const houses = w.props.filter((p) => p.kind === "building");
    expect(houses.length).toBe(1); // the inset door doesn't split the house
    expect(houses[0].w * houses[0].d).toBe(9);
    expect(w.walkable[3 * 6 + 2]).toBe(0); // inset door: part of the house
    expect(w.solid[3 * 6 + 2]).toBe(1);
    expect(w.walkable[0 * 6 + 2]).toBe(1); // porch door: you stand in it
    const doors = w.props.filter((p) => p.kind === "door");
    expect(doors.length).toBe(2);
    const inset = doors.find((d) => d.z === 3.5)!, porch = doors.find((d) => d.z === 0.5)!;
    expect(Math.abs(inset.rot)).toBeCloseTo(Math.PI); // faces south, out of the house
    expect(porch.rot).toBeCloseTo(0); // faces north, away from the house
    for (const d of doors) expect(d.h).toBeCloseTo(houses[0].h);
  });

  it("puts shore corners just above the water so the surface meets the bank", () => {
    const rows = pad(["", "", "  ~~~", "  ~~~", "  ~~~"], 8);
    const w = compileWorld(view(rows));
    const S1 = 9;
    // Corner (2,2) is shared by grass and water; (3,3) is all water.
    expect(w.heights[2 * S1 + 2]).toBeGreaterThan(WATER_LEVEL);
    expect(w.heights[3 * S1 + 3]).toBeLessThan(WATER_LEVEL);
  });

  it("puts tokens at tile centres on the ground", () => {
    const w = compileWorld(view(pad([], 10), { tokens: { Mira: { x: 3, y: 4, kind: "hero" } } }));
    const t = w.tokens[0];
    expect(t).toMatchObject({ name: "Mira", kind: "hero", x: 3.5, z: 4.5 });
    expect(t.y).toBeCloseTo(makeWalk(w).groundAt(3.5, 4.5));
  });

  it("spawns at the heroes' centre, facing the nearest non-hero", () => {
    const w = compileWorld(view(pad([], 20), {
      tokens: {
        A: { x: 4, y: 10, kind: "hero" },
        B: { x: 6, y: 10, kind: "hero" },
        Wolf: { x: 15, y: 10, kind: "enemy" },
        Far: { x: 5, y: 0, kind: "npc" },
      },
    }));
    expect(w.spawn.x).toBeCloseTo(5.5);
    expect(w.spawn.z).toBeCloseTo(10.5);
    // The wolf is due east (+X): yaw -PI/2 (turning right from north).
    expect(w.spawn.yaw).toBeCloseTo(-Math.PI / 2);
    expect(w.spawn.y).toBeCloseTo(makeWalk(w).groundAt(5.5, 10.5) + 1, 5);
  });

  it("faces a label when there is nobody else, and uses all tokens when there are no heroes", () => {
    const w = compileWorld(view(pad([], 20), { tokens: { Bob: { x: 4, y: 4, kind: "npc" } }, labels: { Gate: [14, 4] } }));
    expect(w.spawn.x).toBeCloseTo(4.5);
    // Only Bob, who we stand on, so the label to the east.
    expect(w.spawn.yaw).toBeCloseTo(-Math.PI / 2);
    const w2 = compileWorld(view(pad([], 20), { tokens: { Me: { x: 10, y: 10, kind: "hero" } }, labels: { Gate: [10, 2] } }));
    expect(w2.spawn.yaw).toBeCloseTo(0);
  });

  it("yawTo matches the convention (0 = -Z, growing to the left)", () => {
    expect(yawTo(0, -1)).toBeCloseTo(0);
    expect(yawTo(-1, 0)).toBeCloseTo(Math.PI / 2);
    expect(yawTo(1, 0)).toBeCloseTo(-Math.PI / 2);
    expect(Math.abs(yawTo(0, 1))).toBeCloseTo(Math.PI);
  });

  it("is deterministic", () => {
    const rows = pad(["..TT~~^^", "##BB..oo", "..ff..HH", "::,,==%%"], 16);
    const v = view(rows, { name: "Same", tokens: { A: { x: 1, y: 1, kind: "hero" } }, time: "night", weather: "rain" });
    const a = compileWorld(v), b = compileWorld(v);
    expect(Array.from(a.heights)).toEqual(Array.from(b.heights));
    expect(a.props).toEqual(b.props);
    expect(a.water).toEqual(b.water);
    expect(a.spawn).toEqual(b.spawn);
    expect(a.time).toBe("night");
    expect(a.weather).toBe("rain");
  });

  it("greedyRects covers each tile exactly once", () => {
    const grid = ["XX.X", "XXXX", ".XX.", "XXXX"];
    const rects = greedyRects(4, (x, y) => grid[y][x] === "X");
    const seen = new Uint8Array(16);
    for (const r of rects) for (let j = 0; j < r.h; j++) for (let k = 0; k < r.w; k++) seen[(r.y + j) * 4 + r.x + k]++;
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) expect(seen[y * 4 + x]).toBe(grid[y][x] === "X" ? 1 : 0);
  });

  it("handles a full 64x64 map quickly", () => {
    const rows: string[] = [];
    const L = ".T~W:=,_#^*%!HDBCfo ";
    for (let y = 0; y < 64; y++) { let r = ""; for (let x = 0; x < 64; x++) r += L[((x >> 2) + (y >> 2) * 3) % L.length]; rows.push(r); }
    const t0 = performance.now();
    const w = compileWorld(view(rows, { size: 64 }));
    expect(performance.now() - t0).toBeLessThan(500);
    expect(w.props.length).toBeGreaterThan(50);
  });
});

describe("compileWorld: the expanded vocabulary", () => {
  const kinds = (w: ReturnType<typeof compileWorld>, k: string) => w.props.filter((p) => p.kind === k);

  it("knows every new terrain letter", () => {
    const letters = "iamsMcpXtnAGhYkbJd|O&r+QFgRKZLPS";
    const names = "ice ash mud stone marble carpet planks metal tiles concrete asphalt glass hull crystal coral seabed jungle dunes cliff pit acid rubble fence hedge flowers grave ruins tower machine shelf pillar space".split(" ");
    const w = compileWorld(view([letters], { size: letters.length }));
    expect(w.ground.slice(0, letters.length)).toEqual(names);
  });

  it("walks on the new flat grounds and not into the raised ones", () => {
    const walk = "iamsMcpXtnAbdrFgJ";
    const block = "GhYk|O&+QRKZLPS";
    const w = compileWorld(view([walk, block], { size: Math.max(walk.length, block.length) }));
    const n = w.size;
    for (let x = 0; x < walk.length; x++) expect([w.ground[x], w.walkable[x]]).toEqual([w.ground[x], 1]);
    for (let x = 0; x < block.length; x++) expect([w.ground[n + x], w.walkable[n + x]]).toEqual([w.ground[n + x], 0]);
  });

  it("lets sight through glass, fences, machines and hedges but not through hulls, towers, shelves or cliffs", () => {
    const w = compileWorld(view(["GhK|L+ZQP"], { size: 9 }));
    expect(Array.from(w.solid.slice(0, 9))).toEqual([0, 1, 1, 1, 1, 0, 0, 0, 1]);
    for (const g of ["glass", "machine", "hedge", "fence", "hull", "tower"]) expect(blocksCamera(g)).toBe(true);
    for (const g of ["grass", "metal", "flowers"]) expect(blocksCamera(g)).toBe(false);
  });

  it("raises glass, hull, shelving, fences and hedges as merged runs at their heights", () => {
    const rows = pad(["GGGG", "hhhh", "LLL", "++++", "QQ"], 8);
    const w = compileWorld(view(rows));
    expect(kinds(w, "glass")).toHaveLength(1);
    expect(kinds(w, "glass")[0]).toMatchObject({ w: 4, d: 1, h: 2.4 });
    expect(kinds(w, "hull")[0].h).toBeGreaterThanOrEqual(2.6);
    expect(kinds(w, "shelf")[0].h).toBeCloseTo(1.9);
    expect(kinds(w, "fence")[0].h).toBeCloseTo(0.9);
    expect(kinds(w, "hedge")[0].h).toBeCloseTo(1.3);
  });

  it("builds towers 6-12 tall, splitting big blocks into several", () => {
    const rows = pad(["", " KKKKKKKK", " KKKKKKKK", " KKKKKKKK", " KKKKKKKK"], 12);
    const w = compileWorld(view(rows));
    const towers = kinds(w, "tower");
    expect(towers.length).toBe(2);
    for (const t of towers) {
      expect(t.h).toBeGreaterThanOrEqual(6);
      expect(t.h).toBeLessThanOrEqual(12);
    }
    expect(towers.reduce((s, t) => s + t.w * t.d, 0)).toBe(32);
  });

  it("raises cliffs and sinks pits while the ground beside them stays level", () => {
    const rows = pad(["", "", "..|||||", "..|||||", "..|||||", "", "", "", "..OOOO", "..OOOO", "..OOOO", "..OOOO"], 14);
    const w = compileWorld(view(rows));
    const walk = makeWalk(w);
    expect(walk.groundAt(4.5, 3.5)).toBeGreaterThan(CLIFF_H - 0.3);
    expect(walk.groundAt(3.5, 9.5)).toBeLessThan(PIT_Y + 0.3);
    // Level grass right beside both.
    expect(Math.abs(walk.groundAt(9.5, 3.5))).toBeLessThan(0.6);
    expect(Math.abs(walk.groundAt(0.5, 9.5))).toBeLessThan(0.6);
    // The cliff gets rock faces along its edge, reaching its top.
    const faces = kinds(w, "cliff");
    expect(faces.length).toBeGreaterThan(0);
    for (const f of faces) expect(f.y + f.h).toBeCloseTo(CLIFF_H, 1);
  });

  it("rolls dunes, glows acid, leaves space empty below", () => {
    const rows = pad(["dddddddddddd", "dddddddddddd", "dddddddddddd", "&&&", "SSSS", "SSSS", "SSSS"], 12);
    const w = compileWorld(view(rows));
    const hs: number[] = [];
    for (let x = 0; x <= 12; x++) hs.push(w.heights[1 * 13 + x]);
    expect(Math.max(...hs) - Math.min(...hs)).toBeGreaterThan(0.15);
    expect(kinds(w, "acidglow")).toHaveLength(1);
    expect(kinds(w, "acidglow")[0].light).toBeTruthy();
    expect(w.walkable[4 * 12]).toBe(0);
    expect(w.solid[4 * 12]).toBe(0);
    expect(makeWalk(w).groundAt(1.5, 5.5)).toBeLessThan(-1);
  });

  it("dresses tiles: machines, pillars, ruins, crystals, coral and kelp, rubble, flowers, tombstones", () => {
    const rows = pad(["ZZ", "PP", "RRR", "YYY", "kkkkkk", "rrr", "FFF", "gggggg"], 8);
    const w = compileWorld(view(rows));
    expect(kinds(w, "machine")).toHaveLength(2);
    for (const m of kinds(w, "machine")) expect(m.h).toBeGreaterThan(0.9);
    expect(kinds(w, "pillar")).toHaveLength(2);
    expect(kinds(w, "ruin")).toHaveLength(3);
    for (const r of kinds(w, "ruin")) {
      expect(r.h).toBeGreaterThanOrEqual(0.6);
      expect(r.h).toBeLessThanOrEqual(1.8);
    }
    expect(kinds(w, "crystal").length).toBeGreaterThanOrEqual(3);
    expect(kinds(w, "coral").length).toBeGreaterThanOrEqual(6);
    expect(kinds(w, "coral").every((c) => !!c.tint)).toBe(true);
    expect(kinds(w, "rubble").length).toBeGreaterThanOrEqual(3);
    expect(kinds(w, "flower").length).toBeGreaterThanOrEqual(3);
    expect(kinds(w, "grave").length).toBeGreaterThanOrEqual(2);
  });

  it("grows the style's trees: palms on a pirate isle, dead trees in a haunted wood, jungle trees in jungle", () => {
    const rows = pad(["TTTT", "TTTT", "", "JJJJ"], 8);
    const pirate = compileWorld(view(rows, { setting: "pirate island" }));
    expect(kinds(pirate, "palm").length).toBeGreaterThan(4);
    const horror = compileWorld(view(rows, { setting: "haunted manor" }));
    expect(kinds(horror, "deadtree").length).toBeGreaterThan(4);
    const plain = compileWorld(view(rows));
    expect(kinds(plain, "jungletree").length + kinds(plain, "palm").length).toBeGreaterThanOrEqual(4);
    const fey = compileWorld(view(rows, { setting: "feywild glade" }));
    expect(kinds(fey, "mushroom").length + kinds(fey, "tree").length).toBeGreaterThan(4);
    expect(fey.props.filter((p) => p.kind === "mushroom" || p.kind === "tree").every((p) => !!p.tint)).toBe(true);
    const sea = compileWorld(view(rows, { setting: "underwater reef" }));
    expect(kinds(sea, "coral").length + kinds(sea, "kelp").length).toBeGreaterThan(4);
  });

  it("places `prop` lines at tile centres through the lexicon, with tints and lights, and drops buried ones", () => {
    const rows = pad(["", "  ####", "", "", "====="], 8);
    const w = compileWorld(view(rows, {
      props: [
        { kind: "red banner", x: 1, y: 2 },
        { kind: "campfire", x: 4, y: 3 },
        { kind: "computer", x: 3, y: 2 },
        { kind: "barrel", x: 3, y: 1 }, // inside the wall
        { kind: "car", x: 2, y: 4 },
        { kind: "doohickey", x: 6, y: 6 },
        { kind: "x", x: NaN, y: 1 } as any,
      ],
    }));
    const banner = kinds(w, "banner")[0];
    expect(banner).toMatchObject({ x: 1.5, z: 2.5, tint: "#d12a2a" });
    expect(banner.y).toBeCloseTo(makeWalk(w).groundAt(1.5, 2.5), 5);
    const fire = kinds(w, "fire")[0];
    expect(fire.light).toMatchObject({ flicker: true });
    const console = kinds(w, "console")[0];
    expect(console.light).toBeTruthy();
    // With its back to the wall to the north: faces south.
    expect(Math.abs(Math.abs(console.rot) - Math.PI)).toBeLessThan(1e-6);
    expect(kinds(w, "barrel")).toHaveLength(0);
    // A car on a road running east-west lies along it.
    expect(Math.abs(Math.sin(kinds(w, "car")[0].rot))).toBeCloseTo(1, 5);
    expect(kinds(w, "thing")).toHaveLength(1);
  });

  it("reads setting, mood, fx and token looks", () => {
    const w = compileWorld(view(pad([], 10), {
      setting: "neon cyberpunk megacity",
      mood: "tense",
      fx: [{ kind: "explosion", x: 3, y: 3 }, { kind: "kaboom", x: 99, y: -4 }, { kind: "", x: NaN, y: 0 } as any],
      tokens: {
        Vex: { x: 2, y: 2, kind: "hero", look: "hooded netrunner with a glowing cyber arm" },
        Smaug: { x: 5, y: 5, kind: "monster", look: "towering red dragon" },
        Odd: { x: 1, y: 1, kind: "wizardly" as any },
      },
    }));
    expect(w.style.id).toBe("cyberpunk");
    expect(w.mood.id).toBe("tense");
    expect(w.fx).toHaveLength(2);
    expect(w.fx[0]).toMatchObject({ kind: "explosion", x: 3.5, z: 3.5 });
    expect(w.fx[1]).toMatchObject({ kind: "explosion", x: 9.5, z: 0.5 });
    const smaug = w.tokens.find((t) => t.name === "Smaug")!;
    expect(smaug.look).toBe("towering red dragon");
    expect(smaug.figure.body).toBe("winged");
    expect(smaug.figure.scale).toBeGreaterThan(2);
    expect(w.tokens.find((t) => t.name === "Odd")!.kind).toBe("npc");
    expect(w.tokens.find((t) => t.name === "Vex")!.figure.gear).toContain("hood");
  });

  it("guesses the style from the ground when there's no setting, and accepts the new weathers", () => {
    const rows = pad([], 10, "X").map((r, y) => (y === 0 || y === 9 ? "h".repeat(10) : "h" + r.slice(1, 9) + "h"));
    const ship = compileWorld(view(rows, { weather: "blizzard" }));
    expect(ship.style.id).toBe("scifi");
    expect(ship.weather).toBe("blizzard");
    // A deck ringed with bulkheads is a room.
    expect(ship.indoor).toBe(true);
    expect(compileWorld(view(rows, { weather: "acid rain" as any })).weather).toBe("clear");
  });

  it("is never the dark indoor sky in space", () => {
    const rows = pad(["", " hhhhhh", " hXXXXh", " hXXXXh", " hhhhhh"], 16, " ");
    expect(compileWorld(view(rows)).indoor).toBe(true);
    expect(compileWorld(view(rows, { setting: "starship bridge" })).indoor).toBe(false);
  });

  it("builds a modern city's houses taller than a village's", () => {
    const rows = pad(["", " BBB", " BBB"], 6);
    const town = compileWorld(view(rows, { setting: "modern city" }));
    const village = compileWorld(view(rows));
    expect(kinds(town, "building")[0].h).toBeGreaterThan(kinds(village, "building")[0].h);
  });

  it("puts a token floating in open space at y = 0", () => {
    const w = compileWorld(view(pad([], 6, "S"), { tokens: { Ship: { x: 2, y: 2, kind: "vehicle", look: "sleek starship" } } }));
    expect(w.tokens[0].y).toBe(0);
    expect(w.tokens[0].figure.body).toBe("ship");
  });
});
