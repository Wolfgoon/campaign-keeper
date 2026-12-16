import { describe, expect, it } from "vitest";
import { classifyRenderer, Governor, pickTier, probe, TIERS } from "./quality";
import type { QualityTier } from "./types";

function run(g: Governor, ms: number, seconds: number, log?: QualityTier[]) {
  for (let t = 0; t < seconds; t += ms / 1000) {
    g.push(ms / 1000);
    if (log && log[log.length - 1] !== g.tier) log.push(g.tier);
  }
}

describe("classifyRenderer / pickTier", () => {
  it("knows weak and software GPUs", () => {
    expect(classifyRenderer("Mali-400 MP")).toBe("weak");
    expect(classifyRenderer("Mali-T628")).toBe("weak");
    expect(classifyRenderer("Adreno (TM) 330")).toBe("weak");
    expect(classifyRenderer("Adreno (TM) 506")).toBe("weak");
    expect(classifyRenderer("PowerVR SGX 544MP")).toBe("weak");
    expect(classifyRenderer("Intel(R) HD Graphics 4000")).toBe("weak");
    expect(classifyRenderer("Intel(R) HD Graphics 520")).toBe("weak");
    expect(classifyRenderer("Google SwiftShader")).toBe("software");
    expect(classifyRenderer("llvmpipe (LLVM 15.0.7, 256 bits)")).toBe("software");
    expect(classifyRenderer("Apple M2")).toBe("strong");
    expect(classifyRenderer("ANGLE (NVIDIA, NVIDIA GeForce RTX 3070 Direct3D11)")).toBe("strong");
    expect(classifyRenderer("Adreno (TM) 740")).toBe("strong");
    expect(classifyRenderer("Intel(R) UHD Graphics 620")).toBe("mid");
    expect(classifyRenderer("")).toBe("unknown");
  });

  it("picks sensible starting tiers", () => {
    const base = { webgl: 2 as const, cores: 8, memory: 8, pixels: 2560 * 1600 * 4, mobile: false };
    expect(pickTier({ ...base, webgl: 0, renderer: "" })).toBe("potato");
    expect(pickTier({ ...base, renderer: "Google SwiftShader" })).toBe("potato");
    expect(pickTier({ ...base, renderer: "Apple M1" })).toBe("high");
    expect(pickTier({ ...base, renderer: "ANGLE (NVIDIA GeForce RTX 4080)" })).toBe("ultra");
    expect(pickTier({ ...base, renderer: "Mali-T720", mobile: true, cores: 4, memory: 2 })).toBe("potato");
    expect(pickTier({ ...base, renderer: "Adreno (TM) 618", mobile: true, cores: 8, memory: 4 })).toBe("medium");
    expect(pickTier({ ...base, renderer: "Adreno (TM) 640", mobile: true, cores: 4, memory: 3 })).toBe("low");
    expect(pickTier({ ...base, webgl: 1, renderer: "Adreno (TM) 640" })).toBe("low");
  });

  it("probe never throws without a DOM", () => {
    expect(() => probe()).not.toThrow();
  });
});

describe("Governor", () => {
  it("holds tier and full scale at a steady 60 fps", () => {
    const g = new Governor("high", { maxTier: "high" });
    run(g, 16.7, 30);
    expect(g.tier).toBe("high");
    expect(g.scale).toBeCloseTo(TIERS.high.scaleMax);
  });

  it("lowers scale first, then the tier, when frames are slow", () => {
    const g = new Governor("high");
    run(g, 26, 1);
    expect(g.tier).toBe("high");
    expect(g.scale).toBeLessThan(TIERS.high.scaleMax);
    run(g, 26, 10);
    expect(["medium", "low", "potato"]).toContain(g.tier);
  });

  it("does not react to a single hitch", () => {
    const g = new Governor("medium");
    run(g, 16.7, 3);
    g.push(0.5);
    g.push(0.1);
    run(g, 16.7, 3);
    expect(g.tier).toBe("medium");
    expect(g.scale).toBeCloseTo(TIERS.medium.scaleMax, 2);
  });

  it("steps up after sustained headroom, but not past maxTier", () => {
    const g = new Governor("low", { maxTier: "medium" });
    run(g, 8.3, 5);
    expect(g.tier).toBe("low");
    run(g, 8.3, 10);
    expect(g.tier).toBe("medium");
    run(g, 8.3, 30);
    expect(g.tier).toBe("medium");
  });

  it("never flaps between two tiers", () => {
    // A device fine on medium, too slow on high: it should try high at most a couple of times.
    const g = new Governor("medium", { maxTier: "high" });
    const log: QualityTier[] = ["medium"];
    for (let t = 0; t < 600; t += 0.0167) g.push(g.tier === "high" ? 0.03 : 0.0167), log[log.length - 1] !== g.tier && log.push(g.tier);
    const ups = log.filter((t, i) => i > 0 && t === "high").length;
    expect(ups).toBeLessThanOrEqual(3);
    expect(g.tier).toBe("medium");
  });

  it("potato aims for 30 fps and stays there", () => {
    const g = new Governor("potato");
    run(g, 33, 20);
    expect(g.tier).toBe("potato");
    expect(g.scale).toBeGreaterThanOrEqual(TIERS.potato.scaleMin);
    run(g, 80, 20);
    expect(g.tier).toBe("potato");
    expect(g.scale).toBeCloseTo(TIERS.potato.scaleMin);
  });

  it("reset jumps to a tier", () => {
    const g = new Governor("high");
    g.reset("low");
    expect(g.tier).toBe("low");
    expect(g.scale).toBe(TIERS.low.scaleMax);
  });
});
