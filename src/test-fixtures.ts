import { afterEach, beforeEach, vi } from 'vitest';
import type { Agent, Inference } from './types';

export function testAgent(id: string, overrides: Partial<Agent> = {}): Agent {
  return {
    id, name: id, space_id: 'work-space', space_slug: 'work', node_id: 'work-node', node_name: 'workstation',
    kind: 'omp', profile: 'omp', cwd: '/work/project', workspace_label: null,
    session_id: null, current_session: null, status_since: '2026-10-19T12:00:00Z',
    resume: true, relaunch_on_exit: false, enabled: true, tags: [], notes: '',
    principal_id: `principal-${id}`, created_at: '2026-10-19T12:00:00Z', retired_at: null, status: 'idle',
    node_state: 'online', channels: [], links: {}, reports_to: null, ...overrides,
  };
}

export const observed = (id: string | null, provider: string | null = null): Inference => ({
  model: { id, provider, source: 'omp-response', reported_at: null }, effort: null,
});

/** Reloaded modules share storage within a test, not across tests. */
export function useBrowserStorage() {
  const values = new Map<string, string>();
  const storage = {
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => { values.set(key, value); }),
  };
  beforeEach(() => {
    vi.resetModules();
    values.clear();
    storage.getItem.mockReset();
    storage.setItem.mockReset();
    vi.stubGlobal('localStorage', storage);
  });
  afterEach(() => { vi.unstubAllGlobals(); });
  return { values, storage };
}
