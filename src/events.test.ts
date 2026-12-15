import { assert, expect, expectTypeOf, it, vi } from 'vitest';
import { isChannelEvent, parseEvent } from './events';

const envelope = { seq: 12, at: '2026-10-19T12:00:00Z', actor_id: null, space_id: 'work', node_id: null, agent_id: 'worker' };
const removed = { ...envelope, agent_id: null, type: 'schedule_removed', data: { schedule_id: 'daily', name: 'Daily check' } };

it('narrows a historical status change without requiring modern instance fields', () => {
  const event = parseEvent({ ...envelope, seq: 0, type: 'status_changed', data: { pane_id: 'p1', new: 'working', extra: 2 } });
  assert(event?.type === 'status_changed');
  const status: string | undefined = event.data.new;
  expect(status).toBe('working');
  expectTypeOf(event.data.extra).toBeUnknown();
  expect(event.data).toEqual({ pane_id: 'p1', new: 'working', extra: 2 });
});

it('distinguishes a redacted channel transition from an unknown channel event', () => {
  const event = parseEvent({ ...envelope, type: 'channel_attached', data: { channel_id: 'c', type: 'buzz', to: 'attached' } });
  assert(event && isChannelEvent(event));
  expectTypeOf(event.data.label).toEqualTypeOf<string | null | undefined>();
  assert(event.type === 'channel_attached');
  expectTypeOf(event.data.to).toEqualTypeOf<'attached' | undefined>();
  expect(event.data.to).toBe('attached');
  expect(event.data.reason).toBeUndefined();
  for (const type of ['channel_future', 'constructor', '__proto__']) {
    const future = parseEvent({ ...envelope, type, data: event.data });
    assert(future?.type === 'unknown');
    expect(future.wireType).toBe(type);
    expect(future.data).toEqual(event.data);
    expect(isChannelEvent(future)).toBe(false);
  }
});

it('ignores malformed fields individually, keeping valid siblings and explicit clears', () => {
  const data = { channel_id: 'c', label: null, to: 'attached', reason: ['bad'] };
  expect(parseEvent({ ...envelope, type: 'channel_failed', data })?.data).toEqual({ channel_id: 'c', label: null });
  expect(data.to).toBe('attached');
  expect(parseEvent({ ...envelope, type: 'status_changed', data: { old: 'idle', new: { toString: 0 } } })?.data).toEqual({ old: 'idle' });
  expect(parseEvent({ ...envelope, type: 'launched', data: {} })?.type).toBe('launched');
});

it('rejects malformed log envelopes rather than advancing an unsafe stream cursor', () => {
  for (const bad of [null, {}, { ...removed, seq: -1 }, { ...removed, seq: 1.5 }, { ...removed, seq: 2 ** 53 },
    { ...removed, type: 1 }, { ...removed, agent_id: {} }, { ...removed, data: null }, { ...removed, data: [] }]) {
    expect(parseEvent(bad)).toBeNull();
  }
});

it('shows the escaped wire name, never interpreting an unknown payload as a channel or agent snapshot', async () => {
  vi.stubGlobal('document', { body: { dataset: {}, classList: { toggle() {} } } });
  try {
    // The active theme styles document.body at module load.
    const { describe } = await import('./format');
    const event = parseEvent({ ...envelope, type: 'channel_<new>', data: { agent: { name: 'spoof' }, to: 'attached' } });
    expect(describe(event!)).toMatchObject({ who: 'agent', what: 'channel_&lt;new&gt;' });
    expect(describe(parseEvent(removed)!)).toMatchObject({ who: 'Daily check', what: 'schedule removed', quiet: true });
    const session = parseEvent({ ...envelope, type: 'session_recorded', data: { new: { toString: 0 } } });
    expect(describe(session!).what).toContain('session recorded');
  } finally {
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

it('refreshes Upcoming immediately on schedule removal without waiting for a poll', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('window', globalThis);
  try {
    // Load both singletons together after the previous test's module reset.
    const { store } = await import('./store');
    const { schedules } = await import('./schedule-store');
    const send = Promise.withResolvers<void>();
    await store.start({
      spaces: async () => [], nodes: async () => [], agents: async () => [],
      events: async () => ({ events: [], next: 0, prev: null }),
      async *stream(_since, open) { open(); await send.promise; yield { kind: 'event', event: parseEvent(removed)! }; },
    });
    let available = false;
    schedules.start({ schedules: async () => available ? { state: 'ready', schedules: [] } : { state: 'unavailable' } });
    await schedules.refresh();
    expect(schedules.state).toBe('unavailable');
    available = true;
    send.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(schedules.state).toBe('ready');
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});
