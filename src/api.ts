import { isObj } from './data';
import { parseAccount } from './limits';
import type { LimitsSnapshot } from './limits-store';
import type { ScheduleSnapshot } from './schedule-store';
import type { Schedule } from './schedule-types';
import type { StreamItem } from './store';
import type { Agent, EventPage, Me, RNode, Space, UsageFrame } from './types';
import { parseEvent } from './events';
import { ApiError, BASE, get } from './http';
import { fetchUsage } from './usage-api';
import { preferenceApi } from './preference-api';

async function events(before?: number): Promise<EventPage> {
  const query = new URLSearchParams({ order: 'desc', limit: '1000' });
  if (before !== undefined) query.set('before', String(before));
  const page = await get<{ events: unknown[]; next: number; prev: number | null }>(`/v1/events?${query}`);
  if (!Array.isArray(page.events) || !Number.isSafeInteger(page.next)
    || (page.prev !== null && (!Number.isSafeInteger(page.prev) || (before !== undefined && page.prev >= before)))) {
    throw new Error('Invalid event page');
  }
  return { next: page.next, prev: page.prev, events: page.events.map(parseEvent).filter((e) => e !== null) };
}

/** An inventory an older rostr lacks (404) or this viewer may not read (403) is a state, not a failure. */
function inventoryState(err: unknown): { state: 'unavailable' | 'forbidden' } {
  if (err instanceof ApiError && err.status === 404) return { state: 'unavailable' };
  if (err instanceof ApiError && err.status === 403) return { state: 'forbidden' };
  throw err;
}

export const api = {
  nodes: () => get<{ nodes: RNode[] }>('/v1/nodes').then((r) => r.nodes),
  agents: () => get<{ agents: Agent[] }>('/v1/agents').then((r) => r.agents),
  spaces: () => get<{ spaces: Space[] }>('/v1/spaces').then((r) => r.spaces),
  schedules: (): Promise<ScheduleSnapshot> =>
    get<{ schedules: Schedule[] }>('/v1/schedules')
      .then((r): ScheduleSnapshot => ({ state: 'ready', schedules: r.schedules }))
      .catch(inventoryState),
  limits: (): Promise<LimitsSnapshot> =>
    get<{ accounts: unknown[] }>('/v1/limits')
      .then((r): LimitsSnapshot => ({ state: 'ready', accounts: r.accounts.map(parseAccount).filter((a) => a !== null) }))
      .catch(inventoryState),
  me: () => get<Me>('/v1/me'),
  // Only the development server without a direct API origin uses the shared token proxy.
  preferences: import.meta.env.DEV && !BASE ? undefined : preferenceApi,
  events,
  usage: fetchUsage,
  stream,
};

const SILENT_MS = 60_000; // rostr pings every 25 s

function isUsageDelta(row: unknown): row is UsageFrame['agents'][number] {
  return isObj(row) && typeof row.agent_id === 'string' && typeof row.space_id === 'string'
    && Number.isSafeInteger(row.input) && Number.isSafeInteger(row.output) && Number.isSafeInteger(row.cache_read)
    && Number.isSafeInteger(row.cache_write) && Number.isSafeInteger(row.reasoning) && Number.isFinite(row.cost);
}

/** One complete SSE block (the lines before its blank-line terminator) as a stream item, or null to skip. */
export function parseSseBlock(block: string): StreamItem | null {
  const lines = block.split(/\r?\n/);
  const field = (name: string) => lines.filter((l) => l.startsWith(`${name}:`)).map((l) => l.slice(name.length + 1).replace(/^ /, ''));
  const data = field('data').join('\n');
  if (!data) return null;
  let frame: unknown;
  try { frame = JSON.parse(data); } catch { return null; }
  if (!isObj(frame)) return null;
  // Usage frames are ephemeral (no id, never replayed); everything else with a seq is a log event.
  if (field('event').at(-1) === 'usage') {
    if (typeof frame.node_id !== 'string' || !Array.isArray(frame.agents)) return null;
    const agents = frame.agents.filter(isUsageDelta);
    return agents.length ? { kind: 'usage', frame: { node_id: frame.node_id, agents } } : null;
  }
  const event = parseEvent(frame);
  return event && { kind: 'event', event };
}

// Read the stream directly so a missing heartbeat can abort the request, including after laptop sleep.
async function* stream(since: number, onOpen: () => void): AsyncGenerator<StreamItem> {
  const ctrl = new AbortController();
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  let reader: ReadableStreamDefaultReader<string> | null = null;
  const arm = () => {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => ctrl.abort(new Error(`no data from /v1/stream for ${SILENT_MS / 1000} s`)), SILENT_MS);
  };
  try {
    arm();
    const res = await fetch(`${BASE}/v1/stream?since=${since}`, { headers: { accept: 'text/event-stream' }, signal: ctrl.signal });
    if (!res.ok || !res.body) throw new ApiError(res.status, 'stream', res.statusText);
    onOpen();
    reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      arm();
      if (done) return;
      buf += value;
      let cut: number;
      while ((cut = buf.search(/\r?\n\r?\n/)) >= 0) {
        const block = buf.slice(0, cut);
        buf = buf.slice(cut).replace(/^\r?\n\r?\n/, '');
        const item = parseSseBlock(block);
        if (item) yield item;
      }
    }
  } finally {
    clearTimeout(watchdog);
    ctrl.abort();
    void reader?.cancel().catch(() => {});
  }
}
