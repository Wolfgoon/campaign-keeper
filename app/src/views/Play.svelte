<script lang="ts">
  import { onMount, tick } from "svelte";
  import { writeText } from "../lib/clipboard";
  import { call, onGame, onTable, md, toast, MODELS, AGY_MODELS } from "../lib/api";
  import { music } from "../lib/music.svelte";
  import { platform } from "../lib/platform.svelte";
  import Art from "./Art.svelte";
  import Maps from "./Maps.svelte";
  import MapTab from "./MapTab.svelte";
  import LedgerDock from "./LedgerDock.svelte";
  import { speakEntry, stopSpeaking } from "../lib/voice.svelte";
  import Entry from "./Entry.svelte";
  import Status from "./Status.svelte";
  import Activity from "./Activity.svelte";
  import Sound from "./Sound.svelte";
  import Voices from "./Voices.svelte";
  import SceneTV, { sceneOn, rememberScene } from "./SceneTV.svelte";

  let { cfg, save, go } = $props();

  let entries = $state<any[]>([]);
  let start = $state(0);
  let stream = $state("");
  let status = $state("");
  let busy = $state(false);
  let info = $state<any>({});
  let rules = $state<any>(null);
  let input = $state("");
  let mode = $state("do");
  let side = $state("status");
  let table = $state<any>(null);
  let memoryLine = $state("");
  let pics = $state<any[]>([]);
  let maps = $state<any[]>([]);
  let tracks = $state<any[]>([]);
  let log: HTMLDivElement;
  let scrolledUp = $state(false);
  let openActivity = $state<any>(null);
  let gmChat = $state(false);
  let focusMode = $state(typeof localStorage !== "undefined" && localStorage.getItem("ck-focus") === "1");
  let paletteOpen = $state(false);
  let paletteQuery = $state("");
  let paletteInput = $state<HTMLInputElement>();
  // On a narrow screen the side panel is a full-screen sheet, opened from the composer.
  let sideOpen = $state(false);
  // The Scene: the picture map in 3-D, as a "TV" above the story. Remembered between visits.
  let tv = $state(sceneOn());
  let sceneData = $state<any>(null);
  let box = $state<HTMLTextAreaElement>();

  const MODES = [["do", "> Do"], ["say", '" Say'], ["story", "~ Story"], ["ooc", "? OOC"], ["declare", "! Declare"]];

  function toggleFocus() {
    focusMode = !focusMode;
    try { localStorage.setItem("ck-focus", focusMode ? "1" : "0"); } catch {}
  }

  async function openPalette() {
    paletteQuery = "";
    paletteOpen = true;
    await tick();
    paletteInput?.focus();
  }

  async function onDirectorNote(kind: string, more: boolean) {
    try {
      const msg = await call<string>("director_note", { kind, more });
      toast(msg);
    } catch (e) {
      toast(e);
    }
  }
  // Out of character: the GM answers plainly and the story stays exactly where it was. These fill
  // the box rather than send, so nothing goes that the player hasn't read.
  const OOC_ASKS = [
    ["✔ Confirm", "Confirm what's true right now, out of character: what has definitely happened, what we know for certain, and what is still unclear. Don't continue the story."],
    ["🔍 More detail", "More detail, please, out of character: what's in front of me, what I can see, hear, smell and touch, who is here and what they are doing, and anything I could use. Be concrete and specific, and keep it consistent with what is already written."],
    ["🧷 No retcons", "Out of character: check this chat and the campaign files for anything that contradicts what we have already established. Nothing that has happened may be changed, softened or rewritten. If something is wrong, tell me plainly instead of narrating it away."],
    ["📒 Books", "Bookkeeping, out of character: go through what has happened and bring my status up to date: inventory (items gained, used, sold, lost), money, health and conditions. Change the status window to match, then list what you changed. No new events. Also: "],
  ];
  const hasSave = $derived(!!info.saves);

  function nearBottom() {
    return !log || log.scrollHeight - log.scrollTop - log.clientHeight < 200;
  }
  function onScroll() {
    scrolledUp = !nearBottom();
  }
  async function toBottom() {
    await tick();
    if (log) {
      log.scrollTop = log.scrollHeight;
      scrolledUp = false;
    }
  }

  async function refresh(forceBottom = false) {
    const stick = forceBottom || nearBottom();
    const r = await call("get_entries", { limit: Math.max(50, entries.length) });
    const before = entries.length ? entries[entries.length - 1]?.idx : -1;
    entries = r.entries;
    start = r.start;
    info = { ...(await call("play_state")), saves: info.saves };
    busy = info.busy;
    rules = await call("rpg_state");
    const last = entries[entries.length - 1];
    if (last && last.idx !== before && last.role === "assistant") onNewReply(last);
    if (stick) await toBottom();
  }

  function onNewReply(e: any) {
    // An answer to an out-of-character question is not story: nothing to score, nothing to read out.
    if (e.ooc) return;
    music.apply(e);
    if (cfg.tts_auto) speakEntry(e.text, e.voices, cfg.tts_speed);
  }

  async function older() {
    const h = log.scrollHeight;
    const r = await call("get_entries", { before: start, limit: 50 });
    entries = [...r.entries, ...entries];
    start = r.start;
    await tick();
    log.scrollTop = log.scrollHeight - h;
  }

  function compose() {
    const t = input.trim();
    if (!t) return "";
    if (t.startsWith("/") || t.startsWith(">") || t.startsWith('"') || t.startsWith("~") || t.startsWith("?") || t.startsWith("! ")) return t;
    if (mode === "declare") return `! ${t}`;
    if (mode === "ooc") return `? ${t}`;
    if (mode === "say") return `"${t}"`;
    if (mode === "story") return `~ ${t}`;
    return `> ${t}`;
  }

  async function send(text?: string, label?: string) {
    const body = text ?? compose();
    if (!body) return;
    if (text === undefined) input = "";
    stopSpeaking();
    // A question asked out of character or a player-authored canon declaration stays outside table rounds.
    const ooc = body.startsWith("?") || body.startsWith("/ooc") || body.startsWith("! ") || body.startsWith("/declare ");
    try {
      if (gmChat) await call("send_text", { text: body, private: true });
      else if (table && !ooc && !body.startsWith("/")) {
        await call("table_host_action", { text: body, gmNarration: table.host_is_gm });
        toast("Locked in. Waiting for the table.");
      } else await call("send_text", { text: body, label });
      await refresh(true);
    } catch (e) {
      toast(e);
    }
  }

  function keydown(e: KeyboardEvent) {
    // A phone keyboard's Enter makes a new line; the Send button sends.
    if (e.key === "Enter" && !e.shiftKey && !platform.mobile) {
      e.preventDefault();
      send();
    }
  }

  async function begin(how: string) {
    try {
      await call("begin", { how });
      await refresh(true);
    } catch (e) {
      toast(e);
    }
  }

  async function endChat() {
    if (!confirm("Archive this chat and go back to the start screen? Nothing is deleted.")) return;
    music.stop();
    await call("end_chat");
    entries = [];
    await refresh();
  }

  async function loadSide() {
    pics = await call("pictures");
    maps = await call("maps");
    tracks = await call("tracks");
    table = await call("table_state");
    const o = await call("overview");
    info.saves = o.counts["Saves"];
  }

  const wantScene = $derived(tv || side === "scene");
  const loadScene = async () => (sceneData = await call("tilemap").catch(() => null));
  $effect(() => {
    if (wantScene) loadScene();
  });
  function showTV(on: boolean) {
    tv = on;
    rememberScene(on);
    if (on) sideOpen = false;
  }
  /** The latest thing the GM said in the story, for the Scene's captions. */
  const lastGm = $derived([...entries].reverse().find((e) => e.role === "assistant" && !e.ooc && !e.private)?.text ?? "");

  /** "Talk"/"Attack"… tapped in the Scene: put it in the box, appending safely if a draft exists. */
  async function fromScene(text: string) {
    let t = text.trim();
    const existing = input.trim();
    if (existing) {
      input = `${existing}${existing.endsWith(".") || existing.endsWith(";") ? " " : "; "}${t}`;
      toast("Appended Scene action to your draft.");
    } else {
      if (t.startsWith('"')) {
        mode = "say";
        t = t.replace(/^"+|"+$/g, "");
      } else {
        mode = "do";
        t = t.replace(/^>\s*/, "");
      }
      input = t;
    }
    sideOpen = false;
    await tick();
    box?.focus();
    box?.setSelectionRange(input.length, input.length);
  }

  const paletteItems = $derived.by(() => {
    const all = [
      { id: "focus", icon: "🎯", label: focusMode ? "Exit Focus Mode" : "Enter Focus Mode", hint: "⌘⇧F", run: () => toggleFocus() },
      { id: "tv", icon: "🎬", label: tv ? "Hide 3-D Scene above story" : "Show 3-D Scene above story", hint: "", run: () => showTV(!tv) },
      { id: "save", icon: "💾", label: "Save campaign checkpoint (/save)", hint: "⌘S", run: () => !busy && send("/save") },
      { id: "retry", icon: "↻", label: "Retry last GM reply (/retry)", hint: "", run: () => !busy && entries.length && send("/retry") },
      { id: "undo", icon: "↺", label: "Undo last turn & rewind Scene (/undo)", hint: "", run: () => !busy && entries.length && send("/undo") },
      { id: "continue", icon: "▶", label: "Continue story (/continue)", hint: "", run: () => !busy && send("/continue") },
      { id: "scene", icon: "🌄", label: "Re-describe the scene (/scene)", hint: "", run: () => !busy && send("/scene") },
      { id: "declare", icon: "✦", label: "Declare player-authored canon (! Declare)", hint: "⌘5", run: () => { mode = "declare"; tick().then(() => box?.focus()); } },
      { id: "party", icon: "👥", label: "Open Party & shared notes", hint: "", run: () => go("party") },
      { id: "scribe", icon: "✏", label: "Open Scribe (edit campaign files)", hint: "", run: () => go("host:scribe") },
      { id: "ledger", icon: "📒", label: "Open Ledger (bookkeeping)", hint: "", run: () => go("host:ledger") },
      { id: "copy", icon: "📋", label: "Copy whole game for another chat", hint: "", run: () => copyGame() },
      { id: "end", icon: "📦", label: "Archive chat & return to start screen", hint: "", run: () => entries.length && endChat() },
    ];
    const q = paletteQuery.trim().toLowerCase();
    return q ? all.filter((x) => x.label.toLowerCase().includes(q)) : all;
  });

  function runPaletteItem(item: { run: () => any }) {
    paletteOpen = false;
    item.run();
  }

  async function copyGame() {
    await writeText(await call<string>("export_all"));
    toast("Copied the whole game. Paste it into a new chat on claude.ai.");
  }

  onMount(() => {
    refresh(true);
    loadSide();
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        toggleFocus();
      } else if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
        if (e.key.toLowerCase() === "k") { e.preventDefault(); if (paletteOpen) paletteOpen = false; else openPalette(); }
        else if (e.key === "1") { e.preventDefault(); mode = "do"; box?.focus(); }
        else if (e.key === "2") { e.preventDefault(); mode = "say"; box?.focus(); }
        else if (e.key === "3") { e.preventDefault(); mode = "story"; box?.focus(); }
        else if (e.key === "4") { e.preventDefault(); mode = "ooc"; box?.focus(); }
        else if (e.key === "5") { e.preventDefault(); mode = "declare"; box?.focus(); }
        else if (e.key.toLowerCase() === "s") { e.preventDefault(); if (!busy) send("/save"); }
      } else if (e.key === "Escape") {
        if (paletteOpen) paletteOpen = false;
        else if (sideOpen) sideOpen = false;
      }
    };
    window.addEventListener("keydown", onKey);
    const a = onGame(async (kind, data) => {
      if (kind === "stream") {
        const stick = nearBottom();
        stream = data;
        if (stick) toBottom();
      } else if (kind === "status") status = data;
      else if (kind === "entry") await refresh(true);
      else if (kind === "done") {
        stream = "";
        status = "";
        await refresh();
        loadSide();
      } else if (kind === "error") toast(data);
      else if (kind === "note" || kind === "system") {
        if (kind === "system" && String(data).includes("\n")) entries.push({ idx: -entries.length - 1, role: "assistant", text: "```\n" + data + "\n```" });
        else toast(data);
      } else if (kind === "memory") memoryLine = data;
      else if (kind === "tilemap" && wantScene) loadScene();
    });
    const b = onTable(async () => (table = await call("table_state")));
    return () => {
      window.removeEventListener("keydown", onKey);
      a.then((f) => f());
      b.then((f) => f());
    };
  });

  /** Everyone else has acted, and the round is waiting on the host. */
  const waitingOnYou = $derived.by(() => {
    if (!table || busy) return false;
    const seats = (table.table?.seats ?? []).filter((s: any) => s.admitted && s.connected && s.character);
    const done = table.host_is_gm ? table.table?.narration : table.table?.host_action;
    return seats.length > 0 && !done && seats.every((s: any) => s.acted);
  });

  const pctContext = $derived(info.context_limit ? Math.min(100, (info.last_prompt_tokens / info.context_limit) * 100) : 0);
  // A host playing a character sees that character's sheet, exactly as their players do.
  const hostPlays = $derived<string | null>(table && !table.host_is_gm ? (table.host_character ?? "") : null);
</script>

<div class="play" class:focus-mode={focusMode}>
  <div class="story">
    {#if tv}<SceneTV data={sceneData} me={hostPlays ?? ""} onAct={fromScene} entryText={lastGm} close={() => showTV(false)} />{/if}
    <div class="log-wrap">
    <div class="log" bind:this={log} onscroll={onScroll}>
      <div class="log-inner">
        {#if start > 0}<button class="ghost" onclick={older}>⬆ Show older</button>{/if}
        {#if !entries.length && !busy}
          <div class="card col" style="margin-top:8vh">
            <h2>{cfg.engine === "antigravity" ? "Antigravity" : cfg.engine === "other" ? (cfg.other_model || "Your chosen model") : cfg.engine === "opencode" ? (cfg.opencode_model || "OpenCode") : "Claude"} runs the game as your Game Master</h2>
            <p class="muted">It follows the campaign's instructions and everything in its files, and it remembers.</p>
            {#if hasSave}<button class="primary" onclick={() => begin("save")}>▶ Resume from the latest save</button>{/if}
            <button class:primary={!hasSave} onclick={() => begin("new")}>✨ Start a new game</button>
            <button onclick={() => begin("files")}>▶ Resume from the campaign files</button>
            <div class="row">
              <button class="ghost" onclick={copyGame}>📋 Copy for a chat elsewhere</button>
              <button class="ghost" onclick={() => go("host")}>👥 Play together</button>
            </div>
          </div>
        {/if}
        {#each entries as e (e.idx)}
          {#if !e.private || gmChat}<Entry {e} speak={(x: any) => speakEntry(x.text, x.voices, cfg.tts_speed)} {onDirectorNote} />{/if}
        {/each}
        {#if stream}<div class="msg-gm">{@html md(stream)}</div>{/if}
        {#if busy && !stream}<div class="msg-note thinking">{status || "The Game Master is writing…"}</div>{/if}
      </div>
    </div>
    {#if scrolledUp && entries.length}
      <button class="jump-latest" onclick={toBottom} aria-label="Jump to latest message">↓ Latest</button>
    {/if}
    </div>
    <div class="composer">
      <div class="composer-inner">
        <div class="row modes" role="group" aria-label="Input mode">
          {#each MODES as [id, name]}
            <button
              class:on={mode === id}
              class:declare-mode={id === "declare"}
              title={id === "ooc" ? "Ask out of character: confirm what's true, ask for more detail, or say what may not change" : id === "declare" ? "Declare player-authored canon: pin a world or character fact directly to Pinned Memory" : undefined}
              onclick={() => (mode = id)}>{name}</button>
          {/each}
          <span class="grow"></span>
          {#if table?.host_is_gm}<label class="row small"><input type="checkbox" bind:checked={gmChat} /> 🔒 GM chat</label>{/if}
          <button class="ghost small" disabled={busy || !entries.length} title="Discard the GM's last reply and get a new one. Checks stand." onclick={() => send("/retry")}>↻ Retry</button>
          <button class="ghost small" disabled={busy || !entries.length} title="Remove your last message and the GM's reply (rewinds Scene too)" onclick={() => send("/undo")}>↺ Undo</button>
          {#if !focusMode}
            <button class="ghost small" disabled={busy} onclick={() => send("/continue")}>Continue</button>
            <button class="ghost small" disabled={busy} title="Ask the GM to set the scene again" onclick={() => send("/scene")}>Scene</button>
            <button class="ghost small" class:on={tv} aria-pressed={tv} title="Show the story in 3-D above the log" onclick={() => showTV(!tv)}>🎬 3-D</button>
            <button class="ghost small" disabled={busy} onclick={() => send("/save")}>💾 /save</button>
            <button class="ghost small" onclick={() => go("party")}>👥 Party</button>
            <button class="ghost small" onclick={() => go("host:scribe")}>✏ Scribe</button>
            <button class="ghost small" title="Fix inventory, money and health outside the story" onclick={() => go("host:ledger")}>📒 Ledger</button>
          {/if}
          <button class="ghost small" class:on={focusMode} aria-pressed={focusMode} title="Focus Mode: hide side panel and secondary controls (⌘⇧F)" onclick={toggleFocus}>🎯 {focusMode ? "Unfocus" : "Focus"}</button>
          <button class="ghost small" title="Command Palette (⌘K)" onclick={openPalette}>⌘K</button>
          <button class="small narrow-only" onclick={() => { sideOpen = true; loadSide(); }}>☰ Status, map, music…</button>
          {#if busy}<button class="small danger" onclick={() => call("stop_turn")}>⏹ Stop</button>{/if}
        </div>
        {#if mode === "declare"}
          <div class="row small" role="note" style="color:var(--gold)">
            <span>✦ Player-authored canon — pinned straight to Pinned Memory so the GM honours it as established fact.</span>
          </div>
        {/if}
        {#if mode === "ooc"}
          <div class="row" role="group" aria-label="Out-of-character asks">
            <span class="small muted">Out of character:</span>
            {#each OOC_ASKS as [name, ask]}
              <button class="small" title={ask} onclick={() => (input = ask)}>{name}</button>
            {/each}
          </div>
        {/if}
        {#if waitingOnYou}
          <div class="row small" role="status">
            <span class="grow" style="color:var(--gold)">Everyone else is ready. The round is waiting for you.</span>
            <button onclick={() => call("table_send_now").then(() => loadSide()).catch(toast)}>▶ Send the round now</button>
          </div>
        {/if}
        <div class="send-row">
          <textarea rows="2" bind:this={box} bind:value={input} onkeydown={keydown} placeholder={mode === "declare" ? "Declare a canon fact (e.g. I know a fence at the docks named Marnie)" : mode === "ooc" ? "Ask out of character: confirm, more detail, no retcons" : 'What do you do?   > act   "speak"   ~ narrate   ? ask   ! declare   ⌘K'} aria-label="Your action"></textarea>
          <button class="primary narrow-only" disabled={!input.trim()} onclick={() => send()}>Send</button>
        </div>
        <div class="row small muted">
          <div class="gauge" class:high={pctContext > 85} title="Context used before older turns get condensed"><i style:width="{pctContext}%"></i></div>
          <span>{Math.round((info.last_prompt_tokens ?? 0) / 1000)}k / {Math.round((info.context_limit ?? 0) / 1000)}k</span>
          {#if info.condensed?.times}<span>· condensed {info.condensed.times}×</span>{/if}
          {#if info.cost}<span>· ≈ ${info.cost.toFixed(2)}</span>{/if}
          {#if cfg.engine === "antigravity"}
            <select class="small" style="width:auto;padding:2px 6px" bind:value={cfg.agy_model} onchange={() => save?.()} aria-label="Antigravity model" title="Switch who runs the GM in Antigravity">
              {#each AGY_MODELS as m}<option value={m.id}>{m.name}</option>{/each}
            </select>
          {:else if cfg.engine === "claude_code" || cfg.engine === "api"}
            <select class="small" style="width:auto;padding:2px 6px" bind:value={cfg.model} onchange={() => save?.()} aria-label="Claude model" title="Switch Claude model">
              {#each MODELS as m}<option value={m.id}>{m.name}</option>{/each}
            </select>
          {:else if cfg.engine === "opencode"}
            <span class="engine-tag" title="OpenCode ({cfg.opencode_plan || 'go'})">OpenCode · {cfg.opencode_model || "auto"}</span>
          {:else if cfg.engine === "other" && cfg.other_model}
            <span class="engine-tag">{cfg.other_model}</span>
          {/if}
          <span class="grow" style="text-align:right">{memoryLine}</span>
          {#if entries.length}<button class="ghost small" onclick={endChat}>End chat…</button>{/if}
        </div>
      </div>
    </div>
  </div>

  <aside class="side" class:open={sideOpen}>
    <div class="side-tabs">
      <button class="tab narrow-only" style="flex:none" aria-label="Back to the story" onclick={() => (sideOpen = false)}>← Story</button>
      {#each [["status", "Status"], ["map", "🗺"], ["scene", "🎬"], ["music", "🎵"], ["pics", "🖼"], ["voices", "💬"]] as [id, name]}
        <button class="tab" class:on={side === id} aria-label={id} onclick={() => { side = id; loadSide(); }}>{name}</button>
      {/each}
    </div>
    <div class="side-body">
      {#if side === "status"}
        <Status bind:rules only={hostPlays} />
      {:else if side === "pics"}
        {#if !pics.length}<p class="small muted">None yet. The GM draws maps, items and characters when they matter to the story.</p>{/if}
        {#each pics as p}<Art {p} />{/each}
      {:else if side === "map"}
        <div style="height:60vh;display:flex;flex-direction:column"><MapTab /></div>
        <Maps list={maps} />
      {:else if side === "scene"}
        {#if tv}
          <p class="small muted">The Scene is showing above the story.</p>
          <button onclick={() => showTV(false)}>Hide it</button>
        {:else}
          <div style="height:60vh;display:flex;flex-direction:column"><SceneTV fill data={sceneData} me={hostPlays ?? ""} onAct={fromScene} entryText={lastGm} /></div>
          <button onclick={() => showTV(true)}>🎬 Show it above the story</button>
          <p class="small muted">Walk with WASD and the mouse (or drag and the stick on a phone). Look at someone and tap Talk or Attack to put it in your box.</p>
        {/if}
      {:else if side === "music"}
        <Sound {cfg} />
        {#if !tracks.length}<p class="small muted">The GM's tracks appear here once it composes some.</p>{/if}
        {#each tracks as t}
          <div class="track">
            <button class="ghost" aria-label="Play {t.title}" onclick={() => music.play(t)}>▶</button>
            <span class="grow">{t.title}</span>
          </div>
        {/each}
      {:else if side === "voices"}
        <Voices {cfg} />
      {/if}
    </div>
  </aside>
</div>

{#each info.activities ?? [] as a (a.id)}
  {#if !openActivity}
    <button class="toast" onclick={() => (openActivity = a)}>{a.icon ?? "✍"} {a.title ?? "An activity is open"}</button>
  {/if}
{/each}
<LedgerDock open={() => go("host:ledger")} />

{#if openActivity}
  <Activity a={openActivity}
    submit={async (text: string, id: number) => { openActivity = null; await call("activity_close", { id }); await send(text); }}
    close={async (id: number) => { openActivity = null; await call("activity_close", { id }); await refresh(); }} />
{/if}

{#if paletteOpen}
  <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
  <div class="modal-back" onclick={(e) => { if (e.target === e.currentTarget) paletteOpen = false; }}>
    <div class="card col palette" role="dialog" aria-label="Command palette">
      <input
        bind:this={paletteInput}
        bind:value={paletteQuery}
        placeholder="Type a command… (Esc to close)"
        onkeydown={(e) => {
          if (e.key === "Enter" && paletteItems.length) { e.preventDefault(); runPaletteItem(paletteItems[0]); }
          else if (e.key === "Escape") paletteOpen = false;
        }}
      />
      <div class="palette-list">
        {#each paletteItems as item (item.id)}
          <button class="palette-item" onclick={() => runPaletteItem(item)}>
            <span>{item.icon} {item.label}</span>
            {#if item.hint}<kbd>{item.hint}</kbd>{/if}
          </button>
        {/each}
        {#if !paletteItems.length}<div class="small muted" style="padding:8px">No matching commands.</div>{/if}
      </div>
    </div>
  </div>
{/if}
