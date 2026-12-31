import { describe, expect, it } from 'vitest';
import { countdown, isStale, parseAccount, percentLeft, readWindow, STALE_MS, type LimitWindow } from './limits';

const now = Date.parse('2026-06-01T12:00:00Z');
const DAY = 86_400_000;
const week = (used: number, daysLeft: number | null, overrides: Partial<LimitWindow> = {}): LimitWindow => ({
  id: '7d', label: '7 day', tier: null, used_percent: used, duration_ms: 7 * DAY,
  resets_at: daysLeft === null ? null : new Date(now + daysLeft * DAY).toISOString(), ...overrides,
});

describe('reading a window', () => {
  it.each([
    [44, 'spare'], [45, 'on'], [55, 'on'], [56, 'slight'], [62, 'slight'], [63, 'below'], [75, 'below'], [76, 'far'], [100, 'far'],
  ] as const)('calls %i%% used at half time %s', (used, pace) => {
    expect(readWindow(week(used, 3.5), false, now)).toMatchObject({ even: 50, timeLeft: 50, left: 100 - used, pace });
  });

  it('judges a shortfall by what should be left, so a nearly spent limit is far below pace late in the window too', () => {
    expect(readWindow(week(98, 1.4), false, now).pace).toBe('far');
    expect(readWindow(week(98, 0.1), false, now).pace).toBe('on');
  });

  it('has nothing left at 100% and beyond, and something just before', () => {
    expect([99.9, 100, 130].map((used) => percentLeft(readWindow(week(used, 1), false, now).left))).toEqual(['<1%', '0%', '0%']);
  });

  it('drops the old figure once the window has reset', () => {
    expect(readWindow(week(100, 0), false, now)).toMatchObject({ rolledOver: true, pace: null });
    expect(readWindow(week(100, -1), false, now).rolledOver).toBe(true);
  });

  it('makes no pace claim from an old reading or an unknown length or reset', () => {
    expect(readWindow(week(5, 3.5), true, now)).toMatchObject({ timeLeft: 50, even: null, pace: null });
    expect(readWindow(week(5, 3.5, { duration_ms: null }), false, now)).toMatchObject({ timeLeft: null, pace: null, resetsIn: 3.5 * DAY });
    expect(readWindow(week(5, null), false, now)).toMatchObject({ rolledOver: false, timeLeft: null, pace: null, resetsIn: null });
  });

  it('never shows more than the whole window left when the clocks disagree', () => {
    expect(readWindow(week(0, 7.1), false, now)).toMatchObject({ timeLeft: 100, even: 100 });
  });
});

it('goes stale only past the threshold', () => {
  const at = (age: number) => ({ observed_at: new Date(now - age).toISOString() });
  expect(isStale(at(STALE_MS), now)).toBe(false);
  expect(isStale(at(STALE_MS + 1), now)).toBe(true);
});

it.each([
  [30_000, 'under a minute'], [12 * 60_000, '12m'], [2 * 3_600_000 + 14 * 60_000, '2h 14m'],
  [3 * 3_600_000, '3h'], [4 * DAY + 8 * 3_600_000 + 60_000, '4d 8h'], [2 * DAY + 60_000, '2d'],
])('counts down %i ms as %s', (ms, text) => { expect(countdown(ms)).toBe(text); });

describe('parsing an account', () => {
  const raw = {
    id: 'a1', provider: 'anthropic', label: 'j…@example.com', plan: 'Max', state: 'ok', observed_at: '2026-06-01T12:00:00Z',
    resets_available: 2, nodes: [{ id: 'n1', name: 'workstation' }], windows: [week(8, 4)],
  };

  it('keeps a well-formed account whole', () => { expect(parseAccount(raw)).toEqual(raw); });

  it('drops only the malformed windows', () => {
    const windows = [week(8, 4), null, { ...week(1, 1), used_percent: 'lots' }, { ...week(1, 1), used_percent: -1 }];
    expect(parseAccount({ ...raw, windows })?.windows).toEqual([week(8, 4)]);
  });

  it('refuses an account without an identity or reading time, and never trusts an unknown state', () => {
    expect(parseAccount({ ...raw, id: undefined })).toBeNull();
    expect(parseAccount({ ...raw, observed_at: 'yesterday' })).toBeNull();
    expect(parseAccount({ ...raw, state: 'paused' })?.state).toBe('unavailable');
  });
});
