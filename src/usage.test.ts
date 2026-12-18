import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StreamItem } from './store';
import { helpersOf, type UsageSource } from './usage';
import type { Agent, UsageFrame, UsagePage, UsageRow } from './types';
import { testAgent } from './test-fixtures';

const HOUR_MS = 3_600_000;
const row = (r: Partial<UsageRow>): UsageRow => ({ input: 0, output: 0, cache_read: 0, cache_write: 0, reasoning: 0, cost: 0, cost_complete: true, ...r });

describe('helpersOf', () => {
  it("lists each agent's named subagents and advisors, the busiest first by every kind of token", () => {
    const rows = [
      row({ agent_id: 'one', role: 'subagent', name: 'scout', input: 10, output: 20 }),
      row({ agent_id: 'one', role: 'advisor', name: 'critic', cache_read: 500 }),
      row({ agent_id: 'one', role: 'subagent', name: 'builder', reasoning: 40, cache_write: 60 }),
      row({ agent_id: 'two', role: 'advisor', name: 'critic', input: 1 }),
    ];
    expect(Object.fromEntries(helpersOf(rows))).toEqual({
      one: [{ role: 'advisor', name: 'critic' }, { role: 'subagent', name: 'builder' }, { role: 'subagent', name: 'scout' }],
      two: [{ role: 'advisor', name: 'critic' }],
    });
  });

  it('ignores the main session, helper rows and rows without a name or an agent, however busy', () => {
    const rows = [
      row({ agent_id: 'one', role: 'main', name: 'main', output: 9000 }),
      row({ agent_id: 'one', role: 'helper', name: 'titler', output: 8000 }),
      row({ agent_id: 'one', role: 'subagent', name: null, output: 7000 }),
      row({ agent_id: 'one', role: 'advisor', output: 6000 }),
      row({ role: 'subagent', name: 'stray', output: 5000 }),
      row({ agent_id: 'one', role: 'subagent', name: 'scout', output: 1 }),
    ];
    expect(Object.fromEntries(helpersOf(rows))).toEqual({ one: [{ role: 'subagent', name: 'scout' }] });
    expect(helpersOf(rows.slice(0, 5)).size).toBe(0);
  });
});

const spent = (session: string, hoursAgo: number, cost: number, agent_id = 'one') => row({
  agent_id, session, role: 'main', name: null, model: 'model', cost,
  hour: new Date((Math.floor(Date.now() / HOUR_MS) - hoursAgo) * HOUR_MS).toISOString(),
});

async function live(agents: Agent[], rows: UsageRow[]) {
  // Static imports would keep the previous test's store, stream listeners and usage totals after resetModules.
  const { store } = await import('./store');
  const { usage } = await import('./usage');
  const frame = Promise.withResolvers<UsageFrame>();
  const source: UsageSource = {
    usage: async (q) => ({
      from: q.from ?? '', to: q.to ?? '', by: q.by.split(','), next: null,
      rows: rows.filter((r) => !q.from || !r.hour || r.hour >= q.from),
    }),
  };
  usage.start(source);
  await store.start({
    nodes: async () => [], spaces: async () => [], agents: async () => structuredClone(agents),
    events: async () => ({ events: [], next: 0, prev: null }),
    async *stream(_since, onOpen): AsyncIterable<StreamItem> {
      onOpen();
      yield { kind: 'usage', frame: await frame.promise };
      await new Promise(() => {});
    },
  });
  await vi.advanceTimersByTimeAsync(0);
  return {
    usage, store, source,
    async send(cost: number) {
      frame.resolve({ node_id: 'node', agents: [{ ...row({ cost, output: 10 }), agent_id: 'one', space_id: 'work-space' }] });
      await vi.advanceTimersByTimeAsync(0);
    },
  };
}

describe('current session', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-19T12:30:00Z'));
    vi.stubGlobal('window', globalThis);
  });
  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('matches both id and current session, not the saved reference or newest usage, including hourly spend', async () => {
    const one = testAgent('one', { session_id: 'saved', current_session: 'bound' });
    const { usage } = await live([one], [
      spent('saved', 0, 20), spent('bound', 2, 3), spent('bound', 2, 40, 'other'),
      { ...spent('bound', 30 * 24, 5), role: 'advisor', name: 'critic', reasoning: 7, cost_complete: false },
    ]);
    usage.watch('one');
    await vi.advanceTimersByTimeAsync(0);
    const u = usage.agents.get('one')!;
    expect(u).toMatchObject({ session: 'bound', cost: 8, tokens: 7, complete: false });
    expect(u.roles.get('advisor')?.names.get('critic')?.cost).toBe(5);
    expect(u.models.get('model')?.cost).toBe(8);
    expect(usage.hours.slice(-3)).toEqual([3, 0, 0]);
  });

  it('uses a reader-located session before resume is recorded and a sleeping agent’s retained reference', async () => {
    const { usage } = await live([
      testAgent('one', { session_id: null, current_session: 'reader' }),
      testAgent('sleeping', { enabled: false, session_id: 'saved', current_session: 'saved' }),
    ], [spent('reader', 1, 3), spent('saved', 30 * 24, 5, 'sleeping'), spent('other', 1, 10, 'sleeping')]);
    expect(usage.agents.get('one')?.cost).toBe(3);
    expect(usage.agents.get('sleeping')?.cost).toBe(5);
    expect(usage.total().cost).toBe(8);
  });

  it.each(['missing', 'exited'])('attributes no spend to a %s agent, but keeps helper and recency evidence', async (status) => {
    const { usage, store, send } = await live([testAgent('one', { status, session_id: 'saved', current_session: null })],
      [{ ...spent('saved', 1, 5), role: 'subagent', name: 'scout' }]);
    expect(store.lastActive.get('one')).toBe(Date.parse('2026-10-19T12:00:00Z'));
    expect(usage.helpers.get('one')).toEqual([{ role: 'subagent', name: 'scout' }]);
    expect(usage.agents.has('one')).toBe(false);
    await send(9);
    expect(usage.agents.has('one')).toBe(false);
    expect(usage.rate()).toBe(0);
  });

  it('picks up a silent poll change and ignores old totals and hourly requests finishing later', async () => {
    const one = testAgent('one', { current_session: 'old' });
    const { usage, store, source } = await live([one], [spent('old', 0, 8), spent('new', 1, 4)]);
    const pending = Promise.withResolvers<UsagePage>();
    const answer = source.usage;
    source.usage = () => pending.promise;
    usage.watch('one');
    const earlier = usage.refresh();
    source.usage = answer;
    one.current_session = 'new';
    await store.refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(usage.agents.get('one')).toMatchObject({ session: 'new', cost: 4 });
    expect(usage.hours.slice(-2)).toEqual([4, 0]);
    pending.resolve({ from: '', to: '', by: [], rows: [spent('old', 0, 8)], next: null });
    await earlier;
    expect(usage.total().cost).toBe(4);
    expect(usage.hours.slice(-2)).toEqual([4, 0]);
  });

  it('clears live and hourly spend as soon as a binding disappears', async () => {
    const one = testAgent('one', { current_session: 'live' });
    const { usage, store, send } = await live([one], [spent('live', 0, 5)]);
    usage.watch('one');
    await vi.advanceTimersByTimeAsync(0);
    await send(2);
    expect(usage.total().cost).toBe(7);
    expect(usage.hours.at(-1)).toBe(7);
    expect(usage.rate()).toBe(2);
    one.current_session = null;
    await store.refresh();
    expect(usage.total().cost).toBe(0);
    expect(usage.hours).toEqual([]);
    expect(usage.rate()).toBe(0);
  });

  it.each(['agent,session,role,name,model', 'agent,session,hour'])('ignores a late %s reply after a newer refresh', async (by) => {
    const { usage, source } = await live([testAgent('one', { current_session: 's1' })], []);
    const slow = Promise.withResolvers<UsagePage>();
    let cost = 1;
    source.usage = async (q) => cost === 1 && q.by === by ? slow.promise
      : { from: q.from ?? '', to: q.to ?? '', by: q.by.split(','), next: null, rows: [spent('s1', 1, cost)] };
    usage.watch('one');
    const first = usage.refresh();
    await vi.advanceTimersByTimeAsync(0);
    cost = 9;
    await usage.refresh();
    slow.resolve({ from: '', to: '', by: [], next: null, rows: [spent('s1', 1, 1)] });
    await first;
    expect(usage.agents.get('one')?.cost).toBe(9);
    expect(usage.hours.at(-2)).toBe(9);
  });
});
