/**
 * 3D rope physics for the first-person version. Units: metres, fixed 60 Hz step.
 *
 * Ported from the 2D simulation in src/game.ts (Verlet + position constraints), keeping the
 * fixes that make cables come to rest instead of jittering forever:
 *   - extra damping below LOW_V so slow creep dies out (normal damping while moving),
 *   - position-based static / kinetic friction on every surface and between touching cables,
 *   - island sleeping: cables that touch or share a tie sleep together once every node stayed
 *     within SLEEP_DIST of a rest anchor for SLEEP_FRAMES (the tolerance grows slowly after a few
 *     seconds without input), sleeping cables are static colliders, and they are woken at frame
 *     end only by awake nodes really pushing into them (WAKE_V).
 * New in 3D: segment-segment contacts (cables drape over and hook on each other), axis-aligned
 * box colliders for the gear, and ties that bind cables to each other instead of to a point.
 */
import type { ColorKey } from '../../../src/palette';

export interface V3 { x: number; y: number; z: number }
/** Axis-aligned box (static collider). */
export interface Box { x0: number; y0: number; z0: number; x1: number; y1: number; z1: number }

export const SEG = 0.04; // rest length of one segment
export const CR = 0.0075; // collision radius of a cable
const CD = 2 * CR; // distance between the axes of two touching cables
const GRAV = 6.5;
const DAMP = 0.985;
const SUB = 2;
const ITER = 12;
const MAXV = 0.08; // m per substep
const END_W = 0.45; // inverse mass of the plug end: heads feel heavier than the cord
const BEND2 = 0.1;
// Rest / sleeping (see tests/fps.test.ts)
const LOW_V = 0.0008; // m per substep: below this, extra damping kills creep
const LOW_DAMP = 0.8;
const SURF_STATIC = 0.0018; // m per substep: slower slides along a surface stick (static friction)
const SURF_KEEP = 0.4; // kinetic friction: share of a faster slide that is kept
const CAB_STATIC = 0.0015;
const CAB_KINETIC = 0.3;
const SLEEP_DIST = 0.008;
const SLEEP_FRAMES = 40;
const SLEEP_GROW_FRAMES = 180;
const SLEEP_GROW_MAX = 4;
const WAKE_V = 0.0016; // m per frame
const CELL = 0.07; // >= SEG + CD, so contacts only need the 27 neighbouring cells

export class Cable {
  n: number;
  seg: number;
  /** rest length of each segment and running sum */
  len: Float32Array;
  cum: Float32Array;
  x!: Float32Array; y!: Float32Array; z!: Float32Array;
  px!: Float32Array; py!: Float32Array; pz!: Float32Array;
  pin!: Uint8Array;
  /** frames in a row this cable stayed within the sleep tolerance of its rest anchor */
  still = 0;
  /** bumped whenever the shape changed, so the renderer can skip sleeping cables */
  version = 0;
  constructor(public id: number, public color: ColorKey, public length: number, public o: number) {
    const segs = Math.max(8, Math.round(length / SEG));
    this.n = segs + 1;
    this.seg = length / segs;
    this.len = new Float32Array(segs).fill(this.seg);
    this.cum = new Float32Array(this.n);
    for (let i = 0; i < segs; i++) this.cum[i + 1] = this.cum[i] + this.len[i];
  }
}

/** Ties: cable nodes held side by side around their common centre. */
export interface BundleEntry { c: Cable; i: number; off: number; sgn: number }
export interface Bundle {
  entries: BundleEntry[];
  /** preferred side-by-side axis (world), re-projected each frame */
  ax: number; ay: number; az: number;
  /** closing animation 0..1 */
  t: number;
  /** 1 = tail still sticks out, 0 = trimmed */
  tail: number;
  // derived each frame, for rendering / picking
  cx: number; cy: number; cz: number; tx: number; ty: number; tz: number;
}

export class RopeWorld {
  cables: Cable[] = [];
  bundles: Bundle[] = [];
  readonly sleep: Uint8Array;
  /** set by the game: id of the cable in the player's hand (-1 = none); it never sleeps */
  heldC = -1;
  /** nodes of this cable in [lift0, lift1] skip cable contacts (the stretch in the hand) */
  liftC = -1; lift0 = 0; lift1 = -1;
  /** soft pulls applied every iteration this frame (magnet, plug orientation) */
  private soft: { k: number; x: number; y: number; z: number; s: number }[] = [];

  X: Float32Array; Y: Float32Array; Z: Float32Array;
  private PX: Float32Array; private PY: Float32Array; private PZ: Float32Array;
  private FX: Float32Array; private FY: Float32Array; private FZ: Float32Array;
  private AX: Float32Array; private AY: Float32Array; private AZ: Float32Array;
  private TX: Float32Array; private TY: Float32Array; private TZ: Float32Array;
  private PIN: Uint8Array;
  private IM: Float32Array;
  private ptC: Int16Array; private ptI: Int16Array;
  private uf: Int16Array;
  private total: number;
  private idleFrames = 0;
  private gnx: number; private gny: number; private gnz: number;
  private grid: Int32Array; private next: Int32Array;

  constructor(public room: Box, public boxes: Box[], specs: { color: ColorKey; length: number }[]) {
    let off = 0;
    for (const [i, s] of specs.entries()) {
      const c = new Cable(i, s.color, s.length, off);
      off += c.n;
      this.cables.push(c);
    }
    this.total = off;
    const f = () => new Float32Array(off);
    this.X = f(); this.Y = f(); this.Z = f();
    this.PX = f(); this.PY = f(); this.PZ = f();
    this.FX = f(); this.FY = f(); this.FZ = f();
    this.AX = f(); this.AY = f(); this.AZ = f();
    this.TX = f(); this.TY = f(); this.TZ = f();
    this.PIN = new Uint8Array(off);
    this.IM = new Float32Array(off).fill(1);
    this.ptC = new Int16Array(off); this.ptI = new Int16Array(off);
    this.sleep = new Uint8Array(this.cables.length);
    this.uf = new Int16Array(this.cables.length);
    for (const c of this.cables) {
      c.x = this.X.subarray(c.o, c.o + c.n); c.y = this.Y.subarray(c.o, c.o + c.n); c.z = this.Z.subarray(c.o, c.o + c.n);
      c.px = this.PX.subarray(c.o, c.o + c.n); c.py = this.PY.subarray(c.o, c.o + c.n); c.pz = this.PZ.subarray(c.o, c.o + c.n);
      c.pin = this.PIN.subarray(c.o, c.o + c.n);
      this.IM[c.o] = END_W; this.IM[c.o + c.n - 1] = END_W;
      for (let i = 0; i < c.n; i++) { this.ptC[c.o + i] = c.id; this.ptI[c.o + i] = i; }
    }
    this.gnx = Math.max(1, Math.ceil((room.x1 - room.x0) / CELL));
    this.gny = Math.max(1, Math.ceil((room.y1 - room.y0) / CELL));
    this.gnz = Math.max(1, Math.ceil((room.z1 - room.z0) / CELL));
    this.grid = new Int32Array(this.gnx * this.gny * this.gnz);
    this.next = new Int32Array(off);
  }

  /** Set a cable's shape (also zeroes its velocity). */
  place(c: Cable, i: number, x: number, y: number, z: number) {
    c.x[i] = c.px[i] = x; c.y[i] = c.py[i] = y; c.z[i] = c.pz[i] = z;
  }

  // ---------------------------------------------------------------- pins
  clearPins() { this.PIN.fill(0); this.soft.length = 0; }
  /** Hard pin for this frame: the node is held exactly at (x, y, z). */
  pin(c: Cable, i: number, x: number, y: number, z: number) {
    const k = c.o + i;
    this.PIN[k] = 1; this.TX[k] = x; this.TY[k] = y; this.TZ[k] = z;
  }
  /** Soft pull for this frame: every iteration the node moves `s` of the way to (x, y, z). */
  pull(c: Cable, i: number, x: number, y: number, z: number, s: number) {
    this.soft.push({ k: c.o + i, x, y, z, s });
  }
  isPinned(c: Cable, i: number) { return this.PIN[c.o + i] === 1; }
  pinPos(c: Cable, i: number): V3 {
    const k = c.o + i;
    return this.PIN[k] ? { x: this.TX[k], y: this.TY[k], z: this.TZ[k] } : { x: this.X[k], y: this.Y[k], z: this.Z[k] };
  }

  /**
   * Cables don't stretch: limit where node i can be pulled to, given the nearest pinned nodes on
   * both sides (call after the other pins of the frame are set). `over` = how far it was cut.
   */
  reach(c: Cable, i: number, x: number, y: number, z: number) {
    let over = 0;
    for (let pass = 0; pass < 3; pass++) for (const s of [-1, 1]) {
      let j = i + s;
      while (j >= 0 && j < c.n && !c.pin[j]) j += s;
      if (j < 0 || j >= c.n) continue;
      const p = this.pinPos(c, j);
      const max = Math.abs(c.cum[j] - c.cum[i]) * 1.005;
      const dx = x - p.x, dy = y - p.y, dz = z - p.z, d = Math.hypot(dx, dy, dz);
      if (d <= max) continue;
      over = Math.max(over, d - max);
      x = p.x + (dx / d) * max; y = p.y + (dy / d) * max; z = p.z + (dz / d) * max;
    }
    return { x, y, z, over };
  }

  // ---------------------------------------------------------------- sleeping
  isAsleep(c: Cable) { return this.sleep[c.id] === 1; }
  wake(c: Cable) { if (this.sleep[c.id]) c.version++; this.sleep[c.id] = 0; c.still = 0; }
  wakeAll() { this.idleFrames = 0; for (const c of this.cables) this.wake(c); }
  private find(a: number): number {
    const uf = this.uf;
    while (uf[a] !== a) { uf[a] = uf[uf[a]]; a = uf[a]; }
    return a;
  }
  private union(a: number, b: number) { const ra = this.find(a), rb = this.find(b); if (ra !== rb) this.uf[ra] = rb; }
  wakeIsland(c: Cable) {
    const r = this.find(c.id);
    for (const o of this.cables) if (this.find(o.id) === r) this.wake(o);
  }

  // ---------------------------------------------------------------- step
  step(dt: number) {
    const { X, Y, Z, FX, FY, FZ } = this;
    for (const b of this.bundles) b.t = Math.min(1, b.t + dt * 4);
    FX.set(X); FY.set(Y); FZ.set(Z);
    for (let i = 0; i < this.uf.length; i++) this.uf[i] = i;
    for (const b of this.bundles) for (const e of b.entries) this.union(b.entries[0].c.id, e.c.id);
    for (const b of this.bundles) if (b.t < 1) for (const e of b.entries) this.wake(e.c);
    if (this.heldC >= 0) this.wake(this.cables[this.heldC]);
    const h = dt / SUB;
    for (let s = 0; s < SUB; s++) {
      this.integrate(h);
      for (let it = 0; it < ITER; it++) {
        this.solveDist(it % 2 === 1);
        if (it % 2 === 0) this.solveBend();
        if (it % 4 === 3) this.tether();
        if (it % 4 === 1) this.contacts(s === SUB - 1 && it === 1);
        this.solveBundles();
        this.applySoft();
        this.applyPins();
        this.collideStatic();
      }
    }
    for (const c of this.cables) if (!this.sleep[c.id]) c.version++;
    this.wakeByContact();
    this.updateSleep();
    this.measureBundles();
  }

  private integrate(h: number) {
    const { X, Y, Z, PX, PY, PZ, PIN, ptC, sleep } = this;
    const g = GRAV * h * h;
    for (let k = 0; k < this.total; k++) {
      if (PIN[k] || sleep[ptC[k]]) { PX[k] = X[k]; PY[k] = Y[k]; PZ[k] = Z[k]; continue; }
      let vx = X[k] - PX[k], vy = Y[k] - PY[k], vz = Z[k] - PZ[k];
      const v = Math.hypot(vx, vy, vz);
      const damp = v < LOW_V ? LOW_DAMP : DAMP;
      vx *= damp; vy *= damp; vz *= damp;
      if (v > MAXV) { const s = MAXV / v; vx *= s; vy *= s; vz *= s; }
      PX[k] = X[k]; PY[k] = Y[k]; PZ[k] = Z[k];
      X[k] += vx; Y[k] += vy - g; Z[k] += vz;
    }
  }

  /** Sweeps alternate direction so tension spreads evenly instead of drifting to one end. */
  private solveDist(back: boolean) {
    const IM = this.IM;
    for (const c of this.cables) {
      if (this.sleep[c.id]) continue;
      const { x, y, z, pin, len, o } = c;
      for (let q = 0; q < c.n - 1; q++) {
        const i = back ? c.n - 2 - q : q;
        const dx = x[i + 1] - x[i], dy = y[i + 1] - y[i], dz = z[i + 1] - z[i];
        const d = Math.hypot(dx, dy, dz) || 1e-6;
        const w1 = pin[i] ? 0 : IM[o + i], w2 = pin[i + 1] ? 0 : IM[o + i + 1];
        const ws = w1 + w2;
        if (!ws) continue;
        const k = (d - len[i]) / d / ws;
        x[i] += dx * k * w1; y[i] += dy * k * w1; z[i] += dz * k * w1;
        x[i + 1] -= dx * k * w2; y[i + 1] -= dy * k * w2; z[i + 1] -= dz * k * w2;
      }
    }
  }

  /** Bending: nodes two (and, softly, four) apart keep a minimum distance, like a patch cord. */
  private solveBend() {
    for (const c of this.cables) {
      if (this.sleep[c.id]) continue;
      const { x, y, z, pin, cum } = c;
      for (const [gap, ratio, stiff] of BEND_RULES) {
        for (let i = 0; i < c.n - gap; i++) {
          const j = i + gap;
          const dx = x[j] - x[i], dy = y[j] - y[i], dz = z[j] - z[i];
          const d = Math.hypot(dx, dy, dz) || 1e-6;
          const min = (cum[j] - cum[i]) * ratio;
          if (d >= min) continue;
          const w1 = pin[i] ? 0 : 1, w2 = pin[j] ? 0 : 1, ws = w1 + w2;
          if (!ws) continue;
          const k = ((d - min) / d / ws) * stiff;
          x[i] += dx * k * w1; y[i] += dy * k * w1; z[i] += dz * k * w1;
          x[j] -= dx * k * w2; y[j] -= dy * k * w2; z[j] -= dz * k * w2;
        }
      }
    }
  }

  /** No node may be further from a pinned node than the cable between them is long. */
  private tether() {
    for (const c of this.cables) {
      if (this.sleep[c.id]) continue;
      const { x, y, z, pin, cum } = c;
      for (let p = 0; p < c.n; p++) {
        if (!pin[p]) continue;
        for (const s of [-1, 1]) for (let i = p + s; i >= 0 && i < c.n && !pin[i]; i += s) {
          const max = Math.abs(cum[i] - cum[p]) * 1.01;
          const dx = x[i] - x[p], dy = y[i] - y[p], dz = z[i] - z[p], d = Math.hypot(dx, dy, dz);
          if (d > max) { const k = max / d; x[i] = x[p] + dx * k; y[i] = y[p] + dy * k; z[i] = z[p] + dz * k; }
        }
      }
    }
  }

  private applyPins() {
    const { X, Y, Z, TX, TY, TZ, PIN } = this;
    for (let k = 0; k < this.total; k++) if (PIN[k]) { X[k] = TX[k]; Y[k] = TY[k]; Z[k] = TZ[k]; }
  }

  private applySoft() {
    const { X, Y, Z, PIN } = this;
    for (const p of this.soft) {
      if (PIN[p.k]) continue;
      X[p.k] += (p.x - X[p.k]) * p.s; Y[p.k] += (p.y - Y[p.k]) * p.s; Z[p.k] += (p.z - Z[p.k]) * p.s;
    }
  }

  /** Ties pull their nodes (and, softly, the neighbours) into parallel lanes around the centre. */
  private solveBundles() {
    for (const b of this.bundles) {
      const es = b.entries, m = es.length;
      if (es.every((e) => this.sleep[e.c.id])) continue;
      const f = this.frameOf(b);
      const s = b.t >= 1 ? 0.5 : 0.2 * b.t;
      for (const e of es) {
        const c = e.c;
        for (const di of [-1, 0, 1]) {
          const i = e.i + di;
          if (i < 0 || i >= c.n || c.pin[i] || this.sleep[c.id]) continue;
          const w = di === 0 ? s : s * 0.5, a = di * e.sgn * c.seg;
          const tx = f.cx + f.tx * a + f.ax * e.off, ty = f.cy + f.ty * a + f.ay * e.off, tz = f.cz + f.tz * a + f.az * e.off;
          c.x[i] += (tx - c.x[i]) * w; c.y[i] += (ty - c.y[i]) * w; c.z[i] += (tz - c.z[i]) * w;
        }
      }
      void m;
    }
  }

  /** Centre, common direction and side-by-side axis of a tie (sets each entry's direction sign). */
  frameOf(b: Bundle) {
    let cx = 0, cy = 0, cz = 0, tx = 0, ty = 0, tz = 0, rx = 0, ry = 0, rz = 0;
    b.entries.forEach((e, q) => {
      const c = e.c, i = e.i, i0 = Math.max(0, i - 1), i1 = Math.min(c.n - 1, i + 1);
      cx += c.x[i]; cy += c.y[i]; cz += c.z[i];
      let dx = c.x[i1] - c.x[i0], dy = c.y[i1] - c.y[i0], dz = c.z[i1] - c.z[i0];
      const d = Math.hypot(dx, dy, dz) || 1; dx /= d; dy /= d; dz /= d;
      e.sgn = 1;
      if (q === 0) { rx = dx; ry = dy; rz = dz; } else if (dx * rx + dy * ry + dz * rz < 0) { dx = -dx; dy = -dy; dz = -dz; e.sgn = -1; }
      tx += dx; ty += dy; tz += dz;
    });
    const m = b.entries.length, tl = Math.hypot(tx, ty, tz) || 1;
    tx /= tl; ty /= tl; tz /= tl; cx /= m; cy /= m; cz /= m;
    let ax = b.ax, ay = b.ay, az = b.az;
    const dot = ax * tx + ay * ty + az * tz;
    ax -= dot * tx; ay -= dot * ty; az -= dot * tz;
    let al = Math.hypot(ax, ay, az);
    if (al < 0.2) { // axis almost along the cables: use any perpendicular
      ax = -tz; ay = 0; az = tx; al = Math.hypot(ax, ay, az);
      if (al < 0.2) { ax = 1; ay = 0; az = 0; al = 1; }
    }
    ax /= al; ay /= al; az /= al;
    return { cx, cy, cz, tx, ty, tz, ax, ay, az };
  }

  /** Derive each tie's centre and direction (for rendering and picking). */
  measureBundles() {
    for (const b of this.bundles) {
      const f = this.frameOf(b);
      b.cx = f.cx; b.cy = f.cy; b.cz = f.cz; b.tx = f.tx; b.ty = f.ty; b.tz = f.tz;
    }
  }

  // ---------------------------------------------------------------- collisions
  private cx = 0; private cy = 0; private cz = 0;
  private cellOf(x: number, y: number, z: number) {
    const r = this.room;
    this.cx = Math.min(this.gnx - 1, Math.max(0, ((x - r.x0) / CELL) | 0));
    this.cy = Math.min(this.gny - 1, Math.max(0, ((y - r.y0) / CELL) | 0));
    this.cz = Math.min(this.gnz - 1, Math.max(0, ((z - r.z0) / CELL) | 0));
  }

  /** Segments (indexed by their first node) hashed by midpoint. */
  private buildGrid() {
    const { X, Y, Z, ptI, ptC, grid, next } = this;
    grid.fill(-1);
    for (let k = 0; k < this.total; k++) {
      if (ptI[k] >= this.cables[ptC[k]].n - 1) continue;
      this.cellOf((X[k] + X[k + 1]) / 2, (Y[k] + Y[k + 1]) / 2, (Z[k] + Z[k + 1]) / 2);
      const cell = this.cx + this.gnx * (this.cy + this.gny * this.cz);
      next[k] = grid[cell];
      grid[cell] = k;
    }
  }

  /** Calls fn(j) for every segment hashed in the 27 cells around (x, y, z). */
  private around(x: number, y: number, z: number, fn: (j: number) => void) {
    this.cellOf(x, y, z);
    const { gnx, gny, gnz, grid, next, cx, cy, cz } = this;
    for (let oz = -1; oz <= 1; oz++) {
      const iz = cz + oz; if (iz < 0 || iz >= gnz) continue;
      for (let oy = -1; oy <= 1; oy++) {
        const iy = cy + oy; if (iy < 0 || iy >= gny) continue;
        for (let ox = -1; ox <= 1; ox++) {
          const ix = cx + ox; if (ix < 0 || ix >= gnx) continue;
          for (let j = grid[ix + gnx * (iy + gny * iz)]; j !== -1; j = next[j]) fn(j);
        }
      }
    }
  }

  /** Cable-cable contacts between segments, with contact friction. */
  private contacts(first: boolean) {
    const { X, Y, Z, PX, PY, PZ, PIN, IM, ptC, ptI, sleep } = this;
    this.buildGrid();
    const lc = this.liftC, l0 = this.lift0, l1 = this.lift1;
    const lifted = (k: number) => ptC[k] === lc && ptI[k] >= l0 && ptI[k] <= l1;
    for (let k = 0; k < this.total; k++) {
      const ck = ptC[k];
      if (ptI[k] >= this.cables[ck].n - 1) continue;
      if (lifted(k) || lifted(k + 1)) continue;
      const mx = (X[k] + X[k + 1]) / 2, my = (Y[k] + Y[k + 1]) / 2, mz = (Z[k] + Z[k + 1]) / 2;
      this.around(mx, my, mz, (j) => {
        if (j <= k) return;
        const cj = ptC[j];
        if (cj === ck) return; // a cable may pass through itself: no permanent knots
        if (sleep[ck] && sleep[cj]) return;
        if (lifted(j) || lifted(j + 1)) return;
        const r = closestSegSeg(X[k], Y[k], Z[k], X[k + 1], Y[k + 1], Z[k + 1], X[j], Y[j], Z[j], X[j + 1], Y[j + 1], Z[j + 1]);
        if (r.d2 >= CD * CD) return;
        this.union(ck, cj);
        const s = r.s, t = r.t;
        const wa = sleep[ck] ? 0 : 1, wb = sleep[cj] ? 0 : 1;
        const ia0 = PIN[k] ? 0 : IM[k] * wa, ia1 = PIN[k + 1] ? 0 : IM[k + 1] * wa;
        const ib0 = PIN[j] ? 0 : IM[j] * wb, ib1 = PIN[j + 1] ? 0 : IM[j + 1] * wb;
        const den = (1 - s) * (1 - s) * ia0 + s * s * ia1 + (1 - t) * (1 - t) * ib0 + t * t * ib1;
        if (den < 1e-9) return;
        let nx: number, ny: number, nz: number;
        const d = Math.sqrt(r.d2);
        if (d > 1e-7) { nx = r.dx / d; ny = r.dy / d; nz = r.dz / d; } else { nx = 0; ny = 1; nz = 0; }
        const lam = ((CD - d) / den) * 0.8;
        const a0 = (1 - s) * ia0 * lam, a1 = s * ia1 * lam, b0 = (1 - t) * ib0 * lam, b1 = t * ib1 * lam;
        X[k] += nx * a0; Y[k] += ny * a0; Z[k] += nz * a0;
        X[k + 1] += nx * a1; Y[k + 1] += ny * a1; Z[k + 1] += nz * a1;
        X[j] -= nx * b0; Y[j] -= ny * b0; Z[j] -= nz * b0;
        X[j + 1] -= nx * b1; Y[j + 1] -= ny * b1; Z[j + 1] -= nz * b1;
        // contact friction: remove (part of) the relative tangential slide this substep
        const vax = lerp(X[k] - PX[k], X[k + 1] - PX[k + 1], s), vay = lerp(Y[k] - PY[k], Y[k + 1] - PY[k + 1], s), vaz = lerp(Z[k] - PZ[k], Z[k + 1] - PZ[k + 1], s);
        const vbx = lerp(X[j] - PX[j], X[j + 1] - PX[j + 1], t), vby = lerp(Y[j] - PY[j], Y[j + 1] - PY[j + 1], t), vbz = lerp(Z[j] - PZ[j], Z[j + 1] - PZ[j + 1], t);
        let rx = vax - vbx, ry = vay - vby, rz = vaz - vbz;
        const rn = rx * nx + ry * ny + rz * nz;
        rx -= rn * nx; ry -= rn * ny; rz -= rn * nz;
        const rl = Math.hypot(rx, ry, rz);
        if (rl < 1e-9) return;
        const f = (rl < CAB_STATIC ? 1 : CAB_KINETIC) / den;
        const fa0 = (1 - s) * ia0 * f, fa1 = s * ia1 * f, fb0 = (1 - t) * ib0 * f, fb1 = t * ib1 * f;
        X[k] -= rx * fa0; Y[k] -= ry * fa0; Z[k] -= rz * fa0;
        X[k + 1] -= rx * fa1; Y[k + 1] -= ry * fa1; Z[k + 1] -= rz * fa1;
        X[j] += rx * fb0; Y[j] += ry * fb0; Z[j] += rz * fb0;
        X[j + 1] += rx * fb1; Y[j + 1] += ry * fb1; Z[j + 1] += rz * fb1;
      });
    }
    void first;
  }

  /** Room walls, floor and gear boxes, with position-based static / kinetic friction. */
  private collideStatic() {
    const { X, Y, Z, PX, PY, PZ, PIN, ptC, sleep, room } = this;
    const r = CR;
    for (let k = 0; k < this.total; k++) {
      if (PIN[k] || sleep[ptC[k]]) continue;
      let nx = 0, ny = 0, nz = 0, hit = false;
      // room (inside)
      if (Y[k] < room.y0 + r) { Y[k] = room.y0 + r; ny = 1; hit = true; }
      if (Z[k] < room.z0 + r) { Z[k] = room.z0 + r; nz = 1; hit = true; }
      if (X[k] < room.x0 + r) { X[k] = room.x0 + r; nx = 1; hit = true; } else if (X[k] > room.x1 - r) { X[k] = room.x1 - r; nx = -1; hit = true; }
      if (Y[k] > room.y1 - r) Y[k] = room.y1 - r;
      if (Z[k] > room.z1 - r) Z[k] = room.z1 - r;
      // gear (outside), pushed out along the axis of least penetration
      for (const b of this.boxes) {
        const x = X[k], y = Y[k], z = Z[k];
        if (x <= b.x0 - r || x >= b.x1 + r || y <= b.y0 - r || y >= b.y1 + r || z <= b.z0 - r || z >= b.z1 + r) continue;
        const pen = [x - (b.x0 - r), b.x1 + r - x, y - (b.y0 - r), b.y1 + r - y, z - (b.z0 - r), b.z1 + r - z];
        let m = 0;
        for (let a = 1; a < 6; a++) if (pen[a] < pen[m]) m = a;
        switch (m) {
          case 0: X[k] = b.x0 - r; nx = -1; break;
          case 1: X[k] = b.x1 + r; nx = 1; break;
          case 2: Y[k] = b.y0 - r; ny = -1; break;
          case 3: Y[k] = b.y1 + r; ny = 1; break;
          case 4: Z[k] = b.z0 - r; nz = -1; break;
          default: Z[k] = b.z1 + r; nz = 1;
        }
        hit = true;
      }
      if (!hit) continue;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;
      let vx = X[k] - PX[k], vy = Y[k] - PY[k], vz = Z[k] - PZ[k];
      const vn = vx * nx + vy * ny + vz * nz;
      vx -= vn * nx; vy -= vn * ny; vz -= vn * nz;
      if (Math.hypot(vx, vy, vz) < SURF_STATIC) { X[k] -= vx; Y[k] -= vy; Z[k] -= vz; } else {
        const keep = 1 - SURF_KEEP;
        PX[k] += vx * keep; PY[k] += vy * keep; PZ[k] += vz * keep;
      }
    }
  }

  /**
   * Wake sleeping cables that an awake node is really pushing into: the node must have moved
   * more than WAKE_V over the whole frame (checked at frame end, not inside the solver).
   */
  private wakeByContact() {
    const { X, Y, Z, FX, FY, FZ, ptC, ptI, sleep } = this;
    if (!sleep.some((v) => v === 1)) return;
    this.buildGrid();
    const R2 = (CD + 0.004) * (CD + 0.004), V2 = WAKE_V * WAKE_V;
    for (let k = 0; k < this.total; k++) {
      if (sleep[ptC[k]]) continue;
      const vx = X[k] - FX[k], vy = Y[k] - FY[k], vz = Z[k] - FZ[k];
      if (vx * vx + vy * vy + vz * vz < V2) continue;
      this.around(X[k], Y[k], Z[k], (j) => {
        const cj = ptC[j];
        if (!sleep[cj] || ptI[j] >= this.cables[cj].n - 1) return;
        const r = closestSegSeg(X[k], Y[k], Z[k], X[k], Y[k], Z[k], X[j], Y[j], Z[j], X[j + 1], Y[j + 1], Z[j + 1]);
        if (r.d2 < R2) this.wakeIsland(this.cables[cj]);
      });
    }
  }

  /**
   * A cable whose every node stayed within the tolerance of its anchor for SLEEP_FRAMES is still.
   * Cables sleep per contact island, all at once, only when the whole island is still.
   */
  private updateSleep() {
    const { X, Y, Z, AX, AY, AZ, PX, PY, PZ } = this;
    if (this.heldC >= 0) this.idleFrames = 0; else this.idleFrames++;
    const tol = SLEEP_DIST * Math.min(SLEEP_GROW_MAX, 1 + this.idleFrames / SLEEP_GROW_FRAMES);
    const blocked = new Uint8Array(this.cables.length);
    for (const c of this.cables) {
      if (this.sleep[c.id]) continue;
      const held = c.id === this.heldC;
      let m = Infinity;
      if (c.still > 0 && !held) {
        m = 0;
        for (let k = c.o; k < c.o + c.n; k++) {
          const dx = X[k] - AX[k], dy = Y[k] - AY[k], dz = Z[k] - AZ[k];
          m = Math.max(m, dx * dx + dy * dy + dz * dz);
        }
      }
      if (m < tol * tol) c.still++;
      else {
        c.still = held ? 0 : 1;
        AX.set(X.subarray(c.o, c.o + c.n), c.o); AY.set(Y.subarray(c.o, c.o + c.n), c.o); AZ.set(Z.subarray(c.o, c.o + c.n), c.o);
      }
      if (c.still < SLEEP_FRAMES) blocked[this.find(c.id)] = 1;
    }
    for (const c of this.cables) {
      if (this.sleep[c.id] || blocked[this.find(c.id)]) continue;
      this.sleep[c.id] = 1;
      for (let k = c.o; k < c.o + c.n; k++) { PX[k] = X[k]; PY[k] = Y[k]; PZ[k] = Z[k]; }
    }
  }
}

const BEND_RULES: [number, number, number][] = [[2, 0.91, 0.5], [4, 0.875, BEND2]];

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Scratch result of closestSegSeg (reused: no allocation in the contact loop). */
const CS = { s: 0, t: 0, dx: 0, dy: 0, dz: 0, d2: 0 };

/** Closest points between segments p1-q1 and p2-q2 (Ericson). d = point on 1 minus point on 2. */
export function closestSegSeg(
  p1x: number, p1y: number, p1z: number, q1x: number, q1y: number, q1z: number,
  p2x: number, p2y: number, p2z: number, q2x: number, q2y: number, q2z: number,
) {
  const d1x = q1x - p1x, d1y = q1y - p1y, d1z = q1z - p1z;
  const d2x = q2x - p2x, d2y = q2y - p2y, d2z = q2z - p2z;
  const rx = p1x - p2x, ry = p1y - p2y, rz = p1z - p2z;
  const a = d1x * d1x + d1y * d1y + d1z * d1z, e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;
  let s = 0, t = 0;
  const EPS = 1e-12;
  if (a <= EPS && e <= EPS) { s = 0; t = 0; } else if (a <= EPS) { s = 0; t = clamp01(f / e); } else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= EPS) { t = 0; s = clamp01(-c / a); } else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z, den = a * e - b * b;
      s = den > EPS ? clamp01((b * f - c * e) / den) : 0;
      t = (b * s + f) / e;
      if (t < 0) { t = 0; s = clamp01(-c / a); } else if (t > 1) { t = 1; s = clamp01((b - c) / a); }
    }
  }
  const dx = p1x + d1x * s - (p2x + d2x * t), dy = p1y + d1y * s - (p2y + d2y * t), dz = p1z + d1z * s - (p2z + d2z * t);
  CS.s = s; CS.t = t; CS.dx = dx; CS.dy = dy; CS.dz = dz; CS.d2 = dx * dx + dy * dy + dz * dz;
  return CS;
}
