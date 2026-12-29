// The campaign's tile art packed into ONE texture atlas for the 3-D view, plus the token sprites.
// Art arrives piece by piece (PNG data URLs, see TileMapView.art); every piece that loads is drawn
// into its cell and `onChange` fires so the renderer can re-upload. Until a piece arrives the cell
// holds the same stand-in colour the 2-D map uses (tiles.ts STAND_IN), with a procedural pattern so
// surfaces read as what they are (plates, planks, flagstones, lane marks…). A few extra cells hold
// building facades no model draws (timbered house, skyscraper, sci-fi module, adobe, thatch…).
// Cells are padded with extruded edges so mipmapping doesn't bleed neighbours in.
//
// Tokens without their own art get a stand-in silhouette drawn from their Figure (lexicon.figureFor):
// a humanoid with a sword and cloak, a winged dragon, a spider, a car, a ghost… in the figure's colours.

import { slug, KIND_LOOK, STAND_IN, MIRROR } from "../lib/tiles";
import type { Figure } from "./types";

export { STAND_IN };

export const CELL = 64;
export const PAD = 4;
const STRIDE = CELL + PAD * 2; // 72
export const ATLAS_SIZE = 1024;
const PER_ROW = Math.floor(ATLAS_SIZE / STRIDE); // 14 -> 196 cells
const VARIANTS = 4;
/** Stand-in token pictures are drawn at this size (crisper silhouettes than the 64 px art). */
const FIG = 128;

export const TERRAIN_NAMES = Object.keys(STAND_IN);
/** Facades and roofs the renderer textures buildings with (no model art draws these). */
export const FACADES = ["house", "facade", "module", "adobe", "pagoda", "manor", "igloo", "hutwall", "thatch", "rooftile", "panel"] as const;

/** A cell in UV space (three.js flipY convention: v grows upward, image top = vTop). */
export interface UVRect {
  u0: number;
  u1: number;
  vTop: number;
  vBot: number;
}

/** UVs to use for one tile, after variant choice and mirroring (u0 may be > u1 when mirrored). */
export interface TileUV extends UVRect {}

function hash(x: number, y: number, s: number) {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(s, 1442695041)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** A stable key for a figure: two figures with the same key draw the same stand-in. */
export function figureKey(f: Figure | null | undefined): string {
  if (!f) return "";
  return `${f.body}|${f.color}|${f.accent}|${f.glow ?? ""}|${[...f.gear].sort().join(",")}`;
}

export class Atlas {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private cells = new Map<string, number>();
  private next = 0;
  /** Names whose real art has been drawn. */
  private loaded = new Set<string>();
  private urls = new Map<string, string>();
  /** Token art: name -> 64x64 canvas with the background keyed out. */
  private sprites = new Map<string, HTMLCanvasElement>();
  private standIns = new Map<string, HTMLCanvasElement>();
  /** Bumps whenever anything visible changed. */
  version = 0;
  private disposed = false;

  constructor(private onChange: () => void = () => {}) {
    this.canvas = document.createElement("canvas");
    this.canvas.width = this.canvas.height = ATLAS_SIZE;
    this.ctx = this.canvas.getContext("2d", { willReadFrequently: false })!;
    this.ctx.imageSmoothingEnabled = false;
    // Stand-ins for every terrain in a fixed order, so the layout of the common tiles never moves.
    for (const n of TERRAIN_NAMES) this.drawStandIn(n, this.cell(n));
    this.drawHouse(this.cell("house"));
    for (const f of FACADES) if (f !== "house") this.drawFacade(f, this.cell(f));
  }

  /** A house wall (no model art draws one): plaster between timbers, a window. One cell = one tile wide, one unit tall. */
  private drawHouse(cell: number) {
    const { x, y } = this.origin(cell);
    const c = this.ctx;
    c.fillStyle = "#e9dcc0";
    c.fillRect(x, y, CELL, CELL);
    for (let j = 0; j < CELL; j += 4) for (let i = 0; i < CELL; i += 4) {
      const r = hash(i, j, 77);
      if (r < 0.25) { c.fillStyle = "rgba(120,90,50,0.10)"; c.fillRect(x + i, y + j, 4, 4); }
      else if (r > 0.85) { c.fillStyle = "rgba(255,255,255,0.12)"; c.fillRect(x + i, y + j, 4, 4); }
    }
    const beam = "#4a3020";
    c.fillStyle = beam;
    c.fillRect(x, y, CELL, 5);
    c.fillRect(x, y + CELL - 5, CELL, 5);
    c.fillRect(x, y, 4, CELL);
    c.fillRect(x + CELL - 4, y, 4, CELL);
    // Diagonal braces.
    for (let k = 0; k < 14; k++) { c.fillRect(x + 4 + k, y + CELL - 6 - k * 2, 3, 3); c.fillRect(x + CELL - 7 - k, y + CELL - 6 - k * 2, 3, 3); }
    // Window with shutters.
    c.fillStyle = "#6b4426";
    c.fillRect(x + 18, y + 16, 6, 22);
    c.fillRect(x + 40, y + 16, 6, 22);
    c.fillStyle = beam;
    c.fillRect(x + 23, y + 15, 18, 24);
    c.fillStyle = "#3a5170";
    c.fillRect(x + 25, y + 17, 14, 20);
    c.fillStyle = "#9cc0e0";
    c.fillRect(x + 26, y + 18, 5, 8);
    c.fillStyle = beam;
    c.fillRect(x + 31, y + 17, 2, 20);
    c.fillRect(x + 25, y + 26, 14, 2);
    this.extrude(x, y);
  }

  /** Light 4px dither over the whole cell. */
  private dither(x: number, y: number, seed: number, dark = 0.1, light = 0.08) {
    const c = this.ctx;
    for (let j = 0; j < CELL; j += 4) for (let i = 0; i < CELL; i += 4) {
      const r = hash(i, j, seed);
      if (r < 0.3) { c.fillStyle = `rgba(0,0,0,${dark})`; c.fillRect(x + i, y + j, 4, 4); }
      else if (r > 0.8) { c.fillStyle = `rgba(255,255,255,${light})`; c.fillRect(x + i, y + j, 4, 4); }
    }
  }

  private drawFacade(name: string, cell: number) {
    const { x, y } = this.origin(cell);
    const c = this.ctx;
    const fill = (col: string, i = 0, j = 0, w = CELL, h = CELL) => { c.fillStyle = col; c.fillRect(x + i, y + j, w, h); };
    const seed = hashName(name);
    switch (name) {
      case "facade": // Concrete and glass office front; the renderer draws the lit windows over it.
        fill("#8c9097");
        this.dither(x, y, seed, 0.06, 0.05);
        fill("rgba(0,0,0,0.25)", 0, 0, CELL, 3);
        fill("rgba(0,0,0,0.25)", 0, 0, 3, CELL);
        break;
      case "module": // White sci-fi panels with seams and a hazard stripe.
        fill("#d6dde4");
        this.dither(x, y, seed, 0.04, 0.06);
        fill("rgba(40,50,70,0.35)", 0, 31, CELL, 2);
        fill("rgba(40,50,70,0.35)", 31, 0, 2, CELL);
        fill("rgba(40,50,70,0.25)", 0, 0, CELL, 2);
        for (const [i, j] of [[4, 4], [58, 4], [4, 58], [58, 58], [36, 36], [26, 26]]) fill("#7d8896", i, j, 3, 3);
        fill("#f2b632", 0, 56, CELL, 4);
        for (let i = 0; i < CELL; i += 8) fill("#2a2a2a", i, 56, 4, 4);
        break;
      case "adobe": // Warm plaster, smoothed edges, a dark window and a beam end.
        fill("#d9b483");
        this.dither(x, y, seed, 0.07, 0.07);
        fill("#5a3a22", 22, 18, 20, 18);
        fill("#2a1c12", 24, 20, 16, 14);
        fill("#7a5230", 6, 4, 6, 5);
        fill("#7a5230", 52, 4, 6, 5);
        break;
      case "pagoda": // Red lacquer posts and paper panels.
        fill("#efe3c8");
        for (let i = 0; i < CELL; i += 16) fill("rgba(80,40,20,0.35)", i + 7, 0, 2, CELL);
        fill("rgba(80,40,20,0.35)", 0, 30, CELL, 2);
        fill("#9a2a1e", 0, 0, 6, CELL);
        fill("#9a2a1e", CELL - 6, 0, 6, CELL);
        fill("#9a2a1e", 0, 0, CELL, 5);
        fill("#6a1a12", 0, CELL - 6, CELL, 6);
        break;
      case "manor": // Dark brick.
        fill("#6e5a50");
        for (let j = 0; j < CELL; j += 8) {
          fill("rgba(0,0,0,0.3)", 0, j, CELL, 1);
          for (let i = (j / 8) % 2 ? 0 : 8; i < CELL; i += 16) fill("rgba(0,0,0,0.3)", i, j, 1, 8);
        }
        this.dither(x, y, seed, 0.08, 0.05);
        break;
      case "igloo": // Snow blocks.
        fill("#eef4fa");
        for (let j = 0; j < CELL; j += 16) {
          fill("rgba(120,150,190,0.35)", 0, j, CELL, 2);
          for (let i = (j / 16) % 2 ? 0 : 16; i < CELL; i += 32) fill("rgba(120,150,190,0.35)", i, j, 2, 16);
        }
        break;
      case "hutwall": // Wattle and daub.
        fill("#a8875c");
        for (let j = 2; j < CELL; j += 6) for (let i = 0; i < CELL; i += 2) if (hash(i, j, seed) > 0.4) fill("rgba(70,45,20,0.35)", i, j + ((i >> 2) % 2), 2, 2);
        this.dither(x, y, seed + 1, 0.08, 0.06);
        break;
      case "thatch": // Straw roof.
        fill("#c9a55a");
        for (let i = 0; i < CELL; i += 2) {
          const len = 6 + Math.floor(hash(i, 0, seed) * 10);
          for (let j = Math.floor(hash(i, 1, seed) * 8); j < CELL; j += len + 3) fill(hash(i, j, seed) > 0.5 ? "rgba(90,60,20,0.35)" : "rgba(255,240,180,0.3)", i, j, 1, len);
        }
        for (let j = 12; j < CELL; j += 16) fill("rgba(60,40,10,0.35)", 0, j, CELL, 2);
        break;
      case "rooftile": // Grey-green glazed tiles (eastern curved roofs).
        fill("#4f6a62");
        for (let j = 0; j < CELL; j += 8) {
          fill("rgba(0,0,0,0.35)", 0, j, CELL, 2);
          for (let i = 0; i < CELL; i += 8) fill("rgba(255,255,255,0.12)", i + 2, j + 2, 3, 5);
        }
        break;
      case "panel": // Machine / console casing.
        fill("#5d6670");
        this.dither(x, y, seed, 0.06, 0.06);
        fill("rgba(0,0,0,0.3)", 0, 0, CELL, 2);
        fill("rgba(0,0,0,0.3)", 0, 0, 2, CELL);
        for (let i = 8; i < CELL; i += 12) fill("rgba(255,255,255,0.12)", i, 40, 6, 14);
        fill("#2b3138", 8, 8, 48, 20);
        break;
    }
    this.extrude(x, y);
  }

  private cell(name: string) {
    let c = this.cells.get(name);
    if (c === undefined) {
      c = this.next < PER_ROW * PER_ROW ? this.next++ : PER_ROW * PER_ROW - 1;
      this.cells.set(name, c);
    }
    return c;
  }

  private origin(cell: number) {
    return { x: (cell % PER_ROW) * STRIDE + PAD, y: Math.floor(cell / PER_ROW) * STRIDE + PAD };
  }

  private drawStandIn(name: string, cell: number) {
    const { x, y } = this.origin(cell);
    const c = this.ctx;
    const bare = name.replace(/~\d+$/, "");
    const base = STAND_IN[bare] ?? "#5a5a5a";
    c.fillStyle = base;
    c.fillRect(x, y, CELL, CELL);
    const fill = (col: string, i: number, j: number, w: number, h: number) => { c.fillStyle = col; c.fillRect(x + i, y + j, w, h); };
    // Light dither in 4px blocks, so a stand-in surface isn't a flat smear in 3-D.
    const seed = name.length * 31 + name.charCodeAt(0);
    const smooth = ["marble", "tiles", "glass", "space", "pit", "metal", "hull", "carpet"].includes(bare);
    if (!smooth) this.dither(x, y, seed);
    const R = (i: number, j: number, s = 0) => hash(i, j, seed + s);
    switch (bare) {
      case "wall":
        // Hint of stone courses.
        for (let j = 0; j < CELL; j += 16) {
          fill("rgba(0,0,0,0.25)", 0, j, CELL, 2);
          for (let i = (j / 16) % 2 ? 0 : 16; i < CELL; i += 32) fill("rgba(0,0,0,0.25)", i, j, 2, 16);
        }
        break;
      case "building":
        for (let j = 6; j < CELL; j += 10) fill("rgba(0,0,0,0.22)", 0, j, CELL, 2);
        break;
      case "bridge": case "door": case "floor":
        for (let i = 0; i < CELL; i += 16) fill("rgba(0,0,0,0.25)", i, 0, 2, CELL);
        break;
      case "planks": case "shelf": case "fence":
        // Boards across, staggered joints and nail heads.
        for (let j = 0; j < CELL; j += 11) {
          fill("rgba(0,0,0,0.3)", 0, j, CELL, 2);
          const jx = Math.floor(R(j, 0) * 48) + 8;
          fill("rgba(0,0,0,0.25)", jx, j, 2, 11);
          fill("rgba(40,25,10,0.5)", jx - 4, j + 5, 2, 2);
          fill("rgba(40,25,10,0.5)", jx + 4, j + 5, 2, 2);
          fill("rgba(255,230,190,0.12)", 0, j + 2, CELL, 1);
        }
        break;
      case "stone": case "ruins":
        // Flagstones: irregular blocks with mortar.
        for (let j = 0; j < CELL; j += 16) {
          fill("rgba(40,35,30,0.45)", 0, j, CELL, 2);
          let i = Math.floor(R(0, j) * 12);
          while (i < CELL) { fill("rgba(40,35,30,0.45)", i, j, 2, 16); i += 12 + Math.floor(R(i, j, 2) * 14); }
        }
        if (bare === "ruins") for (let k = 0; k < 5; k++) fill("rgba(0,0,0,0.35)", Math.floor(R(k, 1, 4) * 56), Math.floor(R(k, 2, 4) * 56), 3 + k, 2);
        break;
      case "marble": {
        c.fillStyle = base; c.fillRect(x, y, CELL, CELL);
        c.strokeStyle = "rgba(120,120,135,0.35)"; c.lineWidth = 1.2;
        for (let k = 0; k < 4; k++) {
          c.beginPath();
          let px = x + R(k, 0) * CELL, py = y;
          c.moveTo(px, py);
          for (let s = 0; s < 8; s++) { px += (R(k, s, 3) - 0.5) * 18; py += 8; c.lineTo(Math.max(x, Math.min(x + CELL, px)), py); }
          c.stroke();
        }
        fill("rgba(0,0,0,0.12)", 0, 31, CELL, 1); fill("rgba(0,0,0,0.12)", 31, 0, 1, CELL);
        break;
      }
      case "tiles":
        for (let i = 0; i < CELL; i += 16) { fill("rgba(80,90,90,0.4)", i, 0, 1, CELL); fill("rgba(80,90,90,0.4)", 0, i, CELL, 1); }
        for (let i = 2; i < CELL; i += 16) for (let j = 2; j < CELL; j += 16) fill("rgba(255,255,255,0.18)", i, j, 5, 2);
        break;
      case "carpet": {
        fill("#6a1c24", 0, 0, CELL, CELL);
        fill("#b88a3a", 3, 3, CELL - 6, 2); fill("#b88a3a", 3, CELL - 5, CELL - 6, 2);
        fill("#b88a3a", 3, 3, 2, CELL - 6); fill("#b88a3a", CELL - 5, 3, 2, CELL - 6);
        c.fillStyle = "#c99a48";
        for (const [cx, cy] of [[32, 32], [16, 16], [48, 16], [16, 48], [48, 48]]) {
          const r = cx === 32 ? 9 : 5;
          c.beginPath(); c.moveTo(x + cx, y + cy - r); c.lineTo(x + cx + r, y + cy); c.lineTo(x + cx, y + cy + r); c.lineTo(x + cx - r, y + cy); c.closePath(); c.fill();
        }
        fill("#2a3a6a", 30, 30, 4, 4);
        break;
      }
      case "metal": case "hull": case "machine": {
        // Deck plates with rivets (hull: a lit strip).
        for (let i = 0; i < CELL; i += 32) { fill("rgba(0,0,0,0.35)", i, 0, 2, CELL); fill("rgba(0,0,0,0.35)", 0, i, CELL, 2); fill("rgba(255,255,255,0.12)", i + 2, 0, 1, CELL); fill("rgba(255,255,255,0.12)", 0, i + 2, CELL, 1); }
        for (let i = 5; i < CELL; i += 32) for (let j = 5; j < CELL; j += 32) for (const [a, b] of [[0, 0], [22, 0], [0, 22], [22, 22]]) fill("rgba(20,20,25,0.5)", i + a, j + b, 2, 2);
        if (bare === "metal") for (let j = 8; j < CELL; j += 8) for (let i = (j / 8) % 2 ? 4 : 0; i < CELL; i += 8) fill("rgba(255,255,255,0.07)", i, j, 3, 1);
        if (bare === "hull") { fill("#2c3440", 0, 44, CELL, 8); fill("#6fd6ff", 2, 47, CELL - 4, 2); }
        if (bare === "machine") { fill("#2b3138", 10, 10, 20, 14); fill("#4be08a", 12, 12, 4, 3); fill("#e8c04a", 18, 12, 4, 3); fill("#e05a4a", 24, 12, 4, 3); }
        break;
      }
      case "concrete":
        for (let k = 0; k < 60; k++) fill(R(k, 0) > 0.5 ? "rgba(0,0,0,0.12)" : "rgba(255,255,255,0.1)", Math.floor(R(k, 1) * 63), Math.floor(R(k, 2) * 63), 1, 1);
        fill("rgba(0,0,0,0.2)", 0, 0, CELL, 1); fill("rgba(0,0,0,0.2)", 0, 0, 1, CELL);
        break;
      case "asphalt":
        for (let k = 0; k < 90; k++) fill(R(k, 0) > 0.5 ? "rgba(0,0,0,0.25)" : "rgba(255,255,255,0.08)", Math.floor(R(k, 1) * 63), Math.floor(R(k, 2) * 63), 1, 1);
        // A dashed lane mark down the middle.
        fill("#e8e2c8", 30, 4, 3, 22); fill("#e8e2c8", 30, 38, 3, 22);
        break;
      case "glass":
        fill("rgba(255,255,255,0.35)", 0, 0, CELL, 2); fill("rgba(40,60,80,0.5)", 0, 0, 2, CELL); fill("rgba(40,60,80,0.5)", 31, 0, 2, CELL);
        c.fillStyle = "rgba(255,255,255,0.28)";
        c.beginPath(); c.moveTo(x + 8, y + 56); c.lineTo(x + 24, y + 8); c.lineTo(x + 30, y + 8); c.lineTo(x + 14, y + 56); c.fill();
        break;
      case "crystal":
        c.strokeStyle = "rgba(255,255,255,0.5)"; c.lineWidth = 1;
        for (let k = 0; k < 7; k++) {
          const cx = x + R(k, 0) * CELL, cy = y + R(k, 1) * CELL, r = 6 + R(k, 2) * 8;
          c.fillStyle = k % 2 ? "rgba(255,255,255,0.22)" : "rgba(40,80,140,0.25)";
          c.beginPath(); c.moveTo(cx, cy - r); c.lineTo(cx + r * 0.6, cy); c.lineTo(cx, cy + r); c.lineTo(cx - r * 0.6, cy); c.closePath(); c.fill(); c.stroke();
        }
        break;
      case "coral":
        for (let k = 0; k < 12; k++) {
          c.fillStyle = ["#f08a6a", "#e8507a", "#f2c45a", "#b86ad8"][k % 4];
          c.beginPath(); c.arc(x + R(k, 0) * CELL, y + R(k, 1) * CELL, 2 + R(k, 2) * 4, 0, Math.PI * 2); c.fill();
        }
        break;
      case "seabed": case "dunes": case "sand": {
        // Wind / current ripples and a few pebbles.
        c.strokeStyle = bare === "seabed" ? "rgba(90,80,60,0.3)" : "rgba(150,110,50,0.3)"; c.lineWidth = 1.5;
        for (let j = 6; j < CELL; j += 10) {
          c.beginPath(); c.moveTo(x, y + j);
          for (let i = 0; i <= CELL; i += 8) c.lineTo(x + i, y + j + Math.sin(i * 0.2 + j) * 2.5);
          c.stroke();
        }
        if (bare === "seabed") for (let k = 0; k < 6; k++) fill("rgba(60,60,60,0.45)", Math.floor(R(k, 0) * 60), Math.floor(R(k, 1) * 60), 3, 2);
        break;
      }
      case "jungle": case "hedge":
        for (let k = 0; k < 40; k++) {
          c.fillStyle = k % 3 ? "rgba(20,60,20,0.45)" : "rgba(120,200,90,0.3)";
          const cx = x + R(k, 0) * CELL, cy = y + R(k, 1) * CELL;
          c.beginPath(); c.ellipse(cx, cy, 5, 2.5, R(k, 2) * 3, 0, Math.PI * 2); c.fill();
        }
        break;
      case "flowers":
        for (let k = 0; k < 26; k++) {
          c.fillStyle = ["#f2d24a", "#e85a8a", "#ffffff", "#9a6ae8", "#f28a3a"][k % 5];
          c.fillRect(x + Math.floor(R(k, 0) * 60), y + Math.floor(R(k, 1) * 60), 3, 3);
        }
        break;
      case "grave":
        for (let k = 0; k < 4; k++) fill("rgba(70,50,30,0.45)", Math.floor(R(k, 0) * 44), Math.floor(R(k, 1) * 44), 10, 18);
        break;
      case "cliff": case "rock": case "mountain":
        for (let j = 6; j < CELL; j += 9 + Math.floor(R(j, 0) * 5)) fill("rgba(0,0,0,0.22)", 0, j, CELL, 2);
        break;
      case "pit": {
        const g = c.createRadialGradient(x + 32, y + 32, 4, x + 32, y + 32, 44);
        g.addColorStop(0, "#000000"); g.addColorStop(1, "#1c1614");
        c.fillStyle = g; c.fillRect(x, y, CELL, CELL);
        break;
      }
      case "acid": case "lava":
        for (let k = 0; k < 10; k++) {
          c.strokeStyle = bare === "acid" ? "rgba(220,255,160,0.55)" : "rgba(255,210,120,0.5)"; c.lineWidth = 1.5;
          c.beginPath(); c.arc(x + R(k, 0) * CELL, y + R(k, 1) * CELL, 1.5 + R(k, 2) * 3.5, 0, Math.PI * 2); c.stroke();
        }
        break;
      case "ice":
        fill("rgba(255,255,255,0.25)", 0, 0, CELL, CELL / 2);
        c.strokeStyle = "rgba(255,255,255,0.7)"; c.lineWidth = 1;
        for (let k = 0; k < 4; k++) {
          c.beginPath(); let px = x + R(k, 0) * CELL, py = y + R(k, 1) * CELL; c.moveTo(px, py);
          for (let s = 0; s < 4; s++) { px += (R(k, s, 5) - 0.5) * 24; py += (R(k, s, 6) - 0.5) * 24; c.lineTo(px, py); }
          c.stroke();
        }
        break;
      case "ash":
        for (let k = 0; k < 8; k++) fill("rgba(255,110,40,0.55)", Math.floor(R(k, 0) * 62), Math.floor(R(k, 1) * 62), 2, 2);
        break;
      case "mud":
        for (let k = 0; k < 5; k++) {
          c.fillStyle = "rgba(30,22,14,0.45)";
          c.beginPath(); c.ellipse(x + R(k, 0) * CELL, y + R(k, 1) * CELL, 6 + R(k, 2) * 6, 3 + R(k, 3) * 3, 0, 0, Math.PI * 2); c.fill();
        }
        break;
      case "rubble":
        for (let k = 0; k < 14; k++) fill(k % 2 ? "rgba(0,0,0,0.3)" : "rgba(255,255,255,0.15)", Math.floor(R(k, 0) * 58), Math.floor(R(k, 1) * 58), 3 + Math.floor(R(k, 2) * 5), 2 + Math.floor(R(k, 3) * 4));
        break;
      case "space":
        for (let k = 0; k < 18; k++) fill(k % 4 ? "rgba(255,255,255,0.7)" : "rgba(160,190,255,0.9)", Math.floor(R(k, 0) * 63), Math.floor(R(k, 1) * 63), 1, 1);
        break;
      case "tower": case "pillar":
        for (let j = 0; j < CELL; j += 16) fill("rgba(0,0,0,0.25)", 0, j, CELL, 2);
        break;
    }
    this.extrude(x, y);
  }

  /** Copy each edge row/column outward into the padding. */
  private extrude(x: number, y: number) {
    const c = this.ctx, cv = this.canvas;
    c.drawImage(cv, x, y, CELL, 1, x, y - PAD, CELL, PAD);
    c.drawImage(cv, x, y + CELL - 1, CELL, 1, x, y + CELL, CELL, PAD);
    c.drawImage(cv, x, y - PAD, 1, CELL + PAD * 2, x - PAD, y - PAD, PAD, CELL + PAD * 2);
    c.drawImage(cv, x + CELL - 1, y - PAD, 1, CELL + PAD * 2, x + CELL, y - PAD, PAD, CELL + PAD * 2);
  }

  /** Hand over the view's art; new or changed pieces load and draw themselves. */
  setArt(art: Record<string, string> | undefined) {
    for (const [name, url] of Object.entries(art ?? {})) {
      if (typeof url !== "string" || this.urls.get(name) === url || !url.startsWith("data:image/")) continue;
      this.urls.set(name, url);
      const img = new Image();
      img.onload = () => {
        if (this.disposed || this.urls.get(name) !== url) return;
        this.place(name, img);
      };
      img.src = url;
    }
  }

  private place(name: string, img: HTMLImageElement) {
    const isTile = TERRAIN_NAMES.includes(name.replace(/~\d+$/, "")) && !name.startsWith("token:");
    if (isTile) {
      const { x, y } = this.origin(this.cell(name));
      this.ctx.clearRect(x - PAD, y - PAD, STRIDE, STRIDE);
      this.ctx.drawImage(img, x, y, CELL, CELL);
      this.extrude(x, y);
      this.loaded.add(name);
    } else {
      this.sprites.set(name, keyOut(img));
    }
    this.version++;
    this.onChange();
  }

  has(name: string) {
    return this.loaded.has(name);
  }

  /** The plain cell of a name (its base drawing or stand-in). */
  rect(name: string): UVRect {
    const known = this.cells.get(name) ?? this.cells.get(name.replace(/~\d+$/, "")) ?? this.cells.get("void")!;
    const { x, y } = this.origin(known);
    return { u0: x / ATLAS_SIZE, u1: (x + CELL) / ATLAS_SIZE, vTop: 1 - y / ATLAS_SIZE, vBot: 1 - (y + CELL) / ATLAS_SIZE };
  }

  /** UVs for a tile at a position (`at` = tiles.ts variantAt), mirrored the way the 2-D map does it. */
  tileUV(name: string, at: number): TileUV {
    const drawn = [name, ...Array.from({ length: VARIANTS - 1 }, (_, k) => `${name}~${k + 1}`)].filter((n) => this.loaded.has(n));
    const pick = drawn.length ? drawn[at % drawn.length] : name;
    const r = this.rect(pick);
    const o = !drawn.length ? 0 : MIRROR.has(name) ? (at >>> 7) % 4 : name === "road" ? ((at >>> 7) % 2) * 2 : 0;
    return {
      u0: o & 1 ? r.u1 : r.u0,
      u1: o & 1 ? r.u0 : r.u1,
      vTop: o & 2 ? r.vBot : r.vTop,
      vBot: o & 2 ? r.vTop : r.vBot,
    };
  }

  /** Does this token have picture art of its own (its name's sprite, or its kind's)? */
  hasArt(kind: string, name = "") {
    return !!((name && this.sprites.has(`token:${slug(name)}`)) || this.sprites.has(kind));
  }

  /** The art for a token: its own sprite, else its kind's, else a drawn stand-in figure. Never null. */
  token(kind: string, name = "", figure?: Figure | null): HTMLCanvasElement {
    return (name && this.sprites.get(`token:${slug(name)}`)) || this.sprites.get(kind) || this.standIn(kind, figure);
  }

  /** A key that changes when token(kind, name, figure) would return a different picture. */
  tokenKey(kind: string, name = "", figure?: Figure | null) {
    if (name && this.sprites.has(`token:${slug(name)}`)) return `token:${slug(name)}`;
    if (this.sprites.has(kind)) return kind;
    return figure ? `plain:fig:${figureKey(figure)}` : `plain:${kind}`;
  }

  private standIn(kind: string, figure?: Figure | null) {
    const key = figure ? `fig:${figureKey(figure)}` : kind;
    let cv = this.standIns.get(key);
    if (cv) return cv;
    cv = document.createElement("canvas");
    cv.width = cv.height = FIG;
    const c = cv.getContext("2d")!;
    const fig: Figure = figure ?? { body: kindBody(kind), scale: 1, color: KIND_LOOK[kind]?.col ?? "#cccccc", accent: "#444444", glow: null, gear: kind === "monster" ? ["horns"] : [], floats: false };
    drawFigure(c, fig);
    this.standIns.set(key, cv);
    return cv;
  }

  dispose() {
    this.disposed = true;
    this.sprites.clear();
    this.standIns.clear();
    this.urls.clear();
  }
}

function hashName(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
  return h >>> 0;
}

function kindBody(kind: string): Figure["body"] {
  switch (kind) {
    case "chest": return "chest";
    case "camp": return "camp";
    case "quest": return "flag";
    case "item": return "object";
    case "animal": return "quadruped";
    case "undead": return "skeleton";
    case "spirit": return "ghost";
    case "robot": return "robot";
    case "vehicle": return "vehicle";
    case "boss": return "giant";
    default: return "humanoid";
  }
}

// ---------------------------------------------------------------------------------------------
// Stand-in figures, drawn on a 128x128 canvas, feet at the bottom centre (the sprite's anchor).

function shade(col: string, k: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(col.trim());
  if (!m) return col;
  const n = parseInt(m[1], 16);
  const f = (v: number) => Math.max(0, Math.min(255, Math.round(k >= 1 ? v + (255 - v) * (k - 1) : v * k)));
  return `rgb(${f((n >> 16) & 255)},${f((n >> 8) & 255)},${f(n & 255)})`;
}

/** "r,g,b" of a #rgb / #rrggbb colour (anything else: white). */
function rgbOf(col: string): string {
  let h = col.trim().replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(h)) h = h.split("").map((ch) => ch + ch).join("");
  if (!/^[0-9a-f]{6}/i.test(h)) return "255,255,255";
  const n = parseInt(h.slice(0, 6), 16);
  return `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`;
}

/** Rough relative luminance 0..1 of a colour string. */
function lum(col: string): number {
  const [r, g, b] = rgbOf(col).split(",").map(Number);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

/** Draw a figure. Exported for tests / the 2-D map if it ever wants the same silhouettes. */
export function drawFigure(c: CanvasRenderingContext2D, f: Figure) {
  const S = FIG;
  const col = f.color || "#cccccc";
  const acc = f.accent || "#444444";
  const dark = shade(col, 0.6);
  const light = shade(col, 1.25);
  // A very dark figure (black jaguar, shadow) gets a lighter outline so it still reads as a shape.
  const ink = lum(col) < 0.16 ? "#6a6a7a" : "#111";
  const gear = new Set(f.gear ?? []);
  c.lineJoin = "round";
  c.lineCap = "round";
  c.lineWidth = 4;
  c.strokeStyle = ink;
  const path = (pts: number[], close = true) => {
    c.beginPath();
    c.moveTo(pts[0], pts[1]);
    for (let i = 2; i < pts.length; i += 2) c.lineTo(pts[i], pts[i + 1]);
    if (close) c.closePath();
  };
  const poly = (pts: number[], fill: string) => { path(pts); c.fillStyle = fill; c.fill(); c.stroke(); };
  const circle = (x: number, y: number, r: number, fill: string, stroke = true) => { c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fillStyle = fill; c.fill(); if (stroke) c.stroke(); };
  const ellipse = (x: number, y: number, rx: number, ry: number, fill: string, rot = 0) => { c.beginPath(); c.ellipse(x, y, rx, ry, rot, 0, Math.PI * 2); c.fillStyle = fill; c.fill(); c.stroke(); };
  const rect = (x: number, y: number, w: number, h: number, fill: string) => { c.beginPath(); c.rect(x, y, w, h); c.fillStyle = fill; c.fill(); c.stroke(); };
  const line = (pts: number[], w: number, color: string) => { c.save(); c.lineWidth = w + 3; c.strokeStyle = ink; path(pts, false); c.stroke(); c.lineWidth = w; c.strokeStyle = color; path(pts, false); c.stroke(); c.restore(); };
  const eyes = (x: number, y: number, gap: number, r = 3, color = ink) => { c.fillStyle = color; c.fillRect(x - gap - r / 2, y - r / 2, r, r); c.fillRect(x + gap - r / 2, y - r / 2, r, r); };

  if (f.glow) {
    const g = c.createRadialGradient(S / 2, S * 0.55, 6, S / 2, S * 0.55, S * 0.5);
    const gc = rgbOf(f.glow);
    g.addColorStop(0, `rgba(${gc},0.67)`);
    g.addColorStop(1, `rgba(${gc},0)`);
    c.fillStyle = g;
    c.fillRect(0, 0, S, S);
  }

  /** A person: legs, body (robe / armour), arms, head, then gear. `k` scales it, `cx, base` = feet. */
  const person = (cx: number, base: number, k: number, opts: { skin?: string; bony?: boolean; boxy?: boolean } = {}) => {
    const u = (v: number) => v * k;
    const skin = opts.skin ?? "#f0c8a0";
    const top = base - u(100);
    const robe = gear.has("robe");
    if (gear.has("wings")) {
      poly([cx - u(8), top + u(34), cx - u(48), top + u(12), cx - u(40), top + u(42), cx - u(46), top + u(58), cx - u(10), top + u(52)], acc);
      poly([cx + u(8), top + u(34), cx + u(48), top + u(12), cx + u(40), top + u(42), cx + u(46), top + u(58), cx + u(10), top + u(52)], acc);
    }
    if (gear.has("cloak")) poly([cx - u(17), top + u(30), cx + u(17), top + u(30), cx + u(26), base - u(4), cx - u(26), base - u(4)], acc);
    if (gear.has("tail")) line([cx + u(8), base - u(36), cx + u(30), base - u(20), cx + u(36), base - u(34)], u(5), dark);
    // Legs.
    if (!robe) {
      rect(cx - u(13), base - u(40), u(11), u(38), opts.bony ? "#e8e4d8" : dark);
      rect(cx + u(2), base - u(40), u(11), u(38), opts.bony ? "#e8e4d8" : dark);
    }
    // Body.
    if (opts.bony) {
      // Rib cage.
      ellipse(cx, top + u(52), u(14), u(17), "#ece8dc");
      c.save(); c.lineWidth = 2;
      for (let i = 0; i < 3; i++) { c.beginPath(); c.moveTo(cx - u(11), top + u(44 + i * 7)); c.lineTo(cx + u(11), top + u(44 + i * 7)); c.stroke(); }
      c.restore();
    } else if (robe) {
      poly([cx - u(15), top + u(32), cx + u(15), top + u(32), cx + u(24), base - u(2), cx - u(24), base - u(2)], col);
      c.fillStyle = acc; c.fillRect(cx - u(15), top + u(58), u(30), u(5));
    } else if (opts.boxy) {
      rect(cx - u(20), top + u(32), u(40), u(32), col);
      c.fillStyle = acc; c.fillRect(cx - u(8), top + u(40), u(16), u(10));
    } else {
      poly([cx - u(17), top + u(32), cx + u(17), top + u(32), cx + u(14), base - u(36), cx - u(14), base - u(36)], col);
      if (gear.has("armor")) { c.fillStyle = shade("#b8c0c8", 1); c.fillRect(cx - u(15), top + u(34), u(30), u(14)); c.strokeRect(cx - u(15), top + u(34), u(30), u(14)); }
      c.fillStyle = acc; c.fillRect(cx - u(14), base - u(42), u(28), u(5));
    }
    // Arms.
    const armCol = opts.bony ? "#e8e4d8" : gear.has("armor") ? "#a8b0b8" : col;
    rect(cx - u(25), top + u(33), u(8), u(30), armCol);
    rect(cx + u(17), top + u(33), u(8), u(30), armCol);
    // Head.
    const hx = cx, hy = top + u(18);
    if (opts.boxy) {
      rect(hx - u(14), hy - u(14), u(28), u(24), shade(col, 1.15));
      c.fillStyle = f.glow ?? "#ff4040"; c.fillRect(hx - u(9), hy - u(5), u(18), u(5));
      line([hx, hy - u(14), hx, hy - u(24)], 2, ink);
      circle(hx, hy - u(25), u(3), "#ff4040", false);
    } else {
      circle(hx, hy, u(15), opts.bony ? "#f2eee2" : skin);
      if (opts.bony) { eyes(hx, hy - u(1), u(6), u(6)); c.fillStyle = ink; c.fillRect(hx - u(5), hy + u(7), u(10), u(2)); }
      else eyes(hx, hy - u(1), u(5), u(3.5));
    }
    if (gear.has("hood")) { poly([hx - u(18), hy + u(8), hx - u(16), hy - u(12), hx, hy - u(20), hx + u(16), hy - u(12), hx + u(18), hy + u(8), hx + u(11), hy + u(2), hx + u(10), hy - u(8), hx - u(10), hy - u(8), hx - u(11), hy + u(2)], acc); }
    if (gear.has("hat")) { rect(hx - u(20), hy - u(13), u(40), u(5), acc); rect(hx - u(11), hy - u(26), u(22), u(14), acc); }
    if (gear.has("crown")) poly([hx - u(13), hy - u(10), hx - u(13), hy - u(24), hx - u(6), hy - u(16), hx, hy - u(26), hx + u(6), hy - u(16), hx + u(13), hy - u(24), hx + u(13), hy - u(10)], "#f2c230");
    if (gear.has("horns")) {
      poly([hx - u(10), hy - u(10), hx - u(22), hy - u(30), hx - u(4), hy - u(14)], "#e8dcc0");
      poly([hx + u(10), hy - u(10), hx + u(22), hy - u(30), hx + u(4), hy - u(14)], "#e8dcc0");
    }
    // Held things.
    const handR = [cx + u(21), top + u(62)] as const, handL = [cx - u(21), top + u(62)] as const;
    if (gear.has("sword")) { line([handR[0], handR[1], handR[0] + u(14), handR[1] - u(44)], u(5), "#dfe6ee"); line([handR[0] - u(7), handR[1] - u(6), handR[0] + u(8), handR[1] - u(2)], u(4), "#8a5a2a"); }
    if (gear.has("staff")) { line([handR[0] + u(4), base - u(2), handR[0] + u(4), top + u(4)], u(5), "#8a5a2a"); circle(handR[0] + u(4), top + u(2), u(6), f.glow ?? "#7ad8ff"); }
    if (gear.has("bow")) { c.save(); c.lineWidth = u(5); c.strokeStyle = "#7a4a1a"; c.beginPath(); c.arc(handL[0] - u(4), handL[1] - u(12), u(26), Math.PI * 0.55, Math.PI * 1.45); c.stroke(); c.lineWidth = 1.5; c.strokeStyle = "#eee"; c.beginPath(); c.moveTo(handL[0] - u(4) + Math.cos(Math.PI * 0.55) * u(26), handL[1] - u(12) + Math.sin(Math.PI * 0.55) * u(26)); c.lineTo(handL[0] - u(4) + Math.cos(Math.PI * 1.45) * u(26), handL[1] - u(12) + Math.sin(Math.PI * 1.45) * u(26)); c.stroke(); c.restore(); }
    if (gear.has("gun")) { rect(handR[0] - u(2), handR[1] - u(8), u(24), u(7), "#3a3a40"); rect(handR[0] - u(1), handR[1] - u(2), u(5), u(8), "#3a3a40"); }
    if (gear.has("shield")) { poly([handL[0] - u(12), handL[1] - u(22), handL[0] + u(8), handL[1] - u(22), handL[0] + u(8), handL[1], handL[0] - u(2), handL[1] + u(10), handL[0] - u(12), handL[1]], acc); circle(handL[0] - u(2), handL[1] - u(8), u(3), "#f2c230", false); }
  };

  const cx = S / 2, base = S - 4;
  switch (f.body) {
    case "humanoid":
    default:
      person(cx, base, 1.15);
      break;
    case "small":
      person(cx, base, 0.95, { skin: col === "#2f9e44" ? "#7ac060" : undefined });
      break;
    case "giant": {
      // Broad, hunched, small head, club.
      const k = 1.1;
      rect(cx - 30, base - 44, 22, 42, dark);
      rect(cx + 8, base - 44, 22, 42, dark);
      poly([cx - 40, base - 104, cx + 40, base - 104, cx + 34, base - 40, cx - 34, base - 40], col);
      c.fillStyle = acc; c.fillRect(cx - 34, base - 52, 68, 8);
      rect(cx - 54, base - 102, 16, 52, col);
      rect(cx + 38, base - 102, 16, 52, col);
      circle(cx, base - 112, 15 * k, shade(col, 1.15));
      eyes(cx, base - 114, 6, 4);
      c.fillStyle = "#fff"; c.fillRect(cx - 8, base - 104, 4, 5); c.fillRect(cx + 4, base - 104, 4, 5);
      if (gear.has("horns")) { poly([cx - 12, base - 122, cx - 26, base - 127, cx - 8, base - 116], "#e8dcc0"); poly([cx + 12, base - 122, cx + 26, base - 127, cx + 8, base - 116], "#e8dcc0"); }
      if (gear.has("crown")) poly([cx - 13, base - 120, cx - 13, base - 127, cx - 6, base - 122, cx, base - 127, cx + 6, base - 122, cx + 13, base - 127, cx + 13, base - 120], "#f2c230");
      line([cx + 46, base - 50, cx + 58, base - 96], 9, "#7a4a22");
      break;
    }
    case "quadruped": {
      // Side view: body, four legs, head forward (right), tail.
      const by = base - 46;
      line([cx - 40, by - 6, cx - 56, by - 22], 5, dark);
      for (const lx of [-32, -18, 18, 30]) rect(cx + lx - 5, by + 8, 10, 36, lx < 0 ? dark : col);
      ellipse(cx - 2, by, 44, 20, col);
      poly([cx + 26, by - 12, cx + 40, by - 40, cx + 62, by - 34, cx + 62, by - 20, cx + 44, by - 4], col);
      poly([cx + 36, by - 38, cx + 38, by - 52, cx + 46, by - 40], dark);
      eyes(cx + 52, by - 30, 0, 4);
      c.fillStyle = acc; c.fillRect(cx - 30, by - 4, 40, 5);
      if (gear.has("horns")) poly([cx + 44, by - 40, cx + 34, by - 58, cx + 50, by - 42], "#e8dcc0");
      if (gear.has("armor")) { c.fillStyle = "#a8b0b8"; c.fillRect(cx - 24, by - 18, 36, 14); c.strokeRect(cx - 24, by - 18, 36, 14); }
      if (gear.has("wings")) poly([cx - 10, by - 14, cx - 30, by - 58, cx + 10, by - 40], acc);
      break;
    }
    case "serpent": {
      // Coils rising to a hooded head.
      c.save();
      c.lineWidth = 26; c.strokeStyle = ink;
      const curve = () => { c.beginPath(); c.moveTo(cx - 50, base - 10); c.bezierCurveTo(cx - 10, base + 2, cx + 40, base - 20, cx + 10, base - 44); c.bezierCurveTo(cx - 20, base - 64, cx - 30, base - 84, cx, base - 96); c.stroke(); };
      curve();
      c.lineWidth = 19; c.strokeStyle = col; curve();
      c.lineWidth = 5; c.strokeStyle = acc; c.setLineDash([5, 9]); curve();
      c.restore();
      ellipse(cx + 6, base - 102, 16, 12, col);
      eyes(cx + 8, base - 105, 5, 4, "#f2d030");
      line([cx + 20, base - 98, cx + 30, base - 94], 2, "#e02020");
      break;
    }
    case "winged": {
      // A dragon: wings spread, long neck, tail, four legs.
      const by = base - 44;
      poly([cx - 8, by - 20, cx - 60, by - 78, cx - 44, by - 40, cx - 62, by - 30, cx - 30, by - 12], acc);
      poly([cx + 4, by - 22, cx + 30, by - 92, cx + 38, by - 52, cx + 58, by - 60, cx + 24, by - 12], acc);
      line([cx - 30, by + 4, cx - 54, by + 14, cx - 62, by - 6], 8, col);
      for (const lx of [-24, -10, 14, 26]) rect(cx + lx - 5, by + 6, 10, 34, lx < 0 ? dark : col);
      ellipse(cx, by, 36, 20, col);
      c.fillStyle = light; c.beginPath(); c.ellipse(cx, by + 8, 26, 8, 0, 0, Math.PI * 2); c.fill();
      line([cx + 24, by - 10, cx + 40, by - 44], 12, col);
      poly([cx + 30, by - 56, cx + 60, by - 50, cx + 58, by - 40, cx + 36, by - 38], col);
      poly([cx + 34, by - 56, cx + 28, by - 70, cx + 42, by - 56], "#e8dcc0");
      eyes(cx + 44, by - 50, 0, 4, f.glow ?? "#f2d030");
      if (f.glow) { c.fillStyle = f.glow; c.beginPath(); c.moveTo(cx + 60, by - 46); c.lineTo(cx + 64, by - 52); c.lineTo(cx + 64, by - 40); c.fill(); }
      break;
    }
    case "bird": {
      const by = base - 50;
      poly([cx - 6, by - 4, cx - 58, by - 34, cx - 34, by + 2], acc);
      poly([cx + 6, by - 4, cx + 58, by - 34, cx + 34, by + 2], acc);
      ellipse(cx, by, 20, 14, col);
      circle(cx, by - 18, 11, col);
      poly([cx + 8, by - 20, cx + 22, by - 16, cx + 8, by - 13], "#f2b030");
      eyes(cx + 2, by - 20, 4, 3);
      poly([cx - 8, by + 12, cx, by + 26, cx + 8, by + 12], dark);
      break;
    }
    case "spider": {
      const by = base - 34;
      c.save(); c.lineWidth = 5; c.strokeStyle = ink;
      for (const s of [-1, 1]) for (let i = 0; i < 4; i++) {
        const a = -0.5 + i * 0.35;
        line([cx + s * 12, by, cx + s * (34 + i * 3), by - 26 + i * 8, cx + s * (52 - i * 2), by + 30], 4, dark);
        void a;
      }
      c.restore();
      ellipse(cx - 2, by - 4, 30, 22, col);
      c.fillStyle = acc; c.beginPath(); c.moveTo(cx - 8, by - 18); c.lineTo(cx + 4, by - 6); c.lineTo(cx - 8, by + 6); c.lineTo(cx - 20, by - 6); c.fill();
      circle(cx + 26, by + 4, 13, dark);
      c.fillStyle = "#e02020"; for (const [ex, ey] of [[cx + 28, by - 2], [cx + 34, by + 2], [cx + 22, by + 2], [cx + 30, by + 7]]) c.fillRect(ex, ey, 3, 3);
      break;
    }
    case "insect": {
      const by = base - 34;
      for (const lx of [-16, 0, 16]) line([cx + lx, by, cx + lx - 8, base - 4], 3, ink);
      if (true) { c.globalAlpha = 0.6; ellipse(cx - 6, by - 26, 22, 10, "#dfefff", -0.4); ellipse(cx + 8, by - 26, 22, 10, "#dfefff", 0.4); c.globalAlpha = 1; }
      ellipse(cx - 18, by, 22, 14, col);
      c.fillStyle = acc; for (let i = 0; i < 3; i++) c.fillRect(cx - 30 + i * 10, by - 12, 4, 24);
      ellipse(cx + 8, by - 2, 12, 11, dark);
      circle(cx + 26, by - 4, 10, dark);
      line([cx + 28, by - 12, cx + 36, by - 30], 2, ink);
      line([cx + 24, by - 12, cx + 26, by - 32], 2, ink);
      eyes(cx + 30, by - 6, 0, 5, "#e02020");
      break;
    }
    case "blob": {
      const g = c.createRadialGradient(cx - 14, base - 50, 4, cx, base - 34, 50);
      g.addColorStop(0, light); g.addColorStop(1, col);
      c.beginPath(); c.moveTo(cx - 48, base - 2);
      c.bezierCurveTo(cx - 56, base - 60, cx - 20, base - 78, cx, base - 74);
      c.bezierCurveTo(cx + 26, base - 78, cx + 56, base - 56, cx + 48, base - 2);
      c.closePath(); c.globalAlpha = 0.88; c.fillStyle = g; c.fill(); c.globalAlpha = 1; c.stroke();
      eyes(cx, base - 44, 10, 7);
      c.fillStyle = "rgba(255,255,255,0.6)"; c.beginPath(); c.ellipse(cx - 22, base - 56, 6, 10, -0.5, 0, Math.PI * 2); c.fill();
      circle(cx + 20, base - 22, 5, acc, false);
      break;
    }
    case "ghost": {
      c.globalAlpha = 0.82;
      c.beginPath(); c.moveTo(cx - 34, base - 14);
      c.lineTo(cx - 34, base - 80); c.bezierCurveTo(cx - 34, base - 124, cx + 34, base - 124, cx + 34, base - 80);
      c.lineTo(cx + 34, base - 14);
      for (let i = 0; i < 4; i++) c.quadraticCurveTo(cx + 34 - i * 17 - 8, base + (i % 2 ? -26 : 0), cx + 34 - (i + 1) * 17, base - 14);
      c.closePath(); c.fillStyle = col === "#93c5fd" ? "#e8f2ff" : light; c.fill(); c.stroke();
      c.globalAlpha = 1;
      c.fillStyle = ink;
      c.beginPath(); c.ellipse(cx - 12, base - 84, 6, 9, 0, 0, Math.PI * 2); c.fill();
      c.beginPath(); c.ellipse(cx + 12, base - 84, 6, 9, 0, 0, Math.PI * 2); c.fill();
      c.beginPath(); c.ellipse(cx, base - 62, 7, 10, 0, 0, Math.PI * 2); c.fill();
      if (gear.has("crown")) poly([cx - 13, base - 108, cx - 13, base - 120, cx - 6, base - 113, cx, base - 122, cx + 6, base - 113, cx + 13, base - 120, cx + 13, base - 108], "#f2c230");
      break;
    }
    case "skeleton":
      person(cx, base, 1.1, { bony: true });
      break;
    case "robot":
      person(cx, base, 1.12, { boxy: true });
      break;
    case "drone": {
      const by = base - 60;
      line([cx - 44, by - 16, cx + 44, by - 16], 4, ink);
      ellipse(cx - 44, by - 20, 16, 4, "#bbb");
      ellipse(cx + 44, by - 20, 16, 4, "#bbb");
      line([cx - 30, by - 14, cx - 44, by - 20], 3, ink);
      line([cx + 30, by - 14, cx + 44, by - 20], 3, ink);
      ellipse(cx, by, 30, 18, col);
      circle(cx, by + 4, 9, "#1a1a1a");
      circle(cx, by + 4, 5, f.glow ?? "#ff3030", false);
      c.fillStyle = acc; c.fillRect(cx - 26, by - 6, 52, 4);
      break;
    }
    case "vehicle": {
      // A car, side view (a cart/wagon reads close enough).
      const by = base - 18;
      poly([cx - 60, by, cx - 60, by - 28, cx - 34, by - 30, cx - 20, by - 54, cx + 26, by - 54, cx + 42, by - 30, cx + 60, by - 26, cx + 60, by], col);
      poly([cx - 14, by - 48, cx + 2, by - 48, cx + 2, by - 32, cx - 26, by - 32], "#9fd0f0");
      poly([cx + 8, by - 48, cx + 22, by - 48, cx + 34, by - 32, cx + 8, by - 32], "#9fd0f0");
      c.fillStyle = acc; c.fillRect(cx - 58, by - 18, 116, 5);
      c.fillStyle = "#ffe68a"; c.fillRect(cx + 52, by - 24, 7, 6);
      c.fillStyle = "#e04040"; c.fillRect(cx - 59, by - 24, 5, 6);
      for (const wx of [-36, 36]) { circle(cx + wx, by, 14, "#222"); circle(cx + wx, by, 6, "#9a9a9a", false); }
      break;
    }
    case "ship": {
      // A sailing ship (or a craft): hull, mast, sail.
      const by = base - 24;
      poly([cx - 60, by - 22, cx + 60, by - 22, cx + 44, by + 10, cx - 44, by + 10], dark);
      c.fillStyle = acc; c.fillRect(cx - 54, by - 16, 108, 5);
      line([cx, by - 22, cx, by - 104], 5, "#6a4a2a");
      poly([cx + 4, by - 100, cx + 48, by - 60, cx + 4, by - 34], "#f2ead8");
      poly([cx - 4, by - 92, cx - 40, by - 56, cx - 4, by - 40], col);
      poly([cx, by - 104, cx + 20, by - 98, cx, by - 92], "#e04040");
      break;
    }
    case "fish": {
      const by = base - 50;
      poly([cx - 34, by, cx - 60, by - 20, cx - 56, by, cx - 60, by + 20], dark);
      ellipse(cx, by, 40, 22, col);
      c.fillStyle = light; c.beginPath(); c.ellipse(cx + 4, by + 8, 30, 9, 0, 0, Math.PI * 2); c.fill();
      poly([cx - 6, by - 20, cx + 8, by - 42, cx + 16, by - 18], dark);
      circle(cx + 24, by - 6, 5, "#fff");
      circle(cx + 25, by - 6, 2.5, ink, false);
      c.save(); c.lineWidth = 2; c.beginPath(); c.moveTo(cx + 34, by + 6); c.lineTo(cx + 26, by + 8); c.stroke(); c.restore();
      break;
    }
    case "plant": {
      // A walking tree / vine thing.
      rect(cx - 12, base - 60, 24, 58, "#6a4a2a");
      line([cx - 10, base - 4, cx - 26, base + 2], 6, "#6a4a2a");
      line([cx + 10, base - 4, cx + 26, base + 2], 6, "#6a4a2a");
      line([cx - 10, base - 50, cx - 34, base - 66, cx - 40, base - 84], 6, "#6a4a2a");
      line([cx + 10, base - 50, cx + 34, base - 70], 6, "#6a4a2a");
      for (const [x, y, r] of [[cx, base - 92, 28], [cx - 26, base - 80, 20], [cx + 28, base - 80, 20], [cx, base - 112, 14]]) circle(x, y, r, col);
      eyes(cx, base - 42, 6, 4, f.glow ?? "#f2d030");
      break;
    }
    case "object": {
      // A gleaming thing: a gem-like shape with a sparkle.
      poly([cx, base - 88, cx + 26, base - 58, cx, base - 20, cx - 26, base - 58], col);
      c.fillStyle = light; c.beginPath(); c.moveTo(cx, base - 88); c.lineTo(cx - 10, base - 58); c.lineTo(cx, base - 20); c.lineTo(cx - 26, base - 58); c.closePath(); c.fill(); c.stroke();
      c.fillStyle = "#fff"; c.fillRect(cx + 26, base - 96, 4, 14); c.fillRect(cx + 21, base - 91, 14, 4);
      break;
    }
    case "chest": {
      rect(cx - 40, base - 44, 80, 42, col);
      c.beginPath(); c.moveTo(cx - 40, base - 44); c.quadraticCurveTo(cx, base - 76, cx + 40, base - 44); c.closePath(); c.fillStyle = light; c.fill(); c.stroke();
      c.fillStyle = "#f2c230"; c.fillRect(cx - 42, base - 46, 84, 6); c.strokeRect(cx - 42, base - 46, 84, 6);
      rect(cx - 7, base - 40, 14, 16, "#f2c230");
      for (const sx of [-26, 22]) { c.fillStyle = "#f2c230"; c.fillRect(cx + sx, base - 66, 4, 64); }
      break;
    }
    case "camp": {
      poly([cx - 54, base - 4, cx - 10, base - 84, cx + 34, base - 4], col);
      poly([cx - 20, base - 4, cx - 10, base - 42, cx, base - 4], ink);
      // Campfire.
      for (const [dx, a] of [[-10, 0.3], [10, -0.3]]) { c.save(); c.translate(cx + 42 + dx, base - 6); c.rotate(a); c.fillStyle = "#6a4a2a"; c.fillRect(-14, -3, 28, 6); c.restore(); }
      c.fillStyle = "#ff9a2a"; c.beginPath(); c.moveTo(cx + 30, base - 8); c.quadraticCurveTo(cx + 34, base - 34, cx + 42, base - 44); c.quadraticCurveTo(cx + 50, base - 30, cx + 54, base - 8); c.fill();
      c.fillStyle = "#ffe07a"; c.beginPath(); c.moveTo(cx + 36, base - 8); c.quadraticCurveTo(cx + 40, base - 24, cx + 42, base - 30); c.quadraticCurveTo(cx + 46, base - 20, cx + 48, base - 8); c.fill();
      break;
    }
    case "flag": {
      line([cx - 16, base - 2, cx - 16, base - 112], 5, "#6a4a2a");
      c.beginPath(); c.moveTo(cx - 14, base - 110); c.quadraticCurveTo(cx + 14, base - 118, cx + 44, base - 104); c.lineTo(cx + 40, base - 76); c.quadraticCurveTo(cx + 12, base - 88, cx - 14, base - 80); c.closePath();
      c.fillStyle = col; c.fill(); c.stroke();
      circle(cx + 14, base - 96, 6, acc, false);
      break;
    }
  }
}

/**
 * A 64x64 copy of a sprite with its background made transparent when it has one: if the corners are
 * opaque and alike, flood-fill that colour from the border. Art that is already transparent is kept.
 */
export function keyOut(img: CanvasImageSource): HTMLCanvasElement {
  const cv = document.createElement("canvas");
  cv.width = cv.height = CELL;
  const c = cv.getContext("2d", { willReadFrequently: true })!;
  c.imageSmoothingEnabled = false;
  c.drawImage(img, 0, 0, CELL, CELL);
  let data: ImageData;
  try {
    data = c.getImageData(0, 0, CELL, CELL);
  } catch {
    return cv;
  }
  const d = data.data;
  const px = (x: number, y: number) => (y * CELL + x) * 4;
  const corners = [px(0, 0), px(CELL - 1, 0), px(0, CELL - 1), px(CELL - 1, CELL - 1)];
  if (corners.some((i) => d[i + 3] < 200)) return cv;
  const [r0, g0, b0] = [d[corners[0]], d[corners[0] + 1], d[corners[0] + 2]];
  const near = (i: number, tol: number) => Math.abs(d[i] - r0) + Math.abs(d[i + 1] - g0) + Math.abs(d[i + 2] - b0) < tol;
  if (corners.filter((i) => near(i, 60)).length < 3) return cv;
  const seen = new Uint8Array(CELL * CELL);
  const q: number[] = [];
  for (let k = 0; k < CELL; k++) q.push(k, (CELL - 1) * CELL + k, k * CELL, k * CELL + CELL - 1);
  let cleared = 0;
  while (q.length) {
    const p = q.pop()!;
    if (seen[p]) continue;
    seen[p] = 1;
    if (!near(p * 4, 60)) continue;
    d[p * 4 + 3] = 0;
    cleared++;
    const x = p % CELL, y = (p / CELL) | 0;
    if (x > 0) q.push(p - 1);
    if (x < CELL - 1) q.push(p + 1);
    if (y > 0) q.push(p - CELL);
    if (y < CELL - 1) q.push(p + CELL);
  }
  // If that ate almost everything, it wasn't a background.
  if (cleared > CELL * CELL * 0.85) return keyOutUndo(img);
  c.putImageData(data, 0, 0);
  return cv;
}

function keyOutUndo(img: CanvasImageSource) {
  const cv = document.createElement("canvas");
  cv.width = cv.height = CELL;
  const c = cv.getContext("2d")!;
  c.imageSmoothingEnabled = false;
  c.drawImage(img, 0, 0, CELL, CELL);
  return cv;
}
