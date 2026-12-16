import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api, parseSseBlock } from './api';
import type { StreamItem } from './store';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('parseSseBlock', () => {
  it('parses log events, usage frames, multi-line data, and CRLF endings', () => {
    const ev = parseSseBlock('id: 7\r\ndata: {"seq":7,"at":"2026-12-15T00:00:00Z","type":"launched","space_id":null,"node_id":null,"agent_id":null,"actor_id":null,"data":{}}');
    expect(ev).toMatchObject({ kind: 'event', event: { seq: 7, type: 'launched' } });

    const usage = parseSseBlock('event: usage\ndata: {"node_id":"n1",\ndata: "agents":[]}');
    expect(usage).toEqual({ kind: 'usage', frame: { node_id: 'n1', agents: [] } });
  });

  it('uses the last event field when repeated and skips non-JSON or incomplete frames', () => {
    const usage = parseSseBlock('event: message\nevent: usage\ndata: {"node_id":"n1","agents":[]}');
    expect(usage).toEqual({ kind: 'usage', frame: { node_id: 'n1', agents: [] } });

    expect(parseSseBlock(': ping')).toBeNull();
    expect(parseSseBlock('data: ping')).toBeNull();
    expect(parseSseBlock('data: {broken')).toBeNull();
    expect(parseSseBlock('data: "scalar"')).toBeNull();
    expect(parseSseBlock('data: {"no_seq":true}')).toBeNull();
    expect(parseSseBlock('event: usage\ndata: {"node_id":"n1"}')).toBeNull();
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
      'event: usage\ndata: {"node_id":"n1","agents":[]}\n\n',
    ]);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(body, { status: 200 })));
    const onOpen = vi.fn();
    const items: StreamItem[] = [];
    for await (const item of api.stream(0, onOpen)) items.push(item);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ kind: 'event', event: { seq: 1 } });
    expect(items[1]).toEqual({ kind: 'usage', frame: { node_id: 'n1', agents: [] } });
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
