import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { castFor, effortTier } from './inference';
import { runTime } from './runs';
import type { RostrSource, StreamItem } from './store';
import { parseEvent, type RostrEvent } from './events';
import type { Agent, EventPage, Inference } from './types';
import { testAgent } from './test-fixtures';
const AT = '2026-10-19T12:00:00Z';
const agent = (id: string) => testAgent(id, { status: 'working', workspace_label: 'project', tokens: [], artifacts: [] });

const observation = (model: string, configured: string | null, level: string | null): Inference => ({
  model: { id: model, provider: null, source: 'omp-response', reported_at: AT },
  effort: { configured, level, source: 'omp-thinking', reported_at: null },
});

const event = (seq: number, agentId: string | null, type: string, data: Record<string, unknown> = {}, at = AT): RostrEvent =>
  parseEvent({ seq, at, space_id: 'work-space', node_id: 'work-node', agent_id: agentId, actor_id: null, type, data })!;

/** A rostr with a fixed history and a changeable agent list; `send` delivers a live event. */
function fakeRostr(initial: Agent[], history: RostrEvent[] = []) {
  let agents = initial;
  let next = Promise.withResolvers<RostrEvent>();
  const source: RostrSource = {
    nodes: async () => [],
    agents: async () => structuredClone(agents),
    spaces: async () => [{ id: 'work-space', name: 'Work', slug: 'work' }],
    events: async () => ({ events: history.toReversed(), next: history.at(-1)?.seq ?? 0, prev: null }),
    async *stream(_since, onOpen): AsyncIterable<StreamItem> {
      onOpen();
      for (;;) {
        const sent = await next.promise;
        next = Promise.withResolvers<RostrEvent>();
        yield { kind: 'event', event: sent };
      }
    },
  };
  return {
    source,
    setAgents(list: Agent[]) { agents = list; },
    async send(e: RostrEvent) {
      next.resolve(e);
      await vi.advanceTimersByTimeAsync(0);
    },
  };
}

async function liveAgent(initial: Agent, history: RostrEvent[] = []) {
  const { store } = await import('./store');
  const rostr = fakeRostr([initial], history);
  let seq = history.at(-1)?.seq ?? 0;
  await store.start(rostr.source);
  await vi.advanceTimersByTimeAsync(0);
  return {
    store,
    send: (type: string, data: Record<string, unknown>, at = AT) => rostr.send(event(++seq, initial.id, type, data, at)),
    replaceSnapshot(value: Agent) { rostr.setAgents([value]); },
  };
}

beforeEach(() => {
  // Import the store and filter singletons in each test: a static import retains prior tests' state.
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('localStorage', { getItem: () => null });
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('new agents arriving before their snapshot', () => {
  it.each(['agent_created', 'adopted'])('publishes only complete agents while an %s refetch is delayed', async (type) => {
    const { store } = await import('./store');
    const existing = agent('existing'), added = agent('new-agent');
    const pending = Promise.withResolvers<Agent[]>();
    const batch = Promise.withResolvers<RostrEvent[]>();
    let inventory: Promise<Agent[]> = Promise.resolve([existing]);
    const source: RostrSource = {
      nodes: async () => [], agents: () => inventory,
      spaces: async () => [{ id: 'work-space', name: 'Work', slug: 'work' }],
      events: async () => ({ events: [], next: 0, prev: null }),
      async *stream(_since, onOpen): AsyncIterable<StreamItem> {
        onOpen();
        for (const event of await batch.promise) yield { kind: 'event', event };
        await new Promise(() => {});
      },
    };
    const observed: Agent[][] = [];
    store.onChange(() => { observed.push([...store.agents.values()]); });
    await store.start(source);
    inventory = pending.promise;
    // Creation events carry desiredRow, not AgentView: no created_at, node_id or channels.
    batch.resolve([
      event(1, added.id, type, { agent: {
        id: added.id, space_id: added.space_id, space_slug: added.space_slug, name: added.name, kind: added.kind,
        profile: added.profile, cwd: added.cwd, workspace_label: added.workspace_label,
        session_id: null, resume: true, relaunch_on_exit: false, enabled: true, tags: [], revision: 1, reports_to: null,
      } }),
      event(2, added.id, 'status_changed', { old: 'idle', new: 'working' }),
    ]);
    await vi.advanceTimersByTimeAsync(1500);
    expect([...store.agents.keys()]).toEqual([existing.id]);
    expect(observed.flat().map((item) => item.id)).not.toContain(added.id);
    expect(store.events.map((event) => event.type)).toEqual([type, 'status_changed']);
    pending.resolve([existing, added]);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.agents.get(added.id)).toEqual(added);
  });
});

describe('main-session observations', () => {
  it('shows the snapshot rather than replaying older model or effort observations over it', async () => {
    const initial = { ...agent('observed'), status: 'idle', inference: observation('claude-sonnet-5-5', null, 'xhigh') };
    const { store } = await liveAgent(initial, [
      event(1, initial.id, 'inference_changed', { old: null, new: observation('claude-opus-5-5', 'max', null), instance_id: 'w1:p1' }),
    ]);
    const shown = store.agents.get(initial.id)!;
    expect(castFor(shown)).toBe('pi');
    expect(effortTier(shown.inference)).toBe(2);
    expect(shown.inference).toEqual(initial.inference);
    expect(store.lastActive.has(initial.id)).toBe(false);
  });

  it('changes live visual facts without inventing activity, a run or a reported provider', async () => {
    const initial = { ...agent('observed'), kind: 'claude', status: 'idle' };
    const { store, send } = await liveAgent(initial);
    const active = Date.parse(AT) - 7_200_000;
    store.noteActive(initial.id, active);
    const raw = observation('openai-codex/gpt-6.1-sol', 'auto', 'max');
    await send('inference_changed', { old: null, new: raw, instance_id: 'w1:p1' });
    expect(castFor(store.agents.get(initial.id)!)).toBe('omp');
    expect(effortTier(store.agents.get(initial.id)!.inference)).toBe(0);
    expect(store.agents.get(initial.id)!.inference).toEqual(raw);
    for (const [selector, tier] of [['high', 1], ['xhigh', 2], ['max', 3]] as const) {
      await send('inference_changed', { old: null, new: observation('claude-opus-5-5', selector, null), instance_id: 'w1:p1' });
      expect(effortTier(store.agents.get(initial.id)!.inference)).toBe(tier);
      expect(castFor(store.agents.get(initial.id)!)).toBe('claude');
    }
    expect(store.agents.get(initial.id)!.status).toBe('idle');
    expect(store.lastActive.get(initial.id)).toBe(active);
    expect(store.statusSince.get(initial.id)).toBe(initial.status_since);
    expect(store.runs.has(initial.id)).toBe(false);
  });

  it('clears observations immediately and reads only well-formed event pieces', async () => {
    const initial = { ...agent('observed'), kind: 'pi', status: 'idle', inference: observation('gpt-6.1-sol', 'max', null) };
    const { store, send } = await liveAgent(initial);
    await send('inference_changed', { old: initial.inference, new: null, instance_id: 'w1:p1' });
    expect(effortTier(store.agents.get(initial.id)!.inference)).toBe(0);
    expect(castFor(store.agents.get(initial.id)!)).toBe('pi');
    await send('inference_changed', { old: null, new: {
      model: { id: 'gpt-6.1-sol', provider: 'openai' },
      effort: { configured: 'future-effort', level: 'max', source: 'omp-thinking', reported_at: null },
    }, instance_id: 'w1:p1' });
    expect(store.agents.get(initial.id)!.inference).toEqual({
      model: null, effort: { configured: 'future-effort', level: 'max', source: 'omp-thinking', reported_at: null },
    });
    expect(effortTier(store.agents.get(initial.id)!.inference)).toBe(0);
    await send('inference_changed', { new: null });
    expect(store.agents.get(initial.id)!.inference?.effort?.configured).toBe('future-effort');
  });

  it('drops earlier-session evidence until the authoritative snapshot supplies matching observations', async () => {
    const initial = { ...agent('observed'), status: 'idle', session_id: 'session-one', current_session: 'session-one', inference: observation('claude-opus-5-5', 'max', null) };
    const { store, send, replaceSnapshot } = await liveAgent(initial);
    await send('session_recorded', { old: 'session-one', new: 'session-one' });
    expect(effortTier(store.agents.get(initial.id)!.inference)).toBe(3);
    await send('session_recorded', { old: 'session-one', new: 'session-two' });
    expect(store.agents.get(initial.id)!.session_id).toBe('session-two');
    expect(store.agents.get(initial.id)!.current_session).toBeNull();
    expect(effortTier(store.agents.get(initial.id)!.inference)).toBe(0);
    expect(store.agents.get(initial.id)!.inference).toBeNull();
    replaceSnapshot({ ...initial, session_id: 'session-two', current_session: 'reader-session', inference: observation('claude-sonnet-5-5', 'high', null) });
    await store.refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(castFor(store.agents.get(initial.id)!)).toBe('pi');
    expect(effortTier(store.agents.get(initial.id)!.inference)).toBe(1);
    expect(store.agents.get(initial.id)!.current_session).toBe('reader-session');
    expect(store.lastActive.has(initial.id)).toBe(false);
  });

  it('does not let same-report inference survive a later session replacement without session provenance', async () => {
    const initial = { ...agent('observed'), status: 'idle', session_id: 'session-one' };
    const { store, send } = await liveAgent(initial);
    await send('inference_changed', { old: null, new: observation('gpt-6.1-sol', 'max', null), instance_id: 'w1:p1' });
    await send('session_recorded', { old: 'session-one', new: 'session-two' });
    expect(store.agents.get(initial.id)!.inference).toBeNull();
    expect(store.lastActive.has(initial.id)).toBe(false);
  });

  const pane = { id: 'pane-channel', type: 'herdr-pane', source: 'observed', label: 'w1:p1 · observed', state: 'ok' };

  it('keeps evidence while the agent stays where it runs, under a new label too, and drops it once it runs elsewhere', async () => {
    const initial = { ...agent('observed'), status: 'idle', channels: [pane], inference: observation('gpt-6.1-sol', 'max', null) };
    const { store, send } = await liveAgent(initial, [event(1, initial.id, 'links_changed', { old: {}, new: {}, pane_id: 'w1:p1' })]);
    await send('address_changed', { channel_id: 'pane-channel', type: 'herdr-pane', label: 'w1:p1 · renamed' });
    expect(store.agents.get(initial.id)!.channels[0].label).toBe('w1:p1 · renamed');
    await send('tokens_changed', { old: [], new: [], instance_id: 'w1:p1' });
    expect(effortTier(store.agents.get(initial.id)!.inference)).toBe(3);
    await send('tokens_changed', { old: [], new: [], instance_id: 'w2:p1' });
    expect(store.agents.get(initial.id)!.inference).toBeNull();
    expect(store.lastActive.has(initial.id)).toBe(false);
  });

  it('keeps evidence when the log first says where the agent runs', async () => {
    const initial = { ...agent('observed'), status: 'idle', inference: observation('gpt-6.1-sol', 'max', null) };
    const { store, send } = await liveAgent(initial);
    await send('status_changed', { old: 'idle', new: 'working', instance_id: 'w1:p1' });
    expect(effortTier(store.agents.get(initial.id)!.inference)).toBe(3);
    await send('launched', { instance_id: 'w1:p1' });
    expect(effortTier(store.agents.get(initial.id)!.inference)).toBe(3);
  });

  it.each([
    ['status_changed', { old: 'idle', new: 'missing' }],
    ['status_changed', { old: 'missing', new: 'idle', instance_id: 'w2:p2' }],
    ['status_changed', { old: 'idle', new: 'exited' }],
    ['exited', {}],
    ['channel_gone', { type: 'herdr-pane', channel_id: 'pane-channel' }],
    ['launched', { instance_id: 'w2:p1' }],
    ['resumed', { instance_id: 'w2:p1' }],
    ['agent_changed', { changes: { kind: { old: 'omp', new: 'claude' } } }],
    ['agent_changed', { changes: { node_id: { old: 'work-node', new: 'other-node' } } }],
  ] as const)('clears evidence when its binding changes via %s', async (type, data) => {
    const initial = { ...agent('observed'), status: 'idle', current_session: 'current', channels: [pane], inference: observation('gpt-6.1-sol', 'max', null) };
    const { store, send } = await liveAgent(initial);
    await send(type, data);
    expect(store.agents.get(initial.id)!.inference).toBeNull();
    expect(store.agents.get(initial.id)!.current_session).toBeNull();
    expect(store.lastActive.has(initial.id)).toBe(false);
  });
});

describe('a new channel', () => {
  it('is named when its computer attaches it, ahead of the snapshot, and keeps the name through an event without one', async () => {
    const initial = agent('talker');
    const { store, send } = await liveAgent(initial);
    await send('channel_added', { channel_id: 'buzz-1', type: 'buzz' });
    expect(store.agents.get(initial.id)!.channels).toEqual([{ id: 'buzz-1', type: 'buzz', source: 'configured', label: null, state: 'pending' }]);
    await send('channel_attached', { channel_id: 'buzz-1', type: 'buzz', label: 'Buzz #talker', from: 'pending', to: 'attached' });
    expect(store.agents.get(initial.id)!.channels[0]).toMatchObject({ label: 'Buzz #talker', state: 'attached' });
    await send('channel_changed', { channel_id: 'buzz-1', type: 'buzz' });
    expect(store.agents.get(initial.id)!.channels[0]).toMatchObject({ label: 'Buzz #talker', state: 'attached' });
  });
});

const start = Date.parse(AT), MIN = 60_000;
const minute = (min: number) => new Date(start + min * MIN).toISOString();
const changed = (seq: number, from: string, to: string, min: number, id = 'one') =>
  event(seq, id, 'status_changed', { old: from, new: to }, minute(min));

describe('newest-first history', () => {
  it('retries only the failed page, crosses hidden pages and follows from the first high-water mark', async () => {
    const { store } = await import('./store');
    const pages = new Map<number | undefined, EventPage>([
      [undefined, { events: [], next: 90, prev: 70 }],
      [70, { events: [changed(65, 'blocked', 'working', 30)], next: 68, prev: 60 }],
      [60, { events: [changed(55, 'working', 'blocked', 10)], next: 59, prev: 50 }],
      [50, { events: [], next: 49, prev: 40 }],
      [40, { events: [changed(30, 'idle', 'working', 0)], next: 39, prev: null }],
    ]);
    const asked: (number | undefined)[] = [];
    let failures = 1;
    const { source, send } = fakeRostr([{ ...agent('one'), status_since: minute(30) }]);
    const stream = vi.spyOn(source, 'stream');
    await store.start({
      ...source,
      events: async (before) => {
        asked.push(before);
        if (before === 50 && failures-- > 0) throw new Error('page failed');
        return pages.get(before)!;
      },
    });
    expect(store.conn).toBe('error');
    expect(store.historyRead).toBe(false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(store.historyRead).toBe(true);
    expect(store.conn).toBe('live');
    expect(asked).toEqual([undefined, 70, 60, 50, 50, 40]);
    expect(stream.mock.calls[0][0]).toBe(90);
    await send(changed(89, 'working', 'idle', 31));
    await send(changed(91, 'working', 'blocked', 35));
    expect(store.events.map((e) => e.seq)).toEqual([30, 55, 65, 91]);
    expect(runTime(store.runs.get('one')!, start + 40 * MIN)).toBe(15 * MIN);
  });

  it('does not walk the log past a full feed with no older work needed', async () => {
    const { store, FEED_MAX } = await import('./store');
    const events = Array.from({ length: FEED_MAX }, (_, i) => event(500 - i, null, 'node_connected'));
    events[0] = changed(500, 'idle', 'working', 0);
    const page = vi.fn(async (before?: number) => before === undefined
      ? { events, next: 500, prev: events.at(-1)!.seq }
      : { events: [], next: 0, prev: null });
    const pruned = { ...agent('pruned'), status_since: minute(1) };
    await store.start({ ...fakeRostr([agent('one'), pruned]).source, events: page });
    expect(page).toHaveBeenCalledTimes(1);
    expect(store.events.at(-1)?.seq).toBe(500);
    expect(runTime(store.runs.get('pruned')!, start + 5 * MIN)).toBe(4 * MIN);
  });

  it('banks mixed working and blocked chains older than the display buffer, stopping at the start of each run', async () => {
    const { store } = await import('./store');
    const a = { ...agent('one'), status_since: minute(50) };
    const b = { ...agent('two'), status: 'blocked', status_since: minute(45) };
    const pages = [
      ...[7000, 6000, 5000, 4000, 3000].map((end) =>
        Array.from({ length: 1000 }, (_, i) => event(end - i, null, 'node_connected', {}, minute(51)))),
      [changed(70, 'blocked', 'working', 50), changed(60, 'working', 'blocked', 45, 'two')],
      [changed(50, 'working', 'blocked', 35), changed(40, 'idle', 'working', 32, 'two')],
      [],
      [changed(30, 'blocked', 'working', 30), changed(20, 'working', 'blocked', 10)],
      [changed(10, 'idle', 'working', 0)],
    ];
    let page = 0;
    await store.start({
      ...fakeRostr([a, b]).source,
      events: async () => {
        const events = pages[page++];
        return { events, next: events[0]?.seq ?? 39, prev: events.at(-1)?.seq ?? 31 };
      },
    });
    expect(page).toBe(pages.length);
    expect(store.events[0].seq).toBe(2001);
    expect(store.events.at(-1)?.seq).toBe(7000);
    expect(runTime(store.runs.get('one')!, start + 55 * MIN)).toBe(20 * MIN);
    expect(runTime(store.runs.get('two')!, start + 55 * MIN)).toBe(13 * MIN);
  });
});

describe('displayed status intervals', () => {
  it('starts from the snapshot when history was pruned and ignores older transitions and replay', async () => {
    const initial = { ...agent('one'), status_since: minute(30) };
    const { store, send } = await liveAgent(initial, [changed(1, 'idle', 'working', 0)]);
    await send('status_changed', { old: 'working', new: 'idle' }, minute(10));
    expect(store.statusSince.get('one')).toBe(minute(30));
    expect(store.agents.get('one')?.status).toBe('working');
    expect(runTime(store.runs.get('one')!, start + 35 * MIN)).toBe(5 * MIN);
    await send('status_changed', { old: 'working', new: 'blocked' }, minute(40));
    expect(store.agents.get('one')?.status_since).toBe(minute(40));
    expect(store.statusSince.get('one')).toBe(minute(40));
    expect(runTime(store.runs.get('one')!, start + 50 * MIN)).toBe(10 * MIN);
  });

  it('resets a run on a new snapshot interval, including offline and coming back without a log event', async () => {
    const initial = { ...agent('one'), current_session: 'current' };
    const { store, replaceSnapshot } = await liveAgent(initial);
    const sessions: (string | null)[] = [];
    store.onChange(() => sessions.push(store.all.get('one')!.current_session));
    replaceSnapshot({ ...initial, status_since: minute(5), current_session: 'new' });
    await store.refresh();
    expect(runTime(store.runs.get('one')!, start + 6 * MIN)).toBe(MIN);
    replaceSnapshot({ ...initial, status: 'node_offline', status_since: minute(10) });
    await store.refresh();
    expect(store.statusSince.get('one')).toBe(minute(10));
    expect(store.runs.has('one')).toBe(false);
    replaceSnapshot({ ...initial, status_since: minute(30) });
    await store.refresh();
    expect(runTime(store.runs.get('one')!, start + 35 * MIN)).toBe(5 * MIN);
    expect(sessions).toEqual(['new', 'current', 'current']);
  });
});

it('filters schedule removal by space even with no matching agent or computer', async () => {
  const { store } = await import('./store');
  const { filter } = await import('./filter');
  await store.start(fakeRostr([]).source);
  const removed = event(1, null, 'schedule_removed', { schedule_id: 'former' });
  filter.tags.add('chosen');
  filter.spaces.add('work');
  expect(store.visible(removed)).toBe(true);
  filter.spaces.clear();
  filter.spaces.add('elsewhere');
  expect(store.visible(removed)).toBe(false);
});

describe('overlapping refetches', () => {
  const withStatus = (status: string) => [{ ...agent('one'), status }];

  it('keeps the newer snapshot when an older response lands after it, and applies those landing in order', async () => {
    const { store } = await import('./store');
    let answer: () => Promise<Agent[]> = async () => withStatus('idle');
    await store.start({ ...fakeRostr([]).source, agents: () => answer() });
    const refetch = () => {
      const response = Promise.withResolvers<Agent[]>();
      answer = () => response.promise;
      const applied = store.refresh();
      return async (status: string) => {
        response.resolve(withStatus(status));
        await applied;
        return store.all.get('one')?.status;
      };
    };
    const older = refetch(), newer = refetch();
    expect(await newer('blocked')).toBe('blocked');
    expect(await older('idle')).toBe('blocked');
    const first = refetch(), second = refetch();
    expect(await first('done')).toBe('done');
    expect(await second('working')).toBe('working');
  });

  it('does not undo a live exit or resurrect its session when an earlier poll arrives', async () => {
    const { store } = await import('./store');
    const initial = { ...agent('one'), current_session: 'before' };
    const { source, send } = fakeRostr([initial]);
    await store.start(source);
    const poll = Promise.withResolvers<Agent[]>();
    source.agents = () => poll.promise;
    const refresh = store.refresh();
    await send(event(1, 'one', 'exited', {}, minute(10)));
    poll.resolve([initial]);
    await refresh;
    expect(store.agents.get('one')).toMatchObject({ status: 'exited', status_since: minute(10), current_session: null });
    expect(store.runs.has('one')).toBe(false);
  });

  it('keeps live status, model and retirement when a pre-event snapshot returns late', async () => {
    const { store } = await import('./store');
    const agents = [agent('one'), agent('gone'), agent('other')];
    const rostr = fakeRostr(agents);
    await store.start(rostr.source);
    const delayed = Promise.withResolvers<Agent[]>();
    rostr.source.agents = () => delayed.promise;
    const pending = store.refresh();
    await rostr.send(event(1, 'one', 'status_changed', { old: 'working', new: 'blocked' }));
    const model = observation('gemini-4-neon', 'high', null);
    await rostr.send(event(2, 'one', 'inference_changed', { instance_id: 'thread', new: model }));
    await rostr.send(event(3, 'gone', 'agent_retired'));
    delayed.resolve([agents[0], { ...agents[1], last_active_at: AT }, { ...agents[2], status: 'done' }]);
    await pending;
    expect(store.agents.get('one')).toMatchObject({ status: 'blocked', inference: model });
    expect(store.agents.has('gone')).toBe(false);
    expect(store.lastActive.has('gone')).toBe(false);
    expect(store.agents.get('other')?.status).toBe('done');
  });

  it('keeps a restored thread and its new binding after a retirement in the same refresh', async () => {
    const { store } = await import('./store');
    const rostr = fakeRostr([agent('one')]);
    await store.start(rostr.source);
    const delayed = Promise.withResolvers<Agent[]>();
    rostr.source.agents = () => delayed.promise;
    const pending = store.refresh();
    await rostr.send(event(1, 'one', 'agent_retired'));
    await rostr.send(event(2, 'one', 'agent_restored', { instance_id: 'thread' }));
    delayed.resolve(withStatus('done'));
    await pending;
    expect(store.agents.get('one')?.status).toBe('done');
    expect(store.instances.get('one')).toBe('thread');
  });

  it('does not turn a recovered connection into an error when an older poll fails late', async () => {
    const { store } = await import('./store');
    const rostr = fakeRostr(withStatus('idle'));
    await store.start(rostr.source);
    const delayed = Promise.withResolvers<Agent[]>();
    const agents = rostr.source.agents;
    rostr.source.agents = () => delayed.promise;
    await vi.advanceTimersByTimeAsync(1000);
    rostr.source.agents = agents;
    await store.refresh();
    delayed.reject(new Error('stale failure'));
    await vi.advanceTimersByTimeAsync(0);
    expect(store.conn).toBe('live');
    expect(store.error).toBeNull();
  });

  it('refetches once the history is read, for what changed while it was paged', async () => {
    const { store } = await import('./store');
    const rostr = fakeRostr(withStatus('idle'));
    await store.start({
      ...rostr.source,
      events: (before) => {
        rostr.setAgents(withStatus('working'));
        return rostr.source.events(before);
      },
    });
    expect(store.all.get('one')?.status).toBe('idle');
    await vi.advanceTimersByTimeAsync(1000);
    expect(store.all.get('one')?.status).toBe('working');
  });
});

describe('agents that are gone', () => {
  /** Events that leave every kind of per-agent entry: an instance, a status time, activity and a run. */
  const traces = (id: string, seq: number) => [
    event(seq, id, 'launched', { instance_id: `w1:${id}` }),
    event(seq + 1, id, 'status_changed', { old: 'idle', new: 'working' }),
  ];
  const ALL = ['lastActive', 'statusSince', 'runs', 'instances'] as const;
  const NONE: string[] = [];
  /** Which of the store's per-agent maps still hold `id`. */
  const kept = (store: Record<(typeof ALL)[number], ReadonlyMap<string, unknown>>, id: string) => ALL.filter((k) => store[k].has(id));

  it('forgets an agent a later snapshot no longer holds, but not one no snapshot has held yet', async () => {
    const { store } = await import('./store');
    const rostr = fakeRostr([agent('leaving'), agent('staying')], [...traces('leaving', 1), ...traces('staying', 3), ...traces('arriving', 5)]);
    await store.start(rostr.source);
    expect(kept(store, 'leaving')).toEqual(ALL);
    rostr.setAgents([agent('staying')]);
    await store.refresh();
    expect(kept(store, 'leaving')).toEqual(NONE);
    expect(kept(store, 'staying')).toEqual(ALL);
    expect(kept(store, 'arriving')).toEqual(ALL);
    rostr.setAgents([agent('staying'), agent('arriving')]);
    await store.refresh();
    expect(kept(store, 'arriving')).toEqual(ALL);
    rostr.setAgents([agent('staying')]);
    await store.refresh();
    expect(kept(store, 'arriving')).toEqual(NONE);
    expect(kept(store, 'staying')).toEqual(ALL);
  });

  it('forgets an agent when it is retired, in the history or live', async () => {
    const { store } = await import('./store');
    const retired = { by: 'node', reason: 'exited' };
    const rostr = fakeRostr([agent('one')], [...traces('long-gone', 1), event(3, 'long-gone', 'agent_retired', retired), ...traces('one', 4)]);
    await store.start(rostr.source);
    await vi.advanceTimersByTimeAsync(0);
    expect(kept(store, 'long-gone')).toEqual(NONE);
    expect(kept(store, 'one')).toEqual(ALL);
    await rostr.send(event(6, 'one', 'agent_retired', retired));
    expect(kept(store, 'one')).toEqual(NONE);
    expect(store.all.has('one')).toBe(false);
  });

  it('brings back an agent its host shows again, once a snapshot holds it', async () => {
    const { store } = await import('./store');
    const rostr = fakeRostr([agent('thread')]);
    await store.start(rostr.source);
    await vi.advanceTimersByTimeAsync(0);
    rostr.setAgents([]);
    await rostr.send(event(1, 'thread', 'agent_retired', { by: 'node', cause: 'owner', reason: 'settled', instance_id: 'thread-1' }));
    expect(store.all.has('thread')).toBe(false);
    rostr.setAgents([agent('thread')]);
    await rostr.send(event(2, 'thread', 'agent_restored', { by: 'node', instance_id: 'thread-1', agent: { id: 'thread', name: 'thread' } }));
    expect(store.all.has('thread')).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(store.all.has('thread')).toBe(true);
    expect(store.instances.get('thread')).toBe('thread-1');
  });

  it('seeds lastActive from agent.last_active_at on snapshot so recently active agents show awake before history finishes', async () => {
    const { store } = await import('./store');
    const seen = '2026-12-13T21:40:00.000Z';
    const rostr = fakeRostr([{ ...agent('fresh'), status: 'done', last_active_at: seen }]);
    await store.start(rostr.source);
    expect(store.lastActive.get('fresh')).toBe(Date.parse(seen));
  });

  it('ignores live usage frames for retired or unknown agents so lastActive never leaks', async () => {
    const { store } = await import('./store');
    const sendFrame = Promise.withResolvers<StreamItem>();
    const source: RostrSource = {
      ...fakeRostr([agent('live')]).source,
      async *stream(_since, onOpen): AsyncIterable<StreamItem> {
        onOpen();
        yield await sendFrame.promise;
        await new Promise(() => {});
      },
    };
    await store.start(source);
    sendFrame.resolve({
      kind: 'usage',
      frame: {
        node_id: 'work-node',
        agents: [
          { agent_id: 'live', space_id: 'work-space', input: 10, output: 5, cache_read: 0, cache_write: 0, reasoning: 0, cost: 0.01 },
          { agent_id: 'gone', space_id: 'work-space', input: 10, output: 5, cache_read: 0, cache_write: 0, reasoning: 0, cost: 0.01 },
        ],
      },
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(store.lastActive.has('live')).toBe(true);
    expect(store.lastActive.has('gone')).toBe(false);
  });
});

describe('stream reconnection and transient refresh recovery', () => {
  it('returns to live after a transient poll refresh failure once a later refresh succeeds', async () => {
    const { store } = await import('./store');
    let failAgents = false;
    const rostr = fakeRostr([agent('one')]);
    await store.start({
      ...rostr.source,
      agents: async () => {
        if (failAgents) throw new Error('gateway timeout');
        return rostr.source.agents();
      },
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(store.conn).toBe('live');

    failAgents = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(store.conn).toBe('error');
    expect(store.error).toBe('gateway timeout');

    failAgents = false;
    await store.refresh();
    expect(store.conn).toBe('live');
    expect(store.error).toBeNull();
  });

  it('reconnects with backoff, stays reconnecting while down, and refetches snapshot once reconnected', async () => {
    const { store } = await import('./store');
    let attempts = 0;
    let refreshes = 0;
    let agents = [agent('one')];
    const dropFirst = Promise.withResolvers<void>();
    const source: RostrSource = {
      nodes: async () => [],
      agents: async () => { refreshes += 1; return structuredClone(agents); },
      spaces: async () => [{ id: 'work-space', name: 'Work', slug: 'work' }],
      events: async () => ({ events: [], next: 0, prev: null }),
      async *stream(_since, onOpen): AsyncIterable<StreamItem> {
        attempts += 1;
        if (attempts === 1) {
          onOpen();
          await dropFirst.promise;
          throw new Error('socket reset');
        }
        if (attempts === 2) throw new Error('still down');
        onOpen();
        yield await new Promise<never>(() => {}); // stays open
      },
    };
    await store.start(source);
    // Let the post-history debounced refresh settle first.
    await vi.advanceTimersByTimeAsync(1000);
    expect(store.conn).toBe('live');

    dropFirst.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(store.conn).toBe('reconnecting');
    const beforeDown = refreshes;

    const agentsWhileDown = source.agents;
    source.agents = async () => { throw new Error('poll during outage'); };
    await store.refresh();
    expect(store.conn).toBe('reconnecting');
    expect(store.error).toBe('socket reset');
    source.agents = agentsWhileDown;

    // First retry (1s backoff) fails without firing a failing snapshot refresh.
    await vi.advanceTimersByTimeAsync(1000);
    expect(attempts).toBe(2);
    expect(store.conn).toBe('reconnecting');
    expect(refreshes).toBe(beforeDown);

    // Second retry (2s backoff) reconnects and refetches the updated snapshot.
    agents = [agent('one'), agent('two')];
    await vi.advanceTimersByTimeAsync(2000);
    expect(attempts).toBe(3);
    expect(store.conn).toBe('live');
    expect(store.error).toBeNull();
    expect(refreshes).toBe(beforeDown + 1);
    expect(store.all.has('two')).toBe(true);
  });
});

