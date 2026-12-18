import { store } from './store';
import type { TokenCounts, UsageFrame, UsagePage, UsageRole, UsageRow } from './types';

export type UsageQuery = { by: string; from?: string; to?: string; agent?: string };

export interface UsageSource {
  /** All matching groups, or null if the usage API is unavailable. */
  usage(q: UsageQuery): Promise<UsagePage | null>;
}

// Stream deltas update totals immediately. Only a refetch can split them by role and model.

export const ROLES: UsageRole[] = ['main', 'advisor', 'subagent', 'helper'];
const EPOCH = '1970-01-01T00:00:00.000Z';
const RECENT_MS = 7 * 86_400_000;
const RESYNC_MS = 15_000; // after live frames, refetch the exact split this long after the first one
const RATE_MS = 5 * 60_000; // the live counter's window
const HOUR_MS = 3_600_000;

export interface Spend {
  /** USD, known costs only. */
  cost: number;
  /** False when some of it had no known price: show as "at least". */
  complete: boolean;
  tokens: number;
}

export interface AgentUsage extends Spend {
  session: string;
  kinds: TokenCounts;
  roles: Map<UsageRole, Spend & { names: Map<string, Spend> }>;
  models: Map<string, Spend>;
}

const tokensOf = (c: TokenCounts) => c.input + c.output + c.cache_read + c.cache_write + c.reasoning;
const blankSpend = (): Spend => ({ cost: 0, complete: true, tokens: 0 });
const blank = (session: string): AgentUsage => ({
  ...blankSpend(), session, kinds: { input: 0, output: 0, cache_read: 0, cache_write: 0, reasoning: 0 }, roles: new Map(), models: new Map(),
});
function addTo(s: Spend, cost: number, tokens: number, complete: boolean) {
  s.cost += cost;
  s.tokens += tokens;
  s.complete &&= complete;
}

function addUsage(u: AgentUsage, counts: TokenCounts & { cost: number }, complete: boolean) {
  const tokens = tokensOf(counts);
  addTo(u, counts.cost, tokens, complete);
  for (const k of Object.keys(u.kinds) as (keyof TokenCounts)[]) u.kinds[k] += counts[k];
  return tokens;
}

function group(totals: Map<string, Spend>, key: string): Spend {
  let total = totals.get(key);
  if (!total) totals.set(key, (total = blankSpend()));
  return total;
}
export interface Helper { role: 'subagent' | 'advisor'; name: string }

/** agent id → its subagents and advisors in `rows` (usage by agent, role, name), busiest first. */
export function helpersOf(rows: UsageRow[]): Map<string, Helper[]> {
  const out = new Map<string, (Helper & { tokens: number })[]>();
  for (const r of rows) {
    if (!r.agent_id || !r.name || (r.role !== 'subagent' && r.role !== 'advisor')) continue;
    const list = out.get(r.agent_id) ?? [];
    list.push({ role: r.role, name: r.name, tokens: tokensOf(r) });
    out.set(r.agent_id, list);
  }
  return new Map([...out].map(([id, list]) => [id, list.sort((a, b) => b.tokens - a.tokens).map(({ role, name }) => ({ role, name }))]));
}

class Usage {
  state: 'loading' | 'ready' | 'unavailable' = 'loading';
  agents = new Map<string, AgentUsage>();
  /** Cost per hour of the watched agent's current session, oldest first, the last entry being this hour. */
  hours: number[] = [];
  watched: string | null = null;
  /** agent id → the subagents and advisors it ran this hour or last (refreshed with the rest). */
  helpers = new Map<string, Helper[]>();
  private recent: { at: number; cost: number; agent: string }[] = [];
  private changeListeners = new Set<() => void>();
  private frameListeners = new Set<(agentId: string, cost: number, tokens: number) => void>();
  private resyncTimer = 0;
  private refreshId = 0;
  private hoursId = 0;
  private source: UsageSource | null = null;
  private get src(): UsageSource {
    if (!this.source) throw new Error('usage.start(source) has not run');
    return this.source;
  }

  onChange(fn: () => void) { this.changeListeners.add(fn); }
  onFrame(fn: (agentId: string, cost: number, tokens: number) => void) { this.frameListeners.add(fn); }
  private changed() { for (const fn of this.changeListeners) fn(); }

  start(source: UsageSource) {
    this.source = source;
    store.onOpen(() => this.refresh());
    store.onUsage((f) => this.apply(f));
    store.onChange(() => this.syncSessions());
    store.onEvent((e) => {
      if (['agent_created', 'adopted', 'agent_retired', 'agent_restored'].includes(e.type)) this.resync(1000);
    });
  }

  /** A poll can discover a new binding without any event or new usage. */
  private syncSessions() {
    let changed = false;
    for (const [id, u] of this.agents) {
      if (store.all.get(id)?.current_session === u.session) continue;
      this.agents.delete(id);
      if (this.watched === id) this.hours = [];
      changed = true;
    }
    if (changed) this.recent = this.recent.filter((r) => this.agents.has(r.agent));
    for (const a of store.all.values()) {
      if (!a.current_session || this.agents.has(a.id)) continue;
      this.agents.set(a.id, blank(a.current_session));
      changed = true;
    }
    if (changed && this.refreshId) {
      this.changed();
      this.refresh();
    }
  }

  total(): Spend {
    const t = blankSpend();
    for (const [id, u] of this.agents) if (store.agents.has(id)) addTo(t, u.cost, u.tokens, u.complete);
    return t;
  }

  share(agentId: string, total = this.total().cost): number {
    return total > 0 ? (this.agents.get(agentId)?.cost ?? 0) / total : 0;
  }

  /** Cost seen in live frames over the last five minutes, for the agents on the map. */
  rate(): number {
    const cut = Date.now() - RATE_MS;
    this.recent = this.recent.filter((r) => r.at >= cut);
    return this.recent.reduce((n, r) => n + (store.agents.has(r.agent) ? r.cost : 0), 0);
  }

  watch(agentId: string | null) {
    this.watched = agentId;
    this.hours = [];
    if (agentId) this.loadHours(agentId);
  }

  async refresh() {
    clearTimeout(this.resyncTimer);
    this.resyncTimer = 0;
    const request = ++this.refreshId;
    try {
      const now = Date.now();
      const [recent, totals, crew] = await Promise.all([
        this.src.usage({ from: new Date(now - RECENT_MS).toISOString(), by: 'agent,hour' }),
        this.src.usage({ from: EPOCH, by: 'agent,session,role,name,model' }),
        this.src.usage({ from: new Date(Math.floor(now / HOUR_MS) * HOUR_MS - HOUR_MS).toISOString(), by: 'agent,role,name' }),
      ]);
      if (request !== this.refreshId) return;
      if (!recent || !totals) {
        this.state = 'unavailable'; // recency still has last_active_at and status changes
        this.changed();
        return;
      }
      // Hourly spend can be the only evidence of activity. Never mark activity in the future.
      for (const r of recent.rows) if (r.agent_id && r.hour && store.all.has(r.agent_id)) store.noteActive(r.agent_id, Math.min(now, Date.parse(r.hour) + HOUR_MS));
      const next = new Map<string, AgentUsage>();
      for (const a of store.all.values()) if (a.current_session) next.set(a.id, blank(a.current_session));
      for (const r of totals.rows) {
        const u = r.agent_id ? next.get(r.agent_id) : undefined;
        if (!u || r.session !== u.session) continue;
        const tokens = addUsage(u, r, r.cost_complete);
        const role = r.role ?? 'main';
        const rs = u.roles.get(role) ?? { ...blankSpend(), names: new Map<string, Spend>() };
        addTo(rs, r.cost, tokens, r.cost_complete);
        u.roles.set(role, rs);
        if (r.name) addTo(group(rs.names, r.name), r.cost, tokens, r.cost_complete);
        addTo(group(u.models, r.model ?? 'unknown model'), r.cost, tokens, r.cost_complete);
      }
      this.agents = next;
      this.helpers = helpersOf(crew?.rows ?? []);
      this.state = 'ready';
      if (this.watched) await this.loadHours(this.watched, false);
    } catch (err) {
      console.warn('usage refresh failed', err);
    }
    this.changed();
  }

  private async loadHours(agentId: string, notify = true) {
    const request = ++this.hoursId;
    const u = this.agents.get(agentId);
    if (!u) return;
    const thisHour = Math.floor(Date.now() / HOUR_MS) * HOUR_MS;
    const page = await this.src.usage({ agent: agentId, from: new Date(thisHour - 23 * HOUR_MS).toISOString(), by: 'agent,session,hour' }).catch(() => null);
    if (request !== this.hoursId || this.watched !== agentId || this.agents.get(agentId) !== u || store.all.get(agentId)?.current_session !== u.session) return;
    const hours = Array.from({ length: 24 }, () => 0);
    for (const r of page?.rows ?? []) {
      if (r.agent_id !== agentId || r.session !== u.session || !r.hour) continue;
      const i = 23 - Math.round((thisHour - Date.parse(r.hour)) / HOUR_MS);
      if (i >= 0 && i < 24) hours[i] += r.cost;
    }
    this.hours = hours;
    if (notify) this.changed();
  }

  private apply(frame: UsageFrame) {
    const at = Date.now();
    const cut = at - RATE_MS;
    if (this.recent.length && this.recent[0].at < cut) {
      this.recent = this.recent.filter((r) => r.at >= cut);
    }
    for (const d of frame.agents) {
      // A frame names only an agent. It cannot establish or restore a session.
      const u = this.agents.get(d.agent_id);
      if (!u || u.session !== store.all.get(d.agent_id)?.current_session) continue;
      const tokens = addUsage(u, d, true);
      if (d.agent_id === this.watched && this.hours.length) this.hours[23] += d.cost;
      this.recent.push({ at, cost: d.cost, agent: d.agent_id });
      for (const fn of this.frameListeners) fn(d.agent_id, d.cost, tokens);
    }
    if (!this.resyncTimer) this.resync(RESYNC_MS);
    this.changed();
  }

  private resync(ms: number) {
    clearTimeout(this.resyncTimer);
    this.resyncTimer = window.setTimeout(() => this.refresh(), ms);
  }
}

export const usage = new Usage();
