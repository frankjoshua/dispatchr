import { isObj, str } from './data';

/** One allowance a provider enforces on an account, e.g. its 7-day window. */
export interface LimitWindow {
  id: string;
  label: string;
  /** The model or tier the window covers; null when it covers the whole account. */
  tier: string | null;
  /** May pass 100 when the provider counts overage. */
  used_percent: number;
  duration_ms: number | null;
  resets_at: string | null;
}

export type LimitAccountState = 'ok' | 'signed_out' | 'unavailable';

export interface LimitAccount {
  id: string;
  provider: string;
  label: string | null;
  plan: string | null;
  state: LimitAccountState;
  observed_at: string;
  /** Resets the account can still spend; null when the provider has none. */
  resets_available: number | null;
  nodes: { id: string; name: string }[];
  windows: LimitWindow[];
}

/** Computers read limits every few minutes; past this a reading no longer says how use is pacing. */
export const STALE_MS = 30 * 60_000;
/** Points of use either side of even use that still count as on pace. */
const PACE_SLACK = 5;

const time = (v: unknown) => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : null);

function parseWindow(raw: unknown): LimitWindow | null {
  if (!isObj(raw)) return null;
  const id = str(raw.id), label = str(raw.label), used = raw.used_percent, duration = raw.duration_ms;
  if (!id || !label || typeof used !== 'number' || !Number.isFinite(used) || used < 0) return null;
  return {
    id, label, tier: str(raw.tier), used_percent: used, resets_at: time(raw.resets_at),
    duration_ms: typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? duration : null,
  };
}

/** An account as rostr reports it, or null when it lacks what the panel needs. */
export function parseAccount(raw: unknown): LimitAccount | null {
  if (!isObj(raw)) return null;
  const id = str(raw.id), provider = str(raw.provider), observed = time(raw.observed_at), resets = raw.resets_available;
  if (!id || !provider || !observed) return null;
  return {
    id, provider, label: str(raw.label), plan: str(raw.plan), observed_at: observed,
    state: raw.state === 'ok' || raw.state === 'signed_out' ? raw.state : 'unavailable',
    resets_available: typeof resets === 'number' && Number.isSafeInteger(resets) && resets >= 0 ? resets : null,
    nodes: (Array.isArray(raw.nodes) ? raw.nodes : []).flatMap((n) => {
      const nodeId = isObj(n) && str(n.id), name = isObj(n) && str(n.name);
      return nodeId && name ? [{ id: nodeId, name }] : [];
    }),
    windows: (Array.isArray(raw.windows) ? raw.windows : []).map(parseWindow).filter((w) => w !== null),
  };
}

export type Pace = 'ahead' | 'on' | 'under';

export interface WindowReading {
  /** The window reset after it was last read, so its figure belongs to the previous one. */
  rolledOver: boolean;
  full: boolean;
  /** Share of the window still to run, 0 to 100. */
  timeLeft: number | null;
  /** Where even use would stand by now, 0 to 100; null when the reading is too old to compare. */
  even: number | null;
  pace: Pace | null;
  /** Milliseconds until it resets. */
  resetsIn: number | null;
}

export const isStale = (account: Pick<LimitAccount, 'observed_at'>, now: number) => now - Date.parse(account.observed_at) > STALE_MS;

export function readWindow(w: LimitWindow, stale: boolean, now: number): WindowReading {
  const left = w.resets_at === null ? null : Date.parse(w.resets_at) - now;
  if (left !== null && left <= 0) return { rolledOver: true, full: false, timeLeft: null, even: null, pace: null, resetsIn: null };
  const timeLeft = left === null || w.duration_ms === null ? null : Math.min(100, (left / w.duration_ms) * 100);
  const even = timeLeft === null || stale ? null : 100 - timeLeft;
  const gap = even === null ? 0 : w.used_percent - even;
  return {
    rolledOver: false, full: w.used_percent >= 100, timeLeft, even, resetsIn: left,
    pace: even === null ? null : gap > PACE_SLACK ? 'ahead' : gap < -PACE_SLACK ? 'under' : 'on',
  };
}

/** The two largest units: `4d 8h`, `2h 14m`, `12m`. */
export function countdown(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return 'under a minute';
  const d = Math.floor(minutes / 1440), h = Math.floor((minutes % 1440) / 60), m = minutes % 60;
  if (d) return h ? `${d}d ${h}h` : `${d}d`;
  if (h) return m ? `${h}h ${m}m` : `${h}h`;
  return `${m}m`;
}
