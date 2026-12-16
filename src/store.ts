import { artifactList } from './artifacts';
import { obj, str, tokenList } from './data';
import { filter, filterActive, passes } from './filter';
import type { Agent, Channel, Inference, RNode, RostrEvent, Space, UsageFrame } from './types';
import { nextRun, type Run } from './runs';
import { buildTeams, type Team } from './teams';

/** How the store reads rostr (api.ts implements it over HTTP; main.ts plugs it in). */
export interface RostrSource {
  nodes(): Promise<RNode[]>;
  agents(): Promise<Agent[]>;
  spaces(): Promise<Space[]>;
  /** One page of the log after `since`; `next` is the last seq scanned (resume from it). */
  events(since: number): Promise<{ events: RostrEvent[]; next: number }>;
  /** The live stream from `since`: calls onOpen once connected, then yields until the server closes it. */
  stream(since: number, onOpen: () => void): AsyncIterable<StreamItem>;
}

export type StreamItem = { kind: 'event'; event: RostrEvent } | { kind: 'usage'; frame: UsageFrame };

// Everything dispatchr knows, from rostr only: the snapshot (nodes, agents, spaces), the event log
// paged from the start, then the live stream. Events patch existing records immediately; a debounced
// refetch adds newly seen agents and brings everything back to exactly what rostr says.

export type Conn = 'loading' | 'live' | 'reconnecting' | 'error';

const MAX_EVENTS = 5000;
// The list is cut back to MAX_EVENTS once it is this much over: cutting at every event moves the whole
// list each time, which over a long log on start-up is seconds of work.
const EVENTS_SLACK = 1000;
const REFRESH_DEBOUNCE_MS = 600;
// last_seen_at moves on every node heartbeat without an event; a slow poll keeps "seen …" and the
// heartbeat blink honest.
const POLL_MS = 30_000;
// Events whose `instance_id` is where the agent runs from then on; the others name an instance it left
// or failed to start in.
const BOUND = new Set(['launched', 'resumed', 'adopted', 'agent_restored', 'status_changed', 'links_changed', 'tokens_changed', 'inference_changed']);
/** The instance (a herdr pane, a T3 Code thread, …) the event shows the agent running in. */
const boundInstance = (e: RostrEvent) => (BOUND.has(e.type) ? str(e.data.instance_id) : null);

type ChangeListener = () => void;
type EventListener = (e: RostrEvent) => void;

function delay(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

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
  /** Every computer rostr shows. */
  allNodes = new Map<string, RNode>();
  /** Every live agent rostr shows. */
  all = new Map<string, Agent>();
  /**
   * What the filter lets through (filter.ts): the agents that pass, and the computers with any of them
   * (every computer without a filter). The rest of dispatchr reads these and nothing else, so a
   * filtered-out agent, space or computer is simply not there.
   */
  nodes = new Map<string, RNode>();
  agents = new Map<string, Agent>();
  spaces = new Map<string, Space>();
  events: RostrEvent[] = [];
  /** agent id → the instance the log last showed it running in: when it moves, what was observed of the old one goes. */
  instances = new Map<string, string>();
  /** agent id → time of its last status change. */
  statusSince = new Map<string, string>();
  /**
   * agent id → when it was last active (ms): started or ended a turn, or spent tokens (live frames, and
   * usage.ts from the hourly usage, for agents whose status their host only guesses).
   */
  lastActive = new Map<string, number>();
  /** agent id → its current run (runs.ts): there from when it starts working until it stops for anything but blocked. */
  runs = new Map<string, Run>();
  conn: Conn = 'loading';
  error: string | null = null;
  lastSeq = 0;
  /** True once the event log has been paged to its end: before that, what the log tells is incomplete. */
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

  /** After the filter changed (filter.ts): recompute what is visible and tell everyone. */
  refilter() { this.changed(); }

  /** Whether an event is about something the filter lets through. Events about no agent or computer stay. */
  visible(e: RostrEvent): boolean {
    if (!filterActive()) return true;
    if (e.type === 'schedule_created' || e.type === 'schedule_changed') {
      const slug = this.spaces.get(e.space_id ?? '')?.slug;
      return !filter.spaces.size || (!!slug && filter.spaces.has(slug));
    }
    if (e.agent_id) {
      // The agent itself, not the visible list: that is only rebuilt once this event has been applied.
      const a = this.all.get(e.agent_id);
      if (a) return passes(a);
      // A retired or unseen agent: its space can still be judged, its tags and service cannot.
      const slug = this.spaces.get(e.space_id ?? '')?.slug;
      return !filter.tags.size && !filter.services.size && (!filter.spaces.size || (!!slug && filter.spaces.has(slug)));

    }
    return e.node_id ? this.nodes.has(e.node_id) : true;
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
      await this.loadHistory();
      // What changed while the log was paged is in the log, not in the snapshot taken before it.
      this.scheduleRefresh();
    } catch (err) {
      this.fail(err);
      setTimeout(() => this.start(source), 5000);
      return;
    }
    this.follow();
    setInterval(() => this.refresh().catch((err) => this.fail(err)), POLL_MS);
  }

  private fail(err: unknown) {
    this.conn = 'error';
    this.error = err instanceof Error ? err.message : String(err);
    this.changed();
  }

  async refresh() {
    const started = ++this.refreshStarted;
    const since = this.lastSeq;
    const snapshot = await Promise.all([this.src.nodes(), this.src.agents(), this.src.spaces()]).catch((err) => {
      if (started < this.refreshApplied || this.conn === 'reconnecting') return null;
      throw err;
    });
    // Refetches overlap (debounce, poll, reconnect): a response older than the one applied is dropped.
    if (!snapshot || started < this.refreshApplied) return;
    const [nodes, agents, spaces] = snapshot;
    this.refreshApplied = started;
    const previous = this.all;
    this.allNodes = new Map(nodes.map((n) => [n.id, n]));
    this.all = new Map(agents.filter((a) => !a.retired_at).map((a) => {
      a.artifacts = artifactList(a.artifacts);
      // Seed activity from rostr's snapshot so recently active agents show their characters immediately while history pages.
      if (a.last_active_at) {
        const at = Date.parse(a.last_active_at);
        if (Number.isFinite(at)) this.noteActive(a.id, at);
      }
      return [a.id, a];
    }));

    // Keep live patches delivered while this snapshot was in flight. The events already scheduled
    // a fresh snapshot; unrelated agents can still update during a busy stream.
    if (this.lastSeq > since) {
      const reconciled = new Set<string>();
      for (let i = this.events.length - 1; i >= 0 && this.events[i].seq > since; i--) {
        const { agent_id: id, type } = this.events[i];
        if (!id || reconciled.has(id)) continue;
        reconciled.add(id);
        const patched = previous.get(id);
        if (patched && this.all.has(id)) this.all.set(id, patched);
        else if (type === 'agent_retired') {
          this.all.delete(id);
          this.forget(id);
        }
      }
    }
    // Only agents a snapshot held: a new agent's first events arrive before the snapshot with it.
    for (const id of previous.keys()) if (!this.all.has(id)) this.forget(id);
    this.spaces = new Map(spaces.map((s) => [s.id, s]));
    if (this.streamLive && this.conn === 'error') {
      this.conn = 'live';
      this.error = null;
    }
    this.changed();
  }

  /** Drops what is kept per agent, for one that is gone. */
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

  // ponytail: no "latest N" in the API (API-GAPS.md), so the whole visible log is paged from seq 0.
  // Resumes from lastSeq, so a retry after a failed page records nothing twice.
  private async loadHistory() {
    for (;;) {
      const page = await this.src.events(this.lastSeq);
      for (const e of page.events) this.record(e);
      if (page.next === this.lastSeq) break;
      this.lastSeq = page.next;
    }
    this.historyRead = true;
    this.changed();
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
    this.record(e);
    this.apply(e, before);
    for (const fn of this.eventListeners) fn(e);
    if (e.agent_id || e.node_id) this.scheduleRefresh();
    this.changed();
  }

  /** Records activity at `at` (ms) unless the agent is already known active later. */
  noteActive(id: string, at: number) {
    if (at > (this.lastActive.get(id) ?? -Infinity)) this.lastActive.set(id, at);
  }

  /** Keeps the event and the facts only the log carries (instance, status time, run); a retired agent's are dropped. */
  private record(e: RostrEvent) {
    this.events.push(e);
    if (this.events.length > MAX_EVENTS + EVENTS_SLACK) this.events.splice(0, this.events.length - MAX_EVENTS);
    const d = e.data;
    const id = e.agent_id;
    if (!id) return;
    const instance = boundInstance(e);
    if (instance) this.instances.set(id, instance);
    switch (e.type) {
      case 'status_changed': {
        this.statusSince.set(id, e.at);
        const at = Date.parse(e.at);
        if (d.old === 'working' || d.new === 'working') this.noteActive(id, at);
        const run = nextRun(this.runs.get(id), str(d.new), at);
        if (run) this.runs.set(id, run);
        else this.runs.delete(id);
        break;
      }
      case 'agent_retired':
        this.forget(id);
        break;
    }
  }

  /** Patches the snapshot from a live event so the map moves before the refetch lands. `before`: the instance the agent ran in until this event. */
  private apply(e: RostrEvent, before?: string) {
    const d = e.data;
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
    // Creation/adoption events carry desiredRow, not AgentView (no created_at or node_id).
    // New agents enter through the snapshot refetch; only complete records may reach the scene.
    if (!agent) return;
    // It runs somewhere else now: what was observed of the old instance says nothing about this one. A
    // start counts as a move unless the log showed it in that instance already.
    const instance = boundInstance(e);
    const started = e.type === 'launched' || e.type === 'resumed';
    if (instance && instance !== before && (before || started)) agent.inference = null;
    switch (e.type) {
      case 'agent_retired':
        this.all.delete(agent.id);
        break;
      case 'status_changed': {
        const status = str(d.new);
        if (status) agent.status = status;
        if (status === 'missing') agent.inference = null;
        break;
      }
      case 'exited':
        agent.status = 'exited';
        break;
      case 'session_recorded': {
        const session = str(d.new);
        if (session !== agent.session_id) agent.inference = null;
        agent.session_id = session;
        break;
      }
      case 'inference_changed':
        if (str(d.instance_id) && Object.hasOwn(d, 'new')) agent.inference = inferenceFrom(d.new);
        break;
      case 'address_changed': {
        // Where the agent runs, in rostr's words: the label follows the event, ahead of the refetch.
        const ch = agent.channels.find((c) => c.id === d.channel_id);
        if (ch) ch.label = str(d.label);
        break;
      }
      case 'links_changed':
        // The event carries the whole new set: the map's menu follows the agent's move at once.
        agent.links = Object.fromEntries(Object.entries(obj(d.new)).filter((kv): kv is [string, string] => typeof kv[1] === 'string'));
        break;
      case 'tokens_changed':
        // The whole new set: badges change the moment its host reports, not at the refetch.
        agent.tokens = tokenList(d.new);
        break;
      case 'agent_changed': {
        const changes = obj(d.changes);
        if (Object.hasOwn(changes, 'artifacts')) agent.artifacts = artifactList(obj(changes.artifacts).new);
        if (['kind', 'node_id', 'session_id'].some((key) => Object.hasOwn(changes, key) && obj(changes[key]).old !== obj(changes[key]).new)) agent.inference = null;
        break;
      }
      case 'reports_to_changed': {
        // A new agent target is patched in now; a person or an unseen agent waits for the refetch.
        const next = str(d.new);
        const target = next ? this.agentByPrincipal(next) : undefined;
        if (!next) agent.reports_to = null;
        else if (target) agent.reports_to = { type: 'agent', principal_id: next, agent_id: target.id, name: target.name, space: target.space_slug, retired: false };
        break;
      }
      case 'channel_added': {
        const channelId = str(d.channel_id);
        if (channelId && !agent.channels.some((c) => c.id === channelId)) {
          const ch: Channel = { id: channelId, type: str(d.type) ?? '?', source: 'configured', label: null, state: 'pending' };
          agent.channels = [...agent.channels, ch];
        }
        break;
      }
      case 'channel_removed':
      case 'channel_gone': {
        const gone = agent.channels.find((c) => c.id === d.channel_id);
        agent.channels = agent.channels.filter((c) => c !== gone);
        // Its instance went with it: what was observed there says nothing about the next one.
        if (gone?.source === 'observed') agent.inference = null;
        break;
      }
      default:
        if (e.type.startsWith('channel_')) {
          const to = str(d.to);
          const ch = agent.channels.find((c) => c.id === d.channel_id);
          if (ch && to) ch.state = to;
          // The computer that attaches a channel is the one that names it: the label comes with its state.
          if (ch && Object.hasOwn(d, 'label')) ch.label = str(d.label);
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

  /** The agents reporting directly to `id`, by name. */
  reports(id: string): Agent[] {
    return [...this.agents.values()].filter((a) => this.manager(a)?.id === id).sort((x, y) => x.name.localeCompare(y.name));
  }

  /** `members` as nested teams (teams.ts buildTeams), by who reports to whom on the map. */
  teams(members: Agent[]): Team {
    return buildTeams(members, (a) => this.manager(a));
  }
}

export const store = new Store();
