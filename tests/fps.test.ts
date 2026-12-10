/**
 * First-person (3D) physics and gameplay test — run with `npm run test:fps`.
 *
 * Same idea as tests/physics.test.ts, on the 3D rope world of fps/src/sim (metres, 60 Hz):
 *   start  – the job as dealt, idle: every free node must come to rest and every cable sleep.
 *   solved – every cable plugged into its matching ports: rest, no crossings, smooth runs.
 *   drag   – grab a cable in the middle, swirl it, drag it along the floor, release, idle.
 *            The held node must follow the hand (< 2 mm) while the cable can reach, the cable
 *            goes taut instead of stretching (< 12 %), the rest of it is pulled along (> 10 cm),
 *            sleeping neighbours are woken and pushed (> 5 mm), then everything rests again.
 *   plug   – grab a plug that is loose or in a wrong port, carry it to a matching port: the snap
 *            target is that port and releasing seats it.
 *   tied   – solved job, zip ties on every color group, trimmed: ties hold the cables together,
 *            the scene rests, and 3 stars are reachable.
 * Rest thresholds over the last second of each 8 s idle phase (IDLE_S to change):
 *   max displacement of any free node < 0.05 mm/frame, mean kinetic energy < 1e-8 m²/frame².
 * Also checks the colors sharing each 3D job with the same color-blindness simulation as
 * tests/colors.test.ts.
 */
import { Game3D } from '../fps/src/sim/game3d';
import { LEVELS3D, type Level3D } from '../fps/src/sim/levels3d';
import type { Cable } from '../fps/src/sim/rope3d';
import { COLORS, type ColorKey } from '../src/palette';
import { contrastRatio, deltaE2000, linToLab, luminance, simulateLinear, type Method, type Vision } from './colorblind';

const DT = 1 / 60;
const IDLE_FRAMES = 60 * Number(process.env.IDLE_S ?? 8);
const WINDOW = 60;
const MAX_DISP = 5e-5;
const MAX_ENERGY = 1e-8;
const MAX_STRETCH = 1.12;

let failures = 0;
const fail = (msg: string) => { failures++; console.log(`  FAIL ${msg}`); };
const mm = (v: number) => `${(v * 1000).toFixed(3)} mm`;

interface Stats { maxDisp: number; energy: number; restAt: number; asleep: number }

const snap = (g: Game3D) => g.cables.map((c) => ({ x: Float64Array.from(c.x), y: Float64Array.from(c.y), z: Float64Array.from(c.z) }));

function idle(g: Game3D, frames = IDLE_FRAMES): Stats {
  let maxDisp = 0, eSum = 0, last = -1;
  let prev = snap(g);
  for (let f = 0; f < frames; f++) {
    g.update(DT);
    const cur = snap(g);
    let e = 0, m = 0;
    g.cables.forEach((c, ci) => {
      for (let i = 0; i < c.n; i++) {
        if (g.world.isPinned(c, i)) continue;
        const d2 = (cur[ci].x[i] - prev[ci].x[i]) ** 2 + (cur[ci].y[i] - prev[ci].y[i]) ** 2 + (cur[ci].z[i] - prev[ci].z[i]) ** 2;
        e += d2 / 2; m = Math.max(m, Math.sqrt(d2));
      }
    });
    if (m >= MAX_DISP) last = f;
    if (f >= frames - WINDOW) { eSum += e; maxDisp = Math.max(maxDisp, m); }
    prev = cur;
  }
  return { maxDisp, energy: eSum / WINDOW, restAt: (last + 1) / 60, asleep: g.cables.filter((c) => g.world.isAsleep(c)).length };
}

function checkRest(name: string, g: Game3D, s: Stats) {
  const ok = s.maxDisp < MAX_DISP && s.energy < MAX_ENERGY && s.asleep === g.cables.length;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name.padEnd(7)} maxDisp ${mm(s.maxDisp).padStart(10)}/frame  energy ${s.energy.toExponential(1).padStart(8)}  rest at ${s.restAt.toFixed(2)} s  asleep ${s.asleep}/${g.cables.length}`);
  if (!ok) failures++;
}

function stretch(c: Cable) {
  let len = 0;
  for (let i = 0; i < c.n - 1; i++) len += Math.hypot(c.x[i + 1] - c.x[i], c.y[i + 1] - c.y[i], c.z[i + 1] - c.z[i]);
  return len / c.length;
}

function dragScenario(L: Level3D) {
  const g = new Game3D(L);
  idle(g, 600); // fully settled scene: neighbours are asleep before the drag
  // the longest cable with a loose end (it can actually travel), grabbed in the middle
  const free = (x: Cable) => g.ends[x.id].some((e) => !e.port);
  const c = [...g.cables].sort((a, b) => Number(free(b)) - Number(free(a)) || b.n - a.n)[0], idx = c.n >> 1;
  const before = snap(g);
  g.grabCable(c, idx);
  let follow = 0, maxStretch = 0, body = 0;
  const ci = g.cables.indexOf(c);
  // how far the rest of the dragged cable travels (it should be pulled along)
  const trackBody = () => {
    for (let i = 0; i < c.n; i++) {
      if (Math.abs(i - idx) < 3 || g.world.isPinned(c, i)) continue;
      body = Math.max(body, Math.hypot(c.x[i] - before[ci].x[i], c.y[i] - before[ci].y[i], c.z[i] - before[ci].z[i]));
    }
  };
  const start = { x: c.x[idx], y: c.y[idx], z: c.z[idx] };
  const frames = 90;
  for (let f = 0; f <= frames; f++) {
    const a = (f / frames) * Math.PI * 2, k = Math.min(1, f / 20);
    const tgt = { x: start.x + Math.sin(a) * 0.25 * k, y: Math.max(0.1, start.y + 0.15 * k + Math.cos(a) * 0.12 * k - 0.12 * k), z: start.z + 0.15 * k };
    g.holdOverride = tgt;
    g.update(DT);
    const gr = g.grab!;
    if (gr.over < 1e-6) follow = Math.max(follow, Math.hypot(gr.x - tgt.x, gr.y - tgt.y, gr.z - tgt.z));
    maxStretch = Math.max(maxStretch, stretch(c));
    trackBody();
  }
  // slow drag low along the floor, through the nearest node of a (sleeping) neighbour
  let nb = { x: 0, y: 0.05, z: 0.5 }, nd = Infinity;
  for (const o of g.cables) if (o !== c) for (let i = 2; i < o.n - 2; i++) {
    const d = Math.hypot(o.x[i] - c.x[idx], o.y[i] - c.y[idx], o.z[i] - c.z[idx]);
    if (d < nd && o.y[i] < 0.6) { nd = d; nb = { x: o.x[i], y: o.y[i], z: o.z[i] }; }
  }
  const from = { x: c.x[idx], y: c.y[idx], z: c.z[idx] };
  for (let f = 0; f < 120; f++) {
    const k = Math.min(1.3, f / 90);
    g.holdOverride = { x: from.x + (nb.x - from.x) * k, y: Math.max(0.01, from.y + (nb.y - from.y) * k), z: from.z + (nb.z - from.z) * k };
    g.update(DT);
    maxStretch = Math.max(maxStretch, stretch(c));
    trackBody();
  }
  let pushed = 0;
  g.cables.forEach((o, oi) => {
    if (o === c) return;
    for (let i = 0; i < o.n; i++) pushed = Math.max(pushed, Math.hypot(o.x[i] - before[oi].x[i], o.y[i] - before[oi].y[i], o.z[i] - before[oi].z[i]));
  });
  g.release();
  g.holdOverride = null;
  const s = idle(g);
  checkRest('drag', g, s);
  const ok = follow < 0.002 && maxStretch < MAX_STRETCH && body > 0.1 && pushed > 0.005;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} drag    follow err ${mm(follow)}  stretch ${((maxStretch - 1) * 100).toFixed(1)}%  body moved ${(body * 100).toFixed(1)} cm  neighbours pushed ${mm(pushed)}`);
  if (!ok) failures++;
}

function plugScenario(L: Level3D) {
  const g = new Game3D(L);
  // an end that is loose or in a wrong port, and a matching port its cable can reach
  let found: { e: typeof g.ends[number][number]; target: typeof g.ports[number] } | null = null;
  for (const e of g.ends.flat()) {
    if (found || (e.port && e.port.color === e.cable.color)) continue;
    const c = e.cable, other = g.ends[c.id][1 - e.which].port;
    const reachable = (p: typeof g.ports[number]) => {
      if (!other) return true;
      const a = g.anchor(p), b = g.anchor(other);
      return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < c.length * 0.9;
    };
    const target = g.ports.find((p) => p.color === c.color && (!p.end || p.end.cable.color !== p.color) && !(other && other.side === p.side) && reachable(p));
    if (target) found = { e, target };
  }
  if (!found) { fail('plug: no loose end with a reachable matching port'); return; }
  const { e, target } = found;
  g.grabPlug(e);
  const a = g.anchor(target, 0.02);
  const from = { x: g.grab!.x, y: g.grab!.y, z: g.grab!.z };
  for (let f = 0; f <= 60; f++) {
    const k = f / 60;
    g.holdOverride = { x: from.x + (a.x - from.x) * k, y: from.y + (a.y - from.y) * k, z: from.z + (a.z - from.z) * k };
    g.update(DT);
  }
  const aimed = g.hoverPort === target;
  g.release();
  g.holdOverride = null;
  for (let f = 0; f < 30; f++) g.update(DT);
  const seated = e.port === target;
  const ok = aimed && seated;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} plug    snap target ${aimed ? 'right port' : 'WRONG'}  seated ${seated}`);
  if (!ok) failures++;
}

function tiedScenario(L: Level3D) {
  const g = new Game3D(L);
  g.debugSolve();
  idle(g, 240);
  const solvedEv = g.evaluate();
  const colors = [...new Set(g.cables.map((c) => c.color))];
  for (const color of colors) {
    const cs = g.cables.filter((c) => c.color === color);
    if (cs.length < 2) continue;
    // tie at the middle of the group
    let x = 0, y = 0, z = 0;
    for (const c of cs) { const i = c.n >> 1; x += c.x[i]; y += c.y[i]; z += c.z[i]; }
    g.aim({ x: 0, y: 1.6, z: 1.2 }, { x: 0, y: 0, z: -1 });
    const ok = g.placeTie({ x: x / cs.length, y: y / cs.length, z: z / cs.length });
    if (!ok) fail(`tie: could not tie the ${color} cables`);
  }
  for (const b of g.world.bundles) g.tapTie(b); // snip the tails
  const s = idle(g);
  checkRest('tied', g, s);
  let spread = 0;
  for (const b of g.world.bundles) {
    for (const e of b.entries) for (const o of b.entries) {
      spread = Math.max(spread, Math.hypot(e.c.x[e.i] - o.c.x[o.i], e.c.y[e.i] - o.c.y[o.i], e.c.z[e.i] - o.c.z[o.i]));
    }
  }
  const ev = g.evaluate();
  const maxSpread = 0.016 * Math.max(...g.world.bundles.map((b) => b.entries.length));
  const ok = ev.bundled === ev.bundleGroups && spread < maxSpread && ev.stars === 3;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} tied    solved score ${solvedEv.score} (crossings ${solvedEv.crossings}, smooth ${solvedEv.smooth.toFixed(2)})  tied score ${ev.score} stars ${ev.stars}  bundles ${ev.bundled}/${ev.bundleGroups}  tie spread ${mm(spread)}`);
  if (!ok) failures++;
}

function solvedScenario(L: Level3D) {
  const g = new Game3D(L);
  g.debugSolve();
  const s = idle(g);
  checkRest('solved', g, s);
  const ev = g.evaluate();
  const ok = ev.connected === ev.total && ev.crossings === 0 && ev.smooth > 0.85;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} solved  connected ${ev.connected}/${ev.total}  crossings ${ev.crossings}  smooth ${ev.smooth.toFixed(2)}  score ${ev.score}`);
  if (!ok) failures++;
}

// ---------------------------------------------------------------- color blindness (as test:colors)
const VISIONS: Vision[] = ['normal', 'protan', 'deutan', 'tritan'];
const METHODS: Record<Vision, Method[]> = { normal: ['machado'], protan: ['machado', 'vienot'], deutan: ['machado', 'vienot'], tritan: ['machado', 'brettel'] };
function colorCheck(L: Level3D) {
  const cols = [...new Set(L.ports.map((p) => p.color))] as ColorKey[];
  let worst = { de: Infinity, dl: Infinity, cr: Infinity };
  for (let a = 0; a < cols.length; a++) for (let b = a + 1; b < cols.length; b++) for (const v of VISIONS) for (const m of METHODS[v]) {
    const la = simulateLinear(COLORS[cols[a]].base, v, m), lb = simulateLinear(COLORS[cols[b]].base, v, m);
    const A = linToLab(la), B = linToLab(lb);
    worst = { de: Math.min(worst.de, deltaE2000(A, B)), dl: Math.min(worst.dl, Math.abs(A[0] - B[0])), cr: Math.min(worst.cr, contrastRatio(luminance(la), luminance(lb))) };
  }
  const ok = cols.length < 2 || (worst.de >= 20 && worst.dl >= 12 && worst.cr >= 1.4);
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} colors  ${cols.join(', ')}  worst ΔE00 ${worst.de.toFixed(1)}  |ΔL*| ${worst.dl.toFixed(1)}  contrast ${worst.cr.toFixed(2)}`);
  if (!ok) failures++;
}

const t0 = Date.now();
for (const L of LEVELS3D) {
  console.log(`\n${L.id}. ${L.title}`);
  colorCheck(L);
  const g = new Game3D(L);
  if (g.connectedCount() === g.cables.length) fail('starts solved');
  checkRest('start', g, idle(g));
  solvedScenario(L);
  dragScenario(L);
  plugScenario(L);
  tiedScenario(L);
}
console.log(`\n${failures ? `${failures} FAILED` : 'all passed'} in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
process.exit(failures ? 1 : 0);
