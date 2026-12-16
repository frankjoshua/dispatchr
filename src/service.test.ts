import { describe, expect, it } from 'vitest';
import { KNOWN_SERVICES, serviceById, serviceOf } from './service';
import type { Inference } from './types';

const model = (id: string | null, provider: string | null = null): { inference: Inference } => ({
  inference: { model: { id, provider, source: 'omp-response', reported_at: null }, effort: null },
});

describe('serviceOf', () => {
  it.each([
    ['gpt-6.3-astra', 'openai-codex', 'openai'],
    ['gpt-6.2-astra', 'codex', 'openai'],
    ['gpt-6.2-sol', 'openai', 'openai'],
    ['claude-opus-5-5', 'anthropic', 'anthropic'],
    ['claude-fable-5-2', 'claudeAgent', 'anthropic'],
    ['gemini-4-neon', 'google-ai-ultra', 'google'],
    ['gemini-3-flash', 'google-gemini-cli', 'google'],
    ['openai/gpt-5', 'openrouter', 'openrouter'],
  ])('maps %s (%s) to %s', (id, provider, want) => {
    expect(serviceOf(model(id, provider))?.id).toBe(want);
  });

  it.each(['antigravity', 'antigravity_work', 'Antigravity-lab'])('marks T3 Gemini via %s as Google', (provider) => {
    const thread = { inference: { model: { id: 'gemini-4-neon', provider, source: 't3-thread', reported_at: null }, effort: null } };
    expect(serviceOf(thread)).toMatchObject({ id: 'google', glyph: 'G' });
  });

  it.each([
    ['claude-opus-5-5', 'claudeAgent_work', 'anthropic'],
    ['claude-fable-5-2', 'claudeAgent-lab', 'anthropic'],
    ['claude-sonnet-5-5', 'claude-code_personal', 'anthropic'],
    ['claude-opus-5-5', 'anthropic_work', 'anthropic'],
    ['gpt-6.3-astra', 'codex_work', 'openai'],
    ['gpt-6.2-sol', 'codex-personal', 'openai'],
    ['gpt-6.2-sol', 'openai_work', 'openai'],
    ['gemini-4-neon', 'google_work', 'google'],
    ['gemini-4-neon', 'google-vertex-us', 'vertex'],
    ['claude-opus-5-5', 'vertex_prod', 'vertex'],
    ['anthropic/claude-opus-5-5', 'openrouter_team', 'openrouter'],
    ['anthropic/claude-opus-5-5', 'amazon-bedrock-work', 'bedrock'],
    ['gpt-5', 'ollama_lab', 'ollama'],
  ])('normalizes named provider instances (%s via %s → %s)', (id, provider, want) => {
    expect(serviceOf(model(id, provider))?.id).toBe(want);
  });

  it('keeps unrelated providers separate from known services even when they serve familiar models', () => {
    expect(serviceOf(model('gemini-4-neon', 'antigravitylab'))?.id).toBe('antigravitylab');
    expect(serviceOf(model('org/gemini-4-neon', 'antigravitylab'))?.id).toBe('antigravitylab');
    expect(serviceOf(model('openai-community/gpt2', 'custom-gateway'))?.id).toBe('custom-gateway');
    expect(serviceOf(model('google-research/model', 'custom-gateway'))?.id).toBe('custom-gateway');
    expect(serviceOf(model('gpt-6.3-astra', 'codexlab'))?.id).toBe('codexlab');
    expect(serviceOf(model('claude-opus-5-5', 'claudeagentlab'))?.id).toBe('claudeagentlab');
    expect(serviceOf(model('google/gemini-4-neon', 'openrouter'))?.id).toBe('openrouter');
    expect(serviceOf(model('claude-opus-5-5', 'claudeAgent'))?.glyph).toBe('A');
  });

  it('recognizes a known service in a provider-qualified model id behind a custom gateway', () => {
    expect(serviceOf(model('openai-codex/gpt-6.2-sol', 'custom-gateway'))).toBe(KNOWN_SERVICES.openai);
    expect(serviceOf(model('gateway/anthropic/claude-opus-5-5', 'custom-proxy'))).toBe(KNOWN_SERVICES.anthropic);
  });

  it('infers clear vendor prefixes when provider is null, without guessing for unknown names', () => {
    expect(serviceOf(model('claude-fable-5-1', null))?.id).toBe('anthropic');
    expect(serviceOf(model('gpt-6.3-astra', null))?.id).toBe('openai');
    expect(serviceOf(model('gemini-4-neon', null))?.id).toBe('google');
    expect(serviceOf(model('o4-mini', null))?.id).toBe('openai');
    expect(serviceOf(model('o3:free', null))?.id).toBe('openai');
    expect(serviceOf(model('custom-local-model', null))).toBeNull();
  });

  it('keeps an unknown reported provider honestly with a deterministic look', () => {
    const a = serviceOf(model('mistral-large', 'mistral'));
    const b = serviceById('mistral');
    expect(a).toEqual(b);
    expect(a?.label).toBe('Mistral');
    expect(a?.glyph).toBe('M');
  });

  it('returns null when no model was reported', () => {
    expect(serviceOf({ inference: null })).toBeNull();
    expect(serviceOf({ inference: undefined })).toBeNull();
    expect(serviceOf(model(null, null))).toBeNull();
  });
});
