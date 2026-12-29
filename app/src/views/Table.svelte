<script lang="ts">
  import { call, toast } from "../lib/api";

  let { table = $bindable(null), cfg } = $props();
  let gm = $state(false);
  let announce = $state(true);
  let browsers = $state(true);

  const link = $derived(table?.web_port ? `http://${table.address ?? "your-address"}:${table.web_port}` : "");

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast("Copied.");
    } catch {
      toast("Couldn't copy. Select it and copy by hand.");
    }
  }
  let talk = $state("");
  let newChar = $state("");

  async function open() {
    try {
      await call("table_open", { hostIsGm: gm, announce, browsers });
      table = await call("table_state");
    } catch (e) {
      toast(e);
    }
  }

  async function close() {
    if (!confirm("Close the table? This disconnects everyone. The game stays saved here.")) return;
    await call("table_close");
    table = null;
  }

  async function claim(character: string, isNew: boolean) {
    try {
      await call("table_host_character", { character, new: isNew });
      newChar = "";
      table = await call("table_state");
    } catch (e) {
      toast(e);
    }
  }

  const seats = $derived(table?.table?.seats ?? []);
  const asking = $derived(seats.filter((s: any) => !s.admitted));
  const seated = $derived(seats.filter((s: any) => s.admitted));
  const party = $derived([
    ...(table?.host_character && !table.host_is_gm ? [{ name: table.host, character: table.host_character, badge: table.host_badge, connected: true, acted: table.table.host_action }] : []),
    ...seated.filter((s: any) => s.character),
  ]);
  const online = $derived(party.filter((s) => s.connected));
  const ready = $derived(online.filter((s) => s.acted).length);
</script>

{#if !table}
  <div class="col">
    <h3>Play together</h3>
    <p class="small muted">Friends join from their own Campaign Keeper. The AI runs here, and waits for every player's action before each reply. Over the internet, use a VPN such as Tailscale.</p>
    <label class="field"><span>Your name</span><input bind:value={cfg.player_name} onchange={() => call("set_config", { cfg: $state.snapshot(cfg) })} /></label>
    <label class="check"><input type="radio" name="gmrole" checked={!gm} onchange={() => (gm = false)} style="width:auto" /> <span>I'll play a character (the AI is the Game Master)</span></label>
    <label class="check"><input type="radio" name="gmrole" checked={gm} onchange={() => (gm = true)} style="width:auto" /> <span>I'll be the Game Master (I narrate and plan with the AI)</span></label>
    <label class="check"><input type="checkbox" bind:checked={announce} /> <span>Show this table on the local network. Announces the campaign and your name, never the code.</span></label>
    <label class="check"><input type="checkbox" bind:checked={browsers} /> <span>Let friends join from a web browser, with nothing to install (iPhone, iPad, anything). That connection isn't encrypted, so use it at home or over a VPN.</span></label>
    <button class="primary" onclick={open}>👥 Open the table</button>
  </div>
{:else}
  <div class="col">
    <div class="card">
      <div class="small muted">Join code</div>
      <div class="mono" style="font-size:20px;letter-spacing:.06em">{table.code}</div>
      <div class="small muted">Players with the app join with your address{table.address ? ` (${table.address})` : ""} and this code.</div>
    </div>
    {#if table.pairing}
      <div class="card">
        <div class="small muted">Pair a phone or another player: one paste fills in the address and the code</div>
        <div class="mono" style="font-size:13px;overflow-wrap:anywhere">{table.pairing.text}</div>
        <div class="row" style="margin-top:6px">
          <button class="small" onclick={() => copy(table.pairing.text)}>Copy the invitation</button>
          <button class="small" onclick={() => copy(`Join my Campaign Keeper game. Open Campaign Keeper, tap Join a friend's game, and paste this:\n${table.pairing.text}`)}>Copy a message</button>
        </div>
        <div class="small muted" style="margin-top:4px">
          Reachable over {table.pairing.over}. On Tailscale, sign both devices in to the same account and leave this computer awake.
          {#each table.pairing.others ?? [] as r}
            <br />Also by {r.over}: <span class="mono">{r.host}</span>
          {/each}
        </div>
      </div>
    {/if}
    {#if link}
      <div class="card">
        <div class="small muted">No app? Friends open this in any web browser, then enter the code</div>
        <div class="mono" style="overflow-wrap:anywhere">{link}</div>
        <div class="row" style="margin-top:6px">
          <button class="small" onclick={() => copy(link)}>Copy the link</button>
          <button class="small tv-link" onclick={() => copy(`${link}/?tv=1`)}>📺 Copy Living Room TV link</button>
          <button class="small" onclick={() => copy(`Join my Campaign Keeper game: open ${link} and enter the code ${table.code}`)}>Copy an invitation</button>
        </div>
        <div class="small muted" style="margin-top:4px">Works for anyone on your Wi-Fi. Friends elsewhere need a VPN such as Tailscale, and your address on it instead.</div>
      </div>
    {/if}
    <label class="check small"><input type="checkbox" checked={table.auto_admit} onchange={(e) => call("table_auto_admit", { on: e.currentTarget.checked })} /> <span>Let people in without asking</span></label>
    {#if !table.host_is_gm}
      <label class="field"><span>Your character</span>
        <select value={table.host_character} onchange={(e) => claim(e.currentTarget.value, false)}>
          <option value="">(none)</option>
          {#each table.characters ?? [] as c}<option value={c}>{c}</option>{/each}
        </select>
      </label>
      <div class="row">
        <input class="grow" style="width:auto" bind:value={newChar} placeholder="Or a new character's name" aria-label="New character's name" />
        <button disabled={!newChar.trim()} onclick={() => claim(newChar, true)}>Make & take</button>
      </div>
    {/if}
    {#if asking.length}
      <h3>Asking to join</h3>
      {#each asking as s}
        <div class="row small">
          <span class="grow">{s.name}</span>
          <button class="primary" onclick={() => call("table_decide", { id: s.id, admit: true, block: false })}>Let in</button>
          <button onclick={() => call("table_decide", { id: s.id, admit: false, block: false })}>Turn away</button>
        </div>
      {/each}
    {/if}
    {#if party.length}
      <section class="roster" aria-label="Party readiness">
        <div class="row">
          <strong class="grow">Round {(table.table?.round ?? 0) + 1}</strong>
          <span>{ready} / {online.length} ready</span>
        </div>
        <progress aria-label="Players ready" value={ready} max={online.length || 1}></progress>
        {#each party as member}
          <div class="unit" class:offline={!member.connected} class:ready={member.connected && member.acted}>
            <div>
              <b>{member.character}</b> · {member.name}
              {#if member.badge}
                <div class="rank">Lv {member.badge.level} {member.badge.class ?? ""} {member.badge.species ?? ""}</div>
              {/if}
            </div>
            <span>{!member.connected ? "Offline" : member.acted ? "Ready" : "Acting"}</span>
          </div>
        {/each}
      </section>
    {/if}
    <h3>At the table</h3>
    {#if !seated.length}<p class="small muted">Nobody yet.</p>{/if}
    {#each seated as s}
      <div class="row small">
        <span>{s.connected ? "●" : "○"}</span>
        <span class="grow">{s.name}{s.character ? ` as ${s.character}` : " · watching / choosing"}</span>

        <button class="ghost danger" aria-label="Remove {s.name}" onclick={() => call("table_decide", { id: s.id, admit: false, block: false })}>✖</button>
        <button class="ghost danger small" title="Remove, and refuse their address until the table closes" onclick={() => { if (confirm(`Block ${s.name} until the table closes?`)) call("table_decide", { id: s.id, admit: false, block: true }); }}>Block</button>
      </div>
    {/each}
    <button onclick={() => call("table_send_now").catch(toast)} title="Don't wait for everyone; players who haven't acted sit this round out">▶ Send the round now</button>
    <h3>Table talk</h3>
    <p class="small muted">Out of character. The AI never sees it.</p>
    <div class="col small">
      {#each table.table?.talk ?? [] as l}<div><b>{l.from}:</b> {l.text}</div>{/each}
    </div>
    <input bind:value={talk} placeholder="Say something to the table" aria-label="Say something to the table" onkeydown={(e) => { if (e.key === "Enter") { call("table_talk", { text: talk }); talk = ""; } }} />
    <button class="ghost danger" onclick={close}>Close the table</button>
  </div>
{/if}

<style>
  .tv-link { border-color: var(--sys); color: var(--sys); }
  .roster { padding: .75rem; background: linear-gradient(120deg, var(--bg), var(--panel)); border: 1px solid var(--line); border-top: 2px solid var(--sys); }
  .roster .row, .unit span { font: 600 .75rem var(--mono); text-transform: uppercase; letter-spacing: .06em; color: var(--sys); }
  progress { width: 100%; height: .45rem; accent-color: var(--accent); }
  .unit { display: flex; gap: .5rem; align-items: center; justify-content: space-between; padding: .55rem 0; font-size: .85rem; overflow-wrap: anywhere; }
  .unit + .unit { border-top: 1px solid var(--line); }
  .rank { color: var(--gold); font: .8rem var(--mono); margin-top: .2rem; }
  .unit span { white-space: nowrap; }
  .unit span::before { content: ""; display: inline-block; width: .5em; height: .5em; margin-right: .5em; background: currentColor; box-shadow: 0 0 .6em currentColor; border-radius: 50%; }
  .ready span { color: var(--accent); }
  .offline span { color: var(--ink-2); }
  @media (prefers-reduced-motion: no-preference) {
    .unit:not(.offline, .ready) span::before { animation: waiting 1.8s ease-in-out infinite; }
    @keyframes waiting { 50% { opacity: .4; } }
  }
</style>
