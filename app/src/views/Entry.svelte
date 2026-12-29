<script lang="ts">
  import { md } from "../lib/api";
  import Art from "./Art.svelte";

  let { e, speak = null, onDirectorNote = null } = $props();

  let notesOpen = $state(false);
  let noted = $state("");

  const good = (t: string) => t === "decisive" || t === "success" || t === "cost";
  const TIER: Record<string, string> = { decisive: "Decisive success", success: "Success", cost: "Success at a cost", failure: "Failure", disaster: "Disaster" };
  const noteClass = (c: string) => (c.startsWith("Refused") ? "no" : /LEVEL UP|SKILL UP/.test(c) ? "up" : "");
  const sign = (n: number) => (n > 0 ? `+${n}` : `${n}`);

  const DIRECTOR_ASKS: [string, string][] = [
    ["detail", "Sensory detail"],
    ["pacing", "Brisk pace"],
    ["dialogue", "NPC voice"],
    ["brevity", "Concise"],
    ["tension", "Tension"],
  ];

  function tierFor(diff: number): string {
    if (diff >= 5) return "decisive";
    if (diff >= 0) return "success";
    if (diff >= -2) return "cost";
    if (diff >= -6) return "failure";
    return "disaster";
  }

  /**
   * The Verdict: compute each contributing step and detect deterministically whether a single
   * item, skill rank, condition, or circumstance changed the outcome tier.
   */
  function verdictInfo(c: any) {
    const parts: { label: string; value: number; kind: string; decisive?: boolean }[] = [
      { label: c.attribute || "Base", value: Number(c.attribute_value) || 0, kind: "attr" },
    ];
    if (c.rank) parts.push({ label: `Rank ${c.rank}`, value: c.rank * 2, kind: "rank" });
    if (c.gear) parts.push({ label: c.gear_item || "Gear", value: c.gear, kind: "gear" });
    if (c.conditions) parts.push({ label: "Conditions", value: c.conditions, kind: "cond" });
    for (const x of c.circumstances ?? []) {
      parts.push({ label: x.label, value: x.value, kind: "circ" });
    }
    const baseDiff = (Number(c.score) || 0) - (Number(c.target) || 0);
    const actualTier = c.tier || tierFor(baseDiff);
    let savedBy: string | null = null;
    let tippedBy: string | null = null;
    for (const p of parts) {
      if (p.kind === "attr" || !p.value) continue;
      const withoutTier = tierFor(baseDiff - p.value);
      if (withoutTier !== actualTier) {
        p.decisive = true;
        if (p.value > 0 && !savedBy) savedBy = p.label;
        else if (p.value < 0 && !tippedBy) tippedBy = p.label;
      }
    }
    const margin = baseDiff;
    const fill = Math.max(8, Math.min(100, Math.round(((Number(c.score) || 0) / Math.max(1, (Number(c.target) || 10) + 5)) * 100)));
    const targetPos = Math.max(10, Math.min(92, Math.round(((Number(c.target) || 10) / Math.max(1, (Number(c.target) || 10) + 5)) * 100)));
    return { parts, savedBy, tippedBy, margin, fill, targetPos };
  }

  async function sendNote(kind: string, more: boolean) {
    if (!onDirectorNote) return;
    await onDirectorNote(kind, more);
    noted = `${more ? "+" : "−"} ${kind}`;
    notesOpen = false;
  }

  const unesc = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

  /** What everyone did this round, so the whole table can read it. */
  function roundLines(xml: string) {
    const out: { who: string; what: string }[] = [];
    for (const m of xml.matchAll(/<(action|absent|narration)\b([^>]*?)(\/?)>(?:([\s\S]*?)<\/\1>)?/g)) {
      const name = unesc(m[2].match(/(?:character|by)="([^"]*)"/)?.[1] ?? "");
      if (m[1] === "absent") out.push({ who: name, what: "is away" });
      else if (m[3]) out.push({ who: name, what: "holds back" });
      else out.push({ who: name, what: unesc(m[4] ?? "").replace(/<drawing[\s\S]*<\/drawing>/, "(a drawing)") });
    }
    return out;
  }
</script>

{#if e.canon}
  <div class="msg-canon" role="note">
    <div class="canon-head">✦ CANON DECLARED · PINNED TO MEMORY</div>
    <div>{e.text}</div>
  </div>
{:else if e.role === "user"}
  {#if e.ooc}
    <div class="msg-ooc"><b>OOC</b>{e.text.replace(/^\s*(\?|\/ooc)\s*/, "")}</div>
  {:else if e.label && e.label !== "Round" && e.text !== e.label && e.text.startsWith("/load")}
    <div class="msg-note">{e.label}</div>
  {:else if e.text.startsWith("<round>")}
    <div class="round">
      {#each roundLines(e.text) as l}<div><b>{l.who}</b> {l.what}</div>{/each}
    </div>
  {:else if e.text.startsWith("<gm_private>")}
    <div class="msg-you">🔒 {e.text.replace(/<\/?gm_private>/g, "")}</div>
  {:else}
    <div class="msg-you">{e.text}</div>
  {/if}
  {#each e.rpg?.checks ?? [] as c}
    {@const v = verdictInfo(c)}
    <div class="sys verdict" class:verdict-good={good(c.tier)} class:verdict-bad={!good(c.tier)}>
      <div class="verdict-head">
        <b>[ VERDICT ] {c.skill}</b>{#if c.subject}<span class="why"> · {c.subject}</span>{/if}
        <span class="grow"></span>
        <span class="tier" class:good={good(c.tier)} class:bad={!good(c.tier)}>{TIER[c.tier]}</span>
      </div>
      <div class="verdict-meter" aria-label="Score {c.score} against target {c.target}">
        <i class="verdict-fill" style:width="{v.fill}%"></i>
        <b class="verdict-target" style:left="{v.targetPos}%" title="Target {c.target} ({c.target_label})"></b>
      </div>
      <div class="verdict-score">
        <span><b>{c.score}</b> vs <b>{c.target}</b> ({c.target_label}, {sign(v.margin)})</span>
        {#if c.reused}<span class="why">already tried; nothing changed</span>{/if}
        {#if v.savedBy}<span class="verdict-badge saved">★ Decisive: {v.savedBy}</span>{/if}
        {#if v.tippedBy && !good(c.tier)}<span class="verdict-badge tipped">▲ Tipped by: {v.tippedBy}</span>{/if}
      </div>
      <div class="verdict-chips">
        {#each v.parts as p, idx}
          <span class="v-chip" class:decisive={p.decisive} class:neg={p.value < 0} style:animation-delay="{idx * 70}ms">
            {p.label} <b>{p.kind === "attr" ? p.value : sign(p.value)}</b>
          </span>
        {/each}
      </div>
      {#if c.reason}<div class="why" style="margin-top:4px">{c.reason}</div>{/if}
      {#if c.effects?.length}
        <div class="sys-notes" style="margin-top:5px">
          {#each c.effects as f}<span class={noteClass(f)}>{f}</span>{/each}
        </div>
      {/if}
    </div>
  {/each}
  {#if e.recalled?.length}
    <details class="recall">
      <summary>🧠 Recalled {e.recalled.length} {e.recalled.length === 1 ? "memory" : "memories"}</summary>
      <ul>{#each e.recalled as r}<li>{r}</li>{/each}</ul>
    </details>
  {/if}
{:else if e.role === "assistant"}
  <div class="msg-gm" class:ooc={e.ooc}>{@html md(e.text)}</div>
  {#each e.pictures ?? [] as p}
    <Art {p} />
  {/each}
  {#if e.rpg?.changes?.length}
    <div class="sys-notes">{#each e.rpg.changes as c}<span class={noteClass(c)}>{c}</span>{/each}</div>
  {/if}
  {#if e.map_notes?.length}
    <div class="sys-notes">{#each e.map_notes as n}<span>🗺 {n}</span>{/each}</div>
  {/if}
  {#if e.saved_as}<div class="msg-note">Saved to {e.saved_as}</div>{/if}
  {#if !e.ooc && (speak || onDirectorNote)}
    <div class="entry-actions">
      {#if speak}<button class="ghost small" onclick={() => speak(e)}>💬 Read aloud</button>{/if}
      {#if onDirectorNote}
        <button class="ghost small" class:on={notesOpen} onclick={() => (notesOpen = !notesOpen)} title="Steer the GM's style without typing OOC">
          🎛 {noted ? `Director (${noted})` : "Director's notes"}
        </button>
      {/if}
    </div>
    {#if notesOpen && onDirectorNote}
      <div class="director-bar" role="group" aria-label="Director's notes">
        {#each DIRECTOR_ASKS as [id, label]}
          <span class="director-group">
            <span class="small muted">{label}</span>
            <button class="small" title="More {label.toLowerCase()}" onclick={() => sendNote(id, true)}>+</button>
            <button class="small" title="Less {label.toLowerCase()}" onclick={() => sendNote(id, false)}>−</button>
          </span>
        {/each}
      </div>
    {/if}
  {/if}
{:else if e.label}
  <div class="msg-note">{e.label}</div>
{/if}
