// How a link names an agent (the `#agent=` in the address bar): by its name, which a person can read
// and type, unless another live agent shares it (a host that names its own agents, like T3 Code with
// its thread titles, lets them), then by its id.

import type { Agent } from './types';

type Named = Pick<Agent, 'id' | 'name'>;

/** What a link to `agent` says, among `all` the live agents. */
export function refOf(agent: Named, all: Iterable<Named>): string {
  for (const other of all) {
    if (other.id !== agent.id && (other.name === agent.name || other.id === agent.name)) return agent.id;
  }
  return agent.name;
}

/** The agent `ref` names among `all`: the one with that id, else the only one with that name. */
export function agentByRef<T extends Named>(ref: string, all: Iterable<T>): T | undefined {
  let named: T | undefined;
  let sharing = 0;
  for (const a of all) {
    if (a.id === ref) return a;
    if (a.name === ref) { named = a; sharing += 1; }
  }
  return sharing === 1 ? named : undefined;
}
