import type { Paint } from './painters';
import type { Iso, Pt } from './shapes';
import type { Decor, Rect } from './world';
import { sprite, stand } from './sprites';

type Context = CanvasRenderingContext2D;

export const SLAB = 40; // island thickness in world px

/** Stable variation across frames, independent of drawing order. */
export function hash(a: number, b: number, c: number): number {
  const x = Math.sin(a * 127.1 + b * 311.7 + c * 74.7) * 43758.5453;
  return x - Math.floor(x);
}

export function dot(ctx: Context, x: number, y: number, r: number, fill?: string) {
  if (fill) ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

export function oval(ctx: Context, x: number, y: number, rx: number, ry: number, fill?: string, angle = 0) {
  if (fill) ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, angle, 0, Math.PI * 2);
  ctx.fill();
}

export function glow(ctx: Context, x: number, y: number, radius: number, center: string, edge: string) {
  const g = ctx.createRadialGradient(x, y, 0, x, y, radius);
  g.addColorStop(0, center);
  g.addColorStop(1, edge);
  ctx.fillStyle = g;
}

/** Clockwise from the back corner. Inset in tiles, height in world px. */
export function corners(iso: Iso, r: Rect, z = 0, inset = 0) {
  const x0 = r.x0 + inset, x1 = r.x1 - inset, y0 = r.y0 + inset, y1 = r.y1 - inset;
  return [iso(x0, y0, z), iso(x1, y0, z), iso(x1, y1, z), iso(x0, y1, z)];
}

export function outline(ctx: Context, points: Pt[], color: string, width: number) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
  ctx.closePath();
  ctx.stroke();
}

export const down = (q: Pt, dy: number): Pt => ({ x: q.x, y: q.y + dy });

/** Vertical face along a projected edge. Offsets in px below the edge (negative above). */
export function panel(p: Paint, a: Pt, b: Pt, from: number, to: number, fill: string | CanvasGradient) {
  p.poly([from ? down(a, from) : a, from ? down(b, from) : b, down(b, to), down(a, to)], fill);
}

export function tileJoints({ ctx, iso }: Paint, r: Rect, step: number, color: string, width: number) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  for (let x = Math.ceil(r.x0 / step) * step; x < r.x1; x += step) {
    const a = iso(x, r.y0), b = iso(x, r.y1);
    ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
  }
  for (let y = Math.ceil(r.y0 / step) * step; y < r.y1; y += step) {
    const a = iso(r.x0, y), b = iso(r.x1, y);
    ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
  }
  ctx.stroke();
}

export function post(ctx: Context, base: Pt, height: number, color: string, width: number) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(base.x, base.y); ctx.lineTo(base.x, base.y - height);
  ctx.stroke();
}

interface Sign {
  post: string;
  width: number;
  board: string;
  stripe: number;
  bottom: number;
  top: number;
  double?: boolean;
}

/** The space sign sits under the name; the smaller team sign has a shorter post. */
export function spaceSign({ ctx, iso, poly }: Paint, r: Rect, style: Sign, color: string) {
  const x = r.x0 + 0.35, y = r.y0 + 0.35, end = x + 2.6;
  post(ctx, iso(x + 0.2, y), 12, style.post, style.width);
  const { bottom, top, stripe } = style;
  const a = iso(x, y, bottom), b = iso(end, y, bottom), c = iso(end, y, top), d = iso(x, y, top);
  poly([a, b, c, d], style.board);
  poly([a, b, iso(end, y, bottom + stripe), iso(x, y, bottom + stripe)], color);
  if (style.double) poly([iso(x, y, top - stripe), iso(end, y, top - stripe), c, d], color);
}

export function teamSign({ ctx, iso, poly }: Paint, r: Rect, pole: string, width: number, board: string, color: string, stripe = 2) {
  const x = r.x0 + 0.3, y = r.y0 + 0.3, end = x + 1.8;
  post(ctx, iso(x + 0.15, y), 9, pole, width);
  const a = iso(x, y, 9), b = iso(end, y, 9);
  poly([a, b, iso(end, y, 16), iso(x, y, 16)], board);
  poly([a, b, iso(end, y, 9 + stripe), iso(x, y, 9 + stripe)], color);
}

export function shadow(ctx: Context, q: Pt, rx: number, color: string) {
  oval(ctx, q.x, q.y, rx, rx / 2.2, color);
}

export function prop({ ctx, iso }: Paint, d: Decor, color: string, name: string, h: number, rx: number, flip = false) {
  const q = iso(d.x, d.y);
  shadow(ctx, q, rx, color);
  const img = sprite(name);
  if (img) stand(ctx, img, q.x, q.y + 2, h, { flip });
}

export function localHour() {
  const now = new Date();
  return now.getHours() + now.getMinutes() / 60;
}

function ramp(h: number, start: number, end: number) {
  return Math.min(1, Math.max(0, (h - start) / (end - start)));
}

/** Night intensity 0–1, fading out at dawn and in at dusk (local hours). */
export function nightAt(h: number, dawn: number, day: number, dusk: number, dark: number) {
  return h < 12 ? 1 - ramp(h, dawn, day) : ramp(h, dusk, dark);
}

export function tint(ctx: Context, color: string) {
  ctx.fillStyle = color;
  ctx.fillRect(-1e5, -1e5, 2e5, 2e5);
}

/** Project a walkway 0.8 tiles wide. Its theme draws the rails along the two long edges. */
export function drawDeck({ ctx, iso, poly }: Paint, a: Pt, b: Pt, fill: string, spacing = 0, seam = '') {
  const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
  const px = (-dy / len) * 0.4, py = (dx / len) * 0.4;
  const deck = [iso(a.x + px, a.y + py), iso(b.x + px, b.y + py), iso(b.x - px, b.y - py), iso(a.x - px, a.y - py)];
  poly(deck, fill);
  if (spacing) {
    const steps = Math.max(2, Math.round(len / spacing));
    ctx.strokeStyle = seam;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let k = 1; k < steps; k++) {
      const t = k / steps, l = iso(a.x + dx * t + px, a.y + dy * t + py), r = iso(a.x + dx * t - px, a.y + dy * t - py);
      ctx.moveTo(l.x, l.y); ctx.lineTo(r.x, r.y);
    }
    ctx.stroke();
  }
  return { deck, len };
}

export function rails(ctx: Context, deck: Pt[], height: number, color: string, width: number, posts = 0) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  for (let i = 0; i < 2; i++) {
    const s = deck[i ? 3 : 0], e = deck[i ? 2 : 1];
    ctx.moveTo(s.x, s.y - height); ctx.lineTo(e.x, e.y - height);
    if (!posts) continue;
    for (let k = 0; k <= posts; k++) {
      const x = s.x + ((e.x - s.x) * k) / posts, y = s.y + ((e.y - s.y) * k) / posts;
      ctx.moveTo(x, y); ctx.lineTo(x, y - height);
    }
  }
  ctx.stroke();
}
