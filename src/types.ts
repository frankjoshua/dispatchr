// Shapes of the rostr API responses dispatchr reads (see rostr's openapi.yaml). Only the fields used here.

export type NodeState = 'online' | 'stale' | 'offline' | string;

/** The system a computer's agents run in, as its client last said. */
export interface NodeHost {
  /** `herdr`, `t3code`, …; one dispatchr does not know is shown by this id. */
  type: string;
  /** What rostr can ask of it. Without `launch`, its agents are whatever runs there: rostr never starts one. */
  can: string[];
  /**
   * What rostr learns of an agent's work there: `usage`, `model`, `effort`. One it does not list is never
   * reported from that host: its absence on an agent means unknown, not zero and not "none set".
   */
  reads: string[];
}

export interface RNode {
  id: string;
  name: string;
  versions?: Record<string, string> | null;
  /** null until the computer's client has connected once. */
  host: NodeHost | null;
  accepted_spaces?: string[];
  connected: boolean;
  last_seen_at: string | null;
  state: NodeState;
  agent_count: number;
}

export interface Channel {
  id: string;
  type: string; // observed: 'herdr-pane' | 't3-thread' | … · configured: 'buzz' | …
  source: 'observed' | 'configured' | string;
  /**
   * Where it reaches the agent, in one line rostr writes for display (a pane and its name, a thread's
   * title, a Buzz identity); null until its computer has reported it. Never parsed.
   */
  label: string | null;
  state: string; // ok | attached | detached | pending | failed | gone | unknown
}

// idle | working | blocked | done | exited | unknown (from the agent's host) · missing | disabled | node_offline | retired (rostr)
export type Status = string;

export interface Artifact {
  url: string;
  metadata: Record<string, unknown>;
}

export interface InferenceModel {
  id: string | null;
  provider: string | null;
  source: string;
  reported_at: string | null;
}

export interface InferenceEffort {
  configured: string | null;
  level: string | null;
  source: string;
  reported_at: string | null;
}

/** Last-reported main-session evidence, not a promise about the next request. */
export type Inference = { model: InferenceModel | null; effort: InferenceEffort | null } | null;

export interface Agent {
  id: string;
  space_id: string;
  space_slug: string;
  name: string;
  kind: string;
  profile: string;
  cwd: string;
  workspace_label: string | null;
  session_id: string | null;
  resume: boolean;
  relaunch_on_exit: boolean;
  enabled: boolean;
  tags: string[];
  node_id: string;
  node_name: string;
  notes: string;
  /** The agent's own principal: what reports_to and its events name. */
  principal_id: string;
  created_at: string;
  retired_at: string | null;
  status: Status;
  node_state: NodeState;
  channels: Channel[];
  /**
   * Who the agent reports to: another agent, a person, or `{hidden: true}` when the caller may not see
   * that agent. It describes only; it never grants access.
   */
  reports_to: ReportsTo | null;
  /**
   * Named http(s) links to where the agent runs (`web` → a web terminal on its pane, its thread in
   * T3 Code, …), filled by its computer; `{}` while it runs nowhere.
   */
  links: Record<string, string>;
  /**
   * Display data for the agent, relayed uninterpreted: what its host reports on it (herdr's plugins on
   * its workspace and on its pane, a T3 Code thread's branch and pull request); the same name may come
   * from more than one source. Absent from a rostr older than tokens.
   */
  tokens?: AgentToken[];
  /** Agent-owned output links with opaque metadata; absent from older rostr versions. */
  artifacts?: Artifact[];
  /** Absent on older servers; null when the bound kind/session has no observations. */
  inference?: Inference;
  /** When the agent was last active, from rostr's log; seeds recency before the full log loads. */
  last_active_at?: string | null;
}


export interface AgentToken {
  /** Where rostr read it: `herdr-workspace`, `herdr-pane`, `t3-thread`, … (herdr does not say which plugin wrote it). */
  source: string;
  name: string;
  /** Display text; may carry icon-font glyphs. */
  text: string;
}

export type ReportsTo =
  | { hidden: true }
  | { type: 'person'; principal_id: string; name: string }
  | { type: 'agent'; principal_id: string; agent_id: string; name: string; space: string; retired: boolean };

export interface Space {
  id: string;
  name: string;
  slug: string;
}

/** GET /v1/me, the parts dispatchr shows: who rostr takes the viewer for. */
export interface Me {
  principal: { id: string; name: string; type: string };
  /** Set when that person signed in through Tailscale (rostr's tailnet address). */
  tailscale_login: string | null;
}

export interface RostrEvent {
  seq: number;
  at: string;
  space_id: string | null;
  node_id: string | null;
  agent_id: string | null;
  actor_id: string | null;
  type: string;
  // Per-type payload; read it through the guards in data.ts.
  data: Record<string, unknown>;
}

export type UsageRole = 'main' | 'advisor' | 'subagent' | 'helper';

export interface TokenCounts {
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
  reasoning: number;
}

/** One row of GET /v1/usage: the keys named in `by`, plus the summed counters. */
export interface UsageRow extends TokenCounts {
  agent_id?: string;
  agent?: string;
  space?: string;
  node_id?: string;
  node?: string;
  role?: UsageRole;
  name?: string | null;
  model?: string | null;
  hour?: string;
  session?: string;
  /** USD, the sum of known costs. */
  cost: number;
  cost_complete: boolean;
}

export interface UsagePage {
  from: string;
  to: string;
  by: string[];
  rows: UsageRow[];
}

/** `data` of an `event: usage` frame on /v1/stream: per agent, the change since the last stored values. */
export interface UsageFrame {
  node_id: string;
  agents: (TokenCounts & { agent_id: string; space_id: string; cost: number })[];
}
