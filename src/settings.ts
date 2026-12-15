import { DEFAULT_ARTIFACT_RULE, DEFAULT_SCHEDULE_RULE, parseRules, type BadgeRule, type BadgeRuleSet } from './badges';
import { obj, strings } from './data';
import { onPreferencesChanged, readJson, readRaw, saveJson, saveRules, syncing } from './storage';
import { displayChoices, displayDefaults, preferenceKeys } from './preferences';

export interface Settings {
  /** Show the host's pane or thread label under the name plate. */
  mapDetails: boolean;
  showService: boolean;
  dimQuiet: boolean;
  /** Pack long-quiet agents off the map and units list; search still finds them. */
  packQuiet: boolean;
  hideSleepers: boolean;
  /** Restrict navigation to done, blocked and ruled-alarm agents; never to recent visits. */
  navigationAttentionOnly: boolean;
}

const KEY = preferenceKeys.settings;

function load(): Settings {
  return { ...displayDefaults, ...displayChoices(readJson(KEY)) };
}

export const settings = load();
onPreferencesChanged((changed) => {
  if (changed.includes('settings')) Object.assign(settings, load());
});

export function setSetting<K extends keyof Settings>(key: K, value: Settings[K]) {
  settings[key] = value;
  saveJson(KEY, syncing() ? { ...obj(readJson(KEY)), [key]: value } : settings);
}


const BADGE_KEYS = { rules: preferenceKeys.badges, artifacts: preferenceKeys.artifactBadge, schedules: preferenceKeys.scheduleBadge };
type BadgeKind = keyof typeof BADGE_KEYS;
type CountKind = Exclude<BadgeKind, 'rules'>;
export type BadgeSaveResult = 'saved' | 'conflict' | 'unavailable';

// Keep the raw value read by this tab: an older editor must not replace another tab's newer rules.
let storedBadgeValues = new Map<BadgeKind, string | null>();

function readBadgeSettings(): BadgeRuleSet {
  const values = new Map((Object.keys(BADGE_KEYS) as BadgeKind[]).map((kind) => [kind, readRaw(BADGE_KEYS[kind])]));
  const rawRules: unknown = JSON.parse(values.get('rules') ?? '[]');
  const rules = parseRules(rawRules);
  if (!Array.isArray(rawRules) || rules.length !== rawRules.length) throw new TypeError('Invalid saved token rules');
  const count = (kind: CountKind, fallback: BadgeRule) =>
    ({ ...(parseRules([JSON.parse(values.get(kind) ?? 'null')])[0] ?? fallback), name: kind });
  const next = {
    rules,
    artifacts: count('artifacts', DEFAULT_ARTIFACT_RULE),
    schedules: count('schedules', DEFAULT_SCHEDULE_RULE),
  };
  storedBadgeValues = values;
  return next;
}

/** The viewer's badge rules; replaced whole (never mutated) so caches keyed on the array stay right. */
export const badges: BadgeRuleSet = { rules: [], artifacts: { ...DEFAULT_ARTIFACT_RULE }, schedules: { ...DEFAULT_SCHEDULE_RULE } };
reloadBadgeSettings();

export function reloadBadgeSettings(): boolean {
  try {
    Object.assign(badges, readBadgeSettings());
    return true;
  } catch {
    return false;
  }
}

export function onBadgeStorageChange(fn: () => void) {
  onPreferencesChanged((changed) => {
    if (changed.some((field) => field === 'badges' || field === 'artifactBadge' || field === 'scheduleBadge')) fn();
  });
  addEventListener('storage', (event) => {
    if (!syncing() && (event.key === null || Object.values(BADGE_KEYS).some((key) => key === event.key))) fn();
  });
}

function saveBadgeValue(kind: BadgeKind, value: BadgeRule | readonly BadgeRule[]): BadgeSaveResult {
  const result = saveRules(BADGE_KEYS[kind], storedBadgeValues.get(kind), value);
  if (typeof result === 'string') return result;
  storedBadgeValues.set(kind, result.json);
  return 'saved';
}

export function setBadgeRules(rules: BadgeRule[]): BadgeSaveResult {
  const result = saveBadgeValue('rules', rules);
  if (result === 'saved') badges.rules = rules;
  return result;
}

export function setCountRule(kind: CountKind, rule: BadgeRule): BadgeSaveResult {
  const next = { ...rule, name: kind };
  const result = saveBadgeValue(kind, next);
  if (result === 'saved') badges[kind] = next;
  return result;
}

function rememberedKeys(field: 'sections' | 'folded') {
  const storageKey = preferenceKeys[field];
  const keys = new Set(strings(readJson(storageKey)));
  onPreferencesChanged((changed) => {
    if (!changed.includes(field)) return;
    keys.clear();
    for (const key of strings(readJson(storageKey))) keys.add(key);
  });
  function toggle(key: string) {
    if (!keys.delete(key)) keys.add(key);
    saveJson(storageKey, [...keys]);
  }
  return { keys: keys as ReadonlySet<string>, toggle };
}

// Section keys mean folded; quiet/ keys mean expanded. Both override the default.
export const { keys: sections, toggle: toggleSection } = rememberedKeys('sections');
export const { keys: folds, toggle: toggleFold } = rememberedKeys('folded');
