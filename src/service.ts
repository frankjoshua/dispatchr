// Which AI service (provider) an agent's reported model runs on, derived solely from rostr's
// reported `inference.model` (provider, or a provider-qualified model id, or a clear model prefix
// when provider was not reported). Never guessed from the agent's runtime kind alone.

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
  anthropic: 'anthropic',
  claudeagent: 'anthropic',
  'claude-code': 'anthropic',
  claude: 'anthropic',
  openai: 'openai',
  'openai-codex': 'openai',
  codex: 'openai',
  google: 'google',
  antigravity: 'google',
  'google-ai': 'google',
  'google-ai-ultra': 'google',
  'google-ai-studio': 'google',
  'google-gemini-cli': 'google',
  gemini: 'google',
  openrouter: 'openrouter',
  xai: 'xai',
  'x-ai': 'xai',
  deepseek: 'deepseek',
  bedrock: 'bedrock',
  'amazon-bedrock': 'bedrock',
  vertex: 'vertex',
  'google-vertex': 'vertex',
  ollama: 'ollama',
};

const EXTRA_COLORS = ['#c084fc', '#f472b6', '#2dd4bf', '#fb923c', '#38bdf8', '#a3e635'];

function hashColor(id: string): string {
  let h = 2166136261;
  for (const ch of id) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return EXTRA_COLORS[(h >>> 0) % EXTRA_COLORS.length];
}

function canonical(raw: string): string | null {
  const clean = raw.trim().toLowerCase();
  if (!clean) return null;
  if (Object.hasOwn(ALIASES, clean)) return ALIASES[clean];
  // T3 reports the provider instance, which can include a profile suffix.
  // Match the longest alias first: google-vertex-us is Vertex, not Google.
  for (let i = clean.length - 1; i > 0; i--) {
    if (clean[i] !== '-' && clean[i] !== '_') continue;
    const prefix = clean.slice(0, i);
    if (Object.hasOwn(ALIASES, prefix)) return ALIASES[prefix];
  }
  return null;
}

/** A service look for any canonical or custom service id (used by filters for 0-count remembered choices too). */
export function serviceById(id: string): ServiceLook {
  const key = id.trim().toLowerCase();
  if (Object.hasOwn(KNOWN_SERVICES, key)) return KNOWN_SERVICES[key];
  const mapped = canonical(key);
  if (mapped && Object.hasOwn(KNOWN_SERVICES, mapped)) return KNOWN_SERVICES[mapped];
  const label = key.replace(/[-_]+/g, ' ').replace(/\b[a-z]/g, (c) => c.toUpperCase());
  const glyph = (key.match(/[a-z0-9]/i)?.[0] ?? '?').toUpperCase();
  return { id: key, label: label || id, glyph, color: hashColor(key) };
}

/** A known service named in a slash-qualified model id (e.g. `openai-codex/gpt-6.2-sol`, `gateway/anthropic/claude-opus-5-5`). */
function fromQualifiedSegment(full: string): string | null {
  const slash = full.lastIndexOf('/');
  if (slash <= 0) return null;
  const segs = full.slice(0, slash).split('/');
  for (let i = segs.length - 1; i >= 0; i--) {
    // A model namespace can be an organization (e.g. openai-community), not a T3 profile.
    if (Object.hasOwn(ALIASES, segs[i])) return ALIASES[segs[i]];
  }
  return null;
}

function fromModelPrefix(rawModel: string): string | null {
  const full = rawModel.trim().toLowerCase();
  if (!full) return null;
  const qualified = fromQualifiedSegment(full);
  if (qualified) return qualified;
  const slash = full.lastIndexOf('/');
  const base = slash >= 0 ? full.slice(slash + 1) : full;
  if (base.startsWith('claude-')) return 'anthropic';
  if (base.startsWith('gpt-') || base.startsWith('codex-') || /^o[134](?:$|[-.:@\[])/.test(base)) return 'openai';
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
  if (provider) {
    const known = canonical(provider);
    if (known) return KNOWN_SERVICES[known];
    // Gateway or custom provider (e.g. `custom-gateway` running `openai-codex/gpt-6.2-sol`): check only explicit provider segments.
    if (model.id) {
      const qualified = fromQualifiedSegment(model.id.trim().toLowerCase());
      if (qualified) return KNOWN_SERVICES[qualified];
    }
    return serviceById(provider);
  }
  if (model.id) {
    const inferred = fromModelPrefix(model.id);
    if (inferred) return KNOWN_SERVICES[inferred];
  }
  return null;
}
