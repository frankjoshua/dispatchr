import { describe, expect, it, vi } from 'vitest';
import { facets } from './filter';
import type { Agent } from './types';

/** A test agent: only the fields the rule reads (an unchecked cast; the rest of Agent is unused). */
const agent = (space_slug: string, tags: string[], provider?: string): Agent => ({
  space_slug, tags,
  inference: provider ? { model: { id: 'm', provider, source: 'omp-response', reported_at: null }, effort: null } : null,
}) as unknown as Agent;
const none = { spaces: new Set<string>(), tags: new Set<string>(), services: new Set<string>() };

it('keeps saved Antigravity and T3 provider filters normalized and drops blank entries', async () => {
  vi.resetModules();
  vi.stubGlobal('localStorage', {
    getItem: () => JSON.stringify({
      spaces: ['   '],
      tags: [''],
      services: ['antigravity_work', 'google', 'codex_work', 'claudeAgent_lab', '   '],
    }),
  });
  try {
    const { filter, passes } = await import('./filter');
    expect([...filter.spaces]).toEqual([]);
    expect([...filter.tags]).toEqual([]);
    expect([...filter.services]).toEqual(['google', 'openai', 'anthropic']);
    expect(passes(agent('work', [], 'antigravity_work'))).toBe(true);
    expect(passes(agent('work', [], 'codex_work'))).toBe(true);
    expect(passes(agent('work', [], 'claudeAgent_lab'))).toBe(true);
    expect(passes(agent('work', [], 'openrouter'))).toBe(false);
  } finally {
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

describe('facets', () => {
  const agents = [
    agent('work', ['ui', 'api'], 'openai-codex'),
    agent('work', ['ui'], 'anthropic'),
    agent('home', [], 'google-ai-ultra'),
  ];

  it('counts agents per space, per tag and per service', () => {
    const { spaces, tags, services } = facets(agents, none);
    expect([...spaces]).toEqual([['work', 2], ['home', 1]]);
    expect([...tags]).toEqual([['ui', 2], ['api', 1]]);
    expect([...services]).toEqual([['openai', 1], ['anthropic', 1], ['google', 1]]);
  });

  it('keeps a chosen space, tag or service that no agent carries, at zero, without touching the counted ones', () => {
    const { spaces, tags, services } = facets(agents, {
      spaces: new Set(['gone', 'work']),
      tags: new Set(['old']),
      services: new Set(['openrouter', 'openai']),
    });
    expect(spaces.get('gone')).toBe(0);
    expect(spaces.get('work')).toBe(2);
    expect(tags.get('old')).toBe(0);
    expect(tags.get('ui')).toBe(2);
    expect(services.get('openrouter')).toBe(0);
    expect(services.get('openai')).toBe(1);
  });
});

