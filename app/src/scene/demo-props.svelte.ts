// The demo page's live props for Scene.svelte. A `$state` object handed to `mount` stays reactive,
// so the demo can push new views into a mounted Scene (walk tweens, director) without remounting.
// Runes only work in .svelte(.ts) files, hence this tiny module.
import type { TileMapView } from "./types";

export function liveProps(onAct: (text: string) => void) {
  const p = $state({ data: null as TileMapView | null, entryText: "", onAct });
  return p;
}
