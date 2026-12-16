# The 3-D Scene view

Campaign Keeper can show the story as a real-time 3-D scene, like an interactive TV show you can step into. Each time the GM replies, the scene redraws to match it and replays what happened, shot by shot, with subtitles. At any point you can take over the camera and walk around in first person. Look at someone and pick an action ("Attack", "Talk to", "Hack"…), and it goes into your message box, ready to send.

It works for **any story in any genre**: fantasy, sci-fi, space, modern, noir, cyberpunk, horror, western, pirate, steampunk, post-apocalyptic, underwater, arctic, desert, jungle, fey, infernal, celestial and eastern settings. It handles any cast too: dragons, robots, ghosts, drones, cars, children, giants and spiders.

## The videos in this folder

| File | What it shows |
|---|---|
| `scene-view-any-genre-demo.mp4` | **Latest (5½ min).** Eight scenes in eight genres, every one drawn by the **real helper AI** from a GM reply, played on the live build (a real host table joined from a browser). Then 8 more of the 14 built-in test worlds, a phone, and the no-WebGL fallback. |
| `scene-view-demo.mp4` | The first version (3 min): one fantasy story (village → bridge fight → crypt) played on the live build, plus the phone and the fallback. |

## How it works

```
GM reply ──► helper model (the app's existing cheap "map keeper" call: Haiku / Gemini Flash / your choice)
              writes short map commands: terrain, tokens, looks, props, setting, mood, time, weather, acts, fx
          ──► host saves the area (one per place, so going back shows it as it was)
          ──► every player's device builds the 3-D world from it, locally, in real time
              • world.ts     tiles → heights, walls, buildings, trees, props, water
              • lexicon.ts   the model's free words → styles, moods, creature shapes, props, animations
              • renderer.ts  three.js / WebGL2   (or fallback.ts: Canvas2D raycaster with no WebGL)
              • director.ts  the "TV show" camera: establishing shot, then one shot per act
              • controls.ts  first person: keyboard + mouse, touch sticks, gamepad
```

The Scene adds **no new AI call**. It uses the picture-map call the app already makes after each GM reply. The map keeper's prompt was extended, and it now also says what kind of world it is, how people look, what objects stand where, who did what (with dialogue), and what effects went off. All the 3-D is built on the device, so it costs nothing extra to run and works the same for every player at the table.

## What the map keeper can now say

| Command | Example | What the Scene does with it |
|---|---|---|
| `setting <words>` | `setting sci-fi starship` | Picks the world's **style**: buildings, trees, sky, fog, colour grade, ambient particles. |
| `mood <word>` | `mood eerie` | Colour grade, shot pacing, camera framing (low heroic, slow push-in, handheld), shake. |
| `look <Name> <description>` | `look Ember towering red dragon` | The character's **figure**: body shape, size, colours, glow, gear. Also passed to the art model when it draws that character's sprite. |
| `prop <word> <x> <y>` | `prop console 20 22` | An object on that tile. About 60 kinds are modelled, and any word works (unknown words become a generic object). Lit ones glow. |
| `act <verb> <Name> [-> <Target>] [: line]` | `act shout Tamsin -> Okoro : Shields at forty percent!` | A staged shot. Any verb works (see "Acts" below); a line becomes a TV subtitle. |
| `fx <word> <x> <y>` | `fx explosion 46 38` | A one-off effect, framed by the director. |
| `time` / `weather` | `time night`, `weather sandstorm` | Light and sky; 12 weathers. Common words work too ("sunset", "mist", "thunderstorm"). |
| `token <kind> …` | `token robot 40 30 Vesper` | 15 kinds (the 6 new ones are animal, undead, spirit, robot, vehicle and boss). An unknown word ("dragon", "wolf") becomes a sensible kind *and* that character's look, instead of an error. |

**Terrain: 52 kinds.** The original 20 plus 32 new ones:
- **Sci-fi:** metal, hull, glass, machine.
- **City:** asphalt, concrete, tower.
- **Indoors:** marble, carpet, planks, tiles, stone, shelf, pillar.
- **Nature:** ice, ash, mud, dunes, jungle, cliff, pit, acid, crystal, flowers, hedge, fence.
- **Ruins and graveyards:** rubble, ruins, grave.
- **Underwater:** coral, seabed.
- **Space:** open space with a starfield.

### Styles (18)

The setting words pick one style: fantasy, sci-fi, space, modern, cyberpunk, horror, western, pirate, steampunk, post-apocalyptic, underwater, arctic, desert, jungle, fey, infernal, celestial or eastern. If the model gives no setting, the area's name and the ground it's made of decide; for example, lots of hull and metal means sci-fi. Each style changes:
- how a `building` rises: cottage, skyscraper, station module, adobe, pagoda, shack, manor, igloo or hut
- the roof shape, and what `forest` grows: oaks, pines, palms, dead trees, glowing mushrooms, alien trees, coral and kelp, or jungle
- wall colour, sky and fog
- ambient particles: fireflies, embers, bubbles, dust, ash, snow or rain
- stars by day (space), underwater light and caustics, and neon-lit windows (cyberpunk)

### Moods (10)

The moods are calm, tense, eerie, epic, sad, joyful, romantic, mysterious, chaotic and neutral. They change:
- the colour grade
- how fast the director cuts
- how it frames shots: low angles for epic, slow push-ins for eerie, sad or romantic, handheld for chaotic, and wide for calm
- how hard the camera shakes on hits

### Figures

If a character has no drawn sprite yet, a stand-in silhouette is drawn from their look. There are 22 body types:
- **People:** humanoid, small (children, goblins), giant, skeleton, ghost.
- **Beasts:** four-legged, winged dragon, bird, spider, insect, serpent, fish, blob, plant.
- **Machines:** robot, drone, vehicle, ship.
- **Things:** object, chest, camp, flag.

Colour words give the colours ("red", "silver"…), and size words scale them, from tiny up to colossal (3.5×). Gear words add a sword, staff, bow, gun, shield, cloak, hood, hat, crown, wings, horns, tail, armour or robe. Glow words like "fiery", "ghostly" or "neon" add an aura. "Flying" or "hovering" figures float.

### Acts (29 families, any verb)

The model can use **any** verb. The lexicon sorts it into one of 29 families, each with its own animation and its own shot:

| Family | Verbs | How it's staged |
|---|---|---|
| talk | asks, warns, whispers | Speech bubble and subtitle. |
| shout | roars, taunts | Bubble, subtitle and camera shake. |
| attack | punches, bites, slashes | Lunge, with a flash on the target. |
| shoot | fires, zaps | Recoil, a tracer and sparks at the target. |
| throw | hurls, tosses | The object flies in an arc. |
| cast | hexes, hacks, scans | Glow and particles, then the spell's effect at the target. |
| heal | — | Green motes rise. |
| defend | blocks, dodges | Braces behind a shield flash. |
| hurt | — | Shakes and flashes red. |
| fall | — | Tips over. |
| die | — | Falls, fades and leaves smoke. |
| rise | — | Gets back up. |
| flee | — | Dashes away. |
| move | — | Walks or hops toward the target. |
| sneak | — | Crouches low and turns half-transparent. |
| use / open | — | Sparkles. |
| give | — | Steps toward the target, with a sparkle between them. |
| celebrate | — | Jumps twice, with confetti. |
| grieve | — | Slumps, tinted blue. |
| bow | — | Dips. |
| summon | — | A portal opens. |
| vanish / appear | — | A flash, then fades out or in. |
| transform | — | Spins, flashes and pulses in size. |
| explode | — | An explosion with shake. |
| sleep | — | Sinks, with Zs. |
| eat | — | Small bobs. |
| emote | anything unknown | A small hop. |

### Effects (16)

The effects are explosion, fire, smoke, magic, lightning, portal, heal, blood, sparks, splash, quake, flash, darkness, light, ice and poison.

### The action menu

When you look at someone, the action menu matches who they are and the genre:
- Swords and magic in fantasy.
- **Shoot** in modern, sci-fi, cyberpunk or western settings.
- **Hack** for robots and vehicles in sci-fi.
- **Pet/Tame** for animals.
- **Banish** for undead and spirits.
- **Drive/Board** for vehicles.

Looking at an object nearby (a console, portal, throne or chest) offers **Use** or **Examine**. Whatever you pick goes into your message box, like `> Hack the holotable`.

## Runs on almost any device

- **Quality tiers.** There are five tiers, from potato to ultra. A quick device check picks the starting tier.
- **Dynamic resolution.** A governor adjusts the render resolution every frame. It drops a tier after sustained slow frames and climbs back when there's headroom.
- **Draw calls stay low.** The terrain is one merged mesh and objects are instanced. Most worlds draw in 11–42 draw calls.
- **Cheap colour grading.** Style and mood grading are folded into tone mapping, so even potato pays no extra full-screen pass.
- **Real lights only at the top.** Only the high and ultra tiers add a few real point lights, at the glowing objects nearest the camera.
- **No WebGL.** A Canvas2D raycaster draws the same world, with styles, objects, figures, subtitles and effects. It ran at 55–60 fps on a desktop-size browser window.
- **Lazy loading.** three.js loads only the first time someone opens the Scene, so the rest of the app doesn't get slower.

Measured in Chrome on an Apple-silicon Mac:
- **Live build:** 58–60 fps on the ultra tier, desktop and phone-sized.
- **Test worlds:** 57–60 fps across all 19 (the 5 original fixtures and the 14 new genre worlds).

## How it was tested

- **Unit tests.** vitest: 99 tests (lexicon, world building, director, quality governor, fixtures). Rust: 207 tests, including every new map command and alias, and old save files being cleaned up.
- **Real AI.** The `live_ai_scenes` test sends 8 hand-written GM replies to the app's real helper model, one per genre. It applied 322 commands with 2 errors. Every scene got a fitting setting and mood. Most characters got looks: 36 of 39 across the 8 scenes.

  | Genre | Setting the model chose | Mood | Props | Acts | Fx |
  |---|---|---|---|---|---|
  | Fantasy tavern brawl | medieval fantasy tavern | chaotic | 16 | 6 | 1 |
  | Starship bridge attack | sci-fi starship | tense | 11 | 3 | 2 |
  | Noir detective office | 1940s noir detective city | mysterious | 9 | 2 | 0 |
  | Cyberpunk chase | cyberpunk megacity | tense | 13 | 4 | 1 |
  | Pirate boarding | pirate ship battle | chaotic | 10 | 2 | 1 |
  | Underwater temple | underwater sunken temple | eerie | 11 | 2 | 1 |
  | Haunted asylum | haunted asylum | eerie | 9 | 1 | 1 |
  | Western showdown | western frontier town | tense | 10 | 4 | 1 |

- **Live build.** The `live_scene_table` test runs the real Rust host serving the real built app. With `CK_LIVE_AI` set, it replays the real model's scenes above. A browser joins as a player, exactly like someone at the table, and the latest video was recorded that way.
- **Test worlds.** `app/scene-demo.html` is a dev-only page with the 19 test worlds. `?fixture=all` tours them all; `app/tests/scene-perf.mjs` measures fps, tier and draw calls for each, on desktop and phone sizes, and with WebGL blocked.

### Run it yourself

```bash
# Test worlds (dev server)
cd app && npm run dev                      # then open http://localhost:1420/scene-demo.html?fixture=all
node tests/scene-perf.mjs                  # performance sweep

# Unit tests
cd app && npx vitest run
cd app/src-tauri && cargo test --lib

# Real AI on 8 genres (uses your configured engine; a few cents of helper-model use)
cd app/src-tauri && CK_AI_OUT=/some/dir cargo test --lib live_ai_scenes -- --ignored --nocapture

# A live table replaying those scenes (prints a URL and join code; open it in a browser)
cd app && npm run build && touch src-tauri/src/net/web.rs
cd src-tauri && CK_LIVE_AI=/some/dir CK_LIVE_LOOP=1 CK_LIVE_SECS=900 cargo test --lib live_scene_table -- --ignored --nocapture
```

## Limits worth knowing

- **It's a stylised scene, not generated 3-D models.** Characters are flat sprites: the art model draws named sprites when the app's art generation is on, and stand-in silhouettes are used otherwise. Buildings and objects come from a procedural low-poly kit.
- **It isn't live while the text streams in.** The scene updates once per GM reply, a few seconds after the text arrives, because the map keeper runs right after the reply.
- **The map keeper can slip now and then.** In the real-model test, 2 of 324 commands failed, for example an act naming a ship that wasn't on the map. Those lines are simply skipped.
- **Not yet tested on real phones, gamepads or the native Mac window.** Phones were only emulated in Chrome. Gamepads, pointer lock and the native Tauri (WebKit) window haven't been tried.
