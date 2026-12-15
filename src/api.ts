import { isObj } from './data';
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

export const api = {
  nodes: () => get<{ nodes: RNode[] }>('/v1/nodes').then((r) => r.nodes),
  agents: () => get<{ agents: Agent[] }>('/v1/agents').then((r) => r.agents),
  spaces: () => get<{ spaces: Space[] }>('/v1/spaces').then((r) => r.spaces),
  schedules: (): Promise<ScheduleSnapshot> =>
    get<{ schedules: Schedule[] }>('/v1/schedules')
      .then((r): ScheduleSnapshot => ({ state: 'ready', schedules: r.schedules }))
      .catch((err: unknown): ScheduleSnapshot => {
        if (err instanceof ApiError && err.status === 404) return { state: 'unavailable' };
        if (err instanceof ApiError && err.status === 403) return { state: 'forbidden' };
        throw err;
      }),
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
    && Number.isFinite(row.cost) && Number.isFinite(row.input) && Number.isFinite(row.output)
    && Number.isFinite(row.cache_read) && Number.isFinite(row.cache_write) && Number.isFinite(row.reasoning);
}

// Read the stream directly so a missing heartbeat can abort the request, including after laptop sleep.
async function* stream(since: number, onOpen: () => void): AsyncGenerator<StreamItem> {
  const ctrl = new AbortController();
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => ctrl.abort(new Error(`no data from /v1/stream for ${SILENT_MS / 1000} s`)), SILENT_MS);
  };
  try {
    arm();
    const res = await fetch(`${BASE}/v1/stream?since=${since}`, { headers: { accept: 'text/event-stream' }, signal: ctrl.signal });
    if (!res.ok || !res.body) throw new ApiError(res.status, 'stream', res.statusText);
    onOpen();
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      arm();
      if (done) return;
      buf += value;
      let cut: number;
      while ((cut = buf.search(/\r?\n\r?\n/)) >= 0) {
        const lines = buf.slice(0, cut).split(/\r?\n/);
        buf = buf.slice(cut).replace(/^\r?\n\r?\n/, '');
        const field = (name: string) => lines.filter((l) => l.startsWith(`${name}:`)).map((l) => l.slice(name.length + 1).replace(/^ /, ''));
        const data = field('data').join('\n');
        if (!data) continue;
        let frame: unknown;
        try { frame = JSON.parse(data); } catch { continue; }
        if (!isObj(frame)) continue;
        // Usage frames are ephemeral (no id, never replayed); everything else with a seq is a log event.
        if (field('event')[0] === 'usage') {
          if (typeof frame.node_id !== 'string' || !Array.isArray(frame.agents)) continue;
          const agents = frame.agents.filter(isUsageDelta);
          if (agents.length) yield { kind: 'usage', frame: { node_id: frame.node_id, agents } };
        } else {
          const event = parseEvent(frame);
          if (event) yield { kind: 'event', event };
        }
      }
    }
  } finally {
    clearTimeout(watchdog);
    ctrl.abort();
  }
}
