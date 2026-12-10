/**
 * Canvas textures. The color badges (color + symbol) and the status LEDs (shape + brightness,
 * never hue alone) are drawn by the same functions as the 2D game, so both versions read alike.
 */
import * as THREE from 'three';
import type { ColorKey } from '../../../src/palette';
import { drawBadge, drawStatusLed, type LedState } from '../../../src/symbols';

function canvasTex(w: number, h: number, draw: (ctx: CanvasRenderingContext2D) => void) {
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d')!;
  draw(ctx);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

const cache = new Map<string, THREE.Texture>();
const memo = (key: string, make: () => THREE.Texture) => {
  let t = cache.get(key);
  if (!t) { t = make(); cache.set(key, t); }
  return t;
};

/** Color disc + symbol (tags on ports and badges on plugs). */
export const badgeTex = (c: ColorKey) => memo(`badge-${c}`, () => canvasTex(128, 128, (ctx) => {
  // white outer ring so the badge pops on dark gear too
  ctx.beginPath(); ctx.arc(64, 64, 62, 0, Math.PI * 2); ctx.fillStyle = '#f4f6f9'; ctx.fill();
  drawBadge(ctx, c, 64, 64, 54);
}));

export type LedTex = LedState | 'badDim';
export const ledTex = (s: LedTex) => memo(`led-${s}`, () => canvasTex(64, 64, (ctx) => {
  drawStatusLed(ctx, 32, 32, 22, s === 'badDim' ? 'bad' : s, s !== 'badDim');
}));

/** Soft round glow (additive sprites). */
export const glowTex = () => memo('glow', () => canvasTex(64, 64, (ctx) => {
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.35, 'rgba(255,255,255,.45)'); g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, 64, 64);
}));

/** Highlight ring: white with a dark edge, readable on any background. */
export const ringTex = () => memo('ring', () => canvasTex(128, 128, (ctx) => {
  ctx.lineWidth = 14; ctx.strokeStyle = 'rgba(10,14,20,.75)';
  ctx.beginPath(); ctx.arc(64, 64, 50, 0, Math.PI * 2); ctx.stroke();
  ctx.lineWidth = 7; ctx.strokeStyle = '#ffffff';
  ctx.beginPath(); ctx.arc(64, 64, 50, 0, Math.PI * 2); ctx.stroke();
}));

/** Device label plate. */
export function labelTex(text: string, fg = '#e9eef5', bg = 'rgba(0,0,0,0)') {
  return memo(`label-${text}-${fg}-${bg}`, () => canvasTex(256, 64, (ctx) => {
    ctx.fillStyle = bg; ctx.fillRect(0, 0, 256, 64);
    ctx.fillStyle = fg; ctx.font = '800 34px system-ui, -apple-system, Segoe UI, Roboto, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(text, 128, 34);
  }));
}

/** Tiles for the floor. */
export const floorTex = () => memo('floor', () => {
  const t = canvasTex(256, 256, (ctx) => {
    ctx.fillStyle = '#5a6170'; ctx.fillRect(0, 0, 256, 256);
    ctx.fillStyle = '#525866'; ctx.fillRect(0, 0, 128, 128); ctx.fillRect(128, 128, 128, 128);
    ctx.strokeStyle = 'rgba(20,24,30,.55)'; ctx.lineWidth = 3;
    ctx.strokeRect(0, 0, 128, 128); ctx.strokeRect(128, 128, 128, 128); ctx.strokeRect(128, 0, 128, 128); ctx.strokeRect(0, 128, 128, 128);
  });
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(4, 3.2);
  return t;
});

/** Plywood backboard (network closets mount gear on painted plywood). */
export const plywoodTex = () => memo('ply', () => canvasTex(256, 256, (ctx) => {
  ctx.fillStyle = '#d9c39a'; ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 46; i++) {
    const y = (i * 5.7 + Math.sin(i) * 3) % 256;
    ctx.strokeStyle = `rgba(140,100,50,${0.08 + (i % 5) * 0.03})`; ctx.lineWidth = 1 + (i % 3);
    ctx.beginPath(); ctx.moveTo(0, y);
    for (let x = 0; x <= 256; x += 32) ctx.lineTo(x, y + Math.sin(x * 0.03 + i) * 4);
    ctx.stroke();
  }
}));

/** Front of a server / switch: vents and a few status lights. */
export function grilleTex(kind: string) {
  return memo(`grille-${kind}`, () => canvasTex(512, 128, (ctx) => {
    ctx.fillStyle = '#262b33'; ctx.fillRect(0, 0, 512, 128);
    ctx.fillStyle = '#1a1e24';
    for (let x = 140; x < 500; x += 12) for (let y = 18; y < 110; y += 12) ctx.fillRect(x, y, 7, 7);
    ctx.fillStyle = '#3a414c'; ctx.fillRect(10, 14, 110, 100);
    ctx.fillStyle = '#5dff95'; ctx.beginPath(); ctx.arc(30, 40, 6, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#9aa3b2'; ctx.font = '700 22px system-ui, sans-serif'; ctx.fillText(kind, 22, 90);
  }));
}
