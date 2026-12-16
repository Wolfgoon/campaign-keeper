import { describe, expect, it } from "vitest";
import { actFx, actionsFor, allStyles, caption, familyOf, figureFor, fxFor, lightOf, moodFor, propFor, styleFor, words } from "./lexicon";

describe("lexicon: words", () => {
  it("lower-cases, splits and joins pairs", () => {
    expect(words("Sci-Fi space station!")).toEqual(["sci", "fi", "space", "station", "scifi", "fispace", "spacestation"]);
    expect(words(undefined)).toEqual([]);
    expect(words("Old Tom's")).toEqual(["old", "toms", "oldtoms"]);
  });
});

describe("lexicon: styles", () => {
  it("reads a setting", () => {
    expect(styleFor("sci-fi starship bridge").id).toBe("space");
    expect(styleFor("neon cyberpunk alley").id).toBe("cyberpunk");
    expect(styleFor("haunted victorian manor").id).toBe("horror");
    expect(styleFor("wild west frontier town").id).toBe("western");
    expect(styleFor("pirate galleon").id).toBe("pirate");
    expect(styleFor("underwater reef temple").id).toBe("underwater");
    expect(styleFor("arctic research outpost").id).toBe("arctic");
    expect(styleFor("desert ruins").id).toBe("desert");
    expect(styleFor("jungle temple").id).toBe("jungle");
    expect(styleFor("infernal lava fortress").id).toBe("infernal");
    expect(styleFor("fey glade").id).toBe("fey");
    expect(styleFor("eastern temple courtyard").id).toBe("eastern");
    expect(styleFor("modern city street").id).toBe("modern");
  });

  it("falls back to the area name, then the ground, then fantasy", () => {
    expect(styleFor("", "Saloon Row").id).toBe("western");
    expect(styleFor("", "Somewhere", { metal: 50, hull: 30, void: 20 }).id).toBe("scifi");
    expect(styleFor("", "Somewhere", { space: 60, metal: 40 }).id).toBe("space");
    expect(styleFor("", "Somewhere", { grass: 100 }).id).toBe("fantasy");
  });

  it("returns copies, so a caller can't change the table", () => {
    const a = styleFor("space");
    a.grade.tint = "#000000";
    expect(styleFor("space").grade.tint).not.toBe("#000000");
    expect(allStyles()).toContain("steampunk");
  });
});

describe("lexicon: moods", () => {
  it("maps feelings, neutral otherwise", () => {
    expect(moodFor("eerie").framing).toBe("push");
    expect(moodFor("epic battle").framing).toBe("low");
    expect(moodFor("chaotic").framing).toBe("handheld");
    expect(moodFor("peaceful").framing).toBe("wide");
    expect(moodFor("").id).toBe("neutral");
    expect(moodFor("chaotic").pace).toBeGreaterThan(moodFor("sad").pace);
  });
});

describe("lexicon: figures", () => {
  it("reads body, size, colour, glow and gear from a look", () => {
    const d = figureFor("monster", "Smaug", "towering red dragon");
    expect(d.body).toBe("winged");
    expect(d.scale).toBeGreaterThan(3);
    expect(d.color).toBe("#d12a2a");
    expect(d.gear).toContain("wings");
    const r = figureFor("robot", "Unit 7", "rusty silver robot with one eye");
    expect(r.body).toBe("robot");
    expect(r.color).toBe("#9aa2ac");
    const g = figureFor("spirit", "Lady Grey", "");
    expect(g.body).toBe("ghost");
    expect(g.floats).toBe(true);
    expect(g.glow).toBeTruthy();
    expect(figureFor("enemy", "Black Bart", "gunslinger in a black hat").gear).toEqual(expect.arrayContaining(["gun", "hat"]));
    expect(figureFor("npc", "Pip", "a little girl").body).toBe("small");
    expect(figureFor("vehicle", "Taxi", "yellow taxi").body).toBe("vehicle");
    expect(figureFor("enemy", "Spider", "giant spider").scale).toBeGreaterThan(1.5);
  });

  it("keeps chests and camps their shape, and bosses big", () => {
    expect(figureFor("chest", "Old Trunk", "").body).toBe("chest");
    expect(figureFor("boss", "Overlord", "").scale).toBeGreaterThanOrEqual(1.6);
    expect(figureFor("hero", "", "").body).toBe("humanoid");
    expect(figureFor("undead", "Bones", "").body).toBe("skeleton");
  });
});

describe("lexicon: props, lights, fx", () => {
  it("maps prop words with tints, unknown to thing", () => {
    expect(propFor("red banner")).toEqual({ kind: "banner", tint: "#d12a2a" });
    expect(propFor("Computer")).toEqual({ kind: "console" });
    expect(propFor("bonfire").kind).toBe("fire");
    expect(propFor("streetlamp").kind).toBe("lamp");
    expect(propFor("hovercar").kind).toBe("car");
    expect(propFor("whatsit").kind).toBe("thing");
    expect(lightOf("torch")?.flicker).toBe(true);
    expect(lightOf("table")).toBeUndefined();
  });

  it("maps fx words", () => {
    expect(fxFor("kaboom")).toBe("explosion");
    expect(fxFor("thunder")).toBe("lightning");
    expect(fxFor("blizzard")).toBe("ice");
    expect(fxFor("glorp")).toBe("magic");
  });
});

describe("lexicon: acts", () => {
  it("groups verbs into families", () => {
    const cases: [string, string][] = [
      ["talk", "talk"], ["whispers", "talk"], ["roar", "shout"], ["slash", "attack"], ["shoot", "shoot"], ["snipe", "shoot"],
      ["hurl", "throw"], ["fireball", "cast"], ["hack", "cast"], ["bandage", "heal"], ["parry", "defend"], ["staggers", "hurt"],
      ["trips", "fall"], ["dies", "die"], ["explodes", "explode"], ["awakens", "rise"], ["flees", "flee"], ["drives", "move"],
      ["sneaks", "sneak"], ["activate", "use"], ["unlocks", "open"], ["gives", "give"], ["dances", "celebrate"], ["weeps", "grieve"],
      ["kneel", "bow"], ["summons", "summon"], ["teleports", "vanish"], ["emerges", "appear"], ["shapeshift", "transform"],
      ["naps", "emote"], ["sleeps", "sleep"], ["drinks", "eat"], ["frobnicate", "emote"],
    ];
    for (const [v, f] of cases) expect([v, familyOf(v)]).toEqual([v, f]);
  });

  it("knows which effect an act implies", () => {
    expect(actFx("cast", "fireball")).toBe("fire");
    expect(actFx("cast", "cast")).toBe("magic");
    expect(actFx("cast", "hack")).toBe("lightning");
    expect(actFx("heal", "heal")).toBe("heal");
    expect(actFx("explode", "explode")).toBe("explosion");
    expect(actFx("summon", "summon")).toBe("portal");
    expect(actFx("shoot", "shoot")).toBe("sparks");
    expect(actFx("talk", "talk")).toBeNull();
  });

  it("writes captions people would write", () => {
    expect(caption({ verb: "talk", who: "Old Tom", at: "Wren", line: "\"Bandits come at dusk.\"" })).toBe("Old Tom: “Bandits come at dusk.”");
    expect(caption({ verb: "shoot", who: "Wren", at: "the Drone" })).toBe("Wren shoots the Drone");
    expect(caption({ verb: "talk", who: "Old Tom" })).toBe("Old Tom talks");
    expect(caption({ verb: "talk", who: "Old Tom", at: "Mira" })).toBe("Old Tom talks to Mira");
    expect(caption({ verb: "ask", who: "Old Tom", at: "Mira" })).toBe("Old Tom asks Mira");
    expect(caption({ verb: "attack", who: "Mira", at: "Wolf" })).toBe("Mira attacks Wolf");
    expect(caption({ verb: "cast", who: "Ilsa", at: "Wolf" })).toBe("Ilsa casts a spell at Wolf");
    expect(caption({ verb: "cast", who: "Ilsa" })).toBe("Ilsa casts a spell");
    expect(caption({ verb: "hurt", who: "Wolf" })).toBe("Wolf is hurt");
    expect(caption({ verb: "flee", who: "Wolf", at: "Mira" })).toBe("Wolf flees from Mira");
    expect(caption({ verb: "punch", who: "Bram", at: "Thug" })).toBe("Bram punches Thug");
    expect(caption({ verb: "cry", who: "Pip" })).toBe("Pip cries");
    expect(caption({ verb: "give", who: "Wren", at: "Pip" })).toBe("Wren gives something to Pip");
    expect(caption({ verb: "stare", who: "Owl", at: "Wren" })).toBe("Owl stares at Wren");
    expect(caption({ verb: "hug", who: "Pip", at: "Wren" })).toBe("Pip hugs Wren");
    expect(caption({ verb: "dance", who: "Pip", at: "Wren" })).toBe("Pip dances with Wren");
    expect(caption({ verb: "??", who: "Pip" })).toBe("Pip reacts");
  });
});

describe("lexicon: actions for the Scene's menu", () => {
  const verbs = (...a: Parameters<typeof actionsFor>) => actionsFor(...a).map((x) => x.verb);

  it("puts the likely thing first and always ends with Look at", () => {
    for (const k of ["hero", "ally", "npc", "enemy", "monster", "item", "chest", "camp", "quest", "animal", "undead", "spirit", "robot", "vehicle", "boss"]) {
      const v = verbs(k, figureFor(k), "fantasy");
      expect(v.length).toBeGreaterThanOrEqual(2);
      expect(v.length).toBeLessThanOrEqual(6);
      expect(v[v.length - 1]).toBe("Look at");
      expect(new Set(v).size).toBe(v.length);
    }
    expect(verbs("npc", figureFor("npc"), "fantasy")[0]).toBe("Talk to");
    expect(verbs("enemy", figureFor("enemy"), "fantasy")[0]).toBe("Attack");
    expect(verbs("chest", figureFor("chest"), "fantasy")[0]).toBe("Open");
  });

  it("offers guns where the era has them, hacking for machines in high tech, taming beasts, banishing the dead", () => {
    expect(verbs("enemy", figureFor("enemy"), "western")).toContain("Shoot");
    expect(verbs("enemy", figureFor("enemy"), "fantasy")).not.toContain("Shoot");
    expect(verbs("enemy", figureFor("enemy"), "fantasy")).toContain("Cast at");
    expect(verbs("enemy", figureFor("robot", "Drone", "security drone"), "cyberpunk")).toContain("Hack");
    expect(verbs("robot", figureFor("robot"), "fantasy")).not.toContain("Hack");
    expect(verbs("animal", figureFor("animal", "Dog", "scruffy dog"), "modern")).toEqual(expect.arrayContaining(["Pet", "Tame"]));
    expect(verbs("undead", figureFor("undead"), "horror")).toContain("Banish");
    expect(verbs("spirit", figureFor("spirit"), "horror")).toContain("Banish");
    expect(verbs("vehicle", figureFor("vehicle", "Taxi", "yellow taxi"), "modern")[0]).toBe("Drive");
    expect(verbs("vehicle", figureFor("vehicle", "Skiff", "patched skiff boat"), "pirate")[0]).toBe("Board");
    expect(verbs("ally", figureFor("ally"), "fantasy")).toContain("Heal");
    expect(verbs("item", figureFor("item"), "fantasy")).toContain("Investigate");
  });
});

import { caption as cap2 } from "./lexicon";
import { expect as ex2, test as t2 } from "vitest";
t2("fire takes 'at' (real model output: act fire Okoro -> Pirate Frigate)", () => {
  ex2(cap2({ verb: "fire", who: "Captain Okoro", at: "Pirate Frigate" })).toBe("Captain Okoro fires at Pirate Frigate");
});
