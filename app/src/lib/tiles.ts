// The picture map's art. Every tile and token is a 64x64 sprite a model drew as an SVG for this
// campaign and the app reduced with k-means (see tileart.rs); this file only shows it. Natural
// ground has several drawings ("grass", "grass~1", …), each shown in four orientations, so a
// field rarely repeats. Until a piece arrives the
// map uses a plain colour so you can still read it.

export const T = 64;

/** A tile's variant from where it sits, so neighbours differ but nothing flickers. */
export function variantAt(x: number, y: number) {
  return (Math.imul(x, 73856093) ^ Math.imul(y, 19349663)) >>> 0;
}

// Natural ground can be mirrored and turned without looking wrong, which breaks up the repeat.
export const MIRROR = new Set(["grass", "forest", "water", "deep", "sand", "dirt", "snow", "swamp", "lava", "rock", "farm", "cave", "mountain", "floor",
  "ice", "ash", "mud", "stone", "jungle", "dunes", "seabed", "coral", "rubble", "flowers", "acid", "space", "crystal"]);
const VARIANTS = 4;

/** Every terrain's plain colour (shown until its art arrives). Same names as tilemap.rs TERRAIN. */
export const STAND_IN: Record<string, string> = {
  void: "#07070b", grass: "#4f9a3c", forest: "#2a6a2a", water: "#2f6fc0", deep: "#173f7a", sand: "#e3cc8a", road: "#8a8070",
  dirt: "#8a6238", floor: "#9c6b3d", wall: "#5a5a66", mountain: "#7d7a78", snow: "#e9f0f8", swamp: "#4c5c2c", lava: "#c8401a",
  bridge: "#8a5a2e", door: "#6b3f1e", building: "#a33a2a", cave: "#2a262c", farm: "#7a5230", rock: "#6c6862",
  ice: "#bfe3f0", ash: "#4a4644", mud: "#5c4630", stone: "#8f8a80", marble: "#e6e2da", carpet: "#8a2a32", planks: "#a8743e",
  metal: "#7c8690", tiles: "#d8dcd8", concrete: "#a3a19c", asphalt: "#3c3c40", glass: "#9fd0e6", hull: "#5e6874", crystal: "#9fd8f0",
  coral: "#e0785c", seabed: "#c8b48a", jungle: "#1f5a26", dunes: "#e8c27a", cliff: "#6a5a4c", pit: "#0c0a0a", acid: "#7cc62a",
  rubble: "#7a746a", fence: "#7a5a38", hedge: "#2f6a2a", flowers: "#6aa84a", grave: "#556b44", ruins: "#8a8478", tower: "#7a7f8a",
  machine: "#6a7078", shelf: "#6b4a2e", pillar: "#c8c0b0", space: "#04040a",
};

export const KIND_LOOK: Record<string, { col: string; icon: string; word: string }> = {
  hero: { col: "#3b82f6", icon: "🧝", word: "You / your party" },
  ally: { col: "#22c55e", icon: "🤝", word: "Friend" },
  npc: { col: "#eab308", icon: "🙂", word: "Person" },
  enemy: { col: "#ef4444", icon: "⚔", word: "Enemy" },
  monster: { col: "#a21caf", icon: "👹", word: "Monster" },
  item: { col: "#f59e0b", icon: "✨", word: "Item" },
  chest: { col: "#b45309", icon: "📦", word: "Chest" },
  camp: { col: "#f97316", icon: "⛺", word: "Camp" },
  quest: { col: "#facc15", icon: "❗", word: "Go here" },
  animal: { col: "#a16207", icon: "🐺", word: "Animal" },
  undead: { col: "#9ca3af", icon: "💀", word: "Undead" },
  spirit: { col: "#93c5fd", icon: "👻", word: "Spirit" },
  robot: { col: "#94a3b8", icon: "🤖", word: "Robot" },
  vehicle: { col: "#64748b", icon: "🚗", word: "Vehicle" },
  boss: { col: "#7f1d1d", icon: "👑", word: "Boss" },
};

function canvas(draw: (c: CanvasRenderingContext2D) => void) {
  const cv = document.createElement("canvas");
  cv.width = cv.height = T;
  const c = cv.getContext("2d")!;
  c.imageSmoothingEnabled = false;
  draw(c);
  return cv;
}

const cache = new Map<string, HTMLCanvasElement>();
let urls: Record<string, string> = {};
let onReady: () => void = () => {};

/** Hand over the art the host has (name -> PNG data URL); `ready` redraws once pieces have loaded. */
export function setArt(art: Record<string, string> | undefined, ready: () => void) {
  onReady = ready;
  for (const [name, url] of Object.entries(art ?? {})) {
    if (urls[name] === url || !url.startsWith("data:image/png;base64,")) continue;
    urls[name] = url;
    const img = new Image();
    img.onload = () => {
      // 0 as drawn, 1 mirrored, 2 upside down, 3 both.
      for (const o of [0, 1, 2, 3]) {
        cache.set(`${name}:${o}`, canvas((c) => {
          c.translate(o & 1 ? T : 0, o & 2 ? T : 0);
          c.scale(o & 1 ? -1 : 1, o & 2 ? -1 : 1);
          c.drawImage(img, 0, 0, T, T);
        }));
      }
      onReady();
    };
    img.src = url;
  }
}

function standIn(key: string, draw: (c: CanvasRenderingContext2D) => void) {
  let cv = cache.get(key);
  if (!cv) cache.set(key, (cv = canvas(draw)));
  return cv;
}

export function tile(name: string, at: number): HTMLCanvasElement {
  const drawn = [name, ...Array.from({ length: VARIANTS - 1 }, (_, k) => `${name}~${k + 1}`)].filter((n) => cache.has(`${n}:0`));
  if (drawn.length) {
    const pick = drawn[at % drawn.length];
    const o = MIRROR.has(name) ? (at >>> 7) % 4 : name === "road" ? ((at >>> 7) % 2) * 2 : 0;
    return cache.get(`${pick}:${o}`)!;
  }
  return standIn(`plain:${name}`, (c) => { c.fillStyle = STAND_IN[name] ?? "#07070b"; c.fillRect(0, 0, T, T); });
}

/** Same as tileart.rs `slug`, so a named sprite is found by its name. */
export function slug(name: string) {
  return [...name.trim().toLowerCase()].map((c) => (/[\p{L}\p{N}]/u.test(c) ? c : "_")).slice(0, 60).join("");
}

/** A named character's or thing's own sprite when it has one, else the kind's. */
export function token(kind: string, name = ""): HTMLCanvasElement {
  const art = (name && cache.get(`token:${slug(name)}:0`)) || cache.get(`${kind}:0`);
  if (art) return art;
  return standIn(`plain-token:${kind}`, (c) => {
    c.fillStyle = "#111";
    c.beginPath(); c.arc(32, 32, 20, 0, Math.PI * 2); c.fill();
    c.fillStyle = KIND_LOOK[kind]?.col ?? "#fff";
    c.beginPath(); c.arc(32, 32, 17, 0, Math.PI * 2); c.fill();
  });
}
