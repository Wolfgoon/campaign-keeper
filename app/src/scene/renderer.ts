// The three.js SceneEngine: the story's world, drawn from the party's eyes, in a handful of draw
// calls. Load it lazily (`await import("../scene/renderer")`) so the rest of the app never pays for
// three.js. createEngine returns null when there is no WebGL2 (three r163+ has no WebGL1), and the
// view then uses the Canvas2D fallback.
//
// What is drawn: one merged terrain mesh (atlas UVs per tile), one InstancedMesh per prop kind (and
// per style variant: a skyscraper, an igloo, a pagoda roof…), with world-space tiled textures so
// merged walls don't stretch; one water mesh with a cheap animated shader; a gradient sky dome; one
// Points cloud for weather and one for the style's ambient motes (fireflies, bubbles, embers…); rain
// streaks; two particle pools for effects (glowing sparks and smoke); one instanced billboard batch
// for every glowing prop; the tokens as camera-facing sprites with an instanced blob shadow and a
// name tag each. Glowing parts, flames, swirling portals, waving banners and swaying kelp are all done
// in the vertex/fragment shader of the one prop material, so they cost no extra draw calls.
//
// The colour grade (style × mood: tint, saturation, contrast) rides inside the tone-mapping function
// every material already runs (a patched CustomToneMapping), so it costs no extra pass on any tier.

import {
  AdditiveBlending,
  BackSide,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  ConeGeometry,
  CustomToneMapping,
  CylinderGeometry,
  DataTexture,
  DirectionalLight,
  DoubleSide,
  DynamicDrawUsage,
  Float32BufferAttribute,
  Fog,
  HemisphereLight,
  IcosahedronGeometry,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  InstancedMesh,
  LatheGeometry,
  LinearFilter,
  LinearMipmapLinearFilter,
  Material,
  MathUtils,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  NearestFilter,
  NormalBlending,
  Object3D,
  PCFShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  PointLight,
  Points,
  Quaternion,
  Raycaster,
  RedFormat,
  Scene,
  ShaderChunk,
  ShaderMaterial,
  SphereGeometry,
  Sprite,
  SpriteMaterial,
  SRGBColorSpace,
  Texture,
  TorusGeometry,
  UniformsLib,
  UniformsUtils,
  UnsignedByteType,
  Vector2,
  Vector3,
  Vector4,
  WebGLRenderer,
} from "three";
import type { Act, ActFamily, CameraPose, EngineStats, Figure, FxKind, Mood, Prop, PropKind, PropLight, QualityTier, SceneEngine, Style, TimeOfDay, TokenKind, TokenPlace, Walk, Weather, WorldModel } from "./types";
import { Atlas, figureKey, type UVRect } from "./atlas";
import { Governor, probe, TIERS, TIER_ORDER, tierIndex } from "./quality";
import { doorStyle, makeWalk, WATER_LEVEL } from "./world";
import { familyOf, figureFor, lightOf, moodFor, styleFor } from "./lexicon";
import { KIND_LOOK, variantAt } from "../lib/tiles";

// ---------------------------------------------------------------------------------------------
// The colour grade, inside tone mapping. Uniform values are stored as offsets from "no change" so a
// material that never got the uniforms (they read 0) is simply ungraded.

const GRADE_FN = `
uniform vec3 uGradeTint;
uniform vec2 uGradeSC;
vec3 CustomToneMapping( vec3 color ) {
  color = ACESFilmicToneMapping( color );
  float gl = dot( color, vec3( 0.2126, 0.7152, 0.0722 ) );
  color = mix( vec3( gl ), color, 1.0 + uGradeSC.x );
  // Contrast as an S-curve in a roughly perceptual space: black and white stay put, shadows keep detail.
  vec3 c = sqrt( saturate( color ) );
  c = mix( c, c * c * ( 3.0 - 2.0 * c ), uGradeSC.y * 1.5 );
  color = c * c;
  return saturate( color * ( 1.0 + uGradeTint ) );
}`;
if (!ShaderChunk.tonemapping_pars_fragment.includes("uGradeTint")) {
  ShaderChunk.tonemapping_pars_fragment = ShaderChunk.tonemapping_pars_fragment.replace("vec3 CustomToneMapping( vec3 color ) { return color; }", GRADE_FN);
}

// ---------------------------------------------------------------------------------------------
// Small helpers.

function rand01(n: number) {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

function hashString(s: string) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return h;
}

type RGB = [number, number, number];
/** One piece of a prop. tint: 1 = multiplied by the instance colour (the prop's tint), 0 = keeps its own colour; glow: emissive 0..1; move: animated by the material (flame, swirl, wave). */
interface Part { g: BufferGeometry; color: RGB; tint?: number; glow?: number; move?: number }

/** Concatenate parts into one non-indexed geometry with position, normal, uv, a per-part colour and aPart = (tint, glow, move). */
function mergeParts(parts: Part[]) {
  const pos: number[] = [], nor: number[] = [], uv: number[] = [], col: number[] = [], part: number[] = [];
  for (const { g, color, tint = 1, glow = 0, move = 0 } of parts) {
    const ng = g.index ? g.toNonIndexed() : g;
    const p = ng.getAttribute("position"), n = ng.getAttribute("normal"), t = ng.getAttribute("uv");
    for (let i = 0; i < p.count; i++) {
      pos.push(p.getX(i), p.getY(i), p.getZ(i));
      if (n) nor.push(n.getX(i), n.getY(i), n.getZ(i));
      else nor.push(0, 1, 0);
      if (t) uv.push(t.getX(i), t.getY(i));
      else uv.push(0, 0);
      col.push(color[0], color[1], color[2]);
      part.push(tint, glow, move);
    }
    if (ng !== g) ng.dispose();
    g.dispose();
  }
  const out = new BufferGeometry();
  out.setAttribute("position", new Float32BufferAttribute(pos, 3));
  out.setAttribute("normal", new Float32BufferAttribute(nor, 3));
  out.setAttribute("uv", new Float32BufferAttribute(uv, 2));
  out.setAttribute("color", new Float32BufferAttribute(col, 3));
  out.setAttribute("aPart", new Float32BufferAttribute(part, 3));
  return out;
}

const hex = (h: string): RGB => {
  const c = new Color(h);
  return [c.r, c.g, c.b];
};
const W: RGB = [1, 1, 1];

/** Move vertices that share a position by the same pseudo-random amount (keeps the mesh closed). */
function jitter(g: BufferGeometry, amount: number, seed: number) {
  const p = g.getAttribute("position");
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const k = Math.round(x * 1000) * 7 + Math.round(y * 1000) * 13 + Math.round(z * 1000) * 17 + seed;
    p.setXYZ(i, x + (rand01(k) - 0.5) * amount, y + (rand01(k + 1) - 0.5) * amount, z + (rand01(k + 2) - 0.5) * amount);
  }
  g.computeVertexNormals();
  return g;
}

/** A little builder for props made of low-poly parts. Every shape's `y` is its BASE (bottom), not its centre. */
class Parts {
  list: Part[] = [];
  add(g: BufferGeometry, col: string | RGB, o: { tint?: number; glow?: number; move?: number } = {}) {
    this.list.push({ g, color: typeof col === "string" ? hex(col) : col, tint: o.tint ?? (col === W ? 1 : 0), glow: o.glow, move: o.move });
    return g;
  }
  box(w: number, h: number, d: number, x: number, y: number, z: number, col: string | RGB, o?: { tint?: number; glow?: number; move?: number; rx?: number; ry?: number; rz?: number }) {
    const g = new BoxGeometry(w, h, d);
    if (o?.rx) g.rotateX(o.rx);
    if (o?.rz) g.rotateZ(o.rz);
    if (o?.ry) g.rotateY(o.ry);
    g.translate(x, y + h / 2, z);
    return this.add(g, col, o);
  }
  cyl(rt: number, rb: number, h: number, seg: number, x: number, y: number, z: number, col: string | RGB, o?: { tint?: number; glow?: number; move?: number; rx?: number; rz?: number; open?: boolean }) {
    const g = new CylinderGeometry(rt, rb, h, seg, 1, !!o?.open);
    if (o?.rx || o?.rz) {
      // Lying down: centred on (x, y, z).
      if (o.rx) g.rotateX(o.rx);
      if (o.rz) g.rotateZ(o.rz);
      g.translate(x, y, z);
    } else g.translate(x, y + h / 2, z);
    return this.add(g, col, o);
  }
  cone(r: number, h: number, seg: number, x: number, y: number, z: number, col: string | RGB, o?: { tint?: number; glow?: number; move?: number; ry?: number }) {
    const g = new ConeGeometry(r, h, seg);
    if (o?.ry) g.rotateY(o.ry);
    g.translate(x, y + h / 2, z);
    return this.add(g, col, o);
  }
  ball(r: number, x: number, y: number, z: number, col: string | RGB, o?: { tint?: number; glow?: number; move?: number; sy?: number; jit?: number; detail?: number; seed?: number }) {
    const g = new IcosahedronGeometry(r, o?.detail ?? 0);
    if (o?.sy) g.scale(1, o.sy, 1);
    if (o?.jit) jitter(g, o.jit, o.seed ?? 1);
    g.translate(x, y, z);
    return this.add(g, col, o);
  }
  done() {
    return mergeParts(this.list);
  }
}

// ---------------------------------------------------------------------------------------------
// Prop geometries, unit sized: footprint [-0.5, 0.5]² (local X = width), y from 0 to 1.
// `key` is the prop kind, or "kind:variant" for style variants ("building:igloo", "roof:dome").

function gableRoof() {
  const g = new BufferGeometry();
  const v = [
    -0.5, 0, -0.5, 0.5, 1, 0, 0.5, 0, -0.5,
    -0.5, 0, -0.5, -0.5, 1, 0, 0.5, 1, 0,
    -0.5, 0, 0.5, 0.5, 0, 0.5, 0.5, 1, 0,
    -0.5, 0, 0.5, 0.5, 1, 0, -0.5, 1, 0,
    -0.5, 0, -0.5, -0.5, 0, 0.5, -0.5, 1, 0,
    0.5, 0, -0.5, 0.5, 1, 0, 0.5, 0, 0.5,
    -0.5, 0, -0.5, 0.5, 0, -0.5, 0.5, 0, 0.5,
    -0.5, 0, -0.5, 0.5, 0, 0.5, -0.5, 0, 0.5,
  ];
  g.setAttribute("position", new Float32BufferAttribute(v, 3));
  g.computeVertexNormals();
  return g;
}

function propGeometry(key: string): BufferGeometry {
  const P = new Parts();
  switch (key) {
    case "wall":
    case "hull":
    case "glass":
    case "building":
    case "building:house":
    case "building:tower":
    case "building:module":
    case "building:adobe":
    case "building:pagoda":
    case "building:shack":
    case "building:manor":
    case "tower:sky": {
      P.box(1, 1, 1, 0, 0, 0, W);
      if (key === "hull") P.box(1.01, 0.025, 1.01, 0, 0.72, 0, "#7fe0ff", { tint: 0, glow: 1 });
      if (key === "tower:sky") P.box(0.04, 0.06, 0.04, 0.2, 1, 0.1, "#cccccc", { tint: 0 });
      if (key === "building:module") P.box(1.01, 0.03, 1.01, 0, 0.12, 0, "#6fd6ff", { tint: 0, glow: 1 });
      return P.done();
    }
    case "building:keep":
    case "tower:keep": {
      P.box(1, 1, 1, 0, 0, 0, W);
      // Crenellations around the top.
      for (let i = 0; i < 4; i++) for (const s of [-1, 1]) {
        const a = -0.375 + i * 0.25;
        P.box(0.14, 0.07, 0.14, a, 1, s * 0.43, W);
        P.box(0.14, 0.07, 0.14, s * 0.43, 1, a, W);
      }
      return P.done();
    }
    case "building:igloo": {
      const g = new SphereGeometry(0.5, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2);
      g.scale(1, 2, 1);
      P.add(g, W);
      // The entrance tunnel.
      const t = new CylinderGeometry(0.16, 0.16, 0.3, 8, 1, false, 0, Math.PI);
      t.rotateX(Math.PI / 2);
      t.rotateZ(Math.PI / 2);
      t.translate(0, 0, 0.5);
      P.add(t, W);
      return P.done();
    }
    case "building:hut": {
      P.cyl(0.5, 0.5, 1, 8, 0, 0, 0, W);
      return P.done();
    }
    case "roof":
    case "roof:gable":
      P.add(gableRoof(), W);
      return P.done();
    case "roof:flat": {
      P.box(1, 0.5, 1, 0, 0, 0, W);
      for (const s of [-1, 1]) { P.box(1, 0.5, 0.06, 0, 0.5, s * 0.47, W); P.box(0.06, 0.5, 1, s * 0.47, 0.5, 0, W); }
      return P.done();
    }
    case "roof:dome": {
      const g = new SphereGeometry(0.5, 12, 5, 0, Math.PI * 2, 0, Math.PI / 2);
      g.scale(1, 1.8, 1);
      P.add(g, W);
      P.cyl(0.02, 0.03, 0.2, 5, 0, 0.88, 0, "#d8c070", { tint: 0 });
      return P.done();
    }
    case "roof:curved": {
      // A hip roof with a concave profile and upturned corners (pagoda / eastern).
      const g = new ConeGeometry(0.72, 1, 4, 4, true);
      g.rotateY(Math.PI / 4);
      g.translate(0, 0.5, 0);
      const p = g.getAttribute("position");
      for (let i = 0; i < p.count; i++) {
        const y = p.getY(i), t = Math.min(1, Math.max(0, y));
        const k = t >= 1 ? 0 : Math.pow(1 - t, 1.9) / (1 - t);
        p.setXYZ(i, p.getX(i) * k, y + (t < 0.01 ? 0.12 : 0), p.getZ(i) * k);
      }
      g.computeVertexNormals();
      P.add(g, W);
      P.cyl(0.02, 0.05, 0.25, 6, 0, 0.9, 0, "#c8a040", { tint: 0 });
      return P.done();
    }
    case "roof:cone": {
      const g = new ConeGeometry(0.5, 1, 9, 2, true);
      g.translate(0, 0.5, 0);
      jitter(g, 0.03, 4);
      P.add(g, W);
      return P.done();
    }
    case "tree":
    case "tree:glow": {
      const glow = key === "tree:glow" ? 0.55 : 0;
      P.cyl(0.06, 0.1, 0.5, 5, 0, 0, 0, glow ? "#5a4a6a" : "#6b4a2b");
      P.ball(0.42, 0, 0.6, 0, W, { sy: 0.9, jit: 0.12, seed: 3, glow });
      P.ball(0.27, 0.12, 0.86, -0.06, [1.12, 1.12, 1.05], { jit: 0.08, seed: 5, tint: 1, glow });
      return P.done();
    }
    case "tree:alien": {
      // A bulb stalk: twisting stem, glowing pods.
      P.cyl(0.04, 0.09, 0.7, 5, 0, 0, 0, "#3a4a5a");
      P.cyl(0.02, 0.04, 0.35, 5, 0.12, 0.45, 0, "#3a4a5a", { rz: -0.7 });
      P.ball(0.26, 0, 0.82, 0, W, { sy: 1.25, glow: 0.35 });
      P.ball(0.14, 0.27, 0.6, 0.05, W, { glow: 0.5 });
      P.ball(0.1, -0.18, 0.55, -0.1, W, { glow: 0.5 });
      return P.done();
    }
    case "pine": {
      P.cyl(0.05, 0.08, 0.3, 5, 0, 0, 0, "#5a3d22");
      [[0.45, 0.42, 0.21], [0.35, 0.36, 0.46], [0.22, 0.3, 0.7]].forEach(([r, h, y], i) => P.cone(r, h, 7, 0, y, 0, i === 2 ? [1.1, 1.1, 1.1] : W, { tint: 1 }));
      return P.done();
    }
    case "palm": {
      // A leaning, segmented trunk and drooping fronds.
      let x = 0;
      // Instanced by the thousand in jungles: open-ended trunk rings, kept cheap.
      for (let i = 0; i < 3; i++) {
        const y = i * 0.25;
        P.cyl(0.045, 0.06, 0.26, 5, x, y, 0, i % 2 ? "#8a6a42" : "#7a5a36", { open: true });
        x += 0.04 + i * 0.015;
      }
      const top = 0.75;
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        const g = new BoxGeometry(0.5, 0.02, 0.12);
        g.translate(0.25, 0, 0);
        // Droop: bend the far end down.
        const p = g.getAttribute("position");
        for (let k = 0; k < p.count; k++) { const px = p.getX(k); p.setY(k, p.getY(k) - px * px * 0.9); }
        g.rotateY(a);
        g.translate(x, top + 0.03, 0);
        g.computeVertexNormals();
        P.add(g, W);
      }
      P.ball(0.06, x, top, 0.02, "#5a3a1a");
      return P.done();
    }
    case "deadtree": {
      P.cyl(0.05, 0.1, 0.7, 6, 0, 0, 0, "#5a4a3c");
      P.cyl(0.025, 0.04, 0.4, 5, 0.12, 0.6, 0, "#5a4a3c", { rz: -0.8 });
      P.cyl(0.02, 0.035, 0.35, 5, -0.1, 0.7, 0.03, "#5a4a3c", { rz: 0.9 });
      P.cyl(0.015, 0.03, 0.3, 5, 0.02, 0.82, -0.08, "#5a4a3c", { rx: 0.6 });
      P.cyl(0.015, 0.025, 0.25, 5, 0.03, 0.88, 0.04, "#5a4a3c", { rz: -0.25 });
      return P.done();
    }
    case "jungletree": {
      P.cyl(0.05, 0.11, 0.8, 5, 0, 0, 0, "#5a4026", { open: true });
      P.ball(0.5, 0, 0.78, 0, W, { sy: 0.45, jit: 0.14, seed: 7 });
      P.ball(0.32, 0.2, 0.9, 0.1, [1.15, 1.15, 1.05], { sy: 0.5, jit: 0.08, seed: 9, tint: 1 });
      // Two hanging vines (thin open prisms).
      for (const [vx, vz, vh] of [[0.3, 0.1, 0.35], [-0.25, -0.2, 0.3]]) P.cyl(0.012, 0.012, vh, 3, vx, 0.72 - vh, vz, "#3a6a2a", { open: true });
      return P.done();
    }
    case "coral":
    case "tree:coral": {
      P.cyl(0.04, 0.06, 0.5, 5, 0, 0, 0, W, { open: true });
      P.cyl(0.03, 0.04, 0.45, 4, 0.12, 0.3, 0, W, { rz: -0.6, open: true });
      P.cyl(0.03, 0.04, 0.4, 4, -0.1, 0.25, 0.05, W, { rz: 0.7, open: true });
      P.cyl(0.025, 0.035, 0.35, 4, 0, 0.35, -0.1, W, { rx: -0.6, open: true });
      for (const [x, y, z, r] of [[0, 0.52, 0, 0.07], [0.27, 0.52, 0, 0.06], [-0.24, 0.5, 0.05, 0.06], [0, 0.5, -0.2, 0.05]]) P.ball(r, x, y, z, W, { glow: 0.15 });
      return P.done();
    }
    case "kelp": {
      for (const [x, z, h] of [[0, 0, 1], [0.18, 0.1, 0.8], [-0.15, -0.12, 0.9]]) {
        // A wavy blade: two back-to-back strips (a box would triple the triangles of a reef's worth).
        for (const back of [0, 1]) {
          const g = new PlaneGeometry(0.1, h, 1, 5);
          if (back) g.rotateY(Math.PI);
          const p = g.getAttribute("position");
          for (let k = 0; k < p.count; k++) p.setX(k, p.getX(k) + Math.sin(p.getY(k) * 6) * 0.04);
          g.translate(x, h / 2, z);
          P.add(g, W);
        }
      }
      return P.done();
    }
    case "mushroom": {
      P.cyl(0.07, 0.09, 0.55, 5, 0, 0, 0, "#e8e0cc", { open: true });
      const cap = new SphereGeometry(0.32, 8, 3, 0, Math.PI * 2, 0, Math.PI / 2);
      cap.scale(1, 0.75, 1);
      cap.translate(0, 0.52, 0);
      P.add(cap, W, { glow: 0.45 });
      P.cyl(0.04, 0.05, 0.25, 4, 0.28, 0, 0.12, "#e8e0cc", { open: true });
      const c2 = new SphereGeometry(0.14, 6, 2, 0, Math.PI * 2, 0, Math.PI / 2);
      c2.translate(0.28, 0.24, 0.12);
      P.add(c2, W, { glow: 0.45 });
      return P.done();
    }
    case "rock": {
      const g = new IcosahedronGeometry(0.5, 0);
      jitter(g, 0.22, 11);
      g.translate(0, 0.45, 0);
      P.add(g, W);
      return P.done();
    }
    case "mountain": {
      const g = new ConeGeometry(0.5, 1, 6, 2);
      jitter(g, 0.14, 17);
      g.translate(0, 0.5, 0);
      P.add(g, W);
      return P.done();
    }
    case "cliff": {
      const g = new BoxGeometry(1, 1, 1, 2, 3, 2);
      jitter(g, 0.12, 23);
      g.translate(0, 0.5, 0);
      P.add(g, W);
      return P.done();
    }
    case "stalagmite": {
      const g = new ConeGeometry(0.3, 1, 6, 2);
      jitter(g, 0.06, 29);
      g.translate(0, 0.5, 0);
      P.add(g, W);
      const g2 = new ConeGeometry(0.16, 0.55, 5, 1);
      jitter(g2, 0.04, 31);
      g2.translate(0.25, 0.27, 0.15);
      P.add(g2, W);
      return P.done();
    }
    case "rubble": {
      for (let i = 0; i < 6; i++) P.ball(0.1 + rand01(i) * 0.12, (rand01(i + 9) - 0.5) * 0.7, 0.06, (rand01(i + 19) - 0.5) * 0.7, W, { jit: 0.06, seed: i + 3, sy: 0.6 });
      return P.done();
    }
    case "debris": {
      for (let i = 0; i < 5; i++) P.box(0.1 + rand01(i) * 0.35, 0.05 + rand01(i + 3) * 0.12, 0.08 + rand01(i + 5) * 0.2, (rand01(i + 7) - 0.5) * 0.6, 0, (rand01(i + 11) - 0.5) * 0.6, i % 2 ? W : "#6a6a70", { ry: rand01(i + 13) * 3, rz: (rand01(i + 17) - 0.5) * 0.5, tint: i % 2 });
      P.cyl(0.04, 0.04, 0.6, 5, 0.1, 0.08, -0.1, "#5a5a60", { rz: 1.3 });
      return P.done();
    }
    case "door": {
      P.box(1, 1, 1, 0, 0, 0, W);
      return P.done();
    }
    case "bridge": {
      P.box(1.02, 0.26, 1, 0, 0, 0, W);
      for (const z of [-0.45, 0.45]) {
        P.box(1.02, 0.08, 0.07, 0, 0.89, z, [0.8, 0.8, 0.8], { tint: 1 });
        for (const x of [-0.4, 0.1]) P.box(0.08, 0.7, 0.08, x, 0.25, z, [0.7, 0.7, 0.7], { tint: 1 });
      }
      return P.done();
    }
    case "crop": {
      for (let r = 0; r < 4; r++) {
        const z = -0.375 + r * 0.25;
        const g = new BufferGeometry();
        const w = 0.09;
        const v = [
          -0.45, 0, z - w, -0.45, 1, z, 0.45, 1, z,
          -0.45, 0, z - w, 0.45, 1, z, 0.45, 0, z - w,
          -0.45, 0, z + w, 0.45, 1, z, -0.45, 1, z,
          -0.45, 0, z + w, 0.45, 0, z + w, 0.45, 1, z,
        ];
        g.setAttribute("position", new Float32BufferAttribute(v, 3));
        g.computeVertexNormals();
        P.add(g, W);
      }
      return P.done();
    }
    case "lavaglow":
    case "acidglow": {
      const g = new PlaneGeometry(1, 1);
      g.rotateX(-Math.PI / 2);
      return g;
    }
    case "machine": {
      P.box(0.9, 0.7, 0.8, 0, 0, 0, W);
      P.box(0.5, 0.25, 0.5, -0.1, 0.7, 0, W);
      P.cyl(0.07, 0.07, 0.45, 6, 0.3, 0.7, 0.2, "#7a7f88");
      P.cyl(0.05, 0.05, 1, 6, 0, 0.45, 0.42, "#8a6a3a", { rz: Math.PI / 2 });
      P.box(0.3, 0.16, 0.02, 0.15, 0.4, 0.41, "#40e070", { tint: 0, glow: 1 });
      P.box(0.06, 0.06, 0.02, -0.25, 0.48, 0.41, "#ff5040", { tint: 0, glow: 1 });
      return P.done();
    }
    case "shelf":
    case "bookcase": {
      P.box(1, 1, 0.08, 0, 0, -0.21, W);
      for (const s of [-1, 1]) P.box(0.06, 1, 0.5, s * 0.47, 0, 0, W);
      for (let r = 0; r < 4; r++) {
        const y = r * 0.25;
        P.box(1, 0.04, 0.5, 0, y, 0, W);
        // Books.
        let x = -0.42;
        let i = 0;
        while (x < 0.4) {
          const bw = 0.05 + rand01(r * 31 + i) * 0.06;
          const bh = 0.14 + rand01(r * 17 + i) * 0.06;
          const col = ["#8a2a2a", "#2a4a8a", "#2a6a3a", "#8a6a2a", "#5a2a6a", "#c8b890"][Math.floor(rand01(r * 7 + i * 3) * 6)];
          P.box(bw - 0.01, bh, 0.3, x + bw / 2, y + 0.04, 0.02, col);
          x += bw;
          i++;
        }
      }
      P.box(1, 0.04, 0.5, 0, 0.96, 0, W);
      return P.done();
    }
    case "pillar": {
      P.box(0.8, 0.07, 0.8, 0, 0, 0, W);
      P.box(0.68, 0.05, 0.68, 0, 0.07, 0, W);
      P.cyl(0.26, 0.3, 0.76, 10, 0, 0.12, 0, W);
      P.box(0.68, 0.05, 0.68, 0, 0.88, 0, W);
      P.box(0.8, 0.07, 0.8, 0, 0.93, 0, W);
      return P.done();
    }
    case "fence": {
      for (const x of [-0.45, 0, 0.45]) P.box(0.08, 1, 0.08, x, 0, 0, W);
      P.box(1, 0.08, 0.05, 0, 0.3, 0, W);
      P.box(1, 0.08, 0.05, 0, 0.72, 0, W);
      return P.done();
    }
    case "hedge": {
      const g = new BoxGeometry(1, 1, 1, 2, 2, 2);
      jitter(g, 0.1, 37);
      g.translate(0, 0.5, 0);
      P.add(g, W);
      return P.done();
    }
    case "crystal": {
      for (const [x, z, h, r, lean] of [[0, 0, 1, 0.16, 0], [0.18, 0.08, 0.65, 0.11, -0.35], [-0.16, -0.1, 0.55, 0.1, 0.4], [0.05, -0.2, 0.4, 0.08, 0.2]]) {
        const g = new CylinderGeometry(0, r, h * 0.3, 5);
        g.translate(0, h * 0.85, 0);
        const g2 = new CylinderGeometry(r, r * 0.8, h * 0.7, 5);
        g2.translate(0, h * 0.35, 0);
        for (const gg of [g, g2]) { gg.rotateZ(lean); gg.translate(x, 0, z); P.add(gg, W, { glow: 0.55 }); }
      }
      return P.done();
    }
    case "grave": {
      P.box(0.5, 0.08, 0.7, 0, 0, 0.12, "#4a3a28");
      P.box(0.42, 0.55, 0.1, 0, 0, -0.2, W);
      P.cyl(0.21, 0.21, 0.1, 10, 0, 0.55, -0.2, W, { rx: Math.PI / 2 });
      return P.done();
    }
    case "ruin": {
      P.box(1, 0.45, 0.32, 0, 0, 0, W);
      P.box(0.38, 1, 0.32, -0.31, 0.4, 0, W);
      P.box(0.3, 0.55, 0.32, 0.3, 0.4, 0, W);
      P.box(0.18, 0.12, 0.2, 0.2, 0, 0.35, W, { ry: 0.5 });
      return P.done();
    }
    case "flower": {
      // Cheap: a stem strip and a flat-topped bloom (a 5-sided cone) per flower.
      for (let i = 0; i < 5; i++) {
        const x = (rand01(i * 3) - 0.5) * 0.6, z = (rand01(i * 3 + 1) - 0.5) * 0.6, h = 0.5 + rand01(i * 3 + 2) * 0.4;
        P.cyl(0.013, 0.013, h, 3, x, 0, z, "#3a7a2a", { open: true });
        P.cone(0.09, 0.08, 5, x, h - 0.02, z, i % 2 ? W : [1.1, 1.1, 1.1], { tint: 1 });
      }
      return P.done();
    }
    case "bush": {
      P.ball(0.42, 0, 0.36, 0, W, { jit: 0.12, seed: 41, sy: 0.85 });
      P.ball(0.3, 0.25, 0.3, 0.12, [1.1, 1.1, 1.05], { jit: 0.08, seed: 43, tint: 1 });
      P.ball(0.26, -0.22, 0.26, -0.1, [0.92, 0.92, 0.92], { jit: 0.08, seed: 47, tint: 1 });
      return P.done();
    }
    case "table": {
      P.box(1, 0.08, 0.7, 0, 0.62, 0, W);
      for (const [x, z] of [[-0.42, -0.28], [0.42, -0.28], [-0.42, 0.28], [0.42, 0.28]]) P.box(0.07, 0.62, 0.07, x, 0, z, W);
      P.cyl(0.05, 0.04, 0.12, 6, 0.2, 0.7, 0.05, "#d8d0c0");
      P.box(0.25, 0.02, 0.18, -0.15, 0.7, -0.05, "#e8e0c8");
      return P.done();
    }
    case "chair": {
      P.box(0.5, 0.06, 0.5, 0, 0.42, 0, W);
      P.box(0.5, 0.52, 0.06, 0, 0.48, -0.22, W);
      for (const [x, z] of [[-0.21, -0.21], [0.21, -0.21], [-0.21, 0.21], [0.21, 0.21]]) P.box(0.05, 0.42, 0.05, x, 0, z, W);
      return P.done();
    }
    case "bench": {
      P.box(1, 0.06, 0.32, 0, 0.42, 0, W);
      P.box(1, 0.3, 0.05, 0, 0.52, -0.14, W);
      for (const x of [-0.42, 0.42]) P.box(0.06, 0.42, 0.3, x, 0, 0, "#4a4a50");
      return P.done();
    }
    case "bed": {
      P.box(0.7, 0.28, 1, 0, 0, 0, "#6a4628");
      P.box(0.64, 0.12, 0.94, 0, 0.28, 0, "#ece6da");
      P.box(0.66, 0.06, 0.6, 0, 0.38, 0.17, W);
      P.box(0.5, 0.08, 0.2, 0, 0.4, -0.33, "#f4f0e8");
      P.box(0.7, 0.6, 0.06, 0, 0, -0.5, "#5a3a20");
      return P.done();
    }
    case "barrel": {
      P.cyl(0.4, 0.34, 0.5, 9, 0, 0.5, 0, W);
      P.cyl(0.34, 0.4, 0.5, 9, 0, 0, 0, W);
      for (const y of [0.12, 0.48, 0.84]) P.cyl(0.405, 0.405, 0.04, 9, 0, y, 0, "#3a3a3a");
      return P.done();
    }
    case "crate": {
      P.box(0.9, 0.9, 0.9, 0, 0, 0, W);
      for (const s of [-1, 1]) {
        P.box(0.92, 0.1, 0.92, 0, s < 0 ? 0 : 0.8, 0, [0.75, 0.75, 0.75], { tint: 1 });
        P.box(0.1, 0.92, 0.92, s * 0.41, 0, 0, [0.75, 0.75, 0.75], { tint: 1 });
      }
      return P.done();
    }
    case "statue": {
      P.box(0.7, 0.25, 0.7, 0, 0, 0, [0.85, 0.85, 0.85], { tint: 1 });
      P.cyl(0.14, 0.2, 0.42, 8, 0, 0.25, 0, W);
      P.box(0.5, 0.1, 0.12, 0, 0.6, 0, W);
      P.box(0.08, 0.28, 0.08, 0.24, 0.62, 0, W, { rz: -0.4 });
      P.ball(0.11, 0, 0.8, 0, W, { detail: 1 });
      P.box(0.05, 0.4, 0.05, 0.33, 0.6, 0, W);
      return P.done();
    }
    case "altar": {
      P.box(1, 0.5, 0.6, 0, 0, 0, W);
      P.box(1.1, 0.08, 0.7, 0, 0.5, 0, [1.1, 1.1, 1.1], { tint: 1 });
      P.box(0.6, 0.01, 0.5, 0, 0.58, 0, "#8a1a2a");
      for (const x of [-0.4, 0.4]) {
        P.cyl(0.04, 0.04, 0.14, 6, x, 0.58, 0, "#f2ead8");
        P.cone(0.025, 0.07, 5, x, 0.72, 0, "#ffc060", { glow: 1, move: 1 });
      }
      return P.done();
    }
    case "fire": {
      for (let i = 0; i < 7; i++) { const a = (i / 7) * Math.PI * 2; P.ball(0.07, Math.cos(a) * 0.35, 0.04, Math.sin(a) * 0.35, "#6a6662", { jit: 0.03, seed: i }); }
      P.cyl(0.05, 0.05, 0.6, 5, 0, 0.06, 0, "#5a3a1e", { rz: Math.PI / 2 - 0.2 });
      P.cyl(0.05, 0.05, 0.6, 5, 0, 0.06, 0, "#4a2e16", { rx: Math.PI / 2 - 0.2 });
      P.cone(0.2, 0.6, 6, 0, 0.05, 0, "#ff7a1a", { glow: 1, move: 1 });
      P.cone(0.12, 0.42, 5, 0.06, 0.05, 0.03, "#ffd24a", { glow: 1, move: 1 });
      P.cone(0.1, 0.32, 5, -0.08, 0.05, -0.04, "#ff9a2a", { glow: 1, move: 1 });
      return P.done();
    }
    case "torch": {
      P.cyl(0.035, 0.045, 0.82, 5, 0, 0, 0, "#5a3a1e");
      P.cyl(0.07, 0.05, 0.08, 6, 0, 0.8, 0, "#3a3a3a");
      P.cone(0.07, 0.2, 5, 0, 0.86, 0, "#ff8a2a", { glow: 1, move: 1 });
      P.cone(0.04, 0.13, 5, 0, 0.86, 0, "#ffe07a", { glow: 1, move: 1 });
      return P.done();
    }
    case "candle": {
      for (const [x, z, h] of [[0, 0, 0.55], [0.2, 0.1, 0.4], [-0.16, 0.12, 0.3]]) {
        P.cyl(0.06, 0.06, h, 7, x, 0, z, "#f2ead8");
        P.cone(0.035, 0.12, 5, x, h, z, "#ffc860", { glow: 1, move: 1 });
      }
      P.cyl(0.32, 0.32, 0.03, 10, 0.02, 0, 0.06, "#b89a4a");
      return P.done();
    }
    case "lamp": {
      P.cyl(0.12, 0.15, 0.06, 8, 0, 0, 0, "#2a2a2e");
      P.cyl(0.03, 0.035, 0.82, 6, 0, 0.06, 0, "#2a2a2e");
      P.box(0.2, 0.03, 0.2, 0, 0.84, 0, "#2a2a2e");
      P.box(0.14, 0.12, 0.14, 0, 0.87, 0, "#ffe2a0", { glow: 1 });
      P.cone(0.15, 0.07, 4, 0, 0.99, 0, "#2a2a2e", { ry: Math.PI / 4 });
      return P.done();
    }
    case "fountain": {
      P.cyl(0.5, 0.5, 0.3, 14, 0, 0, 0, W);
      P.cyl(0.43, 0.43, 0.02, 14, 0, 0.27, 0, "#5aa8d8", { glow: 0.25 });
      P.cyl(0.08, 0.1, 0.55, 8, 0, 0.3, 0, W);
      P.cyl(0.22, 0.12, 0.1, 10, 0, 0.8, 0, W);
      P.cyl(0.18, 0.18, 0.02, 10, 0, 0.88, 0, "#7ac0e8", { glow: 0.3 });
      P.cone(0.07, 0.12, 6, 0, 0.88, 0, "#bfe8ff", { glow: 0.6, move: 1 });
      return P.done();
    }
    case "well": {
      P.cyl(0.4, 0.42, 0.42, 10, 0, 0, 0, W);
      P.cyl(0.32, 0.32, 0.02, 10, 0, 0.36, 0, "#14202a");
      for (const x of [-0.36, 0.36]) P.box(0.06, 0.62, 0.06, x, 0.38, 0, "#5a3a1e");
      P.cyl(0.04, 0.04, 0.8, 6, 0, 0.86, 0, "#5a3a1e", { rz: Math.PI / 2 });
      P.cone(0.5, 0.25, 4, 0, 0.96 - 0.25 + 0.04, 0, "#7a3a2a", { ry: Math.PI / 4 });
      return P.done();
    }
    case "throne": {
      P.box(0.8, 0.4, 0.7, 0, 0, 0, W);
      P.box(0.6, 0.08, 0.55, 0, 0.4, 0.04, "#9a1a2a");
      P.box(0.8, 0.95, 0.12, 0, 0.05, -0.3, W);
      P.box(0.6, 0.6, 0.02, 0, 0.42, -0.23, "#9a1a2a");
      for (const s of [-1, 1]) {
        P.box(0.1, 0.22, 0.6, s * 0.37, 0.4, 0.02, W);
        P.ball(0.07, s * 0.37, 1.02, -0.3, "#e8c040");
      }
      P.cone(0.08, 0.16, 4, 0, 0.98, -0.3, "#e8c040");
      return P.done();
    }
    case "console": {
      P.box(0.9, 0.6, 0.5, 0, 0, 0, W);
      const top = new BoxGeometry(0.9, 0.06, 0.5);
      top.rotateX(-0.45);
      top.translate(0, 0.66, 0.02);
      P.add(top, W);
      P.box(0.75, 0.02, 0.35, 0, 0.67, 0.04, "#3ad8ff", { tint: 0, glow: 1, rx: -0.45 });
      P.box(0.7, 0.42, 0.05, 0, 0.62, -0.22, "#1a2a3a");
      P.box(0.62, 0.34, 0.01, 0, 0.66, -0.19, "#5ad0ff", { glow: 0.9 });
      for (let i = 0; i < 4; i++) P.box(0.06, 0.04, 0.03, -0.3 + i * 0.2, 0.45, 0.25, ["#ff5040", "#40e070", "#f0c040", "#40a0ff"][i], { glow: 1 });
      return P.done();
    }
    case "screen": {
      P.box(0.1, 0.4, 0.1, 0, 0, 0, "#2a2a30");
      P.box(0.4, 0.04, 0.3, 0, 0, 0, "#2a2a30");
      P.box(1, 0.6, 0.06, 0, 0.38, 0, "#1a1a20");
      P.box(0.92, 0.52, 0.01, 0, 0.42, 0.031, W, { glow: 0.9 });
      return P.done();
    }
    case "hologram": {
      P.cyl(0.4, 0.45, 0.12, 12, 0, 0, 0, "#2a3440");
      P.cyl(0.3, 0.3, 0.02, 12, 0, 0.12, 0, "#5ae8ff", { tint: 1, glow: 1 });
      P.cone(0.3, 0.75, 8, 0, 0.13, 0, [0.6, 0.9, 1], { tint: 1, glow: 0.7, move: 1 });
      P.ball(0.16, 0, 0.72, 0, [0.7, 0.95, 1], { tint: 1, glow: 0.9, move: 1, detail: 1 });
      return P.done();
    }
    case "portal": {
      const ring = new TorusGeometry(0.4, 0.06, 6, 20);
      ring.translate(0, 0.5, 0);
      P.add(ring, [0.85, 0.85, 0.85], { tint: 1, glow: 0.8 });
      // A swirl: alternating wedges spinning (move = swirl in the material).
      const N = 12;
      for (let i = 0; i < N; i++) {
        const a0 = (i / N) * Math.PI * 2, a1 = ((i + 1) / N) * Math.PI * 2;
        const g = new BufferGeometry();
        const r = 0.36;
        g.setAttribute("position", new Float32BufferAttribute([0, 0.5, 0, Math.cos(a0) * r, 0.5 + Math.sin(a0) * r, 0, Math.cos(a1) * r * 0.9, 0.5 + Math.sin(a1) * r * 0.9, 0, 0, 0.5, 0, Math.cos(a1) * r * 0.9, 0.5 + Math.sin(a1) * r * 0.9, 0, Math.cos(a0) * r, 0.5 + Math.sin(a0) * r, 0], 3));
        g.computeVertexNormals();
        P.add(g, i % 2 ? [1, 1, 1] : [0.45, 0.35, 0.8], { tint: 1, glow: 1, move: 1 });
      }
      P.box(0.9, 0.06, 0.3, 0, 0, 0, "#4a4458");
      return P.done();
    }
    case "car": {
      P.box(1, 0.32, 0.5, 0, 0.1, 0, W);
      P.box(0.55, 0.26, 0.46, -0.06, 0.42, 0, W);
      P.box(0.5, 0.2, 0.47, -0.06, 0.45, 0, "#2a3a4a");
      for (const [x, z] of [[-0.3, -0.25], [0.3, -0.25], [-0.3, 0.25], [0.3, 0.25]]) P.cyl(0.12, 0.12, 0.08, 10, x, 0.12, z, "#1a1a1a", { rx: Math.PI / 2 });
      for (const z of [-0.17, 0.17]) { P.box(0.02, 0.06, 0.1, 0.5, 0.28, z, "#fff2c0", { glow: 1 }); P.box(0.02, 0.06, 0.1, -0.5, 0.28, z, "#ff3030", { glow: 0.8 }); }
      return P.done();
    }
    case "cart": {
      P.box(0.8, 0.3, 0.55, 0, 0.25, 0, W);
      P.box(0.8, 0.04, 0.55, 0, 0.21, 0, [0.8, 0.8, 0.8], { tint: 1 });
      for (const z of [-0.32, 0.32]) {
        P.cyl(0.25, 0.25, 0.05, 10, -0.05, 0.25, z, "#4a3220", { rx: Math.PI / 2 });
        P.cyl(0.06, 0.06, 0.07, 6, -0.05, 0.25, z, "#2a2a2a", { rx: Math.PI / 2 });
      }
      for (const z of [-0.18, 0.18]) P.box(0.5, 0.04, 0.04, 0.6, 0.3, z, "#5a3a1e");
      return P.done();
    }
    case "boat": {
      const hull = new BufferGeometry();
      // A pointed hull along X: deck outline at y 0.3, keel at y 0.
      const v = [
        // sides
        -0.5, 0.3, -0.22, -0.4, 0, 0, 0.3, 0, 0, -0.5, 0.3, -0.22, 0.3, 0, 0, 0.3, 0.3, -0.22,
        -0.5, 0.3, 0.22, 0.3, 0, 0, -0.4, 0, 0, -0.5, 0.3, 0.22, 0.3, 0.3, 0.22, 0.3, 0, 0,
        0.3, 0.3, -0.22, 0.3, 0, 0, 0.5, 0.35, 0, 0.3, 0.3, 0.22, 0.5, 0.35, 0, 0.3, 0, 0,
        // stern
        -0.5, 0.3, -0.22, -0.5, 0.3, 0.22, -0.4, 0, 0,
        // deck
        -0.5, 0.3, -0.22, 0.3, 0.3, 0.22, -0.5, 0.3, 0.22, -0.5, 0.3, -0.22, 0.3, 0.3, -0.22, 0.3, 0.3, 0.22,
        0.3, 0.3, -0.22, 0.5, 0.35, 0, 0.3, 0.3, 0.22,
      ];
      hull.setAttribute("position", new Float32BufferAttribute(v, 3));
      hull.computeVertexNormals();
      P.add(hull, W);
      P.cyl(0.02, 0.025, 0.7, 5, -0.05, 0.3, 0, "#5a3a1e");
      const sail = new BufferGeometry();
      sail.setAttribute("position", new Float32BufferAttribute([-0.04, 0.95, 0, -0.04, 0.4, 0, 0.32, 0.42, 0, -0.04, 0.95, 0, 0.32, 0.42, 0, -0.04, 0.4, 0], 3));
      sail.computeVertexNormals();
      P.add(sail, "#f2ead8", { move: 1 });
      return P.done();
    }
    case "tent": {
      const g = gableRoof();
      g.scale(1, 0.85, 0.9);
      P.add(g, W);
      P.box(0.02, 0.5, 0.22, 0.5, 0, 0, "#2a1e14");
      P.box(0.02, 0.9, 0.02, 0.51, 0, 0, "#5a3a1e");
      return P.done();
    }
    case "sign": {
      P.box(0.07, 0.95, 0.07, 0, 0, 0, "#5a3a1e");
      P.box(0.7, 0.36, 0.05, 0, 0.5, 0.05, W);
      P.box(0.5, 0.04, 0.01, 0, 0.66, 0.08, "#2a1e14");
      P.box(0.4, 0.04, 0.01, 0, 0.56, 0.08, "#2a1e14");
      return P.done();
    }
    case "bones": {
      P.ball(0.1, 0.1, 0.09, 0.05, W, { detail: 1, sy: 0.9 });
      for (let i = 0; i < 5; i++) P.cyl(0.02, 0.02, 0.35 + rand01(i) * 0.15, 5, (rand01(i + 3) - 0.5) * 0.5, 0.03, (rand01(i + 7) - 0.5) * 0.5, W, { rz: Math.PI / 2, rx: rand01(i + 9) * 3 });
      P.ball(0.12, -0.15, 0.06, -0.1, W, { sy: 0.4 });
      return P.done();
    }
    case "cage": {
      P.box(0.8, 0.06, 0.8, 0, 0, 0, W);
      P.box(0.8, 0.06, 0.8, 0, 0.94, 0, W);
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        const x = Math.max(-1, Math.min(1, Math.cos(a) * 1.4)) * 0.37, z = Math.max(-1, Math.min(1, Math.sin(a) * 1.4)) * 0.37;
        P.box(0.03, 0.9, 0.03, x, 0.05, z, W);
      }
      return P.done();
    }
    case "anvil": {
      P.box(0.4, 0.35, 0.3, 0, 0, 0, "#4a3422");
      P.box(0.3, 0.12, 0.22, 0, 0.35, 0, W);
      P.box(0.6, 0.15, 0.26, 0.05, 0.47, 0, W);
      const horn = new ConeGeometry(0.1, 0.3, 6);
      horn.rotateZ(-Math.PI / 2);
      horn.translate(0.5, 0.54, 0);
      P.add(horn, W);
      P.box(0.16, 0.03, 0.06, 0, 0.62, 0, "#ff7a2a", { glow: 1 });
      return P.done();
    }
    case "cauldron": {
      const pot = new SphereGeometry(0.4, 10, 6, 0, Math.PI * 2, Math.PI * 0.3, Math.PI * 0.7);
      pot.translate(0, 0.45, 0);
      P.add(pot, "#26262a");
      P.cyl(0.33, 0.33, 0.02, 10, 0, 0.75, 0, W, { glow: 0.9 });
      for (let i = 0; i < 3; i++) { const a = (i / 3) * Math.PI * 2; P.box(0.05, 0.2, 0.05, Math.cos(a) * 0.28, 0, Math.sin(a) * 0.28, "#26262a"); }
      P.ball(0.06, 0.1, 0.8, 0.05, W, { glow: 0.9, move: 1 });
      P.ball(0.04, -0.12, 0.79, -0.08, W, { glow: 0.9, move: 1 });
      return P.done();
    }
    case "banner": {
      P.cyl(0.025, 0.03, 1, 6, -0.42, 0, 0, "#5a3a1e");
      P.cyl(0.015, 0.015, 0.8, 5, -0.05, 0.95, 0, "#5a3a1e", { rz: Math.PI / 2 });
      const cloth = new BoxGeometry(0.72, 0.6, 0.015, 6, 4, 1);
      cloth.translate(-0.03, 0.62, 0);
      P.add(cloth, W, { move: 1 });
      const trim = new BoxGeometry(0.72, 0.05, 0.02, 6, 1, 1);
      trim.translate(-0.03, 0.34, 0);
      P.add(trim, "#e8c040", { move: 1 });
      return P.done();
    }
    case "pipe": {
      P.cyl(0.16, 0.16, 1, 8, 0, 0.3, 0, W, { rz: Math.PI / 2 });
      for (const x of [-0.45, 0, 0.45]) P.cyl(0.2, 0.2, 0.06, 8, x, 0.3, 0, [0.8, 0.8, 0.8], { rz: Math.PI / 2, tint: 1 });
      for (const x of [-0.3, 0.3]) P.box(0.06, 0.16, 0.2, x, 0, 0, "#3a3a40");
      return P.done();
    }
    case "tank": {
      P.cyl(0.42, 0.42, 0.75, 12, 0, 0.1, 0, W);
      const dome = new SphereGeometry(0.42, 12, 4, 0, Math.PI * 2, 0, Math.PI / 2);
      dome.scale(1, 0.4, 1);
      dome.translate(0, 0.85, 0);
      P.add(dome, W);
      for (let i = 0; i < 4; i++) { const a = (i / 4) * Math.PI * 2 + 0.6; P.box(0.06, 0.12, 0.06, Math.cos(a) * 0.36, 0, Math.sin(a) * 0.36, "#3a3a40"); }
      P.box(0.03, 0.8, 0.12, 0.43, 0.1, 0, "#4a4a50");
      P.box(0.05, 0.3, 0.02, 0, 0.35, 0.42, "#6ae0ff", { glow: 0.8 });
      return P.done();
    }
    case "cannon": {
      P.box(0.5, 0.2, 0.4, -0.1, 0.1, 0, "#5a3a1e");
      for (const z of [-0.22, 0.22]) P.cyl(0.18, 0.18, 0.05, 10, -0.1, 0.18, z, "#3a2616", { rx: Math.PI / 2 });
      const barrel = new CylinderGeometry(0.08, 0.11, 0.8, 9);
      barrel.rotateZ(-Math.PI / 2 + 0.25);
      barrel.translate(0.15, 0.45, 0);
      P.add(barrel, W);
      return P.done();
    }
    case "vase": {
      const pts = [[0, 0], [0.18, 0], [0.26, 0.2], [0.3, 0.45], [0.2, 0.75], [0.12, 0.85], [0.16, 1]].map(([x, y]) => new Vector2(x, y));
      P.add(new LatheGeometry(pts, 9), W);
      return P.done();
    }
    case "rug": {
      P.box(1, 0.02, 0.7, 0, 0, 0, W);
      P.box(0.86, 0.022, 0.56, 0, 0.001, 0, [0.65, 0.65, 0.65], { tint: 1 });
      P.box(0.4, 0.024, 0.25, 0, 0.002, 0, "#e8c040");
      return P.done();
    }
    case "stairs": {
      for (let i = 0; i < 4; i++) P.box(1, (i + 1) * 0.25, 0.25, 0, 0, 0.375 - i * 0.25, W);
      return P.done();
    }
    case "log": {
      P.cyl(0.18, 0.2, 1, 9, 0, 0.2, 0, W, { rz: Math.PI / 2 });
      for (const x of [-0.5, 0.5]) P.cyl(0.15, 0.15, 0.01, 9, x, 0.2, 0, "#d8b07a", { rz: Math.PI / 2 });
      P.cyl(0.04, 0.06, 0.25, 5, 0.1, 0.35, 0.05, W, { rz: -0.6 });
      return P.done();
    }
    case "thing":
    default: {
      // Something the dictionary didn't know: a covered bundle on a small crate, so it still reads as "a thing here".
      P.box(0.6, 0.35, 0.5, 0, 0, 0, "#7a5a36");
      P.ball(0.3, 0.02, 0.5, 0, W, { jit: 0.08, seed: 51, sy: 0.7 });
      P.cyl(0.32, 0.32, 0.03, 8, 0.02, 0.42, 0, "#5a4a3a");
      return P.done();
    }
  }
}

/** Default colour of a prop's tintable parts, when the world gives it no tint. */
const DEFAULT_TINT: Partial<Record<string, string>> = {
  table: "#8a5a32", chair: "#7a4e2c", bench: "#8a5a32", bed: "#3a5a8a", barrel: "#8a5e34", crate: "#a87a44", statue: "#b8b4aa",
  altar: "#8a867e", throne: "#c8a040", console: "#6a7480", screen: "#4ab8ff", hologram: "#40e8ff", portal: "#a070ff", car: "#c83a2a",
  cart: "#8a5e34", boat: "#7a5230", tent: "#d8c8a0", sign: "#9a7040", bones: "#e8e2d0", cage: "#4a4a52", anvil: "#3a3a40",
  cauldron: "#7cff6a", bush: "#3f7a2e", banner: "#b02a2a", pipe: "#7a8088", tank: "#8a949c", cannon: "#3a3a40", debris: "#7a6a5a",
  vase: "#b8643a", rug: "#8a2a32", stairs: "#8a8478", bookcase: "#6b4a2e", shelf: "#6b4a2e", stalagmite: "#6a625a", log: "#6a4a2c",
  thing: "#b8a888", fence: "#7a5a38", hedge: "#2f6a2a", cliff: "#8a7a6a", crystal: "#7ad8ff", grave: "#8a8a84", ruin: "#9a948a",
  rubble: "#7a746a", flower: "#e85a8a", palm: "#3f8a2e", jungletree: "#2f7a2a", mushroom: "#c8402a", kelp: "#4a7a2a", coral: "#e8705a",
  machine: "#7a828c", pillar: "#e0dacc", hull: "#a0aab8", glass: "#bfe6ff", lamp: "#ffffff", fountain: "#c8c4ba", well: "#8a867e",
  candle: "#ffffff", fire: "#ffffff", torch: "#ffffff", "tree:alien": "#4ad8c0", "tree:coral": "#e8705a", "tree:glow": "#b890ff",
  "tower:keep": "#d0c8b8", "tower:sky": "#c8ccd4", deadtree: "#ffffff",
};

/** Where a prop's light sits, as a fraction of its height. */
const LIGHT_AT: Partial<Record<string, number>> = {
  fire: 0.45, torch: 0.98, candle: 0.9, lamp: 0.9, portal: 0.5, hologram: 0.6, console: 0.8, screen: 0.7, crystal: 0.6,
  mushroom: 0.65, cauldron: 0.85, anvil: 0.65, fountain: 0.6, altar: 0.75,
};

/** Props that never cast a shadow (flat, glowing or see-through). */
const NO_CAST = new Set(["lavaglow", "acidglow", "glass", "rug", "flower", "rubble", "bones", "kelp", "hologram", "portal", "debris", "crop", "fire", "candle"]);
/** Props that sink a little into the ground so they never float on a slope. */
const SINKS = new Set(["wall", "building", "hull", "tower", "cliff", "ruin", "glass", "shelf", "machine", "hedge"]);

// ---------------------------------------------------------------------------------------------
// Materials.

interface Shared {
  time: { value: number };
  wind: { value: number };
  caustic: { value: number };
  winOn: { value: number };
  neon: { value: number };
  gradeTint: { value: Vector3 };
  gradeSC: { value: Vector2 };
}

/** Give a built-in material the grade uniforms (they are declared in the patched tone-mapping chunk). */
function graded<M extends Material>(m: M, shared: Shared): M {
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uGradeTint = shared.gradeTint;
    sh.uniforms.uGradeSC = shared.gradeSC;
  };
  return m;
}

interface PropMatOpts {
  map?: Texture;
  rect?: UVRect;
  sway?: number;
  tintFrom?: number;
  flat?: boolean;
  texScale?: number;
  local?: boolean;
  /** 1 flame flicker, 2 swirl, 3 wave, 4 hologram jitter (on parts with move = 1). */
  anim?: number;
  /** Emissive parts flicker. */
  flicker?: boolean;
  /** Procedural windows: cells per unit (x, y), margins (x, y) inside a cell. */
  windows?: [number, number, number, number];
  glass?: boolean;
}

/**
 * Lambert, with optional world-space tiled atlas texture (a cell repeated once per world unit, so
 * long merged walls don't stretch; textureGrad keeps mip selection seamless at the repeats), wind
 * sway for vegetation, per-part tint mask, emissive parts (aPart.y), shader animation of parts
 * (flames, swirls, banners), procedural lit windows, and underwater caustics.
 */
function propMaterial(shared: Shared, opts: PropMatOpts) {
  const m = new MeshLambertMaterial({ vertexColors: true, flatShading: !!opts.flat, map: opts.map ?? null });
  if (opts.glass) {
    m.transparent = true;
    m.opacity = 0.32;
    m.depthWrite = false;
    m.side = DoubleSide;
  }
  const r = opts.rect;
  const uRect = { value: r ? new Vector4(r.u0, r.vBot, r.u1 - r.u0, r.vTop - r.vBot) : new Vector4(0, 0, 1, 1) };
  const uTexScale = { value: opts.texScale ?? 1 };
  const uSway = { value: opts.sway ?? 0 };
  const uTintFrom = { value: opts.tintFrom ?? -1 };
  const uAnim = { value: opts.anim ?? 0 };
  const uFlicker = { value: opts.flicker ? 1 : 0 };
  const uWin = { value: new Vector4(...(opts.windows ?? [1, 1, 0.2, 0.2])) };
  m.userData.uRect = uRect;
  m.userData.uSway = uSway;
  const tiled = !!(opts.map && opts.rect);
  const win = tiled && !!opts.windows;
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uRect = uRect;
    sh.uniforms.uTexScale = uTexScale;
    sh.uniforms.uSway = uSway;
    sh.uniforms.uTintFrom = uTintFrom;
    sh.uniforms.uTime = shared.time;
    sh.uniforms.uWind = shared.wind;
    sh.uniforms.uAnim = uAnim;
    sh.uniforms.uFlicker = uFlicker;
    sh.uniforms.uCaustic = shared.caustic;
    sh.uniforms.uWin = uWin;
    sh.uniforms.uWinOn = shared.winOn;
    sh.uniforms.uNeon = shared.neon;
    sh.uniforms.uGradeTint = shared.gradeTint;
    sh.uniforms.uGradeSC = shared.gradeSC;
    sh.vertexShader = "attribute vec3 aPart;\nuniform float uSway, uTintFrom, uTime, uWind, uAnim, uFlicker;\nvarying vec3 vWP;\nvarying vec3 vWN;\nvarying vec2 vLP;\nvarying float vGlow;\n" + sh.vertexShader
      .replace("#include <begin_vertex>", `
        vec3 transformed = vec3(position);
        vLP = vec2(position.x + 0.5, position.y);
        #ifdef USE_INSTANCING
          float ph = instanceMatrix[3][0] * 0.61 + instanceMatrix[3][2] * 0.37;
        #else
          float ph = 0.0;
        #endif
        float swPh = uTime * 1.7 + ph;
        float swH = max(position.y - 0.25, 0.0);
        transformed.x += sin(swPh) * uSway * uWind * swH * swH;
        transformed.z += cos(swPh * 0.83) * uSway * uWind * 0.6 * swH * swH;
        float mv = aPart.z;
        float glowK = 1.0 + uFlicker * (sin(uTime * 9.1 + ph * 5.0) * 0.16 + sin(uTime * 23.7 + ph * 3.0) * 0.09);
        if (uAnim > 0.5 && mv > 0.0) {
          if (uAnim < 1.5) {
            // Flames lick: the tip sways and stretches.
            float f = sin(uTime * 13.0 + ph * 7.0 + position.x * 9.0) * 0.5 + sin(uTime * 21.0 + ph * 3.0) * 0.3;
            transformed.x += f * 0.03 * mv * position.y;
            transformed.z += cos(uTime * 11.0 + ph) * 0.02 * mv * position.y;
            transformed.y += f * 0.05 * mv * position.y;
          } else if (uAnim < 2.5) {
            float a = uTime * 2.2;
            vec2 q = vec2(transformed.x, transformed.y - 0.5);
            float cs = cos(a), sn = sin(a);
            transformed.xy = vec2(q.x * cs - q.y * sn, q.x * sn + q.y * cs) * (0.94 + 0.06 * sin(uTime * 3.0)) + vec2(0.0, 0.5);
          } else if (uAnim < 3.5) {
            float k = clamp(position.x + 0.42, 0.0, 1.0);
            transformed.z += sin(uTime * 4.0 + position.x * 7.0 + ph) * 0.07 * k * (0.6 + uWind * 0.5);
            transformed.x -= abs(sin(uTime * 2.0 + ph)) * 0.02 * k;
          } else {
            float jit = step(0.93, fract(sin(floor(uTime * 14.0) + ph) * 43758.5453));
            transformed.x += jit * 0.05;
            transformed.y += sin(uTime * 2.0 + ph) * 0.02;
            glowK *= 0.75 + 0.25 * sin(uTime * 30.0 + position.y * 40.0) + jit * 0.5;
          }
        }
        vGlow = aPart.y * glowK;
      `)
      .replace("#include <color_vertex>", `
        #if defined(USE_COLOR) || defined(USE_INSTANCING_COLOR)
          vColor = vec4(1.0);
        #endif
        #ifdef USE_COLOR
          vColor.rgb *= color;
        #endif
        #ifdef USE_INSTANCING_COLOR
          vColor.rgb *= mix(vec3(1.0), instanceColor.rgb, aPart.x * (uTintFrom < 0.0 ? 1.0 : step(uTintFrom, position.y)));
        #endif
      `)
      .replace("#include <project_vertex>", `#include <project_vertex>
        vec4 twp = vec4(transformed, 1.0);
        vec3 twn = objectNormal;
        #ifdef USE_INSTANCING
          twp = instanceMatrix * twp;
          twn = mat3(instanceMatrix) * twn;
        #endif
        twp = modelMatrix * twp;
        vWP = twp.xyz;
        vWN = mat3(modelMatrix) * twn;
      `);
    sh.fragmentShader = "uniform vec4 uRect, uWin;\nuniform float uTexScale, uCaustic, uTime, uWinOn, uNeon;\nvarying vec3 vWP;\nvarying vec3 vWN;\nvarying vec2 vLP;\nvarying float vGlow;\nvec3 winEm = vec3(0.0);\n" + sh.fragmentShader
      .replace(
        "#include <map_fragment>",
        tiled && opts.local
          ? `
        #ifdef USE_MAP
          vec2 luv = clamp(vLP, 0.002, 0.998);
          diffuseColor *= texture2D(map, uRect.xy + luv * uRect.zw);
        #endif`
          : tiled
          ? `
        #ifdef USE_MAP
          vec3 an = abs(vWN);
          vec2 tuv;
          if (an.y >= an.x && an.y >= an.z) tuv = vec2(vWP.x, -vWP.z);
          else if (an.x >= an.z) tuv = vec2(vWP.z, vWP.y);
          else tuv = vec2(vWP.x, vWP.y);
          vec2 wuv = tuv;
          tuv *= uTexScale;
          vec2 auv = uRect.xy + fract(tuv) * uRect.zw;
          vec4 sampledDiffuseColor = textureGrad(map, auv, dFdx(tuv) * uRect.zw, dFdy(tuv) * uRect.zw);
          diffuseColor *= sampledDiffuseColor;
          ${win ? `
          if (an.y < 0.5) {
            vec2 wc = wuv * uWin.xy;
            vec2 cid = floor(wc);
            vec2 f = fract(wc);
            float inW = step(uWin.z, f.x) * step(f.x, 1.0 - uWin.z) * step(uWin.w, f.y) * step(f.y, 1.0 - uWin.w) * step(0.6, vWP.y);
            float hh = fract(sin(dot(cid + floor(vWP.xz * 0.37 + 0.5) * 7.0, vec2(12.9898, 78.233))) * 43758.5453);
            vec3 warm = mix(vec3(1.0, 0.78, 0.45), vec3(0.85, 0.92, 1.0), step(0.8, fract(hh * 13.0)));
            vec3 neon = mix(vec3(0.25, 0.9, 1.0), vec3(1.0, 0.3, 0.8), step(0.5, fract(hh * 7.0)));
            vec3 wcol = mix(warm, neon, uNeon * step(0.7, fract(hh * 3.0)));
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.1, 0.13, 0.17), inW * 0.85);
            winEm = wcol * wcol * inW * step(0.42, hh) * uWinOn * 0.9;
          }` : ""}
        #endif`
          : "#include <map_fragment>",
      )
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
        totalEmissiveRadiance += diffuseColor.rgb * vGlow + winEm;`)
      .replace("#include <opaque_fragment>", `
        if (uCaustic > 0.0) {
          vec2 cp = vWP.xz * 1.3;
          float c1 = sin(cp.x * 2.1 + uTime * 1.1 + sin(cp.y * 1.7 + uTime * 0.8));
          float c2 = sin(cp.y * 2.4 - uTime * 0.9 + sin(cp.x * 1.3 - uTime * 0.6));
          float cc = pow(1.0 - abs(c1 * c2), 6.0);
          outgoingLight += diffuseColor.rgb * cc * uCaustic * clamp(vWN.y, 0.0, 1.0);
        }
        #include <opaque_fragment>`);
  };
  const key = (tiled ? (opts.local ? "ck-local" : win ? "ck-win" : "ck-tiled") : "ck-plain") + "2";
  m.customProgramCacheKey = () => key;
  return m;
}

const SKY_VERT = `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = p;
}`;
const SKY_FRAG = `
uniform vec3 uTop, uHorizon, uSunDir, uSunCol, uMoonDir;
uniform float uSunSize, uStars, uMoon, uFlash, uStarsBelow;
varying vec3 vDir;
float h3(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
void main() {
  vec3 d = normalize(vDir);
  float t = clamp(d.y, 0.0, 1.0);
  vec3 col = mix(uHorizon, uTop, pow(t, 0.55));
  if (uStarsBelow > 0.5) col = mix(uHorizon, uTop, pow(abs(d.y), 0.55));
  float s = max(dot(d, normalize(uSunDir)), 0.0);
  col += uSunCol * (pow(s, 8.0) * 0.25 + pow(s, 64.0) * 0.6) * uSunSize;
  col += uSunCol * smoothstep(0.9993, 0.9997, s) * 3.0 * uSunSize;
  if (uStars > 0.0) {
    vec3 cell = floor(d * 220.0);
    float st = step(0.9965, h3(cell));
    float above = uStarsBelow > 0.5 ? 1.0 : smoothstep(0.02, 0.25, d.y);
    vec3 tint = mix(vec3(1.0), vec3(0.7, 0.8, 1.0), h3(cell + 3.0));
    col += tint * st * uStars * above * (0.6 + 0.4 * h3(cell + 7.0));
    if (uStarsBelow > 0.5) {
      // A faint nebula band, so open space isn't flat black.
      float band = exp(-pow(dot(d, normalize(vec3(0.3, 0.6, -0.74))) * 3.2, 2.0));
      // Smooth wisps (sines, no cells: cell noise reads as facets on the dome).
      float wisp = 0.5 + 0.5 * sin(d.x * 7.0 + sin(d.z * 5.0) * 2.0) * sin(d.y * 9.0 + sin(d.x * 6.0) * 1.5);
      col += mix(vec3(0.05, 0.03, 0.12), vec3(0.16, 0.06, 0.2), wisp) * band * (0.5 + 0.5 * wisp);
    }
  }
  if (uMoon > 0.0) {
    float m = dot(d, normalize(uMoonDir));
    col += vec3(0.85, 0.9, 1.0) * (smoothstep(0.9985, 0.999, m) * 1.8 + pow(max(m, 0.0), 300.0) * 0.35 + pow(max(m, 0.0), 24.0) * 0.08) * uMoon;
  }
  col += vec3(uFlash);
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const WATER_VERT = `
attribute float aDeep;
varying vec3 vWP;
varying float vDeep;
#include <common>
#include <fog_pars_vertex>
void main() {
  vDeep = aDeep;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWP = wp.xyz;
  vec4 mvPosition = viewMatrix * wp;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;
const WATER_FRAG = `
uniform float uTime, uSize, uOpacity, uFoam, uFoamLight;
uniform vec3 uShallow, uDeep, uSky, uSunDir, uSunCol;
uniform sampler2D uShore;
varying vec3 vWP;
varying float vDeep;
#include <common>
#include <fog_pars_fragment>
float wv(vec2 p) {
  return sin(p.x * 1.7 + uTime * 1.3) * 0.5 + sin(p.y * 2.3 - uTime * 1.1) * 0.35
       + sin((p.x + p.y) * 3.1 + uTime * 2.0) * 0.2 + sin((p.x - p.y) * 5.3 - uTime * 2.7) * 0.12;
}
void main() {
  vec2 p = vWP.xz;
  float e = 0.06;
  float dx = (wv(p + vec2(e, 0.0)) - wv(p - vec2(e, 0.0))) / (2.0 * e);
  float dz = (wv(p + vec2(0.0, e)) - wv(p - vec2(0.0, e))) / (2.0 * e);
  vec3 n = normalize(vec3(-dx * 0.07, 1.0, -dz * 0.07));
  vec3 V = normalize(cameraPosition - vWP);
  float fres = pow(1.0 - max(dot(n, V), 0.0), 3.0);
  vec3 base = mix(uShallow, uDeep, vDeep);
  vec3 col = mix(base, uSky, 0.1 + 0.42 * fres);
  vec3 H = normalize(normalize(uSunDir) + V);
  col += uSunCol * pow(max(dot(n, H), 0.0), 140.0) * 1.2;
  float shore = texture2D(uShore, (vWP.xz + 0.5) / (uSize + 1.0)).r;
  float ripple = 0.5 + 0.5 * sin(vWP.x * 5.0 + uTime * 1.9) * sin(vWP.z * 4.3 - uTime * 1.6);
  float foam = smoothstep(0.7, 1.0, shore + (ripple - 0.5) * 0.35 * shore) * uFoam;
  col = mix(col, vec3(0.86, 0.92, 0.96) * uFoamLight, foam * 0.55);
  gl_FragColor = vec4(col, clamp(mix(uOpacity, 1.0, foam * 0.6 + fres * 0.35), 0.0, 1.0));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}`;

// Weather and ambient motes: one Points cloud each, wrapped in a box around the camera. The same
// shader draws snow, ash, leaves, sand streaks, embers, bubbles, fireflies… from a few uniforms.
const WEATHER_VERT = `
uniform float uTime, uFall, uBox, uHeight, uSize, uPR, uWobble, uFlicker;
uniform vec3 uCam, uWind;
varying float vSeed;
varying float vFl;
#include <common>
#include <fog_pars_vertex>
void main() {
  vec3 p = position * vec3(uBox, uHeight, uBox);
  float sp = 0.8 + 0.4 * fract(position.x * 37.0);
  p.y -= uTime * uFall * sp;
  p.xz += uWind.xz * uTime * sp;
  p.x += sin(uTime * 1.3 + position.z * 40.0) * uWobble;
  p.z += cos(uTime * 1.1 + position.x * 30.0) * uWobble;
  p.y += sin(uTime * 0.9 + position.y * 25.0) * uWobble * 0.4;
  vec3 hb = vec3(uBox, uHeight, uBox) * 0.5;
  p = mod(p - uCam + hb, vec3(uBox, uHeight, uBox)) + uCam - hb;
  vSeed = fract(position.y * 91.7 + position.z * 13.1);
  vFl = 1.0 - uFlicker * (0.5 + 0.5 * sin(uTime * (1.5 + vSeed * 3.0) + vSeed * 40.0));
  vec4 mvPosition = viewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  gl_PointSize = uSize * uPR * (0.7 + 0.6 * vSeed) / max(-mvPosition.z, 0.5);
  #include <fog_vertex>
}`;
const WEATHER_FRAG = `
uniform float uShape, uOpacity, uAdd, uTime;
uniform vec3 uColor, uColor2;
varying float vSeed;
varying float vFl;
#include <common>
#include <fog_pars_fragment>
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float a;
  if (uShape < 0.5) a = smoothstep(0.5, 0.15, length(c));
  else if (uShape < 1.5) a = smoothstep(0.06, 0.0, abs(c.x)) * smoothstep(0.5, 0.2, abs(c.y));
  else if (uShape < 2.5) a = smoothstep(0.08, 0.0, abs(c.y)) * smoothstep(0.5, 0.1, abs(c.x));
  else if (uShape < 3.5) {
    float an = vSeed * 6.283 + uTime * (0.5 + vSeed * 2.0);
    vec2 r = mat2(cos(an), -sin(an), sin(an), cos(an)) * c;
    a = smoothstep(0.5, 0.38, length(r * vec2(1.0, 2.6)));
  } else {
    float d = length(c);
    a = smoothstep(0.5, 0.42, d) * (0.3 + 0.7 * smoothstep(0.28, 0.44, d));
  }
  a *= uOpacity * vFl;
  if (a < 0.02) discard;
  gl_FragColor = vec4(mix(uColor, uColor2, vSeed), a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #ifdef USE_FOG
    float ff = smoothstep(fogNear, fogFar, vFogDepth);
    gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, ff * (1.0 - uAdd));
    gl_FragColor.a *= 1.0 - ff * uAdd;
  #endif
}`;

// Rain: one instanced quad per drop, stretched along its fall direction and turned to face the
// camera, so drops read as streaks (wider far away so they stay at least a pixel or so).
const RAIN_VERT = `
attribute vec2 corner;
attribute vec3 aSeed;
uniform float uTime, uFall, uBox, uHeight, uLen, uWidth;
uniform vec3 uCam, uWind;
varying float vA;
#include <common>
#include <fog_pars_vertex>
void main() {
  float sp = 0.8 + 0.4 * fract(aSeed.x * 37.0 + aSeed.z * 11.0);
  vec3 vel = vec3(uWind.x, -uFall * sp, uWind.z);
  vec3 box = vec3(uBox, uHeight, uBox);
  vec3 p = aSeed * box + vel * uTime;
  p = mod(p - uCam + box * 0.5, box) + uCam - box * 0.5;
  vec3 tail = p - normalize(vel) * uLen * sp;
  vec4 a = viewMatrix * vec4(p, 1.0);
  vec4 b = viewMatrix * vec4(tail, 1.0);
  vec4 mvPosition = mix(a, b, corner.y);
  vec3 side = normalize(cross(b.xyz - a.xyz, mvPosition.xyz) + vec3(1e-5));
  float depth = max(-mvPosition.z, 0.0);
  mvPosition.xyz += side * corner.x * uWidth * (1.0 + depth * 0.12);
  vA = (1.0 - corner.y * 0.85) * smoothstep(0.25, 0.9, depth) * (1.0 - smoothstep(uBox * 0.3, uBox * 0.5, depth) * 0.6);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;
const RAIN_FRAG = `
uniform vec3 uColor;
uniform float uOpacity;
varying float vA;
#include <common>
#include <fog_pars_fragment>
void main() {
  gl_FragColor = vec4(uColor, vA * uOpacity);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}`;

// Effect particles: world-sized soft dots (uScale = pixels per unit at distance 1).
const FX_VERT = `
attribute float aSize;
attribute float aAlpha;
attribute vec3 aColor;
uniform float uScale;
varying vec3 vColor;
varying float vAlpha;
void main() {
  vColor = aColor;
  vAlpha = aAlpha;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = min(aSize * uScale / max(-mv.z, 0.3), 320.0);
}`;
const FX_FRAG = `
uniform float uSoft;
varying vec3 vColor;
varying float vAlpha;
void main() {
  float d = length(gl_PointCoord - 0.5);
  float a = smoothstep(0.5, uSoft, d) * vAlpha;
  if (a < 0.01) discard;
  gl_FragColor = vec4(vColor, a);
}`;

// Glow billboards for every lit prop: one instanced batch, flicker in the vertex shader.
const GLOW_VERT = `
attribute vec2 corner;
attribute vec3 aPos;
attribute vec3 aCol;
attribute vec2 aSF;
uniform float uTime;
varying vec2 vUv;
varying vec3 vCol;
#include <common>
#include <fog_pars_vertex>
void main() {
  float ph = aPos.x * 1.7 + aPos.z * 2.3;
  float fl = 1.0 + aSF.y * (sin(uTime * 9.0 + ph) * 0.14 + sin(uTime * 23.0 + ph * 2.0) * 0.08);
  vec4 mvPosition = viewMatrix * vec4(aPos, 1.0);
  mvPosition.xy += corner * aSF.x * fl;
  mvPosition.z += 0.25;
  vUv = corner;
  vCol = aCol * fl;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;
const GLOW_FRAG = `
uniform float uI;
varying vec2 vUv;
varying vec3 vCol;
#include <common>
#include <fog_pars_fragment>
void main() {
  float d = length(vUv);
  float a = pow(max(0.0, 1.0 - d), 2.2) * uI;
  if (a < 0.005) discard;
  gl_FragColor = vec4(vCol, a);
  #include <colorspace_fragment>
  #ifdef USE_FOG
    gl_FragColor.a *= 1.0 - smoothstep(fogNear, fogFar, vFogDepth);
  #endif
}`;

// ---------------------------------------------------------------------------------------------
// Time of day, weather and style.

interface Env {
  top: Color;
  horizon: Color;
  fog: Color;
  sunCol: Color;
  sunI: number;
  sunDir: Vector3;
  hemiSky: Color;
  hemiGround: Color;
  hemiI: number;
  torch: number;
  stars: number;
  moon: number;
  sunSize: number;
  fogNear: number;
  fogFar: number;
  wind: number;
  water: Color;
  caustic: number;
  winOn: number;
}

const TIME_LOOK: Record<TimeOfDay, { top: string; horizon: string; sun: string; sunI: number; dir: [number, number, number]; hs: string; hg: string; hi: number; torch: number; stars: number; moon: number; sunSize: number; water: string }> = {
  dawn: { top: "#5d6fb0", horizon: "#f2b48c", sun: "#ffbb88", sunI: 1.9, dir: [1, 0.22, -0.35], hs: "#c4b8dc", hg: "#5a4a3c", hi: 1.0, torch: 0, stars: 0.15, moon: 0, sunSize: 1, water: "#3a6f9a" },
  day: { top: "#3b7ddb", horizon: "#c4e2f6", sun: "#fff3dd", sunI: 2.6, dir: [0.45, 1, 0.55], hs: "#d4e9ff", hg: "#6c5c44", hi: 1.25, torch: 0, stars: 0, moon: 0, sunSize: 0.6, water: "#2f78b8" },
  dusk: { top: "#33386e", horizon: "#f08a52", sun: "#ff8a4c", sunI: 1.7, dir: [-1, 0.16, 0.3], hs: "#c49a94", hg: "#3c2c2c", hi: 0.85, torch: 1.2, stars: 0.08, moon: 0, sunSize: 1, water: "#35577e" },
  // Moonlit: a cool blue key light from the moon (dir = where the moon hangs) and a readable fill.
  night: { top: "#081028", horizon: "#22304f", sun: "#a8bcff", sunI: 0.95, dir: [-0.5, 0.42, -0.76], hs: "#6f86c4", hg: "#1c2232", hi: 0.95, torch: 5, stars: 1, moon: 1, sunSize: 0, water: "#1c3a60" },
};

/** Fog tint by time of day (fog weather). */
const FOG_TINT: Record<TimeOfDay, string> = { dawn: "#cdbfae", day: "#c4cbd0", dusk: "#a8908a", night: "#283044" };

const DEFAULT_STYLE = styleFor();
const DEFAULT_MOOD = moodFor();

function envFor(time: TimeOfDay, weather: Weather, indoor: boolean, drawDistance: number, mapSize: number, marshy = false, style: Style = DEFAULT_STYLE): Env {
  const L = TIME_LOOK[time] ?? TIME_LOOK.day;
  const far0 = Number.isFinite(drawDistance) ? drawDistance : Math.max(70, mapSize * 1.4);
  const e: Env = {
    top: new Color(L.top),
    horizon: new Color(L.horizon),
    fog: new Color(L.horizon),
    sunCol: new Color(L.sun),
    sunI: L.sunI,
    sunDir: new Vector3(...L.dir).normalize(),
    hemiSky: new Color(L.hs),
    hemiGround: new Color(L.hg),
    hemiI: L.hi,
    torch: L.torch,
    stars: L.stars,
    moon: L.moon,
    sunSize: L.sunSize,
    fogNear: far0 * 0.3,
    fogFar: far0,
    wind: 0.5,
    water: new Color(L.water),
    caustic: 0,
    winOn: time === "night" ? 1 : time === "dusk" ? 0.6 : time === "dawn" ? 0.25 : 0,
  };
  if (time === "night") e.fogFar = Math.min(e.fogFar, 55), e.fogNear = 8;
  const night = time === "night";
  const space = style.id === "space";
  // The style's own sky, still shaded by the time of day.
  if (style.sky) {
    const z = new Color(style.sky.zenith), h = new Color(style.sky.horizon);
    if (!style.stars) {
      const dim = night ? 0.3 : time === "day" ? 1 : 0.75;
      z.multiplyScalar(dim); h.multiplyScalar(dim);
      if (time === "dawn" || time === "dusk") { z.lerp(e.top, 0.3); h.lerp(e.horizon, 0.35); }
      if (night) { z.lerp(e.top, 0.5); h.lerp(e.horizon, 0.5); }
    }
    e.top.copy(z); e.horizon.copy(h);
    e.hemiSky.lerp(h, 0.3);
  }
  if (style.neon) e.winOn = Math.max(e.winOn, 1);
  if (space) {
    e.stars = 1; e.moon = 0; e.sunCol.set("#fff8f0"); e.sunI = 2.4; e.sunSize = 0.5; e.sunDir.set(0.6, 0.5, -0.4).normalize();
    e.hemiSky.set("#7080a0"); e.hemiGround.set("#202430"); e.hemiI = 0.75;
  } else if (style.stars) e.stars = Math.max(e.stars, 0.8);
  if (style.id === "infernal") { e.sunCol.lerp(new Color("#ff6a3a"), 0.6); e.hemiGround.set("#5a1a0a"); }
  if (style.underwater) {
    e.sunCol.set("#9fe0ff"); e.sunI *= 0.6; e.sunSize = 0; e.moon = 0; e.stars = 0;
    e.hemiSky.set(night ? "#1a4a6a" : "#5ab8d8"); e.hemiGround.set("#0a2a3a");
    e.caustic = night ? 0.25 : 0.8;
  }

  const grey = new Color(night ? "#2a3244" : "#8a929c");
  if (weather === "rain" || weather === "storm") {
    const k = weather === "storm" ? 0.75 : 0.6;
    e.top.lerp(grey, k); e.horizon.lerp(grey, k); e.fog.lerp(grey, k);
    if (weather === "storm" && !night) { e.top.multiplyScalar(0.6); e.horizon.multiplyScalar(0.7); e.fog.multiplyScalar(0.7); }
    // Overcast dims the sun a lot, the moon less (night has to stay readable); fill light stays.
    e.sunI *= night ? 0.6 : weather === "storm" ? 0.25 : 0.4;
    e.hemiI *= night ? 1 : 0.85;
    e.stars = 0; e.moon *= 0.6; e.sunSize = 0;
    e.fogFar *= weather === "storm" ? 0.5 : 0.65;
    e.fogNear = Math.min(e.fogNear, e.fogFar * 0.2);
    e.wind = weather === "storm" ? 2.2 : 1.2;
  } else if (weather === "fog") {
    const f = new Color(FOG_TINT[time] ?? FOG_TINT.day);
    if (marshy) f.lerp(new Color(night ? "#1e2a22" : "#8f9c78"), 0.45);
    e.top.lerp(f, 0.8); e.horizon.lerp(f, 0.92); e.fog.copy(e.horizon);
    // Light comes from the fog itself: fill takes its colour.
    e.hemiSky.lerp(f, 0.6);
    // The sun still shows as a soft bright patch through the fog.
    e.sunI *= 0.55; e.stars = 0; e.moon *= 0.4; e.sunSize = night ? 0 : 0.55;
    e.hemiI *= 1.08;
    e.fogNear = 1.5; e.fogFar = Math.min(e.fogFar, 24);
    e.wind = 0.3;
  } else if (weather === "snow" || weather === "blizzard") {
    const s = new Color(night ? "#2a3040" : "#dfe6ee");
    const k = weather === "blizzard" ? 0.9 : 0.55;
    e.top.lerp(s, k); e.horizon.lerp(s, Math.min(1, k + 0.15)); e.fog.copy(e.horizon);
    e.sunI *= weather === "blizzard" ? 0.35 : 0.6; e.stars *= 0.3; e.sunSize *= 0.4;
    if (weather === "blizzard") { e.stars = 0; e.hemiSky.lerp(s, 0.5); e.hemiI *= 1.1; e.fogNear = 1; e.fogFar = Math.min(e.fogFar, 16); e.wind = 2.6; }
    else { e.fogFar *= 0.5; e.fogNear = Math.min(e.fogNear, 6); e.wind = 0.8; }
  } else if (weather === "sandstorm") {
    const s = new Color(night ? "#4a3a28" : "#d2a868");
    e.top.lerp(s, 0.85); e.horizon.lerp(s, 0.95); e.hemiSky.lerp(s, 0.6);
    e.sunI *= 0.45; e.stars = 0; e.moon *= 0.3; e.sunSize = night ? 0 : 0.4; e.sunCol.lerp(new Color("#ffc080"), 0.5);
    e.fogNear = 0.5; e.fogFar = Math.min(e.fogFar, 18); e.wind = 2.8;
  } else if (weather === "ash") {
    const s = new Color(night ? "#2a2422" : "#6a605a");
    e.top.lerp(s, 0.8); e.horizon.lerp(new Color(night ? "#3a2a22" : "#9a6a4a"), 0.75); e.hemiSky.lerp(s, 0.5);
    e.sunCol.lerp(new Color("#ff8a50"), 0.6); e.sunI *= 0.45; e.stars = 0; e.sunSize *= 0.5;
    e.fogFar *= 0.55; e.fogNear = Math.min(e.fogNear, 5); e.wind = 0.6;
  } else if (weather === "wind") {
    e.wind = 2.6; e.fogFar *= 0.85;
    e.horizon.lerp(new Color("#d8cdb4"), 0.2);
  } else if (weather === "leaves") {
    e.wind = 1.3;
    e.horizon.lerp(new Color("#f0c890"), 0.15);
  } else if (weather === "embers") {
    e.horizon.lerp(new Color("#ff7a3a"), night ? 0.25 : 0.35); e.wind = 0.9;
    e.hemiGround.lerp(new Color("#6a2a10"), 0.4);
  } else if (weather === "spores") {
    const s = new Color(night ? "#1a2a20" : "#a8c89a");
    e.horizon.lerp(s, 0.5); e.top.lerp(s, 0.2); e.hemiSky.lerp(s, 0.3);
    e.fogFar *= 0.7; e.fogNear = Math.min(e.fogNear, 6); e.wind = 0.3;
  }
  e.fog.copy(e.horizon);
  // Style fog: its own colour (shaded by time) and density.
  if (style.fog) {
    const f = new Color(style.fog);
    if (!style.stars) f.multiplyScalar(night ? 0.3 : time === "day" ? 1 : 0.75);
    const k = weather === "clear" ? 0.75 : 0.4;
    e.fog.lerp(f, k);
    if (style.underwater) e.horizon.copy(e.fog);
  }
  if (style.fogDensity && style.fogDensity !== 1) {
    e.fogFar = Math.max(8, e.fogFar / style.fogDensity);
    e.fogNear = Math.min(e.fogNear / style.fogDensity, e.fogFar * 0.5);
  }
  if (style.underwater) { e.fogNear = Math.min(e.fogNear, 1.5); e.fogFar = Math.min(e.fogFar, 30); e.wind = 0.6; }
  if (indoor) {
    e.top.set("#000000"); e.horizon.set("#000000"); e.fog.set(style.underwater ? "#04161e" : "#050403");
    e.hemiSky.set("#a08a70"); e.hemiGround.set("#1a1410"); e.hemiI = 0.35;
    e.sunI = 0.25; e.sunCol.set("#ffd2a0"); e.sunDir.set(0.3, 1, 0.2).normalize();
    e.torch = 9; e.stars = 0; e.moon = 0; e.sunSize = 0;
    e.fogNear = 3; e.fogFar = Math.min(22, far0);
    e.wind = 0;
    e.winOn = style.neon ? 1 : 0.6;
    e.caustic *= 0.4;
    if (style.neon) { e.hemiSky.set("#8a90b0"); e.torch = 6; }
  }
  return e;
}

function lerpEnv(a: Env, b: Env, k: number) {
  a.top.lerp(b.top, k); a.horizon.lerp(b.horizon, k); a.fog.lerp(b.fog, k);
  a.sunCol.lerp(b.sunCol, k); a.sunI += (b.sunI - a.sunI) * k; a.sunDir.lerp(b.sunDir, k).normalize();
  a.hemiSky.lerp(b.hemiSky, k); a.hemiGround.lerp(b.hemiGround, k); a.hemiI += (b.hemiI - a.hemiI) * k;
  a.torch += (b.torch - a.torch) * k; a.stars += (b.stars - a.stars) * k; a.moon += (b.moon - a.moon) * k;
  a.sunSize += (b.sunSize - a.sunSize) * k; a.fogNear += (b.fogNear - a.fogNear) * k; a.fogFar += (b.fogFar - a.fogFar) * k;
  a.wind += (b.wind - a.wind) * k; a.water.lerp(b.water, k); a.caustic += (b.caustic - a.caustic) * k; a.winOn += (b.winOn - a.winOn) * k;
}

function cloneEnv(e: Env): Env {
  return { ...e, top: e.top.clone(), horizon: e.horizon.clone(), fog: e.fog.clone(), sunCol: e.sunCol.clone(), sunDir: e.sunDir.clone(), hemiSky: e.hemiSky.clone(), hemiGround: e.hemiGround.clone(), water: e.water.clone() };
}

// Particles: weather and the style's ambient motes share one shader (see WEATHER_*).
interface PCfg {
  share: number;
  fall: number;
  wind: [number, number];
  wobble: number;
  size: number;
  color: string;
  color2: string;
  opacity: number;
  /** 0 soft dot, 1 vertical streak, 2 horizontal streak, 3 leaf/flake, 4 bubble ring. */
  shape: number;
  add?: boolean;
  flicker?: number;
  box?: number;
  height?: number;
}
const PARTICLES: Record<string, PCfg> = {
  snow: { share: 0.7, fall: 1.3, wind: [0.6, 0.6], wobble: 0.4, size: 9, color: "#ffffff", color2: "#eef4ff", opacity: 0.95, shape: 0 },
  blizzard: { share: 1, fall: 3.2, wind: [6, 2.2], wobble: 0.3, size: 8, color: "#ffffff", color2: "#e8f0ff", opacity: 0.9, shape: 0 },
  sandstorm: { share: 0.9, fall: 0.4, wind: [9, 3], wobble: 0.25, size: 28, color: "#d8b878", color2: "#b08a52", opacity: 0.5, shape: 2 },
  ash: { share: 0.6, fall: 0.7, wind: [0.5, 0.3], wobble: 0.5, size: 10, color: "#8a8580", color2: "#4a4644", opacity: 0.85, shape: 3 },
  wind: { share: 0.35, fall: 0.2, wind: [8, 2], wobble: 0.3, size: 22, color: "#d8d0b8", color2: "#a89878", opacity: 0.35, shape: 2 },
  leaves: { share: 0.25, fall: 0.9, wind: [1.6, 0.6], wobble: 1, size: 16, color: "#d8752a", color2: "#c8a82a", opacity: 0.95, shape: 3 },
  embers: { share: 0.3, fall: -1, wind: [0.6, 0.3], wobble: 0.6, size: 8, color: "#ffb040", color2: "#ff5a1a", opacity: 1, shape: 0, add: true, flicker: 0.7 },
  spores: { share: 0.2, fall: -0.12, wind: [0.2, 0.1], wobble: 0.8, size: 10, color: "#c8ff8a", color2: "#7ad8a0", opacity: 0.75, shape: 0, add: true, flicker: 0.5 },
  // Ambient (style) motes: sparser, and some live near the ground.
  fireflies: { share: 0.05, fall: 0, wind: [0.1, 0.05], wobble: 1.2, size: 9, color: "#e8ff7a", color2: "#a8ff5a", opacity: 1, shape: 0, add: true, flicker: 1, box: 20, height: 5 },
  "a-embers": { share: 0.1, fall: -0.8, wind: [0.4, 0.2], wobble: 0.6, size: 7, color: "#ffb040", color2: "#ff5a1a", opacity: 1, shape: 0, add: true, flicker: 0.7 },
  bubbles: { share: 0.1, fall: -1.3, wind: [0.1, 0.05], wobble: 0.3, size: 12, color: "#d8f4ff", color2: "#a8d8f0", opacity: 0.75, shape: 4 },
  dust: { share: 0.1, fall: 0.05, wind: [0.35, 0.1], wobble: 0.5, size: 5, color: "#e8dcc0", color2: "#c8b89a", opacity: 0.45, shape: 0 },
  motes: { share: 0.08, fall: -0.05, wind: [0.1, 0.05], wobble: 0.6, size: 6, color: "#fff6d0", color2: "#cfe6ff", opacity: 0.8, shape: 0, add: true, flicker: 0.5 },
  snowfall: { share: 0.3, fall: 1.1, wind: [0.4, 0.4], wobble: 0.4, size: 8, color: "#ffffff", color2: "#eef4ff", opacity: 0.85, shape: 0 },
  "a-ash": { share: 0.25, fall: 0.6, wind: [0.4, 0.2], wobble: 0.5, size: 9, color: "#8a8580", color2: "#4a4644", opacity: 0.75, shape: 3 },
};

// ---------------------------------------------------------------------------------------------
// Ground art.

/** Tiles whose own art is a top-down picture of something the 3-D view builds (a tree, water). */
const BORROW = new Set(["forest", "water", "deep", "bridge", "jungle"]);
const NOT_GROUND = new Set(["void", "wall", "building", "door", "forest", "water", "deep", "bridge", "lava", "mountain", "jungle", "tower", "hull", "glass", "machine", "shelf", "pillar", "space", "pit", "cliff"]);

/**
 * The tile art each tile's ground is drawn with. Forest floors borrow the ground around them (the
 * forest art is a drawing of trees, which would show as dark squares under the 3-D trees); river and
 * lake beds borrow the bank's ground at the shore (so the bank runs down into the water) and are
 * mud further out.
 */
function groundArt(w: WorldModel): string[] {
  const S = w.size;
  const out = w.ground.slice();
  for (let z = 0; z < S; z++) for (let x = 0; x < S; x++) {
    const g = w.ground[z * S + x];
    if (!BORROW.has(g)) continue;
    const wet = g !== "forest" && g !== "jungle";
    const counts = new Map<string, number>();
    const R = wet ? 1 : 3;
    for (let dz = -R; dz <= R; dz++) for (let dx = -R; dx <= R; dx++) {
      const nx = x + dx, nz = z + dz;
      if (nx < 0 || nz < 0 || nx >= S || nz >= S) continue;
      const n = w.ground[nz * S + nx];
      if (NOT_GROUND.has(n)) continue;
      counts.set(n, (counts.get(n) ?? 0) + 1);
    }
    let best = wet ? (w.style?.underwater ? "seabed" : "dirt") : g === "jungle" ? "mud" : "grass", bc = 0;
    for (const [n, c] of counts) if (c > bc) { best = n; bc = c; }
    out[z * S + x] = best;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Canvas textures.

function canvasTex(cv: HTMLCanvasElement, pixel = false) {
  const t = new CanvasTexture(cv);
  t.colorSpace = SRGBColorSpace;
  if (pixel) {
    t.magFilter = NearestFilter;
    t.minFilter = LinearMipmapLinearFilter;
  }
  return t;
}

function blobTexture() {
  const cv = document.createElement("canvas");
  cv.width = cv.height = 64;
  const c = cv.getContext("2d")!;
  const g = c.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, "rgba(0,0,0,0.55)");
  g.addColorStop(0.6, "rgba(0,0,0,0.3)");
  g.addColorStop(1, "rgba(0,0,0,0)");
  c.fillStyle = g;
  c.fillRect(0, 0, 64, 64);
  return canvasTex(cv);
}

/** A soft round white glow (flares, token auras). */
function flareTexture() {
  const cv = document.createElement("canvas");
  cv.width = cv.height = 64;
  const c = cv.getContext("2d")!;
  const g = c.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.25, "rgba(255,255,255,0.55)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  c.fillStyle = g;
  c.fillRect(0, 0, 64, 64);
  return canvasTex(cv);
}

/** Bright in the middle, fading at both ends (light beams, god rays). */
function beamTexture() {
  const cv = document.createElement("canvas");
  cv.width = 8;
  cv.height = 64;
  const c = cv.getContext("2d")!;
  const g = c.createLinearGradient(0, 0, 0, 64);
  g.addColorStop(0, "rgba(255,255,255,0)");
  g.addColorStop(0.3, "rgba(255,255,255,0.8)");
  g.addColorStop(0.85, "rgba(255,255,255,1)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  c.fillStyle = g;
  c.fillRect(0, 0, 8, 64);
  return canvasTex(cv);
}

function glowTexture() {
  const cv = document.createElement("canvas");
  cv.width = cv.height = 64;
  const c = cv.getContext("2d")!;
  const g = c.createLinearGradient(0, 0, 64, 0);
  g.addColorStop(0, "rgba(255,255,255,0)");
  g.addColorStop(0.15, "rgba(255,255,255,1)");
  g.addColorStop(0.85, "rgba(255,255,255,1)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  c.fillStyle = g;
  c.fillRect(0, 0, 64, 64);
  c.globalCompositeOperation = "destination-in";
  const v = c.createLinearGradient(0, 0, 0, 64);
  v.addColorStop(0, "rgba(255,255,255,0)");
  v.addColorStop(0.15, "rgba(255,255,255,1)");
  v.addColorStop(0.85, "rgba(255,255,255,1)");
  v.addColorStop(1, "rgba(255,255,255,0)");
  c.fillStyle = v;
  c.fillRect(0, 0, 64, 64);
  return canvasTex(cv);
}

function textTexture(text: string, color: string, size: number, w: number, h: number) {
  const cv = document.createElement("canvas");
  cv.width = w;
  cv.height = h;
  const c = cv.getContext("2d")!;
  let font = size;
  c.font = `bold ${font}px system-ui, sans-serif`;
  while (font > 12 && c.measureText(text).width > w - 16) c.font = `bold ${(font -= 2)}px system-ui, sans-serif`;
  c.textAlign = "center";
  c.textBaseline = "middle";
  c.lineWidth = Math.max(4, font / 4);
  c.lineJoin = "round";
  c.strokeStyle = "rgba(0,0,0,0.85)";
  c.strokeText(text, w / 2, h / 2);
  c.fillStyle = color;
  c.fillText(text, w / 2, h / 2);
  const t = canvasTex(cv);
  t.minFilter = LinearFilter;
  t.generateMipmaps = false;
  return t;
}

/** A speech bubble: "..." for talk, "!" for a shout. */
function bubbleTexture(shout = false) {
  const cv = document.createElement("canvas");
  cv.width = 64;
  cv.height = 48;
  const c = cv.getContext("2d")!;
  c.fillStyle = shout ? "#fff4c8" : "#fff";
  c.strokeStyle = "#111";
  c.lineWidth = 3;
  c.beginPath();
  if (shout) {
    // Jagged burst.
    const pts = 14;
    for (let i = 0; i <= pts; i++) {
      const a = (i / pts) * Math.PI * 2, r = i % 2 ? 13 : 20;
      const x = 32 + Math.cos(a) * r * 1.45, y = 19 + Math.sin(a) * r * 0.85;
      if (i) c.lineTo(x, y); else c.moveTo(x, y);
    }
    c.closePath();
  } else {
    c.roundRect(4, 4, 56, 30, 10);
    c.moveTo(24, 34);
    c.lineTo(30, 44);
    c.lineTo(36, 34);
  }
  c.fill();
  c.stroke();
  c.fillStyle = shout ? "#c81e1e" : "#111";
  if (shout) {
    c.fillRect(29, 8, 6, 15);
    c.fillRect(29, 26, 6, 5);
  } else for (const x of [20, 32, 44]) { c.beginPath(); c.arc(x, 19, 3.5, 0, Math.PI * 2); c.fill(); }
  return canvasTex(cv);
}

function zTexture() {
  const cv = document.createElement("canvas");
  cv.width = cv.height = 32;
  const c = cv.getContext("2d")!;
  c.font = "bold 26px system-ui, sans-serif";
  c.textAlign = "center";
  c.textBaseline = "middle";
  c.lineWidth = 4;
  c.strokeStyle = "#111";
  c.strokeText("z", 16, 16);
  c.fillStyle = "#cfe6ff";
  c.fillText("z", 16, 16);
  return canvasTex(cv);
}

// ---------------------------------------------------------------------------------------------
// Tokens.

// Sprite heights in world units (eye height is 1.0) before the figure's own scale: people a little
// taller than the eye, so at 3-6 tiles they read as people standing in front of you.
const TOKEN_SIZE: Record<string, number> = {
  hero: 1.3, ally: 1.3, npc: 1.3, enemy: 1.35, monster: 1.5, item: 1.0, chest: 1.25, camp: 1.35, quest: 0.8,
  animal: 1.5, undead: 1.3, spirit: 1.3, robot: 1.25, vehicle: 1.0, boss: 0.9,
};
const PARTY = new Set<TokenKind>(["hero", "ally"]);
/** Name tag size on screen (CSS px tall), whatever the distance. */
const TAG_PX = { min: 11, max: 19 };
const LABEL_PX = { min: 14, max: 26 };
const FLOATS = new Set<TokenKind>(["item", "quest"]);

interface Anim {
  fam: ActFamily;
  t: number;
  dur: number;
  dir: Vector3;
  at: string | null;
  hit: boolean;
  /** Next time (anim seconds) a repeating emitter fires. */
  tick: number;
}

interface Tok {
  name: string;
  kind: TokenKind;
  figure: Figure;
  figKey: string;
  sprite: Sprite;
  mat: SpriteMaterial;
  texKey: string;
  tag: Sprite | null;
  glow: Sprite | null;
  bubble: Sprite | null;
  bubbleShout: boolean;
  bubbleT: number;
  pos: Vector3;
  from: Vector3;
  to: Vector3;
  walkT: number;
  walkDur: number;
  steps: number;
  teleport: boolean;
  alpha: number;
  appear: number;
  removing: boolean;
  fallen: number; // 0..1 tipped over
  fallTarget: number;
  /** Lasting opacity from acts (die 0.4, vanish 0, appear 1) and where it is now. */
  fade: number;
  fadeTarget: number;
  anim: Anim | null;
  flash: number;
  /** Flash colour (r, g, b offsets at full flash). */
  flashCol: RGB;
  pulse: number;
  phase: number;
  facing: number; // 1 or -1
  size: number;
}

/** How long each act family plays, seconds. */
const ACT_DUR: Record<ActFamily, number> = {
  talk: 1.2, shout: 1.0, attack: 0.6, shoot: 0.7, throw: 1.1, cast: 1.1, heal: 1.2, defend: 0.8, hurt: 0.5, fall: 0.5, die: 1.0,
  rise: 0.7, flee: 0.55, move: 0.8, sneak: 2.6, use: 0.6, open: 0.6, give: 1.0, emote: 0.7, celebrate: 1.3, grieve: 2.6, bow: 0.9,
  summon: 1.2, vanish: 0.7, appear: 0.7, transform: 1.2, explode: 0.6, sleep: 3.5, eat: 1.2,
};

// ---------------------------------------------------------------------------------------------
// Effect particles: a ring buffer of soft dots with their own velocity, gravity, growth and fade.

class FxPool {
  readonly n: number;
  readonly pos: Float32Array;
  readonly vel: Float32Array;
  readonly col: Float32Array;
  readonly size: Float32Array;
  readonly alpha: Float32Array;
  readonly life: Float32Array;
  readonly max: Float32Array;
  readonly grav: Float32Array;
  readonly grow: Float32Array;
  readonly drag: Float32Array;
  readonly base: Float32Array;
  readonly points: Points;
  readonly mat: ShaderMaterial;
  private next = 0;
  private alive = 0;

  constructor(n: number, additive: boolean) {
    this.n = n;
    this.pos = new Float32Array(n * 3);
    this.vel = new Float32Array(n * 3);
    this.col = new Float32Array(n * 3);
    this.size = new Float32Array(n);
    this.alpha = new Float32Array(n);
    this.life = new Float32Array(n);
    this.max = new Float32Array(n);
    this.grav = new Float32Array(n);
    this.grow = new Float32Array(n);
    this.drag = new Float32Array(n);
    this.base = new Float32Array(n);
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(this.pos, 3).setUsage(DynamicDrawUsage));
    g.setAttribute("aColor", new BufferAttribute(this.col, 3).setUsage(DynamicDrawUsage));
    g.setAttribute("aSize", new BufferAttribute(this.size, 1).setUsage(DynamicDrawUsage));
    g.setAttribute("aAlpha", new BufferAttribute(this.alpha, 1).setUsage(DynamicDrawUsage));
    this.mat = new ShaderMaterial({
      vertexShader: FX_VERT,
      fragmentShader: FX_FRAG,
      uniforms: { uScale: { value: 600 }, uSoft: { value: additive ? 0.0 : 0.1 } },
      transparent: true,
      depthWrite: false,
      blending: additive ? AdditiveBlending : NormalBlending,
    });
    this.points = new Points(g, this.mat);
    this.points.frustumCulled = false;
    this.points.visible = false;
    this.points.renderOrder = additive ? 9 : 8;
  }

  /** One particle. Colour is linear-ish 0..1 (additive: brightness too). */
  spawn(x: number, y: number, z: number, vx: number, vy: number, vz: number, r: number, g: number, b: number, size: number, life: number, grav = -1.2, grow = 0, drag = 0.96) {
    const k = this.next;
    this.next = (this.next + 1) % this.n;
    const o = k * 3;
    this.pos[o] = x; this.pos[o + 1] = y; this.pos[o + 2] = z;
    this.vel[o] = vx; this.vel[o + 1] = vy; this.vel[o + 2] = vz;
    this.col[o] = r; this.col[o + 1] = g; this.col[o + 2] = b;
    this.size[k] = size;
    this.base[k] = size;
    this.life[k] = life;
    this.max[k] = life;
    this.grav[k] = grav;
    this.grow[k] = grow;
    this.drag[k] = drag;
    this.alpha[k] = 1;
    this.alive = Math.max(this.alive, 1);
  }

  update(dt: number) {
    if (this.alive === 0) { this.points.visible = false; return; }
    let any = 0;
    for (let i = 0; i < this.n; i++) {
      if (this.life[i] <= 0) { this.size[i] = 0; this.alpha[i] = 0; continue; }
      any++;
      this.life[i] -= dt;
      const o = i * 3;
      this.vel[o + 1] += this.grav[i] * dt;
      this.pos[o] += this.vel[o] * dt;
      this.pos[o + 1] += this.vel[o + 1] * dt;
      this.pos[o + 2] += this.vel[o + 2] * dt;
      const d = Math.pow(this.drag[i], dt * 60);
      this.vel[o] *= d;
      this.vel[o + 2] *= d;
      if (this.grav[i] >= 0) this.vel[o + 1] *= d;
      const age = 1 - this.life[i] / this.max[i];
      this.size[i] = this.base[i] * (1 + this.grow[i] * age);
      // Fade in fast, out over the last 40 %.
      this.alpha[i] = Math.min(1, age * 12) * Math.min(1, (1 - age) / 0.4);
      if (this.life[i] <= 0) { this.size[i] = 0; this.alpha[i] = 0; }
    }
    this.alive = any;
    this.points.visible = any > 0;
    if (any) {
      const g = this.points.geometry;
      g.getAttribute("position").needsUpdate = true;
      g.getAttribute("aColor").needsUpdate = true;
      g.getAttribute("aSize").needsUpdate = true;
      g.getAttribute("aAlpha").needsUpdate = true;
    }
  }

  dispose() {
    this.points.geometry.dispose();
    this.mat.dispose();
  }
}

/** A lingering effect: updated every frame until `t >= dur`. */
interface Linger {
  kind: string;
  t: number;
  dur: number;
  x: number;
  y: number;
  z: number;
  /** Projectile target / bolt end, etc. */
  tx: number;
  ty: number;
  tz: number;
  emit: number;
  obj: Object3D | null;
  col: RGB;
}

// ---------------------------------------------------------------------------------------------

export async function createEngine(canvas: HTMLCanvasElement, opts: { tier?: QualityTier | "auto" } = {}): Promise<SceneEngine | null> {
  const auto = !opts.tier || opts.tier === "auto";
  const probed = probe();
  if (probed.webgl < 2) return null;
  const startTier: QualityTier = auto ? probed.tier : (opts.tier as QualityTier);
  let gl: WebGL2RenderingContext | null = null;
  try {
    gl = canvas.getContext("webgl2", {
      antialias: TIERS[startTier].antialias,
      alpha: false,
      depth: true,
      stencil: false,
      premultipliedAlpha: true,
      preserveDrawingBuffer: false,
      powerPreference: tierIndex(startTier) >= tierIndex("high") ? "high-performance" : "default",
    });
  } catch {
    gl = null;
  }
  if (!gl) return null;
  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ canvas, context: gl, antialias: TIERS[startTier].antialias });
  } catch {
    return null;
  }
  return new Engine(canvas, renderer, startTier, auto, probed.tier);
}

/** Real point lights for the nearest glowing props, only on these tiers. */
const PROP_LIGHTS = 3;

// Scratch objects, so the per-frame code allocates nothing.
const _v1 = new Vector3(), _v2 = new Vector3(), _v3 = new Vector3(), _v4 = new Vector3();
const _m4 = new Matrix4(), _q = new Quaternion(), _s = new Vector3();
const _c1 = new Color(), _c2 = new Color();
const _flashSky = new Color(0xc8d2ff), _flashHemi = new Color(0xdfe6ff), _flashSun = new Color(0xeef2ff), _white = new Color(0xffffff), _dark = new Color(0x101010);
const _gt = new Color(), _gtm = new Color();
const UP = new Vector3(0, 1, 0);

/** Styles whose `tower` tiles and tower buildings are glass-and-concrete skyscrapers (else a stone keep). */
const SKY_STYLES = new Set(["modern", "cyberpunk", "scifi", "space", "postapoc"]);

function buildingVariant(style: Style): string {
  const b = style.building;
  if (b === "tower") return SKY_STYLES.has(style.id) ? "tower" : "keep";
  return b || "house";
}

/** How much taller than the world's house height a building variant stands. */
function buildingScale(variant: string, seed: number) {
  switch (variant) {
    case "tower": return 2.2 + seed * 2.8;
    case "keep": return 1.5 + seed * 0.6;
    case "manor": return 1.25;
    case "shack": return 0.85;
    case "igloo": return 0.7;
    case "module": return 0.9;
    case "pagoda": return 1.1;
    default: return 1;
  }
}

function roofFor(variant: string, style: Style): string | null {
  if (variant === "igloo" || variant === "keep") return null;
  if (variant === "hut") return "roof:cone";
  if (variant === "tower") return "roof:flat";
  switch (style.roof) {
    case "gable": return "roof";
    case "flat": return "roof:flat";
    case "dome": return "roof:dome";
    case "curved": return "roof:curved";
    default: return null;
  }
}

const DOME_TINT: Partial<Record<string, string>> = {
  scifi: "#e8eef4", space: "#dfe6ee", steampunk: "#6fae96", celestial: "#f2d68a", underwater: "#9ad0c8", arctic: "#f4f8ff", fey: "#e8c8ff",
};

class Engine implements SceneEngine {
  private scene = new Scene();
  private camera = new PerspectiveCamera(70, 1, 0.05, 200);
  private atlas: Atlas;
  private atlasTex: CanvasTexture;
  private atlasDirty = false;
  private atlasCooldown = 0;
  private shared: Shared = {
    time: { value: 0 }, wind: { value: 0.5 }, caustic: { value: 0 }, winOn: { value: 0 }, neon: { value: 0 },
    gradeTint: { value: new Vector3() }, gradeSC: { value: new Vector2() },
  };

  private governor: Governor;
  private auto: boolean;
  private tier: QualityTier;
  private scale: number;
  private dpr = 1;
  private appliedPR = 0;
  private prCooldown = 0;
  private cssW = 1;
  private cssH = 1;

  private world: WorldModel | null = null;
  private style: Style = DEFAULT_STYLE;
  private mood: Mood = DEFAULT_MOOD;
  private walk: Walk | null = null;
  private worldKey = "";
  private static = new Object3D();
  private terrain: Mesh | null = null;
  private terrainUV: Float32Array | null = null;
  /** Per tile, which tile art the ground is drawn with (see groundArt). */
  private terrainArt: string[] = [];
  private propMeshes: InstancedMesh[] = [];
  private water: Mesh | null = null;
  private waterMat: ShaderMaterial;
  private shoreTex: DataTexture | null = null;
  private labelSprites: Sprite[] = [];
  private labelKey = "";
  private glowMat: MeshBasicMaterial;
  private acidGlowMat: MeshBasicMaterial;
  private propMats = new Map<string, Material>();
  private terrainMat: MeshLambertMaterial;
  private skirtMat: MeshLambertMaterial;

  /** Glow billboards of lit props (one draw call), and the props' light list for the point-light pool. */
  private lit: { x: number; y: number; z: number; color: Color; radius: number; flicker: boolean }[] = [];
  private litMesh: Mesh | null = null;
  private litMat: ShaderMaterial;
  private propLights: PointLight[] = [];
  private fxLight = new PointLight(0xffa040, 0, 14, 1.4);
  private fxLightI = 0;
  private lightsOn = false;

  private sky: Mesh;
  private skyMat: ShaderMaterial;
  private hemi = new HemisphereLight(0xffffff, 0x444444, 1);
  private sun = new DirectionalLight(0xffffff, 2);
  private torch = new PointLight(0xffb060, 0, 12, 1.6);
  private fog = new Fog(0x000000, 10, 80);
  private env: Env;
  private envTarget: Env;
  private grade = { tint: new Color(1, 1, 1), sat: 1, con: 1 };
  private gradeNow = { tint: new Color(1, 1, 1), sat: 1, con: 1 };

  private weather: Points;
  private weatherMat: ShaderMaterial;
  private ambient: Points;
  private ambientMat: ShaderMaterial;
  private weatherKind: Weather = "clear";
  private ambientKind = "none";
  private lightning = { next: 2.5, t: -1 };
  private marshy = false;
  private rain: Mesh;
  private rainMat: ShaderMaterial;
  private flash = 0;
  private rays: Mesh;

  private fxAdd: FxPool;
  private fxSmoke: FxPool;
  private lingers: Linger[] = [];
  private recentFx: { kind: string; x: number; z: number; t: number }[] = [];
  private flares: { s: Sprite; t: number; dur: number; size: number }[] = [];
  private rings: Mesh[] = [];
  private beams: Mesh[] = [];
  private bolt: Mesh;
  private boltPos: Float32Array;
  private boltT = -1;
  private zs: { s: Sprite; t: number }[] = [];
  private flareTex: Texture;
  private beamTex: Texture;
  private zTex: Texture;
  /** A warm/cold wash over the whole scene after a blast or flash (all tiers, free). */
  private boost = 0;
  private boostCol = new Color(1, 0.7, 0.4);
  private shake = 0;
  private camBase = new Vector3();
  private camPitch = 0;
  private camYaw = 0;

  private tokens = new Map<string, Tok>();
  private tokenTex = new Map<string, Texture>();
  private shadows: InstancedMesh;
  private blobTex: Texture;
  private bubbleTex: Texture;
  private shoutTex: Texture;

  private raycaster = new Raycaster();
  private clock = 0;
  private fpsEma = 60;
  private lost = false;
  private disposed = false;
  private onLost = (e: Event) => { e.preventDefault(); this.lost = true; };
  private onRestored = () => {
    this.lost = false;
    this.atlasTex.needsUpdate = true;
    for (const t of this.tokenTex.values()) t.needsUpdate = true;
    if (this.shoreTex) this.shoreTex.needsUpdate = true;
    this.appliedPR = 0;
  };

  /** What the device probe chose: where Auto starts again after the player picked a tier by hand. */
  private probedTier: QualityTier;

  constructor(private canvas: HTMLCanvasElement, private renderer: WebGLRenderer, tier: QualityTier, auto: boolean, probedTier: QualityTier = tier) {
    this.probedTier = probedTier;
    this.auto = auto;
    this.tier = tier;
    this.governor = new Governor(tier, { maxTier: TIER_ORDER[Math.min(4, tierIndex(probedTier) + 1)] });
    this.scale = this.governor.scale;
    this.dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;

    // ACES plus the grade (see GRADE_FN).
    renderer.toneMapping = CustomToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.outputColorSpace = SRGBColorSpace;
    renderer.shadowMap.type = PCFShadowMap;
    renderer.setClearColor(0x000000, 1);

    canvas.addEventListener("webglcontextlost", this.onLost, false);
    canvas.addEventListener("webglcontextrestored", this.onRestored, false);

    this.atlas = new Atlas(() => { this.atlasDirty = true; });
    this.atlasTex = canvasTex(this.atlas.canvas, true);
    this.atlasTex.anisotropy = 1;

    this.camera.rotation.order = "YXZ";
    this.scene.add(this.camera);
    this.scene.fog = this.fog;
    this.scene.add(this.static);

    const sh = this.shared;
    this.terrainMat = new MeshLambertMaterial({ map: this.atlasTex, vertexColors: true });
    this.terrainMat.onBeforeCompile = (s) => {
      s.uniforms.uGradeTint = sh.gradeTint;
      s.uniforms.uGradeSC = sh.gradeSC;
      s.uniforms.uCaustic = sh.caustic;
      s.uniforms.uTime = sh.time;
      s.vertexShader = "varying vec3 vWPt;\n" + s.vertexShader.replace("#include <project_vertex>", "#include <project_vertex>\n vWPt = (modelMatrix * vec4(transformed, 1.0)).xyz;");
      s.fragmentShader = "uniform float uCaustic, uTime;\nvarying vec3 vWPt;\n" + s.fragmentShader.replace("#include <opaque_fragment>", `
        if (uCaustic > 0.0) {
          vec2 cp = vWPt.xz * 1.3;
          float c1 = sin(cp.x * 2.1 + uTime * 1.1 + sin(cp.y * 1.7 + uTime * 0.8));
          float c2 = sin(cp.y * 2.4 - uTime * 0.9 + sin(cp.x * 1.3 - uTime * 0.6));
          outgoingLight += diffuseColor.rgb * pow(1.0 - abs(c1 * c2), 6.0) * uCaustic;
        }
        #include <opaque_fragment>`);
    };
    this.terrainMat.customProgramCacheKey = () => "terrain-ck";
    this.skirtMat = propMaterial(this.shared, { map: this.atlasTex, rect: this.atlas.rect("grass") });
    const gt = glowTexture();
    this.glowMat = graded(new MeshBasicMaterial({ map: gt, color: 0xff6a20, transparent: true, opacity: 0.5, blending: AdditiveBlending, depthWrite: false, fog: true }), sh);
    this.acidGlowMat = graded(new MeshBasicMaterial({ map: gt, color: 0x6aff2a, transparent: true, opacity: 0.45, blending: AdditiveBlending, depthWrite: false, fog: true }), sh);
    this.flareTex = flareTexture();
    this.beamTex = beamTexture();
    this.zTex = zTexture();

    // Sky dome.
    this.skyMat = new ShaderMaterial({
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
      uniforms: {
        uTop: { value: new Color() }, uHorizon: { value: new Color() }, uSunDir: { value: new Vector3(0, 1, 0) }, uSunCol: { value: new Color() },
        uMoonDir: { value: new Vector3(-0.5, 0.42, -0.76).normalize() }, uSunSize: { value: 1 }, uStars: { value: 0 }, uMoon: { value: 0 }, uFlash: { value: 0 },
        uStarsBelow: { value: 0 }, uGradeTint: sh.gradeTint, uGradeSC: sh.gradeSC,
      },
      side: BackSide,
      depthWrite: false,
      depthTest: false,
      fog: false,
    });
    this.sky = new Mesh(new SphereGeometry(1, 32, 16), this.skyMat);
    this.sky.renderOrder = -1000;
    this.sky.frustumCulled = false;
    this.scene.add(this.sky);

    // Lights.
    this.scene.add(this.hemi);
    this.sun.shadow.camera.left = -18;
    this.sun.shadow.camera.right = 18;
    this.sun.shadow.camera.top = 18;
    this.sun.shadow.camera.bottom = -18;
    this.sun.shadow.camera.near = 1;
    this.sun.shadow.camera.far = 120;
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 0.03;
    this.scene.add(this.sun);
    this.scene.add(this.sun.target);
    // A little behind the eye, so a wall or tree right in front isn't blown out.
    this.torch.position.set(0.3, 0.05, 0.4);
    this.camera.add(this.torch);
    // The prop light pool and the effect flash light (shown on high/ultra only; see applyTier).
    for (let i = 0; i < PROP_LIGHTS; i++) {
      const l = new PointLight(0xffa040, 0, 6, 1.6);
      l.visible = false;
      this.propLights.push(l);
      this.scene.add(l);
    }
    this.fxLight.visible = false;
    this.scene.add(this.fxLight);

    // Water material (geometry comes with the world).
    this.waterMat = new ShaderMaterial({
      vertexShader: WATER_VERT,
      fragmentShader: WATER_FRAG,
      uniforms: UniformsUtils.merge([UniformsLib.fog, {
        uTime: { value: 0 }, uSize: { value: 64 }, uOpacity: { value: 0.82 }, uFoam: { value: 1 }, uFoamLight: { value: 1 },
        uShallow: { value: new Color("#2f7fb8") }, uDeep: { value: new Color("#123c6e") }, uSky: { value: new Color() },
        uSunDir: { value: new Vector3(0, 1, 0) }, uSunCol: { value: new Color() }, uShore: { value: null },
      }]),
      transparent: true,
      depthWrite: false,
      fog: true,
    });
    this.waterMat.uniforms.uTime = this.shared.time;
    this.waterMat.uniforms.uGradeTint = sh.gradeTint;
    this.waterMat.uniforms.uGradeSC = sh.gradeSC;

    // Weather and ambient particles: allocate the most any tier uses, draw as many as the tier allows.
    const maxP = TIERS.ultra.particles;
    const wpos = new Float32Array(maxP * 3);
    for (let i = 0; i < maxP * 3; i++) wpos[i] = rand01(i * 1.618 + 0.5);
    const posAttr = new BufferAttribute(wpos, 3);
    const mkParticles = () => {
      const g = new BufferGeometry();
      g.setAttribute("position", posAttr);
      const m = new ShaderMaterial({
        vertexShader: WEATHER_VERT,
        fragmentShader: WEATHER_FRAG,
        uniforms: UniformsUtils.merge([UniformsLib.fog, {
          uTime: { value: 0 }, uFall: { value: 1 }, uBox: { value: 26 }, uHeight: { value: 16 }, uSize: { value: 9 }, uPR: { value: 1 }, uWobble: { value: 0 }, uFlicker: { value: 0 },
          uCam: { value: new Vector3() }, uWind: { value: new Vector3() }, uColor: { value: new Color("#ffffff") }, uColor2: { value: new Color("#ffffff") },
          uOpacity: { value: 0.9 }, uShape: { value: 0 }, uAdd: { value: 0 },
        }]),
        transparent: true,
        depthWrite: false,
        fog: true,
      });
      m.uniforms.uTime = this.shared.time;
      m.uniforms.uGradeTint = sh.gradeTint;
      m.uniforms.uGradeSC = sh.gradeSC;
      const p = new Points(g, m);
      p.frustumCulled = false;
      p.visible = false;
      this.scene.add(p);
      return { p, m };
    };
    ({ p: this.weather, m: this.weatherMat } = mkParticles());
    ({ p: this.ambient, m: this.ambientMat } = mkParticles());

    // Rain streaks (instanced quads).
    const maxRain = Math.round(TIERS.ultra.particles * 1.75);
    const rg = new InstancedBufferGeometry();
    rg.setAttribute("position", new Float32BufferAttribute([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 3));
    rg.setAttribute("corner", new Float32BufferAttribute([-1, 0, 1, 0, -1, 1, 1, 1], 2));
    rg.setIndex([0, 2, 1, 1, 2, 3]);
    const seeds = new Float32Array(maxRain * 3);
    for (let i = 0; i < seeds.length; i++) seeds[i] = rand01(i * 2.414 + 0.37);
    rg.setAttribute("aSeed", new InstancedBufferAttribute(seeds, 3));
    rg.instanceCount = 0;
    this.rainMat = new ShaderMaterial({
      vertexShader: RAIN_VERT,
      fragmentShader: RAIN_FRAG,
      uniforms: UniformsUtils.merge([UniformsLib.fog, {
        uTime: { value: 0 }, uFall: { value: 14 }, uBox: { value: 24 }, uHeight: { value: 14 }, uLen: { value: 0.8 }, uWidth: { value: 0.006 },
        uCam: { value: new Vector3() }, uWind: { value: new Vector3(1.5, 0, 0.8) }, uColor: { value: new Color("#b8c6dc") }, uOpacity: { value: 0.5 },
      }]),
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
      fog: true,
    });
    this.rainMat.uniforms.uTime = this.shared.time;
    this.rainMat.uniforms.uGradeTint = sh.gradeTint;
    this.rainMat.uniforms.uGradeSC = sh.gradeSC;
    this.rain = new Mesh(rg, this.rainMat);
    this.rain.frustumCulled = false;
    this.rain.visible = false;
    this.rain.renderOrder = 3;
    this.scene.add(this.rain);

    // Underwater god rays (high/ultra): a few tall additive planes that follow the camera.
    const rayParts: Part[] = [];
    for (let i = 0; i < 9; i++) {
      const g = new PlaneGeometry(0.9 + rand01(i) * 1.2, 16);
      g.rotateZ(0.25);
      g.rotateY(rand01(i + 3) * Math.PI);
      const a = (i / 9) * Math.PI * 2, r = 3 + rand01(i + 7) * 7;
      g.translate(Math.cos(a) * r, 6, Math.sin(a) * r);
      rayParts.push({ g, color: [1, 1, 1] });
    }
    this.rays = new Mesh(mergeParts(rayParts), graded(new MeshBasicMaterial({ map: this.beamTex, color: 0x8fdcff, transparent: true, opacity: 0.1, blending: AdditiveBlending, depthWrite: false, side: DoubleSide, fog: false }), sh));
    this.rays.visible = false;
    this.rays.frustumCulled = false;
    this.rays.renderOrder = 4;
    this.scene.add(this.rays);

    // Effects: glowing sparks (additive) and smoke/dust/blood (alpha blended).
    this.fxAdd = new FxPool(448, true);
    this.fxSmoke = new FxPool(192, false);
    this.scene.add(this.fxAdd.points, this.fxSmoke.points);
    for (let i = 0; i < 6; i++) {
      const s = new Sprite(graded(new SpriteMaterial({ map: this.flareTex, transparent: true, depthWrite: false, blending: AdditiveBlending, fog: true }), sh));
      s.visible = false;
      s.renderOrder = 10;
      this.scene.add(s);
      this.flares.push({ s, t: 1, dur: 0, size: 1 });
    }
    for (let i = 0; i < 2; i++) {
      const ring = new Mesh(new TorusGeometry(1, 0.07, 8, 40), graded(new MeshBasicMaterial({ color: 0xb070ff, transparent: true, blending: AdditiveBlending, depthWrite: false, fog: true }), sh));
      ring.visible = false;
      ring.renderOrder = 9;
      this.scene.add(ring);
      this.rings.push(ring);
      const beam = new Mesh(new CylinderGeometry(0.55, 0.7, 14, 14, 1, true), graded(new MeshBasicMaterial({ map: this.beamTex, color: 0xfff0c0, transparent: true, blending: AdditiveBlending, depthWrite: false, side: DoubleSide, fog: true }), sh));
      beam.visible = false;
      beam.renderOrder = 9;
      this.scene.add(beam);
      this.beams.push(beam);
    }
    for (let i = 0; i < 6; i++) {
      const s = new Sprite(graded(new SpriteMaterial({ map: this.zTex, transparent: true, depthWrite: false, fog: true }), sh));
      s.visible = false;
      s.scale.set(0.3, 0.3, 1);
      s.renderOrder = 8;
      this.scene.add(s);
      this.zs.push({ s, t: 1 });
    }
    // A lightning bolt: a ribbon of 12 segments, rebuilt per strike.
    this.boltPos = new Float32Array(12 * 6 * 3);
    const bg = new BufferGeometry();
    bg.setAttribute("position", new BufferAttribute(this.boltPos, 3).setUsage(DynamicDrawUsage));
    this.bolt = new Mesh(bg, new MeshBasicMaterial({ color: 0xdfe8ff, transparent: true, blending: AdditiveBlending, depthWrite: false, side: DoubleSide, fog: false }));
    this.bolt.visible = false;
    this.bolt.frustumCulled = false;
    this.bolt.renderOrder = 10;
    this.scene.add(this.bolt);

    // Glow billboards of lit props.
    this.litMat = new ShaderMaterial({
      vertexShader: GLOW_VERT,
      fragmentShader: GLOW_FRAG,
      uniforms: UniformsUtils.merge([UniformsLib.fog, { uTime: { value: 0 }, uI: { value: 0.5 } }]),
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      fog: true,
    });
    this.litMat.uniforms.uTime = this.shared.time;

    // Blob shadows under tokens.
    this.blobTex = blobTexture();
    this.bubbleTex = bubbleTexture();
    this.shoutTex = bubbleTexture(true);
    const sg = new PlaneGeometry(1, 1);
    sg.rotateX(-Math.PI / 2);
    this.shadows = new InstancedMesh(sg, graded(new MeshBasicMaterial({ map: this.blobTex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, fog: true }), sh), 256);
    this.shadows.instanceMatrix.setUsage(DynamicDrawUsage);
    this.shadows.count = 0;
    this.shadows.frustumCulled = false;
    this.scene.add(this.shadows);

    this.env = envFor("day", "clear", false, TIERS[tier].drawDistance, 64);
    this.envTarget = cloneEnv(this.env);
    this.applyTier(true);
    // Dev only: let automation (tests, screenshots) reach the engine and pin the camera.
    if ((import.meta as any).env?.DEV && typeof window !== "undefined") (window as any).__sceneEngine = this;
  }

  /** Dev/test hook: when set, setCamera ignores the view's pose and uses this one. */
  pinPose: CameraPose | null = null;

  // ------------------------------------------------------------------- quality

  private applyTier(force = false) {
    const spec = TIERS[this.tier];
    const r = this.renderer;
    const wantShadows = spec.shadows === "soft" || spec.shadows === "basic";
    const wantLights = tierIndex(this.tier) >= tierIndex("high");
    if (force || r.shadowMap.enabled !== wantShadows || wantLights !== this.lightsOn) {
      r.shadowMap.enabled = wantShadows;
      this.sun.castShadow = wantShadows;
      const ms = spec.shadows === "soft" ? 2048 : 1024;
      if (this.sun.shadow.mapSize.x !== ms) {
        this.sun.shadow.mapSize.set(ms, ms);
        this.sun.shadow.map?.dispose();
        this.sun.shadow.map = null;
      }
      this.sun.shadow.radius = spec.shadows === "soft" ? 3 : 1;
      // Point lights change every lit material's program, so they switch only with the tier.
      this.lightsOn = wantLights;
      for (const l of this.propLights) l.visible = wantLights;
      this.fxLight.visible = wantLights;
      this.scene.traverse((o) => {
        const m = (o as Mesh).material as Material | Material[] | undefined;
        if (m) for (const mm of Array.isArray(m) ? m : [m]) mm.needsUpdate = true;
      });
    }
    this.atlasTex.anisotropy = this.tier === "ultra" ? 8 : this.tier === "high" ? 4 : 1;
    this.atlasTex.needsUpdate = true;
    this.waterMat.uniforms.uFoam.value = this.tier === "potato" ? 0.6 : 1;
    if (this.world) this.envTarget = envFor(this.world.time, this.world.weather, this.world.indoor, spec.drawDistance, this.world.size, this.marshy, this.style);
    this.applyScale(true);
    this.updateWeatherCount();
  }

  private applyScale(force = false) {
    const spec = TIERS[this.tier];
    const pr = Math.max(0.2, Math.round(Math.min(this.dpr, spec.maxDpr) * this.scale * 20) / 20);
    if (!force && (Math.abs(pr - this.appliedPR) < 0.049 || this.prCooldown > 0)) return;
    this.appliedPR = pr;
    this.prCooldown = 0.5;
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(this.cssW, this.cssH, false);
    this.weatherMat.uniforms.uPR.value = pr;
    this.ambientMat.uniforms.uPR.value = pr;
    this.updateFxScale();
  }

  /** Effect particles are sized in world units: pixels per unit at distance 1. */
  private updateFxScale() {
    const px = (this.cssH * (this.appliedPR || 1)) / (2 * Math.tan(MathUtils.degToRad(this.camera.fov / 2)));
    this.fxAdd.mat.uniforms.uScale.value = px;
    this.fxSmoke.mat.uniforms.uScale.value = px;
  }

  setQuality(tier: QualityTier | "auto") {
    if (tier === "auto") {
      // Back to the device's own starting point, not whatever tier was picked by hand: Auto after
      // "Low" shouldn't spend half a minute climbing back up.
      this.auto = true;
      this.tier = this.probedTier;
      this.governor.reset(this.tier);
      this.scale = this.governor.scale;
      this.applyTier(true);
      return;
    }
    this.auto = false;
    this.tier = tier;
    this.scale = TIERS[tier].scaleMax;
    this.governor.reset(tier);
    this.applyTier(true);
  }

  // ------------------------------------------------------------------- world

  setWorld(world: WorldModel, art: Record<string, string>) {
    if (this.disposed) return;
    this.atlas.setArt(art);
    const style = world.style ?? DEFAULT_STYLE;
    const mood = world.mood ?? DEFAULT_MOOD;
    let h = 0;
    for (let i = 0; i < world.ground.length; i++) h = (Math.imul(h, 31) + hashString(world.ground[i])) | 0;
    // Props and style change the static meshes too (a `prop` line, a new setting).
    for (const p of world.props) h = (Math.imul(h, 31) + hashString(p.kind) + Math.round(p.x * 7 + p.z * 131) + (p.tint ? hashString(p.tint) : 0)) | 0;
    const key = `${world.name}|${world.size}|${h}|${style.id}|${style.building}|${style.roof}|${style.tree}|${style.wallTint}`;
    const fresh = key !== this.worldKey;
    // A new area (not just a new prop or setting) resets tokens and the camera light.
    const newArea = !this.world || this.world.name !== world.name || this.world.size !== world.size;
    this.world = world;
    this.style = style;
    this.mood = mood;
    this.walk = makeWalk(world);
    if (fresh) {
      this.worldKey = key;
      this.buildStatic(world);
    }
    const lk = JSON.stringify(world.labels);
    if (fresh || lk !== this.labelKey) {
      this.labelKey = lk;
      this.buildLabels(world);
    }
    this.marshy = world.ground.filter((g) => g === "swamp").length > world.ground.length * 0.3;
    this.envTarget = envFor(world.time, world.weather, world.indoor, TIERS[this.tier].drawDistance, world.size, this.marshy, style);
    if (fresh && newArea) this.env = cloneEnv(this.envTarget);
    this.weatherKind = world.indoor ? "clear" : world.weather;
    this.ambientKind = style.ambient ?? "none";
    if (world.indoor && !["fireflies", "dust", "motes", "bubbles", "embers"].includes(this.ambientKind)) this.ambientKind = "none";
    this.shared.neon.value = style.neon ? 1 : 0;
    // Grade: style × mood, tint applied lightly.
    _gt.set(style.grade?.tint ?? "#ffffff").multiply(_gtm.set(mood.grade?.tint ?? "#ffffff"));
    this.grade.tint.setRGB(1, 1, 1).lerp(_gt, 0.6);
    this.grade.sat = (style.grade?.saturation ?? 1) * (mood.grade?.saturation ?? 1);
    this.grade.con = (style.grade?.contrast ?? 1) * (mood.grade?.contrast ?? 1);
    if (fresh && newArea) { this.gradeNow.tint.copy(this.grade.tint); this.gradeNow.sat = this.grade.sat; this.gradeNow.con = this.grade.con; }
    this.updateWeatherCount();
    this.syncTokens(world.tokens, fresh && newArea);
  }

  private disposeStatic() {
    for (const o of [...this.static.children]) {
      this.static.remove(o);
      const m = o as Mesh;
      m.geometry?.dispose();
      if (o instanceof InstancedMesh) o.dispose();
    }
    this.terrain = null;
    this.water = null;
    this.litMesh = null;
    this.lit = [];
    this.propMeshes = [];
    this.shoreTex?.dispose();
    this.shoreTex = null;
  }

  /** Which geometry/material a prop uses in this style ("building:igloo"), or null to skip it. */
  private keyFor(p: Prop, style: Style): string | null {
    switch (p.kind) {
      case "roof": return null; // Rebuilt from the buildings, in the style's roof shape.
      case "building": return "building:" + buildingVariant(style);
      case "tower": return SKY_STYLES.has(style.id) ? "tower:sky" : "tower:keep";
      case "bookcase": return "shelf";
      case "tree":
        switch (style.tree) {
          case "pine": return "pine";
          case "palm": return "palm";
          case "dead": return "deadtree";
          case "jungle": return "jungletree";
          case "coral": return "tree:coral";
          case "glow": return "tree:glow";
          case "alien": return "tree:alien";
          default: return "tree";
        }
      default: return p.kind;
    }
  }

  private buildStatic(w: WorldModel) {
    this.disposeStatic();
    const castShadow = true;
    const style = w.style ?? DEFAULT_STYLE;

    // Terrain.
    const S = w.size, S1 = S + 1;
    const H = w.heights;
    this.terrainArt = groundArt(w);
    const marshy = w.ground.filter((g) => g === "swamp").length > w.ground.length * 0.3;
    const tiles: number[] = [];
    for (let i = 0; i < S * S; i++) if (w.ground[i] !== "void" && w.ground[i] !== "space") tiles.push(i);
    const n = tiles.length;
    if (n) {
      const pos = new Float32Array(n * 12), nor = new Float32Array(n * 12), col = new Float32Array(n * 12), uv = new Float32Array(n * 8);
      const idx = new Uint32Array(n * 6);
      const hAt = (x: number, z: number) => H[Math.max(0, Math.min(S, z)) * S1 + Math.max(0, Math.min(S, x))];
      const cornerColor = (x: number, z: number, g: string, out: Float32Array, o: number) => {
        const h = hAt(x, z);
        let r = 1, gg = 1, b = 1;
        const v = 0.92 + rand01(x * 131 + z * 17) * 0.12;
        r *= v; gg *= v; b *= v;
        if (h > 3.4 && !w.indoor && g !== "cliff" && g !== "tower") { const k = Math.min(1, (h - 3.4) / 1.2); r += (1.35 - r) * k; gg += (1.38 - gg) * k; b += (1.45 - b) * k; }
        if (h < WATER_LEVEL - 0.05 && g !== "pit") { const k = Math.min(1, (WATER_LEVEL - h) / 0.6); r *= 1 - 0.45 * k; gg *= 1 - 0.3 * k; b *= 1 - 0.15 * k; }
        if (g === "pit") { const k = Math.min(1, Math.max(0, -h / 2)); r *= 1 - 0.8 * k; gg *= 1 - 0.8 * k; b *= 1 - 0.8 * k; }
        if (g === "lava") { r *= 1.7; gg *= 1.25; }
        if (g === "acid") { r *= 1.1; gg *= 1.6; b *= 0.9; }
        if (g === "ice") { r *= 1.08; gg *= 1.12; b *= 1.2; }
        if (g === "dirt" && marshy) { r *= 0.62; gg *= 0.74; b *= 0.5; }
        if (g === "swamp") {
          // Murky olive-green, with darker standing puddles here and there.
          r *= 0.68; gg *= 0.98; b *= 0.5;
          const pud = rand01(x * 31.7 + z * 57.3 + 9);
          if (pud < 0.28) { const k = 1 - pud / 0.28 * 0.5; r *= 1 - 0.5 * k; gg *= 1 - 0.38 * k; b *= 1 - 0.25 * k; }
        }
        out[o] = r; out[o + 1] = gg; out[o + 2] = b;
      };
      tiles.forEach((ti, k) => {
        const x = ti % S, z = (ti / S) | 0;
        const corners = [[x, z], [x + 1, z], [x, z + 1], [x + 1, z + 1]];
        corners.forEach(([cx, cz], c) => {
          const o = (k * 4 + c) * 3;
          pos[o] = cx; pos[o + 1] = hAt(cx, cz); pos[o + 2] = cz;
          const nx = hAt(cx - 1, cz) - hAt(cx + 1, cz), nz = hAt(cx, cz - 1) - hAt(cx, cz + 1);
          const l = Math.hypot(nx, 2, nz);
          nor[o] = nx / l; nor[o + 1] = 2 / l; nor[o + 2] = nz / l;
          cornerColor(cx, cz, w.ground[ti], col, o);
        });
        const b = k * 4;
        // (00, 01, 11) and (00, 11, 10): the diagonal world.ts's groundAt assumes.
        idx.set([b, b + 2, b + 3, b, b + 3, b + 1], k * 6);
      });
      const g = new BufferGeometry();
      g.setAttribute("position", new BufferAttribute(pos, 3));
      g.setAttribute("normal", new BufferAttribute(nor, 3));
      g.setAttribute("color", new BufferAttribute(col, 3));
      g.setAttribute("uv", new BufferAttribute(uv, 2));
      g.setIndex(new BufferAttribute(idx, 1));
      g.userData.tiles = tiles;
      this.terrainUV = uv;
      this.terrain = new Mesh(g, this.terrainMat);
      this.terrain.receiveShadow = true;
      this.static.add(this.terrain);
      this.updateTerrainUVs();
      g.computeBoundingSphere();
    }

    // Beyond the edge (outdoors): a ring of the commonest edge ground so the world doesn't stop dead.
    // Open space has no ground beyond: the station floats among the stars.
    if (!w.indoor && style.id !== "space") {
      const counts = new Map<string, number>();
      for (let i = 0; i < S; i++) for (const g of [w.ground[i], w.ground[(S - 1) * S + i], w.ground[i * S], w.ground[i * S + S - 1]]) counts.set(g, (counts.get(g) ?? 0) + 1);
      let best = style.underwater ? "seabed" : "grass", bc = 0;
      for (const [g, c] of counts) if (!NOT_GROUND.has(g) && c > bc) { best = g; bc = c; }
      (this.skirtMat.userData.uRect.value as Vector4).copy(this.rectVec(this.atlas.rect(best)));
      this.skirtMat.userData.skirtTile = best;
      const R = Math.max(80, S * 2);
      const parts: Part[] = [];
      const quad = (x0: number, z0: number, x1: number, z1: number) => {
        const p = new PlaneGeometry(x1 - x0, z1 - z0);
        p.rotateX(-Math.PI / 2);
        p.translate((x0 + x1) / 2, 0.02, (z0 + z1) / 2);
        parts.push({ g: p, color: [1, 1, 1] });
      };
      quad(-R, -R, S + R, 0);
      quad(-R, S, S + R, S + R);
      quad(-R, 0, 0, S);
      quad(S, 0, S + R, S);
      const skirt = new Mesh(mergeParts(parts), this.skirtMat);
      skirt.receiveShadow = true;
      this.static.add(skirt);
    }

    // Props, one InstancedMesh per kind (and style variant). Doors become a leaf (door texture, once)
    // plus posts and a lintel up to the wall's height (wall pieces); indoors, void next to open ground
    // becomes dark rock; buildings get the style's walls, height and roof.
    const byKey = new Map<string, Prop[]>();
    const tint = new Map<Prop, number>();
    const noSink = new Set<Prop>();
    const placed: { p: Prop; key: string }[] = [];
    const put = (p: Prop, key: string | null) => { if (key) placed.push({ p, key }); };
    const groundAt = (x: number, y: number) => (x < 0 || y < 0 || x >= S || y >= S ? "void" : w.ground[y * S + x]);
    for (const p of w.props) {
      if (p.kind === "building") {
        const variant = buildingVariant(style);
        const tall = p.h * buildingScale(variant, p.seed);
        put({ ...p, h: tall }, "building:" + variant);
        const roof = roofFor(variant, style);
        if (roof) {
          const span = Math.min(p.w, p.d), alongX = p.w >= p.d;
          const top = p.y + tall;
          if (roof === "roof") put({ ...p, kind: "roof", y: top, w: p.w + 0.3, d: p.d + 0.3, h: Math.min(1.9, 0.5 + span * 0.32), rot: alongX ? 0 : Math.PI / 2 }, roof);
          else if (roof === "roof:flat") put({ ...p, kind: "roof", y: top - 0.05, w: p.w + 0.12, d: p.d + 0.12, h: 0.32, rot: 0 }, roof);
          else if (roof === "roof:dome") put({ ...p, kind: "roof", y: top - 0.05, w: span * 0.95, d: span * 0.95, h: span * 0.5, rot: 0 }, roof);
          else if (roof === "roof:curved") put({ ...p, kind: "roof", y: top - 0.05, w: p.w + 0.6, d: p.d + 0.6, h: 0.55 + span * 0.28, rot: 0 }, roof);
          else if (roof === "roof:cone") put({ ...p, kind: "roof", y: top - 0.1, w: p.w * 1.15 + 0.35, d: p.d * 1.15 + 0.35, h: 0.8 + span * 0.45, rot: 0 }, roof);
        }
        continue;
      }
      if (p.kind !== "door") { put(p, this.keyFor(p, style)); continue; }
      const dstyle = doorStyle(groundAt, Math.floor(p.x), Math.floor(p.z));
      const fx = -Math.sin(p.rot), fz = -Math.cos(p.rot); // the way the door faces
      const ax = Math.cos(p.rot), az = -Math.sin(p.rot); // along the wall
      const leafH = Math.max(0.8, Math.min(1.8, p.h - 0.3));
      const leaf = (x: number, z: number, rot: number, width: number): Prop => ({ ...p, x, z, rot, w: width, d: 0.07, h: leafH });
      if (dstyle === "frame") {
        const alongX = Math.abs(ax) > 0.5;
        for (const side of [-1, 1]) {
          put({ ...p, kind: "wall", tex: "wall", x: p.x + ax * side * 0.44, z: p.z + az * side * 0.44, w: alongX ? 0.12 : 1, d: alongX ? 1 : 0.12, rot: 0 }, "wall");
        }
        const lintel0 = leafH + 0.06;
        if (p.h - lintel0 > 0.05) {
          const l: Prop = { ...p, kind: "wall", tex: "wall", y: p.y + lintel0, h: p.h - lintel0, w: 1, d: 1, rot: 0 };
          noSink.add(l);
          put(l, "wall");
        }
        // The leaf stands open, hinged on one post and swung out toward the side it faces.
        const open = 1.15 + p.seed * 0.5;
        const hx = p.x - ax * 0.37 + fx * 0.06, hz = p.z - az * 0.37 + fz * 0.06;
        const rot = p.rot + open;
        put(leaf(hx + Math.cos(rot) * 0.37, hz - Math.sin(rot) * 0.37, rot, 0.74), "door");
      } else {
        // On a house's face: the inset door's tile is inside the house, the porch door's house is behind it.
        const off = dstyle === "inset" ? 0.5 + 0.035 : -(0.5 - 0.035);
        put(leaf(p.x + fx * off, p.z + fz * off, p.rot, 0.78), "door");
      }
    }
    if (w.indoor) {
      const wallH = w.props.find((p) => p.kind === "wall")?.h ?? 2.6;
      for (let z = 0; z < S; z++) for (let x = 0; x < S; x++) {
        if (w.ground[z * S + x] !== "void") continue;
        let open = false;
        for (let dz = -1; dz <= 1 && !open; dz++) for (let dx = -1; dx <= 1; dx++) {
          const g = groundAt(x + dx, z + dz);
          if (g !== "void" && g !== "wall" && g !== "building") { open = true; break; }
        }
        if (!open) continue;
        const r: Prop = { kind: "wall", x: x + 0.5, z: z + 0.5, y: 0.1, w: 1, d: 1, h: wallH, rot: 0, seed: 0, tex: "wall" };
        tint.set(r, 0.42);
        put(r, "wall");
      }
    }
    for (const { p, key } of placed) {
      if (p.kind === "bridge") {
        // Split runs into unit segments so posts keep their size.
        const along = Math.abs(Math.sin(p.rot)) > 0.7 ? p.d : p.w;
        const dirX = Math.abs(Math.sin(p.rot)) > 0.7 ? 0 : 1;
        for (let i = 0; i < Math.round(along); i++) {
          const off = -along / 2 + 0.5 + i;
          const seg = { ...p, x: p.x + off * dirX, z: p.z + off * (1 - dirX), w: dirX ? 1 : p.w, d: dirX ? p.d : 1 };
          (byKey.get("bridge") ?? byKey.set("bridge", []).get("bridge")!).push(seg);
        }
        continue;
      }
      (byKey.get(key) ?? byKey.set(key, []).get(key)!).push(p);
    }
    const m4 = new Matrix4(), q = new Quaternion(), s = new Vector3(), t = new Vector3(), up = new Vector3(0, 1, 0), c = new Color();
    const wallTint = new Color(1, 1, 1).lerp(new Color(style.wallTint || "#ffffff"), 0.5);
    const roofPalette = ["#ffffff", "#ffd9c8", "#d8dcff", "#ffe6b8", "#c8b8a8"];
    for (const [key, list] of byKey) {
      const kind = key.split(":")[0];
      const mat = this.materialFor(key);
      const geo = propGeometry(key);
      const mesh = new InstancedMesh(geo, mat, list.length);
      mesh.name = key;
      const snowy = (x: number, z: number) => w.ground[Math.min(S - 1, Math.max(0, Math.floor(z))) * S + Math.min(S - 1, Math.max(0, Math.floor(x)))] === "snow";
      list.forEach((p, i) => {
        const turned = Math.abs(Math.sin(p.rot)) > 0.7 && (kind === "roof" || kind === "bridge");
        const sink = SINKS.has(kind) && !noSink.has(p) ? 0.3 : 0;
        t.set(p.x, p.y - sink, p.z);
        q.setFromAxisAngle(up, p.rot);
        s.set(turned ? p.d : p.w, p.h + sink, turned ? p.w : p.d);
        if (kind === "lavaglow" || kind === "acidglow") { s.set(p.w + 0.6, 1, p.d + 0.6); q.identity(); }
        mesh.setMatrixAt(i, m4.compose(t, q, s));
        const r = p.seed;
        const vary = 0.92 + ((r * 7.3) % 1) * 0.14;
        if (p.tint) c.set(p.tint).multiplyScalar(vary);
        else switch (key) {
          case "tree": c.setHSL(0.21 + r * 0.11, 0.5 + r * 0.15, 0.3 + ((r * 7.3) % 1) * 0.12); break;
          case "tree:glow": c.setHSL((0.72 + r * 0.35) % 1, 0.65, 0.55); break;
          case "tree:alien": c.setHSL(0.42 + r * 0.4, 0.6, 0.45); break;
          case "pine": snowy(p.x, p.z) ? c.setHSL(0.45, 0.15, 0.55) : c.setHSL(0.36 + r * 0.06, 0.4, 0.22 + r * 0.06); break;
          case "palm": c.setHSL(0.25 + r * 0.06, 0.55, 0.32); break;
          case "jungletree": c.setHSL(0.27 + r * 0.08, 0.6, 0.24 + r * 0.06); break;
          case "deadtree": c.setScalar(0.85 + r * 0.2); break;
          case "coral": case "tree:coral": c.set(["#e8705a", "#e8507a", "#f2b04a", "#b86ad8", "#5ac8d8"][Math.floor(r * 5) % 5]); break;
          case "flower": c.set(["#f2d24a", "#e85a8a", "#ffffff", "#9a6ae8", "#f28a3a"][Math.floor(r * 5) % 5]); break;
          case "mushroom": c.set(["#c8402a", "#e8a03a", "#8a6ad8", "#4ad8b0"][Math.floor(r * 4) % 4]); break;
          case "kelp": c.setHSL(0.22 + r * 0.08, 0.5, 0.3); break;
          case "rock": c.setHSL(0.08, 0.06, 0.38 + r * 0.16); break;
          case "mountain": c.setHSL(0.07, 0.07, 0.33 + r * 0.12); break;
          case "building": case "building:house": c.set(["#fff5e2", "#f2e2c4", "#e6d6bc", "#ece8e0"][Math.floor(r * 4) % 4]).multiply(wallTint); break;
          case "building:tower": c.set(["#ffffff", "#e8ecf2", "#dcd6cc", "#c8ccd8"][Math.floor(r * 4) % 4]).multiply(wallTint); break;
          case "roof": c.set(roofPalette[Math.floor(r * 5) % 5]); if (style.id === "horror") c.multiplyScalar(0.55); break;
          case "roof:dome": c.set(DOME_TINT[style.id] ?? "#d8d0c0"); break;
          case "roof:flat": c.setScalar(0.75 + r * 0.15); break;
          case "roof:curved": style.id === "eastern" || style.id === "fantasy" ? c.setScalar(0.9 + r * 0.15) : c.set(style.wallTint || "#ffffff"); break;
          case "roof:cone": c.setScalar(0.9 + r * 0.15); break;
          case "crop": c.setHSL(0.13 + r * 0.12, 0.6, 0.42); break;
          case "wall": c.setScalar(tint.get(p) ?? 0.88 + r * 0.16); if (!tint.has(p)) c.multiply(wallTint); break;
          default:
            if (kind === "building") c.setScalar(vary).multiply(wallTint);
            else c.set(DEFAULT_TINT[key] ?? DEFAULT_TINT[kind] ?? "#ffffff").multiplyScalar(vary);
        }
        mesh.setColorAt(i, c);
      });
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
      mesh.castShadow = castShadow && !NO_CAST.has(kind);
      mesh.receiveShadow = kind !== "lavaglow" && kind !== "acidglow" && kind !== "glass";
      if (kind === "lavaglow" || kind === "acidglow") mesh.renderOrder = 2;
      if (kind === "glass" || kind === "hologram") mesh.renderOrder = 3;
      this.propMeshes.push(mesh);
      this.static.add(mesh);

      // Lights: a glow billboard each (and a candidate for the real point lights).
      if (kind === "lavaglow" || kind === "acidglow") continue;
      for (const p of list) {
        const light: PropLight | undefined = p.light ?? lightOf(p.kind);
        if (!light || this.lit.length >= 400) continue;
        this.lit.push({ x: p.x, y: p.y + p.h * (LIGHT_AT[p.kind] ?? 0.8), z: p.z, color: new Color(light.color), radius: light.radius, flicker: light.flicker });
      }
    }
    if (this.lit.length) {
      const N = this.lit.length;
      const g = new InstancedBufferGeometry();
      g.setAttribute("position", new Float32BufferAttribute([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 3));
      g.setAttribute("corner", new Float32BufferAttribute([-1, -1, 1, -1, -1, 1, 1, 1], 2));
      g.setIndex([0, 1, 2, 2, 1, 3]);
      const pa = new Float32Array(N * 3), ca = new Float32Array(N * 3), sf = new Float32Array(N * 2);
      this.lit.forEach((l, i) => {
        pa.set([l.x, l.y, l.z], i * 3);
        ca.set([l.color.r, l.color.g, l.color.b], i * 3);
        sf.set([MathUtils.clamp(l.radius * 0.28, 0.35, 2.2), l.flicker ? 1 : 0], i * 2);
      });
      g.setAttribute("aPos", new InstancedBufferAttribute(pa, 3));
      g.setAttribute("aCol", new InstancedBufferAttribute(ca, 3));
      g.setAttribute("aSF", new InstancedBufferAttribute(sf, 2));
      g.instanceCount = N;
      this.litMesh = new Mesh(g, this.litMat);
      this.litMesh.frustumCulled = false;
      this.litMesh.renderOrder = 7;
      this.static.add(this.litMesh);
    }

    // Water: one mesh for every body, plus a shore texture for the foam.
    if (w.water.length) {
      const pos: number[] = [], deep: number[] = [], idx: number[] = [];
      for (const b of w.water) {
        const o = pos.length / 3;
        pos.push(b.x, b.level, b.z, b.x + b.w, b.level, b.z, b.x, b.level, b.z + b.d, b.x + b.w, b.level, b.z + b.d);
        const dv = b.deep ? 1 : 0;
        deep.push(dv, dv, dv, dv);
        idx.push(o, o + 2, o + 3, o, o + 3, o + 1);
      }
      const g = new BufferGeometry();
      g.setAttribute("position", new Float32BufferAttribute(pos, 3));
      g.setAttribute("aDeep", new Float32BufferAttribute(deep, 1));
      g.setIndex(idx);
      g.computeBoundingSphere();
      const shore = new Uint8Array(S1 * S1);
      for (let i = 0; i < S1 * S1; i++) {
        const depth = WATER_LEVEL - H[i];
        shore[i] = Math.round(255 * (1 - Math.min(1, Math.max(0, depth / 0.5))));
      }
      this.shoreTex = new DataTexture(shore, S1, S1, RedFormat, UnsignedByteType);
      this.shoreTex.magFilter = LinearFilter;
      this.shoreTex.minFilter = LinearFilter;
      this.shoreTex.needsUpdate = true;
      this.waterMat.uniforms.uShore.value = this.shoreTex;
      this.waterMat.uniforms.uSize.value = S;
      this.water = new Mesh(g, this.waterMat);
      this.water.renderOrder = 1;
      this.static.add(this.water);
    }
  }

  private rectVec(r: UVRect) {
    return new Vector4(r.u0, r.vBot, r.u1 - r.u0, r.vTop - r.vBot);
  }

  private materialFor(key: string): Material {
    if (key === "lavaglow") return this.glowMat;
    if (key === "acidglow") return this.acidGlowMat;
    const have = this.propMats.get(key);
    if (have) return have;
    const map = this.atlasTex;
    const a = this.atlas;
    const tex = (cell: string, texScale = 1, extra: PropMatOpts = {}) => propMaterial(this.shared, { map, rect: a.rect(cell), texScale, ...extra });
    let m: MeshLambertMaterial;
    switch (key) {
      case "wall": m = tex("wall"); break;
      // One window row per ~1.3 units, so a 2.2-3.1 high house reads as one or two storeys.
      case "building": case "building:house": m = tex("house", 0.76); break;
      case "building:tower": case "tower:sky": m = tex("facade", 0.5, { windows: [1.4, 0.9, 0.16, 0.2] }); break;
      case "building:keep": case "tower:keep": m = tex("wall", 1, { windows: [0.6, 0.42, 0.43, 0.3] }); break;
      case "building:module": m = tex("module", 0.5, { windows: [1.1, 1.3, 0.08, 0.4] }); break;
      case "building:manor": m = tex("manor", 1, { windows: [0.75, 0.55, 0.3, 0.18] }); break;
      case "building:adobe": m = tex("adobe", 0.5); break;
      case "building:pagoda": m = tex("pagoda", 0.8); break;
      case "building:shack": m = tex("planks", 1); break;
      case "building:igloo": m = tex("igloo", 0.8); break;
      case "building:hut": m = tex("hutwall", 0.8); break;
      case "roof": m = tex("building", 0.75); break;
      case "roof:flat": m = tex("concrete", 1); break;
      case "roof:dome": m = propMaterial(this.shared, {}); break;
      case "roof:curved": m = tex("rooftile", 0.8); break;
      case "roof:cone": m = tex("thatch", 0.8); break;
      case "door": m = propMaterial(this.shared, { map, rect: a.rect("door"), local: true }); break;
      case "bridge": m = tex("bridge"); break;
      case "hull": m = tex("hull"); break;
      case "cliff": m = tex("cliff", 0.5); break;
      case "ruin": m = tex("ruins"); break;
      case "pillar": m = tex("marble"); break;
      case "machine": m = tex("panel"); break;
      case "crate": m = tex("planks"); break;
      case "stairs": m = tex("stone"); break;
      case "glass": m = propMaterial(this.shared, { glass: true }); break;
      case "tree": case "tree:glow": m = propMaterial(this.shared, { sway: 0.12, flat: true }); break;
      case "tree:alien": m = propMaterial(this.shared, { sway: 0.06, flat: true }); break;
      case "pine": m = propMaterial(this.shared, { sway: 0.08, flat: true }); break;
      case "palm": m = propMaterial(this.shared, { sway: 0.1, flat: true }); break;
      case "jungletree": m = propMaterial(this.shared, { sway: 0.07, flat: true }); break;
      case "deadtree": m = propMaterial(this.shared, { sway: 0.02, flat: true }); break;
      case "kelp": m = propMaterial(this.shared, { sway: 0.7, flat: true }); break;
      case "coral": case "tree:coral": m = propMaterial(this.shared, { sway: 0.04, flat: true }); break;
      case "bush": m = propMaterial(this.shared, { sway: 0.05, flat: true }); break;
      case "flower": m = propMaterial(this.shared, { sway: 0.15, flat: true }); break;
      case "crop": m = propMaterial(this.shared, { sway: 0.25, flat: true }); break;
      case "fire": case "torch": case "candle": case "altar": m = propMaterial(this.shared, { anim: 1, flicker: true, flat: true }); break;
      case "fountain": m = propMaterial(this.shared, { anim: 1, flat: true }); break;
      case "portal": m = propMaterial(this.shared, { anim: 2, flat: true }); break;
      case "banner": case "boat": m = propMaterial(this.shared, { anim: 3, flat: true }); break;
      case "hologram": {
        m = propMaterial(this.shared, { anim: 4, flicker: true, flat: true });
        m.transparent = true;
        m.opacity = 0.75;
        m.depthWrite = false;
        break;
      }
      case "cauldron": case "anvil": m = propMaterial(this.shared, { anim: 1, flicker: true, flat: true }); break;
      default: m = propMaterial(this.shared, { flat: true });
    }
    this.propMats.set(key, m);
    return m;
  }

  /** Terrain UVs from the atlas (variants come and go as art arrives). */
  private updateTerrainUVs() {
    if (!this.terrain || !this.terrainUV || !this.world) return;
    const tiles = this.terrain.geometry.userData.tiles as number[];
    const S = this.world.size, uv = this.terrainUV;
    tiles.forEach((ti, k) => {
      const x = ti % S, z = (ti / S) | 0;
      const r = this.atlas.tileUV(this.terrainArt[ti] ?? this.world!.ground[ti], variantAt(x, z));
      const o = k * 8;
      // Corners (x,z) (x+1,z) (x,z+1) (x+1,z+1): north edge = image top.
      uv[o] = r.u0; uv[o + 1] = r.vTop;
      uv[o + 2] = r.u1; uv[o + 3] = r.vTop;
      uv[o + 4] = r.u0; uv[o + 5] = r.vBot;
      uv[o + 6] = r.u1; uv[o + 7] = r.vBot;
    });
    this.terrain.geometry.getAttribute("uv").needsUpdate = true;
  }

  private buildLabels(w: WorldModel) {
    for (const s of this.labelSprites) {
      this.scene.remove(s);
      s.material.map?.dispose();
      s.material.dispose();
    }
    this.labelSprites = [];
    for (const l of w.labels) {
      const tex = textTexture(l.text, "#fff3c4", 44, 512, 80);
      const s = new Sprite(graded(new SpriteMaterial({ map: tex, transparent: true, depthWrite: false, fog: true }), this.shared));
      const gy = this.walk ? this.walk.groundAt(l.x, l.z) : 0;
      s.position.set(l.x, Math.max(gy, WATER_LEVEL) + 2.4, l.z);
      s.scale.set(3.2, 0.5, 1);
      s.renderOrder = 5;
      s.userData.aspect = 512 / 80;
      this.labelSprites.push(s);
      this.scene.add(s);
    }
  }

  // ------------------------------------------------------------------- tokens

  private texFor(kind: TokenKind, name: string, figure: Figure) {
    const key = this.atlas.tokenKey(kind, name, figure);
    let t = this.tokenTex.get(key);
    if (!t) {
      t = canvasTex(this.atlas.token(kind, name, figure), true);
      this.tokenTex.set(key, t);
    }
    return { key, t };
  }

  private figureOf(p: TokenPlace): Figure {
    return p.figure ?? figureFor(p.kind, p.name, p.look ?? "");
  }

  private sizeOf(kind: TokenKind, f: Figure) {
    return (TOKEN_SIZE[kind] ?? 1.3) * (f.scale || 1);
  }

  private makeToken(p: TokenPlace): Tok {
    const figure = this.figureOf(p);
    const { key, t } = this.texFor(p.kind, p.name, figure);
    const mat = graded(new SpriteMaterial({ map: t, transparent: true, alphaTest: 0.1, depthWrite: true, fog: true }), this.shared);
    const sprite = new Sprite(mat);
    sprite.center.set(0.5, 0.04);
    sprite.userData.token = p.name;
    const size = this.sizeOf(p.kind, figure);
    sprite.scale.set(size, size, 1);
    this.scene.add(sprite);
    let tag: Sprite | null = null;
    if (p.kind !== "item") {
      const tt = textTexture(p.name, KIND_LOOK[p.kind]?.col ?? "#ffffff", 34, 256, 56);
      tag = new Sprite(graded(new SpriteMaterial({ map: tt, transparent: true, depthWrite: false, fog: true }), this.shared));
      tag.scale.set(1.5, 0.33, 1);
      tag.userData.aspect = 256 / 56;
      tag.renderOrder = 6;
      this.scene.add(tag);
    }
    const pos = new Vector3(p.x, p.y, p.z);
    const tok: Tok = {
      name: p.name, kind: p.kind, figure, figKey: figureKey(figure), sprite, mat, texKey: key, tag, glow: null, bubble: null, bubbleShout: false, bubbleT: 0,
      pos, from: pos.clone(), to: pos.clone(), walkT: 1, walkDur: 1, steps: 2, teleport: false,
      alpha: 0, appear: 0, removing: false, fallen: 0, fallTarget: 0, fade: 1, fadeTarget: 1, anim: null, flash: 0, flashCol: [0.8, -0.65, -0.65], pulse: 0,
      phase: (hashString(p.name) % 1000) / 159, facing: 1, size,
    };
    this.syncGlow(tok);
    return tok;
  }

  /** The aura sprite of a glowing figure (ghosts, fire elementals, holograms). */
  private syncGlow(t: Tok) {
    const g = t.figure.glow;
    if (!g) {
      if (t.glow) { this.scene.remove(t.glow); t.glow.material.dispose(); t.glow = null; }
      return;
    }
    if (!t.glow) {
      t.glow = new Sprite(graded(new SpriteMaterial({ map: this.flareTex, transparent: true, depthWrite: false, blending: AdditiveBlending, fog: true }), this.shared));
      t.glow.renderOrder = 4;
      this.scene.add(t.glow);
    }
    t.glow.material.color.set(g);
  }

  private disposeToken(t: Tok) {
    this.scene.remove(t.sprite);
    t.mat.dispose();
    if (t.tag) { this.scene.remove(t.tag); t.tag.material.map?.dispose(); t.tag.material.dispose(); }
    if (t.bubble) { this.scene.remove(t.bubble); t.bubble.material.dispose(); }
    if (t.glow) { this.scene.remove(t.glow); t.glow.material.dispose(); }
  }

  private syncTokens(list: TokenPlace[], fresh: boolean) {
    const seen = new Set<string>();
    for (const p of list) {
      seen.add(p.name);
      let t = this.tokens.get(p.name);
      if (t && t.removing && !fresh) t.removing = false;
      if (!t || (fresh && t.kind !== p.kind)) {
        if (t) this.disposeToken(t);
        t = this.makeToken(p);
        this.tokens.set(p.name, t);
        t.appear = fresh ? 0.6 : 0;
        continue;
      }
      const figure = this.figureOf(p);
      const fk = figureKey(figure);
      if (t.kind !== p.kind || fk !== t.figKey || figure.scale !== t.figure.scale) {
        t.kind = p.kind;
        t.figure = figure;
        t.figKey = fk;
        t.size = this.sizeOf(p.kind, figure);
        const { key, t: tex } = this.texFor(t.kind, t.name, figure);
        if (key !== t.texKey) { t.mat.map = tex; t.texKey = key; t.mat.needsUpdate = true; }
        this.syncGlow(t);
      }
      const dest = new Vector3(p.x, p.y, p.z);
      if (fresh) {
        // New area: everyone is simply there.
        t.pos.copy(dest); t.from.copy(dest); t.to.copy(dest); t.walkT = 1; t.fallen = t.fallTarget = 0; t.fade = t.fadeTarget = 1;
        continue;
      }
      if (dest.distanceToSquared(t.to) > 1e-4) {
        const d = Math.hypot(dest.x - t.pos.x, dest.z - t.pos.z);
        t.from.copy(t.pos);
        t.to.copy(dest);
        t.walkT = 0;
        t.teleport = d > 18;
        t.walkDur = t.teleport ? 0.8 : MathUtils.clamp(d * 0.3, 0.8, 1.5);
        t.steps = Math.max(2, Math.round(d * 2));
        t.fallTarget = 0;
        if (t.fadeTarget < 0.05) t.fadeTarget = 1;
      }
    }
    for (const [name, t] of this.tokens) if (!seen.has(name)) t.removing = true;
  }

  /** Where a token's chest is (for hits, tracers, sparkles). */
  private chest(t: Tok, out: Vector3) {
    return out.set(t.pos.x, t.pos.y + t.size * (t.figure.floats ? 0.75 : 0.55) * (1 - t.fallen * 0.7), t.pos.z);
  }

  animate(act: Act) {
    const t = this.tokens.get(act.who);
    if (!t || t.removing) return;
    const fam = familyOf(act.verb);
    const target = act.at ? this.tokens.get(act.at) : undefined;
    const dir = new Vector3();
    if (target) dir.set(target.pos.x - t.pos.x, 0, target.pos.z - t.pos.z);
    else dir.set(this.camera.position.x - t.pos.x, 0, this.camera.position.z - t.pos.z);
    if (dir.lengthSq() < 1e-6) dir.set(0, 0, 1);
    dir.normalize();
    t.anim = { fam, t: 0, dur: ACT_DUR[fam] ?? 0.7, dir, at: act.at ?? null, hit: false, tick: 0 };
    if (t.fadeTarget < 0.05 && fam !== "vanish") t.fadeTarget = 1;
    const c = this.chest(t, _v1);
    switch (fam) {
      case "hurt": t.flash = 0.5; t.flashCol = [0.8, -0.65, -0.65]; this.burstAdd(c.x, c.y, c.z, 10, [1, 0.25, 0.15], 1.2, 0.8, 0.08, 0.6); this.addShake(0.15, t.pos); break;
      case "fall": t.fallTarget = 1; t.flash = 0.3; t.flashCol = [0.8, -0.65, -0.65]; break;
      case "die": t.fallTarget = 1; t.fadeTarget = 0.4; t.flash = 0.4; t.flashCol = [0.8, -0.65, -0.65]; break;
      case "rise": t.fallTarget = 0; t.fadeTarget = Math.max(t.fadeTarget, 1); break;
      case "cast": t.pulse = 1.1; break;
      case "summon": t.pulse = 1.1; break;
      case "talk": this.showBubble(t, false); break;
      case "shout": this.showBubble(t, true); this.addShake(0.2, t.pos); break;
      case "use": case "open": this.burstAdd(c.x, c.y, c.z, 10, [1, 0.85, 0.4], 0.8, 0.8, 0.07, 0.7); break;
      case "defend": {
        t.flash = 0.35; t.flashCol = [0.2, 0.4, 0.9];
        for (let i = 0; i < 16; i++) {
          const a = (i / 15 - 0.5) * 2.2, ca = Math.cos(a), sa = Math.sin(a);
          const dx = dir.x * ca - dir.z * sa, dz = dir.x * sa + dir.z * ca;
          this.fxAdd.spawn(c.x + dx * 0.45, c.y + (Math.random() - 0.3) * 0.6, c.z + dz * 0.45, dx * 0.3, 0.1, dz * 0.3, 0.5, 0.75, 1.3, 0.12, 0.45, 0, 0);
        }
        break;
      }
      case "vanish": t.fadeTarget = 0; t.flash = 0.4; t.flashCol = [0.8, 0.8, 0.8]; this.burstAdd(c.x, c.y, c.z, 22, [0.9, 0.9, 1.2], 1.6, 0.6, 0.1, 0.7); this.flare(c.x, c.y, c.z, 0xffffff, 1.8, 0.35); break;
      case "appear": t.fade = 0; t.fadeTarget = 1; t.flash = 0.4; t.flashCol = [0.8, 0.8, 0.8]; this.burstAdd(c.x, c.y, c.z, 22, [0.9, 0.9, 1.2], 1.6, 0.6, 0.1, 0.7); this.flare(c.x, c.y, c.z, 0xffffff, 1.8, 0.35); break;
      case "explode": t.flash = 0.6; t.flashCol = [0.9, 0.3, -0.5]; this.addShake(0.5, t.pos); break;
      case "celebrate": this.confetti(c.x, c.y + 0.3, c.z); break;
      case "grieve": break;
    }
  }

  private showBubble(t: Tok, shout: boolean) {
    if (!t.bubble) {
      t.bubble = new Sprite(graded(new SpriteMaterial({ map: this.bubbleTex, transparent: true, depthWrite: false, fog: true }), this.shared));
      t.bubble.scale.set(0.5, 0.375, 1);
      t.bubble.renderOrder = 7;
      this.scene.add(t.bubble);
    }
    if (t.bubbleShout !== shout) {
      t.bubble.material.map = shout ? this.shoutTex : this.bubbleTex;
      t.bubble.material.needsUpdate = true;
      t.bubbleShout = shout;
    }
    t.bubble.scale.set(shout ? 0.62 : 0.5, shout ? 0.46 : 0.375, 1);
    t.bubbleT = shout ? 2 : 2.5;
  }

  // ------------------------------------------------------------------- effects

  /** Glowing sparks in all directions. col is a base colour; each spark varies a little. */
  private burstAdd(x: number, y: number, z: number, count: number, col: RGB, speed: number, up: number, size: number, life: number, grav = -1.2) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2, r = 0.5 + Math.random() * 0.5;
      const v = 0.85 + Math.random() * 0.3;
      this.fxAdd.spawn(
        x + (Math.random() - 0.5) * 0.15, y + (Math.random() - 0.5) * 0.15, z + (Math.random() - 0.5) * 0.15,
        Math.cos(a) * speed * r, up * (0.4 + Math.random() * 1.2) * speed, Math.sin(a) * speed * r,
        col[0] * v, col[1] * v, col[2] * v, size * (0.7 + Math.random() * 0.6), life * (0.7 + Math.random() * 0.6), grav,
      );
    }
  }

  /** Soft puffs (smoke, dust, mist, blood) — alpha blended. */
  private burstSmoke(x: number, y: number, z: number, count: number, col: RGB, speed: number, up: number, size: number, life: number, grow = 2.5, grav = 0.2, spread = 0.4) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2, r = Math.random();
      const v = 0.85 + Math.random() * 0.3;
      this.fxSmoke.spawn(
        x + Math.cos(a) * r * spread, y + Math.random() * 0.3, z + Math.sin(a) * r * spread,
        Math.cos(a) * speed * r, up * (0.5 + Math.random()), Math.sin(a) * speed * r,
        col[0] * v, col[1] * v, col[2] * v, size * (0.7 + Math.random() * 0.6), life * (0.7 + Math.random() * 0.6), grav, grow, 0.95,
      );
    }
  }

  private confetti(x: number, y: number, z: number) {
    const cols: RGB[] = [[1, 0.3, 0.3], [0.3, 1, 0.4], [0.3, 0.6, 1], [1, 0.9, 0.3], [1, 0.4, 1]];
    for (let i = 0; i < 30; i++) {
      const a = Math.random() * Math.PI * 2, r = 0.4 + Math.random() * 1.1;
      const c = cols[i % cols.length];
      this.fxAdd.spawn(x, y, z, Math.cos(a) * r, 2 + Math.random() * 2, Math.sin(a) * r, c[0], c[1], c[2], 0.07, 1.2 + Math.random() * 0.6, -3, 0, 0.97);
    }
  }

  private flare(x: number, y: number, z: number, color: number, size: number, dur: number) {
    let f = this.flares[0];
    for (const c of this.flares) if (c.t >= c.dur) { f = c; break; } else if (c.t / c.dur > f.t / f.dur) f = c;
    f.t = 0;
    f.dur = dur;
    f.size = size;
    f.s.position.set(x, y, z);
    f.s.material.color.set(color);
    f.s.visible = true;
  }

  /** Light the scene for a moment: a real point light (high/ultra) and a hemisphere wash (all tiers). */
  private lightUp(x: number, y: number, z: number, color: number, power: number) {
    this.fxLight.position.set(x, y + 0.5, z);
    this.fxLight.color.set(color);
    this.fxLightI = Math.max(this.fxLightI, power * 6);
    const d = Math.hypot(x - this.camera.position.x, z - this.camera.position.z);
    this.boost = Math.max(this.boost, power * MathUtils.clamp(1 - d / 25, 0, 1));
    this.boostCol.set(color);
  }

  private addShake(amount: number, at?: { x: number; z: number }) {
    let k = 1;
    if (at) k = MathUtils.clamp(1 - Math.hypot(at.x - this.camera.position.x, at.z - this.camera.position.z) / 30, 0.15, 1);
    this.shake = Math.max(this.shake, amount * k * (0.35 + (this.mood?.shake ?? 0.3)));
  }

  private linger(kind: string, x: number, y: number, z: number, dur: number, obj: Object3D | null = null, col: RGB = [1, 1, 1]): Linger {
    const l: Linger = { kind, t: 0, dur, x, y, z, tx: x, ty: y, tz: z, emit: 0, obj, col };
    this.lingers.push(l);
    return l;
  }

  /** A line of quick sparks from a to b (gunshots, lasers). */
  private tracer(a: Vector3, b: Vector3, col: RGB) {
    const d = a.distanceTo(b);
    const n = Math.min(24, Math.max(6, Math.round(d * 3)));
    for (let i = 0; i <= n; i++) {
      const k = i / n;
      this.fxAdd.spawn(a.x + (b.x - a.x) * k, a.y + (b.y - a.y) * k, a.z + (b.z - a.z) * k, 0, 0, 0, col[0], col[1], col[2], 0.06, 0.12 + k * 0.12, 0, 0);
    }
  }

  effect(kind: FxKind, x: number, y: number, z: number) {
    if (this.disposed) return;
    // Idempotent-safe: the same effect at the same spot within a moment fires once.
    for (const r of this.recentFx) if (r.kind === kind && this.clock - r.t < 0.3 && Math.hypot(r.x - x, r.z - z) < 0.6) return;
    this.recentFx.push({ kind, x, z, t: this.clock });
    if (this.recentFx.length > 16) this.recentFx.shift();
    if (!Number.isFinite(y)) y = this.walk ? this.walk.groundAt(x, z) : 0;
    const cy = y + 0.6;
    switch (kind) {
      case "explosion":
        this.burstAdd(x, cy, z, 46, [1.4, 0.7, 0.25], 3.4, 0.8, 0.18, 0.7, -2);
        this.burstAdd(x, cy, z, 18, [1.5, 1.2, 0.6], 1.6, 0.6, 0.3, 0.35, 0);
        this.burstSmoke(x, y + 0.3, z, 16, [0.22, 0.2, 0.19], 1.2, 0.9, 0.7, 2.4, 2.5, 0.25, 0.6);
        this.flare(x, cy, z, 0xffa040, 5, 0.45);
        this.lightUp(x, y, z, 0xff9a40, 1.4);
        this.addShake(0.9, { x, z });
        break;
      case "fire": {
        const l = this.linger("fire", x, y, z, 3.2);
        l.col = [1.3, 0.6, 0.2];
        this.flare(x, cy, z, 0xff7a20, 2.2, 0.4);
        this.lightUp(x, y, z, 0xff8a30, 0.6);
        break;
      }
      case "smoke":
        this.burstSmoke(x, y + 0.2, z, 22, [0.35, 0.34, 0.33], 0.6, 0.6, 0.55, 2.8, 3, 0.15, 0.5);
        break;
      case "magic":
        this.burstAdd(x, cy, z, 34, [0.7, 0.45, 1.3], 1.4, 0.9, 0.11, 1.0, -0.3);
        this.burstAdd(x, cy, z, 14, [0.4, 0.8, 1.4], 0.8, 1.2, 0.08, 1.2, 0.4);
        this.flare(x, cy, z, 0xa070ff, 2.4, 0.5);
        this.lightUp(x, y, z, 0xa070ff, 0.6);
        break;
      case "lightning":
        this.strike(x, y, z);
        break;
      case "portal": {
        const ring = this.rings.find((r) => !r.visible) ?? this.rings[0];
        ring.visible = true;
        ring.scale.setScalar(0.01);
        ring.position.set(x, y + 1.1, z);
        const l = this.linger("portal", x, y + 1.1, z, 3.2, ring, [0.7, 0.4, 1.4]);
        l.emit = 0;
        this.flare(x, y + 1.1, z, 0xa060ff, 2.5, 0.6);
        this.lightUp(x, y, z, 0xa060ff, 0.7);
        break;
      }
      case "heal":
        for (let i = 0; i < 26; i++) {
          const a = Math.random() * Math.PI * 2, r = Math.random() * 0.5;
          this.fxAdd.spawn(x + Math.cos(a) * r, y + 0.1 + Math.random() * 0.6, z + Math.sin(a) * r, 0, 0.6 + Math.random() * 0.8, 0, 0.4, 1.3, 0.5, 0.09, 1.2 + Math.random() * 0.5, 0, 0);
        }
        this.flare(x, cy, z, 0x60ff90, 1.8, 0.6);
        this.lightUp(x, y, z, 0x60ff90, 0.35);
        break;
      case "blood":
        for (let i = 0; i < 18; i++) {
          const a = Math.random() * Math.PI * 2, r = 0.5 + Math.random() * 1.2;
          this.fxSmoke.spawn(x, cy, z, Math.cos(a) * r, 0.8 + Math.random() * 1.5, Math.sin(a) * r, 0.45, 0.02, 0.03, 0.07 + Math.random() * 0.06, 0.6 + Math.random() * 0.4, -6, 0, 0.98);
        }
        break;
      case "sparks":
        this.burstAdd(x, cy, z, 22, [1.5, 1.2, 0.6], 2.6, 0.8, 0.05, 0.45, -5);
        this.flare(x, cy, z, 0xffe0a0, 0.9, 0.15);
        break;
      case "splash":
        for (let i = 0; i < 26; i++) {
          const a = Math.random() * Math.PI * 2, r = 0.3 + Math.random() * 0.9;
          this.fxSmoke.spawn(x, y + 0.1, z, Math.cos(a) * r, 2 + Math.random() * 2.5, Math.sin(a) * r, 0.75, 0.88, 1, 0.08 + Math.random() * 0.07, 0.8 + Math.random() * 0.3, -9, 0.5, 0.99);
        }
        this.burstSmoke(x, y + 0.05, z, 6, [0.85, 0.92, 1], 0.8, 0.1, 0.4, 0.8, 2, 0, 0.3);
        break;
      case "quake": {
        this.linger("quake", x, y, z, 1.4);
        this.burstSmoke(x, y + 0.05, z, 18, [0.55, 0.47, 0.38], 1.8, 0.4, 0.6, 1.8, 2.5, 0, 1.5);
        this.addShake(1, { x, z });
        break;
      }
      case "flash":
        this.flare(x, cy, z, 0xffffff, 4.5, 0.35);
        this.burstAdd(x, cy, z, 16, [1.4, 1.4, 1.4], 2, 0.5, 0.08, 0.35, 0);
        this.lightUp(x, y, z, 0xffffff, 1.1);
        break;
      case "darkness":
        for (let i = 0; i < 26; i++) {
          const a = Math.random() * Math.PI * 2, r = 0.6 + Math.random() * 1.2;
          this.fxSmoke.spawn(x, cy - 0.3 + Math.random() * 0.6, z, Math.cos(a) * r, (Math.random() - 0.3) * 0.5, Math.sin(a) * r, 0.06, 0.02, 0.1, 0.5, 1.8 + Math.random() * 0.8, 0, 2.6, 0.94);
        }
        this.burstAdd(x, cy, z, 10, [0.5, 0.15, 0.8], 1, 0.5, 0.08, 1, 0);
        this.boost = Math.max(this.boost, 0.5);
        this.boostCol.set(0x000000);
        break;
      case "light": {
        const beam = this.beams.find((b) => !b.visible) ?? this.beams[0];
        beam.visible = true;
        beam.position.set(x, y + 7, z);
        this.linger("beam", x, y, z, 1.6, beam);
        this.flare(x, y + 0.3, z, 0xfff0c0, 2.8, 0.7);
        this.burstAdd(x, y + 0.2, z, 20, [1.4, 1.3, 0.9], 0.6, 1.4, 0.08, 1.2, 0.3);
        this.lightUp(x, y, z, 0xfff0c0, 0.9);
        break;
      }
      case "ice":
        this.burstAdd(x, cy, z, 28, [0.7, 1.1, 1.5], 2.4, 0.5, 0.08, 0.6, -3);
        this.burstSmoke(x, y + 0.1, z, 10, [0.85, 0.93, 1], 0.7, 0.2, 0.6, 1.6, 2, 0, 0.5);
        this.flare(x, cy, z, 0xa8e8ff, 2, 0.35);
        this.lightUp(x, y, z, 0xa8e8ff, 0.5);
        break;
      case "poison":
        for (let i = 0; i < 22; i++) {
          const a = Math.random() * Math.PI * 2, r = Math.random() * 0.7;
          this.fxSmoke.spawn(x + Math.cos(a) * r, y + 0.1 + Math.random() * 0.3, z + Math.sin(a) * r, Math.cos(a) * 0.2, 0.3 + Math.random() * 0.5, Math.sin(a) * 0.2, 0.35, 0.75, 0.15, 0.35, 1.6 + Math.random() * 0.8, 0.05, 2, 0.95);
        }
        this.burstAdd(x, y + 0.3, z, 14, [0.5, 1.3, 0.3], 0.5, 1, 0.07, 1.1, 0.2);
        break;
    }
  }

  /** A lightning bolt from the sky to (x, y, z): a jagged ribbon, a flash of the whole sky, sparks. */
  private strike(x: number, y: number, z: number) {
    const N = 12;
    const top = _v2.set(x + (Math.random() - 0.5) * 3, y + 16, z + (Math.random() - 0.5) * 3);
    const cam = this.camera.position;
    let px = top.x, py = top.y, pz = top.z;
    let o = 0;
    for (let i = 0; i < N; i++) {
      const k = (i + 1) / N;
      let nx = top.x + (x - top.x) * k, ny = top.y + (y - top.y) * k, nz = top.z + (z - top.z) * k;
      if (i < N - 1) { nx += (Math.random() - 0.5) * 1.1; nz += (Math.random() - 0.5) * 1.1; }
      // A ribbon segment turned to the camera.
      _v3.set(nx - px, ny - py, nz - pz);
      _v4.set((px + nx) / 2 - cam.x, (py + ny) / 2 - cam.y, (pz + nz) / 2 - cam.z);
      _v3.cross(_v4).normalize().multiplyScalar(0.07 + (1 - k) * 0.05);
      const quad = [px - _v3.x, py - _v3.y, pz - _v3.z, px + _v3.x, py + _v3.y, pz + _v3.z, nx + _v3.x, ny + _v3.y, nz + _v3.z,
        px - _v3.x, py - _v3.y, pz - _v3.z, nx + _v3.x, ny + _v3.y, nz + _v3.z, nx - _v3.x, ny - _v3.y, nz - _v3.z];
      for (let j = 0; j < 18; j++) this.boltPos[o++] = quad[j];
      px = nx; py = ny; pz = nz;
    }
    this.bolt.geometry.getAttribute("position").needsUpdate = true;
    this.bolt.visible = true;
    this.boltT = 0;
    this.lightning.t = 0;
    this.burstAdd(x, y + 0.2, z, 24, [1.2, 1.3, 1.6], 2.8, 0.7, 0.06, 0.5, -5);
    this.burstSmoke(x, y + 0.1, z, 6, [0.3, 0.3, 0.32], 0.6, 0.6, 0.4, 1.5);
    this.lightUp(x, y, z, 0xdfe8ff, 1.2);
    this.addShake(0.45, { x, z });
  }

  private updateEffects(dt: number) {
    // Flares.
    for (const f of this.flares) {
      if (!f.s.visible) continue;
      f.t += dt;
      const k = f.t / f.dur;
      if (k >= 1) { f.s.visible = false; continue; }
      const sz = f.size * (0.55 + 0.45 * Math.min(1, f.t / 0.08));
      f.s.scale.set(sz, sz, 1);
      f.s.material.opacity = (1 - k) * (1 - k);
    }
    // Bolt.
    if (this.boltT >= 0) {
      this.boltT += dt;
      (this.bolt.material as MeshBasicMaterial).opacity = this.boltT < 0.08 ? 1 : this.boltT < 0.14 ? 0.2 : this.boltT < 0.24 ? 0.9 : Math.max(0, 0.7 - (this.boltT - 0.24) * 4);
      if (this.boltT > 0.45) { this.bolt.visible = false; this.boltT = -1; }
    }
    // Z's.
    for (const z of this.zs) {
      if (!z.s.visible) continue;
      z.t += dt;
      if (z.t > 1.6) { z.s.visible = false; continue; }
      z.s.position.y += dt * 0.35;
      z.s.position.x += Math.sin(z.t * 4) * dt * 0.2;
      z.s.material.opacity = Math.min(1, z.t * 4) * (1 - z.t / 1.6);
      const sc = 0.22 + z.t * 0.12;
      z.s.scale.set(sc, sc, 1);
    }
    // Lingering effects.
    for (let i = this.lingers.length - 1; i >= 0; i--) {
      const l = this.lingers[i];
      l.t += dt;
      const k = l.t / l.dur;
      const done = k >= 1;
      switch (l.kind) {
        case "fire": {
          l.emit += dt * (done ? 0 : 40 * (1 - k * 0.6));
          while (l.emit >= 1) {
            l.emit -= 1;
            const a = Math.random() * Math.PI * 2, r = Math.random() * 0.4;
            const hot = Math.random();
            this.fxAdd.spawn(l.x + Math.cos(a) * r, l.y + 0.05, l.z + Math.sin(a) * r, (Math.random() - 0.5) * 0.3, 1 + Math.random() * 1.2, (Math.random() - 0.5) * 0.3, 1.4, 0.45 + hot * 0.6, 0.1 + hot * 0.2, 0.16 + Math.random() * 0.1, 0.45 + Math.random() * 0.3, 0.4, -0.6, 0.97);
            if (Math.random() < 0.12) this.fxSmoke.spawn(l.x, l.y + 0.7, l.z, (Math.random() - 0.5) * 0.3, 0.6, (Math.random() - 0.5) * 0.3, 0.25, 0.24, 0.23, 0.35, 1.8, 0.1, 2.5, 0.97);
          }
          this.fxLight.position.set(l.x, l.y + 0.6, l.z);
          this.fxLightI = Math.max(this.fxLightI, 2.5 * (1 - k) * (0.85 + Math.random() * 0.3));
          break;
        }
        case "portal": {
          const ring = l.obj as Mesh;
          const grow = Math.min(1, l.t / 0.35), shrink = Math.min(1, (l.dur - l.t) / 0.45);
          ring.scale.setScalar(Math.max(0.01, Math.min(grow, shrink)) * 1.05);
          ring.lookAt(this.camera.position.x, ring.position.y, this.camera.position.z);
          ring.rotateZ(l.t * 3);
          (ring.material as MeshBasicMaterial).opacity = 0.9 * Math.min(grow, shrink);
          l.emit += dt * (done ? 0 : 50);
          while (l.emit >= 1) {
            l.emit -= 1;
            const a = Math.random() * Math.PI * 2;
            // On the ring (in the ring's plane, which faces the camera), drifting inward.
            _v3.set(Math.cos(a), Math.sin(a), 0).applyQuaternion(ring.quaternion);
            const R = ring.scale.x;
            this.fxAdd.spawn(l.x + _v3.x * R, l.y + _v3.y * R, l.z + _v3.z * R, -_v3.x * 0.9, -_v3.y * 0.9, -_v3.z * 0.9, 0.7, 0.4, 1.4, 0.09, 0.6, 0, 0, 1);
          }
          if (done) ring.visible = false;
          break;
        }
        case "beam": {
          const b = l.obj as Mesh;
          const op = Math.min(1, l.t / 0.15) * Math.min(1, (l.dur - l.t) / 0.6);
          (b.material as MeshBasicMaterial).opacity = Math.max(0, op) * 0.75;
          b.scale.set(0.6 + 0.4 * Math.min(1, l.t / 0.2), 1, 0.6 + 0.4 * Math.min(1, l.t / 0.2));
          if (done) b.visible = false;
          break;
        }
        case "quake":
          this.shake = Math.max(this.shake, 0.5 * (1 - k) * (0.35 + this.mood.shake));
          if (Math.random() < dt * 20) this.burstSmoke(l.x + (Math.random() - 0.5) * 5, l.y + 0.05, l.z + (Math.random() - 0.5) * 5, 2, [0.55, 0.47, 0.38], 0.5, 0.4, 0.4, 1.2, 2, 0, 0.3);
          break;
        case "throw": {
          // A projectile on an arc from (x,y,z) to (tx,ty,tz).
          const kk = Math.min(1, k);
          const px = l.x + (l.tx - l.x) * kk, pz = l.z + (l.tz - l.z) * kk;
          const py = l.y + (l.ty - l.y) * kk + Math.sin(Math.PI * kk) * (0.6 + Math.hypot(l.tx - l.x, l.tz - l.z) * 0.15);
          this.fxAdd.spawn(px, py, pz, 0, 0, 0, l.col[0], l.col[1], l.col[2], 0.16, 0.05, 0, 0);
          this.fxAdd.spawn(px, py, pz, 0, 0, 0, l.col[0] * 0.6, l.col[1] * 0.6, l.col[2] * 0.6, 0.08, 0.25, 0, 0);
          if (done) { this.burstAdd(l.tx, l.ty, l.tz, 14, l.col, 1.4, 0.7, 0.07, 0.5); }
          break;
        }
      }
      if (done) this.lingers.splice(i, 1);
    }
    // Recent-effect memory expires.
    while (this.recentFx.length && this.clock - this.recentFx[0].t > 1) this.recentFx.shift();
    this.fxAdd.update(dt);
    this.fxSmoke.update(dt);
  }

  pick(px: number, py: number): string | null {
    const ndc = new Vector2((px / this.cssW) * 2 - 1, -(py / this.cssH) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const sprites: Sprite[] = [];
    for (const t of this.tokens.values()) if (!t.removing && t.sprite.visible && t.mat.opacity > 0.3) sprites.push(t.sprite);
    const hit = this.raycaster.intersectObjects(sprites, false)[0];
    return hit ? (hit.object.userData.token as string) : null;
  }

  tokenPos(name: string) {
    const t = this.tokens.get(name);
    return t ? { x: t.pos.x, y: t.pos.y, z: t.pos.z } : null;
  }

  setCamera(pose: CameraPose) {
    if (this.pinPose) pose = this.pinPose;
    const c = this.camera;
    this.camBase.set(pose.x, pose.y, pose.z);
    this.camPitch = pose.pitch;
    this.camYaw = pose.yaw;
    c.position.copy(this.camBase);
    c.rotation.set(pose.pitch, pose.yaw, 0, "YXZ");
    if (Math.abs(c.fov - pose.fov) > 1e-3) {
      c.fov = pose.fov;
      c.updateProjectionMatrix();
      this.updateFxScale();
    }
  }

  resize(cssWidth: number, cssHeight: number) {
    this.cssW = Math.max(1, Math.floor(cssWidth));
    this.cssH = Math.max(1, Math.floor(cssHeight));
    this.dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    this.camera.aspect = this.cssW / this.cssH;
    this.camera.updateProjectionMatrix();
    this.applyScale(true);
  }

  // ------------------------------------------------------------------- per frame

  private setParticles(points: Points, mat: ShaderMaterial, cfg: PCfg | null, count: number, start: number) {
    const total = (points.geometry.getAttribute("position") as BufferAttribute).count;
    const n = cfg ? Math.min(count, total) : 0;
    points.geometry.setDrawRange(Math.max(0, Math.min(start, total - n)), n);
    points.visible = n > 0;
    if (!cfg) return;
    const u = mat.uniforms;
    u.uFall.value = cfg.fall;
    (u.uWind.value as Vector3).set(cfg.wind[0], 0, cfg.wind[1]);
    u.uWobble.value = cfg.wobble;
    u.uSize.value = cfg.size;
    (u.uColor.value as Color).set(cfg.color);
    (u.uColor2.value as Color).set(cfg.color2);
    u.uOpacity.value = cfg.opacity;
    u.uShape.value = cfg.shape;
    u.uFlicker.value = cfg.flicker ?? 0;
    u.uAdd.value = cfg.add ? 1 : 0;
    u.uBox.value = cfg.box ?? 26;
    u.uHeight.value = cfg.height ?? 16;
    mat.blending = cfg.add ? AdditiveBlending : NormalBlending;
  }

  private updateWeatherCount() {
    const spec = TIERS[this.tier];
    const k = this.weatherKind;
    const amb = this.ambientKind;
    // Rain is streak quads (this.rain): the weather's, or the style's light ambient drizzle.
    const wet = k === "rain" || k === "storm";
    const ambRain = !wet && amb === "rain";
    const rg = this.rain.geometry as InstancedBufferGeometry;
    const maxRain = (rg.getAttribute("aSeed") as InstancedBufferAttribute).count;
    rg.instanceCount = wet ? Math.min(maxRain, Math.floor(spec.particles * (k === "storm" ? 1.75 : 1.25))) : ambRain ? Math.floor(spec.particles * 0.5) : 0;
    this.rain.visible = rg.instanceCount > 0;
    const ru = this.rainMat.uniforms;
    ru.uFall.value = k === "storm" ? 17 : 13;
    ru.uLen.value = k === "storm" ? 1.0 : 0.8;
    ru.uOpacity.value = k === "storm" ? 0.55 : ambRain ? 0.3 : 0.45;
    (ru.uWind.value as Vector3).set(k === "storm" ? 4 : 1.4, 0, k === "storm" ? 2 : 0.6);
    // Weather motes (snow, sand, ash, leaves, embers, spores…).
    const wc = PARTICLES[k] ?? null;
    this.setParticles(this.weather, this.weatherMat, wc, wc ? Math.floor(spec.particles * wc.share) : 0, 0);
    // The style's ambient motes, from the far end of the shared buffer.
    const ac = amb === "none" || amb === "rain" ? null : PARTICLES[amb === "embers" ? "a-embers" : amb === "ash" ? "a-ash" : amb] ?? null;
    const an = ac ? Math.max(ac.share * spec.particles, spec.particles ? 24 : 0) : 0;
    this.setParticles(this.ambient, this.ambientMat, ac, Math.floor(an), TIERS.ultra.particles - Math.floor(an));
  }

  private updateEnv(dt: number) {
    lerpEnv(this.env, this.envTarget, 1 - Math.exp(-dt * 1.2));
    const e = this.env;
    const indoor = !!this.world?.indoor;

    // Lightning in storms (and from `lightning` effects).
    if (this.weatherKind === "storm") {
      this.lightning.next -= dt;
      if (this.lightning.next <= 0) { this.lightning.t = 0; this.lightning.next = 3 + Math.random() * 7; }
    }
    this.flash = 0;
    if (this.lightning.t >= 0) {
      const lt = (this.lightning.t += dt);
      this.flash = lt < 0.08 ? 1 : lt < 0.16 ? 0.2 : lt < 0.26 ? 0.8 : Math.max(0, 0.6 - (lt - 0.26) * 3);
      if (lt > 0.5) this.lightning.t = -1;
    }
    this.boost *= Math.exp(-dt * 5);
    this.fxLightI *= Math.exp(-dt * 6);

    this.fog.color.copy(e.fog).lerp(_flashSky, this.flash * 0.6);
    this.fog.near = e.fogNear;
    this.fog.far = Math.max(e.fogNear + 1, e.fogFar);
    const far = e.fogFar + 4;
    if (Math.abs(this.camera.far - far) > 0.5) { this.camera.far = far; this.camera.updateProjectionMatrix(); }

    this.sky.visible = !indoor;
    this.renderer.setClearColor(indoor ? (this.style.underwater ? 0x04161e : 0x000000) : e.fog, 1);
    const su = this.skyMat.uniforms;
    (su.uTop.value as Color).copy(e.top);
    (su.uHorizon.value as Color).copy(e.horizon);
    (su.uSunDir.value as Vector3).copy(e.sunDir);
    (su.uSunCol.value as Color).copy(e.sunCol);
    su.uSunSize.value = e.sunSize;
    su.uStars.value = e.stars;
    su.uMoon.value = e.moon;
    su.uFlash.value = this.flash * 0.9;
    su.uStarsBelow.value = this.style.id === "space" ? 1 : 0;
    (su.uMoonDir.value as Vector3).copy(e.sunDir);
    this.sky.position.copy(this.camera.position);
    this.sky.scale.setScalar(this.camera.far * 0.85);

    this.hemi.color.copy(e.hemiSky);
    this.hemi.groundColor.copy(e.hemiGround);
    // Lightning lights the whole scene: a cold white wash from the sky. Blasts add a warm one.
    this.hemi.color.lerp(_flashHemi, this.flash * 0.7);
    let hi = e.hemiI + this.flash * 4;
    if (this.boost > 0.01) {
      if (this.boostCol.r + this.boostCol.g + this.boostCol.b < 0.05) hi *= 1 - this.boost * 0.6;
      else { this.hemi.color.lerp(this.boostCol, Math.min(1, this.boost * 0.6)); hi += this.boost * 2.2; }
    }
    this.hemi.intensity = hi;
    this.sun.color.copy(e.sunCol).lerp(_flashSun, this.flash);
    this.sun.intensity = e.sunI + this.flash * 3;
    const flicker = 1 + Math.sin(this.clock * 9.1) * 0.04 + Math.sin(this.clock * 23.7) * 0.03;
    this.torch.intensity = e.torch * flicker;
    this.fxLight.intensity = this.lightsOn ? this.fxLightI : 0;

    // Sun (and its shadow box) follows the camera, snapped to shadow texels so edges don't crawl.
    const cam = this.camera.position;
    const fwd = _v1.set(0, 0, -1).applyQuaternion(this.camera.quaternion);
    fwd.y = 0;
    if (fwd.lengthSq() > 1e-6) fwd.normalize();
    const focus = _v2.set(cam.x + fwd.x * 8, 0, cam.z + fwd.z * 8);
    const texel = 36 / this.sun.shadow.mapSize.x;
    focus.x = Math.round(focus.x / texel) * texel;
    focus.z = Math.round(focus.z / texel) * texel;
    this.sun.target.position.copy(focus);
    this.sun.position.copy(focus).addScaledVector(e.sunDir, 50);
    this.sun.target.updateMatrixWorld();

    this.shared.wind.value = e.wind;
    this.shared.caustic.value = e.caustic;
    this.shared.winOn.value = e.winOn;
    const wu = this.waterMat.uniforms;
    // What the water reflects: a darkened sky, so distant water doesn't glow like a pale plate.
    (wu.uSky.value as Color).copy(indoor ? _dark : e.horizon).lerp(e.top, 0.5).multiplyScalar(0.72);
    (wu.uSunDir.value as Vector3).copy(e.sunDir);
    (wu.uSunCol.value as Color).copy(e.sunCol).multiplyScalar(Math.min(1, e.sunI / 2) * (e.sunSize > 0.05 || e.moon > 0.05 ? 1 : 0.25));
    (wu.uShallow.value as Color).copy(e.water);
    // Foam is lit like everything else (no glowing white surf at night).
    wu.uFoamLight.value = MathUtils.clamp(0.25 + e.hemiI * 0.35 + e.sunI * 0.15 + this.flash, 0.3, 1);
    (wu.uDeep.value as Color).copy(e.water).multiplyScalar(0.45);
    (this.weatherMat.uniforms.uCam.value as Vector3).copy(cam);
    (this.ambientMat.uniforms.uCam.value as Vector3).copy(cam);
    (this.rainMat.uniforms.uCam.value as Vector3).copy(cam);
    // Rain is lit by the scene: brighter in a lit scene and in a flash, never lost against night.
    const rl = Math.min(1.25, 0.55 + e.hemiI * 0.35 + e.sunI * 0.08);
    (this.rainMat.uniforms.uColor.value as Color).set(0xaebcd4).multiplyScalar(rl).lerp(_white, this.flash * 0.8);
    const nightish = this.world?.time === "night" ? 0.2 : 0;
    this.glowMat.opacity = 0.35 + 0.15 * Math.sin(this.clock * 2.3) + nightish;
    this.acidGlowMat.opacity = 0.3 + 0.12 * Math.sin(this.clock * 1.9 + 1) + nightish;
    // Glow billboards show more in the dark.
    const dark = MathUtils.clamp(1 - (e.sunI * 0.3 + e.hemiI * 0.3), 0, 1);
    this.litMat.uniforms.uI.value = 0.08 + 1.0 * dark * dark;

    // Underwater god rays.
    const rays = this.style.underwater && !indoor && this.lightsOn;
    this.rays.visible = rays;
    if (rays) {
      this.rays.position.set(cam.x, Math.max(0, cam.y - 2), cam.z);
      this.rays.rotation.y = this.clock * 0.03;
      (this.rays.material as MeshBasicMaterial).opacity = (0.07 + 0.03 * Math.sin(this.clock * 0.7)) * (this.world?.time === "night" ? 0.3 : 1);
    }

    // Grade: ease toward this world's style × mood.
    const gk = 1 - Math.exp(-dt * 1.5);
    const g = this.gradeNow;
    g.tint.lerp(this.grade.tint, gk);
    g.sat += (this.grade.sat - g.sat) * gk;
    g.con += (this.grade.con - g.con) * gk;
    this.shared.gradeTint.value.set(g.tint.r - 1, g.tint.g - 1, g.tint.b - 1);
    this.shared.gradeSC.value.set(g.sat - 1, g.con - 1);

    // The nearest glowing props get the real point lights (high/ultra).
    if (this.lightsOn) {
      const L = this.lit;
      let b0 = -1, b1 = -1, b2 = -1, d0 = Infinity, d1 = Infinity, d2 = Infinity;
      for (let i = 0; i < L.length; i++) {
        const l = L[i];
        const d = (l.x - cam.x) ** 2 + (l.z - cam.z) ** 2;
        if (d > 400) continue;
        if (d < d0) { b2 = b1; d2 = d1; b1 = b0; d1 = d0; b0 = i; d0 = d; }
        else if (d < d1) { b2 = b1; d2 = d1; b1 = i; d1 = d; }
        else if (d < d2) { b2 = i; d2 = d; }
      }
      const pick = [b0, b1, b2];
      for (let j = 0; j < PROP_LIGHTS; j++) {
        const pl = this.propLights[j];
        const i = pick[j];
        if (i === undefined || i < 0) { pl.intensity = 0; continue; }
        const l = L[i];
        pl.position.set(l.x, l.y + 0.1, l.z);
        pl.color.copy(l.color);
        pl.distance = l.radius * 1.4;
        const f = l.flicker ? 1 + Math.sin(this.clock * 9.3 + i) * 0.12 + Math.sin(this.clock * 21.1 + i * 2) * 0.08 : 1;
        pl.intensity = (1.5 + 4 * dark) * f;
      }
    }
  }

  private updateTokens(dt: number) {
    const cam = this.camera.position;
    const right = _v3.set(1, 0, 0).applyQuaternion(this.camera.quaternion);
    let shadowCount = 0;
    const p = _v4;
    const off = new Vector3();
    const walk = this.walk;
    for (const [name, t] of this.tokens) {
      // Fade in / out.
      t.appear += dt;
      const target = t.removing ? 0 : 1;
      t.alpha += (target - t.alpha) * Math.min(1, dt * (t.removing ? 4 : 3));
      t.fade += (t.fadeTarget - t.fade) * Math.min(1, dt * 3);
      if (t.removing && t.alpha < 0.02) {
        this.disposeToken(t);
        this.tokens.delete(name);
        continue;
      }
      // Walk.
      let bob = 0, teleFade = 1;
      if (t.walkT < 1) {
        t.walkT = Math.min(1, t.walkT + dt / t.walkDur);
        const k = t.walkT;
        if (t.teleport) {
          teleFade = Math.abs(k - 0.5) * 2;
          t.pos.copy(k < 0.5 ? t.from : t.to);
        } else {
          const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
          t.pos.lerpVectors(t.from, t.to, e);
          if (walk) t.pos.y = Math.max(walk.groundAt(t.pos.x, t.pos.z), WATER_LEVEL - 0.25);
          bob = Math.abs(Math.sin(k * Math.PI * t.steps)) * 0.07;
          const side = (t.to.x - t.from.x) * right.x + (t.to.z - t.from.z) * right.z;
          if (Math.abs(side) > 0.05) t.facing = side < 0 ? -1 : 1;
        }
      }
      // Act animation.
      off.set(0, 0, 0);
      let hop = 0, sx = 1, sy = 1, rot = 0, alphaMul = 1, blue = 0;
      if (t.anim) {
        const a = t.anim;
        a.t += dt;
        const k = Math.min(1, a.t / a.dur);
        const env = Math.sin(Math.PI * k);
        const hold = MathUtils.smoothstep(k, 0, 0.15) * (1 - MathUtils.smoothstep(k, 0.85, 1));
        const tgt = a.at ? this.tokens.get(a.at) : undefined;
        switch (a.fam) {
          case "attack": {
            off.copy(a.dir).multiplyScalar(Math.sin(Math.PI * Math.min(1, k * 1.3)) * 0.55);
            if (!a.hit && k > 0.35) {
              a.hit = true;
              if (tgt) { tgt.flash = 0.45; tgt.flashCol = [0.8, -0.65, -0.65]; const c = this.chest(tgt, _v1); this.burstAdd(c.x, c.y, c.z, 12, [1, 0.6, 0.3], 1.2, 0.8, 0.07, 0.5); }
              this.addShake(0.25, t.pos);
            }
            break;
          }
          case "shoot": {
            off.copy(a.dir).multiplyScalar(-(k < 0.12 ? k / 0.12 : Math.max(0, 1 - (k - 0.12) / 0.3)) * 0.12);
            if (!a.hit && k > 0.1) {
              a.hit = true;
              const from = this.chest(t, _v1).addScaledVector(a.dir, 0.35);
              const to = tgt ? this.chest(tgt, _v2) : _v2.copy(from).addScaledVector(a.dir, 9);
              const laser = this.style.neon || this.style.id === "scifi" || this.style.id === "space";
              this.tracer(from, to, laser ? [0.5, 1.4, 1.6] : [1.5, 1.2, 0.6]);
              this.fxAdd.spawn(from.x, from.y, from.z, 0, 0, 0, 1.6, 1.3, 0.7, 0.25, 0.08, 0, 0);
              if (tgt) { tgt.flash = 0.35; tgt.flashCol = [0.8, -0.65, -0.65]; }
            }
            break;
          }
          case "throw": {
            rot = (k < 0.3 ? -k / 0.3 : Math.max(0, 1 - (k - 0.3) / 0.2)) * 0.25 * t.facing;
            if (!a.hit && k > 0.3) {
              a.hit = true;
              const from = this.chest(t, _v1);
              const to = tgt ? this.chest(tgt, _v2) : _v2.set(from.x + a.dir.x * 5, (walk ? walk.groundAt(from.x + a.dir.x * 5, from.z + a.dir.z * 5) : from.y) + 0.2, from.z + a.dir.z * 5);
              const l = this.linger("throw", from.x, from.y + 0.2, from.z, 0.55, null, [1.3, 1.0, 0.6]);
              l.tx = to.x; l.ty = to.y; l.tz = to.z;
            }
            break;
          }
          case "cast": {
            hop = env * 0.1;
            const col: RGB = t.figure.glow ? [_c1.set(t.figure.glow).r * 1.4, _c1.g * 1.4, _c1.b * 1.4] : [0.5, 0.7, 1.3];
            if (Math.random() < dt * 40) { const c = this.chest(t, _v1); this.fxAdd.spawn(c.x + (Math.random() - 0.5) * 0.5, c.y - 0.2, c.z + (Math.random() - 0.5) * 0.5, 0, 0.8 + Math.random(), 0, col[0], col[1], col[2], 0.08, 0.7, 0.3, 0); }
            break;
          }
          case "heal": {
            hop = env * 0.06;
            if (a.t >= a.tick) {
              a.tick = a.t + 0.06;
              const ang = Math.random() * Math.PI * 2;
              this.fxAdd.spawn(t.pos.x + Math.cos(ang) * 0.4, t.pos.y + 0.1, t.pos.z + Math.sin(ang) * 0.4, 0, 0.9 + Math.random() * 0.5, 0, 0.4, 1.3, 0.5, 0.08, 1, 0, 0);
            }
            break;
          }
          case "defend": sx = 1 + 0.1 * env; sy = 1 - 0.1 * env; break;
          case "hurt": off.copy(right).multiplyScalar(Math.sin(a.t * 55) * 0.07 * (1 - k)); break;
          case "rise": hop = env * 0.15; break;
          case "flee": off.copy(a.dir).multiplyScalar(-env * 0.6); hop = env * 0.25; break;
          case "move": off.copy(a.dir).multiplyScalar(env * (tgt ? 0.7 : 0.3)); hop = Math.abs(Math.sin(k * Math.PI * 3)) * 0.12; break;
          case "sneak": sy = 1 - 0.25 * hold; sx = 1 + 0.08 * hold; alphaMul = 1 - 0.5 * hold; break;
          case "use": case "open": hop = env * 0.05; break;
          case "give": {
            off.copy(a.dir).multiplyScalar(env * 0.35);
            if (!a.hit && k > 0.5) {
              a.hit = true;
              const c = this.chest(t, _v1);
              const m = tgt ? _v2.copy(c).add(this.chest(tgt, _v4)).multiplyScalar(0.5) : _v2.copy(c).addScaledVector(a.dir, 0.6);
              this.burstAdd(m.x, m.y, m.z, 14, [1.4, 1.1, 0.4], 0.6, 0.6, 0.07, 0.8, 0);
            }
            break;
          }
          case "emote": hop = Math.abs(Math.sin(k * Math.PI * 2)) * 0.12; break;
          case "celebrate": {
            hop = Math.abs(Math.sin(k * Math.PI * 2)) * 0.45;
            if (!a.hit && k > 0.5) { a.hit = true; const c = this.chest(t, _v1); this.confetti(c.x, c.y + 0.4, c.z); }
            break;
          }
          case "grieve": sy = 1 - 0.12 * hold; blue = hold; rot = 0.07 * hold * t.facing; break;
          case "bow": sy = 1 - 0.14 * env; rot = -0.22 * env * t.facing; break;
          case "summon": {
            hop = env * 0.12;
            if (Math.random() < dt * 30) { const c = this.chest(t, _v1); this.fxAdd.spawn(c.x + (Math.random() - 0.5) * 0.6, c.y - 0.3, c.z + (Math.random() - 0.5) * 0.6, 0, 1 + Math.random(), 0, 0.8, 0.4, 1.4, 0.08, 0.8, 0.3, 0); }
            break;
          }
          case "vanish": sx = 1 - 0.4 * k; sy = 1 + 0.3 * k; break;
          case "appear": sx = 0.6 + 0.4 * k; sy = 1.3 - 0.3 * k; break;
          case "transform": {
            sx = Math.cos(k * Math.PI * 4);
            const pulse = 1 + 0.3 * env;
            sx *= pulse; sy = pulse;
            if (!a.hit && k > 0.5) { a.hit = true; t.flash = 0.45; t.flashCol = [0.8, 0.8, 0.8]; const c = this.chest(t, _v1); this.flare(c.x, c.y, c.z, 0xffffff, 2.2, 0.35); this.burstAdd(c.x, c.y, c.z, 18, [1.2, 1.1, 1.4], 1.4, 0.6, 0.08, 0.6); }
            break;
          }
          case "explode": off.set((Math.random() - 0.5) * 0.12 * (1 - k), 0, (Math.random() - 0.5) * 0.12 * (1 - k)); break;
          case "sleep": {
            off.y = -0.12 * hold;
            if (a.t >= a.tick && k < 0.9) {
              a.tick = a.t + 0.75;
              const z = this.zs.find((zz) => !zz.s.visible);
              if (z) { z.t = 0; z.s.visible = true; z.s.position.set(t.pos.x + 0.2, t.pos.y + t.size * 0.85, t.pos.z); }
            }
            break;
          }
          case "eat": hop = Math.abs(Math.sin(k * Math.PI * 6)) * 0.05; break;
          case "talk": hop = Math.abs(Math.sin(k * Math.PI * 3)) * 0.08; break;
          case "shout": hop = Math.abs(Math.sin(k * Math.PI * 2)) * 0.2; sx = 1 + 0.08 * env; sy = 1 + 0.08 * env; break;
          default: hop = Math.abs(Math.sin(k * Math.PI * 2)) * 0.12;
        }
        if (k >= 1) t.anim = null;
      }
      t.fallen += (t.fallTarget - t.fallen) * Math.min(1, dt * 8);
      t.flash = Math.max(0, t.flash - dt);
      t.pulse = Math.max(0, t.pulse - dt);

      // Idle life: floaters hover and bob, everyone else breathes.
      const floats = t.figure.floats || FLOATS.has(t.kind);
      const float = floats ? (t.figure.floats ? 0.3 + t.size * 0.08 : 0.25) * (1 - t.fallen) + Math.sin(this.clock * 2 + t.phase) * 0.07 : 0;
      const still = floats || t.kind === "camp" || t.kind === "chest" || t.figure.body === "object" || t.figure.body === "vehicle";
      const breathe = t.fallen < 0.5 && !still ? Math.sin(this.clock * 2.2 + t.phase) * 0.015 : 0;
      const rise = (1 - Math.min(1, t.appear / 0.6)) * -0.5;
      p.copy(t.pos).add(off);
      p.y += bob + hop + float + rise - t.fallen * 0.2;
      t.sprite.position.copy(p);
      t.sprite.scale.set(t.size * t.facing * (1 - breathe) * sx, t.size * (1 + breathe) * sy, 1);
      t.mat.rotation = t.fallen * (Math.PI / 2) * -t.facing + rot;
      t.sprite.center.set(0.5, 0.04 + t.fallen * 0.3);

      // Too close to the camera (your own party around you): gone entirely, not a see-through giant.
      // Others fade only when nearly on top of you, so someone in your face still shows.
      const dc = Math.hypot(t.pos.x - cam.x, t.pos.z - cam.z);
      const big = Math.max(0, t.size - 1.5) * 0.4;
      const near = PARTY.has(t.kind) ? MathUtils.smoothstep(dc, 1.6, 2.1) : MathUtils.smoothstep(dc, 0.6 + big, 1.1 + big);
      const op = t.alpha * teleFade * near * t.fade * alphaMul;
      t.mat.opacity = op;
      t.sprite.visible = op > 0.01;

      // Colour: flash (hurt red, appear white…), cast pulse blue-white, grief blue.
      const f = Math.min(1, t.flash / 0.25);
      const pl = Math.sin(Math.min(1, t.pulse / 1.1) * Math.PI);
      t.mat.color.setRGB(1 + f * t.flashCol[0] + pl * 0.2 - blue * 0.35, 1 + f * t.flashCol[1] + pl * 0.35 - blue * 0.15, 1 + f * t.flashCol[2] + pl * 0.9 + blue * 0.2);

      if (t.glow) {
        const gs = t.size * (1.15 + 0.06 * Math.sin(this.clock * 3 + t.phase));
        t.glow.position.set(p.x, p.y + t.size * 0.5 * (1 - t.fallen * 0.7), p.z);
        t.glow.scale.set(gs, gs, 1);
        t.glow.material.opacity = op * 0.55;
        t.glow.visible = op > 0.05;
      }

      // Tag above; hidden when far.
      const dist = cam.distanceTo(t.pos);
      if (t.tag) {
        t.tag.position.set(p.x, p.y + t.size * 0.94 * (1 - t.fallen * 0.6) + 0.1, p.z);
        t.tag.visible = op > 0.3 && dist < 16 && dc > 2;
        t.tag.material.opacity = op * MathUtils.smoothstep(16 - dist, 0, 3) * MathUtils.smoothstep(dc, 2, 2.6);
        if (t.tag.visible) this.screenSize(t.tag, dist, 0.33, TAG_PX);
      }
      if (t.bubble) {
        t.bubbleT = Math.max(0, t.bubbleT - dt);
        t.bubble.visible = t.bubbleT > 0 && op > 0.3;
        t.bubble.position.set(p.x + 0.35, p.y + t.size + 0.45, p.z);
        t.bubble.material.opacity = Math.min(1, t.bubbleT * 2) * op;
      }

      // Blob shadow.
      if (op > 0.02 && shadowCount < 256 && dist < 40) {
        const gy = walk ? walk.groundAt(t.pos.x, t.pos.z) : t.pos.y;
        const lift = Math.max(0, p.y - t.pos.y);
        const r = Math.min(t.size, 3) * 0.62 * (1 - Math.min(0.5, lift * 0.6)) * (0.4 + 0.6 * op);
        _q.identity();
        _s.set(r * (1 + t.fallen * 0.6), 1, r);
        _v1.set(t.pos.x, Math.max(gy, WATER_LEVEL) + 0.02, t.pos.z);
        this.shadows.setMatrixAt(shadowCount++, _m4.compose(_v1, _q, _s));
      }
    }
    this.shadows.count = shadowCount;
    this.shadows.instanceMatrix.needsUpdate = true;
  }

  /** Size a text sprite to `worldH` tall, but kept between px.min and px.max CSS pixels on screen. */
  private screenSize(s: Sprite, dist: number, worldH: number, px: { min: number; max: number }) {
    const perPx = (2 * Math.max(dist, 0.1) * Math.tan(MathUtils.degToRad(this.camera.fov / 2))) / this.cssH;
    const h = MathUtils.clamp(worldH, px.min * perPx, px.max * perPx);
    s.scale.set(h * (s.userData.aspect ?? 4), h, 1);
  }

  frame(dt: number) {
    if (this.disposed || this.lost) return;
    dt = Math.min(Math.max(dt, 0), 0.1);
    this.clock += dt;
    this.shared.time.value = this.clock;
    if (dt > 0) this.fpsEma += (1 / dt - this.fpsEma) * 0.05;
    this.prCooldown -= dt;

    if (this.auto && this.governor.push(dt)) {
      const tierChanged = this.governor.tier !== this.tier;
      this.tier = this.governor.tier;
      this.scale = this.governor.scale;
      if (tierChanged) this.applyTier(true);
      else this.applyScale();
    }

    // Art arrived: re-upload the atlas (at most 4x a second) and refresh what depends on it.
    this.atlasCooldown -= dt;
    if (this.atlasDirty && this.atlasCooldown <= 0) {
      this.atlasDirty = false;
      this.atlasCooldown = 0.25;
      this.atlasTex.needsUpdate = true;
      this.updateTerrainUVs();
      for (const t of this.tokens.values()) {
        const key = this.atlas.tokenKey(t.kind, t.name, t.figure);
        if (key !== t.texKey) {
          const { t: tex } = this.texFor(t.kind, t.name, t.figure);
          t.mat.map = tex;
          t.texKey = key;
          t.mat.needsUpdate = true;
        }
      }
      // Token stand-ins (kind art) that were cached may have been replaced by real art under the same key.
      for (const [key, tex] of this.tokenTex) if (!key.startsWith("plain:")) tex.needsUpdate = true;
    }

    // Camera shake on top of the pose the view set (hits, blasts, quakes), scaled by the mood.
    this.shake *= Math.exp(-dt * 4);
    if (this.shake > 0.002) {
      const A = Math.min(1, this.shake) * 0.1;
      const c = this.clock;
      this.camera.position.set(this.camBase.x + A * Math.sin(c * 47.3), this.camBase.y + A * 0.7 * Math.sin(c * 53.1 + 1), this.camBase.z + A * Math.sin(c * 41.7 + 2));
      this.camera.rotation.set(this.camPitch + A * 0.3 * Math.sin(c * 37.9 + 3), this.camYaw + A * 0.3 * Math.sin(c * 31.3 + 4), A * 0.15 * Math.sin(c * 29.1), "YXZ");
    }

    this.updateEnv(dt);
    this.updateTokens(dt);
    for (const l of this.labelSprites) this.screenSize(l, this.camera.position.distanceTo(l.position), 0.5, LABEL_PX);
    this.updateEffects(dt);

    this.renderer.render(this.scene, this.camera);
  }

  stats(): EngineStats {
    const info = this.renderer.info.render;
    return {
      fps: Math.round(this.fpsEma),
      scale: this.appliedPR / (this.dpr || 1),
      tier: this.tier,
      drawCalls: info.calls,
      triangles: info.triangles,
      backend: "webgl2",
    };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.canvas.removeEventListener("webglcontextlost", this.onLost);
    this.canvas.removeEventListener("webglcontextrestored", this.onRestored);
    for (const t of this.tokens.values()) this.disposeToken(t);
    this.tokens.clear();
    for (const s of this.labelSprites) { s.material.map?.dispose(); s.material.dispose(); }
    this.labelSprites = [];
    this.disposeStatic();
    for (const m of this.propMats.values()) m.dispose();
    this.propMats.clear();
    this.terrainMat.dispose();
    this.skirtMat.dispose();
    this.glowMat.map?.dispose();
    this.glowMat.dispose();
    this.acidGlowMat.dispose();
    this.litMat.dispose();
    this.waterMat.dispose();
    this.sky.geometry.dispose();
    this.skyMat.dispose();
    this.weather.geometry.dispose();
    this.weatherMat.dispose();
    this.ambient.geometry.dispose();
    this.ambientMat.dispose();
    this.rain.geometry.dispose();
    this.rainMat.dispose();
    this.rays.geometry.dispose();
    (this.rays.material as Material).dispose();
    this.fxAdd.dispose();
    this.fxSmoke.dispose();
    for (const f of this.flares) f.s.material.dispose();
    for (const z of this.zs) z.s.material.dispose();
    for (const m of [...this.rings, ...this.beams, this.bolt]) { m.geometry.dispose(); (m.material as Material).dispose(); }
    this.flareTex.dispose();
    this.beamTex.dispose();
    this.zTex.dispose();
    this.shadows.geometry.dispose();
    (this.shadows.material as Material).dispose();
    this.shadows.dispose();
    this.blobTex.dispose();
    this.bubbleTex.dispose();
    this.shoutTex.dispose();
    for (const t of this.tokenTex.values()) t.dispose();
    this.tokenTex.clear();
    this.atlasTex.dispose();
    this.atlas.dispose();
    this.sun.shadow.map?.dispose();
    this.renderer.dispose();
  }
}
