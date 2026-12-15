import { ApiError, get } from './http';
import type { UsagePage } from './types';
import type { UsageQuery } from './usage';

export async function fetchUsage(q: UsageQuery): Promise<UsagePage | null> {
  const params = new URLSearchParams({ limit: '10000' });
  for (const [key, value] of Object.entries(q)) if (value !== undefined) params.set(key, value);
  let restarted = false;
  for (;;) {
    try {
      const result = await get<UsagePage>(`/v1/usage?${params}`);
      while (result.next !== null) {
        if (typeof result.next !== 'string' || !result.next || result.next === params.get('cursor')) {
          throw new Error('Invalid usage cursor');
        }
        params.set('cursor', result.next);
        const page = await get<UsagePage>(`/v1/usage?${params}`);
        result.rows.push(...page.rows);
        result.next = page.next;
      }
      return result;
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      if (err.status === 404) return null;
      // A rostr restart expires outstanding cursors. Discard the partial answer and start over once.
      if (restarted || !params.has('cursor') || err.status !== 400 || err.code !== 'bad_request') throw err;
      params.delete('cursor');
      restarted = true;
    }
  }
}
