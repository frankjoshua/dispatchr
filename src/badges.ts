import type { Agent, AgentToken } from './types';

export type Urgency = 'alarm' | 'notice' | 'quiet';
export const URGENCIES: Urgency[] = ['alarm', 'notice', 'quiet'];

export type Show = 'both' | 'icon' | 'text';
export const SHOWS: Show[] = ['both', 'icon', 'text'];

export const ICON_NAMES = ['alert', 'comment', 'review', 'merge', 'check', 'cross', 'draft', 'running', 'clock', 'bell', 'flag', 'star', 'lock', 'person', 'artifacts'] as const;
export type IconName = (typeof ICON_NAMES)[number];
const ICON_SET: ReadonlySet<string> = new Set(ICON_NAMES);
const isIconName = (s: string): s is IconName => ICON_SET.has(s);

export function iconName(icon: string): IconName | null {
  const name = icon.startsWith('@') ? icon.slice(1) : '';
  return isIconName(name) ? name : null;
}

/** A viewer's rule; the first rule matching a token decides how it shows. */
export interface BadgeRule {
  /** Token name pattern; `*` matches any run of characters (`mr_*`). */
  name: string;
  /** Reporting source pattern; empty or omitted: any source. */
  source?: string;
  /** Leave matching tokens out everywhere. */
  hide?: boolean;
  /** A built-in icon (`@comment`, ICON_NAMES) or an emoji or symbol. */
  icon?: string;
  /** `#rgb` or `#rrggbb`; omitted: the theme's text colour. */
  color?: string;
  /** Default `notice`. */
  urgency?: Urgency;
  /** Default `both`; without an icon, the text is shown. */
  show?: Show;
}

export const DEFAULT_ARTIFACT_RULE: BadgeRule = { name: 'artifacts', icon: '@artifacts', color: '#a371f7', urgency: 'notice', show: 'both' };
export const DEFAULT_SCHEDULE_RULE: BadgeRule = { name: 'schedules', icon: '@clock', color: '#58a6ff', urgency: 'notice', show: 'both' };

export type BadgeAction = 'artifacts' | 'schedules';

export interface Badge {
  source: string;
  name: string;
  icon: string;
  /** The token's text without icon-font glyphs. */
  text: string;
  show: Show;
  color: string | null;
  urgency: Urgency;
  /** Matched by a rule (else shown as is, quiet). */
  ruled: boolean;
  action?: BadgeAction;
}

const NAME = /^[a-z*][a-z0-9_*-]{0,63}$/;
const COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

export interface Glob { test(s: string): boolean }

/** Whole-string matching without backtracking. Only `*` is special in user-supplied patterns. */
export function glob(pattern: string): Glob {
  const parts = pattern.split('*');
  if (parts.length === 1) return { test: (s) => s === pattern };
  const head = parts[0], tail = parts[parts.length - 1], middle = parts.slice(1, -1).filter(Boolean);
  return {
    test(s) {
      if (s.length < head.length + tail.length || !s.startsWith(head) || !s.endsWith(tail)) return false;
      const end = s.length - tail.length;
      let at = head.length;
      for (const part of middle) {
        const i = s.indexOf(part, at);
        if (i < 0 || i + part.length > end) return false;
        at = i + part.length;
      }
      return true;
    },
  };
}

/** Text without icon-font glyphs (Unicode private-use code points), whitespace collapsed. */
export function plainText(text: string): string {
  return text.replace(/[\uE000-\uF8FF\u{F0000}-\u{FFFFD}\u{100000}-\u{10FFFD}]/gu, ' ').replace(/\s+/g, ' ').trim();
}

interface Compiled { rule: BadgeRule; name: Glob; source: Glob | null }
const compiledCache = new WeakMap<readonly BadgeRule[], Compiled[]>();
function compile(rules: readonly BadgeRule[]): Compiled[] {
  let c = compiledCache.get(rules);
  if (!c) compiledCache.set(rules, (c = rules.map((rule) => ({ rule, name: glob(rule.name), source: rule.source ? glob(rule.source) : null }))));
  return c;
}

const RANK: Record<Urgency, number> = { alarm: 0, notice: 1, quiet: 2 };

function matchingRule(compiled: Compiled[], token: AgentToken) {
  return compiled.findIndex((c) => c.name.test(token.name) && (!c.source || c.source.test(token.source)));
}

/** Stable sort preserves rostr order for ties. Unmatched tokens come after explicit quiet rules. */
export function badgesFor(tokens: readonly AgentToken[], rules: readonly BadgeRule[]): Badge[] {
  const compiled = compile(rules);
  const out: { badge: Badge; at: number }[] = [];
  tokens.forEach((t) => {
    const at = matchingRule(compiled, t);
    const rule = compiled[at]?.rule;
    if (rule?.hide) return;
    const text = plainText(t.text);
    const badge: Badge = rule
      ? { source: t.source, name: t.name, icon: rule.icon ?? '', text, show: rule.icon ? rule.show ?? 'both' : 'text', color: rule.color ?? null, urgency: rule.urgency ?? 'notice', ruled: true }
      : { source: t.source, name: t.name, icon: '', text, show: 'text', color: null, urgency: 'quiet', ruled: false };
    out.push({ badge, at: rule ? at : rules.length });
  });
  return out.sort((a, b) => RANK[a.badge.urgency] - RANK[b.badge.urgency] || a.at - b.at).map((x) => x.badge);
}

export interface Look { icon: string; text: string; marker: boolean }

/** At low zoom, badges with an icon collapse to markers unless explicitly text-only. */
export function badgeLook(b: Badge, far: boolean): Look {
  const icon = b.show === 'text' ? '' : b.icon;
  const marker = !!icon && (b.show === 'icon' || far);
  return { icon, marker, text: marker ? '' : b.text || (icon ? '' : b.name) };
}

/** Merge visually identical tokens without losing their sources. */
export function coalesce(badges: readonly Badge[]): Badge[] {
  const byLook = new Map<string, Badge>();
  for (const b of badges) {
    const key = lookOf(b);
    const same = byLook.get(key);
    if (same) same.source = `${same.source}, ${b.source}`;
    else byLook.set(key, { ...b });
  }
  return [...byLook.values()];
}

const lookOf = (b: Badge) => [b.name, b.text, b.icon, b.show, b.color, b.urgency, b.ruled].join('\n');

/** Only the first agent in each workspace claims a shared badge. Pane-local badges stay on every agent. */
export function onePerWorkspace(lists: ReadonlyMap<string, readonly Badge[]>, workspaceOf: (id: string) => string | null, shared: (b: Badge) => boolean): Map<string, Badge[]> {
  const shown = new Map<string, Set<string>>();
  const out = new Map<string, Badge[]>();
  for (const [id, badges] of lists) {
    const ws = workspaceOf(id);
    if (ws === null) { out.set(id, [...badges]); continue; }
    const seen = shown.get(ws) ?? new Set<string>();
    shown.set(ws, seen);
    out.set(id, badges.filter((badge) => {
      if (!shared(badge)) return true;
      const key = lookOf(badge);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }));
  }
  return out;
}

export type Carrier = Pick<Agent, 'id' | 'tokens' | 'artifacts' | 'created_at' | 'node_id' | 'workspace_label'>;

interface ScheduleAssociation { space_slug: string; execution: { agent_ids: readonly string[] } }

export function scheduleBadgeCounts(records: Iterable<ScheduleAssociation>, spaces: ReadonlySet<string>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const schedule of records) {
    if (spaces.size && !spaces.has(schedule.space_slug)) continue;
    for (const id of schedule.execution.agent_ids) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

const NO_SCHEDULE_COUNTS: ReadonlyMap<string, number> = new Map();

export interface BadgeRuleSet {
  rules: readonly BadgeRule[];
  artifacts: BadgeRule;
  schedules: BadgeRule;
}

/** Oldest agent first so workspace badges keep the same owner when activity changes. */
export function agentBadges(agents: Iterable<Carrier>, ruleSet: BadgeRuleSet, scheduleCounts: ReadonlyMap<string, number> = NO_SCHEDULE_COUNTS): Map<string, Badge[]> {
  const carriers = [...agents].sort((a, b) => a.created_at.localeCompare(b.created_at));
  const workspace = new Map(carriers.map((a) => [a.id, a.workspace_label ? `${a.node_id}/${a.workspace_label}` : null]));
  const lists = onePerWorkspace(new Map(carriers.map((a) => [a.id, coalesce(badgesFor(a.tokens ?? [], ruleSet.rules))])),
    (id) => workspace.get(id) ?? null, (b) => b.source.split(', ').includes('herdr-workspace'));
  for (const a of carriers) {
    const list = lists.get(a.id)!;
    const artifact = artifactBadge(a.artifacts?.length ?? 0, ruleSet.artifacts);
    if (artifact) list.push(artifact);
    const schedule = scheduleBadge(scheduleCounts.get(a.id) ?? 0, ruleSet.schedules);
    if (schedule) list.push(schedule);
    list.sort((a, b) => RANK[a.urgency] - RANK[b.urgency]);
  }
  return lists;
}

export function carriesAlarm(a: Carrier, ruleSet: BadgeRuleSet, scheduleCount: number): boolean {
  // Packing needs only the first matching rule, not sorted badges or display text.
  const compiled = compile(ruleSet.rules);
  for (const token of a.tokens ?? []) {
    const rule = compiled[matchingRule(compiled, token)]?.rule;
    if (rule?.urgency === 'alarm' && !rule.hide) return true;
  }
  return artifactBadge(a.artifacts?.length ?? 0, ruleSet.artifacts)?.urgency === 'alarm'
    || scheduleBadge(scheduleCount, ruleSet.schedules)?.urgency === 'alarm';
}

export function artifactBadge(count: number, rule: BadgeRule): Badge | null {
  return countBadge(count, rule, 'artifacts');
}

export function scheduleBadge(count: number, rule: BadgeRule): Badge | null {
  return countBadge(count, rule, 'schedules');
}

function countBadge(count: number, rule: BadgeRule, action: BadgeAction): Badge | null {
  if (!count || rule.hide) return null;
  return {
    source: 'rostr', name: action, icon: rule.icon ?? '', text: String(count),
    show: rule.icon ? rule.show ?? 'both' : 'text', color: rule.color ?? null,
    urgency: rule.urgency ?? 'notice', ruled: true, action,
  };
}

export function badgesInStack(badges: readonly Badge[], limit: number): Badge[] {
  const shown = badges.slice(0, limit);
  for (const badge of badges) {
    if (!badge.action || shown.includes(badge)) continue;
    for (let i = shown.length - 1; i >= 0; i--) {
      if (shown[i].action) continue;
      shown[i] = badge;
      break;
    }
  }
  return shown.sort((a, b) => badges.indexOf(a) - badges.indexOf(b));
}

/** Rules from storage or an import: keeps the well-formed ones, drops the rest. */
export function parseRules(value: unknown): BadgeRule[] {
  if (!Array.isArray(value)) return [];
  const out: BadgeRule[] = [];
  for (const v of value) {
    if (typeof v !== 'object' || v === null) continue;
    const o = v as Record<string, unknown>;
    if (typeof o.name !== 'string' || !NAME.test(o.name)) continue;
    const rule: BadgeRule = { name: o.name };
    if (typeof o.source === 'string' && o.source) rule.source = o.source.slice(0, 64);
    if (o.hide === true) rule.hide = true;
    if (typeof o.icon === 'string' && o.icon) {
      if (o.icon.startsWith('@')) { if (iconName(o.icon)) rule.icon = o.icon; } else rule.icon = [...o.icon].slice(0, 2).join('');
    }
    if (typeof o.color === 'string' && COLOR.test(o.color)) {
      const color = o.color.toLowerCase();
      rule.color = color.length === 4 ? color.replace(/[0-9a-f]/g, '$&$&') : color;
    }
    if (typeof o.urgency === 'string' && (URGENCIES as string[]).includes(o.urgency)) rule.urgency = o.urgency as Urgency;
    if (typeof o.show === 'string' && (SHOWS as string[]).includes(o.show)) rule.show = o.show as Show;
    else if (o.iconOnly === true) rule.show = 'icon'; // rules saved before show existed
    out.push(rule);
  }
  return out;
}

export const PRESETS: { id: string; label: string; rules: BadgeRule[] }[] = [
  {
    id: 'mr-status',
    label: 'Merge requests (mr_* tokens)',
    rules: [
      { name: 'mr_failed', icon: '@alert', color: '#f85149', urgency: 'alarm' },
      { name: 'mr_comments', icon: '@comment', color: '#f0883e', urgency: 'notice' },
      { name: 'mr_review', icon: '@review', color: '#58a6ff', urgency: 'notice' },
      { name: 'mr_opened', icon: '@merge', color: '#3fb950', urgency: 'notice' },
      { name: 'mr_merged', icon: '@check', color: '#a371f7', urgency: 'quiet' },
      { name: 'mr_closed', icon: '@cross', color: '#8b949e', urgency: 'quiet' },
      { name: 'mr_draft', icon: '@draft', color: '#8b949e', urgency: 'quiet' },
    ],
  },
];
