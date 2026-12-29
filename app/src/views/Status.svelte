<script lang="ts">
  import { call, toast } from "../lib/api";
  import Awakening from "./Awakening.svelte";

  // "Bruised ribs (-2 to dodge until healed)" shows as "Bruised ribs"; the brackets are on hover.
  function split(t: string): [string, string] {
    const bits: string[] = [];
    const name = String(t ?? "").replace(/\s*[([{]([^)\]}]*)[)\]}]/g, (_, x) => (bits.push(x.trim()), "")).trim();
    return [name || String(t), bits.filter(Boolean).join("; ")];
  }

  // `rules` is the host's full state; a player at someone's table gets just `sheet`, read-only.
  // `only` keeps a host who is playing a character at their own table to that one sheet; a null
  // `only` means no limit (the GM reading every sheet).
  let {
    rules = $bindable(null),
    sheet = null,
    readOnly = false,
    onSpend = null,
    labels = null,
    only = null,
  }: { rules?: any; sheet?: any; readOnly?: boolean; onSpend?: any; labels?: any; only?: string | null } = $props();

  // What this story calls things.
  const named = $derived(labels ?? rules?.labels ?? {});
  const L = (n: string) => named[n] ?? n;
  let working = $state(false);

  const ATTRS = ["Might", "Agility", "Endurance", "Intellect", "Insight", "Presence"];
  const RANKS = (r: number) => (r <= 0 ? "Untrained" : r === 1 ? "Novice" : r <= 3 ? "Trained" : r <= 5 ? "Expert" : r <= 7 ? "Master" : r <= 9 ? "Grandmaster" : "Legend");
  const xpFor = (level: number) => 50 * (level - 1) * level;
  const pct = (a: number, b: number) => (b > 0 ? Math.max(0, Math.min(100, (a / b) * 100)) : 0);

  const mine = (s: any) => only === null || only === undefined || String(s?.name ?? "").toLowerCase() === only.toLowerCase();
  let sheets = $derived((sheet ? [sheet] : Object.values(rules?.sheets ?? {})) as any[]);
  const shown = $derived(sheets.filter(mine));

  // The AD System (Spirit's rules): the host's sheets come ready-worked from the app.
  const isAd = $derived(sheet ? sheet.ruleset === "ad" : rules?.ruleset === "ad");
  let adViews = $state<any[]>([]);
  $effect(() => {
    if (!sheet && rules?.enabled && rules?.ruleset === "ad") {
      void rules.log?.length;
      call("rpg_views").then((v: any) => (adViews = v)).catch(() => {});
    }
  });
  const adSheets = $derived(sheet ? [sheet] : adViews.filter(mine));
  let ruleset = $state("ad");
  // The panel's own words take the story's names: labels come keyed lowercase from the app.
  const N = (s: any, k: string) => s?.labels?.[k] ?? s?.labels?.[k.toLowerCase()] ?? k;

  async function settle() {
    try {
      rules = await call("rpg_terms");
    } catch (e) {
      toast(e);
    }
  }

  async function enable() {
    working = true;
    try {
      rules = await call("rpg_enable", { ruleset });
    } catch (e) {
      toast(e);
    }
    working = false;
  }

  const canSpend = $derived(!readOnly || !!onSpend);

  async function spend(character: string, kind: string, name: string) {
    if (onSpend) return onSpend(kind, name);
    try {
      rules = await call("rpg_spend", { character, kind, name });
    } catch (e) {
      toast(e);
    }
  }

  // The Awakening Ceremony: open evolutions and offered classes are staged as a full-screen ritual.
  let ceremonyName = $state<string | null>(null);
  const ceremonySheet = $derived.by(() => {
    const who = ceremonyName;
    if (!who) return null;
    const key = who.toLowerCase();
    return adSheets.find((x: any) => String(x?.name ?? "").toLowerCase() === key) ?? null;
  });

  type OpenEvolution = { label: string; unique: boolean };
  const cap = (t: unknown) => String(t ?? "").replace(/^./, (c) => c.toUpperCase());

  function openEvolutions(s: any): OpenEvolution[] {
    const out: OpenEvolution[] = [];
    for (const [tag, opts] of Object.entries(s?.paths_open ?? {}) as [string, any[]][]) {
      if (!Array.isArray(opts) || !opts.length) continue;
      const unique = opts.some((o: any) => !!o?.yours_alone);
      if (tag.startsWith("skill:")) {
        const key = tag.slice(6);
        out.push({ label: `Skill Evolution · ${s?.skills?.[key]?.called ?? key}`, unique });
      } else {
        out.push({ label: `${cap(N(s, tag))} Evolution`, unique });
      }
    }
    if (Array.isArray(s?.classes_available) && s.classes_available.length) {
      out.push({ label: "Class Awakening", unique: false });
    }
    return out;
  }

  // The ceremony's own commit: errors are surfaced to the Ceremony (after the toast) so it can reopen the paths.
  async function commitAwakening(kind: string, target: string) {
    const who = ceremonySheet?.name;
    if (!who) return;
    if (onSpend) return onSpend(kind, target);
    try {
      rules = await call("rpg_spend", { character: who, kind, name: target });
    } catch (e) {
      toast(e);
      throw e;
    }
  }
</script>

<!-- Phones can't hover: a tap on an underlined entry shows its details. -->
<svelte:document onclick={(e) => { const el = (e.target as HTMLElement)?.closest?.(".has-more"); if (el?.getAttribute("title")) toast(el.getAttribute("title")); }} />

{#if !readOnly && !rules?.enabled}
  <div class="col">
    <h3>LitRPG rules</h3>
    <p class="small muted">Levels, skills and a status window. The app does the sums, so results follow from the character and the situation. There are no dice and nothing random.</p>
    <label class="row small"><input type="radio" bind:group={ruleset} value="ad" /> <span><b>AD System</b>: the GM is the System. Levels to 15,625, class, species and skill tiers with five paths each, feats, a soul prism of frequencies with amplitude and semi skills, and crafting from the elements.</span></label>
    <label class="row small"><input type="radio" bind:group={ruleset} value="classic" /> <span><b>Classic</b>: six attributes, skill ranks, and checks the app resolves.</span></label>
    <p class="small muted">Turning this on builds a sheet from the character files. A new character gets one from the GM.</p>
    <button class="primary" disabled={working} onclick={enable}>{working ? "Building the sheet…" : "Turn on LitRPG rules"}</button>
  </div>
{:else if isAd}
  <div class="col status">
    {#if !readOnly && rules?.terms_pending}
      <div class="sect">
        <b>Words for this world</b>
        <p class="small muted">The rules came on after the story had begun, so the GM will ask the table what to call its words before the scene goes on, and write the new names itself.</p>
        <button class="ghost small" onclick={settle}>✔ The words are settled</button>
      </div>
    {/if}
    {#if !adSheets.length}
      <p class="small muted">The System is on. The status window opens once the GM has settled the character.</p>
    {/if}
    {#each adSheets as s}
      {@const openEvos = openEvolutions(s)}
      <div class="sys">
        <h3>[ {N(s, "System").toUpperCase()} ] {s.name}</h3>
        <div class="small">{s.species} ({s.species_tier}) · {s.class ? `${s.class} (${s.class_tier})` : `No ${N(s, "class").toLowerCase()}`}</div>
        <div style="margin-top:6px">{N(s, "Level")} {s.level} · {N(s, "Experience")} {s.xp} / {s.xp_next}</div>
        <div class="bar xp"><i style:width="{s.xp_percent}%"></i></div>

        {#if openEvos.length}
          <div class="awaken">
            <button
              type="button"
              class="awaken-enter"
              class:unique={openEvos.some((e) => e.unique)}
              disabled={!canSpend}
              aria-label="Awakening available — enter the Awakening Ceremony for {s.name}"
              onclick={() => (ceremonyName = s.name)}
            >
              <span class="awaken-sheen" aria-hidden="true"></span>
              <span class="awaken-kicker"><i class="awaken-dot" aria-hidden="true"></i> System Conduit{openEvos.some((e) => e.unique) ? " · Unique Resonance" : ""}</span>
              <span class="awaken-title"><span class="awaken-star" aria-hidden="true">✦</span> Awakening Available</span>
              <span class="awaken-sum">{openEvos.map((e) => e.label).join(" · ")}</span>
              <span class="awaken-cta">Enter Ceremony <span class="awaken-arrow" aria-hidden="true">→</span></span>
            </button>
            {#if !canSpend}<div class="awaken-lock">Read-only — only {s.name}'s player can make this choice.</div>{/if}
          </div>
        {/if}

        <div class="sect">
          <table><tbody>
            {#each Object.entries(s.stats) as [k, v]}
              <tr title="+{s.per_level[k]} per {N(s, "level").toLowerCase()}"><td>{N(s, k)}</td><td class="n">{v}
                {#if canSpend && s.bonus_points.to_spend > 0}<button aria-label="Raise {k}" onclick={() => spend(s.name, "bp", `stat|${k}|1`)}>+</button>{/if}
              </td></tr>
            {/each}
            {#each Object.entries(s.derived) as [k, v]}<tr><td class="small">{k}</td><td class="n small mono">{v}</td></tr>{/each}
          </tbody></table>
          {#if s.bonus_points.to_spend > 0}<div class="small" style="color:var(--gold)">{s.bonus_points.to_spend} {N(s, "bonus points").toLowerCase()} to spend (+0.1% a stat each)</div>{/if}
        </div>

        <div class="sect">
          <b>{N(s, "spectrums")}</b> <span class="small muted">{s.environment}</span>
          {#each s.spectrums as f}
            <div title={f.does}>{f.number} {f.name} · {f.spectrum} <span class="small mono">{f.amplitude}</span>{#if f.blocked} <span class="why">blocked</span>{:else if f.overused_percent > 0}<span class="why"> overused {f.overused_percent.toFixed(1)}%</span>{/if}</div>
            <div class="bar mp"><i style:width="{f.percent}%"></i></div>
          {/each}
          {#if s.pain > 0}<div class="small why">Overuse pain {s.pain.toFixed(1)}</div>{/if}
        </div>

        <div class="sect">
          <b>{N(s, "skills")}</b>
          {#if !Object.keys(s.skills).length}<div class="small">None yet.</div>{/if}
          <table><tbody>
            {#each Object.entries(s.skills) as [k, v]}
              {@const sk = v as any}
              <tr title="{sk.does} {sk.abilities.map((a: any) => a.name).join(', ')}">
                <td>{sk.called}{sk.kind !== "general" ? ` (${sk.kind})` : ""}</td>
                <td class="n">{sk.level} {sk.tier}
                  {#if canSpend && s.bonus_points.to_spend >= 100}<button aria-label="Raise {k}'s tier" onclick={() => spend(s.name, "bp", `skill_tier|${k}`)}>+</button>{/if}
                </td>
              </tr>
            {/each}
          </tbody></table>
        </div>

        {#if s.feats.length || s.titles.length}
          <div class="sect"><b>{N(s, "feats")}</b>
            <ul>{#each s.feats as f}<li title={f.rewards.join(", ")}>{f.name}<div class="why">{f.about}</div></li>{/each}</ul>
            {#if s.titles.length}<div class="small">{N(s, "titles")}: {s.titles.join(", ")}</div>{/if}
          </div>
        {/if}

        {#if s.conditions.length}<div class="sect"><b>{N(s, "conditions")}</b><ul>{#each s.conditions as c}{@const [n, more] = split(c)}<li class:has-more={!!more} title={more || undefined}>{n}</li>{/each}</ul></div>{/if}

        <div class="sect"><b>{N(s, "inventory")}</b> <span class="small">({s.money} {N(s, "money").toLowerCase()})</span>
          {#if !s.inventory.length}<div class="small">Empty.</div>{/if}
          <ul>{#each s.inventory as i}{@const [n, more] = split(i.name)}<li class:has-more={!!(more || i.about)} title={[more, i.about].filter(Boolean).join(" · ") || undefined}>{n}{i.qty > 1 ? ` x${i.qty}` : ""}</li>{/each}</ul>
        </div>
      </div>
    {/each}

    {#if !readOnly && rules?.log?.length}
      <details class="recall">
        <summary>{N(adSheets[0] ?? {}, "System")} log</summary>
        <ul>{#each rules.log.slice(-30).reverse() as l}<li class="mono">{l}</li>{/each}</ul>
      </details>
    {/if}
    {#if !readOnly}
      <button class="ghost small" onclick={async () => { await call("rpg_disable"); rules = await call("rpg_state"); }}>Turn off the rules</button>
    {/if}
  </div>

  {#if ceremonySheet}
    <Awakening
      sheet={ceremonySheet}
      labels={named}
      canSpend={canSpend}
      onCommit={commitAwakening}
      onClose={() => (ceremonyName = null)}
    />
  {/if}
{:else}
  <div class="col status">
    {#if !readOnly && rules?.terms_pending}
      <div class="sect">
        <b>Words for this world</b>
        <p class="small muted">The rules came on after the story had begun, so the GM will ask the table what to call its words before the scene goes on, and write the new names itself.</p>
        <button class="ghost small" onclick={settle}>✔ The words are settled</button>
      </div>
    {/if}
    {#if !shown.length}
      <p class="small muted">Rules are on. The status window opens once the GM has settled the character.</p>
    {/if}
    {#each shown as s}
      <div class="sys">
        <h3>[ STATUS ] {s.name}</h3>
        <div class="small">Level {s.level} {s.class || "Adventurer"}</div>
        <div style="margin-top:6px">XP {s.xp} / {xpFor(s.level + 1)}</div>
        <div class="bar xp"><i style:width="{pct(s.xp - xpFor(s.level), xpFor(s.level + 1) - xpFor(s.level))}%"></i></div>
        <div>{L("HP")} {s.hp.cur} / {s.hp.max}</div>
        <div class="bar hp"><i style:width="{pct(s.hp.cur, s.hp.max)}%"></i></div>
        <div>{L("Stamina")} {s.stamina.cur} / {s.stamina.max}</div>
        <div class="bar st"><i style:width="{pct(s.stamina.cur, s.stamina.max)}%"></i></div>
        {#if s.mana.max > 0}
          <div>{L("Mana")} {s.mana.cur} / {s.mana.max}</div>
          <div class="bar mp"><i style:width="{pct(s.mana.cur, s.mana.max)}%"></i></div>
        {/if}

        <div class="sect">
          <table><tbody>
            {#each ATTRS as a}
              <tr><td>{L(a)}</td><td class="n">{s.attributes[a] ?? 10}
                {#if canSpend && s.attribute_points > 0}<button aria-label="Raise {L(a)}" onclick={() => spend(s.name, "attribute", a)}>+</button>{/if}
              </td></tr>
            {/each}
          </tbody></table>
          {#if s.attribute_points > 0}<div class="small" style="color:var(--gold)">{s.attribute_points} attribute point{s.attribute_points > 1 ? "s" : ""} to spend</div>{/if}
        </div>

        <div class="sect">
          <b>Skills</b>
          {#if !Object.keys(s.skills).length}<div class="small">None yet.</div>{/if}
          <table><tbody>
            {#each Object.entries(s.skills) as [k, v]}
              {@const sk = v as any}
              <tr title="{L(sk.attribute)}. {sk.marks} practice marks toward the next rank.">
                <td>{k}</td>
                <td class="n">{RANKS(sk.rank)} {sk.rank}
                  {#if canSpend && s.skill_points > 0}<button aria-label="Raise {k}" onclick={() => spend(s.name, "skill", k)}>+</button>{/if}
                </td>
              </tr>
            {/each}
          </tbody></table>
          {#if s.skill_points > 0}<div class="small" style="color:var(--gold)">{s.skill_points} skill point{s.skill_points > 1 ? "s" : ""} to spend</div>{/if}
        </div>

        {#if s.conditions.length}
          <div class="sect"><b>Conditions</b>
            <ul>{#each s.conditions as c}{@const [n, more] = split(c.name)}<li class="has-more" title={[more, `${c.modifier > 0 ? "+" : ""}${c.modifier} to every check while it lasts`].filter(Boolean).join(" · ")}>{n}</li>{/each}</ul>
          </div>
        {/if}

        <div class="sect"><b>Inventory</b> <span class="small">({s.money} {L("Money").toLowerCase()})</span>
          {#if !s.inventory.length}<div class="small">Empty.</div>{/if}
          <ul>
            {#each s.inventory as i}
              {@const [n, more] = split(i.name)}
              <li class:has-more={!!more} title={more || undefined}>{n}{i.qty > 1 ? ` x${i.qty}` : ""}
                {#each Object.entries(i.bonuses ?? {}) as [k, b]}<span class="why"> {(b as number) > 0 ? "+" : ""}{b} {k}</span>{/each}
              </li>
            {/each}
          </ul>
        </div>

        {#if Object.keys(s.perks ?? {}).length}
          <div class="sect"><b>Perks</b>
            <ul>{#each Object.entries(s.perks) as [k, v]}<li title={String(v)}>{k}<div class="why">{v}</div></li>{/each}</ul>
          </div>
        {/if}
      </div>
    {/each}

    {#if !readOnly && rules?.log?.length}
      <details class="recall">
        <summary>System log</summary>
        <ul>{#each rules.log.slice(-30).reverse() as l}<li class="mono">{l}</li>{/each}</ul>
      </details>
    {/if}
    {#if !readOnly}
      <button class="ghost small" onclick={async () => { await call("rpg_disable"); rules = await call("rpg_state"); }}>Turn off the rules</button>
    {/if}
  </div>
{/if}

<style>
  /* The Awakening launch banner: a dark holo-screen that glows in both themes. */
  .awaken {
    position: relative;
    margin-top: 10px;
  }

  .awaken-enter {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 5px;
    width: 100%;
    margin: 0;
    padding: 12px 14px;
    border-radius: 11px;
    border: 1px solid rgb(111 228 255 / 55%);
    background:
      radial-gradient(120% 140% at 0% 0%, rgb(84 214 255 / 24%), transparent 52%),
      radial-gradient(120% 140% at 100% 100%, rgb(255 188 70 / 18%), transparent 56%),
      linear-gradient(140deg, #071a2d 0%, #0a1f38 48%, #1b1330 100%);
    color: #eaf8ff;
    font-family: var(--ui);
    font-size: 0.8rem;
    line-height: 1.35;
    text-align: left;
    cursor: pointer;
    overflow: hidden;
    box-shadow: 0 0 0 1px rgb(140 230 255 / 10%) inset, 0 10px 28px rgb(0 0 0 / 38%), 0 0 26px rgb(84 214 255 / 24%);
    transition: transform 0.2s cubic-bezier(0.2, 0.8, 0.2, 1), box-shadow 0.25s ease, border-color 0.2s ease;
    animation: awaken-glow 3.4s ease-in-out infinite alternate;
  }

  .awaken-enter:hover:not(:disabled) {
    transform: translateY(-2px);
    border-color: #ffcb5c;
    box-shadow: 0 0 0 1px rgb(255 224 150 / 22%) inset, 0 14px 34px rgb(0 0 0 / 45%), 0 0 34px rgb(255 188 70 / 38%);
  }

  .awaken-enter:active:not(:disabled) {
    transform: translateY(0) scale(0.992);
  }

  .awaken-enter:disabled {
    opacity: 0.55;
    filter: saturate(0.5);
    animation: none;
  }

  /* A unique path is on offer: the banner leans gold. */
  .awaken-enter.unique {
    border-color: rgb(255 203 92 / 62%);
    background:
      radial-gradient(120% 140% at 0% 0%, rgb(84 214 255 / 18%), transparent 52%),
      radial-gradient(120% 140% at 100% 100%, rgb(255 188 70 / 30%), transparent 58%),
      linear-gradient(140deg, #0a1a2d 0%, #171a33 48%, #2a1a1e 100%);
    animation-name: awaken-glow-gold;
  }

  .awaken-enter.unique:hover:not(:disabled) {
    border-color: #ffe6a6;
    box-shadow: 0 0 0 1px rgb(255 224 150 / 24%) inset, 0 14px 34px rgb(0 0 0 / 45%), 0 0 38px rgb(255 188 70 / 48%);
  }

  .awaken-enter.unique .awaken-kicker {
    color: #ffd98a;
  }

  .awaken-enter.unique .awaken-dot {
    background: #ffcb5c;
    box-shadow: 0 0 8px #ffcb5c;
  }

  .awaken-sheen {
    position: absolute;
    inset: 0;
    z-index: 0;
    pointer-events: none;
    background: linear-gradient(112deg, transparent 34%, rgb(160 235 255 / 20%) 48%, rgb(255 220 150 / 18%) 54%, transparent 66%);
    transform: translateX(-130%);
    animation: awaken-sheen 4.2s ease-in-out infinite;
  }

  .awaken-kicker,
  .awaken-title,
  .awaken-sum,
  .awaken-cta {
    position: relative;
    z-index: 1;
  }

  .awaken-kicker {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font: 700 0.56rem/1.3 var(--mono);
    letter-spacing: 0.18em;
    text-transform: uppercase;
    color: #7fe6ff;
  }

  .awaken-dot {
    flex: none;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: #7fe6ff;
    box-shadow: 0 0 8px #7fe6ff;
    animation: awaken-blink 1.8s ease-in-out infinite;
  }

  .awaken-title {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font: 600 1.02rem/1.15 var(--story);
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: #fff3d6;
    text-shadow: 0 0 18px rgb(255 196 90 / 55%);
  }

  .awaken-star {
    color: #ffcb5c;
    text-shadow: 0 0 12px rgb(255 200 90 / 85%);
    animation: awaken-star 2.2s ease-in-out infinite alternate;
  }

  .awaken-sum {
    font: 500 0.62rem/1.4 var(--mono);
    letter-spacing: 0.05em;
    color: #9cc4da;
  }

  .awaken-cta {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin-top: 2px;
    padding: 5px 11px;
    border-radius: 999px;
    background: linear-gradient(135deg, #62dcff 0%, #a6efff 42%, #ffcb5c 100%);
    color: #031420;
    font: 800 0.66rem/1.2 var(--mono);
    letter-spacing: 0.1em;
    text-transform: uppercase;
    box-shadow: 0 4px 16px rgb(84 214 255 / 32%);
  }

  .awaken-arrow {
    transition: transform 0.2s ease;
  }

  .awaken-enter:hover:not(:disabled) .awaken-arrow {
    transform: translateX(3px);
  }

  .awaken-lock {
    margin-top: 5px;
    font: 0.62rem/1.4 var(--mono);
    color: var(--ink-2);
  }

  @keyframes awaken-glow {
    from {
      box-shadow: 0 0 0 1px rgb(140 230 255 / 10%) inset, 0 10px 28px rgb(0 0 0 / 38%), 0 0 14px rgb(84 214 255 / 18%);
    }
    to {
      box-shadow: 0 0 0 1px rgb(255 220 150 / 20%) inset, 0 10px 28px rgb(0 0 0 / 38%), 0 0 30px rgb(255 188 70 / 30%);
    }
  }

  @keyframes awaken-glow-gold {
    from {
      box-shadow: 0 0 0 1px rgb(255 224 150 / 12%) inset, 0 10px 28px rgb(0 0 0 / 38%), 0 0 16px rgb(255 188 70 / 24%);
    }
    to {
      box-shadow: 0 0 0 1px rgb(255 224 150 / 24%) inset, 0 10px 28px rgb(0 0 0 / 38%), 0 0 34px rgb(255 188 70 / 42%);
    }
  }

  @keyframes awaken-sheen {
    0% {
      transform: translateX(-130%);
    }
    55%,
    100% {
      transform: translateX(130%);
    }
  }

  @keyframes awaken-blink {
    0%,
    100% {
      opacity: 1;
    }
    50% {
      opacity: 0.35;
    }
  }

  @keyframes awaken-star {
    from {
      filter: brightness(0.85);
    }
    to {
      filter: brightness(1.25);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .awaken-enter,
    .awaken-dot,
    .awaken-star,
    .awaken-sheen {
      animation: none !important;
      transition: none !important;
    }

    .awaken-sheen {
      display: none;
    }
  }
</style>
