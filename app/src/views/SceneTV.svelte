<script lang="ts" module>
  // Scene.svelte (and through it three.js) is only fetched the first time a Scene is shown, so
  // the story screen pays nothing for it until then.
  let loading: Promise<any> | null = null;
  export function loadScene() {
    return (loading ??= import("./Scene.svelte").then((m) => m.default));
  }

  const KEY = "ck-scene";
  type Saved = { on?: boolean; h?: number };
  function read(): Saved {
    try {
      return JSON.parse(localStorage.getItem(KEY) ?? "{}");
    } catch {
      return {};
    }
  }
  function write(s: Saved) {
    try {
      localStorage.setItem(KEY, JSON.stringify({ ...read(), ...s }));
    } catch {
      /* private browsing: it lasts this visit */
    }
  }
  /** Was the Scene left open last time (in this browser/app)? */
  export function sceneOn(): boolean {
    return !!read().on;
  }
  export function rememberScene(on: boolean) {
    write({ on });
  }
</script>

<script lang="ts">
  import type { TileMapView } from "../scene/types";

  // The Scene as a "TV" above the story: a 3-D, first-person view of the picture map, which can be
  // made taller or shorter by dragging its bottom edge and is put away with ✕.
  let { data, onAct, entryText = "", close, fill = false, me = "" }: {
    data: TileMapView | null;
    /** The character this player plays (never offered as a target). */
    me?: string;
    onAct?: (text: string) => void;
    entryText?: string;
    close?: () => void;
    /** Fill the parent instead of keeping its own (draggable) height. */
    fill?: boolean;
  } = $props();

  // Height in CSS pixels; by default about half the window, less on a phone.
  const narrow = typeof window !== "undefined" && window.innerWidth <= 760;
  const fallbackH = Math.round((typeof window !== "undefined" ? window.innerHeight : 800) * (narrow ? 0.4 : 0.55));
  let h = $state(read().h ?? fallbackH);
  const maxH = () => Math.max(160, window.innerHeight - 220);
  const shown = $derived(Math.min(Math.max(140, h), typeof window !== "undefined" ? maxH() : h));

  function drag(e: PointerEvent) {
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const y0 = e.clientY, h0 = shown;
    const move = (m: PointerEvent) => (h = Math.min(maxH(), Math.max(140, h0 + m.clientY - y0)));
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      write({ h });
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  }
</script>

<div class="tv" class:fill style:height={fill ? undefined : `${shown}px`}>
  <div class="screen">
    {#if !data || !data.rows?.length}
      <div class="empty small muted">
        <p>🎬 The Scene shows the picture map in 3-D, from the party's eyes.</p>
        <p>It appears once the map has an area: start or continue the story and it draws itself.</p>
      </div>
    {:else}
      {#await loadScene()}
        <div class="empty small muted">Loading the Scene…</div>
        {#if close}<button class="ghost small x" aria-label="Hide the Scene" title="Hide the Scene" onclick={close}>✕</button>{/if}
      {:then Scene}
        <Scene {data} {onAct} {entryText} {me} onClose={close} />
      {:catch e}
        <div class="empty small error">The Scene couldn't load: {e}</div>
        {#if close}<button class="ghost small x" aria-label="Hide the Scene" title="Hide the Scene" onclick={close}>✕</button>{/if}
      {/await}
    {/if}
  </div>
  <!-- Once the Scene is up, ✕ lives in its own toolbar (no overlap); before that, here. -->
  {#if close && (!data || !data.rows?.length)}<button class="ghost small x" aria-label="Hide the Scene" title="Hide the Scene" onclick={close}>✕</button>{/if}
  {#if !fill}
    <div class="grip" role="separator" aria-orientation="horizontal" aria-label="Drag to resize the Scene" title="Drag to resize" onpointerdown={drag}></div>
  {/if}
</div>

<style>
  .tv { position: relative; flex: none; display: flex; flex-direction: column; background: #07070b; border-bottom: 1px solid var(--line); min-height: 140px; }
  .tv.fill { flex: 1; min-height: 0; border: none; }
  .screen { position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
  .empty { margin: auto; padding: 1rem; text-align: center; max-width: 34rem; }
  .x { position: absolute; top: 6px; right: 6px; z-index: 5; background: rgb(0 0 0 / 45%); color: #fff; }
  .grip { height: 10px; flex: none; cursor: ns-resize; touch-action: none; background: var(--panel); border-top: 1px solid var(--line); position: relative; }
  .grip::after { content: ""; position: absolute; left: 50%; top: 3px; width: 40px; height: 3px; margin-left: -20px; border-radius: 2px; background: var(--ink-2); opacity: .5; }
  @media (max-width: 760px) { .grip { height: 16px; } .grip::after { top: 6px; } }
</style>
