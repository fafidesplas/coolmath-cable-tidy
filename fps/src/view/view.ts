import * as THREE from 'three';
import { COLORS } from '../../../src/palette';
import { PLUG_LEN, type End, type Game3D, type Port } from '../sim/game3d';
import type { DeviceDef, Level3D } from '../sim/levels3d';
import { CR, type Bundle } from '../sim/rope3d';
import { CableMesh } from './cablemesh';
import { GRIP, Hand, type Pose } from './hand';
import { badgeTex, floorTex, glowTex, grilleTex, labelTex, ledTex, plywoodTex, ringTex } from './textures';

const V = () => new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);
const FWD = new THREE.Vector3(0, 0, 1);

interface PlugView { group: THREE.Group; boot: THREE.MeshLambertMaterial }
interface PortView { port: Port; led: THREE.Mesh; glow: THREE.Sprite; pulse: THREE.Sprite; state: string }
interface TieView { group: THREE.Group; band: THREE.Mesh; tail: THREE.Mesh; head: THREE.Mesh }

export class View {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(70, 1, 0.02, 30);
  private photoCam = new THREE.PerspectiveCamera(50, 1, 0.05, 30);
  private level: THREE.Group | null = null;
  private cables: CableMesh[] = [];
  private plugs = new Map<End, PlugView>();
  private ports: PortView[] = [];
  private ties = new Map<Bundle, TieView>();
  private hoverRing: THREE.Sprite;
  private portRing: THREE.Sprite;
  private portGlyph: THREE.Sprite;
  private glyphOk: THREE.SpriteMaterial; private glyphBad: THREE.SpriteMaterial;
  private sparks: THREE.Sprite[] = [];
  hand = new Hand();
  leftHand = new Hand(true);
  private handPos = new THREE.Vector3(0.19, -0.2, -0.36);
  private handQuat = new THREE.Quaternion();
  private idleQuat = new THREE.Quaternion();
  /** walking bob phase (set by the controls) */
  bob = 0;
  /** idle hand offset (narrow portrait screens pull it in) */
  private idleX = 0.19; private idleY = 0;
  private radial = 8;

  constructor(public canvas: HTMLCanvasElement, mobile: boolean) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, mobile ? 1.5 : 1.75));
    this.radial = mobile ? 6 : 8;
    this.scene.background = new THREE.Color('#202631');
    // two lights, no shadows: cheap on phones
    const hemi = new THREE.HemisphereLight('#ffffff', '#7a808c', 2.6);
    const sun = new THREE.DirectionalLight('#fff6ea', 1.4);
    sun.position.set(0.6, 2.4, 2.2);
    this.scene.add(hemi, sun);
    this.scene.add(this.camera);
    this.buildRoom();

    const ringMat = () => new THREE.SpriteMaterial({ map: ringTex(), depthTest: false, transparent: true });
    this.hoverRing = new THREE.Sprite(ringMat());
    this.portRing = new THREE.Sprite(ringMat());
    this.glyphOk = new THREE.SpriteMaterial({ map: ledTex('ok'), depthTest: false, transparent: true });
    this.glyphBad = new THREE.SpriteMaterial({ map: ledTex('bad'), depthTest: false, transparent: true });
    this.portGlyph = new THREE.Sprite(this.glyphOk);
    for (const s of [this.hoverRing, this.portRing, this.portGlyph]) { s.renderOrder = 10; s.visible = false; this.scene.add(s); }

    this.camera.add(this.hand.root, this.leftHand.root);
    this.idleQuat.setFromRotationMatrix(new THREE.Matrix4().lookAt(new THREE.Vector3(0.02, 0.06, -1), new THREE.Vector3(), UP));
    this.handQuat.copy(this.idleQuat);
    // the left hand holds a zip tie while that tool is out
    const tie = new THREE.Mesh(new THREE.TorusGeometry(0.02, 0.0025, 6, 20, Math.PI * 1.6), new THREE.MeshLambertMaterial({ color: '#ece6d6' }));
    tie.position.copy(GRIP); tie.rotation.y = Math.PI / 2;
    this.leftHand.root.add(tie);
    this.leftHand.root.position.set(-0.2, -0.21, -0.37);
    this.leftHand.root.quaternion.setFromRotationMatrix(new THREE.Matrix4().lookAt(new THREE.Vector3(-0.05, 0.1, -1), new THREE.Vector3(), UP));
    this.leftHand.pose('grip', 1);
    this.leftHand.root.visible = false;
  }

  resize(w: number, h: number) {
    this.renderer.setSize(w, h, false);
    const aspect = w / Math.max(1, h);
    this.camera.aspect = aspect;
    // keep at least ~66 degrees horizontally on portrait phones
    const hf = (66 * Math.PI) / 180;
    const vf = Math.max(58, Math.min(95, (2 * Math.atan(Math.tan(hf / 2) / aspect) * 180) / Math.PI));
    this.camera.fov = vf;
    this.camera.updateProjectionMatrix();
    const halfW = Math.tan((vf * Math.PI) / 360) * aspect * 0.36; // visible half width at the hand
    this.idleX = Math.min(0.19, halfW * 0.62);
    this.idleY = aspect < 1 ? -0.05 : 0;
    this.leftHand.root.position.x = -this.idleX - 0.01;
    const hs = aspect < 1 ? 0.78 : 1;
    this.hand.root.scale.setScalar(hs);
    this.leftHand.root.scale.set(-hs, hs, hs);
  }

  // ---------------------------------------------------------------- room
  private buildRoom() {
    const wall = new THREE.MeshLambertMaterial({ color: '#b9c4d2' });
    const side = new THREE.MeshLambertMaterial({ color: '#aab6c5' });
    const floor = new THREE.MeshLambertMaterial({ map: floorTex() });
    const ceil = new THREE.MeshLambertMaterial({ color: '#d7dde6' });
    const W = 2.5, H = 2.6, D = 2.0;
    const plane = (w: number, h: number, m: THREE.Material) => new THREE.Mesh(new THREE.PlaneGeometry(w, h), m);
    const f = plane(W, D, floor); f.rotation.x = -Math.PI / 2; f.position.set(0, 0, D / 2);
    const back = plane(W, H, wall); back.position.set(0, H / 2, 0);
    const front = plane(W, H, side); front.rotation.y = Math.PI; front.position.set(0, H / 2, D);
    const l = plane(D, H, side); l.rotation.y = Math.PI / 2; l.position.set(-W / 2, H / 2, D / 2);
    const r = plane(D, H, side); r.rotation.y = -Math.PI / 2; r.position.set(W / 2, H / 2, D / 2);
    const c = plane(W, D, ceil); c.rotation.x = Math.PI / 2; c.position.set(0, H, D / 2);
    const lamp = plane(0.5, 1.1, new THREE.MeshBasicMaterial({ color: '#fbfdff' }));
    lamp.rotation.x = Math.PI / 2; lamp.position.set(0, H - 0.005, 0.9);
    const base = new THREE.MeshLambertMaterial({ color: '#59606c' });
    const sk = new THREE.Mesh(new THREE.BoxGeometry(W, 0.08, 0.012), base); sk.position.set(0, 0.04, 0.006);
    // a door on the right wall, so the closet reads as a room
    const door = new THREE.Mesh(new THREE.BoxGeometry(0.03, 2.0, 0.85), new THREE.MeshLambertMaterial({ color: '#8b97a8' }));
    door.position.set(W / 2 - 0.014, 1.0, 1.35);
    const knob = new THREE.Mesh(new THREE.SphereGeometry(0.03, 12, 8), new THREE.MeshLambertMaterial({ color: '#d5d9df' }));
    knob.position.set(W / 2 - 0.05, 1.0, 1.0);
    this.scene.add(f, back, front, l, r, c, lamp, sk, door, knob);
  }

  // ---------------------------------------------------------------- level
  setLevel(game: Game3D) {
    this.clearLevel();
    const g = new THREE.Group();
    this.level = g;
    this.scene.add(g);
    const L = game.level;
    for (const d of L.devices) g.add(this.device(d));
    // cables
    const wire = L.plug === 'wire';
    for (const c of game.cables) {
      const m = new CableMesh(c, COLORS[c.color].base, wire ? 0.0052 : 0.0062, this.radial);
      this.cables.push(m);
      g.add(m.mesh);
    }
    for (const pair of game.ends) for (const e of pair) {
      const v = this.plug(e, L.plug);
      this.plugs.set(e, v);
      g.add(v.group);
    }
    for (const p of game.ports) g.add(this.port(p, L));
  }

  private clearLevel() {
    if (this.level) {
      this.scene.remove(this.level);
      this.level.traverse((o) => { if (o instanceof THREE.Mesh) o.geometry.dispose(); });
    }
    for (const c of this.cables) c.dispose();
    this.cables = []; this.plugs.clear(); this.ports = []; this.ties.clear();
    for (const s of this.sparks) this.scene.remove(s);
    this.sparks = [];
  }

  private device(d: DeviceDef): THREE.Object3D {
    const w = d.x1 - d.x0, h = d.y1 - d.y0, dp = d.z1 - d.z0;
    const cx = (d.x0 + d.x1) / 2, cy = (d.y0 + d.y1) / 2, cz = (d.z0 + d.z1) / 2;
    const col: Record<string, string> = {
      board: '#d9c39a', router: '#eef1f5', ont: '#f3f4f6', wallplate: '#f4f5f7', strip: '#e7e9ec', carton: '#b48d5c',
      enclosure: '#a9b2bd', breaker: '#f2f4f6', terminal: '#7c8794', rail: '#c3c9d1',
      rackpost: '#1b1e23', patch: '#23272e', manager: '#1d2026', switch: '#2b323d', server: '#262b33',
    };
    const base = new THREE.MeshLambertMaterial({ color: col[d.kind] ?? '#888' });
    let mats: THREE.Material | THREE.Material[] = base;
    if (d.kind === 'board') mats = new THREE.MeshLambertMaterial({ map: plywoodTex() });
    if (d.kind === 'switch' || d.kind === 'server') {
      const front = new THREE.MeshLambertMaterial({ map: grilleTex(d.label ?? '') });
      mats = [base, base, base, base, d.kind === 'switch' ? base : front, base];
    }
    const grp = new THREE.Group();
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, dp), mats);
    m.position.set(cx, cy, cz);
    grp.add(m);
    const lam = (c: string) => new THREE.MeshLambertMaterial({ color: c });
    if (d.kind === 'router') {
      for (const sx of [-1, 1]) {
        const ant = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.008, 0.16, 8), lam('#2b2f36'));
        ant.position.set(cx + sx * w * 0.38, d.y1 + 0.08, d.z0 + 0.02); ant.rotation.z = sx * 0.18;
        grp.add(ant);
      }
      const strip = new THREE.Mesh(new THREE.BoxGeometry(w, 0.036, 0.002), lam('#2b2f36'));
      strip.position.set(cx, d.y0 + 0.038, d.z1 + 0.001);
      grp.add(strip);
    }
    if (d.kind === 'breaker') { // the toggle
      const tg = new THREE.Mesh(new THREE.BoxGeometry(w * 0.35, 0.035, 0.03), lam('#2b2f36'));
      tg.position.set(cx, d.y1 - 0.06, d.z1 + 0.012);
      grp.add(tg);
    }
    if (d.kind === 'patch' || d.kind === 'switch') { // rack ears with screws
      for (const sx of [-1, 1]) {
        const s = new THREE.Mesh(new THREE.CylinderGeometry(0.005, 0.005, 0.004, 10), lam('#9ca5b1'));
        s.rotation.x = Math.PI / 2; s.position.set(cx + sx * (w / 2 + 0.015), cy, 0.362);
        grp.add(s);
      }
    }
    if (d.kind === 'manager') { // brush strip
      const br = new THREE.Mesh(new THREE.BoxGeometry(w * 0.86, h * 0.35, 0.004), lam('#0c0e11'));
      br.position.set(cx, cy, d.z1 + 0.002);
      grp.add(br);
    }
    if (d.label && !['server', 'patch', 'switch'].includes(d.kind)) {
      const dark = ['patch', 'switch', 'terminal'].includes(d.kind);
      const lw = Math.min(w * 0.6, 0.16), lh = lw / 4;
      const pl = new THREE.Mesh(new THREE.PlaneGeometry(lw, lh), new THREE.MeshBasicMaterial({ map: labelTex(d.label, dark ? '#e9eef5' : '#39414d'), transparent: true }));
      const top = d.kind === 'wallplate' || d.kind === 'terminal' ? d.y0 + lh * 0.65 : d.y1 - lh * 0.65;
      const lx = d.kind === 'patch' || d.kind === 'switch' ? d.x0 + lw / 2 + 0.005 : cx;
      pl.position.set(lx, top, d.z1 + 0.0015);
      if (d.kind === 'patch' || d.kind === 'switch') pl.position.y = d.y1 - lh * 0.6;
      grp.add(pl);
    }
    return grp;
  }

  private port(p: Port, L: Level3D): THREE.Object3D {
    const g = new THREE.Group();
    const wire = L.plug === 'wire';
    const sock = new THREE.Group();
    sock.position.set(p.p.x, p.p.y, p.p.z);
    sock.lookAt(p.p.x + p.dir.x, p.p.y + p.dir.y, p.p.z + p.dir.z);
    if (wire) {
      const ring = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.009, 0.006, 14), new THREE.MeshLambertMaterial({ color: '#c9b067' }));
      ring.rotation.x = Math.PI / 2; ring.position.z = 0.002;
      const hole = new THREE.Mesh(new THREE.CircleGeometry(0.0055, 14), new THREE.MeshBasicMaterial({ color: '#07080a' }));
      hole.position.z = 0.0052;
      sock.add(ring, hole);
    } else {
      const frame = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.018, 0.006), new THREE.MeshLambertMaterial({ color: '#3a4049' }));
      frame.position.z = 0.002;
      const hole = new THREE.Mesh(new THREE.PlaneGeometry(0.0145, 0.0125), new THREE.MeshBasicMaterial({ color: '#050607' }));
      hole.position.z = 0.0052;
      sock.add(frame, hole);
    }
    g.add(sock);
    // color + symbol tag on the face, on the side the cable doesn't cover
    const below = p.dir.y > 0.2;
    const ty = p.p.y + (below ? -0.024 : 0.024);
    const tag = new THREE.Mesh(new THREE.PlaneGeometry(0.023, 0.023), new THREE.MeshBasicMaterial({ map: badgeTex(p.color), transparent: true }));
    tag.position.set(p.p.x - 0.003, ty, p.p.z + 0.0015);
    g.add(tag);
    const led = new THREE.Mesh(new THREE.PlaneGeometry(0.017, 0.017), new THREE.MeshBasicMaterial({ map: ledTex('off'), transparent: true }));
    led.position.set(p.p.x + 0.0185, ty, p.p.z + 0.0016);
    g.add(led);
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex(), color: '#5dff95', transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    glow.position.copy(led.position).add(new THREE.Vector3(0, 0, 0.002));
    glow.scale.setScalar(0.04); glow.visible = false;
    g.add(glow);
    const pulse = new THREE.Sprite(new THREE.SpriteMaterial({ map: ringTex(), transparent: true, depthWrite: false }));
    pulse.position.set(p.p.x, p.p.y, p.p.z + 0.01); pulse.visible = false;
    g.add(pulse);
    this.ports.push({ port: p, led, glow, pulse, state: 'off' });
    return g;
  }

  private plug(e: End, kind: 'rj45' | 'wire'): PlugView {
    const col = COLORS[e.cable.color].base;
    const boot = new THREE.MeshLambertMaterial({ color: col, emissive: new THREE.Color('#000000') });
    const g = new THREE.Group();
    const cyl = (r0: number, r1: number, len: number, z: number, m: THREE.Material, seg = 12) => {
      const c = new THREE.Mesh(new THREE.CylinderGeometry(r1, r0, len, seg), m);
      c.rotation.x = Math.PI / 2; c.position.z = z;
      g.add(c);
      return c;
    };
    if (kind === 'wire') {
      cyl(0.0058, 0.0058, 0.02, 0.01, boot);
      cyl(0.0068, 0.0068, 0.006, 0.022, boot);
      cyl(0.003, 0.0028, 0.036, 0.043, new THREE.MeshLambertMaterial({ color: '#c8a54c' }));
    } else {
      cyl(0.0075, 0.0058, 0.022, 0.011, boot);
      const head = new THREE.Mesh(new THREE.BoxGeometry(0.0138, 0.0112, 0.036), new THREE.MeshLambertMaterial({ color: '#d4dde7' }));
      head.position.z = 0.04;
      const latch = new THREE.Mesh(new THREE.BoxGeometry(0.006, 0.003, 0.016), boot);
      latch.position.set(0, 0.0068, 0.03);
      g.add(head, latch);
    }
    const badge = new THREE.Sprite(new THREE.SpriteMaterial({ map: badgeTex(e.cable.color), transparent: true }));
    badge.scale.set(0.02, 0.02, 1);
    badge.position.set(0, 0.017, 0.012);
    g.add(badge);
    return { group: g, boot };
  }

  // ---------------------------------------------------------------- per frame
  sync(game: Game3D, dt: number) {
    const t = game.time;
    for (const m of this.cables) m.update();
    const hv = game.hover;
    // plugs
    for (const [e, v] of this.plugs) {
      const g = game.plugGeom(e);
      v.group.position.set(g.e.x, g.e.y, g.e.z);
      const up = Math.abs(g.d.y) > 0.9 ? FWD : UP;
      v.group.up.copy(up);
      v.group.lookAt(g.e.x + g.d.x, g.e.y + g.d.y, g.e.z + g.d.z);
      const lit = hv?.kind === 'plug' && hv.end === e;
      v.boot.emissive.setScalar(lit ? 0.05 : 0);
      v.group.scale.setScalar(lit ? 1.15 : 1);
    }
    // cables
    this.cables.forEach((m) => {
      const lit = (hv?.kind === 'cable' && hv.cable === m.cable) || game.grab?.cable === m.cable;
      let em = lit ? 0.035 : 0;
      if (game.power >= 0 && game.valid(m.cable)) em = Math.max(em, 0.35 * Math.max(0, Math.sin((game.power - m.cable.id * 0.12) * 6)) * Math.max(0, 1.4 - game.power * 0.5));
      m.material.emissive.setScalar(em);
    });
    // hover ring
    const cam = this.camera.position;
    const ringAt = (s: THREE.Sprite, p: THREE.Vector3, k = 0.075) => {
      s.visible = true; s.position.copy(p);
      s.scale.setScalar(Math.max(0.03, p.distanceTo(cam) * k));
    };
    this.hoverRing.visible = false;
    if (hv?.kind === 'plug') { const g = game.plugGeom(hv.end); ringAt(this.hoverRing, V().set(g.c.x, g.c.y, g.c.z)); }
    else if (hv?.kind === 'cable') { const c = hv.cable; ringAt(this.hoverRing, V().set(c.x[hv.idx], c.y[hv.idx], c.z[hv.idx]), 0.06); }
    else if (hv?.kind === 'tie') ringAt(this.hoverRing, V().set(hv.bundle.cx, hv.bundle.cy, hv.bundle.cz), 0.07);
    // port target while holding a plug: ring + the same check / cross shapes as the LEDs
    const hp = game.hoverPort;
    this.portRing.visible = this.portGlyph.visible = !!hp && !!game.grab;
    if (hp && game.grab?.end) {
      const p = V().set(hp.p.x + hp.dir.x * 0.01, hp.p.y + hp.dir.y * 0.01, hp.p.z + hp.dir.z * 0.01);
      ringAt(this.portRing, p, 0.06);
      const ok = hp.color === game.grab.cable.color;
      this.portGlyph.material = ok ? this.glyphOk : this.glyphBad;
      this.portGlyph.position.set(hp.p.x + 0.03, hp.p.y + 0.028, hp.p.z + 0.02);
      this.portGlyph.scale.setScalar(0.028);
    }
    // ports: LED by shape + brightness; pulse ring when something was just plugged
    const blink = Math.floor(t * 2.5) % 2 === 0;
    for (const pv of this.ports) {
      let s: string = game.ledState(pv.port);
      if (s === 'bad' && !blink) s = 'badDim';
      if (game.power >= 0 && s === 'ok' && Math.floor(game.power * 6) % 2 === 1 && game.power < 1.2) s = 'off';
      if (s !== pv.state) {
        pv.state = s;
        (pv.led.material as THREE.MeshBasicMaterial).map = ledTex(s as Parameters<typeof ledTex>[0]);
      }
      pv.glow.visible = s === 'ok';
      const k = pv.port.pulse;
      pv.pulse.visible = k > 0.01;
      if (pv.pulse.visible) {
        pv.pulse.scale.setScalar(0.025 + (1 - k) * 0.06);
        (pv.pulse.material as THREE.SpriteMaterial).opacity = k;
      }
    }
    this.syncTies(game);
    this.syncHands(game, dt);
  }

  private syncTies(game: Game3D) {
    const live = new Set(game.world.bundles);
    for (const [b, v] of this.ties) if (!live.has(b)) { this.level?.remove(v.group); this.ties.delete(b); }
    for (const b of game.world.bundles) {
      let v = this.ties.get(b);
      if (!v) {
        const mat = new THREE.MeshLambertMaterial({ color: '#ece6d6' });
        const group = new THREE.Group();
        const band = new THREE.Mesh(new THREE.TorusGeometry(1, 0.13, 6, 24), mat);
        const head = new THREE.Mesh(new THREE.BoxGeometry(0.009, 0.009, 0.008), mat);
        const tail = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.0024, 0.0055), mat);
        group.add(band, head, tail);
        this.level?.add(group);
        v = { group, band, head, tail };
        this.ties.set(b, v);
      }
      const tv = V().set(b.tx, b.ty, b.tz);
      const av = V().set(b.ax, b.ay, b.az);
      av.addScaledVector(tv, -av.dot(tv));
      if (av.lengthSq() < 1e-6) av.set(1, 0, 0);
      av.normalize();
      const bv = V().crossVectors(tv, av);
      const m = b.entries.length;
      const half = ((m - 1) * 2 * CR * 1.08) / 2 + CR + 0.0025;
      const close = 1.6 - 0.6 * b.t; // the tie pulls in while it closes
      v.group.position.set(b.cx, b.cy, b.cz);
      v.group.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(av, bv, tv));
      v.band.scale.set(half * close, (CR + 0.0025) * close, 0.018);
      v.head.position.set(half * close + 0.003, 0, 0);
      v.tail.position.set(half * close + 0.03, 0, 0);
      v.tail.visible = b.tail > 0;
    }
  }

  private syncHands(game: Game3D, dt: number) {
    const k = 1 - Math.exp(-dt * 22);
    let pose: Pose = 'open';
    const tgtPos = V().set(this.idleX, -0.2 + this.idleY + Math.sin(this.bob) * 0.006, -0.36);
    const tgtQuat = this.idleQuat.clone();
    const g = game.grab;
    if (g) {
      pose = 'grip';
      let wp = V().set(g.x, g.y, g.z);
      // hold the cord just behind the plug, so the head sticks out in front of the fingers
      if (g.end) { const pg = game.plugGeom(g.end); wp = V().set(pg.e.x - pg.d.x * 0.03, pg.e.y - pg.d.y * 0.03, pg.e.z - pg.d.z * 0.03); }
      const local = this.camera.worldToLocal(wp);
      // the arm comes from the lower right: fingers point from the "shoulder" to the held thing
      const shoulder = V().set(0.3, -0.42, 0.15);
      const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(local, shoulder, UP));
      // roll the palm towards the thing so the fingers wrap it from the side, not from above
      q.multiply(new THREE.Quaternion().setFromAxisAngle(FWD, -0.9));
      tgtQuat.copy(q);
      tgtPos.copy(local).sub(GRIP.clone().multiplyScalar(this.hand.root.scale.y).applyQuaternion(q));
    } else if (game.hover && game.tool === 'hand') pose = 'point';
    this.hand.pose(pose, dt);
    this.handPos.lerp(tgtPos, k);
    this.handQuat.slerp(tgtQuat, k);
    this.hand.root.position.copy(this.handPos);
    this.hand.root.quaternion.copy(this.handQuat);
    this.leftHand.root.visible = game.tool === 'tie' && game.power < 0;
    this.leftHand.root.position.y = -0.21 + Math.sin(this.bob + 1.3) * 0.005;
  }

  render() { this.renderer.render(this.scene, this.camera); }

  /** Fixed front photo of the job (before / after), as a JPEG data URL (4:5). */
  photo(L: Level3D): string {
    const src = this.renderer.domElement, sw = src.width, sh = src.height;
    const cw = Math.min(sw, sh * 0.8), ch = cw * 1.25;
    const pc = this.photoCam;
    pc.aspect = sw / sh;
    const f = ch / sh; // share of the frame height the photo uses
    pc.fov = (2 * Math.atan(Math.tan((L.photo.fov * Math.PI) / 360) / f) * 180) / Math.PI;
    pc.position.set(L.photo.eye.x, L.photo.eye.y, L.photo.eye.z);
    pc.lookAt(L.photo.look.x, L.photo.look.y, L.photo.look.z);
    pc.updateProjectionMatrix();
    const hidden = [this.hand.root, this.leftHand.root, this.hoverRing, this.portRing, this.portGlyph].filter((o) => o.visible);
    hidden.forEach((o) => { o.visible = false; });
    this.renderer.render(this.scene, pc);
    const out = document.createElement('canvas');
    out.width = 400; out.height = 500;
    out.getContext('2d')!.drawImage(src, (sw - cw) / 2, (sh - ch) / 2, cw, ch, 0, 0, 400, 500);
    hidden.forEach((o) => { o.visible = true; });
    return out.toDataURL('image/jpeg', 0.85);
  }

  /** Little burst at a port (plug seated). */
  spark(p: Port, good: boolean) {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex(), color: good ? '#fff3a8' : '#ffffff', transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    s.position.set(p.p.x + p.dir.x * PLUG_LEN * 0.4, p.p.y + p.dir.y * PLUG_LEN * 0.4, p.p.z + p.dir.z * PLUG_LEN * 0.4);
    s.scale.setScalar(0.02);
    s.userData.t = 0;
    this.scene.add(s);
    this.sparks.push(s);
  }

  tickFx(dt: number) {
    this.sparks = this.sparks.filter((s) => {
      s.userData.t += dt;
      const k = s.userData.t / 0.45;
      if (k >= 1) { this.scene.remove(s); return false; }
      s.scale.setScalar(0.02 + k * 0.09);
      (s.material as THREE.SpriteMaterial).opacity = 1 - k;
      return true;
    });
  }
}
