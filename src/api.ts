import { isObj } from './data';
import type { ScheduleSnapshot } from './schedule-store';
import type { Schedule } from './schedule-types';
import type { StreamItem } from './store';
import type { Agent, Me, RNode, RostrEvent, Space, UsageFrame, UsagePage } from './types';

// The rostr API, GET only. With VITE_ROSTR_URL (rostr's tailnet address) the browser calls rostr there
// and the viewer is whoever Tailscale says they are; without it, same origin, through the dev server's
// proxy and its token. It implements the store, usage and schedule source contracts; main.ts plugs
// it into the store, usage, schedules and the panels.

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
  /** Who rostr takes the viewer for: the Tailscale login's person, or the proxy's token. */
  me: () => get<Me>('/v1/me'),
  // One page of the log in seq order; `next` is the last seq scanned (resume from it even if all hidden).
  events: (since: number, limit = 1000) =>
    get<{ events: RostrEvent[]; next: number }>(`/v1/events?since=${since}&limit=${limit}`),
  // Summed usage buckets of the agents this token can see. `by` names the row keys. null: this rostr
  // has no usage API (404). 'too-many': the answer would be more rows than rostr serves at once
  // (`too_many_rows`), so the request has to be narrowed.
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

function usageDelta(value: unknown): boolean {
  return isObj(value) && typeof value.agent_id === 'string' && typeof value.space_id === 'string'
    && Number.isSafeInteger(value.input) && Number.isSafeInteger(value.output)
    && Number.isSafeInteger(value.cache_read) && Number.isSafeInteger(value.cache_write)
    && Number.isSafeInteger(value.reasoning) && Number.isFinite(value.cost);
}

const nullableId = (value: unknown) => value === null || typeof value === 'string';

/** Parses one complete SSE block (lines before the blank-line terminator) into a stream item, or null to skip. */
export function parseSseBlock(block: string): StreamItem | null {
  const lines = block.split(/\r?\n/);
  const field = (name: string) =>
    lines.filter((l) => l.startsWith(`${name}:`)).map((l) => l.slice(name.length + 1).replace(/^ /, ''));
  const data = field('data').join('\n');
  if (!data) return null;
  let frame: unknown;
  try { frame = JSON.parse(data); } catch { return null; }
  if (!isObj(frame)) return null;
  // Usage frames are ephemeral (no id, never replayed); everything else with a seq is a log event.
  if (field('event').at(-1) === 'usage') {
    if (typeof frame.node_id !== 'string' || !Array.isArray(frame.agents) || !frame.agents.every(usageDelta)) return null;
    return { kind: 'usage', frame: frame as unknown as UsageFrame };
  }
  // An incomplete event must not advance the resume cursor past valid events that follow it.
  if (!Number.isSafeInteger(frame.seq) || typeof frame.type !== 'string' || !frame.type
    || typeof frame.at !== 'string' || !Number.isFinite(Date.parse(frame.at)) || !isObj(frame.data)
    || !nullableId(frame.agent_id) || !nullableId(frame.node_id) || !nullableId(frame.space_id) || !nullableId(frame.actor_id)) return null;
  return { kind: 'event', event: frame as unknown as RostrEvent };
}

// GET /v1/stream over fetch, since EventSource cannot send headers (the dev proxy adds them today, a
// hosted build may not). Calls onOpen once the response is up, yields each log event and usage frame,
// and returns when the server closes the stream. A stream silent for SILENT_MS is taken for dead (a
// sleeping laptop, a changed network) and throws; however it ends, the connection is closed.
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
