import type { LimitAccount } from './limits';
import type { LimitsSource } from './limits-store';
import type { ScheduleSource } from './schedule-store';
import type { RostrSource, StreamItem } from './store';
import type { Agent, Me, RNode, Space, TokenCounts, UsageFrame, UsageRow } from './types';
import { parseEvent, type RostrEvent } from './events';
import type { UsageSource } from './usage';

type DemoSource = RostrSource & UsageSource & ScheduleSource & LimitsSource & { me(): Promise<Me> };
type WorkState = 'working' | 'blocked' | 'done' | 'idle' | 'asleep' | 'missing' | 'exited';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const TICK_MS = 4_000;
const HISTORY_LIMIT = 300;
const iso = (ms: number) => new Date(ms).toISOString();
const hourOf = (ms: number) => Math.floor(ms / HOUR) * HOUR;

const models = {
  opus: 'claude-opus-5', sonnet: 'claude-sonnet-5', sol: 'gpt-6.1-sol', gpt: 'gpt-6.1-codex',
};

// Name, space, computer, kind, status, minutes since it changed, lead, model, effort, tokens.
const cast: readonly (readonly [
  string, number, number, string, WorkState, number, string | null, keyof typeof models, string,
  ...(readonly [string, string])[],
])[] = [
  ['atlas', 0, 0, 'omp', 'working', 42, null, 'opus', 'max', ['mr_opened', '128']],
  ['juniper', 0, 0, 'claude', 'working', 12, 'atlas', 'sonnet', 'high', ['mr_review', '131']],
  ['rook', 0, 0, 'codex', 'blocked', 6, 'atlas', 'gpt', 'medium', ['mr_failed', '127']],
  ['wren', 0, 0, 'omp', 'done', 3, 'atlas', 'sol', 'xhigh', ['mr_merged', '125']],
  ['pip', 0, 0, 'pi', 'idle', 25, 'atlas', 'opus', 'low'],
  ['feat-dark-mode-868abcd0j', 0, 0, 'omp', 'working', 18, 'juniper', 'sol', 'high', ['mr_opened', '133']],
  ['fix-login-redirect-868abcd1k', 0, 0, 'claude', 'working', 4, 'juniper', 'sonnet', 'medium'],
  ['sable', 1, 0, 'omp', 'working', 55, null, 'opus', 'xhigh'],
  ['orion', 1, 0, 'codex', 'working', 9, 'sable', 'gpt', 'high', ['mr_opened', '12']],
  ['quill', 1, 0, 'claude', 'idle', 48, 'sable', 'sonnet', 'medium'],
  ['tansy', 1, 0, 'pi', 'done', 30, 'sable', 'opus', 'high'],
  ['nim', 1, 0, 'omp', 'asleep', 170, 'sable', 'sol', 'low'],
  ['kestrel', 1, 1, 'omp', 'working', 28, null, 'sol', 'max', ['mr_review', '14']],
  ['echo', 1, 1, 'claude', 'missing', 15, 'kestrel', 'sonnet', 'medium'],
  ['bench', 1, 1, 'codex', 'working', 2, 'kestrel', 'gpt', 'high'],
  ['garden', 2, 1, 'omp', 'working', 36, null, 'opus', 'high'],
  ['budget', 2, 1, 'claude', 'idle', 95, null, 'sonnet', 'low'],
  ['docs', 2, 1, 'pi', 'done', 8, null, 'opus', 'medium', ['mr_merged', '7']],
  ['eval-suite-868abcd2m', 2, 1, 'codex', 'exited', 20, 'garden', 'gpt', 'medium'],
  ['chores', 2, 1, 'omp', 'idle', 400, null, 'sol', 'low'],
];

const seedTokens: TokenCounts = { input: 40_000, output: 9_000, cache_read: 600_000, cache_write: 30_000, reasoning: 4_000 };
const tickTokens: TokenCounts = { input: 1_200, output: 240, cache_read: 6_000, cache_write: 100, reasoning: 80 };
const counters = ['input', 'output', 'cache_read', 'cache_write', 'reasoning'] as const;
const dimensions = { agent: 'agent_id', session: 'session', hour: 'hour', role: 'role', name: 'name', model: 'model' } as const;

function demoLimits(now: number): LimitAccount[] {
  const day = 24 * HOUR;
  const account = { observed_at: iso(now - 2 * MINUTE), nodes: [{ id: 'workstation', name: 'workstation' }] };
  return [
    { ...account, id: 'claude', provider: 'anthropic', label: 's…@example.com', plan: 'Max 20x', state: 'ok', resets_available: 2, windows: [
      { id: '5h', label: '5 hour', tier: null, used_percent: 72, duration_ms: 5 * HOUR, resets_at: iso(now + 2.2 * HOUR) },
      { id: '7d', label: '7 day', tier: null, used_percent: 31, duration_ms: 7 * day, resets_at: iso(now + 3.4 * day) },
    ] },
    { ...account, id: 'gemini', provider: 'google-antigravity', label: 's…@example.com', plan: null, state: 'signed_out', resets_available: null, windows: [] },
    { ...account, id: 'codex', provider: 'openai-codex', label: 'd…@example.com', plan: 'Pro', state: 'ok', resets_available: null, windows: [
      { id: '7d', label: '7 day', tier: null, used_percent: 100, duration_ms: 7 * day, resets_at: iso(now + 1.3 * day) },
    ] },
  ];
}

export function createDemoSource() {
  const now = Date.now();
  const spaces: Space[] = ['Product', 'Research', 'Personal'].map((name) => ({ id: name.toLowerCase(), slug: name.toLowerCase(), name }));
  const nodes: RNode[] = ['workstation', 'studio'].map((name) => ({
    id: name, name, host: { type: 'herdr', can: ['launch'], reads: ['usage', 'model', 'effort'] },
    connected: true, state: 'online', last_seen_at: iso(now), agent_count: 0, versions: { herdr: '1.0.0' },
  }));
  const agents = new Map<string, Agent>();
  const history: RostrEvent[] = [];
  let seq = 0;

  function event(agent: Agent, at: number, type: string, data: Record<string, unknown>): RostrEvent {
    return parseEvent({ seq: 0, at: iso(at), type, node_id: agent.node_id, space_id: agent.space_id, agent_id: agent.id,
      actor_id: null, data: { instance_id: agent.channels[0].id, ...data } })!;
  }

  const firstHour = hourOf(now);
  const seed: UsageRow[] = [];
  const buckets = new Map([[firstHour, seed]]);
  for (const [i, [name, sp, nd, kind, status, age, lead, model, effort, ...tokens]] of cast.entries()) {
    const space = spaces[sp], node = nodes[nd], boss = lead ? agents.get(lead) : undefined;
    const at = now - age * MINUTE;
    const id = `demo-${i + 1}`;
    const agent: Agent = {
      id, name, space_id: space.id, space_slug: space.slug, kind, profile: 'default', cwd: `/work/${name}`,
      workspace_label: name, session_id: `session-${i}`, resume: true, relaunch_on_exit: false, enabled: true, tags: [],
      node_id: node.id, node_name: node.name, notes: '', principal_id: `principal-${i}`, created_at: iso(now - (30 + i) * 24 * HOUR),
      retired_at: null, status, status_since: iso(at), node_state: 'online', links: {},
      current_session: status === 'missing' || status === 'exited' ? null : `session-${i}`,
      channels: [{ id: `pane-${i}`, type: 'herdr-pane', source: 'observed', label: `w${i}:p1 · ${name}`, state: status === 'missing' ? 'gone' : 'ok' }],
      reports_to: boss ? { type: 'agent', principal_id: boss.principal_id, agent_id: boss.id, name: boss.name, space: boss.space_slug, retired: false } : null,
      tokens: tokens.map(([name, text]) => ({ source: 'herdr-pane', name, text })),
      inference: status === 'missing' ? null : {
        model: { id: models[model], provider: model === 'opus' || model === 'sonnet' ? 'anthropic' : 'openai', source: 'session', reported_at: iso(at) },
        effort: { configured: effort, level: null, source: 'session', reported_at: iso(at) },
      },
    };
    agents.set(name, agent);
    node.agent_count++;
    history.push(event(agent, at - 90 * MINUTE, 'launched', {}));
    history.push(event(agent, status === 'working' ? at : at - 20 * MINUTE, 'status_changed', { old: 'idle', new: 'working' }));
    if (status !== 'working') history.push(event(agent, at, 'status_changed', { old: 'working', new: status }));

    const base = { ...seedTokens, agent_id: id, agent: name, session: agent.session_id ?? undefined, hour: iso(firstHour), cost_complete: true };
    seed.push({ ...base, role: 'main', name: null, model: models[model], cost: 0.6 + (i % 7) * 0.9 });
    if (status === 'working' && i % 2 === 0) seed.push({ ...base, role: 'subagent', name: 'scout', model: models.sonnet, cost: 0.2 + (i % 3) * 0.1 });
    if (status === 'working' && i % 4 === 0) seed.push({ ...base, role: 'advisor', name: 'advisor', model: models.sol, cost: 0.15 });
  }
  history.sort((a, b) => a.at.localeCompare(b.at));
  for (const ev of history) ev.seq = ++seq;

  // Same session, new work: rostr publishes spend as a delta and returns it again in the totals.
  function spend(agent: Agent, at: number, cost: number): StreamItem {
    const hour = hourOf(at);
    let rows = buckets.get(hour);
    if (!rows) {
      rows = [];
      buckets.set(hour, rows);
      for (const key of buckets.keys()) if (key <= hour - 24 * HOUR) buckets.delete(key);
    }
    const delta = { agent_id: agent.id, space_id: agent.space_id, cost, ...tickTokens };
    const existing = rows.find((r) => r.agent_id === agent.id && r.role === 'main');
    if (existing) {
      existing.cost += cost;
      for (const key of counters) existing[key] += delta[key];
    } else {
      rows.push({ ...tickTokens, agent_id: agent.id, agent: agent.name, session: agent.session_id ?? undefined, hour: iso(hour),
        cost_complete: true, cost, role: 'main', name: null, model: agent.inference?.model?.id });
    }
    const frame: UsageFrame = { node_id: agent.node_id, agents: [delta] };
    return { kind: 'usage', frame };
  }

  const atlas = agents.get('atlas')!;
  const rook = agents.get('rook')!;
  const wren = agents.get('wren')!;
  const steps = [
    [rook, 'working'], [wren, 'working'], [rook, 'done'], [wren, 'blocked'],
    [rook, 'working'], [wren, 'working'], [rook, 'blocked'], [wren, 'done'],
  ] as const;
  let step = 0;

  return {
    async nodes() {
      const last_seen_at = iso(Date.now());
      return nodes.map((n) => ({ ...n, last_seen_at }));
    },
    async spaces() { return spaces; },
    async agents() { return Array.from(agents.values(), (a) => ({ ...a })); },
    async me() { return { principal: { id: 'demo', name: 'Demo visitor', type: 'person' }, tailscale_login: null }; },
    async schedules() { return { state: 'ready', schedules: [] }; },
    async limits() { return { state: 'ready', accounts: demoLimits(Date.now()) }; },
    async events(before?: number) {
      const events = history.filter((e) => before === undefined || e.seq < before).reverse();
      return { events, next: events[0]?.seq ?? 0, prev: null };
    },
    async *stream(since, onOpen): AsyncGenerator<StreamItem, void> {
      onOpen();
      for (const ev of history) if (ev.seq > since) yield { kind: 'event', event: ev };
      for (;;) {
        const { promise, resolve } = Promise.withResolvers<void>();
        setTimeout(resolve, TICK_MS);
        await promise;
        const [agent, status] = steps[step];
        step = (step + 1) % steps.length;
        const at = Date.now();
        const ev = event(agent, at, 'status_changed', { old: agent.status, new: status });
        agent.status = status;
        agent.status_since = ev.at;
        ev.seq = ++seq;
        history.push(ev);
        if (history.length > HISTORY_LIMIT) history.shift();
        yield { kind: 'event', event: ev };
        yield spend(atlas, at, 0.04);
        if (status === 'working') yield spend(agent, at, 0.07);
      }
    },
    async usage({ from = iso(0), to = iso(Date.now()), agent, by }) {
      const groups = by.split(',');
      const keys = groups.filter((group): group is keyof typeof dimensions => Object.hasOwn(dimensions, group))
        .map((group) => dimensions[group]);
      const rows = new Map<string, UsageRow>();
      const start = Date.parse(from), end = Date.parse(to);
      for (const [hour, bucket] of buckets) {
        if (hour < start || hour >= end) continue;
        for (const row of bucket) {
          if (agent && row.agent_id !== agent && row.agent !== agent) continue;
          const key = JSON.stringify(keys.map((field) => row[field]));
          let total = rows.get(key);
          if (!total) {
            total = { input: 0, output: 0, cache_read: 0, cache_write: 0, reasoning: 0, cost: 0, cost_complete: true };
            Object.assign(total, Object.fromEntries(keys.map((field) => [field, row[field]])));
            if (groups.includes('agent')) total.agent = row.agent;
            rows.set(key, total);
          }
          total.cost += row.cost;
          for (const field of counters) total[field] += row[field];
        }
      }
      return { rows: [...rows.values()], by: groups, from, to, next: null };
    },
  } satisfies DemoSource;
}
