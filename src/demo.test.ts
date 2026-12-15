import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDemoSource } from './demo';
import type { StreamItem } from './store';

async function nextTick(stream: AsyncIterator<StreamItem>) {
  const pending = stream.next();
  await vi.advanceTimersByTimeAsync(4_000);
  const item = (await pending).value as StreamItem;
  if (item.kind !== 'event') throw new Error('Expected a status event');
  const frames = [await stream.next()];
  if (item.event.data.new === 'working') frames.push(await stream.next());
  return { event: item.event, frames: frames.map((frame) => frame.value as StreamItem) };
}

beforeEach(() => { vi.useFakeTimers().setSystemTime(new Date('2026-06-01T12:30:00Z')); });
afterEach(() => { vi.useRealTimers(); });

describe('demo source', () => {
  it('starts with the README org and the run history that explains its snapshot', async () => {
    const demo = createDemoSource();
    const [nodes, spaces, agents, history] = await Promise.all([demo.nodes(), demo.spaces(), demo.agents(), demo.events()]);
    expect(nodes.map((n) => [n.name, n.agent_count])).toEqual([['workstation', 12], ['studio', 8]]);
    expect(spaces.map((s) => s.name)).toEqual(['Product', 'Research', 'Personal']);
    const darkMode = agents.find((a) => a.name.startsWith('feat-dark-mode'))!;
    expect(darkMode.reports_to).toMatchObject({ agent_id: agents.find((a) => a.name === 'juniper')?.id });
    for (const agent of agents) {
      const transitions = history.events.filter((e) => e.agent_id === agent.id && e.type === 'status_changed');
      expect(transitions.at(-1)?.data.new).toBe('working');
      expect(transitions[0].data.new).toBe(agent.status);
      expect(transitions[0].at).toBe(agent.status_since);
      expect(agent.links).toEqual({});
    }
    expect(history.events.map((e) => e.at)).toEqual(history.events.map((e) => e.at).sort().reverse());
    expect(await demo.events(1)).toEqual({ events: [], next: 0, prev: null });
  });

  it('streams work, completion and blocking, updates snapshots, and replays only unseen events', async () => {
    const demo = createDemoSource();
    const { next } = await demo.events();
    const open = vi.fn();
    const stream = demo.stream(next, open)[Symbol.asyncIterator]();
    const seen = [];
    for (let i = 1; i <= 8; i++) {
      const { event } = await nextTick(stream);
      expect(event.seq).toBe(next + i);
      const current = (await demo.agents()).find((a) => a.id === event.agent_id);
      expect(current?.status).toBe(event.data.new);
      expect(current?.status_since).toBe(event.at);
      seen.push([current?.name, event.data.old, event.data.new]);
    }
    await stream.return?.(undefined);
    expect(open).toHaveBeenCalledOnce();
    expect(seen).toContainEqual(['rook', 'blocked', 'working']);
    expect(seen).toContainEqual(['rook', 'working', 'done']);
    expect(seen).toContainEqual(['rook', 'working', 'blocked']);
    const since = next + 7;
    const { events } = await demo.events();
    const reopened = demo.stream(since, () => {})[Symbol.asyncIterator]();
    expect(events.filter((e) => e.seq > since)).toHaveLength(1);
    expect((await reopened.next()).value).toEqual({ kind: 'event', event: events[0] });
    expect((await nextTick(reopened)).event.seq).toBe(events[0].seq + 1);
    await reopened.return?.(undefined);
  });

  it('aggregates live deltas across an hour boundary without double counting or mixing agents', async () => {
    vi.setSystemTime(new Date('2026-06-01T12:59:58Z'));
    const demo = createDemoSource();
    const q = { agent: 'atlas', by: 'session,hour' };
    const before = await demo.usage(q);
    const stream = demo.stream((await demo.events()).next, () => {})[Symbol.asyncIterator]();
    const { frames } = await nextTick(stream);
    await stream.return?.(undefined);
    const atlas = (await demo.agents()).find((a) => a.name === 'atlas')!;
    const delta = frames.flatMap((item) => item.kind === 'usage' ? item.frame.agents : []).find((d) => d.agent_id === atlas.id)!;
    expect(delta.cost).toBeGreaterThan(0);
    const after = await demo.usage(q);
    expect(after?.rows).toEqual([before?.rows[0], expect.objectContaining({
      hour: '2026-06-01T13:00:00.000Z', session: atlas.session_id, cost: delta.cost, input: delta.input,
    })]);
    const totals = await demo.usage({ agent: atlas.id, by: 'session,role' });
    const oldHour = await demo.usage({ ...q, to: '2026-06-01T13:00:00Z' });
    expect(oldHour?.rows).toEqual(before?.rows);
    expect(totals?.rows.reduce((sum, row) => sum + row.cost, 0)).toBeCloseTo(before!.rows[0].cost + delta.cost);
  });

  it('keeps a bounded replay after hours of running', async () => {
    const demo = createDemoSource();
    const initial = (await demo.events()).next;
    const stream = demo.stream(initial, () => {})[Symbol.asyncIterator]();
    for (let i = 0; i < 305; i++) await nextTick(stream);
    vi.setSystemTime(new Date('2026-06-03T12:30:00Z'));
    await nextTick(stream);
    await stream.return?.(undefined);
    const page = await demo.events();
    expect(page.next).toBe(initial + 306);
    expect(page.events).toHaveLength(300);
    expect(page.events.at(-1)?.seq).toBe(page.next - page.events.length + 1);
    const usage = await demo.usage({ agent: 'atlas', by: 'hour' });
    expect(usage?.rows.map((row) => row.hour)).toEqual(['2026-06-03T12:00:00.000Z']);
  });
});
