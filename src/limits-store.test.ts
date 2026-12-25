import { expect, it } from 'vitest';
import type { LimitAccount } from './limits';
import { Limits, type LimitsSnapshot } from './limits-store';

const account: LimitAccount = {
  id: 'a1', provider: 'anthropic', label: null, plan: null, state: 'ok', observed_at: '2026-06-01T12:00:00Z',
  resets_available: null, nodes: [], windows: [],
};

it('keeps the last accounts through a failed refresh, and drops them when access ends', async () => {
  let next: () => LimitsSnapshot = () => ({ state: 'ready', accounts: [account] });
  const source = { limits: async () => next() };
  const limits = new Limits();
  await limits.refresh(source);
  expect(limits.accounts).toEqual([account]);
  next = () => { throw new Error('offline'); };
  await limits.refresh(source);
  expect(limits).toMatchObject({ state: 'ready', accounts: [account], error: 'offline' });
  next = () => ({ state: 'forbidden' });
  await limits.refresh(source);
  expect(limits).toMatchObject({ state: 'forbidden', accounts: [], error: null });
});
