import { artifactList } from './artifacts';
import { obj, str, tokenList } from './data';
import { filter, filterActive, passes } from './filter';
import { isChannelEvent, type RostrEvent } from './events';
import type { Agent, Channel, EventPage, Inference, RNode, Space, UsageFrame } from './types';
import { nextRun, prependWork, type Run } from './runs';
import { buildTeams, type Team } from './teams';

export interface RostrSource {
  nodes(): Promise<RNode[]>;
  agents(): Promise<Agent[]>;
  spaces(): Promise<Space[]>;
  /** Newest first; `prev` continues backwards, the newest page's `next` starts the stream. */
  events(before?: number): Promise<EventPage>;
  /** The live stream from `since`: calls onOpen once connected, then yields until the server closes it. */
  stream(since: number, onOpen: () => void): AsyncIterable<StreamItem>;
}

export type StreamItem = { kind: 'event'; event: RostrEvent } | { kind: 'usage'; frame: UsageFrame };

export type Conn = 'loading' | 'live' | 'reconnecting' | 'error';

export const FEED_MAX = 300;
const MAX_EVENTS = 5000;
// Trim in batches rather than shifting the whole array on every live event.
const EVENTS_SLACK = 1000;
const REFRESH_DEBOUNCE_MS = 600;
// Heartbeats change last_seen_at without emitting an event.
const POLL_MS = 30_000;
// Events whose `instance_id` is where the agent runs from then on; the others name an instance it left
// or failed to start in.
const BOUND = new Set(['launched', 'resumed', 'adopted', 'agent_restored', 'status_changed', 'links_changed', 'tokens_changed', 'inference_changed']);
const boundInstance = (e: RostrEvent) => BOUND.has(e.type) ? str(e.data.instance_id) ?? str(e.data.pane_id) : null;

function clearBinding(agent: Agent) {
  agent.inference = null;
  agent.current_session = null;
}

type RunCursor = { status: string; at: number; first: boolean };
type ChangeListener = () => void;
type EventListener = (e: RostrEvent) => void;

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The event carries a replacement observation; malformed pieces remain unknown. */
function inferenceFrom(value: unknown): Inference {
  const o = obj(value), m = obj(o.model), e = obj(o.effort);
  const modelSource = str(m.source), effortSource = str(e.source);
  const id = str(m.id), provider = str(m.provider);
  const configured = str(e.configured), level = str(e.level);
  const model = modelSource && (id || provider)
    ? { id, provider, source: modelSource, reported_at: str(m.reported_at) } : null;
  const effort = effortSource && (configured || level)
    ? { configured, level, source: effortSource, reported_at: str(e.reported_at) } : null;
  return model || effort ? { model, effort } : null;
}

class Store {
  allNodes = new Map<string, RNode>();
  all = new Map<string, Agent>();
  // The filtered snapshot. Only a filter can hide a computer with no visible agents.
  nodes = new Map<string, RNode>();
  agents = new Map<string, Agent>();
  spaces = new Map<string, Space>();
  events: RostrEvent[] = [];
  /** agent id → the instance the log last showed it running in: when it moves, what was observed of the old one goes. */
  instances = new Map<string, string>();
  statusSince = new Map<string, string>();
  /** Last activity in ms, from the snapshot, turn transitions and live or hourly usage. */
  lastActive = new Map<string, number>();
  /** agent id → its current run (runs.ts): there from when it starts working until it stops for anything but blocked. */
  runs = new Map<string, Run>();
  conn: Conn = 'loading';
  error: string | null = null;
  lastSeq = 0;
  /** The recent log and the retained stretches of the current runs have been read. */
  historyRead = false;

  private changeListeners = new Set<ChangeListener>();
  private eventListeners = new Set<EventListener>();
  private usageListeners = new Set<(frame: UsageFrame) => void>();
  private openListeners = new Set<() => void>();
  private refreshTimer = 0;
  private changeQueued = false;
  private refreshStarted = 0;
  private refreshApplied = 0;
  private streamLive = false;

  onChange(fn: ChangeListener) { this.changeListeners.add(fn); }
  onEvent(fn: EventListener) { this.eventListeners.add(fn); }
  /** Live usage frames: not in the log, never replayed. */
  onUsage(fn: (frame: UsageFrame) => void) { this.usageListeners.add(fn); }
  /** Each time the stream (re)connects, i.e. after anything ephemeral may have been missed. */
  onOpen(fn: () => void) { this.openListeners.add(fn); }

  private changed() {
    if (this.changeQueued) return;
    this.changeQueued = true;
    queueMicrotask(() => {
      this.changeQueued = false;
      this.applyFilter();
      for (const fn of this.changeListeners) fn();
    });
  }

  private applyFilter() {
    this.agents = new Map([...this.all].filter(([, a]) => passes(a)));
    const used = new Set([...this.agents.values()].map((a) => a.node_id));
    this.nodes = filterActive() ? new Map([...this.allNodes].filter(([id]) => used.has(id))) : new Map(this.allNodes);
  }

  refilter() { this.changed(); }

  visible(e: RostrEvent): boolean {
    if (!filterActive()) return true;
    if (e.type !== 'schedule_created' && e.type !== 'schedule_changed' && e.type !== 'schedule_removed') {
      if (!e.agent_id) return !e.node_id || this.nodes.has(e.node_id);
      // The filtered list has not yet caught up with this event.
      const agent = this.all.get(e.agent_id);
      if (agent) return passes(agent);
      if (filter.tags.size || filter.services.size) return false;
    }
    // Only space grants apply to schedules; only space is known for a departed agent.
    const slug = this.spaces.get(e.space_id ?? '')?.slug;
    return !filter.spaces.size || (!!slug && filter.spaces.has(slug));
  }

  private source: RostrSource | null = null;
  private get src(): RostrSource {
    if (!this.source) throw new Error('store.start(source) has not run');
    return this.source;
  }

  async start(source: RostrSource) {
    this.source = source;
    try {
      await this.refresh();
    } catch (err) {
      this.fail(err);
      setTimeout(() => this.start(source), 5000);
      return;
    }
    return this.loadHistory();
  }

  private fail(err: unknown) {
    this.conn = 'error';
    this.error = err instanceof Error ? err.message : String(err);
    this.changed();
  }

  async refresh() {
    const started = ++this.refreshStarted;
    const seq = this.lastSeq;
    const snapshot = await Promise.all([this.src.nodes(), this.src.agents(), this.src.spaces()]).catch((err) => {
      if (started < this.refreshApplied || this.conn === 'reconnecting') return null;
      throw err;
    });
    // Refetches overlap (debounce, poll, reconnect): a response older than the one applied is dropped.
    if (!snapshot || started < this.refreshApplied) return;
    const [nodes, agents, spaces] = snapshot;
    this.refreshApplied = started;
    // Events delivered while this snapshot was in flight can be newer than it: keep what they patched
    // or retired (each scheduled a fresh snapshot). id → the type of its latest such event.
    const patched = new Map<string, string>();
    for (let i = this.events.length - 1; i >= 0 && this.events[i].seq > seq; i--) {
      const { agent_id: id, type } = this.events[i];
      if (id && !patched.has(id)) patched.set(id, type);
    }
    const previous = this.all;
    this.allNodes = new Map(nodes.map((n) => [n.id, n]));
    this.all = new Map(agents.filter((a) => !a.retired_at && patched.get(a.id) !== 'agent_retired').map((a) => {
      const prior = previous.get(a.id);
      if (prior && patched.has(a.id)) return [a.id, prior];
      a.artifacts = artifactList(a.artifacts);
      const since = this.statusSince.get(a.id);
      if (prior?.status !== a.status || since !== a.status_since) {
        // A new interval of the same status means we missed its end and restart.
        const restart = (!prior || prior.status === a.status) && !!since && Date.parse(since) !== Date.parse(a.status_since);
        this.setStatus(a.id, a.status, a.status_since, restart);
      }
      // Seed activity from rostr's snapshot so recently active agents show their characters immediately while history pages.
      if (a.last_active_at) {
        const at = Date.parse(a.last_active_at);
        if (Number.isFinite(at)) this.noteActive(a.id, at);
      }
      return [a.id, a];
    }));

    // Only agents a snapshot held: a new agent's first events arrive before the snapshot with it.
    for (const id of previous.keys()) if (!this.all.has(id)) this.forget(id);
    this.spaces = new Map(spaces.map((s) => [s.id, s]));
    if (this.streamLive && this.conn === 'error') {
      this.conn = 'live';
      this.error = null;
    }
    this.changed();
  }

  private forget(id: string) {
    this.instances.delete(id);
    this.statusSince.delete(id);
    this.lastActive.delete(id);
    this.runs.delete(id);
  }

  private scheduleRefresh() {
    clearTimeout(this.refreshTimer);
    this.refreshTimer = window.setTimeout(() => this.refresh().catch((err) => this.fail(err)), REFRESH_DEBOUNCE_MS);
  }

  private backfillRun(e: RostrEvent, pending: Map<string, RunCursor>) {
    const id = e.agent_id;
    if (!id) return;
    const cursor = pending.get(id);
    if (!cursor) return;
    if (e.type === 'agent_retired' || e.type === 'exited') pending.delete(id);
    if (e.type !== 'status_changed') return;
    const at = Date.parse(e.at);
    if (at > cursor.at) return;
    if (e.data.new !== cursor.status || (cursor.first && at !== cursor.at)) {
      pending.delete(id);
      return;
    }
    if (!cursor.first && cursor.status === 'working') {
      this.runs.set(id, prependWork(this.runs.get(id), at, cursor.at));
    }
    const old = e.data.old;
    if (old !== 'blocked' && old !== 'working') pending.delete(id);
    else {
      cursor.status = old;
      cursor.at = at;
      cursor.first = false;
    }
  }

  private loadHistory() {
    const recent: RostrEvent[] = [];
    // First find the exact transition into the snapshot status. Only a continuous chain
    // of pauses and resumes can add work before it. Keep one cursor per unfinished run.
    const pending = new Map<string, RunCursor>();
    for (const a of this.all.values()) {
      if (a.status === 'working' || a.status === 'blocked') {
        pending.set(a.id, { status: a.status, at: Date.parse(a.status_since), first: true });
      }
    }

    let before: number | undefined;
    const read = async () => {
      try {
        for (;;) {
          const page = await this.src.events(before);
          if (before === undefined) this.lastSeq = page.next;
          for (const e of page.events) {
            if (recent.length < MAX_EVENTS) recent.push(e);
            if (pending.size) this.backfillRun(e, pending);
          }
          if (page.prev === null) break;
          if (recent.length >= FEED_MAX) {
            // A displayed interval (e.g. after coming online) may have no log transition.
            const oldest = page.events.at(-1);
            if (oldest) {
              const at = Date.parse(oldest.at);
              for (const [id, cursor] of pending) if (cursor.first && cursor.at > at) pending.delete(id);
            }
            if (!pending.size) break;
          }
          before = page.prev;
        }
      } catch (err) {
        this.fail(err);
        setTimeout(read, 5000);
        return;
      }
      this.events = recent.reverse();
      for (const e of this.events) this.record(e, false);
      this.historyRead = true;
      this.changed();
      // The snapshot predates the newest page; the stream covers everything after it.
      this.scheduleRefresh();
      this.follow();
      setInterval(() => this.refresh().catch((err) => this.fail(err)), POLL_MS);
    };
    return read();
  }

  private async follow() {
    let backoff = 1000;
    let reconnected = false;
    for (;;) {
      const opened = () => {
        this.streamLive = true;
        this.conn = 'live';
        this.error = null;
        backoff = 1000;
        this.changed();
        // Anything missed while down: the stream replays from lastSeq; the snapshot is refetched once connected.
        if (reconnected) this.refresh().catch((err) => this.fail(err));
        for (const fn of this.openListeners) fn();
      };
      try {
        for await (const item of this.src.stream(this.lastSeq, opened)) {
          if (item.kind === 'event') this.receive(item.event);
          else {
            const now = Date.now();
            for (const a of item.frame.agents) if (this.all.has(a.agent_id)) this.noteActive(a.agent_id, now);
            for (const fn of this.usageListeners) fn(item.frame);
          }
        }
      } catch (err) {
        this.error = err instanceof Error ? err.message : String(err);
      }
      this.streamLive = false;
      reconnected = true;
      this.conn = 'reconnecting';
      this.changed();
      await delay(backoff);
      backoff = Math.min(backoff * 2, 15_000);
    }
  }

  private receive(e: RostrEvent) {
    if (e.seq <= this.lastSeq) return;
    this.lastSeq = e.seq;
    const before = e.agent_id ? this.instances.get(e.agent_id) : undefined;
    this.events.push(e);
    if (this.events.length > MAX_EVENTS + EVENTS_SLACK) this.events.splice(0, this.events.length - MAX_EVENTS);
    // On reconnect a snapshot can already include later changes than the replay.
    const since = e.agent_id && this.statusSince.get(e.agent_id);
    if (!since || (e.type !== 'status_changed' && e.type !== 'exited') || Date.parse(e.at) >= Date.parse(since)) {
      this.record(e, true);
      this.apply(e, before);
    }
    for (const fn of this.eventListeners) fn(e);
    if (e.agent_id || e.node_id) this.scheduleRefresh();
    this.changed();
  }

  noteActive(id: string, at: number) {
    if (at > (this.lastActive.get(id) ?? -Infinity)) this.lastActive.set(id, at);
  }

  private setStatus(id: string, status: string, since: string, restart = false) {
    this.statusSince.set(id, since);
    const run = nextRun(restart ? undefined : this.runs.get(id), status, Date.parse(since));
    if (run) this.runs.set(id, run);
    else this.runs.delete(id);
  }

  private record(e: RostrEvent, live: boolean) {
    const id = e.agent_id;
    if (!id) return;
    const instance = boundInstance(e);
    if (instance) this.instances.set(id, instance);
    if (e.type === 'status_changed' && (e.data.old === 'working' || e.data.new === 'working')) {
      this.noteActive(id, Date.parse(e.at));
    }
    // A new agent's first events can arrive before its snapshot. Otherwise history
    // must never replace the displayed status or its authoritative start time.
    if (!live && this.all.has(id)) return;
    if (e.type === 'agent_retired') this.forget(id);
    if (e.type === 'exited') this.setStatus(id, 'exited', e.at);
    if (e.type === 'status_changed' && e.data.new) this.setStatus(id, e.data.new, e.at);
  }

  /** Patches the snapshot from a live event so the map moves before the refetch lands. `before`: the instance the agent ran in until this event. */
  private apply(e: RostrEvent, before?: string) {
    const agent = e.agent_id ? this.all.get(e.agent_id) : undefined;
    if (e.type.startsWith('node_')) {
      const node = e.node_id ? this.allNodes.get(e.node_id) : undefined;
      if (!node) return;
      if (e.type === 'node_connected') { node.connected = true; node.state = 'online'; }
      if (e.type === 'node_disconnected') node.connected = false;
      if (e.type === 'node_stale') node.state = 'stale';
      if (e.type === 'node_offline') node.state = 'offline';
      return;
    }
    // Creation events lack a complete AgentView. Wait for the snapshot before showing a new agent.
    if (!agent) return;
    // A start counts as a move unless the log already put this agent in that instance.
    const instance = boundInstance(e);
    const started = e.type === 'launched' || e.type === 'resumed';
    if (instance && instance !== before && (before || started)) clearBinding(agent);
    switch (e.type) {
      case 'agent_retired':
        this.all.delete(agent.id);
        break;
      case 'status_changed':
      case 'exited': {
        const status = e.type === 'exited' ? 'exited' : e.data.new;
        if (!status) break;
        agent.status = status;
        agent.status_since = e.at;
        if (status === 'missing' || status === 'exited' || (e.type === 'status_changed' && e.data.old === 'missing')) clearBinding(agent);
        break;
      }
      case 'session_recorded': {
        const session = e.data.new;
        if (!session || session === agent.session_id) break;
        agent.inference = null;
        if (session !== agent.current_session) agent.current_session = null;
        agent.session_id = session;
        break;
      }
      case 'inference_changed':
        if (instance && e.data.new !== undefined) agent.inference = inferenceFrom(e.data.new);
        break;
      case 'links_changed':
        if (e.data.new) agent.links = Object.fromEntries(Object.entries(e.data.new).filter((kv): kv is [string, string] => typeof kv[1] === 'string'));
        break;
      case 'tokens_changed':
        if (e.data.new) agent.tokens = tokenList(e.data.new);
        break;
      case 'agent_changed': {
        const changes = e.data.changes;
        if (!changes) break;
        if (Object.hasOwn(changes, 'artifacts')) agent.artifacts = artifactList(obj(changes.artifacts).new);
        if (['kind', 'node_id', 'session_id'].some((key) => Object.hasOwn(changes, key) && obj(changes[key]).old !== obj(changes[key]).new)) clearBinding(agent);
        break;
      }
      case 'reports_to_changed': {
        // A new agent target is patched in now; a person or an unseen agent waits for the refetch.
        if (e.data.new === undefined) break;
        const next = e.data.new;
        const target = next ? this.agentByPrincipal(next) : undefined;
        if (!next) agent.reports_to = null;
        else if (target) agent.reports_to = { type: 'agent', principal_id: next, agent_id: target.id, name: target.name, space: target.space_slug, retired: false };
        break;
      }
      default: {
        if (e.type !== 'address_changed' && !isChannelEvent(e)) return;
        const id = e.data.channel_id;
        const channel = agent.channels.find((c) => c.id === id);
        if (e.type === 'channel_added') {
          if (!id || channel) return;
          const added: Channel = { id, type: e.data.type ?? '?', source: 'configured', label: null, state: 'pending' };
          agent.channels = [...agent.channels, added];
        } else if (e.type === 'channel_removed' || e.type === 'channel_gone') {
          agent.channels = agent.channels.filter((c) => c !== channel);
          if (channel?.source === 'observed') clearBinding(agent);
        } else if (channel) {
          // An address change replaces the label; other events may omit it.
          if (e.type !== 'address_changed') channel.state = e.data.to ?? channel.state;
          if (e.type === 'address_changed' || e.data.label !== undefined) channel.label = e.data.label ?? null;
        }
      }
    }
  }

  // ─── derived reads

  agentEvents(agentId: string, limit = 20): RostrEvent[] {
    const out: RostrEvent[] = [];
    for (let i = this.events.length - 1; i >= 0 && out.length < limit; i--) {
      if (this.events[i].agent_id === agentId) out.push(this.events[i]);
    }
    return out;
  }

  agentByPrincipal(principalId: string): Agent | undefined {
    for (const a of this.all.values()) if (a.principal_id === principalId) return a;
    return undefined;
  }

  /** The live agent `a` reports to, if it reports to an agent on the map. */
  manager(a: Agent): Agent | undefined {
    const r = a.reports_to;
    return r && 'type' in r && r.type === 'agent' ? this.agents.get(r.agent_id) : undefined;
  }

  reports(id: string): Agent[] {
    return [...this.agents.values()].filter((a) => this.manager(a)?.id === id).sort((x, y) => x.name.localeCompare(y.name));
  }

  teams(members: Agent[]): Team {
    return buildTeams(members, (a) => this.manager(a));
  }
}

export const store = new Store();
