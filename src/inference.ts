import type { Agent } from './types';
import { glob, type Glob } from './badges';
import { isObj } from './data';
import { fnv1a } from './hash';

export const CHARACTERS = [
  { id: 'omp', label: 'Blue shirt', appearance: 'Blue shirt and folder' },
  { id: 'claude', label: 'Orange cardigan', appearance: 'Orange cardigan and glasses' },
  { id: 'codex', label: 'Green hoodie', appearance: 'Green hoodie and laptop' },
  { id: 'pi', label: 'Purple headset', appearance: 'Purple sweater and headset' },
  { id: 'fable', label: 'Burgundy waistcoat', appearance: 'Burgundy waistcoat, gold accents and silver hair' },
  { id: 'astra', label: 'Gold blazer', appearance: 'Gold blazer, dark turtleneck and star pin' },
  { id: 'neon', label: 'Teal jacket', appearance: 'Teal jacket, magenta trim and glasses' },
  { id: 'terra', label: 'Coral sweater', appearance: 'Coral sweater, white collar and clipboard' },
] as const;

export type CharacterId = (typeof CHARACTERS)[number]['id'];
const ids = new Set<string>(CHARACTERS.map((entry) => entry.id));
const isCharacter = (value: unknown): value is CharacterId => typeof value === 'string' && ids.has(value);

/** A finite sprite identity; unrecognized runtimes keep the baseline graphic. */
export function characterIdFor(value: string): CharacterId {
  return isCharacter(value) ? value : 'omp';
}

export const MAX_CHARACTER_RULES = 64;
export const MAX_PATTERN_LENGTH = 160;

export interface CharacterRule {
  pattern: string;
  character: CharacterId | 'runtime';
}

/** Invalid imports are rejected together, never partially applied. */
export function parseCharacterRules(value: unknown): CharacterRule[] | null {
  if (!Array.isArray(value) || value.length > MAX_CHARACTER_RULES) return null;
  const rules: CharacterRule[] = [];
  for (const entry of value) {
    if (!isObj(entry)) return null;
    const { pattern, character } = entry;
    if (typeof pattern !== 'string' || pattern.length > MAX_PATTERN_LENGTH || !pattern.trim()) return null;
    if (character !== 'runtime' && !isCharacter(character)) return null;
    rules.push({ pattern: pattern.trim().toLowerCase(), character });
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
// Provider-qualified ids keep their raw spelling in the card.
const WORD = (w: string) => new RegExp(`(?:^|[-_.])${w}(?:$|[-_.])`);
const ASTRA = WORD('astra');
const FABLE = WORD('fable');
const OPUS = /^claude-(?:opus(?:$|[-_.])|\d+(?:[.-]\d+)*-opus(?:$|[-_.]))/;
const SONNET = /^claude-(?:sonnet(?:$|[-_.])|\d+(?:[.-]\d+)*-sonnet(?:$|[-_.]))/;
const SOL = WORD('sol');
const COMPACT = /(?:^|[-_.])(?:terra|haiku|flash|mini|nano|lite|tiny|fast|spark)(?:$|[-_.])/;
const NEON = /(?:^|[-_.])neon(?:$|[-_.])|^gemini(?:$|[-_.])/;
const GPT = /^(?:gpt|codex|o[134])(?:$|[-_.])/;

// Capability-tier hints for brand-new models that don't match a preset above.
const FLAGSHIP_HINT = /(?:^|[-_.])(?:ultra|frontier|flagship|heavy|max|pro|reasoning|think|r[123])(?:$|[-_.])/;
const COMPACT_HINT = /(?:^|[-_.])(?:small|micro|instant|air|speed|turbo|[1-9]b)(?:$|[-_.])/;
const FLAGSHIP_CAST: readonly CharacterId[] = ['astra', 'fable'];

function preset(label: string, kind: CharacterId, pattern: RegExp) {
  const { appearance } = CHARACTERS.find((entry) => entry.id === kind)!;
  return { label, kind, appearance, patterns: [pattern] } as const;
}

export const MODEL_PRESETS = [
  preset('Astra', 'astra', ASTRA),
  preset('Fable', 'fable', FABLE),
  preset('Opus', 'claude', OPUS),
  preset('Sonnet', 'pi', SONNET),
  preset('Sol', 'omp', SOL),
  preset('Terra / Fast', 'terra', COMPACT),
  preset('Neon / Gemini', 'neon', NEON),
  preset('GPT / Codex', 'codex', GPT),
] as const;

/**
 * Strips version numbers and date stamps from a model basename so future versions of the same family
 * (`gpt-7.0-nova` → `gpt-7.1-nova`) keep the same automatic character.
 */
export function modelFamily(id: string): string {
  const normalized = id.trim().toLowerCase();
  const named = normalized.split(/[-_./]+/).filter((t) => t && !/^(?:v?\d+|latest|preview|exp|beta|alpha)$/.test(t));
  return named.join('-') || normalized;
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

