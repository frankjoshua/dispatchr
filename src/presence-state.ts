import { agentBadges, carriesAlarm, type Badge } from './badges';
import { brightness } from './recency';
import { activeAt, NAMED, packs } from './presence';
import { badges as badgeSettings, settings } from './settings';
import { store } from './store';
import type { Agent } from './types';
import { currentScheduleCounts } from './schedule-store';

class Presence {
  readonly packed = new Set<string>();
  private readonly packedCounts = new Map<string, number>();
  /** Packed agents looked for (search, a pick): back until reload. */
  readonly revealed = new Set<string>();
  lit = new Map<string, number>();
  named = new Set<string>();
  badges = new Map<string, Badge[]>();
  private listeners = new Set<() => void>();

  onChange(fn: () => void) { this.listeners.add(fn); }

  repack(keep: string | null) {
    for (const id of this.revealed) if (!store.all.has(id)) this.revealed.delete(id);
    this.packed.clear();
    this.packedCounts.clear();
    if (settings.packQuiet && store.historyRead) {
      const now = Date.now();
      const scheduleCounts = currentScheduleCounts();
      for (const a of store.agents.values()) {
        const alarmed = carriesAlarm(a, badgeSettings, scheduleCounts.get(a.id) ?? 0);
        if (!packs(a, store.lastActive, now, a.id === keep || this.revealed.has(a.id), alarmed)) continue;
        this.packed.add(a.id);
        for (const key of [a.node_id, `${a.node_id}/${a.space_id}`]) {
          this.packedCounts.set(key, (this.packedCounts.get(key) ?? 0) + 1);
        }
      }
    }
  }

  packedLabel(nodeId: string, spaceId?: string) {
    const n = this.packedCounts.get(spaceId ? `${nodeId}/${spaceId}` : nodeId);
    return n ? ` · ${n} packed away` : '';
  }

  /** Brightness, names and badges among the agents not packed away; tells listeners when brightness or names moved. */
  relight(now = Date.now()) {
    const shown = [...store.agents.values()].filter((a) => !this.packed.has(a.id));
    this.badges = agentBadges(shown, badgeSettings, currentScheduleCounts());
    const last = new Map(shown.map((a) => [a.id, activeAt(a, store.lastActive, now)]));
    const lit = brightness(last, now);
    const named = new Set([...last].flatMap(([id, t]) => (t === null ? [] : [[id, t] as const])).sort((a, b) => b[1] - a[1]).slice(0, NAMED).map(([id]) => id));
    const moved = lit.size !== this.lit.size || [...lit].some(([id, b]) => Math.abs(b - (this.lit.get(id) ?? -1)) > 0.01)
      || named.size !== this.named.size || [...named].some((id) => !this.named.has(id));
    this.lit = lit;
    this.named = named;
    if (moved) for (const fn of this.listeners) fn();
  }

  at = (a: Agent): number | null => activeAt(a, store.lastActive, Date.now());
}

export const presence = new Presence();
