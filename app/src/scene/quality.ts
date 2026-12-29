// How hard the Scene view may push this device: a quick probe picks the starting tier, and the
// Governor watches frame times to move the render scale continuously (dynamic resolution) and step
// whole tiers when scale alone can't hold the frame rate. The decision logic is pure and tested.

import type { QualityTier } from "./types";

export interface TierSpec {
  /** Cap on the device pixel ratio for this tier. */
  maxDpr: number;
  /** Range of the render scale (fraction of the capped dpr) the governor moves within. */
  scaleMin: number;
  scaleMax: number;
  shadows: "soft" | "basic" | "blob" | "none";
  /** Tiles of view before fog closes in (Infinity = whole map). */
  drawDistance: number;
  particles: number;
  antialias: boolean;
  /** Frame time the governor aims for, ms. */
  targetMs: number;
}

export const TIERS: Record<QualityTier, TierSpec> = {
  ultra: { maxDpr: 3, scaleMin: 0.85, scaleMax: 1, shadows: "soft", drawDistance: Infinity, particles: 4000, antialias: true, targetMs: 1000 / 60 },
  high: { maxDpr: 2, scaleMin: 0.7, scaleMax: 1, shadows: "basic", drawDistance: Infinity, particles: 2000, antialias: true, targetMs: 1000 / 60 },
  medium: { maxDpr: 2, scaleMin: 0.5, scaleMax: 0.75, shadows: "blob", drawDistance: 40, particles: 800, antialias: false, targetMs: 1000 / 60 },
  low: { maxDpr: 1.5, scaleMin: 0.4, scaleMax: 0.5, shadows: "blob", drawDistance: 28, particles: 300, antialias: false, targetMs: 1000 / 60 },
  potato: { maxDpr: 1, scaleMin: 0.25, scaleMax: 0.35, shadows: "none", drawDistance: 20, particles: 0, antialias: false, targetMs: 1000 / 30 },
};

/** Weakest first. */
export const TIER_ORDER: QualityTier[] = ["potato", "low", "medium", "high", "ultra"];
export const tierIndex = (t: QualityTier) => TIER_ORDER.indexOf(t);

export interface ProbeInfo {
  /** 0 = no WebGL, 1 = WebGL1 only, 2 = WebGL2. */
  webgl: 0 | 1 | 2;
  renderer: string;
  cores: number;
  /** GB, 0 when unknown. */
  memory: number;
  /** Physical pixels of the screen (width × height × dpr²). */
  pixels: number;
  mobile: boolean;
}

/** How capable a GPU looks from its renderer string. */
export function classifyRenderer(r: string): "software" | "weak" | "mid" | "strong" | "unknown" {
  const s = r.toLowerCase();
  if (!s) return "unknown";
  if (/swiftshader|llvmpipe|softpipe|software|microsoft basic render/.test(s)) return "software";
  if (/mali-?4\d\d|mali-?t6\d\d|mali-?t7\d\d|adreno[^0-9]*[345]\d\d|powervr sgx|sgx ?5\d\d|videocore|tegra [234]|vivante|gc\d{3,4}/.test(s)) return "weak";
  // Intel HD 2000-6000 (Sandy Bridge..Broadwell) and HD 4xx/5xx (before Kaby Lake).
  const hd = s.match(/intel.*hd graphics (\d{3,4})\b/);
  if (hd && (hd[1].length === 4 || Number(hd[1]) < 600)) return "weak";
  if (/intel.*hd graphics(?! \d)/.test(s) && !/uhd|iris|xe/.test(s)) return "weak";
  if (/apple (m\d|gpu)|geforce|nvidia|radeon(?! r[2-5] )|rtx|gtx|quadro|arc a\d|iris xe|adreno[^0-9]*[78]\d\d|mali-?g[7-9]\d|mali-?g[67]\d\d|immortalis/.test(s)) return "strong";
  return "mid";
}

/** Pure: the starting tier for a device. */
export function pickTier(p: ProbeInfo): QualityTier {
  if (p.webgl === 0) return "potato";
  const cls = classifyRenderer(p.renderer);
  if (cls === "software") return "potato";
  if (p.webgl === 1) return cls === "weak" ? "potato" : "low";
  if (cls === "weak") return p.memory && p.memory <= 2 ? "potato" : "low";
  const lowEnd = (p.cores && p.cores <= 4) || (p.memory && p.memory <= 3);
  if (p.mobile) {
    if (lowEnd) return "low";
    return cls === "strong" && p.memory >= 6 ? "high" : "medium";
  }
  if (lowEnd) return "medium";
  if (cls === "strong") {
    // Huge screens cost a lot of pixels; discrete-class GPUs on desktops with plenty of cores go ultra.
    const discrete = /geforce|nvidia|radeon|rtx|gtx|arc a\d/.test(p.renderer.toLowerCase()) && !/apple/.test(p.renderer.toLowerCase());
    if (discrete && p.cores >= 8) return "ultra";
    return "high";
  }
  if (cls === "unknown") return p.pixels > 6e6 ? "medium" : "high";
  return "medium";
}

let cached: (ProbeInfo & { tier: QualityTier }) | null = null;

/** Look at the device once (cached). Safe anywhere: no WebGL / no DOM gives "potato". */
export function probe(): ProbeInfo & { tier: QualityTier } {
  if (cached) return cached;
  const info: ProbeInfo = { webgl: 0, renderer: "", cores: 0, memory: 0, pixels: 0, mobile: false };
  try {
    const nav: any = typeof navigator !== "undefined" ? navigator : {};
    info.cores = Number(nav.hardwareConcurrency) || 0;
    info.memory = Number(nav.deviceMemory) || 0;
    info.mobile = /android|iphone|ipad|ipod|mobile/i.test(nav.userAgent ?? "") || (nav.maxTouchPoints > 1 && /macintosh/i.test(nav.userAgent ?? "") && typeof screen !== "undefined" && screen.width < 1400);
    if (typeof window !== "undefined" && typeof screen !== "undefined") {
      const dpr = window.devicePixelRatio || 1;
      info.pixels = screen.width * screen.height * dpr * dpr;
    }
    if (typeof document !== "undefined") {
      const cv = document.createElement("canvas");
      let gl: WebGLRenderingContext | WebGL2RenderingContext | null = cv.getContext("webgl2", { failIfMajorPerformanceCaveat: false });
      if (gl) info.webgl = 2;
      else {
        gl = (cv.getContext("webgl") || cv.getContext("experimental-webgl")) as WebGLRenderingContext | null;
        if (gl) info.webgl = 1;
      }
      if (gl) {
        const ext = gl.getExtension("WEBGL_debug_renderer_info");
        info.renderer = String((ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) || gl.getParameter(gl.RENDERER) || "");
        gl.getExtension("WEBGL_lose_context")?.loseContext();
      }
    }
  } catch {
    /* keep what we have */
  }
  cached = { ...info, tier: pickTier(info) };
  return cached;
}

export interface GovernorOptions {
  /** Highest tier auto may climb to (default: one above the start). */
  maxTier?: QualityTier;
  minTier?: QualityTier;
  /** Seconds of misses before stepping down. */
  downAfter?: number;
  /** Seconds of headroom at full scale before stepping up. */
  upAfter?: number;
}

/**
 * Feeds on frame times. `scale` moves smoothly inside the tier's range; `tier` steps down after ~2 s
 * of missed frames with the scale already at its floor, and up after ~8 s of comfortable frames at
 * full scale. A tier we fell out of is locked for a while (longer each time), so it never flaps.
 */
export class Governor {
  tier: QualityTier;
  scale: number;
  /** Smoothed frame time, ms. */
  ema = 0;
  private maxTier: number;
  private minTier: number;
  private downAfter: number;
  private upAfter: number;
  private missFor = 0;
  private okFor = 0;
  private settle = 0;
  private frames = 0;
  /** tier index -> seconds that tier stays locked. */
  private lock = new Map<number, number>();
  /** tier index -> how many times we fell out of it. */
  private falls = new Map<number, number>();

  constructor(start: QualityTier, opts: GovernorOptions = {}) {
    this.tier = start;
    this.scale = TIERS[start].scaleMax;
    this.maxTier = tierIndex(opts.maxTier ?? TIER_ORDER[Math.min(TIER_ORDER.length - 1, tierIndex(start) + 1)]);
    this.minTier = tierIndex(opts.minTier ?? "potato");
    this.downAfter = opts.downAfter ?? 2;
    this.upAfter = opts.upAfter ?? 8;
  }

  /** Jump to a tier (e.g. the user picked one) and start fresh there. */
  reset(tier: QualityTier) {
    this.tier = tier;
    this.scale = TIERS[tier].scaleMax;
    this.missFor = this.okFor = 0;
    this.settle = 1;
    this.frames = 0;
  }

  /** One frame took `dt` seconds. Returns true if tier or scale changed. */
  push(dt: number): boolean {
    if (!(dt > 0)) return false;
    for (const [k, left] of this.lock) {
      if (left - dt <= 0) this.lock.delete(k);
      else this.lock.set(k, left - dt);
    }
    // A hitch (tab switch, GC, shader compile) isn't the device's steady pace.
    if (dt > 0.25) return false;
    const ms = dt * 1000;
    this.frames++;
    this.ema = this.frames === 1 ? ms : this.ema + (ms - this.ema) * 0.08;
    if (this.settle > 0) { this.settle -= dt; return false; }
    if (this.frames < 20) return false;

    const spec = TIERS[this.tier];
    const target = spec.targetMs;
    const ratio = this.ema / target;
    const before = this.scale;
    const t = tierIndex(this.tier);

    if (ratio > 1.15) {
      // Too slow: shed pixels in proportion to how far off we are.
      this.scale = Math.max(spec.scaleMin, this.scale * (1 - Math.min(0.6, (ratio - 1) * 0.6) * dt * 2));
      this.missFor += dt;
      this.okFor = 0;
    } else if (ratio < 1.06) {
      // Holding the target (a vsynced display reads exactly the target): win pixels back slowly.
      this.scale = Math.min(spec.scaleMax, this.scale + 0.06 * dt);
      this.missFor = Math.max(0, this.missFor - dt * 0.5);
      if (this.scale >= spec.scaleMax - 1e-6 && ratio < 1.03) this.okFor += dt;
      else this.okFor = Math.max(0, this.okFor - dt);
    } else {
      // Dead band: hold steady.
      this.missFor = Math.max(0, this.missFor - dt * 0.25);
      this.okFor = Math.max(0, this.okFor - dt);
    }

    if (this.missFor >= this.downAfter && this.scale <= spec.scaleMin + 1e-6 && t > this.minTier) {
      const falls = (this.falls.get(t) ?? 0) + 1;
      this.falls.set(t, falls);
      // 30 s the first time, 2 min the second, then never again this session.
      this.lock.set(t, falls === 1 ? 30 : falls === 2 ? 120 : Infinity);
      this.step(t - 1, true);
      return true;
    }
    if (this.okFor >= this.upAfter && t < this.maxTier && !this.lock.has(t + 1)) {
      this.step(t + 1, false);
      return true;
    }
    return Math.abs(this.scale - before) > 1e-9;
  }

  private step(to: number, down: boolean) {
    const next = TIER_ORDER[to];
    this.tier = next;
    // Arrive at the edge nearest where we were, so the picture doesn't jump.
    this.scale = down ? TIERS[next].scaleMax : TIERS[next].scaleMin;
    this.missFor = this.okFor = 0;
    this.settle = 1.5;
    this.frames = 0;
  }
}
