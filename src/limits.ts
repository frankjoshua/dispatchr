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
/** Points either side of even use that still count as on pace. */
const PACE_SLACK = 5;
/** Below pace: what is left as a share of what even use would have left. From SLIGHT up is slightly below, under FAR is far below. */
const SLIGHT = 0.75;
const FAR = 0.5;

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

/** What is left against the time left, from room to spare to likely to run out long before the reset. */
export type Pace = 'spare' | 'on' | 'slight' | 'below' | 'far';

export interface WindowReading {
  /** The window reset after it was last read, so its figure belongs to the previous one. */
  rolledOver: boolean;
  /** Share of the limit still unused, 0 to 100. */
  left: number;
  /** Share of the window still to run, 0 to 100. */
  timeLeft: number | null;
  /** What even use would have left by now, 0 to 100; null when the reading is too old to compare. */
  even: number | null;
  pace: Pace | null;
  /** Milliseconds until it resets. */
  resetsIn: number | null;
}

export const isStale = (account: Pick<LimitAccount, 'observed_at'>, now: number) => now - Date.parse(account.observed_at) > STALE_MS;

function paceOf(left: number, even: number): Pace {
  const gap = left - even;
  if (gap > PACE_SLACK) return 'spare';
  if (gap >= -PACE_SLACK) return 'on';
  const share = left / even;
  return share >= SLIGHT ? 'slight' : share >= FAR ? 'below' : 'far';
}

export function readWindow(w: LimitWindow, stale: boolean, now: number): WindowReading {
  const resetsIn = w.resets_at === null ? null : Date.parse(w.resets_at) - now;
  if (resetsIn !== null && resetsIn <= 0) return { rolledOver: true, left: 100, timeLeft: null, even: null, pace: null, resetsIn: null };
  const timeLeft = resetsIn === null || w.duration_ms === null ? null : Math.min(100, (resetsIn / w.duration_ms) * 100);
  const even = stale ? null : timeLeft;
  const left = Math.max(0, 100 - w.used_percent);
  return { rolledOver: false, left, timeLeft, even, resetsIn, pace: even === null ? null : paceOf(left, even) };
}

/** A share left as text; the last bit never rounds down to nothing. */
export const percentLeft = (left: number) => (left > 0 && left < 1 ? '<1%' : `${Math.round(left)}%`);

/** The two largest units: `4d 8h`, `2h 14m`, `12m`. */
export function countdown(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return 'under a minute';
  const d = Math.floor(minutes / 1440), h = Math.floor((minutes % 1440) / 60), m = minutes % 60;
  if (d) return h ? `${d}d ${h}h` : `${d}d`;
  if (h) return m ? `${h}h ${m}m` : `${h}h`;
  return `${m}m`;
}
