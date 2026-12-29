import { noiseBuffer } from "../lib/music.svelte";
import type { ActFamily, CameraPose, FxKind, MoodId, Weather } from "./types";

const labels = {
  steps: "Footsteps", steel: "Clatter", impact: "Impact", blast: "Explosion", magic: "Magic",
  spark: "Sparks", portal: "Portal", door: "Creak", cue: "Voice", fire: "Fire", splash: "Splash", rush: "Whoosh",
};
type Sound = keyof typeof labels;
type Bed = "rain" | "wind" | "fire";
type Point = { x: number; z: number };
type Listener = Pick<CameraPose, "x" | "z" | "yaw">;
type Direction = "left" | "right" | "ahead" | "behind" | "nearby";

export const actSound: Record<ActFamily, Sound> = {
  talk: "cue", shout: "cue", attack: "steel", shoot: "impact", throw: "rush", cast: "magic",
  heal: "magic", defend: "steel", hurt: "impact", fall: "impact", die: "impact", rise: "steps",
  flee: "steps", move: "steps", sneak: "steps", use: "steel", open: "door", give: "steel",
  emote: "rush", celebrate: "cue", grieve: "cue", bow: "rush", summon: "portal", vanish: "portal",
  appear: "portal", transform: "magic", explode: "blast", sleep: "rush", eat: "rush",
};
export const effectSound: Record<FxKind, Sound> = {
  explosion: "blast", fire: "fire", smoke: "rush", magic: "magic", lightning: "blast", portal: "portal",
  heal: "magic", blood: "impact", sparks: "spark", splash: "splash", quake: "blast", flash: "spark",
  darkness: "rush", light: "magic", ice: "spark", poison: "rush",
};

export function spatial(camera: Listener, source: Point) {
  const dx = source.x - camera.x, dz = source.z - camera.z;
  const distance = Math.hypot(dx, dz);
  const c = Math.cos(camera.yaw), s = Math.sin(camera.yaw);
  const right = dx * c - dz * s, forward = -dx * s - dz * c;
  const direction: Direction = distance < 0.25 ? "nearby"
    : Math.abs(right) > Math.abs(forward) ? right < 0 ? "left" : "right"
    : forward < 0 ? "behind" : "ahead";
  const pan = direction === "nearby" ? 0 : Math.max(-1, Math.min(1, right / distance));
  const gain = (direction === "behind" ? 0.75 : 1) / (1 + Math.max(0, distance - 1) * 0.16);
  return { direction, pan, gain };
}

export function soundCaption(sound: Sound, direction: Direction) {
  const arrow = { left: "←", right: "→", ahead: "↑", behind: "↓", nearby: "•" }[direction];
  const suffix = direction === "left" || direction === "right" ? `(${direction})` : direction;
  return `${arrow} ${labels[sound]} ${suffix}`;
}

export function ambience(weather: Weather, mood: MoodId): Bed | null {
  if (weather === "rain" || weather === "storm") return "rain";
  if (weather === "embers" || weather === "ash") return "fire";
  if (["wind", "leaves", "snow", "blizzard", "sandstorm"].includes(weather) || mood === "eerie" || mood === "tense") return "wind";
  return null;
}

// Source, start/end frequency (band centre for noise), seconds, level, optional delay.
type Layer = [OscillatorType | "noise", number, number, number, number, number?];
const layers: Record<Sound, Layer[]> = {
  steps: [["noise", 400, 120, .14, .45], ["noise", 550, 140, .16, .4, .29]],
  steel: [["noise", 4200, 1200, .12, .32], ["sine", 1280, 1250, .36, .09], ["sine", 2870, 2800, .26, .055]],
  impact: [["triangle", 170, 45, .23, .26], ["noise", 1100, 150, .18, .42]],
  blast: [["noise", 2200, 90, 1.2, .68], ["sine", 140, 35, .86, .32]],
  magic: [["sine", 510, 1360, .48, .1], ["sine", 800, 1900, .44, .06, .09]],
  spark: [["noise", 6200, 2700, .16, .28], ["sine", 3100, 900, .09, .06]],
  portal: [["triangle", 90, 440, .85, .15], ["noise", 280, 2400, .95, .3]],
  door: [["sawtooth", 145, 280, .54, .055], ["triangle", 310, 220, .44, .07, .18]],
  cue: [["sine", 390, 500, .115, .065]],
  fire: [["noise", 520, 1700, .72, .35], ["noise", 3100, 900, .08, .2, .16]],
  splash: [["noise", 700, 4300, .5, .38], ["noise", 2600, 700, .32, .22, .12]],
  rush: [["noise", 1200, 320, .36, .24]],
};

export class SceneAudio {
  private ctx?: AudioContext;
  private output?: GainNode;
  private noise?: AudioBuffer;
  private volume = 0;
  private bed: Bed | null = null;
  private loop?: { source: AudioBufferSourceNode; gain: GainNode };

  constructor(private caption: (text: string) => void, private duck: (amount: number, ms: number) => void,
    private reduced = false) {}

  setVolume(volume: number) {
    this.volume = Math.max(0, Math.min(1, volume)) * (this.reduced ? .45 : 1);
    if (this.ctx && this.output) this.output.gain.setTargetAtTime(this.volume, this.ctx.currentTime, .02);
  }

  unlock() {
    if (!this.volume || typeof AudioContext === "undefined") return;
    try {
      if (!this.ctx) {
        const ctx = this.ctx = new AudioContext();
        this.output = ctx.createGain();
        this.output.gain.value = this.volume;
        this.output.connect(ctx.createDynamicsCompressor()).connect(ctx.destination);
        this.noise = noiseBuffer(ctx, 3);
        this.startBed();
      }
      if (this.ctx.state !== "running") void this.ctx.resume().catch(() => {});
    } catch {
      this.dispose();
    }
  }

  private filteredNoise(from: number, to: number, start: number, duration: number, out: AudioNode) {
    const ctx = this.ctx!;
    const source = ctx.createBufferSource();
    source.buffer = this.noise!;
    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.setValueAtTime(from, start);
    filter.frequency.exponentialRampToValueAtTime(to, start + duration);
    source.connect(filter).connect(out);
    return source;
  }

  setAmbience(weather: Weather, mood: MoodId) {
    const next = this.reduced ? null : ambience(weather, mood);
    if (this.bed === next) return;
    this.bed = next;
    if (this.loop && this.ctx) {
      const now = this.ctx.currentTime;
      this.loop.gain.gain.setTargetAtTime(0, now, .15);
      this.loop.source.stop(now + 1);
      this.loop = undefined;
    }
    this.startBed();
  }

  private startBed() {
    const ctx = this.ctx;
    if (!ctx || !this.bed) return;
    const gain = ctx.createGain();
    const frequency = { rain: 3300, wind: 340, fire: 1650 }[this.bed];
    const source = this.filteredNoise(frequency, frequency, ctx.currentTime, 1, gain);
    source.loop = true;
    gain.gain.value = 0;
    gain.gain.setTargetAtTime(this.bed === "wind" ? .14 : .045, ctx.currentTime, .45);
    gain.connect(this.output!);
    source.start();
    this.loop = { source, gain };
  }

  play(sound: Sound, source: Point, camera: Listener) {
    const { direction, pan, gain } = spatial(camera, source);
    this.caption(soundCaption(sound, direction));
    const ctx = this.ctx;
    if (!this.volume || !ctx || ctx.state !== "running") return;
    const panner = ctx.createStereoPanner?.();
    if (panner) {
      panner.pan.value = this.reduced ? pan * .45 : pan;
      panner.connect(this.output!);
    }
    let length = 0;
    for (const [type, from, to, duration, level, delay = 0] of layers[sound]) {
      const start = ctx.currentTime + delay;
      const envelope = ctx.createGain();
      envelope.gain.setValueAtTime(0, start);
      envelope.gain.linearRampToValueAtTime(level * gain, start + .006);
      envelope.gain.exponentialRampToValueAtTime(.0001, start + duration);
      envelope.connect(panner ?? this.output!);
      let node: AudioScheduledSourceNode;
      if (type === "noise") node = this.filteredNoise(from, to, start, duration, envelope);
      else {
        const tone = ctx.createOscillator();
        tone.type = type;
        tone.frequency.setValueAtTime(from, start);
        tone.frequency.exponentialRampToValueAtTime(to, start + duration);
        tone.connect(envelope);
        node = tone;
      }
      node.start(start);
      node.stop(start + duration);
      length = Math.max(length, delay + duration);
    }
    this.duck((sound === "blast" ? .52 : sound === "cue" ? .12 : .3) * gain * (this.reduced ? .45 : 1), length * 1000);
  }

  dispose() {
    this.output?.disconnect();
    if (this.ctx) void this.ctx.close().catch(() => {});
    this.ctx = this.output = this.noise = this.loop = undefined;
  }
}
