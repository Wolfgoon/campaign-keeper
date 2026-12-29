// The Scene's dictionary: turns the free words the map keeper writes (a setting, a mood, a token's
// look, a prop, an act verb, an effect) into the fixed things the renderer, the fallback and the
// director know how to draw and stage. Pure data, no three.js, no DOM, so it is cheap to test and
// both engines agree. Anything unknown falls back to something sensible instead of failing: the
// point is that ANY story gets a believable scene.

import type { ActFamily, Archetype, Figure, FxKind, Mood, MoodId, PropKind, PropLight, Style, StyleId, TokenKind } from "./types";

/** Lower-case words of a phrase ("Sci-Fi space station!" -> ["sci", "fi", "scifi", "space", "station"]). */
export function words(s: string | undefined | null): string[] {
  const raw = (s ?? "").toLowerCase().replace(/[’']/g, "").split(/[^a-z0-9]+/).filter(Boolean);
  // Also the joined form of hyphenated / spaced pairs, so "sci-fi" and "post apocalyptic" match.
  const out = [...raw];
  for (let i = 0; i + 1 < raw.length; i++) out.push(raw[i] + raw[i + 1]);
  return out;
}

/** The first table entry any word hits (whole word, or a word that starts with a key of 5+ letters: "dragons", "skeletal"). */
function lookup<T>(ws: string[], table: [string[], T][]): T | undefined {
  for (const [keys, v] of table) {
    for (const w of ws) {
      for (const k of keys) {
        if (w === k || (k.length >= 5 && w.startsWith(k)) || (w.length >= 5 && k.startsWith(w) && k.length - w.length <= 2)) return v;
      }
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// Styles

const STYLES: Record<StyleId, Style> = {
  fantasy: { id: "fantasy", building: "house", roof: "gable", tree: "broadleaf", wallTint: "#d8cdb6", sky: null, fog: null, fogDensity: 1, grade: { tint: "#ffffff", saturation: 1, contrast: 1 }, ambient: "none", stars: false, underwater: false, neon: false },
  scifi: { id: "scifi", building: "module", roof: "flat", tree: "alien", wallTint: "#b8c4d4", sky: { zenith: "#24345a", horizon: "#8fb4d8" }, fog: "#9fb6cc", fogDensity: 0.8, grade: { tint: "#e8f2ff", saturation: 0.9, contrast: 1.08 }, ambient: "motes", stars: false, underwater: false, neon: true },
  space: { id: "space", building: "module", roof: "dome", tree: "alien", wallTint: "#9aa6b8", sky: { zenith: "#000004", horizon: "#0b0d1c" }, fog: "#05060d", fogDensity: 0.35, grade: { tint: "#dfe8ff", saturation: 0.85, contrast: 1.15 }, ambient: "none", stars: true, underwater: false, neon: true },
  modern: { id: "modern", building: "tower", roof: "flat", tree: "broadleaf", wallTint: "#c9c4bc", sky: null, fog: null, fogDensity: 1, grade: { tint: "#fffaf2", saturation: 0.95, contrast: 1.02 }, ambient: "none", stars: false, underwater: false, neon: false },
  cyberpunk: { id: "cyberpunk", building: "tower", roof: "flat", tree: "glow", wallTint: "#5a5f78", sky: { zenith: "#0b0620", horizon: "#4a1d5c" }, fog: "#2a1240", fogDensity: 1.3, grade: { tint: "#ffd2f4", saturation: 1.25, contrast: 1.15 }, ambient: "rain", stars: false, underwater: false, neon: true },
  horror: { id: "horror", building: "manor", roof: "gable", tree: "dead", wallTint: "#8a8478", sky: { zenith: "#14161c", horizon: "#4c4e52" }, fog: "#3a3c40", fogDensity: 1.8, grade: { tint: "#cfd8d0", saturation: 0.55, contrast: 1.12 }, ambient: "dust", stars: false, underwater: false, neon: false },
  western: { id: "western", building: "shack", roof: "flat", tree: "dead", wallTint: "#c49a6c", sky: { zenith: "#3f7cc0", horizon: "#f2c98e" }, fog: "#e8c79a", fogDensity: 0.8, grade: { tint: "#fff0d6", saturation: 1.05, contrast: 1.05 }, ambient: "dust", stars: false, underwater: false, neon: false },
  pirate: { id: "pirate", building: "shack", roof: "gable", tree: "palm", wallTint: "#b58a5c", sky: { zenith: "#2f7fd6", horizon: "#bfe6f2" }, fog: null, fogDensity: 0.8, grade: { tint: "#fff8ea", saturation: 1.15, contrast: 1.02 }, ambient: "none", stars: false, underwater: false, neon: false },
  steampunk: { id: "steampunk", building: "manor", roof: "dome", tree: "broadleaf", wallTint: "#b07a4a", sky: { zenith: "#5a5048", horizon: "#c8a27a" }, fog: "#a08668", fogDensity: 1.3, grade: { tint: "#ffe2bc", saturation: 0.9, contrast: 1.06 }, ambient: "dust", stars: false, underwater: false, neon: false },
  postapoc: { id: "postapoc", building: "shack", roof: "flat", tree: "dead", wallTint: "#8d8170", sky: { zenith: "#6b6a58", horizon: "#c9b98e" }, fog: "#a89c7c", fogDensity: 1.4, grade: { tint: "#f2e6c8", saturation: 0.7, contrast: 1.08 }, ambient: "dust", stars: false, underwater: false, neon: false },
  underwater: { id: "underwater", building: "adobe", roof: "dome", tree: "coral", wallTint: "#8fb6b0", sky: { zenith: "#03243a", horizon: "#0d6b86" }, fog: "#0c5a72", fogDensity: 2.2, grade: { tint: "#a8e6ff", saturation: 0.95, contrast: 1 }, ambient: "bubbles", stars: false, underwater: true, neon: false },
  arctic: { id: "arctic", building: "igloo", roof: "dome", tree: "pine", wallTint: "#e8f0f8", sky: { zenith: "#6b8fbf", horizon: "#dfeaf5" }, fog: "#dce6f0", fogDensity: 1.2, grade: { tint: "#eef6ff", saturation: 0.85, contrast: 1 }, ambient: "snowfall", stars: false, underwater: false, neon: false },
  desert: { id: "desert", building: "adobe", roof: "flat", tree: "palm", wallTint: "#e0bf8c", sky: { zenith: "#3a7fd0", horizon: "#f5dcaa" }, fog: "#efd6a8", fogDensity: 0.9, grade: { tint: "#fff1d8", saturation: 1.05, contrast: 1.04 }, ambient: "dust", stars: false, underwater: false, neon: false },
  jungle: { id: "jungle", building: "hut", roof: "gable", tree: "jungle", wallTint: "#a88d62", sky: { zenith: "#3c86b8", horizon: "#cfe6cf" }, fog: "#9fbf9a", fogDensity: 1.5, grade: { tint: "#f0ffe8", saturation: 1.2, contrast: 1 }, ambient: "fireflies", stars: false, underwater: false, neon: false },
  fey: { id: "fey", building: "hut", roof: "curved", tree: "glow", wallTint: "#d8c8f0", sky: { zenith: "#4a3a8c", horizon: "#f0b8e0" }, fog: "#c8a8e8", fogDensity: 1.1, grade: { tint: "#f8e8ff", saturation: 1.3, contrast: 1 }, ambient: "fireflies", stars: false, underwater: false, neon: false },
  infernal: { id: "infernal", building: "tower", roof: "none", tree: "dead", wallTint: "#5a2a22", sky: { zenith: "#1a0404", horizon: "#b8401a" }, fog: "#5a1a0c", fogDensity: 1.4, grade: { tint: "#ffc8a8", saturation: 1.15, contrast: 1.15 }, ambient: "embers", stars: false, underwater: false, neon: false },
  celestial: { id: "celestial", building: "tower", roof: "dome", tree: "glow", wallTint: "#f5f0e0", sky: { zenith: "#8ab8f0", horizon: "#fff4d8" }, fog: "#fff6e0", fogDensity: 1, grade: { tint: "#fffaf0", saturation: 0.9, contrast: 0.95 }, ambient: "motes", stars: false, underwater: false, neon: false },
  eastern: { id: "eastern", building: "pagoda", roof: "curved", tree: "broadleaf", wallTint: "#d8b890", sky: null, fog: null, fogDensity: 1, grade: { tint: "#fff6ee", saturation: 1.05, contrast: 1 }, ambient: "none", stars: false, underwater: false, neon: false },
};

const STYLE_WORDS: [string[], StyleId][] = [
  [["space", "spaceship", "starship", "spacestation", "orbit", "orbital", "asteroid", "vacuum", "zerog", "moonbase", "nebula", "galaxy", "galactic"], "space"],
  [["cyberpunk", "cyber", "neon", "dystopia", "dystopian", "megacity", "hacker", "netrunner", "corpo", "synthwave"], "cyberpunk"],
  [["scifi", "science", "futuristic", "future", "robot", "android", "laser", "alien", "colony", "lab", "laboratory", "starport", "mech", "hightech", "station"], "scifi"],
  [["underwater", "undersea", "seafloor", "seabed", "ocean", "reef", "abyss", "atlantis", "submarine", "merfolk", "coral"], "underwater"],
  [["postapocalyptic", "postapoc", "apocalypse", "apocalyptic", "wasteland", "fallout", "ruined", "nuclear", "radioactive", "zombie", "zombies", "scavenger"], "postapoc"],
  [["horror", "haunted", "gothic", "creepy", "cursed", "graveyard", "cemetery", "crypt", "asylum", "victorian", "vampire", "eldritch", "lovecraftian", "nightmare", "ghostly"], "horror"],
  [["cyber"], "cyberpunk"],
  [["western", "wildwest", "frontier", "cowboy", "saloon", "outlaw", "ranch", "gunslinger", "sheriff"], "western"],
  [["pirate", "pirates", "buccaneer", "caribbean", "galleon", "ship", "deck", "island", "tropical", "harbor", "harbour", "port", "corsair"], "pirate"],
  [["steampunk", "clockwork", "airship", "brass", "industrial", "factory", "foundry", "gaslight", "victorianera"], "steampunk"],
  [["arctic", "frozen", "tundra", "glacier", "ice", "icy", "polar", "winter", "snowy", "frost"], "arctic"],
  [["desert", "dune", "dunes", "sand", "sands", "oasis", "egypt", "egyptian", "pyramid", "sahara", "arabian", "bazaar", "canyon", "mesa"], "desert"],
  [["jungle", "rainforest", "tropics", "amazon", "aztec", "mayan", "swampland"], "jungle"],
  [["fey", "feywild", "fairy", "faerie", "fae", "enchanted", "dreamlike", "dream", "magical", "mushroom", "sylvan", "elven"], "fey"],
  [["hell", "hellish", "infernal", "demonic", "abyssal", "underworld", "inferno", "volcanic", "volcano", "lava", "brimstone"], "infernal"],
  [["heaven", "heavenly", "celestial", "divine", "holy", "angelic", "paradise", "cloud", "clouds", "olympus", "astral"], "celestial"],
  [["eastern", "japan", "japanese", "samurai", "ninja", "shogun", "china", "chinese", "dynasty", "wuxia", "pagoda", "korea", "korean", "feudal"], "eastern"],
  [["modern", "city", "urban", "contemporary", "office", "police", "suburb", "suburban", "street", "streets", "downtown", "mall", "highway", "apartment", "school", "hospital", "noir", "detective", "spy"], "modern"],
  [["fantasy", "medieval", "kingdom", "castle", "village", "tavern", "dungeon", "knight", "wizard", "elf", "dwarf", "dragon"], "fantasy"],
];

/**
 * The world's look. `setting` is the model's own words; when it's empty the area's name and the
 * ground it's made of decide (lots of metal/hull -> space, coral/seabed -> underwater…).
 */
export function styleFor(setting?: string, areaName?: string, ground?: Record<string, number>): Style {
  const id = lookup(words(setting), STYLE_WORDS) ?? lookup(words(areaName), STYLE_WORDS) ?? fromGround(ground) ?? "fantasy";
  return { ...STYLES[id], grade: { ...STYLES[id].grade }, sky: STYLES[id].sky && { ...STYLES[id].sky! } };
}

function fromGround(g?: Record<string, number>): StyleId | undefined {
  if (!g) return undefined;
  const n = (k: string) => g[k] ?? 0;
  const total = Object.values(g).reduce((a, b) => a + b, 0) || 1;
  const share = (...ks: string[]) => ks.reduce((a, k) => a + n(k), 0) / total;
  if (share("space") > 0.2) return "space";
  if (share("coral", "seabed") > 0.25) return "underwater";
  if (share("metal", "hull", "machine", "glass") > 0.15) return "scifi";
  if (share("asphalt", "concrete") > 0.15) return "modern";
  if (share("dunes") > 0.25) return "desert";
  if (share("ice", "snow") > 0.4) return "arctic";
  if (share("jungle") > 0.2) return "jungle";
  if (share("grave") > 0.04) return "horror";
  if (share("lava", "ash") > 0.25) return "infernal";
  return undefined;
}

export function allStyles(): StyleId[] {
  return Object.keys(STYLES) as StyleId[];
}

// ---------------------------------------------------------------------------------------------
// Moods

const MOODS: Record<MoodId, Mood> = {
  neutral: { id: "neutral", grade: { tint: "#ffffff", saturation: 1, contrast: 1 }, pace: 1, shake: 0.3, framing: "normal" },
  calm: { id: "calm", grade: { tint: "#fff8ee", saturation: 1, contrast: 0.97 }, pace: 0.8, shake: 0.15, framing: "wide" },
  tense: { id: "tense", grade: { tint: "#eef2f6", saturation: 0.85, contrast: 1.1 }, pace: 1.15, shake: 0.5, framing: "push" },
  eerie: { id: "eerie", grade: { tint: "#d8f0e4", saturation: 0.6, contrast: 1.08 }, pace: 0.75, shake: 0.2, framing: "push" },
  epic: { id: "epic", grade: { tint: "#fff0d8", saturation: 1.15, contrast: 1.12 }, pace: 1.1, shake: 0.7, framing: "low" },
  sad: { id: "sad", grade: { tint: "#dfe6f2", saturation: 0.55, contrast: 0.95 }, pace: 0.7, shake: 0.1, framing: "push" },
  joyful: { id: "joyful", grade: { tint: "#fff6e0", saturation: 1.25, contrast: 1.02 }, pace: 1.1, shake: 0.2, framing: "wide" },
  romantic: { id: "romantic", grade: { tint: "#ffe6ec", saturation: 1.1, contrast: 0.95 }, pace: 0.75, shake: 0.1, framing: "push" },
  mysterious: { id: "mysterious", grade: { tint: "#e4e0ff", saturation: 0.8, contrast: 1.05 }, pace: 0.85, shake: 0.2, framing: "push" },
  chaotic: { id: "chaotic", grade: { tint: "#fff0e8", saturation: 1.15, contrast: 1.15 }, pace: 1.35, shake: 1, framing: "handheld" },
};

const MOOD_WORDS: [string[], MoodId][] = [
  [["calm", "peaceful", "quiet", "serene", "relaxed", "restful", "safe", "cozy", "cosy"], "calm"],
  [["tense", "tension", "danger", "dangerous", "suspense", "suspenseful", "nervous", "uneasy", "standoff", "anxious", "stealth"], "tense"],
  [["eerie", "creepy", "spooky", "haunting", "ominous", "dread", "unsettling", "horror", "scary", "sinister"], "eerie"],
  [["epic", "heroic", "triumphant", "glorious", "grand", "battle", "climax", "climactic", "awe", "majestic"], "epic"],
  [["sad", "somber", "sombre", "grief", "grim", "melancholy", "tragic", "mournful", "gloomy", "bleak", "hopeless"], "sad"],
  [["joyful", "happy", "festive", "cheerful", "celebration", "party", "fun", "merry", "playful", "lighthearted", "victory"], "joyful"],
  [["romantic", "tender", "love", "intimate", "warm", "loving"], "romantic"],
  [["mysterious", "mystery", "curious", "strange", "enigmatic", "magical", "wonder", "secret", "dreamy"], "mysterious"],
  [["chaotic", "chaos", "frantic", "panic", "wild", "frenzy", "desperate", "action", "chase", "urgent"], "chaotic"],
];

export function moodFor(mood?: string): Mood {
  const id = lookup(words(mood), MOOD_WORDS) ?? "neutral";
  return { ...MOODS[id], grade: { ...MOODS[id].grade } };
}

// ---------------------------------------------------------------------------------------------
// Figures (how a token looks when it has no art, and how big it stands)

const KIND_COLOR: Record<string, string> = {
  hero: "#3b82f6", ally: "#22c55e", npc: "#eab308", enemy: "#ef4444", monster: "#a21caf", item: "#f59e0b", chest: "#b45309",
  camp: "#f97316", quest: "#facc15", animal: "#a16207", undead: "#9ca3af", spirit: "#93c5fd", robot: "#94a3b8", vehicle: "#64748b", boss: "#7f1d1d",
};

const KIND_BODY: Record<string, Archetype> = {
  hero: "humanoid", ally: "humanoid", npc: "humanoid", enemy: "humanoid", monster: "humanoid", item: "object", chest: "chest",
  camp: "camp", quest: "flag", animal: "quadruped", undead: "skeleton", spirit: "ghost", robot: "robot", vehicle: "vehicle", boss: "giant",
};

const BODY_WORDS: [string[], Archetype][] = [
  [["dragon", "dragons", "wyvern", "wyrm", "drake", "griffin", "gryphon", "manticore", "pegasus", "phoenix", "chimera", "hippogriff"], "winged"],
  [["bird", "birds", "crow", "raven", "hawk", "eagle", "owl", "parrot", "seagull", "gull", "bat", "bats", "harpy", "vulture", "pigeon"], "bird"],
  [["spider", "spiders", "arachnid", "scorpion", "crab", "tarantula"], "spider"],
  [["insect", "beetle", "ant", "ants", "wasp", "bee", "bees", "mantis", "locust", "swarm", "fly", "flies", "centipede", "worm", "larva", "bug", "bugs"], "insect"],
  [["snake", "serpent", "naga", "eel", "basilisk", "hydra", "wurm", "sandworm", "tentacle", "tentacles", "kraken", "leviathan", "lamia"], "serpent"],
  [["fish", "shark", "sharks", "whale", "dolphin", "piranha", "squid", "octopus", "jellyfish", "ray", "mermaid", "merfolk", "merman"], "fish"],
  [["slime", "ooze", "jelly", "blob", "pudding", "amoeba", "goo", "cube"], "blob"],
  [["ghost", "ghosts", "spirit", "phantom", "specter", "spectre", "wraith", "banshee", "shade", "poltergeist", "apparition", "wisp", "soul", "hologram", "holographic"], "ghost"],
  [["skeleton", "skeletal", "lich", "bones", "bony", "mummy", "zombie", "zombies", "ghoul", "revenant", "corpse", "undead", "draugr", "wight"], "skeleton"],
  [["drone", "drones", "probe", "turret", "orb", "sentry", "satellite", "camera"], "drone"],
  [["robot", "robots", "android", "droid", "cyborg", "mech", "automaton", "golem", "construct", "machine", "bot", "synth", "mecha", "warforged", "clockwork"], "robot"],
  [["spaceship", "starship", "shuttle", "fighter", "ship", "boat", "galleon", "submarine", "airship", "canoe", "raft", "yacht", "sailboat"], "ship"],
  [["car", "cars", "truck", "van", "bus", "tank", "wagon", "cart", "carriage", "motorcycle", "bike", "bicycle", "jeep", "train", "taxi", "hovercar", "buggy", "chariot", "sled"], "vehicle"],
  [["treant", "ent", "dryad", "plant", "vine", "vines", "shambling", "fungus", "mushroom", "myconid", "flower", "tree"], "plant"],
  [["giant", "giants", "titan", "ogre", "troll", "cyclops", "colossus", "colossal", "behemoth", "juggernaut", "minotaur", "yeti", "ettin"], "giant"],
  [["wolf", "wolves", "dog", "dogs", "hound", "hounds", "horse", "horses", "bear", "bears", "cat", "cats", "lion", "tiger", "panther", "boar", "deer", "stag", "goat", "cow", "ox", "bull", "sheep", "pig", "rat", "rats", "fox", "elk", "camel", "mule", "pony", "warg", "hyena", "lizard", "crocodile", "alligator", "raptor", "dinosaur", "rex", "beast", "unicorn", "elephant", "rhino", "mammoth", "frog", "toad", "turtle", "tortoise", "badger", "rabbit", "mouse", "squirrel", "monkey", "ape", "gorilla"], "quadruped"],
  [["child", "kid", "boy", "girl", "halfling", "hobbit", "gnome", "goblin", "goblins", "kobold", "imp", "fairy", "pixie", "sprite", "dwarf", "leprechaun", "toddler", "urchin"], "small"],
  [["chest", "trunk", "lockbox", "coffer", "safe"], "chest"],
  [["tent", "campfire", "camp", "bonfire"], "camp"],
  [["flag", "banner", "marker", "waypoint", "beacon", "objective"], "flag"],
  [["sword", "dagger", "amulet", "ring", "potion", "scroll", "key", "gem", "jewel", "orb", "crystal", "book", "tome", "map", "artifact", "relic", "coin", "coins", "gold", "letter", "idol", "skull", "crown", "statue", "device", "datapad", "gun", "rifle", "pistol", "box", "package", "bag", "pouch", "bottle", "lamp", "lantern", "chalice", "egg"], "object"],
];

const SIZE_WORDS: [string[], number][] = [
  [["colossal", "gargantuan", "titanic", "enormous", "immense", "kaiju", "mountainous"], 3.2],
  [["huge", "giant", "towering", "massive", "gigantic", "vast"], 2.3],
  [["large", "big", "great", "hulking", "tall", "burly", "heavy", "bulky", "broad"], 1.45],
  [["small", "little", "short", "young", "lesser", "petite", "slight", "baby", "juvenile"], 0.72],
  [["tiny", "minuscule", "miniature", "wee", "itty", "teeny", "hatchling"], 0.45],
];

const BODY_SCALE: Partial<Record<Archetype, number>> = {
  winged: 2.2, giant: 2.1, quadruped: 0.85, serpent: 1.3, spider: 0.9, insect: 0.55, bird: 0.5, blob: 0.8, small: 0.7,
  drone: 0.55, vehicle: 1.6, ship: 2.4, fish: 0.8, plant: 1.3, object: 0.55, chest: 0.6, camp: 1, flag: 1.1, robot: 1.05,
};

const COLORS: [string[], string][] = [
  [["red", "crimson", "scarlet", "blood", "bloody", "ruby", "cherry"], "#d12a2a"],
  [["orange", "amber", "rust", "copper", "tangerine"], "#e0761e"],
  [["yellow", "golden", "gold", "blonde", "blond", "sunny"], "#e8c22e"],
  [["green", "emerald", "jade", "olive", "lime", "moss", "mossy", "verdant"], "#2f9e44"],
  [["teal", "turquoise", "cyan", "aqua"], "#1fb5b0"],
  [["blue", "azure", "sapphire", "cobalt", "navy", "indigo"], "#2f62d8"],
  [["purple", "violet", "lavender", "amethyst", "plum", "magenta", "mauve"], "#8a3fd1"],
  [["pink", "rose", "rosy", "fuchsia"], "#e86aa8"],
  [["brown", "tan", "chestnut", "bronze", "earthen", "leather", "wooden"], "#8a5a32"],
  [["black", "dark", "shadow", "shadowy", "obsidian", "ebony", "onyx", "inky", "jet"], "#25222a"],
  [["white", "pale", "ivory", "snowy", "bone", "pearl", "alabaster"], "#ece8e0"],
  [["grey", "gray", "silver", "steel", "iron", "metal", "metallic", "chrome", "ashen", "stone"], "#9aa2ac"],
];

const GLOW_WORDS: [string[], string][] = [
  [["fire", "fiery", "flaming", "burning", "blazing", "molten", "lava", "infernal", "ember"], "#ff7a22"],
  [["ghostly", "spectral", "ethereal", "translucent", "spirit", "phantom", "frost", "icy", "frozen"], "#a8d8ff"],
  [["glowing", "radiant", "shining", "luminous", "holy", "divine", "celestial", "angelic", "golden"], "#ffe28a"],
  [["neon", "holographic", "hologram", "electric", "cyber", "plasma", "laser"], "#3ef0ff"],
  [["arcane", "magic", "magical", "enchanted", "mystic", "eldritch", "cursed", "void"], "#c08aff"],
  [["toxic", "poison", "poisonous", "radioactive", "acid", "acidic", "venomous", "putrid"], "#8cff4a"],
];

const GEAR: [string[], string][] = [
  [["sword", "blade", "longsword", "katana", "saber", "sabre", "scimitar", "cutlass", "rapier", "dagger", "knife"], "sword"],
  [["axe", "hammer", "mace", "club", "warhammer", "maul", "flail"], "sword"],
  [["staff", "wand", "rod", "scepter", "sceptre", "cane"], "staff"],
  [["spear", "lance", "halberd", "trident", "pike", "polearm"], "staff"],
  [["bow", "crossbow", "longbow", "archer", "ranger"], "bow"],
  [["gun", "guns", "pistol", "rifle", "blaster", "revolver", "shotgun", "musket", "flintlock", "laser", "gunslinger", "sniper"], "gun"],
  [["shield", "buckler"], "shield"],
  [["cloak", "cape", "mantle"], "cloak"],
  [["hood", "hooded", "cowl"], "hood"],
  [["hat", "helmet", "helm", "cap", "tricorn", "stetson", "bonnet", "turban"], "hat"],
  [["crown", "tiara", "circlet", "king", "queen", "prince", "princess", "royal", "emperor", "empress"], "crown"],
  [["wings", "winged", "angel", "angelic", "feathered"], "wings"],
  [["horns", "horned", "demon", "devil", "fiend", "tiefling", "minotaur"], "horns"],
  [["tail", "tailed"], "tail"],
  [["armor", "armour", "armored", "armoured", "plate", "knight", "paladin", "soldier", "guard", "trooper", "warrior"], "armor"],
  [["robe", "robes", "robed", "wizard", "mage", "priest", "monk", "cultist", "sorcerer", "witch", "warlock", "nun"], "robe"],
];

/** A token's figure from its kind, name and look. The name helps when there's no look ("Goblin Chief", "Robot 7"). */
export function figureFor(kind: TokenKind | string, name = "", look = ""): Figure {
  const lw = words(look);
  const nw = words(name);
  const both = [...lw, ...nw];
  let body = lookup(lw, BODY_WORDS) ?? lookup(nw, BODY_WORDS) ?? KIND_BODY[kind] ?? "humanoid";
  // Kinds that are places or things keep their shape unless the look clearly says otherwise.
  if ((kind === "chest" || kind === "camp" || kind === "quest") && !lookup(lw, BODY_WORDS)) body = KIND_BODY[kind];
  if (kind === "undead" && body === "humanoid") body = "skeleton";
  if (kind === "spirit" && body === "humanoid") body = "ghost";
  if (kind === "robot" && body === "humanoid") body = "robot";
  let scale = BODY_SCALE[body] ?? 1;
  const sized = lookup(lw, SIZE_WORDS) ?? lookup(nw, SIZE_WORDS);
  if (sized !== undefined) scale *= sized;
  if (kind === "boss") scale = Math.max(scale * 1.3, 1.6);
  scale = Math.min(3.5, Math.max(0.35, scale));
  const color = lookup(lw, COLORS) ?? lookup(nw, COLORS) ?? KIND_COLOR[kind] ?? "#cccccc";
  // The accent is the second colour word, else a darker take on the kind colour.
  const second = lw.map((w) => lookup([w], COLORS)).filter(Boolean).find((c) => c !== color);
  const accent = second ?? KIND_COLOR[kind] ?? "#444444";
  let glow = lookup(both, GLOW_WORDS) ?? null;
  if (!glow && kind === "spirit") glow = "#a8d8ff";
  const gear: string[] = [];
  for (const w of lw) {
    const g = lookup([w], GEAR);
    if (g && !gear.includes(g)) gear.push(g);
  }
  if (body === "winged" && !gear.includes("wings")) gear.push("wings");
  const floats = body === "ghost" || body === "drone" || body === "bird" || words(look).some((w) => ["flying", "hovering", "floating", "levitating", "airborne", "soaring"].includes(w));
  return { body, scale, color, accent, glow, gear, floats };
}

// ---------------------------------------------------------------------------------------------
// Props

const PROP_WORDS: [string[], PropKind][] = [
  [["table", "desk", "workbench", "dinnertable", "operatingtable"], "table"],
  [["chair", "stool", "seat", "armchair", "sofa", "couch"], "chair"],
  [["bench", "pew", "pews"], "bench"],
  [["bed", "bunk", "cot", "hammock", "coffin", "sarcophagus"], "bed"],
  [["barrel", "barrels", "keg", "cask"], "barrel"],
  [["crate", "crates", "box", "boxes", "cargo", "container", "supplies", "chest", "trunk", "coffer", "strongbox"], "crate"],
  [["statue", "idol", "monument", "bust", "gargoyle", "obelisk", "totem"], "statue"],
  [["altar", "shrine", "pedestal", "plinth", "dais", "lectern"], "altar"],
  [["fire", "campfire", "bonfire", "firepit", "pyre", "hearth", "fireplace", "brazier"], "fire"],
  [["torch", "torches", "sconce"], "torch"],
  [["lamp", "lantern", "streetlamp", "streetlight", "lamppost", "light", "chandelier"], "lamp"],
  [["candle", "candles", "candelabra"], "candle"],
  [["fountain"], "fountain"],
  [["well"], "well"],
  [["throne"], "throne"],
  [["console", "terminal", "computer", "controlpanel", "panel", "keyboard", "server", "servers", "controls", "dashboard", "cockpit"], "console"],
  [["screen", "monitor", "tv", "television", "billboard", "display", "viewscreen"], "screen"],
  [["hologram", "holo", "projection", "holotable"], "hologram"],
  [["car", "cars", "truck", "van", "taxi", "jeep", "bus", "hovercar", "vehicle", "motorcycle", "bike"], "car"],
  [["cart", "wagon", "carriage", "wheelbarrow", "stagecoach"], "cart"],
  [["boat", "rowboat", "canoe", "raft", "ship", "skiff", "dinghy"], "boat"],
  [["tent", "tents", "pavilion", "yurt", "teepee"], "tent"],
  [["sign", "signpost", "noticeboard", "board", "poster", "plaque"], "sign"],
  [["bones", "skull", "skulls", "skeleton", "remains", "corpse", "body", "carcass"], "bones"],
  [["cage", "cell", "bars", "jail", "pen"], "cage"],
  [["anvil", "forge", "smithy"], "anvil"],
  [["cauldron", "pot", "kettle", "stewpot"], "cauldron"],
  [["bush", "bushes", "shrub", "shrubs", "thicket", "cactus", "cacti", "saguaro", "fern", "ferns"], "bush"],
  [["banner", "flag", "flags", "tapestry", "pennant", "standard"], "banner"],
  [["pipe", "pipes", "conduit", "vent", "chimney"], "pipe"],
  [["tank", "vat", "tanks", "silo", "cylinder", "capsule", "pod", "cryopod", "generator", "reactor"], "tank"],
  [["portal", "gate", "gateway", "rift", "vortex", "stargate", "teleporter", "warpgate"], "portal"],
  [["counter", "bar", "stall", "booth", "shopcounter", "kiosk", "market"], "counter"],
  [["cannon", "cannons", "ballista", "catapult", "turret", "artillery"], "cannon"],
  [["debris", "wreck", "wreckage", "junk", "scrap", "trash", "garbage", "rubble"], "debris"],
  [["vase", "urn", "jar", "amphora", "pottery"], "vase"],
  [["rug", "carpet", "mat", "pentagram", "circle", "summoningcircle", "runes", "sigil"], "rug"],
  [["stairs", "staircase", "steps", "ladder", "stairway"], "stairs"],
  [["bookcase", "bookshelf", "bookshelves", "shelf", "shelves", "library", "cabinet", "wardrobe", "locker", "lockers"], "bookcase"],
  [["stalagmite", "stalagmites", "stalactite", "spike", "spikes"], "stalagmite"],
  [["log", "logs", "stump", "firewood", "woodpile"], "log"],
  [["tree", "oak", "willow", "birch"], "tree"],
  [["pine", "fir", "spruce", "conifer"], "pine"],
  [["palm", "palmtree"], "palm"],
  [["deadtree", "snag"], "deadtree"],
  [["mushroom", "mushrooms", "toadstool", "fungus", "fungi"], "mushroom"],
  [["rock", "rocks", "boulder", "boulders", "stone", "stones"], "rock"],
  [["crystal", "crystals", "geode", "gem"], "crystal"],
  [["coral"], "coral"],
  [["kelp", "seaweed"], "kelp"],
  [["pillar", "column", "pillars", "columns", "post"], "pillar"],
  [["grave", "gravestone", "tombstone", "headstone", "tomb", "crypt"], "grave"],
  [["fence", "railing", "barricade", "barrier", "palisade"], "fence"],
  [["machine", "machinery", "engine", "robotarm", "press", "loom", "mill"], "machine"],
  [["flower", "flowers", "flowerbed", "garden", "roses"], "flower"],
];

/** The model's prop word ("red banner", "Computer", "bonfire") -> what to draw, plus a tint from colour words. */
export function propFor(word: string): { kind: PropKind; tint?: string } {
  const ws = words(word);
  const kind = lookup(ws, PROP_WORDS) ?? "thing";
  const tint = lookup(ws, COLORS);
  return tint ? { kind, tint } : { kind };
}

const LIGHTS: Partial<Record<PropKind, PropLight>> = {
  fire: { color: "#ff8a2a", radius: 6, flicker: true },
  torch: { color: "#ffa040", radius: 4.5, flicker: true },
  candle: { color: "#ffc070", radius: 2.5, flicker: true },
  lamp: { color: "#ffd890", radius: 5, flicker: false },
  lavaglow: { color: "#ff5a1a", radius: 3, flicker: true },
  acidglow: { color: "#7cff3a", radius: 3, flicker: true },
  portal: { color: "#b070ff", radius: 6, flicker: false },
  hologram: { color: "#40e8ff", radius: 4, flicker: true },
  console: { color: "#50c8ff", radius: 2.5, flicker: false },
  screen: { color: "#8ad0ff", radius: 3, flicker: false },
  crystal: { color: "#8ae0ff", radius: 3.5, flicker: false },
  mushroom: { color: "#b0ff9a", radius: 1.8, flicker: false },
  cauldron: { color: "#7cff6a", radius: 2.5, flicker: true },
  anvil: { color: "#ff7a2a", radius: 2, flicker: true },
  fountain: { color: "#bfe8ff", radius: 1.5, flicker: false },
};

export function lightOf(kind: PropKind): PropLight | undefined {
  return LIGHTS[kind];
}

// ---------------------------------------------------------------------------------------------
// Acts

const FAMILY_WORDS: [string[], ActFamily][] = [
  [["talk", "say", "says", "speak", "speaks", "ask", "asks", "tell", "tells", "reply", "replies", "answer", "whisper", "whispers", "chat", "greet", "greets", "explain", "warn", "warns", "argue", "plead", "beg", "bargain", "haggle", "negotiate", "persuade", "lie", "joke", "flirt", "call", "order", "command", "pray", "read", "murmur", "mutter", "introduce"], "talk"],
  [["shout", "shouts", "yell", "yells", "scream", "screams", "roar", "roars", "howl", "growl", "threaten", "taunt", "intimidate", "bellow", "cry", "warcry", "rally", "curse"], "shout"],
  [["attack", "attacks", "hit", "hits", "strike", "strikes", "slash", "stab", "punch", "kick", "bite", "claw", "swing", "smash", "charge", "tackle", "fight", "grapple", "lunge", "stomp", "crush", "maul", "headbutt", "bash", "cut", "slam", "ram", "pounce", "gore", "sting", "whip"], "attack"],
  [["shoot", "shoots", "fire", "fires", "snipe", "blast", "zap", "aim", "volley", "gun", "launch"], "shoot"],
  [["throw", "throws", "hurl", "toss", "lob", "fling", "pitch"], "throw"],
  [["cast", "casts", "spell", "conjure", "enchant", "hex", "curse", "channel", "invoke", "incant", "charm", "bless", "smite", "fireball", "magic", "ritual", "hack", "hacks", "scan", "scans"], "cast"],
  [["heal", "heals", "cure", "mend", "bandage", "revive", "restore", "patch", "tend", "soothe", "medic"], "heal"],
  [["defend", "defends", "block", "blocks", "parry", "guard", "guards", "shield", "protect", "protects", "brace", "cover", "dodge", "dodges", "evade", "duck"], "defend"],
  [["hurt", "wounded", "wound", "injured", "bleed", "bleeds", "stagger", "staggers", "flinch", "burn", "burned", "poisoned", "stunned", "struck", "damaged"], "hurt"],
  [["fall", "falls", "trip", "trips", "collapse", "collapses", "faint", "faints", "knocked", "slip", "knockdown"], "fall"],
  [["die", "dies", "killed", "slain", "perish", "perishes", "dead", "death", "destroyed"], "die"],
  [["rise", "rises", "stand", "stands", "getup", "awaken", "awakens", "wake", "wakes", "resurrect", "reanimate", "recover"], "rise"],
  [["flee", "flees", "run", "runs", "escape", "escapes", "retreat", "retreats", "bolt", "scatter"], "flee"],
  [["move", "moves", "walk", "walks", "go", "goes", "approach", "approaches", "follow", "enter", "enters", "leave", "climb", "climbs", "jump", "jumps", "leap", "swim", "fly", "flies", "ride", "rides", "drive", "drives", "dash", "rush", "step", "advance", "arrive", "arrives", "march", "travel", "board", "land", "lands"], "move"],
  [["sneak", "sneaks", "hide", "hides", "creep", "creeps", "stalk", "lurk", "skulk", "steal", "pickpocket", "spy", "eavesdrop", "ambush", "prowl"], "sneak"],
  [["use", "uses", "activate", "pull", "push", "press", "turn", "operate", "repair", "fix", "build", "craft", "work", "lockpick", "pick", "search", "searches", "examine", "inspect", "investigate", "study", "dig", "plant", "write", "play", "pour", "light", "lights", "type", "install", "load"], "use"],
  [["open", "opens", "unlock", "unlocks", "unseal", "loot", "loots", "break", "kickopen", "pry"], "open"],
  [["give", "gives", "hand", "hands", "offer", "offers", "trade", "trades", "pay", "pays", "sell", "buy", "buys", "share", "deliver", "show", "shows", "take", "takes", "grab", "grabs", "steal", "receive", "accept", "catch", "pickup"], "give"],
  [["celebrate", "celebrates", "cheer", "cheers", "dance", "dances", "laugh", "laughs", "sing", "sings", "toast", "clap", "applaud", "hug", "hugs", "kiss", "kisses", "embrace", "highfive", "smile", "smiles", "grin", "party", "rejoice", "play"], "celebrate"],
  [["grieve", "grieves", "weep", "weeps", "sob", "sobs", "mourn", "mourns", "despair", "sigh", "sighs", "cower", "cowers", "tremble", "trembles", "shiver", "beg", "slump"], "grieve"],
  [["bow", "bows", "kneel", "kneels", "salute", "salutes", "curtsy", "nod", "nods", "worship", "surrender", "yield", "submit"], "bow"],
  [["summon", "summons", "call", "raise", "conjures", "spawn", "spawns", "deploy", "deploys", "unleash", "release"], "summon"],
  [["vanish", "vanishes", "disappear", "disappears", "teleport", "teleports", "blink", "fade", "fades", "cloak", "cloaks", "invisible", "warp", "warps", "beam"], "vanish"],
  [["appear", "appears", "emerge", "emerges", "materialize", "materialise", "arrive", "spawn", "burst", "reveal", "reveals"], "appear"],
  [["transform", "transforms", "shapeshift", "morph", "morphs", "change", "changes", "mutate", "mutates", "polymorph", "become", "becomes", "turninto", "evolve"], "transform"],
  [["explode", "explodes", "detonate", "detonates", "blowup", "erupt", "erupts", "selfdestruct", "burst"], "explode"],
  [["sleep", "sleeps", "rest", "rests", "nap", "camp", "meditate", "meditates", "sit", "sits", "lie", "lies", "relax", "wait", "waits"], "sleep"],
  [["eat", "eats", "drink", "drinks", "feast", "feasts", "sip", "sips", "chew", "devour", "devours", "dine", "quaff", "gulp"], "eat"],
  [["emote", "gesture", "gestures", "point", "points", "wave", "waves", "shrug", "shrugs", "stare", "stares", "look", "looks", "watch", "watches", "glare", "glares", "frown", "listen", "think", "react", "gasp", "panic", "freeze", "pause", "nudge"], "emote"],
];

/** Group any verb the model wrote into a family the engines know how to stage. */
export function familyOf(verb: string): ActFamily {
  const w = words(verb);
  return lookup(w, FAMILY_WORDS) ?? "emote";
}

/** The effect an act implies on its own (none for most). */
export function actFx(family: ActFamily, verb: string): FxKind | null {
  const w = words(verb);
  if (family === "cast") {
    const f = lookup(w, FX_WORDS);
    return f ?? "magic";
  }
  if (family === "heal") return "heal";
  if (family === "explode") return "explosion";
  if (family === "summon") return "portal";
  if (family === "vanish" || family === "appear" || family === "transform") return "flash";
  if (family === "die") return "smoke";
  if (family === "shoot") return "sparks";
  return null;
}

const FX_WORDS: [string[], FxKind][] = [
  [["explosion", "explode", "explodes", "blast", "bomb", "boom", "detonation", "grenade", "kaboom", "missile", "rocket"], "explosion"],
  [["fire", "flame", "flames", "burn", "burning", "fireball", "inferno", "blaze", "ignite", "flamethrower"], "fire"],
  [["smoke", "dust", "steam", "cloud", "gas", "fumes", "ash", "mist", "smokebomb"], "smoke"],
  [["magic", "arcane", "spell", "sparkle", "sparkles", "glitter", "enchantment", "glyph", "rune", "runes", "mana", "aura", "hex", "curse"], "magic"],
  [["lightning", "thunder", "thunderbolt", "electric", "electricity", "shock", "bolt", "zap", "storm", "tesla", "hack", "hacks", "emp", "overload", "short"], "lightning"],
  [["portal", "rift", "vortex", "gate", "wormhole", "summon", "summoning", "warp"], "portal"],
  [["heal", "healing", "cure", "restore", "blessing", "regenerate", "regeneration"], "heal"],
  [["blood", "gore", "bleed", "bleeding", "wound"], "blood"],
  [["sparks", "spark", "laser", "gunfire", "muzzle", "ricochet", "shot", "shots", "bullet", "bullets", "plasma"], "sparks"],
  [["splash", "wave", "water", "flood", "geyser", "spray", "tide"], "splash"],
  [["quake", "earthquake", "tremor", "rumble", "collapse", "cavein", "shockwave", "stomp"], "quake"],
  [["flash", "teleport", "blink", "transform", "flare", "camera", "photo"], "flash"],
  [["darkness", "shadow", "shadows", "void", "gloom", "blackout", "eclipse"], "darkness"],
  [["light", "holy", "radiance", "sunbeam", "divine", "glow", "beam", "dawn"], "light"],
  [["ice", "frost", "freeze", "frozen", "blizzard", "cold", "icy", "snowball"], "ice"],
  [["poison", "acid", "toxic", "venom", "plague", "disease", "radiation", "slime"], "poison"],
];

/** An fx word -> the effect to draw (unknown words -> a neutral magic sparkle). */
export function fxFor(word: string): FxKind {
  return lookup(words(word), FX_WORDS) ?? "magic";
}

const FAMILY_PHRASE: Record<ActFamily, string> = {
  talk: "speaks", shout: "shouts", attack: "attacks", shoot: "shoots", throw: "throws something", cast: "casts a spell", heal: "heals",
  defend: "defends", hurt: "is hurt", fall: "falls", die: "falls and does not get up", rise: "gets up", flee: "flees", move: "moves",
  sneak: "sneaks", use: "uses something", open: "opens it", give: "hands something over", emote: "reacts", celebrate: "celebrates",
  grieve: "grieves", bow: "bows", summon: "summons something", vanish: "vanishes", appear: "appears", transform: "transforms",
  explode: "explodes", sleep: "rests", eat: "eats and drinks",
};

/** Third-person present of a single verb: "talk" -> "talks", "cry" -> "cries", "punch" -> "punches". */
function third(v: string) {
  if (/(s|sh|ch|x|z|o)$/.test(v)) return v + "es";
  if (/[^aeiou]y$/.test(v)) return v.slice(0, -1) + "ies";
  return v + "s";
}

/** Verbs that read better with a preposition before their target ("talks to", "stares at"). */
const PREP: [string[], string][] = [
  [["talk", "speak", "say", "whisper", "shout", "yell", "call", "pray", "explain", "reply", "lie", "joke", "mutter", "murmur", "scream", "cry", "roar", "howl", "growl", "bellow", "wave", "nod", "gesture", "listen", "bow", "kneel", "curtsy", "sing", "preach", "plead", "answer", "signal", "chat"], " to"],
  [["look", "stare", "glare", "point", "laugh", "frown", "shrug", "smile", "grin", "wink", "aim", "snarl", "hiss", "throw", "hurl", "toss", "lob", "fling", "swing", "lunge", "charge", "pounce", "sneer", "gasp", "cast", "fire", "blast", "zap", "volley", "launch", "spit", "bark", "yell"], " at"],
  [["trade", "dance", "argue", "fight", "bargain", "haggle", "negotiate", "talk", "chat", "flirt", "duel", "spar", "play"], " with"],
  [["flee", "run", "escape", "retreat", "hide", "cower"], " from"],
  [["walk", "move", "go", "step", "advance", "sneak", "creep", "crawl", "drift", "float", "march", "rush", "dash", "head", "turn"], " toward"],
];
const PREP_BY_FAMILY: Partial<Record<ActFamily, string>> = { talk: " to", shout: " at", flee: " from", move: " toward", sneak: " toward", bow: " to", emote: " at" };
/** Verbs that are already a state ("hurt", "stunned"): "Wolf is hurt", not "Wolf hurts". */
const STATE = new Set(["hurt", "wounded", "injured", "stunned", "poisoned", "burned", "struck", "damaged", "killed", "slain", "dead", "knocked", "frozen", "paralyzed", "paralysed", "cursed", "petrified", "blinded", "bleeding", "exhausted", "asleep", "afraid", "scared", "terrified", "invisible"]);

/** A subtitle for an act: "Wren shoots the Drone", or "Old Tom: “Bandits come at dusk.”" when there's a line. */
export function caption(act: { verb: string; who: string; at?: string; line?: string }): string {
  if (act.line && act.line.trim()) return `${act.who}: “${act.line.trim().replace(/^["“'”]+|["“'”]+$/g, "")}”`;
  const fam = familyOf(act.verb);
  const v = String(act.verb ?? "").toLowerCase().trim();
  const known = /^[a-z]+$/.test(v);
  if (!known) return act.at ? `${act.who} ${FAMILY_PHRASE[fam]} — ${act.at}` : `${act.who} ${FAMILY_PHRASE[fam]}`;
  if (STATE.has(v)) return act.at ? `${act.who} is ${v} by ${act.at}` : `${act.who} is ${v}`;
  const said = v.endsWith("s") && !v.endsWith("ss") && !/(us|is)$/.test(v) ? v : third(v);
  if (!act.at) {
    // A bare "cast" says what it is.
    if (v === "cast") return `${act.who} casts a spell`;
    if (v === "give" || v === "hand" || v === "offer") return `${act.who} ${said} something over`;
    return `${act.who} ${said}`;
  }
  if (v === "cast") return `${act.who} casts a spell at ${act.at}`;
  if (v === "give" || v === "hand" || v === "offer" || v === "show" || v === "pass" || v === "deliver" || v === "sell") return `${act.who} ${said} something to ${act.at}`;
  const base = v.replace(/(ies)$/, "y").replace(/(ches|shes|sses|xes|oes)$/, (m) => m.slice(0, -2)).replace(/s$/, "");
  const prep = lookup([v, base], PREP) ?? (PREP_BY_FAMILY[fam] && !DIRECT.has(base) ? PREP_BY_FAMILY[fam] : "");
  return `${act.who} ${said}${prep} ${act.at}`;
}

/** Verbs that take their target straight ("asks Wren", "greets Wren", "salutes the Queen"). */
const DIRECT = new Set(["ask", "tell", "warn", "greet", "order", "command", "threaten", "taunt", "intimidate", "beg", "persuade", "salute", "follow", "approach", "enter", "leave", "board", "ride", "drive", "climb", "stalk", "ambush", "watch", "nudge", "rally", "curse", "introduce", "thank", "hug", "kiss", "embrace", "dodge", "evade"]);

// ---------------------------------------------------------------------------------------------
// What the player can do to someone they look at (the Scene's action menu)

export interface Action {
  icon: string;
  /** The words that go in the composer before the name: "Talk to", "Attack", "Hack". */
  verb: string;
}

const MODERN_ERA = new Set<StyleId>(["modern", "scifi", "space", "cyberpunk", "western", "postapoc"]);
const TECH_ERA = new Set<StyleId>(["scifi", "space", "cyberpunk", "postapoc", "modern", "steampunk"]);

/**
 * 4-6 sensible things to do to a token, most likely first: its kind, its figure (a dragon, a car,
 * a drone) and the world's era decide. "Shoot" only where there are guns, "Hack" only for
 * machines in a high-tech world, "Tame" for beasts, "Banish" for the dead and the ghostly.
 */
export function actionsFor(kind: TokenKind | string, figure: Pick<Figure, "body" | "gear"> | null | undefined, style: StyleId | string = "fantasy"): Action[] {
  const body = figure?.body ?? KIND_BODY[kind] ?? "humanoid";
  const guns = MODERN_ERA.has(style as StyleId) || !!figure?.gear?.includes("gun");
  const tech = TECH_ERA.has(style as StyleId);
  const magic = !(["modern", "western", "scifi", "space", "cyberpunk", "postapoc"] as string[]).includes(style);
  const out: Action[] = [];
  const add = (icon: string, verb: string) => {
    if (!out.some((a) => a.verb === verb)) out.push({ icon, verb });
  };
  const fight = () => {
    add("⚔", "Attack");
    if (guns) add("🔫", "Shoot");
    if (magic) add("✨", "Cast at");
  };
  const machine = body === "robot" || body === "drone" || kind === "robot";
  const vehicle = body === "vehicle" || body === "ship" || kind === "vehicle";
  const beast = kind === "animal" || body === "quadruped" || body === "bird" || body === "fish" || body === "serpent" || body === "spider" || body === "insect" || body === "winged";
  const dead = kind === "undead" || kind === "spirit" || body === "skeleton" || body === "ghost";
  switch (kind) {
    case "chest":
      add("🗝", "Open"); add("🔍", "Investigate"); add("✋", "Take");
      if (tech) add("💻", "Hack");
      break;
    case "item":
      add("✋", "Pick up"); add("🔍", "Investigate"); add("🛠", "Use");
      break;
    case "quest":
      add("🚶", "Go to"); add("🔍", "Investigate");
      break;
    case "camp":
      add("🚶", "Go to"); add("🔥", "Rest at"); add("🔍", "Investigate");
      break;
    case "vehicle":
      add("🚗", body === "ship" ? "Board" : "Drive"); add("🔍", "Investigate");
      if (tech) add("💻", "Hack");
      fight();
      break;
    default: {
      const hostile = kind === "enemy" || kind === "monster" || kind === "boss";
      const special = () => {
        if (dead && magic) add("✝", "Banish");
        if (machine && tech) add("💻", "Hack");
        if (vehicle) add("🚗", body === "ship" ? "Board" : "Drive");
        if (beast && !hostile) add("🐾", "Pet");
        if (beast) add("🦴", "Tame");
      };
      if (hostile) {
        fight();
        special();
        add("💬", "Talk to");
      } else {
        if (!beast) add("💬", "Talk to");
        special();
        if (kind === "ally" || kind === "hero") add("💚", "Heal");
        if (kind === "npc") add("🤝", "Help");
        add("🎁", "Give to");
        if (kind !== "hero") add("🚶", "Go to");
        if (kind === "npc" || kind === "animal" || kind === "robot") add("⚔", "Attack");
      }
    }
  }
  return [...out.filter((a) => a.verb !== "Look at").slice(0, 5), { icon: "👁", verb: "Look at" }];
}
