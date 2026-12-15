import type { Kind } from './format';
import type { Decor, District, Island, Rect, Slot, TeamBlock } from './world';
import type { Iso, Pt } from './shapes';
import * as farm from './farm';
import * as lab from './lab';
import * as cubicles from './cubicles';
import type { ThemeId } from './theme';
import { characterIdFor, type EffortTier } from './inference';

/** What map.ts lends a painter: the context, the clock and its isometric helpers. */
export interface Paint {
  ctx: CanvasRenderingContext2D;
  t(): number;
  iso: Iso;
  grad(y0: number, y1: number, a: string, b: string): CanvasGradient;
  poly(pts: Pt[], fill: string | CanvasGradient | CanvasPattern): void;
  box(gx: number, gy: number, w: number, d: number, z: number, h: number, top: string, left: string, right: string, rim?: string): void;
  /** A top-down texture laid on the ground, `tiles` tiles per texture, anchored at (x0, y0); null while it loads. */
  ground(name: string, x0: number, y0: number, tiles: number): CanvasPattern | null;
}

export interface UnitLook {
  shirt: Kind;
  /** Viewer-selected character identity, independent of the reported runtime. */
  cast: string;
  effort: EffortTier;
  working: boolean;
  /** Not running: grey, no tools in hand. */
  dead: boolean;
  blocked: boolean;
  /** On the road to or from the base: a stride and a sway instead of the work motion. */
  walking: boolean;
  sway: number;
  /** Mirrored (heading right on screen). */
  flip: boolean;
  seed: number;
}

export interface Painter {
  /** Every sprite the theme draws, loaded when the theme is picked. */
  sprites: string[];
  font: string;
  unitArt(kind: string, cast: string): string;
  /** Feet to the top of the unit's head, px at zoom 1: where the status icon sits and how tall a tap target is. */
  unitH: number;
  /** Maximum character width in world px, including extended arms, for pointer targets. */
  unitW: number;
  /** Reporting lines: colour, dash (none: solid) and how high over its place a line meets an agent (× place height). */
  link: { color: string; dash: number[]; lift: number };
  background(p: Paint, W: number, H: number, camX: number, camY: number): void;
  slab(p: Paint, r: Rect, state: string): void;
  bridge(p: Paint, a: Pt, b: Pt): void;
  field(p: Paint, d: District): void;
  team(p: Paint, t: TeamBlock, color: string): void;
  /** A computer's base, where working units carry their work; `blink` is its heartbeat. */
  core(p: Paint, i: Island, blink: number): void;
  /** h: Stack height in px. Sprites already include shade (0–1); apply it to the other surfaces. */
  place(p: Paint, s: Slot, h: number, status: string, alive: boolean, shade: number): void;
  /** What the place covers, `h` px tall, as outlines in world px (shapes.ts): taps land on what is drawn. */
  placeShape(iso: Iso, s: Slot, h: number): Pt[][];
  buzz(p: Paint, s: Slot, state: string | null): void;
  /** An agent's unit, feet at (x, y). */
  unit(p: Paint, x: number, y: number, o: UnitLook): void;
  /** What a working unit carries to the base, held at (x, y). */
  carry(p: Paint, s: Slot, x: number, y: number, flip: boolean): void;
  standIn(p: Paint, x: number, y: number, alpha: number): void;
  coin(p: Paint, x: number, y: number, r: number, alpha: number): void;
  decor(p: Paint, d: Decor): void;
  /** Over everything, in world space: weather, light, time of day. */
  sky(p: Paint, bounds: { x0: number; y0: number; x1: number; y1: number }, cores: Pt[], places: Pt[]): void;
}

const PAINTERS: Partial<Record<ThemeId, Painter>> = { farm: farm.painter, lab: lab.painter, cubicles: cubicles.painter };

export const painterFor = (id: ThemeId): Painter | null => PAINTERS[id] ?? null;

export function portraitArt(theme: ThemeId, cast: string, kind = cast): string {
  const id = characterIdFor(cast);
  return painterFor(theme)?.unitArt(kind, id) ?? `n_robot_${id}`;
}
