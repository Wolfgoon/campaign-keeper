<script lang="ts">
  import { onMount, untrack } from "svelte";
  import { KIND_LOOK } from "../lib/tiles";
  import type { CameraPose, EngineStats, Figure, PropKind, QualityTier, SceneEngine, StyleId, TileMapView, Walk, WorldModel } from "../scene/types";
  import { actionsFor, type Action } from "../scene/lexicon";
  import { compileWorld, makeWalk } from "../scene/world";
  import { createControls, type SceneControls } from "../scene/controls";
  import { SceneAudio } from "../scene/audio";
  import { music } from "../lib/music.svelte";
  import { createDirector, type SceneDirector } from "../scene/director";
  import { createFallback } from "../scene/fallback";

  // The Scene view: the picture map's world in 3-D, from the party's eyes. The director stages each
  // GM reply like a TV show; any input hands the camera back and you can walk about, look at
  // someone (or at a console, a chest, a door…) and drop "Talk to …" / "Hack …" into the composer.
  let { data = null, onAct, entryText = "", onClose, me = "" }: {
    data: TileMapView | null;
    /** The character this player plays: the camera is their eyes, so they're never a target. */
    me?: string;
    onAct?: (text: string) => void;
    entryText?: string;
    /** Shown as ✕ at the end of the toolbar (SceneTV's "Hide the Scene"), so nothing overlaps it. */
    onClose?: () => void;
  } = $props();

  type Q = QualityTier | "auto";
  const QUALITIES: [Q, string][] = [["auto", "Auto"], ["ultra", "Ultra"], ["high", "High"], ["medium", "Medium"], ["low", "Low"], ["potato", "Potato"]];
  /** What you can do to a thing standing in the world (a `prop`, a door), by its kind. */
  const PROP_ACTIONS: Partial<Record<PropKind, [string, string][]>> = {
    console: [["🛠", "Use"], ["💻", "Hack"]], screen: [["👁", "Read"], ["💻", "Hack"]], hologram: [["🛠", "Use"]], machine: [["🛠", "Use"], ["🔧", "Repair"]],
    tank: [["🛠", "Use"], ["🔧", "Repair"]], crate: [["🗝", "Open"], ["✋", "Search"]], barrel: [["🗝", "Open"]], chair: [["🪑", "Sit on"]],
    door: [["🚪", "Open"], ["✊", "Knock on"]], portal: [["🌀", "Step into"]], throne: [["🪑", "Sit on"]], altar: [["🙏", "Pray at"]],
    statue: [], fire: [["🔥", "Rest by"]], well: [["💧", "Drink from"]], fountain: [["💧", "Drink from"]], bookcase: [["📖", "Search"]],
    shelf: [["📖", "Search"]], car: [["🚗", "Drive"]], cart: [["🚗", "Ride"]], boat: [["⛵", "Board"]], sign: [["👁", "Read"]], cage: [["🗝", "Open"]],
    cauldron: [["🥄", "Stir"]], bed: [["💤", "Rest on"]], lamp: [["💡", "Use"]], torch: [["✋", "Take"]], candle: [["✋", "Take"]], counter: [["💬", "Ask at"]],
    cannon: [["💥", "Fire"]], anvil: [["🔨", "Use"]], tent: [["⛺", "Enter"]], stairs: [["🚶", "Climb"]], table: [["🔍", "Search"]], bones: [["🔍", "Search"]],
    grave: [["🔍", "Read"]], vase: [["🔍", "Search"]], banner: [], crystal: [["✋", "Take"]], debris: [["🔍", "Search"]],
  };
  const STYLE_ICON: Record<StyleId, string> = {
    fantasy: "🏰", scifi: "🛸", space: "🚀", modern: "🏙", cyberpunk: "🌆", horror: "🕯", western: "🤠", pirate: "🏴‍☠️", steampunk: "⚙",
    postapoc: "☢", underwater: "🌊", arctic: "❄", desert: "🏜", jungle: "🌴", fey: "🍄", infernal: "🔥", celestial: "✨", eastern: "⛩",
  };
  const MOOD_ICON: Record<string, string> = { calm: "🍃", tense: "⚠", eerie: "👁", epic: "⚔", sad: "🌧", joyful: "☀", romantic: "♥", mysterious: "❔", chaotic: "⚡" };

  const store = {
    get(k: string, d: string) {
      try {
        return localStorage.getItem(`scene.${k}`) ?? d;
      } catch {
        return d;
      }
    },
    set(k: string, v: string) {
      try {
        localStorage.setItem(`scene.${k}`, v);
      } catch {}
    },
  };
  const params = typeof location !== "undefined" ? new URLSearchParams(location.search) : new URLSearchParams();
  const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

  let wrap = $state<HTMLDivElement>();
  let stage = $state<HTMLDivElement>();
  let fadeEl = $state<HTMLDivElement>();
  let stickBase = $state<HTMLDivElement>();
  let stickKnob = $state<HTMLDivElement>();

  let quality = $state<Q>(store.get("quality", "auto") as Q);
  let cc = $state(store.get("cc", "1") === "1");
  let help = $state(false);
  let debug = $state(params.has("debug"));
  let full = $state(false);
  let loading = $state(true);
  let playing = $state(false);
  /** Acts of a reply that landed while the player explored: "▶ Watch what happened". */
  let waitingN = $state(0);
  let caption = $state("");
  let exploring = $state(false);
  /** Who (or what) you look at: a token, or a prop standing in the world (`prop` set, with its word). */
  type Target = { name: string; kind: string; figure?: Figure; prop?: { kind: PropKind; word: string } };
  let target = $state<Target | null>(null);
  let styleId = $state<StyleId>("fantasy");
  let moodId = $state("neutral");
  let statLine = $state("");
  let backend = $state("");

  // ---- the world, compiled from the view; only rebuilt when it really changed -------------------
  let engine: SceneEngine | null = null;
  let canvas: HTMLCanvasElement | null = null;
  let controls: SceneControls | null = null;
  let soundOn = $state(store.get("sound", reduced ? "0" : "1") === "1");
  let soundCaption = $state("");
  let captionTimer: ReturnType<typeof setTimeout>;
  const audio = new SceneAudio((text) => {
    soundCaption = text;
    clearTimeout(captionTimer);
    captionTimer = setTimeout(() => soundCaption = "", 2200);
  }, (amount, ms) => music.duck(amount, ms), reduced);
  const director: SceneDirector = createDirector({ reducedMotion: reduced, audio });
  let world: WorldModel | null = null;
  let walk: Walk = { walkable: () => true, groundAt: () => 0 };
  let art: Record<string, string> = {};
  let pendingWorld = false;
  /** Tile -> the model's own word for the prop on it ("holotable"), for the composer. */
  let propWords = new Map<string, string>();
  let lastKey = "";
  let lastArtKey = "";
  let lastStamp: number | undefined = undefined;
  const pose: CameraPose = { x: 32, y: 1, z: 32, yaw: 0, pitch: 0, fov: 70 };

  function apply(d: TileMapView | null) {
    if (!d || !Array.isArray(d.rows)) return;
    const key = `${d.stamp ?? ""}|${d.name}|${d.size}|${d.rows.join("")}|${JSON.stringify(d.tokens ?? {})}|${d.time ?? ""}|${d.weather ?? ""}|${d.mood ?? ""}`;
    const a = d.art ?? {};
    let artKey = "";
    for (const k in a) artKey += `${k}:${a[k].length},`;
    if (key === lastKey) {
      if (artKey !== lastArtKey && world) {
        lastArtKey = artKey;
        art = a;
        if (engine && !pendingWorld) engine.setWorld(world, art);
      }
      return;
    }
    let next: WorldModel;
    try {
      next = compileWorld(d);
    } catch (e) {
      console.error("Scene: could not build the world", e);
      return;
    }
    // A new stamp is a new reply: stage its acts. The same stamp again is a re-send.
    const fresh = d.stamp === undefined || d.stamp !== lastStamp;
    lastStamp = d.stamp;
    lastKey = key;
    lastArtKey = artKey;
    art = a;
    const prev = world;
    director.onUpdate(prev, next, fresh ? (d.acts ?? []) : [], { fresh });
    world = next;
    walk = makeWalk(next);
    styleId = next.style?.id ?? "fantasy";
    moodId = next.mood?.id ?? "neutral";
    propWords = new Map((d.props ?? []).map((p) => [`${Math.floor(p.x)},${Math.floor(p.y)}`, String(p.kind ?? "").toLowerCase()]));
    if (!prev) Object.assign(pose, next.spawn);
    if (engine) {
      if (director.holding && prev) pendingWorld = true;
      else engine.setWorld(next, art);
    }
    if (canvas) canvas.setAttribute("aria-label", `3-D view of ${next.name || "the scene"}`);
  }

  $effect(() => {
    const d = data;
    untrack(() => apply(d));
  });

  // ---- subtitles from the GM's reply, a sentence or two at a time -------------------------------
  function chunk(text: string): string[] {
    const plain = text
      .replace(/<[^>]*>/g, " ")
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
      .replace(/[*_`~]+/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!plain) return [];
    const sentences = plain.match(/[^.!?…]+(?:[.!?…]+["”’')\]]*|$)/g)?.map((s) => s.trim()).filter(Boolean) ?? [plain];
    const out: string[] = [];
    let cur = "";
    let n = 0;
    for (const s of sentences) {
      if (cur && (n >= 2 || cur.length + s.length > 150)) {
        out.push(cur);
        cur = "";
        n = 0;
      }
      cur = cur ? `${cur} ${s}` : s;
      n++;
    }
    if (cur) out.push(cur);
    return out;
  }
  let subs = $state<string[]>([]);
  let subIdx = $state(0);
  let subT = 0;
  const readTime = (s: string) => Math.min(9, Math.max(2.4, s.split(/\s+/).length / 3.2 + 0.6));
  $effect(() => {
    const t = entryText ?? "";
    untrack(() => {
      subs = chunk(t);
      subIdx = 0;
      subT = 0;
    });
  });
  const sub = $derived(subs[subIdx] ?? "");
  function nextSub() {
    subIdx++;
    subT = 0;
  }

  // ---- looking at someone, and acting on them ---------------------------------------------------
  let chosen: { name: string; until: number } | null = null;
  function tapped(x: number, y: number) {
    if (!engine) return;
    const name = engine.pick(x, y);
    if (name && !isMe(name)) {
      chosen = { name, until: performance.now() + 6000 };
      pickNow();
    }
  }
  const isMe = (n: string | null) => !!n && !!me && n.trim().toLowerCase() === me.trim().toLowerCase();
  function pickNow() {
    if (!engine || !world || !stage) return;
    let name: string | null = null;
    if (chosen && performance.now() < chosen.until && world.tokens.some((t) => t.name === chosen!.name)) name = chosen.name;
    else chosen = null;
    if (!name) {
      const c = engine.pick(stage.clientWidth / 2, stage.clientHeight / 2);
      const p = c ? engine.tokenPos(c) : null;
      if (c && p && !isMe(c) && Math.hypot(p.x - pose.x, p.z - pose.z) > 0.7) name = c;
    }
    if (!name) {
      // Nearest token within ~4 tiles, inside a 25° cone ahead.
      const fx = -Math.sin(pose.yaw), fz = -Math.cos(pose.yaw);
      let best = Infinity;
      for (const t of world.tokens) {
        if (isMe(t.name)) continue;
        const p = engine.tokenPos(t.name) ?? t;
        const dx = p.x - pose.x, dz = p.z - pose.z, d = Math.hypot(dx, dz);
        if (d < 0.7 || d > 4) continue;
        const ang = Math.acos(Math.max(-1, Math.min(1, (dx * fx + dz * fz) / d)));
        if (ang > (25 * Math.PI) / 180) continue;
        const score = d * (1 + ang);
        if (score < best) {
          best = score;
          name = t.name;
        }
      }
    }
    if (name) {
      const tok = world.tokens.find((t) => t.name === name);
      const kind = tok?.kind ?? "npc";
      if (target?.name !== name || target.kind !== kind || target.prop) target = { name, kind, figure: tok?.figure };
      return;
    }
    // Nobody: something you can use, within reach ahead (a console, a chest, a door, a portal…).
    const fx = -Math.sin(pose.yaw), fz = -Math.cos(pose.yaw);
    let best = Infinity;
    let hit: Target | null = null;
    for (const p of world.props) {
      if (!(p.kind in PROP_ACTIONS)) continue;
      const dx = p.x - pose.x, dz = p.z - pose.z, d = Math.hypot(dx, dz);
      if (d < 0.3 || d > 3) continue;
      const ang = Math.acos(Math.max(-1, Math.min(1, (dx * fx + dz * fz) / d)));
      if (ang > (30 * Math.PI) / 180) continue;
      const score = d * (1 + ang * 1.5);
      if (score < best) {
        best = score;
        const word = propWords.get(`${Math.floor(p.x)},${Math.floor(p.z)}`) || p.kind;
        hit = { name: `the ${word}`, kind: p.kind, prop: { kind: p.kind, word } };
      }
    }
    if ((target?.name ?? null) !== (hit?.name ?? null)) target = hit;
  }
  function act(verb: string, name: string) {
    onAct?.(`> ${verb} ${name}`);
  }
  /** The menu for what you look at: 4-6 things that fit who/what it is and the world's era. */
  function actionsOf(t: Target | null): Action[] {
    if (!t) return [];
    if (t.prop) {
      const own = (PROP_ACTIONS[t.prop.kind] ?? []).map(([icon, verb]) => ({ icon, verb }));
      const tech = ["scifi", "space", "cyberpunk", "modern", "postapoc", "steampunk"].includes(styleId);
      return [...own.filter((a) => a.verb !== "Hack" || tech), { icon: "🔍", verb: "Examine" }].slice(0, 5);
    }
    return actionsFor(t.kind, t.figure, styleId);
  }
  const actions = $derived(actionsOf(target));
  function firstAction() {
    if (!target || !onAct) return;
    const a = actions[0];
    if (a) act(a.verb, target.name);
  }
  function watchNow() {
    director.watch();
    stage?.focus();
  }
  function backToParty() {
    if (!world) return;
    director.yield();
    const heroes = world.tokens.filter((t) => t.kind === "hero");
    let x = world.spawn.x, z = world.spawn.z;
    if (heroes.length && engine) {
      const ps = heroes.map((h) => engine!.tokenPos(h.name) ?? h);
      x = ps.reduce((s, p) => s + p.x, 0) / ps.length;
      z = ps.reduce((s, p) => s + p.z, 0) / ps.length;
    }
    Object.assign(pose, { x, z, y: walk.groundAt(x, z) + 1, pitch: 0, fov: world.spawn.fov });
    stage?.focus();
  }

  // ---- toolbar ----------------------------------------------------------------------------------
  function toggleFull() {
    const d = document as any;
    if (d.fullscreenElement || d.webkitFullscreenElement) (d.exitFullscreen ?? d.webkitExitFullscreen)?.call(d);
    else {
      const w = wrap as any;
      try {
        const r = (w?.requestFullscreen ?? w?.webkitRequestFullscreen)?.call(w);
        if (r && typeof r.catch === "function") r.catch(() => {});
      } catch {}
    }
  }
  function setQ(q: Q) {
    quality = q;
    store.set("quality", q);
    engine?.setQuality(q);
  }
  function toggleCC() {
    cc = !cc;
    store.set("cc", cc ? "1" : "0");
  }

  /** For the demo page and tests. */
  export function setQuality(q: Q) {
    setQ(q);
  }
  export function camera(): CameraPose {
    return { ...pose };
  }
  export function stats(): EngineStats | null {
    return engine?.stats() ?? null;
  }
  /** Is the director still showing something (for the demo's tour and tests)? */
  export function busy(): boolean {
    return director.playing;
  }

  // ---- the loop ---------------------------------------------------------------------------------
  let raf = 0;
  let last = 0;
  let pickClock = 0;
  let statClock = 0;
  let onScreen = $state(true);
  let visible = $state(typeof document === "undefined" || !document.hidden);
  const soundBlocked = $derived(typeof AudioContext === "undefined" ? "Audio unavailable" :
    music.muted || !music.volume ? "Sound muted in audio settings" : "");
  const audible = $derived(soundOn && !soundBlocked);
  function syncVolume() {
    audio.setVolume(audible && data && onScreen && visible ? music.volume : 0);
  }
  $effect(syncVolume);
  function toggleSound() {
    soundOn = !soundOn;
    store.set("sound", soundOn ? "1" : "0");
    syncVolume();
    if (soundOn) audio.unlock();
  }
  let stickShown = false;

  function frame(now: number) {
    raf = 0;
    if (!running()) return;
    raf = requestAnimationFrame(frame);
    const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
    last = now;
    if (!engine || !controls) return;
    if (world) {
      const moved = controls.update(pose, dt, walk);
      if (moved && director.playing) director.yield();
      director.update(pose, dt, engine, controls.idle);
      if (pendingWorld && !director.holding) {
        pendingWorld = false;
        engine.setWorld(world, art);
      }
    }
    engine.setCamera(pose);
    engine.frame(dt);

    if (fadeEl) fadeEl.style.opacity = String(director.fade);
    if (director.playing !== playing) playing = director.playing;
    if (director.waiting !== waitingN) waitingN = director.waiting;
    if (director.caption !== caption) caption = director.caption;
    const ex = controls.active;
    if (ex !== exploring) exploring = ex;

    // Subtitles advance at reading speed, but wait while the director has the caption line.
    if (!director.caption && sub) {
      subT += dt;
      if (subT > readTime(sub)) nextSub();
    }

    const st = controls.stick;
    if (st.on || stickShown) {
      stickShown = st.on;
      if (stickBase && stickKnob) {
        stickBase.style.display = stickKnob.style.display = st.on ? "block" : "none";
        stickBase.style.transform = `translate(${st.cx}px, ${st.cy}px)`;
        stickKnob.style.transform = `translate(${st.cx + st.dx}px, ${st.cy + st.dy}px)`;
      }
    }

    pickClock += dt;
    if (pickClock > 0.15) {
      pickClock = 0;
      if (director.playing) {
        if (target) target = null;
      } else pickNow();
    }
    if (debug) {
      statClock += dt;
      if (statClock > 0.5) {
        statClock = 0;
        const s = engine.stats();
        statLine = `${s.backend} · ${s.tier} · ${s.fps} fps · ×${s.scale.toFixed(2)} · ${s.drawCalls} dc · ${(s.triangles / 1000).toFixed(1)}k tri`;
      }
    }
  }
  const running = () => !!data && onScreen && visible && !!engine;
  function kick() {
    if (running() && !raf) {
      last = performance.now();
      raf = requestAnimationFrame(frame);
    }
  }
  $effect(() => {
    void data;
    untrack(kick);
  });

  function keydown(e: KeyboardEvent) {
    const t = e.target as HTMLElement | null;
    if (e.ctrlKey || e.metaKey || e.altKey || (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)))) return;
    if (!wrap?.contains(document.activeElement) && document.activeElement !== document.body) return;
    if (e.code === "KeyF") {
      e.preventDefault();
      firstAction();
    } else if (e.key === "?") help = !help;
    else if (e.code === "Escape" && help) help = false;
  }

  onMount(() => {
    let disposed = false;
    const unlock = () => audio.unlock();
    window.addEventListener("pointerdown", unlock, true);
    window.addEventListener("keydown", unlock, true);
    const ro = new ResizeObserver(() => {
      if (stage && engine) engine.resize(stage.clientWidth, stage.clientHeight);
    });
    ro.observe(stage!);
    const io = new IntersectionObserver((es) => {
      onScreen = es.some((e) => e.isIntersecting);
      kick();
    });
    io.observe(wrap!);
    const vis = () => {
      visible = !document.hidden;
      kick();
    };
    document.addEventListener("visibilitychange", vis);
    const fs = () => {
      const d = document as any;
      full = !!(d.fullscreenElement || d.webkitFullscreenElement);
    };
    document.addEventListener("fullscreenchange", fs);
    document.addEventListener("webkitfullscreenchange", fs);
    window.addEventListener("keydown", keydown);

    controls = createControls(stage!, { reducedMotion: reduced, onTap: tapped, onAction: firstAction });

    const makeCanvas = () => {
      const c = document.createElement("canvas");
      c.className = "scene-canvas";
      c.setAttribute("role", "img");
      c.setAttribute("aria-label", `3-D view of ${world?.name || "the scene"}`);
      c.setAttribute("aria-describedby", "scene-desc");
      stage!.prepend(c);
      return c;
    };

    (async () => {
      let eng: SceneEngine | null = null;
      canvas = makeCanvas();
      if (!params.has("fallback") && !params.has("canvas")) {
        try {
          const m = await import("../scene/renderer");
          eng = await m.createEngine(canvas, { tier: quality });
        } catch (e) {
          console.warn("Scene: WebGL renderer unavailable, using the canvas fallback", e);
          eng = null;
        }
      }
      if (disposed) {
        eng?.dispose();
        return;
      }
      if (!eng) {
        // The failed WebGL attempt may have claimed the canvas: start over on a fresh one.
        canvas.remove();
        canvas = makeCanvas();
        try {
          eng = createFallback(canvas);
        } catch (e) {
          console.error("Scene: no way to draw", e);
          loading = false;
          return;
        }
      }
      engine = eng;
      engine.resize(stage!.clientWidth, stage!.clientHeight);
      engine.setQuality(quality);
      if (world) engine.setWorld(world, art);
      backend = engine.stats().backend;
      loading = false;
      kick();
    })();

    return () => {
      disposed = true;
      window.removeEventListener("pointerdown", unlock, true);
      window.removeEventListener("keydown", unlock, true);
      clearTimeout(captionTimer);
      audio.dispose();
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      ro.disconnect();
      io.disconnect();
      document.removeEventListener("visibilitychange", vis);
      document.removeEventListener("fullscreenchange", fs);
      document.removeEventListener("webkitfullscreenchange", fs);
      window.removeEventListener("keydown", keydown);
      controls?.dispose();
      controls = null;
      engine?.dispose();
      engine = null;
      canvas?.remove();
      canvas = null;
    };
  });

  const look = (k: string) => KIND_LOOK[k] ?? { col: "#fff", icon: "•", word: k };
  const propLook = (word: string) => ({ col: "#d9c27a", icon: "◆", word: word === "door" ? "Door" : "Thing here" });
  /** A spoken line "Name: “…”" as a TV lower third (the speaker's name in their colour); else plain. */
  const spoken = $derived.by(() => {
    const m = /^(.{1,60}?): “([\s\S]*)”$/.exec(caption);
    if (!m) return null;
    const tok = world?.tokens.find((t) => t.name === m[1]);
    return { who: m[1], line: m[2], col: tok ? look(tok.kind).col : "#f2d47a" };
  });
  /** "🚀 Starship bridge · ⚠ tense": the world's kind and feeling, small, next to the area name. */
  const chip = $derived.by(() => {
    if (!data) return "";
    const set = (data.setting ?? "").trim();
    const parts: string[] = [];
    if (set || styleId !== "fantasy") parts.push(`${STYLE_ICON[styleId] ?? ""} ${set ? set.charAt(0).toUpperCase() + set.slice(1) : styleId}`.trim());
    if (moodId !== "neutral") parts.push(`${MOOD_ICON[moodId] ?? ""} ${moodId}`.trim());
    return parts.join(" · ");
  });
</script>

<div class="scene" bind:this={wrap} class:full>
  {#if !data}
    <div class="card col scene-empty">
      <h2 style="margin:0">🎬 No scene yet</h2>
      <p class="muted">It builds itself as you play: after each reply from the GM, a quick helper model sketches where you are and who's around, and this view shows it in 3-D, from your party's eyes.</p>
    </div>
  {/if}
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div class="stage" class:hidden={!data} bind:this={stage} tabindex="0" role="application" aria-label="Scene: walk with W A S D or the arrow keys, look with the mouse; F does the first action on whoever you're looking at">
    <p id="scene-desc" class="sr-only">
      {data?.name ? `${data.name}. ` : ""}{data?.now ?? ""} First-person view of the story. W A S D or arrow keys to walk, Shift to run, click to look with the mouse (Escape releases it), Q and E to turn. On a touch screen: left thumb walks, right thumb looks, tap someone to pick them.
    </p>
    <div class="vignette" aria-hidden="true"></div>
    <div class="fade" bind:this={fadeEl} aria-hidden="true"></div>
    <div class="stick-base" bind:this={stickBase} aria-hidden="true"></div>
    <div class="stick-knob" bind:this={stickKnob} aria-hidden="true"></div>

    {#if data}
      {#if !playing}
        <div class="cross" class:hit={!!target} aria-hidden="true"></div>
      {/if}
      {#if loading}<div class="loading" data-hud>Building the scene…</div>{/if}

      <!-- The HUD is one column: top bar and bottom stack share the height, so they can't overlap. -->
      <div class="hud">
        <div class="top">
          {#key `${data.name}|${data.now}`}
            <div class="banner" data-hud>
              <div class="place">📍 {data.name || "Somewhere…"}</div>
              {#if chip}<div class="chip" title="The kind of world and its mood">{chip}</div>{/if}
              {#if data.now}<div class="now">{data.now}</div>{/if}
            </div>
          {/key}

          <div class="mid" aria-live="polite">
            {#if playing}
              <div class="badge watch" data-hud><span class="long">▶ Watching — move to take over</span><span class="short">▶ Watching</span></div>
            {:else if waitingN}
              <button class="badge watchbtn" onclick={watchNow} data-hud title="Play what just happened" aria-label="Watch what happened"><span class="long">▶ Watch what happened</span><span class="short">▶ Watch it</span></button>
            {:else}
              <div class="badge explore" data-hud>🎮 You're exploring</div>
            {/if}
          </div>

          <div class="tools" data-hud>
            <button class:on={audible} onclick={toggleSound} aria-label="Scene sound effects" aria-pressed={audible} disabled={!!soundBlocked}
              title={soundBlocked || (soundOn ? "Mute scene effects" : "Hear the world")}>{audible ? "🔊" : "🔇"}</button>
            <button onclick={toggleFull} aria-label={full ? "Leave full screen" : "Full screen"} title={full ? "Leave full screen" : "Full screen"}>{full ? "🗗" : "⛶"}</button>
            <select class="q" value={quality} onchange={(e) => setQ((e.currentTarget as HTMLSelectElement).value as Q)} aria-label="Picture quality" title="Picture quality">
              {#each QUALITIES as [v, t]}<option value={v}>{t}</option>{/each}
            </select>
            <button class:on={cc} onclick={toggleCC} aria-label={cc ? "Hide captions" : "Show captions"} aria-pressed={cc} title="Captions">CC</button>
            <button onclick={backToParty} aria-label="Back to the party" title="Back to the party">⌖</button>
            <button class:on={help} onclick={() => (help = !help)} aria-label="Controls help" aria-expanded={help} title="Controls">?</button>
            {#if onClose}<button onclick={onClose} aria-label="Hide the Scene" title="Hide the Scene">✕</button>{/if}
          </div>
        </div>

        <div class="bottom">
          <div class="sound-caption" role="status" aria-atomic="true">{cc || !audible ? soundCaption : ""}</div>
          {#if cc}
            {#if spoken}
              {#key caption}
                <div class="sub" aria-live="polite" data-hud>
                  <div class="speaker" style:color={spoken.col} style:border-color={spoken.col}>{spoken.who}</div>
                  <div class="line">“{spoken.line}”</div>
                </div>
              {/key}
            {:else if caption}
              <div class="cap show" aria-live="polite" data-hud>{caption}</div>
            {:else if sub}
              {#key sub}
                <div class="cap" aria-live="polite" data-hud>
                  <span>{sub}</span>
                  <button class="skip" onclick={nextSub} aria-label="Next caption" title="Next">⏭</button>
                </div>
              {/key}
            {/if}
          {/if}
          {#if target && !playing}
            {@const tl = target.prop ? propLook(target.prop.kind) : look(target.kind)}
            <div class="prompt" data-hud style:border-color={tl.col}>
              <div class="who"><span aria-hidden="true">{tl.icon}</span> <b>{target.prop ? target.prop.word : target.name}</b> <span class="muted small">{tl.word}</span></div>
              {#if onAct}
                <div class="acts">
                  {#each actions as { icon, verb }, i (verb)}
                    <button class:primary={i === 0} onclick={() => act(verb, target!.name)} aria-label="{verb} {target.name}">
                      <span aria-hidden="true">{icon}</span> {verb}{#if i === 0}<kbd class="key">F</kbd>{/if}
                    </button>
                  {/each}
                </div>
              {/if}
            </div>
          {/if}
        </div>
      </div>

      {#if help}
        <div class="help card" role="dialog" aria-label="Controls" data-hud>
          <b>Controls</b>
          <ul>
            <li><kbd>W A S D</kbd> / arrows — walk · <kbd>Shift</kbd> — run</li>
            <li>Click the view — look with the mouse · <kbd>Esc</kbd> lets go</li>
            <li><kbd>Q</kbd> <kbd>E</kbd> / <kbd>←</kbd> <kbd>→</kbd> — turn</li>
            <li><kbd>F</kbd> — first action on who you're looking at</li>
            <li>Touch: left thumb walks, right thumb looks, tap someone to pick them</li>
            <li>Gamepad: left stick walks, right stick looks, Ⓐ acts</li>
            <li>When the story moves on, the camera shows you; move to take over. If you were walking about, tap “▶ Watch what happened”.</li>
          </ul>
          <label class="small">Picture quality
            <select value={quality} onchange={(e) => setQ((e.currentTarget as HTMLSelectElement).value as Q)}>
              {#each QUALITIES as [v, t]}<option value={v}>{t}</option>{/each}
            </select>
          </label>
          <label class="check small"><input type="checkbox" bind:checked={debug} /> Show frame rate</label>
          <button class="small" onclick={() => (help = false)}>Close</button>
        </div>
      {/if}

      {#if debug && statLine}<div class="stats mono" data-hud>{statLine}</div>{/if}
    {/if}
  </div>
</div>

<style>
  .scene { position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column; }
  .scene.full { background: #000; }
  .scene-empty { margin: 1rem; }
  .stage { position: relative; flex: 1; min-height: 320px; overflow: hidden; border-radius: 10px; background: #07070b; outline: none; touch-action: none; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; color: #fff; font-family: var(--ui); }
  .scene.full .stage { border-radius: 0; }
  .stage.hidden { display: none; }
  .stage:focus-visible { box-shadow: inset 0 0 0 2px var(--gold); }
  .stage :global(canvas.scene-canvas) { position: absolute; inset: 0; width: 100%; height: 100%; display: block; touch-action: none; }
  .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }

  .vignette { position: absolute; inset: 0; pointer-events: none; background: radial-gradient(ellipse at center, transparent 55%, rgb(0 0 0 / 45%) 100%); }
  .fade { position: absolute; inset: 0; pointer-events: none; background: #000; opacity: 0; }

  .stick-base, .stick-knob { position: absolute; left: 0; top: 0; display: none; pointer-events: none; border-radius: 50%; }
  .stick-base { width: 112px; height: 112px; margin: -56px 0 0 -56px; border: 2px solid rgb(255 255 255 / 35%); background: rgb(0 0 0 / 22%); }
  .stick-knob { width: 50px; height: 50px; margin: -25px 0 0 -25px; background: rgb(255 255 255 / 45%); box-shadow: 0 0 8px rgb(0 0 0 / 40%); }

  /* The HUD: a column over the picture. Top bar and bottom stack split the height, never overlap. */
  .stage { container: scene / size; }
  .hud { position: absolute; inset: 0; display: flex; flex-direction: column; justify-content: space-between; gap: 8px; padding: 10px max(10px, env(safe-area-inset-right)) max(12px, env(safe-area-inset-bottom)) max(12px, env(safe-area-inset-left)); pointer-events: none; }
  .top { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 8px 10px; min-height: 0; flex: none; }
  .banner { order: 0; flex: 0 1 auto; min-width: 0; max-width: min(560px, 46%); padding: 0.5rem 1rem 0.55rem 0.9rem; border-left: 4px solid var(--gold); border-radius: 0 8px 8px 0; background: linear-gradient(90deg, rgb(10 16 12 / 85%), rgb(10 16 12 / 45%)); text-shadow: 0 1px 2px #000; animation: in 0.9s ease-out both; }
  .place { font: 600 1.35rem/1.2 var(--story); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .chip { display: inline-block; margin-top: 0.2rem; padding: 0.05rem 0.5rem; border-radius: 999px; font: 600 0.72rem/1.5 var(--ui); letter-spacing: 0.02em; color: #f3ecd8; background: rgb(255 255 255 / 12%); border: 1px solid rgb(255 255 255 / 18%); max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; vertical-align: middle; }
  .now { font-size: 1.02rem; opacity: 0.92; margin-top: 0.15rem; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; line-clamp: 3; overflow: hidden; }
  @keyframes in { from { opacity: 0; transform: translateX(-12px); } to { opacity: 1; transform: none; } }

  .mid { order: 1; flex: 1 1 0; display: flex; justify-content: center; min-width: 0; padding-top: 0.45rem; }
  .badge { padding: 0.25rem 0.75rem; border-radius: 999px; background: rgb(0 0 0 / 50%); border: 1px solid rgb(255 255 255 / 18%); font-size: 0.8rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
  .badge .short { display: none; }
  @container scene (max-width: 440px) {
    .watchbtn .long { display: none; }
    .watchbtn .short { display: inline; }
  }
  .badge.watch { border-color: var(--gold); color: var(--gold); }
  .watchbtn { pointer-events: auto; min-height: 2.25rem; padding: 0.3rem 0.9rem; font: 600 0.85rem var(--ui); color: #1b1407; background: var(--gold); border-color: var(--gold); box-shadow: 0 2px 10px rgb(0 0 0 / 45%); cursor: pointer; animation: capin 0.35s ease-out both; }

  .tools { order: 2; flex: none; display: flex; gap: 0.3rem; align-items: center; pointer-events: auto; }
  .tools button, .tools select { height: 2.5rem; min-width: 2.5rem; padding: 0 0.55rem; background: rgb(12 18 14 / 72%); color: #fff; border: 1px solid rgb(255 255 255 / 22%); border-radius: 8px; font-size: 1.05rem; }
  .tools select { width: auto; font-size: 0.85rem; }
  .tools button.on { border-color: var(--gold); color: var(--gold); }
  .help { position: absolute; right: 10px; top: 3.4rem; width: min(360px, calc(100% - 20px)); z-index: 3; color: var(--ink); display: flex; flex-direction: column; gap: 0.4rem; box-shadow: 0 8px 30px rgb(0 0 0 / 50%); }
  .help ul { margin: 0; padding-left: 1.1rem; display: flex; flex-direction: column; gap: 0.2rem; }
  .help button { align-self: flex-end; }
  kbd { font: 0.75rem var(--mono); padding: 0 0.3rem; border: 1px solid var(--line); border-radius: 4px; background: var(--panel-2); }
  .stats { position: absolute; right: 10px; top: 3.5rem; font-size: 0.7rem; padding: 0.15rem 0.45rem; border-radius: 4px; background: rgb(0 0 0 / 60%); color: #9fe; pointer-events: none; }
  .loading { position: absolute; inset: 0; display: grid; place-items: center; font: 1.1rem var(--story); color: var(--ink-2); pointer-events: none; }

  .cross { position: absolute; left: 50%; top: 50%; width: 8px; height: 8px; margin: -4px 0 0 -4px; border-radius: 50%; background: rgb(255 255 255 / 70%); box-shadow: 0 0 0 1px rgb(0 0 0 / 50%); pointer-events: none; transition: transform 0.12s; }
  .cross.hit { transform: scale(1.6); background: var(--gold); }

  .bottom .sound-caption { pointer-events: none; border-radius: 999px; background: rgb(8 13 12 / 85%); color: white; font-size: 0.88rem; padding: 0.25rem 0.75rem; }
  .sound-caption:empty { display: none; }
  .bottom { flex: 0 1 auto; min-height: 0; display: flex; flex-direction: column; align-items: center; justify-content: flex-end; gap: 0.5rem; }
  .bottom > :global(*) { pointer-events: auto; }
  .prompt { display: flex; flex-direction: column; gap: 0.4rem; align-items: center; padding: 0.5rem 0.75rem; border-radius: 10px; border: 2px solid; background: rgb(12 18 14 / 80%); box-shadow: 0 4px 18px rgb(0 0 0 / 45%); max-width: 100%; }
  .prompt .who { font-size: 1.05rem; }
  .prompt .muted { color: #c9c9b8; }
  .acts { display: flex; flex-wrap: wrap; gap: 0.35rem; justify-content: center; }
  .acts button { font-size: 0.95rem; padding: 0.4rem 0.8rem; min-height: 2.5rem; background: rgb(255 255 255 / 8%); color: #fff; border-color: rgb(255 255 255 / 25%); }
  .acts button.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-ink); }
  .key { margin-left: 0.4rem; font-size: 0.7rem; background: rgb(0 0 0 / 25%); border-color: rgb(0 0 0 / 25%); color: inherit; }

  .cap { display: flex; gap: 0.6rem; align-items: center; max-width: min(900px, 100%); padding: 0.45rem 0.9rem; border-radius: 8px; background: rgb(0 0 0 / 68%); font: 1.2rem/1.45 var(--story); text-align: center; text-shadow: 0 1px 2px #000; animation: capin 0.35s ease-out both; }
  .cap.show { font: 600 1.25rem/1.4 var(--ui); color: var(--gold); letter-spacing: 0.01em; }
  /* A spoken line: TV lower third, the speaker's name in their colour over the words. */
  .sub { display: flex; flex-direction: column; align-items: flex-start; gap: 0.15rem; max-width: min(860px, 100%); padding: 0.4rem 1rem 0.55rem; border-radius: 6px; background: linear-gradient(90deg, rgb(0 0 0 / 78%), rgb(0 0 0 / 62%)); text-shadow: 0 1px 2px #000; animation: capin 0.3s ease-out both; }
  .sub .speaker { font: 700 0.82rem/1.2 var(--ui); text-transform: uppercase; letter-spacing: 0.08em; padding-left: 0.45rem; border-left: 3px solid; }
  .sub .line { font: 1.22rem/1.4 var(--story); color: #fff; }
  .cap .skip { flex: none; background: transparent; border: 1px solid rgb(255 255 255 / 25%); color: #fff; padding: 0.1rem 0.45rem; min-height: 2rem; font-size: 0.9rem; }
  @keyframes capin { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }

  @media (max-width: 760px) {
    .stage { border-radius: 0; min-height: 260px; }
  }
  /* Narrow (a phone, or a slim panel): the toolbar and the badge share the first row, the banner
     gets the second; quality moves into the ? panel. */
  @container scene (max-width: 680px) {
    .mid { order: 0; justify-content: flex-start; padding-top: 0.4rem; }
    .tools { order: 1; }
    .tools .q { display: none; }
    .tools button { min-width: 2.35rem; height: 2.35rem; padding: 0 0.4rem; }
    .banner { order: 2; flex: 1 1 100%; max-width: none; padding: 0.4rem 0.8rem 0.45rem 0.7rem; }
    .badge.explore { display: none; }
    .badge.watch .long { display: none; }
    .badge.watch .short { display: inline; }
    .watchbtn { padding: 0.25rem 0.7rem; font-size: 0.8rem; }
    .place { font-size: 1.12rem; }
    .now { font-size: 0.92rem; -webkit-line-clamp: 2; line-clamp: 2; }
    .cap { font-size: 1.05rem; }
    .cap.show { font-size: 1.08rem; }
    .sub .line { font-size: 1.05rem; }
    .chip { font-size: 0.68rem; }
  }
  @container scene (max-width: 1100px) {
    .badge.watch .long { display: none; }
    .badge.watch .short { display: inline; }
  }
  /* Short (the panel at ~40% of a phone): tighter type, a one-row interact card. */
  @container scene (max-height: 480px) {
    .hud { padding-top: 6px; padding-bottom: 8px; gap: 6px; }
    .top { gap: 6px 8px; }
    .now { -webkit-line-clamp: 1; line-clamp: 1; }
    .place { font-size: 1.02rem; }
    .cap { font-size: 0.98rem; line-height: 1.35; padding: 0.3rem 0.7rem; }
    .cap > span, .cap.show { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; line-clamp: 3; overflow: hidden; }
    .cap.show { font-size: 1rem; }
    .sub { padding: 0.3rem 0.7rem 0.4rem; }
    .sub .line { font-size: 0.98rem; line-height: 1.32; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; line-clamp: 3; overflow: hidden; }
    .chip { display: none; }
    .prompt { flex-direction: row; flex-wrap: wrap; justify-content: center; gap: 0.3rem 0.6rem; padding: 0.35rem 0.55rem; }
    .prompt .who { font-size: 0.95rem; }
    .acts button { min-height: 2.2rem; padding: 0.25rem 0.6rem; font-size: 0.88rem; }
    .bottom { gap: 0.35rem; }
  }
  @media (prefers-reduced-motion: reduce) {
    .banner, .cap, .sub { animation: none; }
    .cross { transition: none; }
  }
</style>
