import type { Agent } from './types';
import { glob, type Glob } from './badges';

export type CharacterId = 'omp' | 'claude' | 'codex' | 'pi' | 'fable' | 'astra' | 'neon' | 'terra';

export const CHARACTERS = [
  { id: 'omp', label: 'Blue shirt', appearance: 'Blue shirt and folder' },
  { id: 'claude', label: 'Orange cardigan', appearance: 'Orange cardigan and glasses' },
  { id: 'codex', label: 'Green hoodie', appearance: 'Green hoodie and laptop' },
  { id: 'pi', label: 'Purple headset', appearance: 'Purple sweater and headset' },
  { id: 'fable', label: 'Burgundy waistcoat', appearance: 'Burgundy waistcoat, gold accents and silver hair' },
  { id: 'astra', label: 'Gold blazer', appearance: 'Gold blazer, dark turtleneck and star pin' },
  { id: 'neon', label: 'Teal jacket', appearance: 'Teal jacket, magenta trim and glasses' },
  { id: 'terra', label: 'Coral sweater', appearance: 'Coral sweater, white collar and clipboard' },
] as const satisfies readonly { id: CharacterId; label: string; appearance: string }[];

/** A finite sprite identity; unrecognized runtimes keep the baseline graphic. */
export function characterIdFor(value: string): CharacterId {
  switch (value) {
    case 'omp': case 'claude': case 'codex': case 'pi': case 'fable': case 'astra': case 'neon': case 'terra': return value;
    default: return 'omp';
  }
}

export interface CharacterRule {
  pattern: string;
  character: CharacterId | 'runtime';
}

/** Invalid imports are rejected together, never partially applied. */
export function parseCharacterRules(value: unknown): CharacterRule[] | null {
  if (!Array.isArray(value) || value.length > 64) return null;
  const rules: CharacterRule[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const { pattern, character } = entry as Record<string, unknown>;
    if (typeof pattern !== 'string' || pattern.length > 160 || !pattern.trim()) return null;
    if (typeof character !== 'string' || (character !== 'runtime' && !CHARACTERS.some((item) => item.id === character))) return null;
    rules.push({ pattern: pattern.trim().toLowerCase(), character: character as CharacterRule['character'] });
  }
  return rules;
}

interface CompiledCharacterRule { model: Glob; fullId: boolean; character: CharacterRule['character'] }
const compiledRules = new WeakMap<readonly CharacterRule[], CompiledCharacterRule[]>();
const NO_RULES: readonly CharacterRule[] = [];

function compileRules(rules: readonly CharacterRule[]): CompiledCharacterRule[] {
  let compiled = compiledRules.get(rules);
  if (!compiled) {
    compiled = rules.map((rule) => {
      const pattern = rule.pattern.trim().toLowerCase();
      return { model: glob(pattern), fullId: pattern.includes('/'), character: rule.character };
    });
    compiledRules.set(rules, compiled);
  }
  return compiled;
}

export type EffortTier = 0 | 1 | 2 | 3;

export const EFFORT_TIERS = [
  { tier: 0, label: 'Medium or lower / auto', selectors: ['medium', 'low', 'minimal', 'none', 'off', 'no effort', 'auto'] },
  { tier: 1, label: 'High', selectors: ['high'] },
  { tier: 2, label: 'Extra high', selectors: ['extra high', 'extra_high', 'extra-high', 'xhigh'] },
  { tier: 3, label: 'Max', selectors: ['max'] },
] as const;

/** A visual tier only: unknown and automatic selectors are not observations of low effort. */
export function effortTier(inference: Agent['inference']): EffortTier {
  const effort = inference?.effort;
  const selected = (effort?.configured ?? effort?.level)?.trim().toLowerCase().replace(/\s+/g, ' ');
  for (const entry of EFFORT_TIERS) for (const selector of entry.selectors) {
    if (selector === selected) return entry.tier;
  }
  return 0;
}

// Version-proof model-family matchers (matched against the final slash component, case-insensitively).
// Provider-qualified ids keep their raw spelling in the card. Suffix delimiters (`:free`, `@20241022`, `[1m]`) end a token.
const END = '(?:$|[-_.:@\\[])';
const WORD = (w: string) => new RegExp(`(?:^|[-_.])${w}${END}`);
const ASTRA = WORD('astra');
const FABLE = WORD('fable');
const OPUS = new RegExp(`^claude-(?:opus${END}|\\d+(?:[.-]\\d+)*-opus${END})`);
const SONNET = new RegExp(`^claude-(?:sonnet${END}|\\d+(?:[.-]\\d+)*-sonnet${END})`);
const SOL = WORD('sol');
const COMPACT = /(?:^|[-_.])(?:terra|haiku|flash|mini|nano|lite|tiny|fast|spark)(?:$|[-_.:@\[])/;
const NEON = /(?:^|[-_.])neon(?:$|[-_.:@\[])|^gemini(?:$|[-_.:@\[])/;
const GPT = /^(?:gpt|codex|o[134])(?:$|[-_.:@\[])/;

// Capability-tier hints for brand-new models that don't match a preset above.
const FLAGSHIP_HINT = /(?:^|[-_.])(?:ultra|frontier|flagship|heavy|max|pro|reasoning|think|r[123])(?:$|[-_.:@\[])/;
const COMPACT_HINT = /(?:^|[-_.])(?:small|micro|instant|air|speed|turbo|[1-9]b)(?:$|[-_.:@\[])/;
const FLAGSHIP_CAST: readonly CharacterId[] = ['astra', 'fable'];

export const MODEL_PRESETS = [
  { label: 'Astra', kind: 'astra', appearance: 'Gold blazer, dark turtleneck and star pin', patterns: [ASTRA] },
  { label: 'Fable', kind: 'fable', appearance: 'Burgundy waistcoat, gold accents and silver hair', patterns: [FABLE] },
  { label: 'Opus', kind: 'claude', appearance: 'Orange cardigan and glasses', patterns: [OPUS] },
  { label: 'Sonnet', kind: 'pi', appearance: 'Purple sweater and headset', patterns: [SONNET] },
  { label: 'Sol', kind: 'omp', appearance: 'Blue shirt and folder', patterns: [SOL] },
  { label: 'Terra / Fast', kind: 'terra', appearance: 'Coral sweater, white collar and clipboard', patterns: [COMPACT] },
  { label: 'Neon / Gemini', kind: 'neon', appearance: 'Teal jacket, magenta trim and glasses', patterns: [NEON] },
  { label: 'GPT / Codex', kind: 'codex', appearance: 'Green hoodie and laptop', patterns: [GPT] },
] as const;

/**
 * Strips version numbers and date stamps from a model basename so future versions of the same family
 * (`gpt-7.0-nova` → `gpt-7.1-nova`) keep the same automatic character.
 */
export function modelFamily(id: string): string {
  const base = id.trim().toLowerCase().replace(/[:@\[].*$/, '');
  const tokens = base.split(/[-_./]+/).filter(Boolean);
  const named = tokens.filter((t) => !/^(?:v?\d+(?:\.\d+)*|\d{6,8}|latest|preview|exp|beta|alpha)$/.test(t));
  return named.join('-') || id.trim().toLowerCase();
}

function fnv1a(s: string): number {
  let h = 2166136261;
  for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}

/** Deterministic character for an unrecognized reported model so new models never collapse into a blank default. */
function autoCast(id: string): CharacterId {
  const family = modelFamily(id);
  const h = fnv1a(family);
  if (FLAGSHIP_HINT.test(id)) return FLAGSHIP_CAST[h % FLAGSHIP_CAST.length];
  if (COMPACT_HINT.test(id)) return 'terra';
  return CHARACTERS[h % CHARACTERS.length].id;
}

/** Viewer rules take precedence over model presets; unrecognized reported models get a stable automatic character. */
export function castFor(agent: Pick<Agent, 'kind' | 'inference'>, rules: readonly CharacterRule[] = NO_RULES): string {
  const raw = agent.inference?.model?.id;
  if (!raw?.trim()) return agent.kind;
  const fullId = raw.trim().toLowerCase();
  const id = fullId.slice(fullId.lastIndexOf('/') + 1);
  if (!id) return agent.kind;
  for (const entry of compileRules(rules)) {
    if (entry.model.test(entry.fullId ? fullId : id)) return entry.character === 'runtime' ? agent.kind : entry.character;
  }
  for (const entry of MODEL_PRESETS) for (const pattern of entry.patterns) {
    if (pattern.test(id)) return entry.kind;
  }
  return autoCast(id);
}

