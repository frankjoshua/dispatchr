import { serviceById, serviceOf } from './service';
import type { Agent } from './types';

// What the viewer focuses on, remembered per browser: agents in any of the chosen spaces, with any of
// the chosen tags, and on any of the chosen services (each active group intersects). Nothing chosen in a
// group means that group lets all through. Everything else in dispatchr acts as if a filtered-out agent
// did not exist (see store.ts).

const KEY = 'dispatchr.filter';

export const filter = { spaces: new Set<string>(), tags: new Set<string>(), services: new Set<string>() };

function load() {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    const o = typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {};
    const strings = (x: unknown) => (Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string' && s.trim() !== '') : []);
    filter.spaces = new Set(strings(o.spaces));
    filter.tags = new Set(strings(o.tags));
    // A previously unknown provider may now belong to a named service.
    filter.services = new Set(strings(o.services).map((id) => serviceById(id).id).filter(Boolean));
  } catch { /* nothing remembered */ }
}
load();

export const filterActive = () => filter.spaces.size > 0 || filter.tags.size > 0 || filter.services.size > 0;

/** Whether the agent passes the filter. `spaces` holds space slugs; `services` holds canonical service ids. */
export function passes(a: Agent): boolean {
  if (filter.spaces.size && !filter.spaces.has(a.space_slug)) return false;
  if (filter.tags.size && !a.tags.some((t) => filter.tags.has(t))) return false;
  if (filter.services.size) {
    const svc = serviceOf(a);
    if (!svc || !filter.services.has(svc.id)) return false;
  }
  return true;
}

/**
 * Every space (by slug), tag and service among the agents with how many carry each, and any chosen one
 * that none carries now (at 0, so it can still be cleared).
 */
export function facets(
  agents: Iterable<Agent>,
  chosen: Readonly<typeof filter>,
): { spaces: Map<string, number>; tags: Map<string, number>; services: Map<string, number> } {
  const spaces = new Map<string, number>(), tags = new Map<string, number>(), services = new Map<string, number>();
  for (const a of agents) {
    spaces.set(a.space_slug, (spaces.get(a.space_slug) ?? 0) + 1);
    for (const t of a.tags) tags.set(t, (tags.get(t) ?? 0) + 1);
    const svc = serviceOf(a);
    if (svc) services.set(svc.id, (services.get(svc.id) ?? 0) + 1);
  }
  for (const s of chosen.spaces) if (!spaces.has(s)) spaces.set(s, 0);
  for (const t of chosen.tags) if (!tags.has(t)) tags.set(t, 0);
  for (const sv of chosen.services) if (!services.has(sv)) services.set(sv, 0);
  return { spaces, tags, services };
}

export function saveFilter() {
  try {
    localStorage.setItem(KEY, JSON.stringify({ spaces: [...filter.spaces], tags: [...filter.tags], services: [...filter.services] }));
  } catch { /* private mode */ }
}

