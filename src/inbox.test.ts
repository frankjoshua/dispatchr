import { describe, expect, it } from 'vitest';
import type { Badge } from './badges';
import { inboxSections, sectionOf } from './inbox';
import { testAgent } from './test-fixtures';

const alarm: Badge = { source: 'herdr-pane', name: 'mr_failed', icon: '', text: '', show: 'both', color: null, urgency: 'alarm', ruled: true };
const snoozed = { source: 't3-thread', name: 'snoozed', text: 'until 2026-12-21T15:00:00Z' };

describe('sectionOf', () => {
  it('puts agents waiting on the viewer at the top', () => {
    expect(sectionOf(testAgent('a', { status: 'blocked' }), [])).toBe('waiting');
    expect(sectionOf(testAgent('a', { status: 'done' }), [])).toBe('waiting');
    expect(sectionOf(testAgent('a', { status: 'idle' }), [alarm])).toBe('waiting');
    expect(sectionOf(testAgent('a', { status: 'asleep' }), [alarm])).toBe('waiting');
  });

  it('keeps a working agent in Working even with an alarm badge', () => {
    expect(sectionOf(testAgent('a', { status: 'working' }), [alarm])).toBe('working');
  });

  it('snoozes rostr’s asleep agents and threads with a snoozed token, unless they wait on the viewer', () => {
    expect(sectionOf(testAgent('a', { status: 'asleep' }), [])).toBe('snoozed');
    expect(sectionOf(testAgent('a', { status: 'idle', tokens: [snoozed] }), [])).toBe('snoozed');
    expect(sectionOf(testAgent('a', { status: 'blocked', tokens: [snoozed] }), [])).toBe('waiting');
  });

  it('settles everything else, quiet or broken', () => {
    for (const status of ['idle', 'node_offline', 'exited', 'missing', 'disabled', 'unknown']) {
      expect(sectionOf(testAgent('a', { status }), [])).toBe('settled');
    }
  });
});

describe('inboxSections', () => {
  it('orders each section newest status change first, ties by name', () => {
    const at: Record<string, number> = { old: 1, new: 3, b: 2, a: 2 };
    const agents = ['old', 'new', 'b', 'a'].map((name) => testAgent(name, { status: 'done' }));
    const sections = inboxSections(agents, () => [], (a) => at[a.name]);
    expect(sections.waiting.map((a) => a.name)).toEqual(['new', 'a', 'b', 'old']);
    expect(sections.working).toEqual([]);
  });
});
