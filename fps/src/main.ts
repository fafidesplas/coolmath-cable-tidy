import './style.css';
import * as sfx from '../../src/audio';
import { COLORS, type ColorKey } from '../../src/palette';
import { badgeSvg } from '../../src/symbols';
import { Controls } from './controls';
import { Game3D, type Evaluation, type GameEvent, type Tool } from './sim/game3d';
import { LEVELS3D } from './sim/levels3d';
import { View } from './view/view';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>('cv');
const overlay = $('overlay');
const crossEl = $('cross');
const promptEl = $('prompt');
const btnPower = $<HTMLButtonElement>('btn-power');
const btnSound = $<HTMLButtonElement>('btn-sound');
const touch = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
if (touch) document.body.classList.add('touch');
const BASE = import.meta.env.BASE_URL;

const SOUND_ON = '<svg viewBox="0 0 24 24"><path d="M4 10v4h4l5 4V6L8 10H4z"/><path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11"/></svg>';
const SOUND_OFF = '<svg viewBox="0 0 24 24"><path d="M4 10v4h4l5 4V6L8 10H4z"/><path d="M17 10l4 4M21 10l-4 4"/></svg>';
const STAR = (on: boolean) => `<svg class="${on ? '' : 'off'}" viewBox="0 0 24 24"><path d="M12 2.5l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17.3l-5.9 3.3 1.3-6.6-4.9-4.6 6.6-.8z"/></svg>`;
const starsHtml = (n: number, cls = '') => `<span class="stars ${cls}">${[0, 1, 2].map((i) => STAR(i < n)).join('')}</span>`;
const VERB = touch ? 'Tap' : 'Click';

const view = new View(canvas, touch);
let game: Game3D | null = null;
let levelIdx = 0;
let playing = false;
let beforeShot = '';
let resultsShown = false;
let combo = 0;
let pulsesPlayed = 0;
let lastEval: Evaluation | null = null;
let evalTimer = 0;
let toastTimer = 0, hintTimer = 0;

const saved: Record<string, number> = (() => {
  try { return JSON.parse(localStorage.getItem('cablecalm.fps.stars') || '{}') ?? {}; } catch { return {}; }
})();
const saveStars = () => localStorage.setItem('cablecalm.fps.stars', JSON.stringify(saved));

const controls = new Controls({
  canvas,
  stick: $('stick'), knob: $('knob'),
  onAction: () => action(),
  onWheel: (d) => game?.nudgeHold(d),
  onLockChange: (locked) => {
    if (!locked && playing && !touch && !overlay.classList.contains('show')) pause();
  },
});

// ---------------------------------------------------------------- ui helpers
function toast(text: string) {
  const t = $('toast');
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => t.classList.remove('show'), 2400);
}
function hint(text: string, ms = 6000) {
  const h = $('hint');
  h.textContent = text;
  h.classList.add('show');
  clearTimeout(hintTimer);
  hintTimer = window.setTimeout(() => h.classList.remove('show'), ms);
}
function showOverlay(html: string) {
  overlay.innerHTML = html;
  overlay.classList.add('show');
  setPlaying(false);
}
function hideOverlay() {
  overlay.classList.remove('show');
  overlay.innerHTML = '';
}
function setPlaying(p: boolean) {
  playing = p;
  controls.active = p;
  document.body.classList.toggle('playing', p);
  crossEl.classList.toggle('hidden', !p);
}
function updateSound() { btnSound.innerHTML = sfx.isMuted() ? SOUND_OFF : SOUND_ON; }
updateSound();

function legendHtml(colors: ColorKey[], size = 18) {
  const counts = new Map<ColorKey, number>();
  for (const c of colors) counts.set(c, (counts.get(c) ?? 0) + 1);
  return [...counts].map(([c, n]) => `<span class="chip">${badgeSvg(c, size)}<span>${COLORS[c].name}</span><small>x${n / 2}</small></span>`).join('');
}

function setTool(t: Tool) {
  if (!game) return;
  if (game.grab && t !== 'hand') game.release();
  game.tool = t;
  document.querySelectorAll<HTMLButtonElement>('#toolbar [data-t]').forEach((b) => b.classList.toggle('active', b.dataset.t === t));
  if (t === 'tie') hint(`Aim where 2+ cables of the same color run close and ${VERB.toLowerCase()}. ${VERB} a tie to snip its tail.`, 4500);
}

function updateHud() {
  if (!game) return;
  const n = game.connectedCount(), t = game.cables.length;
  const conn = $('conn');
  conn.querySelector('span')!.textContent = `${n}/${t}`;
  conn.classList.toggle('ok', n === t);
  const tieBtn = document.querySelector<HTMLButtonElement>('#toolbar [data-t="tie"]')!;
  tieBtn.querySelector('.n')!.textContent = String(game.tiesLeft);
  tieBtn.classList.toggle('empty', game.tiesLeft <= 0);
  btnPower.disabled = !game.allGood || game.power >= 0;
}

function updateMeter() {
  if (!game) return;
  lastEval = game.evaluate();
  $('meter-fill').style.width = `${lastEval.score}%`;
}

/** What a click would do right now: cross-hair shape + short prompt. */
function updatePrompt() {
  if (!game || !playing) return;
  let cls = '', text = '';
  const g = game.grab, h = game.hover;
  if (g) {
    // what is in the hand: symbol + name (the glove covers the plug itself)
    const held = `${badgeSvg(g.cable.color, 18)}<span>${COLORS[g.cable.color].name}</span>`;
    if (g.end && game.hoverPort) {
      cls = 'port';
      text = game.hoverPort.color === g.cable.color ? `${held} ${VERB}: plug in` : `${held} ${VERB}: plug in (wrong color)`;
    } else { cls = 'hold'; text = g.end ? `${held} Aim at a matching port` : `${VERB}: let go`; }
  } else if (game.tool === 'tie') {
    cls = 'tie';
    if (h?.kind === 'tie') text = h.bundle.tail ? `${VERB}: snip tail` : `${VERB}: remove tie`;
    else if (h?.kind === 'cable') text = `${VERB}: zip tie`;
  } else if (h?.kind === 'plug') { cls = 'grab'; text = h.end.port ? `${VERB}: unplug` : `${VERB}: grab plug`; }
  else if (h?.kind === 'cable') { cls = 'grab'; text = `${VERB}: grab cable`; }
  crossEl.className = cls;
  if (promptEl.innerHTML !== text) promptEl.innerHTML = text;
  promptEl.classList.toggle('show', !!text);
}

// ---------------------------------------------------------------- actions
function action() {
  if (!game || !playing) return;
  sfx.unlockAudio();
  game.press();
  updateHud();
}

function onEvent(e: GameEvent) {
  switch (e.type) {
    case 'snap': {
      if (e.cableDone) combo++; else if (!e.colorMatch) combo = 0;
      sfx.sfxSnap(e.colorMatch, e.cableDone, combo - 1);
      sfx.buzz(e.cableDone ? [18, 40, 30] : e.colorMatch ? 18 : [60]);
      view.spark(e.port, e.cableDone);
      if (!e.colorMatch) toast('Wrong color: its LED shows a cross.');
      break;
    }
    case 'unplug': sfx.sfxUnplug(); sfx.buzz(12); break;
    case 'grab': sfx.sfxGrab(); sfx.buzz(8); break;
    case 'eject': sfx.sfxPop(); break;
    case 'magnet': sfx.sfxMagnet(); break;
    case 'strain': sfx.sfxStrain(); break;
    case 'tie': sfx.sfxZip(); sfx.buzz([10, 20, 10, 20, 10]); break;
    case 'trim': sfx.sfxTrim(); sfx.buzz(15); break;
    case 'snip': sfx.sfxSnip(); break;
    case 'allgood':
      sfx.sfxAllGood(); sfx.buzz([30, 50, 30, 50, 80]);
      hint(`All connected! Zip same-color cables, then Power on${touch ? '' : ' (F)'}.`, 5000);
      break;
    case 'power': sfx.sfxLever(); sfx.buzz([40, 60, 40]); break;
    case 'toast': toast(e.text); sfx.sfxError(); break;
    default: break;
  }
  updateHud();
}

// ---------------------------------------------------------------- screens
function titleScreen() {
  const items = LEVELS3D.map((l, i) => `
    <button class="lvl" data-i="${i}">
      <div class="num">${l.id}</div>
      <div class="info"><div class="t">${l.title}</div><div class="s">${l.tier} · client: ${l.client}</div></div>
      ${starsHtml(saved[l.key] ?? 0)}
    </button>`).join('');
  showOverlay(`
    <div class="card">
      <a class="to2d" href="${BASE}">Back to 2D version</a>
      <div class="logo"><span>Cable</span> <span>Calm</span><small>FPS</small></div>
      <p class="sub" style="margin-top:8px">First-person prototype. Step into the closet, grab the plugs, click them in, zip the bundles.</p>
      <div class="levels">${items}</div>
      ${controlsHtml()}
      <p class="sub" style="margin-top:10px;font-size:12px">Colorblind-friendly: every color has its own symbol ${(Object.keys(COLORS) as ColorKey[]).map((k) => badgeSvg(k, 16)).join(' ')} and LEDs differ by shape.</p>
    </div>`);
  overlay.querySelectorAll<HTMLButtonElement>('.lvl').forEach((b) => {
    b.onclick = () => { sfx.unlockAudio(); sfx.sfxUi(); brief(Number(b.dataset.i)); };
  });
}

function controlsHtml() {
  return touch
    ? `<div class="controls"><b>Look</b><span>drag on the right side</span><b>Move</b><span>joystick on the left side</span><b>Grab / plug in</b><span>tap</span><b>Zip tie</b><span>tie button, then tap the cables</span></div>`
    : `<div class="controls"><b>Look</b><span>mouse</span><b>Move</b><span>W A S D</span><b>Grab / plug in / let go</b><span>click</span><b>Hand nearer / further</b><span>mouse wheel</span><b>Hand / Zip tie</b><span>1 / 2</span><b>Power on</b><span>F</span><b>Pause</b><span>Esc</span></div>`;
}

function loadLevel(i: number) {
  levelIdx = i;
  const L = LEVELS3D[i];
  game = new Game3D(L);
  game.coarse = touch;
  game.onEvent = onEvent;
  view.setLevel(game);
  controls.setView(L.start.eye, L.start.look);
  view.camera.position.set(L.start.eye.x, L.start.eye.y, L.start.eye.z);
  view.sync(game, 0);
  beforeShot = view.photo(L);
  resultsShown = false; combo = 0; pulsesPlayed = 0;
  $('lvl-name').textContent = `${L.id}. ${L.title}`;
  $('legend').innerHTML = legendHtml(L.ports.map((p) => p.color), 16);
  setTool('hand');
  updateHud(); updateMeter();
}

function brief(i: number) {
  loadLevel(i);
  const L = LEVELS3D[i];
  showOverlay(`
    <div class="card">
      <span class="sub">Job ${L.id} · ${L.tier}</span>
      <h2 style="margin-top:4px">${L.title}</h2>
      <div class="bubble"><div class="who">${L.client}</div>${L.message}</div>
      <div class="legend">${legendHtml(L.ports.map((p) => p.color), 20)}</div>
      <p style="margin-top:10px;font-size:14px">${L.tip}</p>
      ${controlsHtml()}
      <div class="row"><button class="btn alt" id="b-back">Job board</button><button class="btn green" id="b-start">Start job</button></div>
    </div>`);
  $('b-back').onclick = () => { sfx.sfxUi(); titleScreen(); };
  $('b-start').onclick = () => { sfx.unlockAudio(); sfx.sfxUi(); start(); };
}

function start() {
  hideOverlay();
  setPlaying(true);
  if (!touch) controls.lock();
  hint(touch ? 'Drag to look. Tap a plug to grab it.' : 'Look at a plug and click to grab it.', 5000);
}

function pause() {
  if (!game) return;
  if (game.grab) game.release();
  showOverlay(`
    <div class="card" style="text-align:center">
      <a class="to2d" href="${BASE}">2D version</a>
      <h2>Paused</h2>
      <p class="sub">${LEVELS3D[levelIdx].title}</p>
      ${controlsHtml()}
      <div class="row"><button class="btn alt" id="p-board">Job board</button><button class="btn alt" id="p-restart">Restart</button><button class="btn green" id="p-resume">Resume</button></div>
    </div>`);
  $('p-resume').onclick = () => { sfx.sfxUi(); start(); };
  $('p-restart').onclick = () => { sfx.sfxUi(); loadLevel(levelIdx); start(); };
  $('p-board').onclick = () => { sfx.sfxUi(); titleScreen(); };
}

function powerOn() {
  if (!game || !playing || !game.allGood) return;
  game.powerOn();
  setTool('hand');
  updateHud();
}

function results() {
  if (!game) return;
  resultsShown = true;
  controls.unlock();
  const L = game.level;
  const after = view.photo(L);
  const ev = game.evaluate();
  saved[L.key] = Math.max(saved[L.key] ?? 0, ev.stars);
  saveStars();
  for (let i = 0; i < ev.stars; i++) setTimeout(() => sfx.sfxStar(i), 300 + i * 260);
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  const fin = ev.tasks.filter((t) => t.id === 'trim' || t.id === 'floor').map((t) => `${t.label} ${t.done}/${t.total}`).join(', ');
  const rows: [string, number, string][] = [
    ['Plugged', ev.connected / ev.total, `${ev.connected}/${ev.total}`],
    ['No crossings', ev.crossScore, ev.crossings ? `${ev.crossings} left` : 'none'],
    ['Smooth runs', ev.smooth, pct(ev.smooth)],
    ['Color bundles', ev.bundleScore, `${ev.bundled}/${ev.bundleGroups}`],
    ['Finishing', ev.finish, fin],
  ];
  const next = levelIdx + 1 < LEVELS3D.length;
  showOverlay(`
    <div class="card">
      <h2 style="text-align:center">Job done!</h2>
      ${starsHtml(ev.stars, 'big-stars')}
      <div class="score">${ev.score}<small>/100 tidy</small></div>
      <div class="metrics">${rows.map(([k, v, s]) => `<span>${k}</span><div class="bar"><i style="width:${Math.round(v * 100)}%"></i></div><span>${s}</span>`).join('')}</div>
      <div class="cmp" id="cmp">
        <img src="${after}" alt="After"/>
        <img class="before" src="${beforeShot}" alt="Before" style="clip-path: inset(0 50% 0 0)"/>
        <span class="tag" style="left:8px">BEFORE</span><span class="tag" style="right:8px">AFTER</span>
        <div class="line" style="left:50%"></div>
        <input type="range" min="0" max="100" value="50" aria-label="Before / after"/>
      </div>
      <div class="row">
        <button class="btn alt" id="r-board">Job board</button>
        <button class="btn alt" id="r-retry">Retry</button>
        ${next ? '<button class="btn green" id="r-next">Next job</button>' : ''}
      </div>
    </div>`);
  const cmp = $('cmp'), range = cmp.querySelector('input')!;
  range.oninput = () => {
    const p = Number(range.value);
    (cmp.querySelector('.before') as HTMLElement).style.clipPath = `inset(0 ${100 - p}% 0 0)`;
    (cmp.querySelector('.line') as HTMLElement).style.left = `${p}%`;
  };
  $('r-board').onclick = () => { sfx.sfxUi(); titleScreen(); };
  $('r-retry').onclick = () => { sfx.sfxUi(); brief(levelIdx); };
  if (next) $('r-next').onclick = () => { sfx.sfxUi(); brief(levelIdx + 1); };
}

// ---------------------------------------------------------------- buttons & keys
document.querySelectorAll<HTMLButtonElement>('#toolbar [data-t]').forEach((b) => {
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!game || !playing) return;
    sfx.unlockAudio(); sfx.sfxUi();
    const t = b.dataset.t as Tool;
    setTool(game.tool === t ? 'hand' : t);
  });
});
btnPower.addEventListener('click', (e) => { e.stopPropagation(); sfx.unlockAudio(); powerOn(); });
btnSound.addEventListener('click', () => { sfx.unlockAudio(); sfx.setMuted(!sfx.isMuted()); updateSound(); });
$('btn-menu').addEventListener('click', () => { sfx.unlockAudio(); if (playing) { controls.unlock(); pause(); } else if (!game || resultsShown) titleScreen(); });
window.addEventListener('keydown', (e) => {
  if (!game || !playing) return;
  if (e.code === 'Digit1') setTool('hand');
  else if (e.code === 'Digit2' || e.code === 'KeyT') setTool(game.tool === 'tie' ? 'hand' : 'tie');
  else if (e.code === 'KeyF' || e.code === 'Enter') powerOn();
  else if (e.code === 'KeyE' || e.code === 'Space') { e.preventDefault(); action(); }
  else if (e.code === 'KeyM') { sfx.setMuted(!sfx.isMuted()); updateSound(); }
});

function resize() {
  view.resize(window.innerWidth, window.innerHeight);
}
window.addEventListener('resize', resize);
resize();

// ---------------------------------------------------------------- loop (fixed 60 Hz physics)
const STEP = 1 / 60;
let acc = 0, last = performance.now();
function frame(now: number) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  controls.update(dt);
  const eye = controls.eye(), dir = controls.dir();
  view.camera.position.set(eye.x, eye.y, eye.z);
  view.camera.rotation.set(controls.pitch, controls.yaw, 0, 'YXZ');
  view.bob = controls.bob;
  if (game) {
    if (playing || game.power >= 0) {
      game.aim(eye, dir);
      acc += dt;
      let n = 0;
      while (acc >= STEP && n < 4) { game.update(STEP); acc -= STEP; n++; }
      if (n === 4) acc = 0;
    }
    if (game.power >= 0) {
      while (pulsesPlayed < game.cables.length && game.power > 0.25 + pulsesPlayed * 0.12) sfx.sfxPulse(pulsesPlayed++);
      if (game.power > 2.1 && !resultsShown) results();
    }
    view.sync(game, dt);
    view.tickFx(dt);
    if ((evalTimer -= dt) <= 0) { evalTimer = 0.25; updateMeter(); }
    updatePrompt();
  }
  view.render();
  requestAnimationFrame(frame);
}

// a live job behind the title card
loadLevel(0);
titleScreen();
requestAnimationFrame(frame);

// test hook (automated browser checks)
(window as unknown as { __fps: unknown }).__fps = {
  get game() { return game; },
  get eval() { return lastEval; },
  brief, start, results, action, controls,
  solve: () => { game?.debugSolve(); updateHud(); },
  /** turn the view towards a world point */
  lookAt: (x: number, y: number, z: number) => { const e = controls.eye(); controls.setView({ x: e.x, y: controls.eyeY, z: e.z }, { x, y, z }); },
};
