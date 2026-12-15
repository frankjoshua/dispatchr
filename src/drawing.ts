import type { Paint } from './painters';
import type { Pt } from './shapes';

export const SLAB = 40; // island thickness in world px

/** Stable variation across frames, independent of drawing order. */
export function hash(a: number, b: number, c: number): number {
  const x = Math.sin(a * 127.1 + b * 311.7 + c * 74.7) * 43758.5453;
  return x - Math.floor(x);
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
