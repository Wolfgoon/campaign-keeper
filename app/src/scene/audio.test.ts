import { afterEach, describe, expect, it, vi } from "vitest";
import { music } from "../lib/music.svelte";
import { actSound, ambience, effectSound, SceneAudio, soundCaption, spatial } from "./audio";
import { createDirector } from "./director";
import { compileWorld } from "./world";
import type { SceneEngine } from "./types";

const camera = { x: 3, z: 5, yaw: 0 };
const left = { x: 2, z: 5 };

describe("camera-relative sound", () => {
  it("uses the scene's positive-left yaw and camera origin", () => {
    expect(spatial(camera, left)).toEqual({ pan: -1, gain: 1, direction: "left" });
    expect(spatial(camera, { x: 4, z: 5 })).toMatchObject({ pan: 1, direction: "right" });
    const west = { ...camera, yaw: Math.PI / 2 };
    expect(spatial(west, left).direction).toBe("ahead");
    expect(spatial(west, { x: 3, z: 4 }).pan).toBeCloseTo(1);
    expect(spatial(west, { x: 4, z: 5 }).direction).toBe("behind");
    expect(spatial(camera, { x: 4, z: 4 }).pan).toBeCloseTo(Math.SQRT1_2);
  });

  it("softens rear and distant sounds and centres a coincident source", () => {
    const front = spatial(camera, { x: 3, z: 1 });
    const rear = spatial(camera, { x: 3, z: 9 });
    expect(rear.direction).toBe("behind");
    expect(rear.gain).toBeLessThan(front.gain);
    expect(front.gain).toBeLessThan(1);
    expect(spatial(camera, { x: 3, z: -55 }).gain).toBeLessThan(front.gain);
    expect(spatial(camera, camera)).toEqual({ pan: 0, gain: 1, direction: "nearby" });
  });

  it("describes the direction in words as well as arrows", () => {
    expect(soundCaption(actSound.attack, "left")).toBe("← Clatter (left)");
    expect(soundCaption(actSound.move, "ahead")).toBe("↑ Footsteps ahead");
    expect(soundCaption(effectSound.explosion, "behind")).toBe("↓ Explosion behind");
    expect(soundCaption(effectSound.portal, "right")).toBe("→ Portal (right)");
    expect(soundCaption(actSound.open, "nearby")).toBe("• Creak nearby");
  });

  it("maps related actions and effects consistently", () => {
    expect(actSound).toMatchObject({ sneak: "steps", flee: "steps", talk: "cue", shout: "cue", hurt: "impact",
      cast: "magic", defend: "steel", summon: "portal", explode: "blast" });
    expect(effectSound).toMatchObject({ sparks: "spark", magic: "magic", heal: "magic", quake: "blast",
      fire: "fire", splash: "splash", blood: "impact" });
    expect(ambience("storm", "tense")).toBe("rain");
    expect(ambience("embers", "neutral")).toBe("fire");
    expect(ambience("clear", "eerie")).toBe("wind");
    expect(ambience("clear", "calm")).toBeNull();
  });
});

function param() {
  return { value: 1, setValueAtTime: vi.fn(), setTargetAtTime: vi.fn(), cancelScheduledValues: vi.fn(),
    linearRampToValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() };
}
function node() {
  return { connect: (other: unknown) => other, disconnect: vi.fn(), gain: param(), frequency: param(),
    pan: param(), start: vi.fn(), stop: vi.fn() };
}
class FakeContext {
  currentTime = 2;
  sampleRate = 100;
  state = "running";
  destination = node();
  createGain = vi.fn(node);
  createBufferSource = vi.fn(node);
  createOscillator = vi.fn(node);
  createStereoPanner = vi.fn(node);
  createBiquadFilter = node;
  createDynamicsCompressor = node;
  createConvolver = node;
  createBuffer = () => ({ getChannelData: () => new Float32Array(100) });
  close = vi.fn(async () => {});
  resume = vi.fn(async () => {});
}
function mockAudio() {
  const ctx = new FakeContext();
  vi.stubGlobal("AudioContext", class { constructor() { return ctx; } });
  return ctx;
}
afterEach(() => vi.unstubAllGlobals());

describe("playback and ducking", () => {
  it("still captions with no audio API or user gesture", () => {
    vi.stubGlobal("AudioContext", undefined);
    const caption = vi.fn(), duck = vi.fn();
    const audio = new SceneAudio(caption, duck);
    audio.setVolume(1);
    audio.unlock();
    audio.play("steel", left, camera);
    expect(caption).toHaveBeenCalledWith("← Clatter (left)");
    expect(duck).not.toHaveBeenCalled();
    audio.dispose();
  });

  it("pans and ducks only audible cues, replaces beds and closes the context", () => {
    const ctx = mockAudio();
    const caption = vi.fn(), duck = vi.fn();
    const audio = new SceneAudio(caption, duck);
    audio.setVolume(.5);
    audio.setAmbience("rain", "calm");
    audio.unlock();
    audio.setAmbience("rain", "calm");
    expect(ctx.createBufferSource).toHaveBeenCalledTimes(1);
    audio.setAmbience("wind", "calm");
    expect(ctx.createBufferSource.mock.results[0].value.stop).toHaveBeenCalled();
    audio.play("blast", left, camera);
    expect(ctx.createStereoPanner.mock.results[0].value.pan.value).toBe(-1);
    expect(duck).toHaveBeenCalledWith(.52, 1200);
    audio.setVolume(0);
    audio.play("door", left, camera);
    expect(caption).toHaveBeenCalledTimes(2);
    expect(duck).toHaveBeenCalledTimes(1);
    expect(ctx.createStereoPanner).toHaveBeenCalledTimes(1);
    audio.dispose();
    expect(ctx.close).toHaveBeenCalledOnce();
  });

  it("limits stereo movement and skips ambience in reduced mode", () => {
    const ctx = mockAudio();
    const audio = new SceneAudio(vi.fn(), vi.fn(), true);
    audio.setVolume(1);
    audio.unlock();
    audio.setAmbience("rain", "neutral");
    audio.play("cue", left, camera);
    expect(ctx.createBufferSource).not.toHaveBeenCalled();
    expect(ctx.createStereoPanner.mock.results[0].value.pan.value).toBeCloseTo(-.45);
    expect(ctx.createGain.mock.results[0].value.gain.value).toBeLessThan(1);
    audio.dispose();
  });

  it("holds overlapping dips, clamps depth and restores unity independently of mute", () => {
    const ctx = mockAudio();
    const player = new (music.constructor as new () => typeof music)();
    player.duck(.4, 500);
    expect(ctx.createGain).not.toHaveBeenCalled();
    player.ambience({ sounds: "rain" });
    const gain = ctx.createGain.mock.results[1].value.gain;
    player.duck(.4, 500);
    expect(gain.setTargetAtTime).toHaveBeenCalledWith(.6, 2, .015);
    ctx.currentTime = 2.2;
    player.duck(.2, 100);
    expect(gain.setTargetAtTime).toHaveBeenCalledWith(.6, 2.2, .015);
    expect(gain.setTargetAtTime).toHaveBeenLastCalledWith(1, 2.5, .14);
    player.setVolume(.3, true);
    player.duck(2, 800);
    expect(gain.setTargetAtTime).toHaveBeenCalledWith(0, 2.2, .015);
    expect(gain.setTargetAtTime).toHaveBeenLastCalledWith(1, 3, .14);
    expect(player.master!.gain.value).toBe(0);
    ctx.currentTime = 4;
    player.duck(.1, 200);
    expect(gain.setTargetAtTime).toHaveBeenCalledWith(.9, 4, .015);
  });
});

it("directs acts and implied effects once even on long frames and uses free-look pose for loose effects", () => {
  const world = compileWorld({ size: 8, name: "Field", now: "", rows: Array(8).fill("gggggggg"),
    terrain: { g: "grass" }, tokens: { Ada: { kind: "hero", x: 4, y: 4 } }, labels: {}, notes: [], art: {}, weather: "rain" });
  const audio = { play: vi.fn(), setAmbience: vi.fn() };
  const director = createDirector({ audio });
  const engine = { animate: vi.fn(), effect: vi.fn(), tokenPos: () => world.tokens[0] } as unknown as SceneEngine;
  const pose = { ...world.spawn };
  director.onUpdate(null, world, [{ who: "Ada", verb: "talk" }, { who: "Ada", verb: "explode" }]);
  director.update(pose, 100, engine, 0);
  expect(audio.setAmbience).toHaveBeenCalledWith("rain", world.mood.id);
  expect(audio.play.mock.calls.map(([sound]) => sound)).toEqual(["cue", "blast"]);
  const fx = { kind: "portal" as const, x: 3, y: 0, z: 2 };
  director.onUpdate(world, { ...world, fx: [fx] }, []);
  pose.yaw = 1.2;
  director.update(pose, .01, engine, 0);
  director.update(pose, .01, engine, 0);
  expect(audio.play).toHaveBeenLastCalledWith("portal", fx, pose);
  expect(audio.play).toHaveBeenCalledTimes(3);
});
