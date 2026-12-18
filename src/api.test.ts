import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, parseSseBlock } from './api';
import { ApiError } from './http';
import { preferenceApi } from './preference-api';
import type { StreamItem } from './store';

const prefs = '/v1/me/preferences/dispatchr';
const document = { revision: 2, updated_at: '2026-12-01T12:00:00Z', value: { theme: 'farm' } };
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('keeps descending history filters fixed and uses the same guarded decoder for history and SSE', async () => {
  const event = { seq: 8, type: 'future_event', at: '2026-01-01T01:00:00Z', data: {}, space_id: null, node_id: null, agent_id: null, actor_id: 'node' };
  const requests: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    requests.push(new URL(url, 'https://example.test').search);
    if (url.includes('stream')) return new Response(`data: {}\n\ndata: ${JSON.stringify(event)}\n\n`);
    return Response.json({ events: [event, {}], next: 11, prev: 7 });
  });
  const page = await api.events();
  await api.events(12);
  const frames = [];
  for await (const item of api.stream(page.next, () => {})) frames.push(item);
  expect(requests).toEqual(['?order=desc&limit=1000', '?order=desc&limit=1000&before=12', '?since=11']);
  expect(page.events).toEqual([{ ...event, type: 'unknown', wireType: 'future_event' }]);
  expect(frames).toEqual([{ kind: 'event', event: page.events[0] }]);
});

it('skips malformed frames and deltas without losing valid usage in the same stream', async () => {
  const row = { agent_id: 'a', space_id: 's', cost: 1, input: 2, output: 3, cache_read: 4, cache_write: 5, reasoning: 6 };
  const data = JSON.stringify({ node_id: 'n', agents: [null, { ...row, cost: '1' }, row] });
  vi.stubGlobal('fetch', async () => new Response(`data: {\n\nevent: usage\ndata: ${data}\n\n`));
  const frames = [];
  for await (const item of api.stream(1, () => {})) frames.push(item);
  expect(frames).toEqual([{ kind: 'usage', frame: { node_id: 'n', agents: [row] } }]);
});

it('rejects a non-decreasing history cursor', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ events: [], next: 9, prev: 10 }));
  await expect(api.events(10)).rejects.toThrow('Invalid event page');
});

it('distinguishes missing preferences, malformed responses and failed reads', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({}, { status: 404 }))
    .mockResolvedValueOnce(Response.json({ ...document, value: [] })).mockResolvedValueOnce(Response.json({}, { status: 403 }));
  vi.stubGlobal('fetch', fetch);
  expect(await preferenceApi.read()).toBeNull();
  expect(fetch.mock.calls[0][0]).toMatch(new RegExp(`${prefs}$`));
  await expect(preferenceApi.read()).rejects.toThrow('Invalid preference document');
  await expect(preferenceApi.read()).rejects.toMatchObject({ status: 403 });
});

it('creates without If-Match, replaces only the supplied revision, and returns the 409 document', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json(document)).mockResolvedValueOnce(Response.json({ ...document, error: 'conflict' }, { status: 409 }));
  vi.stubGlobal('fetch', fetch);
  expect(await preferenceApi.write(document.value)).toEqual({ conflict: false, document });
  expect(await preferenceApi.write(document.value, 1)).toEqual({ conflict: true, document });
  expect(fetch.mock.calls[0][1].headers.has('If-Match')).toBe(false);
  expect(fetch.mock.calls[1][1].headers.get('If-Match')).toBe('1');
  for (const [url, request] of fetch.mock.calls) {
    expect(url.endsWith(prefs)).toBe(true);
    expect(request.method).toBe('PUT');
    expect(request.headers.get('Content-Type')).toBe('application/json');
    expect(JSON.parse(request.body)).toEqual({ value: document.value });
  }
});

it('enforces the 64 KiB boundary on compact UTF-8 value bytes, not characters or the request envelope', async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json(document));
  vi.stubGlobal('fetch', fetch);
  const x = 'é'.repeat((65536 - JSON.stringify({ x: '' }).length) / 2);
  await preferenceApi.write({ x });
  await expect(preferenceApi.write({ x: x + 'a' })).rejects.toThrow('64 KiB');
  expect(fetch).toHaveBeenCalledTimes(1);
});


const row = { agent_id: 'a', space_id: 's', cost: 1, input: 2, output: 3, cache_read: 4, cache_write: 5, reasoning: 6 };

describe('parseSseBlock', () => {
  it('parses log events, usage frames, multi-line data, and CRLF endings', () => {
    const ev = parseSseBlock('id: 7\r\ndata: {"seq":7,"at":"2026-12-15T00:00:00Z","type":"launched","space_id":null,"node_id":null,"agent_id":null,"actor_id":null,"data":{}}');
    expect(ev).toMatchObject({ kind: 'event', event: { seq: 7, type: 'launched' } });

    const usage = parseSseBlock('event: usage\ndata: {"node_id":"n1",\ndata: "agents":[{"agent_id":"a","space_id":"s","cost":1,"input":2,"output":3,"cache_read":4,"cache_write":5,"reasoning":6}]}');
    expect(usage).toEqual({ kind: 'usage', frame: { node_id: 'n1', agents: [row] } });
  });

  it('uses the last event field when repeated and skips non-JSON or incomplete frames', () => {
    const usage = parseSseBlock('event: message\nevent: usage\ndata: {"node_id":"n1","agents":[{"agent_id":"a","space_id":"s","cost":1,"input":2,"output":3,"cache_read":4,"cache_write":5,"reasoning":6}]}');
    expect(usage).toEqual({ kind: 'usage', frame: { node_id: 'n1', agents: [row] } });

    expect(parseSseBlock(': ping')).toBeNull();
    expect(parseSseBlock('data: ping')).toBeNull();
    expect(parseSseBlock('data: {broken')).toBeNull();
    expect(parseSseBlock('data: "scalar"')).toBeNull();
    expect(parseSseBlock('data: {"no_seq":true}')).toBeNull();
    expect(parseSseBlock('event: usage\ndata: {"node_id":"n1"}')).toBeNull();
    expect(parseSseBlock('event: usage\ndata: {"node_id":"n1","agents":[]}')).toBeNull();
  });
});

describe('api.stream', () => {
  function streamOf(chunks: string[]) {
    const enc = new TextEncoder();
    return new ReadableStream<Uint8Array>({
      start(ctrl) {
        for (const chunk of chunks) ctrl.enqueue(enc.encode(chunk));
        ctrl.close();
      },
    });
  }

  it('assembles split chunks and survives malformed SSE data without dropping the stream', async () => {
    const body = streamOf([
      ': heartbeat\n\ndata: not-json\n\n',
      'data: {"seq":999}\n\nevent: usage\ndata: {"node_id":"n1","agents":[null]}\n\n',
      'event: usage\ndata: {"node_id":"n1","agents":[{"agent_id":"a","space_id":"s","cost":1}]}\n\n',
      'data: {"seq":1,"at":"2026-12-15T00:00:00Z","type":"launched",',
      '"space_id":null,"node_id":null,"agent_id":null,"actor_id":null,"data":{}}\n\n',
      'event: usage\ndata: {"node_id":"n1","agents":[{"agent_id":"a","space_id":"s","cost":1,"input":2,"output":3,"cache_read":4,"cache_write":5,"reasoning":6}]}\n\n',
    ]);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(body, { status: 200 })));
    const onOpen = vi.fn();
    const items: StreamItem[] = [];
    for await (const item of api.stream(0, onOpen)) items.push(item);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ kind: 'event', event: { seq: 1 } });
    expect(items[1]).toEqual({ kind: 'usage', frame: { node_id: 'n1', agents: [row] } });
  });

  it('throws ApiError on non-OK stream response without calling onOpen', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('nope', { status: 503, statusText: 'Unavailable' })));
    const onOpen = vi.fn();
    await expect(async () => {
      for await (const _item of api.stream(0, onOpen)) { /* empty */ }
    }).rejects.toBeInstanceOf(ApiError);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('aborts a silent stream when the watchdog elapses', async () => {
    vi.useFakeTimers();
    let aborted = false;
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        aborted = true;
        reject(init.signal?.reason ?? new Error('aborted'));
      });
    })));
    const iter = api.stream(0, vi.fn())[Symbol.asyncIterator]();
    const pending = iter.next();
    const settled = expect(pending).rejects.toThrow(/no data from \/v1\/stream/);
    await vi.advanceTimersByTimeAsync(60_000);
    await settled;
    expect(aborted).toBe(true);
  });
});
