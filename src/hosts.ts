// The systems agents run in (a computer's host, from rostr), in dispatchr's words. They are data: a
// third host is one more entry, and one without an entry keeps its id and the neutral words.

import type { Agent, NodeHost } from './types';

export interface HostLook {
  name: string;
  /** What it calls the place one agent runs in. */
  instance: string;
  /** What an agent's `web` link opens there. */
  web: string;
}

const HOSTS: Record<string, HostLook> = {
  herdr: { name: 'herdr', instance: 'pane', web: 'Web terminal' },
  t3code: { name: 'T3 Code', instance: 'thread', web: 'T3 Code' },
};
const NO_HOST: HostLook = { name: '', instance: 'instance', web: 'Web' };

/** How to word a computer's host; nameless while its client has never connected. */
export function hostLook(host: NodeHost | null | undefined): HostLook {
  if (!host) return NO_HOST;
  return HOSTS[host.type] ?? { name: host.type, instance: 'instance', web: 'Web' };
}

/** A host and its version on a computer ("herdr 0.9.3"), from the versions its client reported; '' without a host. */
export function hostVersion(host: NodeHost | null | undefined, versions: Record<string, unknown> | null | undefined): string {
  if (!host) return '';
  const name = hostLook(host).name, version = versions?.[host.type];
  return typeof version === 'string' && version ? `${name} ${version}` : name;
}

/** Whether rostr starts and restarts agents there, as it does on a computer it has not heard from yet. */
export const launches = (host: NodeHost | null | undefined) => !host || host.can.includes('launch');

/** What rostr can learn of an agent's work on a host (`NodeHost.reads`). */
export type Reading = 'usage' | 'model' | 'effort';

/**
 * Whether that host reports it, as a computer not heard from yet is taken to. Where it does not, that
 * much is unknown of every agent there: never zero spend, never "no effort set". (A host that does may
 * still run kinds of agent that report none.)
 */
export const reports = (host: NodeHost | null | undefined, what: Reading) => !host || host.reads.includes(what);

/**
 * Where the agent runs, as rostr words it (a pane and its name, a thread's title); null while that is not
 * known. The map asks every frame: a plain loop, nothing allocated.
 */
export function runsIn(agent: Pick<Agent, 'channels'>): string | null {
  for (const c of agent.channels) if (c.source === 'observed' && c.state !== 'gone') return c.label;
  return null;
}

// Why a computer retired an agent, by the reason it gave; `it` is what the agent's host calls where it ran.
const RETIRED: Record<string, (it: string) => string> = {
  closed: (it) => `its ${it} was closed`,
  exited: () => 'its program ended',
  expired: () => 'its time ran out',
  worktree_removed: () => 'its worktree was removed',
  settled: (it) => `its ${it} was settled`,
  archived: (it) => `its ${it} was archived`,
  deleted: (it) => `its ${it} was deleted`,
};

/** A retirement's reason in words; one not known here is shown as rostr gave it. */
export const retiredBecause = (reason: string, host: HostLook) => (Object.hasOwn(RETIRED, reason) ? RETIRED[reason](host.instance) : reason);
