// Which AI service (provider) an agent's reported model runs on, derived solely from rostr's
// reported `inference.model` (provider, or a provider-qualified model id, or a clear model prefix
// when provider was not reported). Never guessed from the agent's runtime kind alone.

import { fnv1a } from './hash';
import type { Agent } from './types';

export interface ServiceLook {
  id: string;
  label: string;
  /** One-letter marker shown on name plates and roster rows. */
  glyph: string;
  /** Signature accent colour (legible on both dark and light themes). */
  color: string;
}

export const KNOWN_SERVICES: Record<string, ServiceLook> = {
  anthropic: { id: 'anthropic', label: 'Anthropic', glyph: 'A', color: '#e07a3c' },
  openai: { id: 'openai', label: 'OpenAI', glyph: 'O', color: '#1fb67a' },
  google: { id: 'google', label: 'Google', glyph: 'G', color: '#4c8bf5' },
  openrouter: { id: 'openrouter', label: 'OpenRouter', glyph: 'R', color: '#9d6bff' },
  xai: { id: 'xai', label: 'xAI', glyph: 'X', color: '#8b9cb5' },
  deepseek: { id: 'deepseek', label: 'DeepSeek', glyph: 'D', color: '#2ea8d9' },
  bedrock: { id: 'bedrock', label: 'Bedrock', glyph: 'B', color: '#d99b26' },
  vertex: { id: 'vertex', label: 'Vertex', glyph: 'V', color: '#3b82f6' },
  ollama: { id: 'ollama', label: 'Ollama', glyph: 'L', color: '#7cb342' },
};

const ALIASES: Record<string, string> = {
  claudeagent: 'anthropic',
  'claude-code': 'anthropic',
  claude: 'anthropic',
  codex: 'openai',
  gemini: 'google',
  'x-ai': 'xai',
  'amazon-bedrock': 'bedrock',
  'google-vertex': 'vertex',
};

const EXTRA_COLORS = ['#c084fc', '#f472b6', '#2dd4bf', '#fb923c', '#38bdf8', '#a3e635'];

function canonical(raw: string): string | null {
  const clean = raw.trim().toLowerCase();
  if (Object.hasOwn(KNOWN_SERVICES, clean)) return clean;
  if (Object.hasOwn(ALIASES, clean)) return ALIASES[clean];
  // T3 reports the provider instance, which can include a profile suffix.
  if (clean.startsWith('google-') || /^antigravity(?:$|[_-])/.test(clean)) return 'google';
  if (clean.startsWith('openai-')) return 'openai';
  if (clean.startsWith('anthropic-')) return 'anthropic';
  return null;
}

/** A service look for any canonical or custom service id (used by filters for 0-count remembered choices too). */
export function serviceById(id: string): ServiceLook {
  const key = id.trim().toLowerCase();
  const mapped = canonical(key);
  if (mapped) return KNOWN_SERVICES[mapped];
  const label = key.replace(/[-_]+/g, ' ').replace(/\b[a-z]/g, (c) => c.toUpperCase());
  const glyph = (key.match(/[a-z0-9]/i)?.[0] ?? '?').toUpperCase();
  return { id: key, label: label || id, glyph, color: EXTRA_COLORS[fnv1a(key) % EXTRA_COLORS.length] };
}

function fromModelPrefix(rawModel: string): string | null {
  const full = rawModel.trim().toLowerCase();
  if (!full) return null;
  // Provider-qualified model ids (e.g. `openai-codex/gpt-6.2-sol`, `gateway/anthropic/claude-opus-5-5`).
  const slash = full.lastIndexOf('/');
  if (slash > 0) {
    const segs = full.slice(0, slash).split('/');
    for (let i = segs.length - 1; i >= 0; i--) {
      const hit = canonical(segs[i]);
      if (hit) return hit;
    }
  }
  const base = slash >= 0 ? full.slice(slash + 1) : full;
  if (base.startsWith('claude-')) return 'anthropic';
  if (base.startsWith('gpt-') || base.startsWith('codex-') || /^o[134](?:$|[-.])/.test(base)) return 'openai';
  if (base.startsWith('gemini-')) return 'google';
  if (base.startsWith('deepseek-')) return 'deepseek';
  if (base.startsWith('grok-')) return 'xai';
  return null;
}

/** The service an agent's reported model runs on; null when neither provider nor model was reported. */
export function serviceOf(agent: Pick<Agent, 'inference'>): ServiceLook | null {
  const model = agent.inference?.model;
  if (!model) return null;
  const provider = model.provider?.trim() ?? '';
  const known = canonical(provider);
  if (known) return KNOWN_SERVICES[known];
  // A qualified id can identify a service behind a custom gateway. A bare model name cannot override it.
  if (model.id && (!provider || model.id.includes('/'))) {
    const inferred = fromModelPrefix(model.id);
    if (inferred) return KNOWN_SERVICES[inferred];
  }
  return provider ? serviceById(provider) : null;
}
