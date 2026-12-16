// First-person input for the Scene view: keyboard + mouse (pointer lock), touch (a virtual stick on
// the left half, drag-to-look on the right), and gamepads. It only turns input into a camera pose;
// collision comes from the Walk the view hands in each frame.
import type { CameraPose, Controls, Walk } from "./types";

export interface ControlsOptions {
  /** No head bob. */
  reducedMotion?: boolean;
  /** A short tap/click without dragging, in CSS pixels relative to `el` (touch: to select a token). */
  onTap?: (x: number, y: number) => void;
  /** The gamepad's A / cross button (the view maps it to the first action). */
  onAction?: () => void;
}

/** The touch stick, for the view to draw: centre and knob offset in CSS pixels relative to `el`. */
export interface StickState {
  on: boolean;
  cx: number;
  cy: number;
  dx: number;
  dy: number;
  radius: number;
}

export interface SceneControls extends Controls {
  readonly stick: StickState;
  readonly locked: boolean;
  /** Seconds since the player last steered or looked (0 while a key or the stick is held). */
  readonly idle: number;
}

const WALK = 3.2; // tiles per second
const RUN = 6.0;
const RADIUS = 0.25;
const EYE = 1.0;
const PITCH_MAX = (80 * Math.PI) / 180;
const MOUSE_SENS = 0.0024; // radians per pixel
const TOUCH_SENS = 0.006;
const DRAG_SENS = 0.005; // mouse drag without pointer lock
const KEY_TURN = 2.2; // radians per second
const PAD_TURN = 2.6;
const DEADZONE = 0.18;
const ACTIVE_HOLD = 1.5;

const isTyping = (t: EventTarget | null) => {
  const e = t as HTMLElement | null;
  if (!e || !e.tagName) return false;
  return e.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.tagName);
};

const dead = (x: number, y: number): [number, number] => {
  const m = Math.hypot(x, y);
  if (m < DEADZONE) return [0, 0];
  const k = Math.min(1, (m - DEADZONE) / (1 - DEADZONE)) / m;
  return [x * k, y * k];
};

export function createControls(el: HTMLElement, opts: ControlsOptions = {}): SceneControls {
  const keys = new Set<string>();
  let lookX = 0; // accumulated look deltas in radians since the last update
  let lookY = 0;
  let lastInput = -1e9;
  let clock = 0;
  let vx = 0;
  let vz = 0;
  let bob = 0;
  let padA = false;

  const stick: StickState = { on: false, cx: 0, cy: 0, dx: 0, dy: 0, radius: 56 };
  let stickId = -1;
  let lookId = -1;
  let lookLast = { x: 0, y: 0 };
  // A press that might turn out to be a tap.
  let press: { id: number; x: number; y: number; t: number; moved: boolean } | null = null;
  let mouseDrag = false;

  const now = () => performance.now() / 1000;
  const touched = () => (lastInput = clock);

  const rel = (e: { clientX: number; clientY: number }) => {
    const r = el.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top, w: r.width };
  };

  // ---- keyboard ---------------------------------------------------------------------------------
  const HANDLED = new Set(["KeyW", "KeyA", "KeyS", "KeyD", "KeyQ", "KeyE", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "ShiftLeft", "ShiftRight", "Space"]);
  function keydown(e: KeyboardEvent) {
    if (e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
    // Only steer when the scene is what the player is looking at: focus inside it, or nothing focused.
    const a = document.activeElement;
    if (a && a !== document.body && !el.contains(a) && document.pointerLockElement !== el) return;
    if (!HANDLED.has(e.code)) return;
    keys.add(e.code);
    e.preventDefault();
  }
  function keyup(e: KeyboardEvent) {
    keys.delete(e.code);
  }
  function blur() {
    keys.clear();
    stick.on = false;
    stickId = lookId = -1;
  }

  // ---- mouse + touch ----------------------------------------------------------------------------
  function down(e: PointerEvent) {
    if ((e.target as HTMLElement)?.closest?.("button, a, input, select, textarea, [data-hud]")) return;
    const p = rel(e);
    if (e.pointerType === "mouse") {
      if (e.button !== 0) return;
      press = { id: e.pointerId, x: p.x, y: p.y, t: now(), moved: false };
      mouseDrag = document.pointerLockElement !== el;
      return;
    }
    e.preventDefault();
    if (p.x < p.w / 2 && stickId < 0) {
      stickId = e.pointerId;
      Object.assign(stick, { on: true, cx: p.x, cy: p.y, dx: 0, dy: 0 });
    } else if (lookId < 0) {
      lookId = e.pointerId;
      lookLast = { x: e.clientX, y: e.clientY };
    }
    press = { id: e.pointerId, x: p.x, y: p.y, t: now(), moved: false };
    try {
      el.setPointerCapture(e.pointerId);
    } catch {}
    touched();
  }
  function move(e: PointerEvent) {
    if (press && press.id === e.pointerId) {
      const p = rel(e);
      if (Math.hypot(p.x - press.x, p.y - press.y) > 10) press.moved = true;
    }
    if (e.pointerId === stickId) {
      const p = rel(e);
      let dx = p.x - stick.cx, dy = p.y - stick.cy;
      const m = Math.hypot(dx, dy);
      if (m > stick.radius) {
        dx *= stick.radius / m;
        dy *= stick.radius / m;
      }
      stick.dx = dx;
      stick.dy = dy;
      touched();
    } else if (e.pointerId === lookId) {
      lookX += (e.clientX - lookLast.x) * TOUCH_SENS;
      lookY += (e.clientY - lookLast.y) * TOUCH_SENS;
      lookLast = { x: e.clientX, y: e.clientY };
      touched();
    } else if (e.pointerType === "mouse" && mouseDrag && press && (e.buttons & 1)) {
      lookX += e.movementX * DRAG_SENS;
      lookY += e.movementY * DRAG_SENS;
      if (e.movementX || e.movementY) touched();
    }
  }
  function up(e: PointerEvent) {
    if (press && press.id === e.pointerId) {
      const tap = !press.moved && now() - press.t < 0.4;
      const p = { x: press.x, y: press.y };
      press = null;
      if (e.pointerType === "mouse") {
        mouseDrag = false;
        // A plain click captures the mouse for looking; a click while captured is a tap at the centre.
        if (tap && document.pointerLockElement !== el) {
          opts.onTap?.(p.x, p.y);
          try {
            const r = (el as any).requestPointerLock?.();
            if (r && typeof r.catch === "function") r.catch(() => {});
          } catch {}
        }
      } else if (tap) opts.onTap?.(p.x, p.y);
    }
    if (e.pointerId === stickId) {
      stickId = -1;
      stick.on = false;
      stick.dx = stick.dy = 0;
    }
    if (e.pointerId === lookId) lookId = -1;
  }
  function mousemove(e: MouseEvent) {
    if (document.pointerLockElement !== el) return;
    lookX += e.movementX * MOUSE_SENS;
    lookY += e.movementY * MOUSE_SENS;
    if (e.movementX || e.movementY) touched();
  }

  window.addEventListener("keydown", keydown);
  window.addEventListener("keyup", keyup);
  window.addEventListener("blur", blur);
  document.addEventListener("visibilitychange", blur);
  document.addEventListener("mousemove", mousemove);
  el.addEventListener("pointerdown", down);
  el.addEventListener("pointermove", move);
  el.addEventListener("pointerup", up);
  el.addEventListener("pointercancel", up);
  el.style.touchAction = "none";

  // ---- gamepad ----------------------------------------------------------------------------------
  function pad() {
    const list = typeof navigator !== "undefined" && navigator.getGamepads ? navigator.getGamepads() : [];
    for (const g of list ?? []) {
      if (!g || !g.connected) continue;
      const [mx, my] = dead(g.axes[0] ?? 0, g.axes[1] ?? 0);
      const [lx, ly] = dead(g.axes[2] ?? 0, g.axes[3] ?? 0);
      const a = !!g.buttons[0]?.pressed;
      if (a && !padA) opts.onAction?.();
      padA = a;
      const run = !!(g.buttons[10]?.pressed || g.buttons[6]?.value > 0.5 || g.buttons[7]?.value > 0.5);
      return { mx, my, lx, ly, run };
    }
    return null;
  }

  // ---- the step ---------------------------------------------------------------------------------
  function update(pose: CameraPose, dt: number, walk: Walk): boolean {
    clock += dt;
    const k = (c: string) => keys.has(c);
    let fwd = (k("KeyW") || k("ArrowUp") ? 1 : 0) - (k("KeyS") || k("ArrowDown") ? 1 : 0);
    let side = (k("KeyD") ? 1 : 0) - (k("KeyA") ? 1 : 0);
    const locked = document.pointerLockElement === el;
    let turn = (k("KeyQ") ? 1 : 0) - (k("KeyE") ? 1 : 0);
    if (!locked) turn += (k("ArrowLeft") ? 1 : 0) - (k("ArrowRight") ? 1 : 0);
    else side += (k("ArrowRight") ? 1 : 0) - (k("ArrowLeft") ? 1 : 0);
    let run = k("ShiftLeft") || k("ShiftRight");

    if (stick.on) {
      fwd += -stick.dy / stick.radius;
      side += stick.dx / stick.radius;
      if (Math.hypot(stick.dx, stick.dy) > stick.radius * 0.92) run = true;
    }
    const g = pad();
    if (g) {
      fwd += -g.my;
      side += g.mx;
      run = run || g.run;
      lookX += g.lx * PAD_TURN * dt;
      lookY += g.ly * PAD_TURN * 0.7 * dt;
      if (g.mx || g.my || g.lx || g.ly) touched();
    }
    const m = Math.hypot(fwd, side);
    if (m > 1) {
      fwd /= m;
      side /= m;
    }
    const steering = m > 0.01 || turn !== 0;
    if (steering) touched();

    // Look.
    const look = lookX !== 0 || lookY !== 0 || turn !== 0;
    pose.yaw -= lookX;
    pose.yaw += turn * KEY_TURN * dt;
    pose.pitch = Math.max(-PITCH_MAX, Math.min(PITCH_MAX, pose.pitch - lookY));
    if (pose.yaw > Math.PI) pose.yaw -= Math.PI * 2;
    else if (pose.yaw < -Math.PI) pose.yaw += Math.PI * 2;
    lookX = lookY = 0;

    // Move, with smooth acceleration.
    const speed = run ? RUN : WALK;
    const sy = Math.sin(pose.yaw), cy = Math.cos(pose.yaw);
    const tx = (-sy * fwd + cy * side) * speed;
    const tz = (-cy * fwd - sy * side) * speed;
    const a = 1 - Math.exp(-dt * (m > 0.01 ? 9 : 12));
    vx += (tx - vx) * a;
    vz += (tz - vz) * a;
    const v = Math.hypot(vx, vz);
    if (v < 0.02 && m <= 0.01) vx = vz = 0;
    const gliding = v > 0.02;

    if (gliding) {
      // Slide along walls: try X and Z on their own, against a small body radius.
      const free = (x: number, z: number) =>
        walk.walkable(x - RADIUS, z - RADIUS) && walk.walkable(x + RADIUS, z - RADIUS) && walk.walkable(x - RADIUS, z + RADIUS) && walk.walkable(x + RADIUS, z + RADIUS);
      const stuck = !free(pose.x, pose.z);
      const nx = pose.x + vx * dt;
      if (stuck || free(nx, pose.z)) pose.x = nx;
      else vx = 0;
      const nz = pose.z + vz * dt;
      if (stuck || free(pose.x, nz)) pose.z = nz;
      else vz = 0;
    }

    // Height follows the ground, with a tiny bob while walking.
    if (gliding || steering || look) {
      const vs = Math.hypot(vx, vz);
      if (!opts.reducedMotion && vs > 0.3) bob += dt * vs * 2.4;
      else bob *= 0.9;
      const target = walk.groundAt(pose.x, pose.z) + EYE + (opts.reducedMotion ? 0 : Math.sin(bob) * 0.025 * Math.min(1, vs / WALK));
      pose.y += (target - pose.y) * (1 - Math.exp(-dt * 12));
    }
    return steering || look || (g !== null && gliding && m > 0.01);
  }

  return {
    update,
    get active() {
      return clock - lastInput < ACTIVE_HOLD || keys.size > 0 || stick.on;
    },
    get idle() {
      return keys.size > 0 || stick.on ? 0 : clock - lastInput;
    },
    get stick() {
      return stick;
    },
    get locked() {
      return document.pointerLockElement === el;
    },
    dispose() {
      window.removeEventListener("keydown", keydown);
      window.removeEventListener("keyup", keyup);
      window.removeEventListener("blur", blur);
      document.removeEventListener("visibilitychange", blur);
      document.removeEventListener("mousemove", mousemove);
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      if (document.pointerLockElement === el) document.exitPointerLock?.();
      keys.clear();
    },
  };
}
