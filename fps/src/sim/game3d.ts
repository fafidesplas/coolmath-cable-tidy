/**
 * First-person job logic on top of the rope world: ports and plugs, grabbing along the view ray,
 * the magnetic snap, zip ties, and the same 0-100 tidiness score as the 2D game.
 * No Three.js in here, so it runs headless in the tests.
 */
import type { ColorKey } from '../../../src/palette';
import { CR, RopeWorld, SEG, type Box, type Bundle, type Cable, type V3 } from './rope3d';
import type { Level3D, PortDef } from './levels3d';

export const PLUG_LEN = 0.05;
/** furthest the hand reaches from the eye */
export const REACH = 2.2;
const SNAP_R = 0.1;
/** furthest port the hand stretches to when the player aims right at it */
export const ARM = 1.45;
const GATHER_R = 0.16;
const LIFT = 3; // nodes each side of the hand that pass over other cables instead of snagging
const LANE = 2 * CR * 1.08; // spacing of cables inside a tie
export const HOLD_MIN = 0.28, HOLD_MAX = 1.1;

export interface End { cable: Cable; which: 0 | 1; port: Port | null }
export interface Port extends PortDef { id: number; end: End | null; pulse: number; out: number }

export interface Grab {
  kind: 'plug' | 'cable';
  cable: Cable; idx: number; end?: End;
  /** distance from the eye the hand holds it at */
  dist: number;
  /** how far the hand is beyond what the cable allows (it went taut) */
  over: number;
  /** where the held node is this frame */
  x: number; y: number; z: number;
}

export type Pick =
  | { kind: 'plug'; end: End; t: number }
  | { kind: 'cable'; cable: Cable; idx: number; t: number }
  | { kind: 'tie'; bundle: Bundle; t: number };

export type Tool = 'hand' | 'tie';

export type GameEvent =
  | { type: 'snap'; colorMatch: boolean; cableDone: boolean; port: Port }
  | { type: 'unplug'; port: Port } | { type: 'grab' } | { type: 'drop' } | { type: 'eject' }
  | { type: 'magnet' } | { type: 'strain' } | { type: 'tie' } | { type: 'trim' } | { type: 'snip' }
  | { type: 'allgood' } | { type: 'broken' } | { type: 'power' } | { type: 'toast'; text: string };

export interface Task { id: string; label: string; done: number; total: number }

export interface Evaluation {
  connected: number; total: number;
  crossings: number; crossScore: number;
  smooth: number;
  bundled: number; bundleGroups: number; bundleScore: number;
  finish: number; tasks: Task[];
  score: number; stars: number;
}

export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const dist = (a: V3, b: V3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

export class Game3D {
  world: RopeWorld;
  ports: Port[];
  cables: Cable[];
  ends: [End, End][];
  grab: Grab | null = null;
  /** what a click right now would act on (for the highlight) */
  hover: Pick | null = null;
  /** port the held plug would go into */
  hoverPort: Port | null = null;
  tool: Tool = 'hand';
  tiesLeft: number;
  allGood = false;
  /** seconds since "power on" (-1 = not yet) */
  power = -1;
  time = 0;
  /** coarse pointer (touch): bigger pick cones */
  coarse = false;
  /** tests can drive the hand directly instead of through the aim ray */
  holdOverride: V3 | null = null;
  onEvent: (e: GameEvent) => void = () => {};
  /** eye position and view direction (unit) */
  private eye: V3 = { x: 0, y: 1.6, z: 1 };
  private dir: V3 = { x: 0, y: 0, z: -1 };
  private lastStrain = 0;
  private statics: Box[];

  constructor(public level: Level3D, settle = 240) {
    this.tiesLeft = level.ties;
    this.ports = level.ports.map((p, i) => ({ ...p, id: i, end: null, pulse: 0, out: 0 }));
    this.statics = level.devices.map((d) => d);
    // pair ports of each color, A[i] <-> B[i] by x order
    const specs: { color: ColorKey; length: number }[] = [];
    for (const color of [...new Set(level.ports.map((p) => p.color))]) {
      const A = this.ports.filter((p) => p.side === 'A' && p.color === color).sort((a, b) => a.p.x - b.p.x);
      const B = this.ports.filter((p) => p.side === 'B' && p.color === color).sort((a, b) => a.p.x - b.p.x);
      for (let i = 0; i < Math.min(A.length, B.length); i++) {
        const d = dist(this.anchor(A[i], SEG), this.anchor(B[i], SEG));
        specs.push({ color, length: d * level.slack + 2 * SEG });
      }
    }
    this.world = new RopeWorld(level.room, level.devices.filter((d) => d.solid !== false), specs);
    this.cables = this.world.cables;
    this.ends = this.cables.map((c) => [{ cable: c, which: 0, port: null }, { cable: c, which: 1, port: null }]);
    this.scramble();
    for (let i = 0; i < settle; i++) this.update(1 / 60);
    this.world.wakeAll(); // the player sees the settled tangle; let it finish settling live
    this.time = 0;
    for (const p of this.ports) p.pulse = 0;
  }

  // ---------------------------------------------------------------- geometry helpers
  /** Where a plug seated in p has its cable end (extra = further out along the port axis). */
  anchor(p: PortDef & { out?: number }, extra = 0): V3 {
    const k = PLUG_LEN + (p.out ?? 0) + extra;
    return { x: p.p.x + p.dir.x * k, y: p.p.y + p.dir.y * k, z: p.p.z + p.dir.z * k };
  }

  valid(c: Cable) {
    const [a, b] = this.ends[c.id].map((e) => e.port);
    return !!a && !!b && a.color === c.color && b.color === c.color && a.side !== b.side;
  }

  endIdx(e: End) { return e.which === 0 ? 0 : e.cable.n - 1; }
  innerIdx(e: End) { return e.which === 0 ? 1 : e.cable.n - 2; }

  /** Plug head: `e` = cable end, `d` = unit direction to the tip, `c` = centre, `tip`. */
  plugGeom(e: End) {
    const c = e.cable, i = this.endIdx(e), j = this.innerIdx(e);
    let dx = c.x[i] - c.x[j], dy = c.y[i] - c.y[j], dz = c.z[i] - c.z[j];
    const l = Math.hypot(dx, dy, dz) || 1;
    dx /= l; dy /= l; dz /= l;
    if (e.port) { dx = -e.port.dir.x; dy = -e.port.dir.y; dz = -e.port.dir.z; }
    const ex = c.x[i], ey = c.y[i], ez = c.z[i], h = PLUG_LEN;
    return {
      e: { x: ex, y: ey, z: ez }, d: { x: dx, y: dy, z: dz },
      c: { x: ex + dx * h * 0.5, y: ey + dy * h * 0.5, z: ez + dz * h * 0.5 },
      tip: { x: ex + dx * h, y: ey + dy * h, z: ez + dz * h },
    };
  }

  ledState(p: Port): 'off' | 'ok' | 'warn' | 'bad' {
    if (!p.end) return 'off';
    const c = p.end.cable;
    if (c.color !== p.color) return 'bad';
    return this.valid(c) ? 'ok' : 'warn';
  }

  connectedCount() { return this.cables.filter((c) => this.valid(c)).length; }

  /** Distance along the ray to the first wall, floor or piece of gear. */
  rayStatic(o: V3, d: V3): number {
    let best = REACH * 4;
    const r = this.level.room;
    const planes: [number, number, number][] = [ // axis, value, sign of the inside normal
      [1, r.y0, 1], [1, r.y1, -1], [2, r.z0, 1], [2, r.z1, -1], [0, r.x0, 1], [0, r.x1, -1],
    ];
    const O = [o.x, o.y, o.z], D = [d.x, d.y, d.z];
    for (const [ax, v, s] of planes) {
      if (D[ax] * s >= 0) continue;
      const t = (v - O[ax]) / D[ax];
      if (t > 0 && t < best) best = t;
    }
    for (const b of this.statics) {
      const t = rayBox(O, D, b);
      if (t !== null && t < best) best = t;
    }
    return best;
  }

  // ---------------------------------------------------------------- setup
  private scramble() {
    const rng = mulberry32(this.level.seed);
    const shuffle = <T>(arr: T[]) => {
      for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
      return arr;
    };
    const front = Math.max(...this.level.devices.filter((d) => d.solid !== false && d.kind !== 'carton' && d.kind !== 'strip').map((d) => d.z1));
    const pos = new Map<End, V3>();
    for (const c of shuffle([...this.cables])) {
      for (const w of shuffle([0, 1] as (0 | 1)[])) {
        const end = this.ends[c.id][w];
        const other = pos.get(this.ends[c.id][1 - w]);
        let placed = false;
        if (rng() > this.level.loose) {
          for (const p of shuffle(this.ports.filter((q) => !q.end && q.color !== c.color))) {
            const a = this.anchor(p);
            if (other && dist(a, other) > c.length * 0.85) continue;
            p.end = end; end.port = p; pos.set(end, a); placed = true;
            break;
          }
        }
        if (!placed) {
          let best: V3 | null = null;
          for (let t = 0; t < 40 && !best; t++) {
            // on the floor, preferably on the other side from the plugged end (so it crosses over)
            const side = other && t < 20 ? -Math.sign(other.x || 1) : rng() < 0.5 ? -1 : 1;
            const q = { x: side * (0.05 + rng() * 0.5), y: CR + 0.004, z: front + 0.08 + rng() * 0.4 };
            if (!other || dist(q, other) < c.length * 0.8) best = q;
          }
          if (!best) {
            const o = other!, a = rng() * Math.PI;
            best = { x: o.x + Math.cos(a) * c.length * 0.3, y: Math.max(CR + 0.01, o.y - c.length * 0.4), z: Math.max(front + 0.05, o.z + 0.1) };
          }
          pos.set(end, best);
        }
      }
      if (this.valid(c)) { // never start solved
        const e = this.ends[c.id][1], p = e.port!;
        p.end = null; e.port = null;
        const a = pos.get(this.ends[c.id][0])!;
        pos.set(e, { x: a.x + 0.08, y: Math.max(CR + 0.01, a.y - c.length * 0.6), z: front + 0.15 });
      }
    }
    // initial messy shape: random cubic bezier between both ends, in front of the gear
    for (const c of this.cables) {
      const p0 = pos.get(this.ends[c.id][0])!, p3 = pos.get(this.ends[c.id][1])!;
      // control points pulled to the far side of each end: S-curves that cross the other cables
      const ctl = (far: V3) => ({ x: far.x * 0.8 + (rng() - 0.5) * 0.5, y: 0.3 + rng() * 1.2, z: front + 0.06 + rng() * 0.35 });
      const p1 = ctl(p3), p2 = ctl(p0);
      for (let i = 0; i < c.n; i++) {
        const t = i / (c.n - 1), u = 1 - t;
        const b0 = u * u * u, b1 = 3 * u * u * t, b2 = 3 * u * t * t, b3 = t * t * t;
        this.world.place(c, i,
          b0 * p0.x + b1 * p1.x + b2 * p2.x + b3 * p3.x,
          Math.max(CR, b0 * p0.y + b1 * p1.y + b2 * p2.y + b3 * p3.y),
          b0 * p0.z + b1 * p1.z + b2 * p2.z + b3 * p3.z);
      }
    }
  }

  // ---------------------------------------------------------------- per frame
  /** Where the player looks from and along (dir must be unit length). */
  aim(eye: V3, dir: V3) { this.eye = { ...eye }; this.dir = { ...dir }; }

  update(dt: number) {
    this.time += dt;
    const w = this.world;
    for (const p of this.ports) {
      p.pulse = Math.max(0, p.pulse - dt * 1.6);
      if (p.out > 0) { p.out *= Math.exp(-dt * 22); if (p.out < 0.0004) p.out = 0; if (p.end) w.wake(p.end.cable); }
    }
    if (this.power >= 0) this.power += dt;
    w.clearPins();
    for (const p of this.ports) {
      if (!p.end) continue;
      const e = p.end, c = e.cable, a = this.anchor(p), b = this.anchor(p, c.seg);
      w.pin(c, this.endIdx(e), a.x, a.y, a.z);
      w.pin(c, this.innerIdx(e), b.x, b.y, b.z);
    }
    w.heldC = -1; w.liftC = -1;
    if (this.grab) this.holdGrab();
    w.step(dt);
    if (!this.grab && this.power < 0) this.hover = this.pick(this.tool);
    else this.hover = null;
  }

  /** Point the hand holds things at: along the view ray, stopping just before any surface. */
  handTarget(dist0: number): V3 {
    if (this.holdOverride) return this.holdOverride;
    const o = this.eye, d = this.dir;
    const t = Math.min(dist0, this.rayStatic(o, d) - 0.035);
    return { x: o.x + d.x * t, y: o.y + d.y * t, z: o.z + d.z * t };
  }

  private holdGrab() {
    const g = this.grab!, w = this.world, c = g.cable;
    w.heldC = c.id; w.liftC = c.id;
    let t = this.handTarget(g.dist);
    if (g.kind === 'plug' && g.end) {
      const e = g.end, i = this.endIdx(e), j = this.innerIdx(e);
      w.lift0 = e.which === 0 ? 0 : c.n - 1 - LIFT; w.lift1 = e.which === 0 ? LIFT : c.n - 1;
      const prev = this.hoverPort;
      this.hoverPort = this.findPort(e, t);
      if (this.hoverPort && this.hoverPort !== prev) this.onEvent({ type: 'magnet' });
      const p = this.hoverPort;
      if (p) {
        // magnet: the head is drawn towards the socket and turns to face it (aiming right at a
        // port within arm's length is enough: the hand reaches out to it)
        const a = this.anchor(p, 0.012), b = this.anchor(p, 0.012 + c.seg);
        const m = Math.min(0.92, Math.max(0, 1 - this.portDist(p, t) / SNAP_R) * 1.4);
        t = { x: t.x + (a.x - t.x) * m, y: t.y + (a.y - t.y) * m, z: t.z + (a.z - t.z) * m };
        w.pull(c, j, b.x, b.y, b.z, 0.6 * m);
      } else {
        // the plug points where the player looks, so it reads as "ready to go in"
        const d = this.holdOverride ? { x: 0, y: 0, z: -1 } : this.dir;
        w.pull(c, j, t.x - d.x * c.seg, t.y - d.y * c.seg, t.z - d.z * c.seg, 0.25);
      }
      const r = w.reach(c, i, t.x, t.y, t.z);
      w.pin(c, i, r.x, r.y, r.z);
      g.over = r.over; g.x = r.x; g.y = r.y; g.z = r.z;
    } else {
      w.lift0 = g.idx - LIFT; w.lift1 = g.idx + LIFT;
      const r = w.reach(c, g.idx, t.x, t.y, t.z);
      w.pin(c, g.idx, r.x, r.y, r.z);
      g.over = r.over; g.x = r.x; g.y = r.y; g.z = r.z;
    }
    if (g.over > 0.04 && this.time - this.lastStrain > 0.7) { this.lastStrain = this.time; this.onEvent({ type: 'strain' }); }
  }

  /** Best port for the held plug: near the hand, or right where the player looks. */
  private findPort(e: End, t: V3): Port | null {
    const c = e.cable, other = this.ends[c.id][1 - e.which].port;
    let best: Port | null = null, bs = SNAP_R;
    for (const p of this.ports) {
      const occ = p.end?.cable;
      if (occ && (occ.color === p.color || p.color !== c.color)) continue; // only swap a wrong cable out for a right one
      const a = this.anchor(p, 0.01);
      const dd = this.portDist(p, t);
      if (dd > SNAP_R) continue;
      // the cable must be long enough to get there
      if (this.world.reach(c, this.endIdx(e), a.x, a.y, a.z).over > 0.03) continue;
      const match = p.color === c.color && !(other && other.side === p.side);
      const score = dd - (match ? 0.03 : 0) + (occ ? 0.01 : 0);
      if (score < bs) { bs = score; best = p; }
    }
    return best;
  }

  /** How close the held plug is to a port: near the hand, or right on the aim ray within ARM. */
  private portDist(p: Port, t: V3) {
    let dd = dist(t, this.anchor(p, 0.01));
    if (!this.holdOverride) {
      const o = this.eye, d = this.dir;
      const wx = p.p.x - o.x, wy = p.p.y - o.y, wz = p.p.z - o.z, k = wx * d.x + wy * d.y + wz * d.z;
      if (k > 0 && k < ARM) dd = Math.min(dd, Math.hypot(wx - d.x * k, wy - d.y * k, wz - d.z * k) + 0.015);
    }
    return dd;
  }

  // ---------------------------------------------------------------- picking
  /** What a click would act on along the view ray. */
  pick(tool: Tool): Pick | null {
    const o = this.eye, d = this.dir;
    const wall = this.rayStatic(o, d) + 0.06;
    const k = this.coarse ? 1.5 : 1;
    const ray = (p: V3) => {
      const wx = p.x - o.x, wy = p.y - o.y, wz = p.z - o.z, t = wx * d.x + wy * d.y + wz * d.z;
      if (t < 0.08 || t > Math.min(REACH, wall)) return null;
      return { t, perp: Math.hypot(wx - d.x * t, wy - d.y * t, wz - d.z * t) };
    };
    if (tool === 'tie') {
      let bb: Bundle | null = null, bt = 0, bsc = Infinity;
      for (const b of this.world.bundles) {
        const r = ray({ x: b.cx, y: b.cy, z: b.cz });
        if (!r || r.perp > (0.025 + 0.03 * r.t) * k) continue;
        if (r.perp / r.t < bsc) { bsc = r.perp / r.t; bb = b; bt = r.t; }
      }
      if (bb) return { kind: 'tie', bundle: bb, t: bt };
    }
    let bestE: End | null = null, es = Infinity, eperp = 0, et = 0;
    if (tool === 'hand') for (const pair of this.ends) for (const e of pair) {
      const g = this.plugGeom(e);
      let r: { t: number; perp: number } | null = null;
      for (const q of [g.e, g.c, g.tip]) { const s = ray(q); if (s && (!r || s.perp < r.perp)) r = s; }
      if (!r || r.perp > (0.03 + 0.035 * r.t) * k) continue;
      const c = e.cable;
      const score = r.perp / r.t + (!e.port ? -0.015 : this.valid(c) ? 0.03 : e.port.color === c.color ? 0.012 : -0.008);
      if (score < es) { es = score; bestE = e; eperp = r.perp; et = r.t; }
    }
    let bc: Cable | null = null, bi = -1, bperp = Infinity, bt = 0;
    for (const c of this.cables) for (let i = 2; i < c.n - 2; i++) {
      const r = ray({ x: c.x[i], y: c.y[i], z: c.z[i] });
      if (!r) continue;
      // the tie tool is more forgiving: aiming between two cables of a bundle is fine
      const lim = tool === 'tie' ? 0.03 + 0.05 * r.t : 0.018 + 0.028 * r.t;
      if (r.perp > lim * k) continue;
      // hand: most on-axis node; tie: the first cable the cross-hair meets (where the player aims)
      const better = tool === 'tie' ? r.t < bt || !bc : r.perp / r.t < bperp / (bt || 1);
      if (better) { bperp = r.perp; bt = r.t; bc = c; bi = i; }
    }
    // a cord right on the cross-hair wins over a head that is merely nearby
    if (bestE && !(bc && bperp < 0.008 && eperp > 0.035)) return { kind: 'plug', end: bestE, t: et };
    if (bc) return { kind: 'cable', cable: bc, idx: bi, t: bt };
    return null;
  }

  // ---------------------------------------------------------------- actions
  /** Click / tap. Returns true if something happened. */
  press(): boolean {
    if (this.power >= 0) return false;
    if (this.grab) { this.release(); return true; }
    const k = this.hover ?? this.pick(this.tool);
    if (!k) {
      if (this.tool === 'tie') return this.toast('Aim at 2+ cables of the same color.');
      return false;
    }
    if (this.tool === 'tie') {
      if (k.kind === 'tie') return this.tapTie(k.bundle);
      if (k.kind === 'cable') {
        const c = k.cable;
        return this.placeTie({ x: c.x[k.idx], y: c.y[k.idx], z: c.z[k.idx] });
      }
      return false;
    }
    if (k.kind === 'plug') return this.grabPlug(k.end, k.t);
    if (k.kind === 'cable') return this.grabCable(k.cable, k.idx, k.t);
    return false;
  }

  grabPlug(e: End, t = 0.5): boolean {
    const p = e.port, c = e.cable;
    if (p) {
      p.end = null; e.port = null; p.out = 0;
      this.onEvent({ type: 'unplug', port: p });
      this.refreshAll();
    }
    const i = this.endIdx(e);
    this.grab = { kind: 'plug', cable: c, idx: i, end: e, dist: clamp(t, HOLD_MIN, 0.75), over: 0, x: c.x[i], y: c.y[i], z: c.z[i] };
    this.world.wakeAll();
    this.onEvent({ type: 'grab' });
    return true;
  }

  grabCable(c: Cable, idx: number, t = 0.5): boolean {
    this.grab = { kind: 'cable', cable: c, idx, dist: clamp(t, HOLD_MIN, 0.85), over: 0, x: c.x[idx], y: c.y[idx], z: c.z[idx] };
    this.world.wakeAll();
    this.onEvent({ type: 'grab' });
    return true;
  }

  release() {
    const g = this.grab;
    if (!g) return;
    this.grab = null;
    this.world.wakeAll();
    if (g.kind === 'plug' && g.end && this.hoverPort) this.plugIn(g.end, this.hoverPort);
    else this.onEvent({ type: 'drop' });
    this.hoverPort = null;
  }

  /** Mouse wheel: hold the thing nearer or further. */
  nudgeHold(delta: number) {
    if (this.grab) this.grab.dist = clamp(this.grab.dist + delta, HOLD_MIN, HOLD_MAX);
  }

  plugIn(e: End, p: Port) {
    const c = e.cable;
    if (p.end) { // swap: the wrong cable pops out
      const o = p.end, i = this.endIdx(o), oc = o.cable;
      o.port = null; p.end = null;
      this.world.place(oc, i, oc.x[i] + p.dir.x * 0.06, oc.y[i] + p.dir.y * 0.06 - 0.02, oc.z[i] + p.dir.z * 0.06 + 0.03);
      this.onEvent({ type: 'eject' });
    }
    p.end = e; e.port = p; p.pulse = 1; p.out = 0.012;
    this.world.wakeAll();
    this.onEvent({ type: 'snap', colorMatch: p.color === c.color, cableDone: this.valid(c), port: p });
    this.refreshAll();
  }

  private refreshAll() {
    const good = this.cables.every((c) => this.valid(c));
    const was = this.allGood;
    this.allGood = good;
    if (good && !was) this.onEvent({ type: 'allgood' });
    if (!good && was) this.onEvent({ type: 'broken' });
  }

  powerOn() {
    if (!this.allGood || this.power >= 0) return false;
    if (this.grab) this.release();
    this.power = 0;
    this.onEvent({ type: 'power' });
    return true;
  }

  private toast(text: string) { this.onEvent({ type: 'toast', text }); return false; }

  // ---------------------------------------------------------------- zip ties
  /** Closest node (away from the plugs) of each cable within `rad` of p, not already tied there. */
  private nearby(p: V3, rad: number) {
    const out: { c: Cable; i: number; d: number }[] = [];
    for (const c of this.cables) {
      let bi = -1, bd = rad;
      for (let i = 3; i < c.n - 3; i++) {
        const d = Math.hypot(c.x[i] - p.x, c.y[i] - p.y, c.z[i] - p.z);
        if (d < bd) { bd = d; bi = i; }
      }
      if (bi < 0) continue;
      if (this.world.bundles.some((b) => b.entries.some((e) => e.c === c && Math.abs(e.i - bi) < 5))) continue;
      out.push({ c, i: bi, d: bd });
    }
    return out;
  }

  placeTie(p: V3): boolean {
    const cands = this.nearby(p, GATHER_R);
    if (this.extendTie(p, cands)) return true;
    if (this.tiesLeft <= 0) return this.toast('No zip ties left. Click a tie to take it off.');
    // biggest (then closest) same-color group of at least two
    const groups = new Map<ColorKey, typeof cands>();
    for (const c of cands) groups.set(c.c.color, [...(groups.get(c.c.color) ?? []), c]);
    let chosen: typeof cands | null = null;
    for (const g of groups.values()) {
      if (g.length < 2) continue;
      const sum = (x: typeof cands) => x.reduce((s, e) => s + e.d, 0);
      if (!chosen || g.length > chosen.length || (g.length === chosen.length && sum(g) < sum(chosen))) chosen = g;
    }
    if (!chosen) return this.toast('Tie where 2+ cables of the SAME color run close.');
    const b: Bundle = {
      entries: chosen.map((e) => ({ c: e.c, i: e.i, off: 0, sgn: 1 })),
      ax: 1, ay: 0, az: 0, t: 0, tail: 1, cx: 0, cy: 0, cz: 0, tx: 0, ty: 1, tz: 0,
    };
    // lay the cables side by side as the player sees them: axis = tangent x view direction
    const f = this.world.frameOf(b), d = this.dir;
    let ax = f.ty * d.z - f.tz * d.y, ay = f.tz * d.x - f.tx * d.z, az = f.tx * d.y - f.ty * d.x;
    const al = Math.hypot(ax, ay, az);
    if (al > 0.2) { ax /= al; ay /= al; az /= al; } else { ax = f.ax; ay = f.ay; az = f.az; }
    b.ax = ax; b.ay = ay; b.az = az;
    this.layout(b);
    this.world.bundles.push(b);
    this.tiesLeft--;
    this.world.wakeAll();
    this.world.measureBundles();
    this.onEvent({ type: 'tie' });
    return true;
  }

  /** Clicking by an existing tie feeds in same-color cables that were left out. */
  private extendTie(p: V3, cands: { c: Cable; i: number; d: number }[]): boolean {
    const b = this.world.bundles.find((o) => Math.hypot(o.cx - p.x, o.cy - p.y, o.cz - p.z) < 0.08);
    if (!b) return false;
    const color = b.entries[0].c.color;
    const add = cands.filter((c) => c.d < 0.12 && c.c.color === color && !b.entries.some((e) => e.c === c.c));
    if (!add.length) return false;
    for (const a of add) b.entries.push({ c: a.c, i: a.i, off: 0, sgn: 1 });
    this.layout(b);
    b.t = Math.min(b.t, 0.3); b.tail = 1;
    this.world.wakeAll();
    this.onEvent({ type: 'tie' });
    return true;
  }

  /** Order the lanes by where each cable is along the tie axis. */
  private layout(b: Bundle) {
    const f = this.world.frameOf(b);
    const side = (e: { c: Cable; i: number }) => (e.c.x[e.i] - f.cx) * b.ax + (e.c.y[e.i] - f.cy) * b.ay + (e.c.z[e.i] - f.cz) * b.az;
    b.entries.sort((p, q) => side(p) - side(q));
    const m = b.entries.length;
    b.entries.forEach((e, k) => { e.off = (k - (m - 1) / 2) * LANE; });
  }

  /** First click snips the tail flush, a second one takes the tie off (and gives it back). */
  tapTie(b: Bundle): boolean {
    if (b.tail > 0) { b.tail = 0; this.onEvent({ type: 'trim' }); return true; }
    this.world.bundles = this.world.bundles.filter((o) => o !== b);
    this.tiesLeft++;
    this.world.wakeAll();
    this.onEvent({ type: 'snip' });
    return true;
  }

  // ---------------------------------------------------------------- scoring
  /** Crossings as seen from the front (projected on the wall), plus self loops. */
  crossPts: { x: number; y: number; z: number }[] = [];
  countCrossings(): number {
    let total = 0;
    this.crossPts = [];
    const cs = this.cables;
    const bb = cs.map((c) => {
      let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
      for (let i = 0; i < c.n; i++) { x0 = Math.min(x0, c.x[i]); x1 = Math.max(x1, c.x[i]); y0 = Math.min(y0, c.y[i]); y1 = Math.max(y1, c.y[i]); }
      return { x0, y0, x1, y1 };
    });
    for (const c of cs) {
      let last = -99;
      for (let i = 0; i < c.n - 1; i++) {
        let hit = false;
        for (let j = i + 3; j < c.n - 1 && !hit; j++) hit = segX(c.x[i], c.y[i], c.x[i + 1], c.y[i + 1], c.x[j], c.y[j], c.x[j + 1], c.y[j + 1]);
        if (hit) { if (i - last > 3) { total++; this.crossPts.push({ x: c.x[i], y: c.y[i], z: c.z[i] }); } last = i; }
      }
    }
    const tied = (a: Cable, b: Cable) => this.world.bundles.some((t) => t.entries.some((e) => e.c === a) && t.entries.some((e) => e.c === b));
    for (let a = 0; a < cs.length; a++) for (let b = a + 1; b < cs.length; b++) {
      const A = bb[a], B = bb[b];
      if (A.x1 < B.x0 || B.x1 < A.x0 || A.y1 < B.y0 || B.y1 < A.y0) continue;
      const ca = cs[a], cb = cs[b];
      // twists inside one tied bundle of the same color are fine
      if (ca.color === cb.color && tied(ca, cb)) continue;
      let last = -99;
      for (let i = 0; i < ca.n - 1; i++) {
        let hit = false;
        for (let j = 0; j < cb.n - 1 && !hit; j++) hit = segX(ca.x[i], ca.y[i], ca.x[i + 1], ca.y[i + 1], cb.x[j], cb.y[j], cb.x[j + 1], cb.y[j + 1]);
        if (hit) { if (i - last > 3) { total++; this.crossPts.push({ x: ca.x[i], y: ca.y[i], z: ca.z[i] }); } last = i; }
      }
    }
    return total;
  }

  /** 1 = a clean run between its ports; loops, zig-zags and spare coils lower it. */
  smoothness(c: Cable): number {
    let turn = 0;
    const step = 3;
    let px = 0, py = 0, pz = 0, first = true;
    for (let i = 0; i + step < c.n; i += step) {
      let dx = c.x[i + step] - c.x[i], dy = c.y[i + step] - c.y[i], dz = c.z[i + step] - c.z[i];
      const l = Math.hypot(dx, dy, dz) || 1; dx /= l; dy /= l; dz /= l;
      if (!first) turn += Math.acos(clamp(px * dx + py * dy + pz * dz, -1, 1));
      px = dx; py = dy; pz = dz; first = false;
    }
    // the unavoidable turning between where its plugs point
    const [ea, eb] = this.ends[c.id];
    let base = Math.PI;
    if (ea.port && eb.port) {
      const a = this.anchor(ea.port), b = this.anchor(eb.port);
      let dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
      const l = Math.hypot(dx, dy, dz) || 1; dx /= l; dy /= l; dz /= l;
      const da = ea.port.dir, db = eb.port.dir;
      base = Math.acos(clamp(da.x * dx + da.y * dy + da.z * dz, -1, 1)) + Math.acos(clamp(-(db.x * dx + db.y * dy + db.z * dz), -1, 1));
    }
    const deg = ((turn - base) * 180) / Math.PI;
    return clamp(1 - (deg - 70) / 300, 0, 1);
  }

  onFloor(c: Cable) {
    for (let i = 0; i < c.n; i++) if (c.y[i] < CR + 0.012) return true;
    return false;
  }

  private finishTasks(): Task[] {
    const out: Task[] = [];
    const ties = this.world.bundles;
    if (ties.length) out.push({ id: 'trim', label: 'Ties trimmed', done: ties.filter((t) => !t.tail).length, total: ties.length });
    out.push({ id: 'floor', label: 'Off the floor', done: this.cables.filter((c) => !this.onFloor(c)).length, total: this.cables.length });
    return out;
  }

  evaluate(): Evaluation {
    const total = this.cables.length;
    const connected = this.connectedCount();
    const crossings = this.countCrossings();
    const crossScore = Math.max(0, 1 - crossings * 0.2);
    const smooth = this.cables.reduce((s, c) => s + this.smoothness(c), 0) / total;
    const byColor = new Map<ColorKey, number>();
    for (const c of this.cables) byColor.set(c.color, (byColor.get(c.color) ?? 0) + 1);
    let bundleGroups = 0, bundled = 0, frac = 0;
    for (const [color, n] of byColor) {
      if (n < 2) continue;
      bundleGroups++;
      let best = 0;
      for (const t of this.world.bundles) best = Math.max(best, new Set(t.entries.filter((e) => e.c.color === color).map((e) => e.c)).size);
      if (best >= n) bundled++;
      frac += best >= 2 ? best / n : 0;
    }
    const bundleScore = bundleGroups ? frac / bundleGroups : 1;
    const fin = this.finishTasks();
    const finish = fin.reduce((s, t) => s + t.done / t.total, 0) / fin.length;
    const tasks: Task[] = [{ id: 'conn', label: 'Plugged', done: connected, total }];
    if (bundleGroups) tasks.push({ id: 'bundle', label: 'Bundles', done: bundled, total: bundleGroups });
    tasks.push(...fin);
    const score = Math.round(10 * (connected / total) + 35 * crossScore + 25 * smooth + 18 * bundleScore + 12 * finish);
    const stars = connected < total ? 0 : score >= 90 ? 3 : score >= 75 ? 2 : 1;
    return { connected, total, crossings, crossScore, smooth, bundled, bundleGroups, bundleScore, finish, tasks, score, stars };
  }

  /** Test helper: plug every cable into its matching ports, hanging in a gentle sag. */
  debugSolve() {
    for (const p of this.ports) { p.end = null; p.out = 0; }
    for (const pair of this.ends) for (const e of pair) e.port = null;
    const used = new Set<Port>();
    for (const c of this.cables) {
      const A = this.ports.filter((p) => p.side === 'A' && p.color === c.color && !used.has(p)).sort((a, b) => a.p.x - b.p.x)[0];
      const B = this.ports.filter((p) => p.side === 'B' && p.color === c.color && !used.has(p)).sort((a, b) => a.p.x - b.p.x)[0];
      used.add(A); used.add(B);
      const [e0, e1] = this.ends[c.id];
      A.end = e0; e0.port = A; B.end = e1; e1.port = B;
      const pa = this.anchor(A), pb = this.anchor(B);
      for (let i = 0; i < c.n; i++) {
        const t = i / (c.n - 1), bulge = Math.sin(t * Math.PI);
        this.world.place(c, i, pa.x + (pb.x - pa.x) * t, pa.y + (pb.y - pa.y) * t - bulge * 0.05, pa.z + (pb.z - pa.z) * t + bulge * 0.08);
      }
    }
    this.world.wakeAll();
    this.refreshAll();
  }
}

export function clamp(v: number, a: number, b: number) { return v < a ? a : v > b ? b : v; }

/** Ray / box slab test: distance to the entry point, or null. */
function rayBox(O: number[], D: number[], b: Box): number | null {
  const lo = [b.x0, b.y0, b.z0], hi = [b.x1, b.y1, b.z1];
  let t0 = 0, t1 = Infinity;
  for (let a = 0; a < 3; a++) {
    if (Math.abs(D[a]) < 1e-9) { if (O[a] < lo[a] || O[a] > hi[a]) return null; continue; }
    let ta = (lo[a] - O[a]) / D[a], tb = (hi[a] - O[a]) / D[a];
    if (ta > tb) { const s = ta; ta = tb; tb = s; }
    t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
    if (t0 > t1) return null;
  }
  return t0 > 0 ? t0 : null;
}

function segX(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number) {
  const d1 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx);
  const d2 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
  const d3 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const d4 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}
