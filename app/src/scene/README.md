# Scene view: the story as a real-time, first-person show

The picture map (`src-tauri/src/tilemap.rs`) already keeps a 64x64 world in step with the story:
a cheap helper model turns every GM reply into drawing commands (terrain, tokens, labels, "now").
The Scene view renders that same world in 3-D, in real time, from the party's eyes. No video
generation, no per-frame model calls: the model only edits a tiny scene description, and the
device draws it. That is what makes it live on almost any device and free to run.

## How it fits together

```
GM reply ──► helper model ──► tilemap commands ──► TileMapView (+ time, weather, acts, stamp)
                                                          │
                                            world.ts  compile → WorldModel (pure data, tested)
                                                          │
                     ┌────────────────────────────────────┼──────────────────────────┐
              renderer.ts (three.js, WebGL2/1)     fallback.ts (Canvas2D raycaster)  │
                     └──────── SceneEngine ───────────────┘                          │
                                     ▲                                               │
                 controls.ts (you walk/look)   director.ts (stages each reply like a TV show)
                                     └────────── Scene.svelte (loop, HUD, captions, interact) ──► composer
```

- **Look**: the world is textured with the campaign's own model-drawn tile art (the same sprites
  as the 2-D map, packed into one atlas), so the 3-D view and the map always match in style.
  Characters are camera-facing sprites (their own portrait sprite when they have one), with
  a walk bob, a soft blob shadow and a name tag. Sky, fog and light follow `time` and `weather`.
- **Show**: when a reply lands, the director stages it: a fade and establishing fly-in on a new
  area, a cut to whoever talks, a turn toward an attack, captions of the `now` line. Any input
  hands the camera straight back to the player.
- **Game**: walk and look anywhere (WASD + mouse, touch joystick + drag, gamepad); look at someone
  and tap "Talk"/"Look"/"Attack" to drop that action into the composer, ready to send.

## Any genre: the vocabulary and the lexicon

The helper model writes words, not geometry. `lexicon.ts` turns its words into things the engines
can draw, so the vocabulary can be loose ("holotable", "red banner", "streetlamp") and still land.

- **Terrain letters** (`world.ts` `DEFAULT_TERRAIN`): the classic set (grass, forest, water, road,
  wall, building…) plus ice, ash, mud, stone, marble, carpet, planks, metal, tiles, concrete,
  asphalt, glass, hull, crystal, coral, seabed, jungle, dunes, cliff, pit, acid, rubble, fence,
  hedge, flowers, grave, ruins, tower, machine, shelf, pillar and space. Solid ones (wall, hull,
  tower, cliff…) stand up as raised runs of a fixed height; low ones (fence, hedge, machine,
  ruins) stand knee to chest high; glass is a see-through pane; pit drops, cliff rises; space is
  open void with stars (no gravity, tokens float at 0).
- **Setting → style** (`styleFor(setting, areaName, groundCounts)`): 18 styles — fantasy, scifi,
  space, modern, cyberpunk, horror, western, pirate, steampunk, postapoc, underwater, arctic,
  desert, jungle, fey, infernal, celestial, eastern. Read from the view's `setting`, else the area
  name, else what the ground is made of. A style carries sky, fog colour and density, a colour
  grade, a wall tint, which tree grows on forest tiles (pine, palm, dead, jungle, coral, glow,
  alien), how buildings look (tower blocks in a city, flat roofs), ambient particles (fireflies,
  embers, bubbles, dust, motes) and flags (`neon`, `stars`, `underwater`). Indoors is decided by
  the ground (mostly floor-like, enough enclosing walls/hull) — never in a `space` style.
- **Mood** (`moodFor`): calm, tense, eerie, epic, sad, joyful, romantic, mysterious, chaotic,
  neutral. Each has a pace (how long the director holds shots) and a framing — `low` (heroic,
  from below), `wide`, `push` (slow creep in), `handheld` (wobble).
- **Figures** (`figureFor(kind, name, look)`): a token's `look` ("towering red dragon",
  "rusty silver robot with one eye") becomes a Figure: body (humanoid, small, beast, winged,
  serpent, robot, ghost, skeleton, vehicle, blob, chest…), scale (a dragon is 3+ tiles tall),
  colour, accent, glow, floats, and gear (gun, hat, wings, staff…). Engines draw tokens without
  art from their figure (`atlas.drawFigure`) at their size.
- **Props** (`view.props`, `propFor`): free words → one of ~70 prop kinds with an optional tint;
  `lightOf` gives lamps, torches, fires, consoles, crystals a light. World placement turns
  vehicles/tables along roads, backs furniture to walls, points cannons at the water.
- **Effects** (`view.fx`, `fxFor`): explosion, fire, smoke, magic, lightning, portal, heal,
  blood, sparks, splash, quake, flash, darkness, light, ice, poison. Played once per fresh reply.
- **Weather**: clear, rain, fog, snow, storm, sandstorm, blizzard, ash, wind, leaves, embers, spores.

## Acts, families and the director

Every act verb maps to one of ~28 **families** (`familyOf`): talk, shout, attack, shoot, throw,
cast, heal, defend, hurt, fall, die, explode, rise, flee, move, sneak, use, open, give, celebrate,
grieve, bow, summon, vanish, appear, transform, sleep, eat, emote. The family decides:

- the **shot** (`director.ts`): talk → over-the-shoulder on the speaker; attack → a two-shot;
  shoot/throw → a trail from shooter to target; die/fall → a low single; explode/summon → wide;
- the **length**: 2.2–3.2 s, longer for a spoken line (≥2.2 s, ~0.06 s per character, ≤10 s),
  scaled by the family and the mood's pace;
- the **effect** (`actFx`): shoot → sparks at the target, fireball → fire, heal → heal, summon →
  portal, explode → explosion, hack → lightning, timed to land mid-shot;
- the **animation** each engine plays (lunge, recoil, flash, squash, fade, spin…);
- the **caption** (`caption`): "Old Tom: “Bandits come at dusk.”", "Wren shoots the Drone",
  "Wolf is hurt", "Ilsa casts a spell at Wolf". Spoken lines show as a TV lower third with the
  speaker's name in their colour.

Big world effects (explosion, lightning, quake, portal, fire, darkness) get their own wide shot
before the acts; the camera shakes on impacts. A new area gets a style-aware establishing shot
(high over a city, low up at towers, side-on in space, above the reef undersea). The director
still yields to any input, waits while you explore, and never puts the camera inside a wall,
hedge or machine.

## The action menu

Looking at someone (or at a usable prop within ~3 tiles ahead) shows a 4–6 item menu from
`actionsFor(kind, figure, style)`: the likely thing first (Talk to / Attack / Open / Drive),
era-appropriate specials (Shoot in modern/western/sci-fi or when they carry a gun, Hack for
robots in high-tech settings, Cast at / Banish only where magic fits, Pet/Tame for beasts), and
"Look at" last. Props have their own (Use/Hack a console, Open a crate, Read a sign, Board a
boat, Examine). A tap drops "> Verb Name" into the composer. A chip by the area name shows the
setting and mood ("🚀 Starship bridge · ⚠ tense").

## Running on almost any device

| Tier    | Who gets it                | Pixel scale | Shadows | Draw distance | Weather particles |
|---------|----------------------------|-------------|---------|---------------|-------------------|
| ultra   | discrete GPUs              | 1.0 × dpr   | soft    | whole map     | 4000              |
| high    | Apple silicon, good laptops| 1.0 × dpr≤2 | basic   | whole map     | 2000              |
| medium  | most phones                | 0.75        | blob    | 40 tiles      | 800               |
| low     | old phones, iGPUs          | 0.5         | blob    | 28 tiles      | 300               |
| potato  | weakest WebGL              | 0.35        | none    | 20 tiles      | 0                 |
| canvas  | no WebGL at all            | raycaster at 200–480 px wide, upscaled     |

- Start tier comes from a quick probe (WebGL version, renderer string, cores, memory, screen).
- A governor watches frame times and moves the resolution scale continuously (dynamic
  resolution), and drops or raises a whole tier when scale alone can't hold ~55-60 fps.
- The whole world is a handful of draw calls: one merged terrain mesh, one InstancedMesh per prop
  kind, one water plane, one Points cloud for weather, sprites for tokens. The world rebuilds
  only when the area changes; token moves are tweens.
- three.js is loaded lazily, so the rest of the app pays nothing until Scene is opened.
- The Canvas2D fallback draws the same world: raised cells with tops (tall towers, cliffs), glass
  panes you see through, props as little procedural billboards (lit ones glow and light the ground),
  tokens from their figure at their size, style skies/fog/stars, all 12 weathers as screen
  particles, effects as particle bursts with flash and shake, and a simple animation per family.

## Files

- `types.ts` – the contract (read this first).
- `lexicon.ts` – words → styles, moods, figures, props, lights, effects, act families, captions,
  menu actions. Pure; `lexicon.test.ts`.
- `world.ts` – TileMapView → WorldModel. Pure; `world.test.ts`.
- `atlas.ts` – tile art → one texture atlas + UV lookup.
- `quality.ts` – device probe + frame-time governor.
- `renderer.ts` – the three.js SceneEngine.
- `fallback.ts` – the Canvas2D raycaster SceneEngine.
- `controls.ts`, `director.ts` – first-person input, the show's camera.
- `Scene.svelte` – the view; `fixtures.ts` + `/scene-demo.html` – sample worlds for testing without
  a host: the classic fantasy areas plus 14 genre worlds (bridge, station, neon, city, manor, western,
  pirate, reef, arctic, desert, jungle, infernal, fey, eastern), each with a scripted run of turns
  (`SCRIPTS`). `?fixture=all` (or the ▶ Tour button, or `__scene.tour()`) plays every world in turn.
