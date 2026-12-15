import { isObj, type Obj } from './data';
import type { PreferenceDocument, PreferenceSource } from './preference-api';

export const displayDefaults = {
  mapDetails: false, showService: true, dimQuiet: true, packQuiet: true, hideSleepers: true, navigationAttentionOnly: true,
};

export function displayChoices(value: unknown): Partial<typeof displayDefaults> {
  const result: Partial<typeof displayDefaults> = {};
  if (isObj(value)) {
    for (const key of Object.keys(displayDefaults) as (keyof typeof displayDefaults)[]) {
      if (typeof value[key] === 'boolean') result[key] = value[key];
    }
  }
  return result;
}

// Only these browser keys are viewer choices. Never upload the rest of localStorage.
export const preferenceKeys = {
  theme: 'dispatchr.theme', settings: 'dispatchr.settings', filter: 'dispatchr.filter',
  folded: 'dispatchr.folded', sections: 'dispatchr.sections', loop: 'dispatchr.visits',
  badges: 'dispatchr.badges', artifactBadge: 'dispatchr.artifacts.badge', scheduleBadge: 'dispatchr.schedules.badge',
  modelCharacters: 'dispatchr.model-characters',
} as const;
export type Field = keyof typeof preferenceKeys;
export const fields = Object.keys(preferenceKeys) as Field[];
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// Checkboxes and filter facets are independent. Ordered rules and the loop are atomic: combining
// their arrays could change rule precedence or resurrect dismissed stops.
export function mergePreferences(base: Obj, local: Obj, remote: Obj) {
  const value = { ...remote };
  let conflict = false;
  function choose(old: unknown, mine: unknown, theirs: unknown) {
    if (equal(mine, old) || equal(mine, theirs)) return theirs;
    if (equal(theirs, old)) return mine;
    conflict = true;
    return theirs;
  }
  for (const key of fields) {
    const mine = local[key], theirs = remote[key];
    if (mine === undefined || equal(mine, base[key])) continue;
    if ((key === 'settings' || key === 'filter') && isObj(mine) && isObj(theirs)) {
      const old = base[key];
      const combined = { ...theirs };
      for (const k of Object.keys(mine)) {
        if (k === '__proto__') continue;
        const v = choose(isObj(old) ? old[k] : undefined, mine[k], theirs[k]);
        if (v !== undefined) combined[k] = v;
      }
      value[key] = combined;
    } else {
      const v = choose(base[key], mine, theirs);
      if (v !== undefined) value[key] = v;
    }
  }
  return { value, conflict };
}

export interface PreferenceCache { base: PreferenceDocument | null; value: Obj }
export type SyncState = 'loading' | 'pending' | 'synced' | 'conflict' | 'offline' | 'oversize';

/** One writer per tab. A response acknowledges only the version sent, never edits made in flight. */
export class PreferenceSync {
  private base: PreferenceDocument | null;
  private value: Obj;
  private loaded = false;
  private busy?: Promise<void>;
  private needsRead = false;
  private conflicted = false;

  constructor(private readonly source: PreferenceSource, initial: PreferenceCache,
    private readonly cache: (state: PreferenceCache) => void,
    private readonly apply: (changed: Field[]) => void,
    private readonly status: (state: SyncState) => void) {
    this.base = initial.base;
    this.value = initial.value;
  }

  get revision() { return this.base?.revision ?? 0; }
  get(key: Field) { return this.value[key]; }

  set(key: Field, next: unknown) {
    if (equal(this.value[key], next)) return;
    this.value = { ...this.value, [key]: next };
    this.conflicted = false;
    this.cache({ base: this.base, value: this.value });
    this.status('pending');
  }

  private dirty() {
    return fields.some((key) => !equal(this.value[key], this.base?.value[key]));
  }

  private accept(document: PreferenceDocument | null, previous = this.base?.value ?? {}) {
    const merged = mergePreferences(previous, this.value, document?.value ?? {});
    const changed = fields.filter((key) => !equal(this.value[key], merged.value[key]));
    // The initial import fills gaps only. An existing server choice isn't an edit conflict.
    this.conflicted ||= merged.conflict && (this.loaded || this.base !== null);
    this.base = document;
    this.value = merged.value;
    this.loaded = true;
    this.cache({ base: document, value: this.value });
    if (changed.length) this.apply(changed);
  }

  flush(read = false): Promise<void> {
    this.needsRead ||= read;
    if (!this.busy) this.busy = this.sync().finally(() => { this.busy = undefined; });
    return this.busy;
  }

  private async sync() {
    try {
      let conflicts = 0;
      do {
        if (!this.loaded || this.needsRead) {
          this.needsRead = false;
          if (!this.loaded) this.status('loading');
          const document = await this.source.read();
          this.accept(document, document ? this.base?.value : {});
        }
        if (!this.dirty()) continue;
        const sent = this.value;
        const result = await this.source.write(sent, this.base?.revision);
        if (result.conflict) {
          this.accept(result.document);
          if (++conflicts >= 3 && this.dirty()) { this.status('conflict'); return; }
        } else {
          this.accept(result.document, sent);
        }
      } while (this.needsRead || this.dirty());
      this.status(this.conflicted ? 'conflict' : 'synced');
    } catch (error) {
      // Keep the last confirmed document for a three-way merge on reconnect, never blind-create.
      this.loaded = false;
      this.status(error instanceof RangeError ? 'oversize' : 'offline');
    }
  }
}
