import { isObj } from './data';
import type { ScheduleSnapshot } from './schedule-store';
import type { Schedule } from './schedule-types';
import type { StreamItem } from './store';
import type { Agent, Me, RNode, RostrEvent, Space, UsageFrame, UsagePage } from './types';

// GET only. Without VITE_ROSTR_URL, /v1 is on the site's origin: rostr itself in a same-origin
// deployment, or Vite's token proxy in development.

const BASE = /* @__PURE__ */ (import.meta.env.VITE_ROSTR_URL ?? '').replace(/\/+$/, '');

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, detail: string) {
    super(`${status} ${code}: ${detail}`);
  }
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${BASE}${path}`, { headers: { accept: 'application/json' } });
  if (!res.ok) {
    const body: { error?: string; detail?: string } = await res.json().catch(() => ({}));
    throw new ApiError(res.status, body.error ?? 'http_error', body.detail ?? res.statusText);
  }
  return res.json() as Promise<T>;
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
  events: (since: number, limit = 1000) =>
    get<{ events: RostrEvent[]; next: number }>(`/v1/events?since=${since}&limit=${limit}`),
  usage: (q: { from?: string; to?: string; agent?: string; by: string }) =>
    get<UsagePage>(`/v1/usage?${new URLSearchParams(Object.entries(q).filter((e): e is [string, string] => !!e[1]))}`)
      .catch((err: unknown) => {
        if (err instanceof ApiError && err.status === 404) return null;
        if (err instanceof ApiError && err.code === 'too_many_rows') return 'too-many' as const;
        throw err;
      }),
  stream,
};

const SILENT_MS = 60_000; // rostr pings every 25 s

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
        const frame: unknown = JSON.parse(data);
        if (!isObj(frame)) continue;
        // Usage frames are ephemeral (no id, never replayed); everything else with a seq is a log event.
        if (field('event')[0] === 'usage') {
          if (Array.isArray(frame.agents)) yield { kind: 'usage', frame: frame as unknown as UsageFrame }; // shape per the contract's UsageFrame
        } else if (typeof frame.seq === 'number') {
          yield { kind: 'event', event: frame as unknown as RostrEvent }; // shape per the contract's Event
        }
      }
    }
  } finally {
    clearTimeout(watchdog);
    ctrl.abort();
  }
}
