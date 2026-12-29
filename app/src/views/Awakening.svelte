<script lang="ts">
  import { onMount, untrack } from "svelte";

  type Option = {
    id: string;
    kind: "path" | "class";
    target: string;
    name: string;
    about: string;
    yoursAlone: boolean;
    pick: number;
    resonance: string;
  };

  type Trial = {
    id: string;
    kind: "path" | "class";
    short: string;
    subject: string;
    glyph: string;
    eyebrow: string;
    heading: string;
    blurb: string;
    options: Option[];
  };

  type Phase = "select" | "committing" | "sealed" | "done";

  // The Awakening Ceremony: the AD System's tier evolutions and class offerings, staged as a
  // holographic console. The System offers; only the player seals the choice.
  let {
    sheet,
    onCommit,
    onClose,
    labels = null,
    canSpend = true,
  }: {
    sheet: any;
    onCommit: (kind: string, target: string) => void | Promise<unknown>;
    onClose: () => void;
    labels?: any;
    canSpend?: boolean;
  } = $props();

  const COMMIT_MS = 650;
  const SEAL_WAIT_MS = 5000;
  const ROMAN = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X"];
  const RESONANCE = ["Foundational", "Harmonic", "Ascendant", "Sovereign", "Transcendent"];
  const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];

  const N = (key: string) => labels?.[key] ?? labels?.[key.toLowerCase()] ?? key;
  const cap = (v: unknown) => {
    const t = String(v ?? "").trim();
    return t ? t[0].toUpperCase() + t.slice(1) : "";
  };
  const word = (n: number, upper = false) => {
    const w = WORDS[n] ?? String(n);
    return upper ? w[0].toUpperCase() + w.slice(1) : w;
  };
  const pad = (n: number) => String(Math.max(0, Math.floor(Number(n) || 0))).padStart(2, "0");
  const roman = (n: number) => ROMAN[Math.max(0, Math.min(ROMAN.length - 1, (Number(n) || 1) - 1))];
  const resonanceFor = (pick: number, yoursAlone: boolean) => {
    const i = Math.max(0, Math.min(ROMAN.length - 1, (Number(pick) || 1) - 1));
    return yoursAlone ? `Resonance ${ROMAN[i]} · Singular` : `Resonance ${ROMAN[i]} · ${RESONANCE[Math.min(i, RESONANCE.length - 1)]}`;
  };
  const pct = (v: unknown) => {
    const n = Math.max(0, Math.min(100, Number(v) || 0));
    return n > 0 ? Math.max(3, n) : 0;
  };
  const prefersReduced = () =>
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Turn the sheet's open tier-ups and offered classes into "trials" of options.
  function buildTrials(s: any): Trial[] {
    if (!s) return [];
    const out: Trial[] = [];

    for (const [tag, raw] of Object.entries(s.paths_open ?? {}) as [string, any[]][]) {
      const opts: any[] = Array.isArray(raw) ? raw : [];
      if (!opts.length) continue;
      const isSkill = tag.startsWith("skill:");
      const key = isSkill ? tag.slice(6) : "";
      const skill = isSkill ? s.skills?.[key] : null;
      const isClass = tag === "class";
      const isSpecies = tag === "species";
      const subject = isSkill
        ? String(skill?.called ?? key)
        : isClass
          ? String(s.class ?? N("class"))
          : isSpecies
            ? String(s.species ?? N("species"))
            : N(tag);
      const tier = isSkill
        ? String(skill?.tier ?? "")
        : isClass
          ? String(s.class_tier ?? "")
          : isSpecies
            ? String(s.species_tier ?? "")
            : "";
      const kindWord = isSkill ? "skill" : isClass ? "class" : isSpecies ? "species" : "tier";

      const options: Option[] = opts.map((o: any, i: number) => {
        const pick = Number(o?.pick) || i + 1;
        const yoursAlone = !!o?.yours_alone;
        return {
          id: `path:${tag}|${pick}`,
          kind: "path" as const,
          target: `${tag}|${pick}`,
          name: String(o?.name ?? `Path ${pick}`),
          about: String(o?.about ?? ""),
          yoursAlone,
          pick,
          resonance: resonanceFor(pick, yoursAlone),
        };
      });

      const uniqueCount = options.filter((o) => o.yoursAlone).length;
      const shared = options.length - uniqueCount;
      const tail =
        shared && uniqueCount
          ? `${word(shared, true)} ${shared === 1 ? "path is" : "paths are"} shared by every ${kindWord}; ${word(uniqueCount)} ${uniqueCount === 1 ? "is" : "are"} yours alone.`
          : uniqueCount
            ? "Every path here is yours alone."
            : "Every path is shared by all who walk this road.";

      out.push({
        id: `path:${tag}`,
        kind: "path",
        short: `${cap(kindWord)} Evolution`,
        subject,
        glyph: isClass ? "◆" : isSpecies ? "❖" : "✦",
        eyebrow: `${kindWord.toUpperCase()} ASCENSION`,
        heading: `${word(options.length, true)} ${options.length === 1 ? "path opens" : "paths open"} before ${isSkill ? subject : `your ${kindWord}`}`,
        blurb: `${subject}${tier ? ` stands at the ${tier} tier` : " stands ready to rise"}. ${tail}`,
        options,
      });
    }

    const offered: any[] = Array.isArray(s.classes_available) ? s.classes_available : [];
    if (offered.length) {
      const options: Option[] = offered.map((c: any, i: number) => ({
        id: `class:${String(c?.key ?? i)}`,
        kind: "class" as const,
        target: String(c?.key ?? c?.name ?? ""),
        name: String(c?.name ?? c?.key ?? "Class"),
        about: String(c?.about ?? ""),
        yoursAlone: false,
        pick: i + 1,
        resonance: resonanceFor(i + 1, false),
      }));
      out.push({
        id: "class-offer",
        kind: "class",
        short: "Class Awakening",
        subject: "First Class",
        glyph: "✧",
        eyebrow: "CLASS AWAKENING",
        heading: `${word(options.length, true)} ${options.length === 1 ? "class is" : "classes are"} offered to you`,
        blurb: "The System has weighed your deeds and offers you a class. Choose the vessel through which your power will flow; the choice is not lightly undone.",
        options,
      });
    }

    return out;
  }

  const trials = $derived(buildTrials(sheet));
  const signature = $derived(trials.map((t) => `${t.id}#${t.options.map((o) => o.id).join(",")}`).join("||"));
  const freqs = $derived<any[]>(Array.isArray(sheet?.spectrums) ? sheet.spectrums : []);

  let trialIdx = $state(0);
  let optionIdx = $state(0);
  let phase = $state<Phase>("select");
  let note = $state("");
  let lastSealed = $state("");

  const safeTrialIdx = $derived(Math.max(0, Math.min(trialIdx, Math.max(0, trials.length - 1))));
  const activeTrial = $derived<Trial | undefined>(trials[safeTrialIdx]);
  const activeTrialId = $derived(activeTrial?.id ?? "");
  const options = $derived<Option[]>(activeTrial?.options ?? []);
  const safeOptionIdx = $derived(Math.max(0, Math.min(optionIdx, Math.max(0, options.length - 1))));
  const activeOption = $derived<Option | undefined>(options[safeOptionIdx]);
  const busy = $derived(phase === "committing" || phase === "sealed");
  const sealedTone = $derived(phase === "sealed" || phase === "done");
  const uniqueActive = $derived(!!activeOption?.yoursAlone && phase === "select");

  let dialogEl = $state<HTMLDivElement | undefined>(undefined);
  let cardsEl = $state<HTMLDivElement | undefined>(undefined);
  let commitGen = 0;
  let sealTimer: ReturnType<typeof setTimeout> | undefined;
  let seenSignature: string | undefined;
  let prevFocus: HTMLElement | null = null;

  function clearSealTimer() {
    if (sealTimer !== undefined) {
      clearTimeout(sealTimer);
      sealTimer = undefined;
    }
  }

  // When the System answers (a path is sealed, withdrawn or added), re-seat the ceremony.
  $effect(() => {
    const sig = signature;
    if (sig === seenSignature) return;
    const initial = seenSignature === undefined;
    seenSignature = sig;
    if (initial) return;
    untrack(() => offeringChanged());
  });

  function offeringChanged() {
    commitGen++;
    clearSealTimer();
    if (!trials.length) {
      phase = "done";
      note = "";
      return;
    }
    const keptTrial = trials.findIndex((t) => t.id === activeTrialId);
    const nextTrial = keptTrial >= 0 ? keptTrial : Math.min(safeTrialIdx, trials.length - 1);
    const nextOptions = trials[nextTrial].options;
    trialIdx = nextTrial;
    optionIdx = keptTrial >= 0 ? Math.min(optionIdx, Math.max(0, nextOptions.length - 1)) : 0;
    phase = "select";
    note = lastSealed ? `${lastSealed} is sealed within you. The System records what you have become.` : "";
  }

  // Keep the inspected card in view inside the horizontal card strip.
  $effect(() => {
    const idx = safeOptionIdx;
    const trial = activeTrialId;
    void trial;
    const strip = cardsEl;
    if (!strip) return;
    const el = strip.querySelectorAll<HTMLElement>(".awk-card")[idx];
    if (!el) return;
    const max = Math.max(0, strip.scrollWidth - strip.clientWidth);
    const left = Math.max(0, Math.min(max, el.offsetLeft - (strip.clientWidth - el.offsetWidth) / 2));
    if (Math.abs(strip.scrollLeft - left) > 2) strip.scrollTo({ left, behavior: prefersReduced() ? "auto" : "smooth" });
  });

  onMount(() => {
    prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    window.addEventListener("keydown", onKeydown, true);
    dialogEl?.focus({ preventScroll: true });
    return () => {
      window.removeEventListener("keydown", onKeydown, true);
      clearSealTimer();
      commitGen++;
      if (prevFocus && prevFocus.isConnected) prevFocus.focus({ preventScroll: true });
    };
  });

  function focusConsole() {
    if (dialogEl && document.activeElement !== dialogEl) dialogEl.focus({ preventScroll: true });
  }

  function selectOption(i: number) {
    if (phase === "committing" || phase === "sealed") return;
    if (i < 0 || i >= options.length) return;
    optionIdx = i;
    focusConsole();
  }

  function selectTrial(i: number) {
    if (phase !== "select") return;
    if (i < 0 || i >= trials.length) return;
    trialIdx = i;
    optionIdx = 0;
    note = "";
    focusConsole();
  }

  async function commit() {
    if (phase !== "select" || !activeOption || !canSpend) return;
    const opt = activeOption;
    const gen = ++commitGen;
    const sigBefore = signature;
    clearSealTimer();
    note = "";
    phase = "committing";

    // The golden convergence: a brief beat while the soul prism reshapes.
    if (!prefersReduced()) await new Promise<void>((resolve) => setTimeout(resolve, COMMIT_MS));
    if (gen !== commitGen) return;

    // Remember the chosen name before the System answers: the host may refresh the sheet mid-call
    // (and the signature effect may move us straight to the next trial or the completion screen).
    const previousSeal = lastSealed;
    lastSealed = opt.name;
    try {
      await onCommit(opt.kind, opt.target);
    } catch {
      lastSealed = previousSeal;
      if (gen === commitGen) {
        phase = "select";
        note = "The System refused the offering. Nothing has changed — the paths remain open.";
      }
      return;
    }
    if (gen !== commitGen) return;
    // The host may already have refreshed the sheet; if so the signature effect has moved us on.
    if (signature !== sigBefore) return;

    // A player at a remote table hears back through the table sync: hold the seal until it lands.
    phase = "sealed";
    sealTimer = setTimeout(() => {
      sealTimer = undefined;
      if (gen === commitGen && phase === "sealed") {
        phase = "select";
        note = "The System has not answered yet. Your choice was sent — you may wait here or withdraw.";
      }
    }, SEAL_WAIT_MS);
  }

  function sealCard(i: number) {
    if (phase !== "select") return;
    selectOption(i);
    void commit();
  }

  function withdraw() {
    commitGen++;
    clearSealTimer();
    phase = "select";
    onClose();
  }

  function scrimClose() {
    if (phase === "committing") return;
    onClose();
  }

  function trapTab(e: KeyboardEvent) {
    if (!dialogEl) return;
    const found = Array.from(
      dialogEl.querySelectorAll<HTMLElement>('button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'),
    ).filter((el) => el.getClientRects().length > 0);
    if (!found.length) {
      e.preventDefault();
      dialogEl.focus({ preventScroll: true });
      return;
    }
    const active = document.activeElement as HTMLElement | null;
    const at = active ? found.indexOf(active) : -1;
    if (e.shiftKey) {
      if (at <= 0) {
        e.preventDefault();
        found[found.length - 1].focus();
      }
    } else if (at === -1 || at === found.length - 1) {
      e.preventDefault();
      found[0].focus();
    }
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.defaultPrevented || e.isComposing) return;
    const key = e.key;

    if (key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      withdraw();
      return;
    }

    if (key === "Tab") {
      if (phase === "committing") {
        e.preventDefault();
        return;
      }
      trapTab(e);
      return;
    }

    const arrow = key === "ArrowLeft" || key === "ArrowRight" || key === "ArrowUp" || key === "ArrowDown";

    if (phase === "done") {
      if (arrow) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (key === "Enter" && !(document.activeElement instanceof HTMLButtonElement)) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
      return;
    }

    if (arrow) {
      e.preventDefault();
      e.stopPropagation();
      if (phase !== "select" || !options.length) return;
      const step = key === "ArrowRight" || key === "ArrowDown" ? 1 : -1;
      selectOption((safeOptionIdx + step + options.length) % options.length);
      return;
    }

    if (key === "Home" || key === "End") {
      if (phase === "select" && options.length) {
        e.preventDefault();
        e.stopPropagation();
        selectOption(key === "Home" ? 0 : options.length - 1);
      }
      return;
    }

    if (key === "[" || key === "]") {
      if (trials.length > 1 && phase === "select") {
        e.preventDefault();
        e.stopPropagation();
        const step = key === "]" ? 1 : -1;
        selectTrial((safeTrialIdx + step + trials.length) % trials.length);
      }
      return;
    }

    if (key >= "1" && key <= "9" && key.length === 1) {
      if (phase === "select") {
        const n = Number(key) - 1;
        if (n < options.length) {
          e.preventDefault();
          e.stopPropagation();
          selectOption(n);
        }
      }
      return;
    }

    if (key === "Enter") {
      const t = e.target as HTMLElement | null;
      // A focused button (Withdraw, a card, a trial tab...) handles Enter natively.
      if (t && t !== dialogEl && t.closest?.("button")) return;
      e.preventDefault();
      e.stopPropagation();
      if (phase === "select") void commit();
    }
  }
</script>

<div class="awk-backdrop" class:is-unique={uniqueActive || phase === "done"}>
  <div class="awk-aurora" aria-hidden="true"></div>
  <div class="awk-grid" aria-hidden="true"></div>
  <div class="awk-scan" aria-hidden="true"></div>
  <div class="awk-vignette" aria-hidden="true"></div>

  <button type="button" class="awk-scrim" tabindex="-1" aria-label="Close the Awakening ceremony" onclick={scrimClose}></button>

  <div class="awk-shell" class:is-unique={uniqueActive} class:is-sealed={sealedTone}>
    <i class="awk-corner tl" aria-hidden="true"></i>
    <i class="awk-corner tr" aria-hidden="true"></i>
    <i class="awk-corner bl" aria-hidden="true"></i>
    <i class="awk-corner br" aria-hidden="true"></i>

    <div
      class="awk-console"
      class:is-committing={phase === "committing"}
      role="dialog"
      aria-modal="true"
      aria-labelledby="awk-title"
      tabindex="-1"
      bind:this={dialogEl}
    >
      {#if phase === "done"}
        <div class="awk-done">
          <div class="awk-sigil big" aria-hidden="true"><i></i><i></i><i></i><b>✦</b></div>
          <div class="awk-kicker"><i class="awk-live" aria-hidden="true"></i> System Transmission Complete</div>
          <h2 id="awk-title" class="awk-done-title">Awakening Complete</h2>
          <p class="awk-done-sub">
            {#if lastSealed}
              <b>{lastSealed}</b> is sealed within <b>{sheet?.name ?? "you"}</b>. The soul prism has been reshaped and the System has recorded what you have become.
            {:else}
              The System has recorded what <b>{sheet?.name ?? "you"}</b> has become. The soul prism has been reshaped.
            {/if}
          </p>
          <div class="awk-done-chips">
            <span class="awk-chip">Level {sheet?.level ?? "—"}</span>
            {#if sheet?.species}<span class="awk-chip">{sheet.species}{sheet?.species_tier ? ` · ${sheet.species_tier}` : ""}</span>{/if}
            {#if sheet?.class}<span class="awk-chip">{cap(N("class"))}: {sheet.class}{sheet?.class_tier ? ` · ${sheet.class_tier}` : ""}</span>{/if}
          </div>
          <button type="button" class="awk-btn commit unique" onclick={onClose}>
            <span aria-hidden="true">✦</span> Return to the World
          </button>
          <small class="awk-done-hint">Press <kbd>Esc</kbd> or <kbd>Enter</kbd> to close</small>
        </div>
      {:else if activeTrial && activeOption}
        <header class="awk-head">
          <div class="awk-sigil" aria-hidden="true"><i></i><i></i><i></i><b>✦</b></div>
          <div class="awk-headtext">
            <div class="awk-kicker"><i class="awk-live" aria-hidden="true"></i> System Conduit <span class="awk-slash">//</span> Soul Prism Resonance</div>
            <h2 id="awk-title" class="awk-title">The Awakening</h2>
            <p class="awk-sub">
              {#if phase === "sealed"}
                The System is inscribing your choice upon the soul prism…
              {:else}
                <b>{sheet?.name ?? "This one"}</b> stands at the threshold of a higher tier. Inspect the paths the System has opened, then seal your choice.
              {/if}
            </p>
          </div>
          <button type="button" class="awk-x" aria-label="Leave the Awakening ceremony" title="Withdraw (Esc)" onclick={withdraw} disabled={phase === "committing"}>✕</button>
        </header>

        <div class="awk-subject" aria-label="Character context">
          <span class="awk-subject-name"><i aria-hidden="true">◈</i> {sheet?.name ?? "Unknown"}</span>
          <span class="awk-chip">Level {sheet?.level ?? "—"}</span>
          {#if sheet?.species}
            <span class="awk-chip">{sheet.species}{sheet?.species_tier ? ` · ${sheet.species_tier}` : ""}</span>
          {/if}
          <span class="awk-chip">{cap(N("class"))}: {sheet?.class ?? "Unclassed"}{sheet?.class && sheet?.class_tier ? ` · ${sheet.class_tier}` : ""}</span>
          {#if sheet?.environment}<span class="awk-chip quiet">{sheet.environment}</span>{/if}
        </div>

        {#if trials.length > 1}
          <nav class="awk-trials" aria-label="Open ascensions">
            {#each trials as t, i (t.id)}
              <button
                type="button"
                class="awk-trial"
                class:on={i === safeTrialIdx}
                aria-pressed={i === safeTrialIdx}
                disabled={busy}
                onclick={() => selectTrial(i)}
              >
                <span class="awk-trial-glyph" aria-hidden="true">{t.glyph}</span>
                <span class="awk-trial-text"><b>{t.short}</b><small>{t.subject}</small></span>
                <span class="awk-trial-n" aria-hidden="true">{t.options.length}</span>
              </button>
            {/each}
          </nav>
        {/if}

        <div class="awk-brief">
          <div class="awk-brief-text">
            <div class="awk-eyebrow">{activeTrial.eyebrow} <span class="awk-slash">//</span> {activeTrial.subject}</div>
            <h3 class="awk-heading">{activeTrial.heading}</h3>
            <p class="awk-blurb">{activeTrial.blurb}</p>
          </div>
          <div class="awk-meter" aria-hidden="true">
            <div class="awk-meter-n"><b>{pad(safeOptionIdx + 1)}</b><span>/</span>{pad(options.length)}</div>
            <div class="awk-meter-bars">
              {#each options as o, i (o.id)}<i class:on={i === safeOptionIdx} class:unique={o.yoursAlone}></i>{/each}
            </div>
            <small>Now Inspecting</small>
          </div>
        </div>

        <div class="awk-cards" bind:this={cardsEl} role="group" aria-label="Paths offered by the System">
          {#each options as o, i (o.id)}
            <button
              type="button"
              class="awk-card"
              class:sel={i === safeOptionIdx}
              class:unique={o.yoursAlone}
              style="--i: {i}"
              aria-pressed={i === safeOptionIdx}
              aria-label="{pad(o.pick)}. {o.name}{o.yoursAlone ? ' — unique, yours alone' : ''}"
              disabled={busy}
              onclick={() => selectOption(i)}
              ondblclick={() => sealCard(i)}
            >
              <span class="awk-card-top">
                <span class="awk-card-index" aria-hidden="true">{pad(o.pick)}</span>
                <span class="awk-card-kind" aria-hidden="true">{activeTrial.kind === "class" ? "Class" : "Path"} {roman(o.pick)}</span>
              </span>
              <span class="awk-card-name">{o.name}</span>
              <span class="awk-card-res" aria-hidden="true">{o.resonance}</span>
              <span class="awk-card-about" aria-hidden="true">{o.about}</span>
              <span class="awk-card-foot">
                {#if o.yoursAlone}<span class="awk-card-unique" aria-hidden="true">✦ Unique · Yours Alone</span>{/if}
                <span class="awk-card-cta" aria-hidden="true">{i === safeOptionIdx ? "◆ Inspecting" : "Inspect →"}</span>
              </span>
            </button>
          {/each}
        </div>

        <div class="awk-detail-wrap" aria-live="polite">
          {#key activeOption.id}
            <aside class="awk-detail" class:unique={activeOption.yoursAlone} aria-label="Selected path details">
              <div class="awk-detail-main">
                <div class="awk-detail-top">
                  <span class="awk-eyebrow">
                    {activeOption.kind === "class" ? "Offered Class" : `Path ${roman(activeOption.pick)} of ${options.length}`}
                  </span>
                  {#if activeOption.yoursAlone}<span class="awk-badge solid">✦ Unique · Yours Alone</span>{/if}
                </div>
                <h3 class="awk-detail-name">{activeOption.name}</h3>
                <div class="awk-detail-res">
                  <span class="awk-res-dot" aria-hidden="true"></span>
                  <span>{activeOption.resonance}</span>
                  <span class="awk-res-note">
                    {activeOption.yoursAlone
                      ? "This path exists for you alone."
                      : activeOption.kind === "class"
                        ? "A class offered by the System."
                        : "A path shared by every traveller."}
                  </span>
                </div>
                <p class="awk-detail-about">{activeOption.about || "The System offers no words for this path — only the certainty of what it will make of you."}</p>
              </div>

              <div class="awk-detail-side">
                <div class="awk-detail-divider"><span>Soul Prism Context</span></div>
                <dl class="awk-ctx">
                  <div><dt>Level</dt><dd>{sheet?.level ?? "—"}</dd></div>
                  <div><dt>{N("species")}</dt><dd>{sheet?.species ?? "—"}<small>{sheet?.species_tier ?? ""}</small></dd></div>
                  <div><dt>{N("class")}</dt><dd>{sheet?.class ?? "Unclassed"}<small>{sheet?.class ? (sheet?.class_tier ?? "") : "no class yet"}</small></dd></div>
                </dl>
                {#if freqs.length}
                  <div class="awk-freqs">
                    {#each freqs as f, i (i)}
                      <div class="awk-freq" class:blocked={!!f?.blocked} title={f?.does ?? ""}>
                        <span class="awk-freq-label">{f?.number} {f?.name}</span>
                        <span class="awk-freq-track"><i style="width: {pct(f?.percent)}%"></i></span>
                        <span class="awk-freq-val">{f?.amplitude ?? ""}</span>
                      </div>
                    {/each}
                  </div>
                {/if}
              </div>
            </aside>
          {/key}
        </div>

        <footer class="awk-foot">
          <div class="awk-hints" aria-hidden="true">
            <span><kbd>←</kbd><kbd>→</kbd><kbd>↑</kbd><kbd>↓</kbd> Inspect</span>
            <span><kbd>Enter</kbd> Seal choice</span>
            {#if trials.length > 1}<span><kbd>[</kbd><kbd>]</kbd> Switch trial</span>{/if}
            <span><kbd>Esc</kbd> Withdraw</span>
          </div>
          <div class="awk-foot-row">
            <div class="awk-note" role="status" aria-live="polite">
              {#if !canSpend}
                This sheet is read-only here; only its player may seal the choice.
              {:else}
                {note}
              {/if}
            </div>
            <div class="awk-actions">
              <button type="button" class="awk-btn ghost" onclick={withdraw} disabled={phase === "committing"}>Withdraw</button>
              <button
                type="button"
                class="awk-btn commit"
                class:unique={activeOption.yoursAlone}
                disabled={phase !== "select" || !canSpend}
                onclick={commit}
              >
                {#if phase === "committing"}
                  <i class="awk-spinner" aria-hidden="true"></i> Reshaping Soul Prism…
                {:else if phase === "sealed"}
                  <i class="awk-spinner" aria-hidden="true"></i> Sealing the Choice…
                {:else}
                  <span aria-hidden="true">✦</span> Commit Evolution
                {/if}
              </button>
            </div>
          </div>
        </footer>
      {/if}
    </div>
  </div>

  {#if phase === "committing"}
    <div class="awk-convergence" aria-hidden="true">
      <span class="awk-conv-veil"></span>
      <span class="awk-conv-rays"></span>
      <span class="awk-conv-ring r1"></span>
      <span class="awk-conv-ring r2"></span>
      <span class="awk-conv-ring r3"></span>
      <span class="awk-conv-core"></span>
      <span class="awk-conv-flash"></span>
      <div class="awk-conv-text">
        <small>Golden Convergence</small>
        <b>Reshaping Soul Prism…</b>
        <span>{activeOption?.name ?? ""}</span>
      </div>
    </div>
    <div class="awk-sr" role="status">Reshaping Soul Prism… sealing {activeOption?.name ?? "the chosen path"}.</div>
  {/if}
</div>

<style>
  /* ── tokens ─────────────────────────────────────────────────────────────── */
  .awk-backdrop {
    --a-veil: rgb(2 8 18 / 80%);
    --a-panel: rgb(6 17 30 / 93%);
    --a-panel-2: rgb(10 27 45 / 90%);
    --a-card: rgb(10 29 48 / 80%);
    --a-card-hover: rgb(15 42 66 / 94%);
    --a-card-sel: rgb(18 54 84 / 97%);
    --a-card-unique: rgb(46 33 11 / 82%);
    --a-card-unique-sel: rgb(64 44 10 / 96%);
    --a-line: rgb(108 222 255 / 44%);
    --a-line-soft: rgb(108 222 255 / 16%);
    --a-cyan: #6fe4ff;
    --a-cyan-bright: #c4f5ff;
    --a-cyan-glow: rgb(84 214 255 / 30%);
    --a-gold: #ffcb5c;
    --a-gold-bright: #ffe9b0;
    --a-gold-glow: rgb(255 188 70 / 34%);
    --a-gold-1: #ffe9b0;
    --a-gold-2: #ffcb5c;
    --a-gold-3: #f0a52a;
    --a-gold-solid-ink: #2a1800;
    --a-ink: #eef9ff;
    --a-ink-soft: #c9e2f0;
    --a-muted: #93b7cc;
    --a-shadow: 0 34px 90px rgb(0 0 0 / 72%);
    --a-glow: 0 0 90px rgb(48 178 240 / 18%), 0 0 0 1px rgb(130 228 255 / 10%) inset;
    --a-commit-bg: linear-gradient(135deg, #58dcff 0%, #9fefff 42%, #ffcb5c 100%);
    --a-commit-ink: #031420;
    --a-commit-glow: 0 8px 30px rgb(95 220 255 / 32%), 0 0 50px rgb(255 200 90 / 22%);
    --a-accent: var(--a-cyan);
    --a-accent-bright: var(--a-cyan-bright);
    --a-accent-glow: var(--a-cyan-glow);
    --a-aurora-a: rgb(62 186 255 / 30%);
    --a-aurora-b: rgb(128 92 255 / 20%);
    --a-aurora-c: rgb(255 186 74 / 16%);

    position: fixed;
    inset: 0;
    z-index: 28;
    isolation: isolate;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: max(clamp(10px, 2.6vmin, 30px), env(safe-area-inset-top)) max(clamp(10px, 2.6vmin, 30px), env(safe-area-inset-right))
      max(clamp(10px, 2.6vmin, 30px), env(safe-area-inset-bottom)) max(clamp(10px, 2.6vmin, 30px), env(safe-area-inset-left));
    background: var(--a-veil);
    -webkit-backdrop-filter: blur(7px) saturate(1.15);
    backdrop-filter: blur(7px) saturate(1.15);
    overflow: hidden;
    color: var(--a-ink);
    font-family: var(--ui);
    font-size: 0.875rem;
    line-height: 1.5;
    text-align: left;
  }

  .awk-backdrop.is-unique {
    --a-aurora-b: rgb(255 180 70 / 24%);
    --a-aurora-c: rgb(255 200 100 / 20%);
  }

  :global(:root[data-theme="light"]) .awk-backdrop {
    --a-veil: rgb(6 20 34 / 68%);
    --a-panel: rgb(240 249 253 / 95%);
    --a-panel-2: rgb(226 242 249 / 94%);
    --a-card: rgb(255 255 255 / 80%);
    --a-card-hover: rgb(246 252 255 / 97%);
    --a-card-sel: rgb(213 241 252 / 98%);
    --a-card-unique: rgb(255 247 228 / 92%);
    --a-card-unique-sel: rgb(255 239 201 / 98%);
    --a-line: rgb(9 110 150 / 50%);
    --a-line-soft: rgb(9 110 150 / 20%);
    --a-cyan: #0a7199;
    --a-cyan-bright: #05516e;
    --a-cyan-glow: rgb(10 113 153 / 26%);
    --a-gold: #a86a00;
    --a-gold-bright: #7c4c00;
    --a-gold-glow: rgb(200 138 20 / 30%);
    --a-ink: #0a2233;
    --a-ink-soft: #173a50;
    --a-muted: #41627a;
    --a-shadow: 0 30px 80px rgb(2 16 28 / 45%);
    --a-glow: 0 0 70px rgb(40 160 210 / 22%), 0 0 0 1px rgb(255 255 255 / 50%) inset;
    --a-commit-bg: linear-gradient(135deg, #159fd0 0%, #63d2ef 42%, #f0ac28 100%);
    --a-commit-ink: #02131d;
    --a-commit-glow: 0 8px 26px rgb(10 113 153 / 28%), 0 0 40px rgb(200 138 20 / 22%);
    --a-aurora-a: rgb(64 186 255 / 26%);
    --a-aurora-b: rgb(128 92 255 / 16%);
    --a-aurora-c: rgb(255 186 74 / 14%);
  }

  :global(:root[data-theme="light"]) .awk-backdrop.is-unique {
    --a-aurora-b: rgb(255 180 70 / 22%);
    --a-aurora-c: rgb(255 200 100 / 18%);
  }

  .awk-backdrop button:focus-visible {
    outline: 2px solid var(--a-accent-bright);
    outline-offset: 2px;
  }

  .awk-sr {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
    border: 0;
  }

  /* ── backdrop layers ─────────────────────────────────────────────────────── */
  .awk-aurora {
    position: absolute;
    inset: -12%;
    z-index: 0;
    pointer-events: none;
    background:
      radial-gradient(48% 42% at 50% 38%, var(--a-aurora-a), transparent 70%),
      radial-gradient(40% 36% at 20% 78%, var(--a-aurora-b), transparent 70%),
      radial-gradient(42% 36% at 82% 74%, var(--a-aurora-c), transparent 70%);
    filter: blur(8px);
    animation: awk-aurora 9s ease-in-out infinite alternate;
    transition: background 0.4s ease;
  }

  .awk-grid {
    position: absolute;
    left: -30%;
    right: -30%;
    bottom: -8%;
    height: 66%;
    z-index: 0;
    pointer-events: none;
    background-image:
      linear-gradient(rgb(126 224 255 / 26%) 1px, transparent 1px),
      linear-gradient(90deg, rgb(126 224 255 / 26%) 1px, transparent 1px);
    background-size: 54px 54px;
    transform: perspective(620px) rotateX(66deg);
    transform-origin: 50% 100%;
    -webkit-mask-image: radial-gradient(ellipse 64% 72% at 50% 100%, #000 0%, transparent 76%);
    mask-image: radial-gradient(ellipse 64% 72% at 50% 100%, #000 0%, transparent 76%);
    opacity: 0.72;
    animation: awk-grid-drift 12s linear infinite;
  }

  .awk-scan {
    position: absolute;
    inset: 0;
    z-index: 0;
    pointer-events: none;
    overflow: hidden;
    background: repeating-linear-gradient(0deg, rgb(255 255 255 / 3.2%) 0 1px, transparent 1px 3px);
  }

  .awk-scan::after {
    content: "";
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    height: 24vh;
    background: linear-gradient(180deg, transparent, rgb(120 226 255 / 9%) 55%, rgb(120 226 255 / 16%) 88%, transparent);
    transform: translateY(-30vh);
    animation: awk-scan-sweep 7.5s linear infinite;
  }

  .awk-vignette {
    position: absolute;
    inset: 0;
    z-index: 0;
    pointer-events: none;
    background: radial-gradient(ellipse 78% 74% at 50% 48%, transparent 42%, rgb(0 4 12 / 66%) 100%);
  }

  .awk-scrim {
    position: absolute;
    inset: 0;
    z-index: 1;
    width: 100%;
    height: 100%;
    margin: 0;
    padding: 0;
    border: 0;
    border-radius: 0;
    background: transparent;
    cursor: default;
  }

  .awk-scrim:hover {
    border-color: transparent;
  }

  /* ── shell & console ─────────────────────────────────────────────────────── */
  .awk-shell {
    position: relative;
    z-index: 2;
    width: min(1080px, 100%);
    max-height: 100%;
    min-height: 0;
    display: flex;
    border-radius: 18px;
    border: 1px solid var(--a-line);
    background: var(--a-panel);
    box-shadow: var(--a-shadow), var(--a-glow);
    -webkit-backdrop-filter: blur(18px) saturate(1.25);
    backdrop-filter: blur(18px) saturate(1.25);
    overflow: hidden;
    animation: awk-shell-in 480ms cubic-bezier(0.16, 0.84, 0.3, 1) backwards;
    transition: border-color 0.3s ease, box-shadow 0.3s ease;
  }

  .awk-shell.is-unique,
  .awk-shell.is-sealed {
    --a-accent: var(--a-gold);
    --a-accent-bright: var(--a-gold-bright);
    --a-accent-glow: var(--a-gold-glow);
    border-color: color-mix(in srgb, var(--a-gold) 62%, transparent);
    box-shadow: var(--a-shadow), 0 0 90px var(--a-gold-glow), 0 0 0 1px color-mix(in srgb, var(--a-gold) 14%, transparent) inset;
  }

  .awk-shell::before {
    content: "";
    position: absolute;
    inset: 0 0 auto 0;
    height: 2px;
    z-index: 4;
    pointer-events: none;
    background: linear-gradient(90deg, transparent, var(--a-accent) 20%, var(--a-accent-bright) 50%, var(--a-accent) 80%, transparent);
    background-size: 200% 100%;
    opacity: 0.95;
    animation: awk-prism 6s linear infinite;
  }

  .awk-corner {
    position: absolute;
    z-index: 5;
    width: 24px;
    height: 24px;
    border: 0 solid var(--a-accent);
    pointer-events: none;
    filter: drop-shadow(0 0 6px var(--a-accent-glow));
    transition: border-color 0.3s ease;
  }

  .awk-corner.tl {
    top: -1px;
    left: -1px;
    border-top-width: 3px;
    border-left-width: 3px;
    border-top-left-radius: 18px;
  }

  .awk-corner.tr {
    top: -1px;
    right: -1px;
    border-top-width: 3px;
    border-right-width: 3px;
    border-top-right-radius: 18px;
  }

  .awk-corner.bl {
    bottom: -1px;
    left: -1px;
    border-bottom-width: 3px;
    border-left-width: 3px;
    border-bottom-left-radius: 18px;
  }

  .awk-corner.br {
    bottom: -1px;
    right: -1px;
    border-bottom-width: 3px;
    border-right-width: 3px;
    border-bottom-right-radius: 18px;
  }

  .awk-console {
    --awk-pad-x: clamp(14px, 2.4vmin, 28px);
    --awk-pad-t: clamp(16px, 2.3vmin, 26px);
    --awk-pad-b: clamp(14px, 2vmin, 22px);
    position: relative;
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    max-height: 100%;
    overflow-y: auto;
    overscroll-behavior: contain;
    display: flex;
    flex-direction: column;
    gap: clamp(10px, 1.4vh, 15px);
    padding: var(--awk-pad-t) var(--awk-pad-x) var(--awk-pad-b);
    color: var(--a-ink);
    font-family: var(--ui);
    font-size: 0.875rem;
    line-height: 1.5;
    scrollbar-width: thin;
    scrollbar-color: color-mix(in srgb, var(--a-accent) 55%, transparent) transparent;
    outline: none;
    transition: filter 0.3s ease, transform 0.3s ease;
  }

  /* The console scrolls as a whole: its sections keep their natural height and never squeeze. */
  .awk-console > * {
    flex: 0 0 auto;
  }

  .awk-console.is-committing {
    filter: blur(5px) brightness(0.62) saturate(0.75);
    transform: scale(0.982);
    pointer-events: none;
  }

  /* ── header ──────────────────────────────────────────────────────────────── */
  .awk-head {
    display: flex;
    align-items: flex-start;
    gap: 14px;
  }

  .awk-headtext {
    flex: 1 1 auto;
    min-width: 0;
  }

  .awk-kicker {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 7px;
    font: 600 0.64rem/1.3 var(--mono);
    letter-spacing: 0.16em;
    text-transform: uppercase;
    color: var(--a-accent);
  }

  .awk-live {
    flex: none;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--a-accent);
    box-shadow: 0 0 10px var(--a-accent);
    animation: awk-blink 1.6s ease-in-out infinite;
  }

  .awk-slash {
    opacity: 0.5;
  }

  .awk-title {
    margin: 0.18rem 0 0.25rem;
    font: 600 clamp(1.5rem, 3.1vw, 2.15rem) / 1.08 var(--story);
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: var(--a-ink);
    text-shadow: 0 0 28px var(--a-accent-glow);
  }

  .awk-sub {
    margin: 0;
    max-width: 64ch;
    color: var(--a-ink-soft);
    font-size: 0.86rem;
    line-height: 1.5;
  }

  .awk-sub b {
    color: var(--a-ink);
    font-weight: 600;
  }

  .awk-sigil {
    position: relative;
    flex: none;
    width: 58px;
    height: 58px;
    display: grid;
    place-items: center;
    color: var(--a-accent-bright);
  }

  .awk-sigil i {
    position: absolute;
    inset: 0;
    border-radius: 50%;
    border: 1px solid color-mix(in srgb, var(--a-accent) 55%, transparent);
  }

  .awk-sigil i:nth-child(1) {
    border-style: dashed;
    animation: awk-spin 16s linear infinite;
  }

  .awk-sigil i:nth-child(2) {
    inset: 12%;
    border-color: color-mix(in srgb, var(--a-accent) 82%, transparent);
    border-left-color: transparent;
    border-right-color: transparent;
    box-shadow: 0 0 16px var(--a-accent-glow);
    animation: awk-spin 6.5s linear infinite reverse;
  }

  .awk-sigil i:nth-child(3) {
    inset: 26%;
    border-color: color-mix(in srgb, var(--a-accent) 40%, transparent);
    background: radial-gradient(circle at 50% 45%, color-mix(in srgb, var(--a-accent) 34%, transparent), transparent 70%);
    animation: awk-breathe 3.6s ease-in-out infinite alternate;
  }

  .awk-sigil b {
    position: relative;
    z-index: 1;
    font: 400 1.05rem/1 var(--story);
    color: var(--a-accent-bright);
    text-shadow: 0 0 14px var(--a-accent);
  }

  .awk-sigil.big {
    width: 88px;
    height: 88px;
  }

  .awk-sigil.big b {
    font-size: 1.5rem;
  }

  .awk-x {
    flex: none;
    width: 34px;
    height: 34px;
    padding: 0;
    display: grid;
    place-items: center;
    border-radius: 50%;
    border: 1px solid var(--a-line-soft);
    background: color-mix(in srgb, var(--a-ink) 4%, transparent);
    color: var(--a-muted);
    font: 600 0.8rem/1 var(--ui);
    cursor: pointer;
    touch-action: manipulation;
    transition: transform 0.25s ease, color 0.2s ease, border-color 0.2s ease, background 0.2s ease;
  }

  .awk-x:hover:not(:disabled) {
    color: var(--a-ink);
    border-color: var(--a-accent);
    background: color-mix(in srgb, var(--a-accent) 12%, transparent);
    transform: rotate(90deg);
  }

  /* ── subject strip & chips ───────────────────────────────────────────────── */
  .awk-subject {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    padding: 8px 10px;
    border: 1px solid var(--a-line-soft);
    border-radius: 10px;
    background: color-mix(in srgb, var(--a-panel-2) 62%, transparent);
  }

  .awk-subject-name {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin-right: 4px;
    font: 600 0.86rem/1.3 var(--story);
    color: var(--a-ink);
  }

  .awk-subject-name i {
    font-style: normal;
    color: var(--a-accent);
  }

  .awk-chip {
    display: inline-flex;
    align-items: baseline;
    gap: 0.25em;
    padding: 2px 8px;
    border-radius: 999px;
    border: 1px solid var(--a-line-soft);
    background: color-mix(in srgb, var(--a-ink) 5%, transparent);
    font: 600 0.64rem/1.5 var(--mono);
    letter-spacing: 0.05em;
    color: var(--a-ink-soft);
    white-space: nowrap;
  }

  .awk-chip.quiet {
    color: var(--a-muted);
    font-weight: 400;
    white-space: normal;
    overflow-wrap: anywhere;
  }

  /* ── trials ──────────────────────────────────────────────────────────────── */
  .awk-trials {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  .awk-trial {
    display: inline-flex;
    align-items: center;
    gap: 9px;
    padding: 7px 12px 7px 10px;
    border-radius: 11px;
    border: 1px solid var(--a-line-soft);
    background: color-mix(in srgb, var(--a-panel-2) 70%, transparent);
    color: var(--a-muted);
    cursor: pointer;
    text-align: left;
    touch-action: manipulation;
    transition: border-color 0.2s ease, background 0.2s ease, color 0.2s ease, box-shadow 0.2s ease, transform 0.2s ease;
  }

  .awk-trial:hover:not(:disabled) {
    border-color: color-mix(in srgb, var(--a-accent) 65%, transparent);
    color: var(--a-ink);
    transform: translateY(-1px);
  }

  .awk-trial.on {
    border-color: var(--a-accent);
    color: var(--a-ink);
    background: color-mix(in srgb, var(--a-accent) 13%, var(--a-panel-2));
    box-shadow: 0 0 20px var(--a-accent-glow);
  }

  .awk-trial-glyph {
    font-size: 0.9rem;
    line-height: 1;
    color: var(--a-accent);
  }

  .awk-trial-text {
    display: flex;
    flex-direction: column;
    gap: 1px;
  }

  .awk-trial-text b {
    font: 700 0.66rem/1.25 var(--mono);
    letter-spacing: 0.1em;
    text-transform: uppercase;
  }

  .awk-trial-text small {
    font: 400 0.7rem/1.25 var(--ui);
    color: var(--a-muted);
  }

  .awk-trial-n {
    display: grid;
    place-items: center;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    border: 1px solid var(--a-line-soft);
    font: 700 0.62rem/1 var(--mono);
    color: var(--a-ink-soft);
  }

  .awk-trial.on .awk-trial-n {
    border-color: var(--a-accent);
    color: var(--a-accent-bright);
  }

  /* ── brief ───────────────────────────────────────────────────────────────── */
  .awk-brief {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: 14px;
  }

  .awk-brief-text {
    min-width: 0;
  }

  .awk-eyebrow {
    font: 700 0.64rem/1.3 var(--mono);
    letter-spacing: 0.18em;
    text-transform: uppercase;
    color: var(--a-accent);
  }

  .awk-heading {
    margin: 4px 0 3px;
    font: 600 clamp(1.05rem, 1.7vw, 1.32rem) / 1.2 var(--story);
    color: var(--a-ink);
  }

  .awk-blurb {
    margin: 0;
    max-width: 74ch;
    font-size: 0.82rem;
    line-height: 1.5;
    color: var(--a-muted);
  }

  .awk-meter {
    flex: none;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 5px;
  }

  .awk-meter-n {
    display: flex;
    align-items: baseline;
    gap: 4px;
    font: 600 0.8rem/1 var(--mono);
    color: var(--a-muted);
  }

  .awk-meter-n b {
    font-size: 1.25rem;
    color: var(--a-accent-bright);
  }

  .awk-meter-bars {
    display: flex;
    gap: 4px;
  }

  .awk-meter-bars i {
    width: 14px;
    height: 4px;
    border-radius: 999px;
    background: var(--a-line-soft);
    transition: background 0.2s ease, box-shadow 0.2s ease, width 0.2s ease;
  }

  .awk-meter-bars i.unique {
    background: color-mix(in srgb, var(--a-gold) 45%, transparent);
  }

  .awk-meter-bars i.on {
    width: 24px;
    background: var(--a-accent);
    box-shadow: 0 0 10px var(--a-accent);
  }

  .awk-meter-bars i.on.unique {
    background: var(--a-gold);
    box-shadow: 0 0 10px var(--a-gold-glow);
  }

  .awk-meter small {
    font: 600 0.56rem/1 var(--mono);
    letter-spacing: 0.16em;
    text-transform: uppercase;
    color: var(--a-muted);
  }

  /* ── path cards ──────────────────────────────────────────────────────────── */
  .awk-cards {
    position: relative;
    display: flex;
    align-items: stretch;
    gap: 10px;
    padding: 8px 10px 12px;
    margin: -8px -10px -4px;
    overflow-x: auto;
    overscroll-behavior-x: contain;
    scroll-snap-type: x proximity;
    scrollbar-width: thin;
    scrollbar-color: color-mix(in srgb, var(--a-accent) 50%, transparent) transparent;
  }

  .awk-card {
    position: relative;
    flex: 1 1 0;
    min-width: 172px;
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 5px;
    padding: 11px 12px 10px;
    border-radius: 12px;
    border: 1px solid var(--a-line-soft);
    background: linear-gradient(168deg, var(--a-card), color-mix(in srgb, var(--a-card) 72%, transparent));
    color: var(--a-ink);
    font-family: var(--ui);
    text-align: left;
    cursor: pointer;
    overflow: hidden;
    scroll-snap-align: start;
    touch-action: manipulation;
    transition: transform 0.22s cubic-bezier(0.2, 0.8, 0.2, 1), border-color 0.22s ease, box-shadow 0.22s ease, background 0.22s ease;
    animation: awk-card-in 440ms cubic-bezier(0.16, 0.84, 0.3, 1) backwards;
    animation-delay: calc(var(--i, 0) * 70ms + 130ms);
  }

  .awk-card:disabled {
    opacity: 0.7;
    cursor: default;
    filter: saturate(0.75);
  }

  .awk-card::before {
    content: "";
    position: absolute;
    top: 0;
    left: 16%;
    right: 16%;
    height: 2px;
    border-radius: 999px;
    background: linear-gradient(90deg, transparent, var(--a-cyan), transparent);
    opacity: 0;
    transition: opacity 0.25s ease;
    pointer-events: none;
  }

  .awk-card.unique::before {
    background: linear-gradient(90deg, transparent, var(--a-gold), transparent);
  }

  .awk-card.sel::before {
    opacity: 1;
    box-shadow: 0 0 12px var(--a-cyan);
  }

  .awk-card.unique.sel::before {
    box-shadow: 0 0 12px var(--a-gold);
  }

  .awk-card.sel::after {
    content: "";
    position: absolute;
    inset: 0;
    pointer-events: none;
    background: linear-gradient(112deg, transparent 32%, rgb(255 255 255 / 16%) 48%, transparent 64%);
    transform: translateX(-130%);
    animation: awk-sheen 3.4s ease-in-out infinite;
  }

  .awk-card.unique.sel::after {
    background: linear-gradient(112deg, transparent 32%, rgb(255 226 150 / 22%) 48%, transparent 64%);
  }

  .awk-card:hover:not(:disabled) {
    transform: translateY(-4px);
    border-color: color-mix(in srgb, var(--a-cyan) 72%, transparent);
    background: var(--a-card-hover);
    box-shadow: 0 14px 30px rgb(0 0 0 / 28%), 0 0 26px var(--a-cyan-glow);
  }

  .awk-card:hover:not(:disabled) .awk-card-cta {
    color: var(--a-cyan-bright);
  }

  .awk-card.sel {
    transform: translateY(-3px);
    border-color: var(--a-cyan);
    background: var(--a-card-sel);
    box-shadow: 0 0 0 1px var(--a-cyan), 0 16px 36px rgb(0 0 0 / 32%), 0 0 34px var(--a-cyan-glow);
  }

  .awk-card.sel .awk-card-cta {
    color: var(--a-cyan-bright);
  }

  .awk-card.sel:hover:not(:disabled) {
    transform: translateY(-3px);
  }

  .awk-card.unique {
    border-color: color-mix(in srgb, var(--a-gold) 42%, transparent);
    background: linear-gradient(168deg, var(--a-card-unique), color-mix(in srgb, var(--a-card) 78%, transparent));
  }

  .awk-card.unique .awk-card-index,
  .awk-card.unique .awk-card-res {
    color: var(--a-gold);
    text-shadow: 0 0 14px var(--a-gold-glow);
  }

  .awk-card.unique:hover:not(:disabled) {
    border-color: color-mix(in srgb, var(--a-gold) 82%, transparent);
    background: var(--a-card-unique);
    box-shadow: 0 14px 30px rgb(0 0 0 / 30%), 0 0 30px var(--a-gold-glow);
  }

  .awk-card.unique:hover:not(:disabled) .awk-card-cta {
    color: var(--a-gold-bright);
  }

  .awk-card.unique.sel,
  .awk-card.unique.sel:hover:not(:disabled) {
    transform: translateY(-3px);
    border-color: var(--a-gold);
    background: var(--a-card-unique-sel);
    box-shadow: 0 0 0 1px var(--a-gold), 0 16px 38px rgb(0 0 0 / 36%), 0 0 42px var(--a-gold-glow);
  }

  .awk-card.unique.sel .awk-card-cta {
    color: var(--a-gold-bright);
  }

  .awk-card-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }

  .awk-card-index {
    font: 700 1.2rem/1 var(--mono);
    letter-spacing: -0.02em;
    color: var(--a-cyan);
    text-shadow: 0 0 14px var(--a-cyan-glow);
  }

  .awk-card-kind {
    font: 700 0.56rem/1.3 var(--mono);
    letter-spacing: 0.14em;
    text-transform: uppercase;
    color: var(--a-muted);
    white-space: nowrap;
  }

  .awk-card-name {
    font: 600 1.04rem/1.22 var(--story);
    color: var(--a-ink);
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    overflow: hidden;
    overflow-wrap: anywhere;
  }

  .awk-card-res {
    font: 600 0.6rem/1.35 var(--mono);
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--a-cyan);
  }

  .awk-card-about {
    flex: 1 1 auto;
    font-size: 0.76rem;
    line-height: 1.45;
    color: var(--a-muted);
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 4;
    line-clamp: 4;
    overflow: hidden;
  }

  .awk-card-foot {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 6px;
    margin-top: 3px;
  }

  .awk-card-cta {
    font: 700 0.56rem/1.3 var(--mono);
    letter-spacing: 0.14em;
    text-transform: uppercase;
    color: var(--a-muted);
    transition: color 0.2s ease;
  }

  .awk-card-unique {
    display: inline-flex;
    align-items: center;
    gap: 0.3em;
    max-width: 100%;
    padding: 3px 8px;
    border-radius: 999px;
    background: linear-gradient(135deg, var(--a-gold-1), var(--a-gold-2) 55%, var(--a-gold-3));
    color: var(--a-gold-solid-ink);
    font: 800 0.58rem/1.35 var(--mono);
    letter-spacing: 0.07em;
    text-transform: uppercase;
    white-space: nowrap;
    box-shadow: 0 0 16px var(--a-gold-glow), 0 1px 0 rgb(255 255 255 / 45%) inset;
    animation: awk-badge-pulse 2.4s ease-in-out infinite alternate;
  }

  /* ── detail holo-panel ───────────────────────────────────────────────────── */
  .awk-detail-wrap {
    min-height: 0;
  }

  .awk-detail {
    position: relative;
    display: grid;
    grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr);
    gap: clamp(12px, 2vw, 22px);
    padding: clamp(12px, 1.7vw, 18px) clamp(13px, 1.9vw, 20px) clamp(12px, 1.7vw, 18px) clamp(16px, 2.1vw, 22px);
    border-radius: 14px;
    border: 1px solid color-mix(in srgb, var(--a-accent) 46%, transparent);
    background:
      radial-gradient(120% 140% at 0% 0%, color-mix(in srgb, var(--a-accent) 13%, transparent), transparent 55%),
      color-mix(in srgb, var(--a-panel-2) 86%, transparent);
    box-shadow: 0 12px 34px rgb(0 0 0 / 24%), 0 0 34px color-mix(in srgb, var(--a-accent-glow) 70%, transparent), 0 0 0 1px rgb(255 255 255 / 4%) inset;
    overflow: hidden;
    animation: awk-detail-in 280ms cubic-bezier(0.2, 0.8, 0.2, 1) backwards;
  }

  .awk-detail::before {
    content: "";
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    width: 3px;
    background: linear-gradient(180deg, transparent, var(--a-accent) 22%, var(--a-accent-bright) 50%, var(--a-accent) 78%, transparent);
    box-shadow: 0 0 14px var(--a-accent);
  }

  .awk-detail::after {
    content: "";
    position: absolute;
    left: 0;
    right: 0;
    top: -45%;
    height: 40%;
    pointer-events: none;
    background: linear-gradient(180deg, transparent, color-mix(in srgb, var(--a-accent) 13%, transparent), transparent);
    animation: awk-detail-scan 4.2s linear infinite;
  }

  .awk-detail-main {
    min-width: 0;
  }

  .awk-detail-top {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    min-height: 24px;
  }

  .awk-badge {
    display: inline-flex;
    align-items: center;
    gap: 0.3em;
    padding: 3px 9px;
    border-radius: 999px;
    font: 800 0.58rem/1.4 var(--mono);
    letter-spacing: 0.08em;
    text-transform: uppercase;
    white-space: nowrap;
    color: var(--a-gold-bright);
    border: 1px solid color-mix(in srgb, var(--a-gold) 60%, transparent);
    background: color-mix(in srgb, var(--a-gold) 12%, transparent);
    box-shadow: 0 0 16px color-mix(in srgb, var(--a-gold-glow) 70%, transparent);
  }

  .awk-badge.solid {
    color: var(--a-gold-solid-ink);
    border-color: transparent;
    background: linear-gradient(135deg, var(--a-gold-1), var(--a-gold-2) 55%, var(--a-gold-3));
  }

  .awk-detail-name {
    margin: 6px 0 4px;
    font: 600 clamp(1.2rem, 2.1vw, 1.58rem) / 1.16 var(--story);
    color: var(--a-ink);
    text-shadow: 0 0 26px var(--a-accent-glow);
    overflow-wrap: anywhere;
  }

  .awk-detail.unique .awk-detail-name {
    color: var(--a-gold-bright);
  }

  .awk-detail-res {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 7px;
    font: 700 0.64rem/1.4 var(--mono);
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: var(--a-accent);
  }

  .awk-res-dot {
    flex: none;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--a-accent);
    box-shadow: 0 0 10px var(--a-accent);
    animation: awk-blink 2s ease-in-out infinite;
  }

  .awk-res-note {
    font: 500 0.74rem/1.4 var(--ui);
    letter-spacing: 0.02em;
    text-transform: none;
    color: var(--a-muted);
  }

  .awk-detail-about {
    margin: 8px 0 0;
    max-width: 58ch;
    font-size: 0.9rem;
    line-height: 1.55;
    color: var(--a-ink-soft);
  }

  .awk-detail-side {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .awk-detail-divider {
    display: flex;
    align-items: center;
    gap: 8px;
    font: 700 0.58rem/1.3 var(--mono);
    letter-spacing: 0.16em;
    text-transform: uppercase;
    color: var(--a-muted);
  }

  .awk-detail-divider::after {
    content: "";
    flex: 1 1 auto;
    height: 1px;
    background: linear-gradient(90deg, var(--a-line-soft), transparent);
  }

  .awk-ctx {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 8px;
    margin: 0;
  }

  .awk-ctx > div {
    min-width: 0;
    padding: 6px 8px;
    border-radius: 9px;
    border: 1px solid var(--a-line-soft);
    background: color-mix(in srgb, var(--a-panel) 60%, transparent);
  }

  .awk-ctx dt {
    font: 600 0.56rem/1.3 var(--mono);
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: var(--a-muted);
  }

  .awk-ctx dd {
    margin: 2px 0 0;
    font: 600 0.8rem/1.3 var(--ui);
    color: var(--a-ink);
    overflow-wrap: anywhere;
  }

  .awk-ctx dd small {
    display: block;
    font: 400 0.66rem/1.3 var(--mono);
    color: var(--a-muted);
  }

  .awk-freqs {
    display: flex;
    flex-direction: column;
    gap: 5px;
  }

  .awk-freq {
    display: grid;
    grid-template-columns: minmax(0, 7.4rem) minmax(0, 1fr) auto;
    align-items: center;
    gap: 8px;
    font: 0.68rem/1.3 var(--mono);
    color: var(--a-ink-soft);
  }

  .awk-freq-label {
    color: var(--a-ink);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .awk-freq-track {
    height: 5px;
    border-radius: 999px;
    background: color-mix(in srgb, var(--a-ink) 13%, transparent);
    overflow: hidden;
  }

  .awk-freq-track i {
    display: block;
    height: 100%;
    border-radius: inherit;
    background: linear-gradient(90deg, color-mix(in srgb, var(--a-cyan) 65%, transparent), var(--a-cyan));
    box-shadow: 0 0 8px var(--a-cyan-glow);
  }

  .awk-freq.blocked .awk-freq-track i {
    background: var(--a-muted);
    box-shadow: none;
  }

  .awk-freq-val {
    color: var(--a-muted);
    white-space: nowrap;
  }

  /* ── footer & buttons ────────────────────────────────────────────────────── */
  /* Pinned to the bottom of the console so "Commit Evolution" is always within reach. */
  .awk-foot {
    position: sticky;
    bottom: calc(-1 * var(--awk-pad-b));
    z-index: 3;
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin: 0 calc(-1 * var(--awk-pad-x));
    padding: 12px var(--awk-pad-x) calc(var(--awk-pad-b) + 4px);
    background: linear-gradient(180deg, transparent 0%, color-mix(in srgb, var(--a-panel) 94%, transparent) 30%, var(--a-panel) 100%);
    -webkit-backdrop-filter: blur(8px);
    backdrop-filter: blur(8px);
  }

  .awk-hints {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 14px;
    font: 500 0.62rem/1.5 var(--mono);
    letter-spacing: 0.04em;
    color: var(--a-muted);
  }

  .awk-hints span {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    white-space: nowrap;
  }

  .awk-hints kbd,
  .awk-done-hint kbd {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 19px;
    height: 19px;
    padding: 0 5px;
    border-radius: 5px;
    border: 1px solid var(--a-line-soft);
    border-bottom-width: 2px;
    background: color-mix(in srgb, var(--a-ink) 6%, transparent);
    color: var(--a-ink-soft);
    font: 600 0.6rem/1 var(--mono);
  }

  .awk-foot-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 12px;
  }

  .awk-note {
    flex: 1 1 200px;
    min-width: 0;
    min-height: 1.2em;
    font-size: 0.76rem;
    line-height: 1.4;
    color: var(--a-gold-bright);
  }

  .awk-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
    margin-left: auto;
  }

  .awk-btn {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 7px;
    padding: 9px 16px;
    border-radius: 999px;
    font: 700 0.72rem/1.2 var(--mono);
    letter-spacing: 0.08em;
    text-transform: uppercase;
    cursor: pointer;
    touch-action: manipulation;
    transition: transform 0.18s ease, box-shadow 0.2s ease, border-color 0.2s ease, background 0.2s ease, color 0.2s ease, filter 0.2s ease;
  }

  .awk-btn.ghost {
    border: 1px solid var(--a-line);
    background: transparent;
    color: var(--a-ink-soft);
  }

  .awk-btn.ghost:hover:not(:disabled) {
    border-color: var(--a-accent);
    color: var(--a-ink);
    background: color-mix(in srgb, var(--a-accent) 10%, transparent);
    transform: translateY(-1px);
  }

  .awk-btn.commit {
    overflow: hidden;
    padding: 11px 20px;
    border: 1px solid transparent;
    background: var(--a-commit-bg);
    color: var(--a-commit-ink);
    box-shadow: var(--a-commit-glow);
    font-size: 0.76rem;
  }

  .awk-btn.commit::after {
    content: "";
    position: absolute;
    inset: 0;
    pointer-events: none;
    background: linear-gradient(110deg, transparent 32%, rgb(255 255 255 / 42%) 50%, transparent 68%);
    transform: translateX(-130%);
    animation: awk-sheen 3.2s ease-in-out infinite;
  }

  .awk-btn.commit.unique {
    background: linear-gradient(135deg, var(--a-gold-1) 0%, var(--a-gold-2) 48%, var(--a-gold-3) 100%);
    color: var(--a-gold-solid-ink);
    box-shadow: 0 8px 30px var(--a-gold-glow), 0 0 46px rgb(255 190 70 / 24%);
  }

  .awk-btn.commit:hover:not(:disabled) {
    transform: translateY(-2px);
    filter: brightness(1.07) saturate(1.08);
  }

  .awk-btn.commit:active:not(:disabled) {
    transform: translateY(0) scale(0.985);
  }

  .awk-btn.commit:disabled {
    opacity: 0.62;
    filter: saturate(0.7);
    transform: none;
  }

  .awk-spinner {
    flex: none;
    width: 14px;
    height: 14px;
    border-radius: 50%;
    border: 2px solid color-mix(in srgb, currentColor 30%, transparent);
    border-top-color: currentColor;
    animation: awk-spin 0.7s linear infinite;
  }

  /* ── completion ──────────────────────────────────────────────────────────── */
  .awk-done {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
    padding: clamp(10px, 3vh, 28px) clamp(4px, 2vw, 24px) clamp(8px, 2vh, 18px);
    text-align: center;
    animation: awk-done-in 520ms cubic-bezier(0.16, 0.84, 0.3, 1) backwards;
  }

  .awk-done-title {
    margin: 2px 0 0;
    font: 600 clamp(1.6rem, 3.6vw, 2.5rem) / 1.08 var(--story);
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: var(--a-ink);
    text-shadow: 0 0 34px var(--a-gold-glow);
  }

  .awk-done-sub {
    margin: 0;
    max-width: 56ch;
    font-size: 0.92rem;
    line-height: 1.55;
    color: var(--a-ink-soft);
  }

  .awk-done-sub b {
    color: var(--a-gold-bright);
    font-weight: 600;
  }

  .awk-done-chips {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 6px;
    margin: 4px 0 6px;
  }

  .awk-done-hint {
    font: 500 0.64rem/1.4 var(--mono);
    letter-spacing: 0.04em;
    color: var(--a-muted);
  }

  /* ── golden convergence (650ms commit pulse) ─────────────────────────────── */
  .awk-convergence {
    position: absolute;
    inset: 0;
    z-index: 6;
    display: grid;
    place-items: center;
    overflow: hidden;
    pointer-events: auto;
    animation: awk-conv-root 650ms linear both;
  }

  .awk-conv-veil,
  .awk-conv-rays,
  .awk-conv-ring,
  .awk-conv-core,
  .awk-conv-flash {
    position: absolute;
    pointer-events: none;
  }

  .awk-conv-veil {
    inset: 0;
    background: radial-gradient(circle at 50% 50%, rgb(255 214 130 / 42%) 0%, rgb(255 176 64 / 22%) 30%, rgb(6 10 24 / 72%) 72%);
    animation: awk-conv-veil 650ms ease-in both;
  }

  .awk-conv-rays {
    width: 150vmax;
    height: 150vmax;
    border-radius: 50%;
    background: repeating-conic-gradient(from 0deg, rgb(255 226 150 / 0%) 0deg 7deg, rgb(255 226 150 / 22%) 7deg 8.4deg, rgb(255 226 150 / 0%) 8.4deg 13deg);
    -webkit-mask-image: radial-gradient(circle, transparent 8%, #000 30%, transparent 66%);
    mask-image: radial-gradient(circle, transparent 8%, #000 30%, transparent 66%);
    animation: awk-conv-rays 650ms cubic-bezier(0.45, 0, 0.85, 0.3) both;
  }

  .awk-conv-ring {
    border-radius: 50%;
    border: 2px solid rgb(255 224 150 / 85%);
    box-shadow: 0 0 34px rgb(255 186 70 / 75%), 0 0 70px rgb(255 170 50 / 35%), inset 0 0 34px rgb(255 186 70 / 45%);
    animation: awk-conv-ring 560ms cubic-bezier(0.5, 0, 0.82, 0.25) both;
  }

  .awk-conv-ring.r1 {
    width: 82vmin;
    height: 82vmin;
  }

  .awk-conv-ring.r2 {
    width: 56vmin;
    height: 56vmin;
    animation-delay: 45ms;
  }

  .awk-conv-ring.r3 {
    width: 32vmin;
    height: 32vmin;
    animation-delay: 90ms;
  }

  .awk-conv-core {
    width: 22vmin;
    height: 22vmin;
    border-radius: 50%;
    background: radial-gradient(circle, #fffdf4 0%, #ffe6a6 22%, rgb(255 190 80 / 55%) 48%, transparent 70%);
    animation: awk-conv-core 650ms cubic-bezier(0.3, 0, 0.6, 1) both;
  }

  .awk-conv-flash {
    inset: 0;
    background: radial-gradient(circle at 50% 50%, #fffdf2 0%, rgb(255 228 160 / 92%) 24%, rgb(255 190 80 / 55%) 46%, transparent 76%);
    animation: awk-conv-flash 650ms ease-in both;
  }

  .awk-conv-text {
    position: relative;
    z-index: 2;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
    max-width: min(92vw, 540px);
    padding: 14px 26px 13px;
    border-radius: 16px;
    border: 1px solid rgb(255 214 130 / 60%);
    background: rgb(12 8 2 / 70%);
    box-shadow: 0 0 46px rgb(255 186 70 / 38%), 0 0 0 1px rgb(255 255 255 / 6%) inset;
    color: #ffe9b0;
    text-align: center;
    animation: awk-conv-text 650ms ease both;
  }

  .awk-conv-text small {
    font: 700 0.58rem/1.4 var(--mono);
    letter-spacing: 0.22em;
    text-transform: uppercase;
    color: #ffcb5c;
  }

  .awk-conv-text b {
    font: 600 clamp(1.15rem, 2.6vw, 1.6rem) / 1.2 var(--story);
    letter-spacing: 0.06em;
    color: #fff4d6;
    text-shadow: 0 0 22px rgb(255 190 80 / 70%);
  }

  .awk-conv-text span {
    max-width: 100%;
    font: 600 0.68rem/1.4 var(--mono);
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: #ffd98a;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* ── keyframes ───────────────────────────────────────────────────────────── */
  @keyframes awk-shell-in {
    from {
      opacity: 0;
      transform: translateY(18px) scale(0.955);
      filter: blur(10px);
    }
  }

  @keyframes awk-card-in {
    from {
      opacity: 0;
      transform: translateY(16px) scale(0.965);
      filter: blur(7px);
    }
  }

  @keyframes awk-detail-in {
    from {
      opacity: 0;
      transform: translateY(8px);
    }
  }

  @keyframes awk-done-in {
    from {
      opacity: 0;
      transform: translateY(14px) scale(0.97);
    }
  }

  @keyframes awk-prism {
    from {
      background-position: 0 0;
    }
    to {
      background-position: 200% 0;
    }
  }

  @keyframes awk-spin {
    to {
      transform: rotate(360deg);
    }
  }

  @keyframes awk-blink {
    0%,
    100% {
      opacity: 1;
    }
    50% {
      opacity: 0.35;
    }
  }

  @keyframes awk-breathe {
    from {
      transform: scale(0.94);
      opacity: 0.7;
    }
    to {
      transform: scale(1.06);
      opacity: 1;
    }
  }

  @keyframes awk-aurora {
    from {
      transform: scale(1) translateY(0);
      opacity: 0.85;
    }
    to {
      transform: scale(1.08) translateY(-1.5%);
      opacity: 1;
    }
  }

  @keyframes awk-grid-drift {
    from {
      background-position: 0 0, 0 0;
    }
    to {
      background-position: 54px 0, 0 54px;
    }
  }

  @keyframes awk-scan-sweep {
    from {
      transform: translateY(-30vh);
    }
    to {
      transform: translateY(110vh);
    }
  }

  @keyframes awk-sheen {
    0% {
      transform: translateX(-130%);
    }
    55%,
    100% {
      transform: translateX(130%);
    }
  }

  @keyframes awk-badge-pulse {
    from {
      box-shadow: 0 0 10px var(--a-gold-glow), 0 1px 0 rgb(255 255 255 / 45%) inset;
    }
    to {
      box-shadow: 0 0 24px var(--a-gold-glow), 0 0 8px rgb(255 220 140 / 55%), 0 1px 0 rgb(255 255 255 / 45%) inset;
    }
  }

  @keyframes awk-detail-scan {
    from {
      top: -45%;
    }
    to {
      top: 105%;
    }
  }

  @keyframes awk-conv-root {
    0%,
    86% {
      opacity: 1;
    }
    100% {
      opacity: 0;
    }
  }

  @keyframes awk-conv-veil {
    0% {
      opacity: 0;
    }
    30% {
      opacity: 0.85;
    }
    70% {
      opacity: 1;
    }
    100% {
      opacity: 0.6;
    }
  }

  @keyframes awk-conv-rays {
    0% {
      transform: rotate(0deg) scale(1.7);
      opacity: 0;
    }
    20% {
      opacity: 1;
    }
    70% {
      opacity: 0.9;
    }
    100% {
      transform: rotate(42deg) scale(0.08);
      opacity: 0;
    }
  }

  @keyframes awk-conv-ring {
    0% {
      transform: scale(2.3) rotate(0deg);
      opacity: 0;
      border-width: 1px;
    }
    20% {
      opacity: 1;
    }
    70% {
      opacity: 1;
      border-width: 4px;
    }
    100% {
      transform: scale(0.03) rotate(160deg);
      opacity: 0;
      border-width: 2px;
    }
  }

  @keyframes awk-conv-core {
    0% {
      transform: scale(0.02);
      opacity: 0;
    }
    40% {
      opacity: 0.9;
    }
    74% {
      transform: scale(1.05);
      opacity: 1;
    }
    100% {
      transform: scale(0.25);
      opacity: 0;
    }
  }

  @keyframes awk-conv-flash {
    0%,
    34% {
      opacity: 0;
      transform: scale(0.35);
    }
    68% {
      opacity: 0.96;
      transform: scale(1);
    }
    100% {
      opacity: 0;
      transform: scale(1.45);
    }
  }

  @keyframes awk-conv-text {
    0% {
      opacity: 0;
      transform: translateY(10px) scale(0.94);
    }
    14% {
      opacity: 1;
      transform: none;
    }
    78% {
      opacity: 1;
      transform: none;
    }
    100% {
      opacity: 0;
      transform: scale(1.04);
    }
  }

  /* ── responsive ──────────────────────────────────────────────────────────── */
  @media (max-width: 860px) {
    .awk-detail {
      grid-template-columns: minmax(0, 1fr);
      gap: 12px;
    }
  }

  @media (max-width: 720px) {
    .awk-shell {
      border-radius: 14px;
    }

    .awk-corner {
      width: 18px;
      height: 18px;
    }

    .awk-corner.tl,
    .awk-corner.tr {
      border-top-left-radius: 14px;
      border-top-right-radius: 14px;
    }

    .awk-corner.bl,
    .awk-corner.br {
      border-bottom-left-radius: 14px;
      border-bottom-right-radius: 14px;
    }

    .awk-console {
      --awk-pad-x: 12px;
      --awk-pad-t: 14px;
      --awk-pad-b: 12px;
      gap: 10px;
    }

    .awk-head {
      gap: 10px;
    }

    .awk-sigil {
      width: 44px;
      height: 44px;
    }

    .awk-sigil b {
      font-size: 0.85rem;
    }

    .awk-sub {
      font-size: 0.8rem;
    }

    .awk-brief {
      flex-direction: column;
      align-items: flex-start;
      gap: 8px;
    }

    .awk-meter {
      flex-direction: row;
      align-items: center;
      gap: 8px;
    }

    .awk-meter small {
      display: none;
    }

    .awk-cards {
      scroll-snap-type: x mandatory;
    }

    .awk-card {
      flex: 0 0 74%;
      min-width: 0;
    }

    .awk-card:hover:not(:disabled),
    .awk-card.unique:hover:not(:disabled) {
      transform: none;
    }

    .awk-card.sel,
    .awk-card.unique.sel,
    .awk-card.unique.sel:hover:not(:disabled) {
      transform: none;
    }

    .awk-foot-row {
      flex-direction: column;
      align-items: stretch;
    }

    .awk-note {
      flex: 0 0 auto;
    }

    .awk-actions {
      margin-left: 0;
    }

    .awk-actions .awk-btn {
      flex: 1 1 auto;
    }
  }

  @media (max-width: 440px) {
    .awk-ctx {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }

    .awk-freq {
      grid-template-columns: minmax(0, 5.2rem) minmax(0, 1fr) auto;
    }

    .awk-card {
      flex-basis: 82%;
    }
  }

  @media (hover: none), (max-width: 640px) {
    .awk-hints {
      display: none;
    }
  }

  /* ── reduce motion ───────────────────────────────────────────────────────── */
  @media (prefers-reduced-motion: reduce) {
    .awk-backdrop *,
    .awk-backdrop *::before,
    .awk-backdrop *::after {
      animation: none !important;
      transition: none !important;
    }

    .awk-convergence {
      display: none !important;
    }
  }
</style>
