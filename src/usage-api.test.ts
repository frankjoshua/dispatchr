import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchUsage } from './usage-api';

const query = { by: 'agent,session', agent: 'one & two', from: '2026-10-19T00:00:00Z', to: '2026-10-20T00:00:00Z' };
const page = (costs: number[], next: string | null) => ({
  from: query.from, to: query.to, by: query.by.split(','), next,
  rows: costs.map((cost) => ({ agent_id: 'one', session: `session-${cost}`, cost, cost_complete: true,
    input: 0, output: 0, cache_read: 0, cache_write: 0, reasoning: 0 })),
});
const error = (status: number, code: string) => Response.json({ error: code }, { status });

function serve(...responses: Response[]) {
  const requests: Record<string, string>[] = [];
  vi.stubGlobal('fetch', async (path: string) => {
    const url = new URL(path, 'https://example.test');
    expect(url.pathname).toBe('/v1/usage');
    requests.push(Object.fromEntries(url.searchParams));
    const response = responses.shift();
    if (!response) throw new Error('Unexpected extra usage request');
    return response;
  });
  return requests;
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('fetchUsage', () => {
  it('reads both pages, retaining the filters and encoding the opaque cursor', async () => {
    const cursor = 'a+b/c?d=e&f#%';
    const requests = serve(Response.json(page([2], cursor)), Response.json(page([3], null)));
    expect(await fetchUsage(query)).toEqual(page([2, 3], null));
    expect(requests).toEqual([{ ...query, limit: '10000' }, { ...query, limit: '10000', cursor }]);
  });

  it('continues past an empty page without supplying an omitted time window', async () => {
    const requests = serve(Response.json(page([], 'more')), Response.json(page([3], null)));
    expect(await fetchUsage({ by: query.by })).toEqual(page([3], null));
    expect(requests[1]).toEqual({ by: query.by, limit: '10000', cursor: 'more' });
  });

  it('rejects a non-advancing cursor instead of repeatedly appending the same page', async () => {
    const requests = serve(Response.json(page([1], 'stuck')), Response.json(page([2], 'stuck')));
    await expect(fetchUsage(query)).rejects.toThrow('Invalid usage cursor');
    expect(requests).toHaveLength(2);
  });

  it('discards partial results on a 404', async () => {
    serve(Response.json(page([1], 'next')), error(404, 'not_found'));
    expect(await fetchUsage(query)).toBeNull();
  });

  it('starts from scratch when a cursor expires, without counting the first page twice', async () => {
    const requests = serve(Response.json(page([1], 'expired')), error(400, 'bad_request'),
      Response.json(page([2], 'fresh')), Response.json(page([3], null)));
    expect(await fetchUsage(query)).toEqual(page([2, 3], null));
    expect(requests.map((r) => r.cursor)).toEqual([undefined, 'expired', undefined, 'fresh']);
  });

  it('propagates a second invalid cursor', async () => {
    serve(Response.json(page([1], 'old')), error(400, 'bad_request'), Response.json(page([2], 'new')), error(400, 'bad_request'));
    await expect(fetchUsage(query)).rejects.toMatchObject({ status: 400, code: 'bad_request' });
  });

  it('does not retry a bad query or another error while paging', async () => {
    serve(error(400, 'bad_request'));
    await expect(fetchUsage(query)).rejects.toMatchObject({ status: 400, code: 'bad_request' });
    serve(Response.json(page([1], 'more')), error(400, 'too_many_rows'));
    await expect(fetchUsage(query)).rejects.toMatchObject({ status: 400, code: 'too_many_rows' });
  });
});
