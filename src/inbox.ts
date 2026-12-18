// The inbox (GLOSSARY), sorted the way T3 Code sorts its sidebar: agents waiting on you at the top, then the
// Working, Snoozed and Settled shelves. Placement uses rostr's status, a host's `snoozed` token and the
// viewer's alarm rules. dispatchr adds no status of its own.

import { attentionReason } from './attention';
import type { Badge } from './badges';
import type { Agent } from './types';

export const SHELVES = ['working', 'snoozed', 'settled'] as const;
export type Shelf = (typeof SHELVES)[number];
export type Section = 'waiting' | Shelf;

export function sectionOf(a: Agent, badges: readonly Badge[]): Section {
  if (a.status === 'working') return 'working';
  if (attentionReason(a.status, badges)) return 'waiting';
  // T3 Code reports a snoozed thread as idle with this token.
  if (a.status === 'asleep' || a.tokens?.some((t) => t.name === 'snoozed')) return 'snoozed';
  return 'settled';
}

/** Each section newest status change first, ties by name. `since` is in ms. */
export function inboxSections(
  agents: Iterable<Agent>, badgesOf: (a: Agent) => readonly Badge[], since: (a: Agent) => number,
): Record<Section, Agent[]> {
  const out: Record<Section, { a: Agent; at: number }[]> = { waiting: [], working: [], snoozed: [], settled: [] };
  for (const a of agents) out[sectionOf(a, badgesOf(a))].push({ a, at: since(a) });
  const sorted = (list: { a: Agent; at: number }[]) =>
    list.sort((x, y) => y.at - x.at || x.a.name.localeCompare(y.a.name)).map((r) => r.a);
  return { waiting: sorted(out.waiting), working: sorted(out.working), snoozed: sorted(out.snoozed), settled: sorted(out.settled) };
}
