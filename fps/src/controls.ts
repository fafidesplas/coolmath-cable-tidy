/**
 * First-person controls.
 * Desktop: pointer lock, mouse to look, WASD / arrows to step around, click to act, wheel to
 * hold things nearer / further. If pointer lock is unavailable, drag to look and click to act.
 * Touch: virtual joystick on the left, drag on the right half to look, tap to act. Both inputs
 * work at the same time (touch laptops).
 */
export interface ControlsOpts {
  canvas: HTMLCanvasElement;
  stick: HTMLElement;
  knob: HTMLElement;
  onAction: () => void;
  onWheel: (delta: number) => void;
  onLockChange: (locked: boolean) => void;
}

const MOUSE_SENS = 0.0022;
const TOUCH_SENS = 0.0052;
const SPEED = 1.1; // m/s
const PITCH_MAX = 1.35;

export class Controls {
  yaw = 0; pitch = 0;
  x = 0; z = 1; eyeY = 1.6;
  bounds = { x0: -0.95, x1: 0.95, z0: 0.55, z1: 1.7 };
  /** true while the game wants input (no overlay open) */
  active = false;
  locked = false;
  bob = 0;
  private keys = new Set<string>();
  private stickId: number | null = null;
  private stickOrigin = { x: 0, y: 0 };
  private stickVec = { x: 0, y: 0 };
  private lookId: number | null = null;
  private lookLast = { x: 0, y: 0 };
  private lookStart = { x: 0, y: 0, t: 0 };
  private lookMoved = false;
  private mouseDrag: { x: number; y: number; moved: boolean } | null = null;
  private lockFailed = false;

  constructor(private o: ControlsOpts) {
    const cv = o.canvas;
    cv.addEventListener('pointerdown', (e) => this.down(e));
    window.addEventListener('pointermove', (e) => this.move(e));
    window.addEventListener('pointerup', (e) => this.up(e));
    window.addEventListener('pointercancel', (e) => this.up(e, true));
    cv.addEventListener('contextmenu', (e) => e.preventDefault());
    document.addEventListener('mousemove', (e) => {
      if (!this.locked || !this.active) return;
      this.look(e.movementX * MOUSE_SENS, e.movementY * MOUSE_SENS);
    });
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === cv;
      o.onLockChange(this.locked);
    });
    document.addEventListener('pointerlockerror', () => { this.lockFailed = true; });
    window.addEventListener('keydown', (e) => { this.keys.add(e.code); });
    window.addEventListener('keyup', (e) => { this.keys.delete(e.code); });
    window.addEventListener('blur', () => this.keys.clear());
    cv.addEventListener('wheel', (e) => { if (this.active) { e.preventDefault(); o.onWheel(-Math.sign(e.deltaY) * 0.05); } }, { passive: false });
  }

  /** Ask for pointer lock (call from a click handler). Touch devices never lock. */
  lock() {
    if (this.lockFailed || !this.o.canvas.requestPointerLock) return;
    try {
      const r = this.o.canvas.requestPointerLock() as unknown as Promise<void> | undefined;
      if (r && typeof r.catch === 'function') r.catch(() => { this.lockFailed = true; });
    } catch { this.lockFailed = true; }
  }
  unlock() { if (document.pointerLockElement) document.exitPointerLock(); }

  setView(eye: { x: number; y: number; z: number }, look: { x: number; y: number; z: number }) {
    this.x = eye.x; this.z = eye.z; this.eyeY = eye.y;
    const dx = look.x - eye.x, dy = look.y - eye.y, dz = look.z - eye.z;
    this.yaw = Math.atan2(-dx, -dz);
    this.pitch = Math.atan2(dy, Math.hypot(dx, dz));
  }

  private look(dx: number, dy: number) {
    this.yaw -= dx;
    this.pitch = Math.max(-PITCH_MAX, Math.min(PITCH_MAX, this.pitch - dy));
  }

  private down(e: PointerEvent) {
    if (!this.active) return;
    if (e.pointerType === 'mouse') {
      if (e.button !== 0) return;
      if (this.locked) { this.o.onAction(); return; }
      if (!this.lockFailed) { this.lock(); return; } // first click only captures the mouse
      this.mouseDrag = { x: e.clientX, y: e.clientY, moved: false };
      return;
    }
    e.preventDefault();
    const w = window.innerWidth;
    if (e.clientX < w * 0.42 && this.stickId === null) {
      this.stickId = e.pointerId;
      this.stickOrigin = { x: e.clientX, y: e.clientY };
      this.stickVec = { x: 0, y: 0 };
      const s = this.o.stick.style;
      s.left = `${e.clientX}px`; s.top = `${e.clientY}px`;
      this.o.stick.classList.add('on');
      this.o.knob.style.transform = 'translate(-50%, -50%)';
    } else if (this.lookId === null) {
      this.lookId = e.pointerId;
      this.lookLast = { x: e.clientX, y: e.clientY };
      this.lookStart = { x: e.clientX, y: e.clientY, t: performance.now() };
      this.lookMoved = false;
    }
  }

  private move(e: PointerEvent) {
    if (this.mouseDrag && e.pointerType === 'mouse') {
      const dx = e.clientX - this.mouseDrag.x, dy = e.clientY - this.mouseDrag.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) this.mouseDrag.moved = true;
      this.look(dx * MOUSE_SENS * 1.4, dy * MOUSE_SENS * 1.4);
      this.mouseDrag.x = e.clientX; this.mouseDrag.y = e.clientY;
      return;
    }
    if (e.pointerId === this.stickId) {
      const R = 52;
      let dx = e.clientX - this.stickOrigin.x, dy = e.clientY - this.stickOrigin.y;
      const l = Math.hypot(dx, dy);
      if (l > R) { dx *= R / l; dy *= R / l; }
      this.stickVec = { x: dx / R, y: dy / R };
      this.o.knob.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
    } else if (e.pointerId === this.lookId) {
      const dx = e.clientX - this.lookLast.x, dy = e.clientY - this.lookLast.y;
      this.lookLast = { x: e.clientX, y: e.clientY };
      if (Math.hypot(e.clientX - this.lookStart.x, e.clientY - this.lookStart.y) > 12) this.lookMoved = true;
      if (this.active) this.look(dx * TOUCH_SENS, dy * TOUCH_SENS);
    }
  }

  private up(e: PointerEvent, cancel = false) {
    if (this.mouseDrag && e.pointerType === 'mouse') {
      const tap = !this.mouseDrag.moved;
      this.mouseDrag = null;
      if (tap && !cancel && this.active) this.o.onAction();
      return;
    }
    if (e.pointerId === this.stickId) {
      this.stickId = null; this.stickVec = { x: 0, y: 0 };
      this.o.stick.classList.remove('on');
    } else if (e.pointerId === this.lookId) {
      this.lookId = null;
      const tap = !this.lookMoved && performance.now() - this.lookStart.t < 350;
      if (tap && !cancel && this.active) this.o.onAction();
    }
  }

  isDown(code: string) { return this.keys.has(code); }

  update(dt: number) {
    let f = 0, s = 0;
    if (this.active) {
      if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) f += 1;
      if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) f -= 1;
      if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) s += 1;
      if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) s -= 1;
      f -= this.stickVec.y; s += this.stickVec.x;
    }
    const l = Math.hypot(f, s);
    if (l > 1) { f /= l; s /= l; }
    const sy = Math.sin(this.yaw), cy = Math.cos(this.yaw);
    const vx = (-sy * f + cy * s) * SPEED * dt, vz = (-cy * f - sy * s) * SPEED * dt;
    this.x = Math.max(this.bounds.x0, Math.min(this.bounds.x1, this.x + vx));
    this.z = Math.max(this.bounds.z0, Math.min(this.bounds.z1, this.z + vz));
    if (l > 0.05) this.bob += dt * 9 * Math.min(1, l);
  }

  eye() { return { x: this.x, y: this.eyeY + Math.sin(this.bob) * 0.008, z: this.z }; }
  dir() {
    const cp = Math.cos(this.pitch);
    return { x: -Math.sin(this.yaw) * cp, y: Math.sin(this.pitch), z: -Math.cos(this.yaw) * cp };
  }
}
