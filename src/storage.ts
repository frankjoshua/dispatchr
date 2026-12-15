import { isObj, strings, type Obj } from './data';
import { parseRules } from './badges';
import { parseCharacterRules } from './inference';
import type { PreferenceSource } from './preference-api';
import { savedLoop } from './loop';
import { displayChoices, fields, preferenceKeys, PreferenceSync, type Field, type PreferenceCache, type SyncState } from './preferences';

const fieldOf = new Map<string, Field>(fields.map((field) => [preferenceKeys[field], field]));
const subscribers = new Set<(changed: Field[]) => void>();
let active: PreferenceSync | undefined;
let scope: string | undefined;
let saveTimer: number | undefined;

export const syncing = () => !!active;

export function onPreferencesChanged(fn: (changed: Field[]) => void) {
  subscribers.add(fn);
}

function notify(changed: Field[]) {
  for (const fn of subscribers) fn(changed);
}

export function readRaw(key: string): string | null {
  const field = fieldOf.get(key);
  if (!active || !field) return localStorage.getItem(key);
  const value = active.get(field);
  if (value === undefined) return null;
  return field === 'theme' ? (typeof value === 'string' ? value : null) : JSON.stringify(value);
}

function saveRaw(key: string, raw: string) {
  const field = fieldOf.get(key);
  if (!active || !field) return localStorage.setItem(key, raw);
  active.set(field, field === 'theme' ? raw : JSON.parse(raw));
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => void active?.flush(), 200);
}

export function readJson(key: string): unknown {
  try { return JSON.parse(readRaw(key) ?? 'null'); } catch { return null; }
}

export function saveJson(key: string, value: unknown): void {
  try { saveRaw(key, JSON.stringify(value)); } catch { /* private mode: keep the in-memory choice */ }
}

export function saveTheme(id: string) {
  try { saveRaw(preferenceKeys.theme, id); } catch { /* private mode */ }
}

/** Never overwrite another tab's edit, or data we failed to read (undefined, unlike a missing key). */
export function saveRules(key: string, previous: string | null | undefined, value: unknown) {
  if (previous === undefined) return 'unavailable';
  try {
    if (readRaw(key) !== previous) return 'conflict';
    const json = JSON.stringify(value);
    saveRaw(key, json);
    return { json };
  } catch {
    return 'unavailable';
  }
}

/** Old browser data isn't a server document. Copy only choices this client understands. */
export function migratedValue(): Obj {
  const value: Obj = {};
  for (const field of fields) {
    const key = preferenceKeys[field];
    const entry = field === 'theme' ? localStorage.getItem(key) : readJson(key);
    if (entry === null) continue;
    switch (field) {
      case 'theme':
        if (typeof entry === 'string' && ['neon', 'farm', 'lab', 'cubicles'].includes(entry)) value.theme = entry;
        break;
      case 'settings': {
        const choices = displayChoices(entry);
        if (Object.keys(choices).length) value.settings = choices;
        break;
      }
      case 'filter':
        if (isObj(entry)) value.filter = Object.fromEntries(['spaces', 'tags', 'services']
          .filter((name) => Array.isArray(entry[name])).map((name) => [name, strings(entry[name])]));
        break;
      case 'sections':
      case 'folded':
        if (Array.isArray(entry)) value[field] = strings(entry);
        break;
      case 'loop':
        if (Array.isArray(entry) || isObj(entry)) value.loop = savedLoop(entry);
        break;
      case 'badges': {
        const rules = parseRules(entry);
        if (Array.isArray(entry) && rules.length === entry.length) value.badges = rules;
        break;
      }
      case 'modelCharacters': {
        const rules = parseCharacterRules(entry);
        if (rules) value.modelCharacters = rules;
        break;
      }
      case 'artifactBadge':
      case 'scheduleBadge': {
        const rule = parseRules([entry])[0];
        if (rule) value[field] = rule;
        break;
      }
    }
  }
  return value;
}

function initialCache(key: string): PreferenceCache {
  const saved = readJson(key);
  if (isObj(saved) && isObj(saved.value) && (saved.base === null || (isObj(saved.base) && isObj(saved.base.value)
    && Number.isSafeInteger(saved.base.revision) && typeof saved.base.updated_at === 'string'))) return saved as unknown as PreferenceCache;
  const value: Obj = {};
  try {
    // Unscoped preferences from older builds can belong to only one account on this browser.
    const owner = localStorage.getItem('dispatchr.migrated');
    if (!owner || owner === key) {
      localStorage.setItem('dispatchr.migrated', key);
      Object.assign(value, migratedValue());
    }
  } catch { /* A direct connection can still load and save without browser storage. */ }
  return { base: null, value };
}

export function connectPreferences(principal: string, source: PreferenceSource, status: (state: SyncState) => void) {
  const key = `dispatchr.preferences:${principal}`;
  if (active) {
    if (scope !== key) {
      // Never carry a different principal's values, pending writes or editor drafts into this session.
      clearTimeout(saveTimer);
      location.reload();
      return;
    }
    return active.flush(true);
  }
  scope = key;
  const initial = initialCache(key);
  const changed = fields.filter((field) => {
    try {
      const old = field === 'theme' ? readRaw(preferenceKeys[field]) : readJson(preferenceKeys[field]);
      return JSON.stringify(old) !== JSON.stringify(initial.value[field] ?? null);
    } catch { return true; }
  });
  active = new PreferenceSync(source, initial, (state) => saveJson(key, state), notify, status);
  if (changed.length) notify(changed);
  addEventListener('storage', (event) => {
    if (event.key !== key || !active) return;
    const saved = readJson(key);
    if (isObj(saved) && isObj(saved.base) && typeof saved.base.revision === 'number' && saved.base.revision > active.revision) {
      void active.flush(true);
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) void active?.flush();
  });
  return active.flush(true);
}
