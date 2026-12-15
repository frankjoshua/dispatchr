import { parseCharacterRules, type CharacterRule } from './inference';
import { saveRules } from './storage';

const KEY = 'dispatchr.model-characters';
// Undefined means we could not read a valid baseline, so must not replace saved data.
let storedValue: string | null | undefined;

/** Replaced whole so character resolution never observes a partially edited draft. */
export const characterSettings: { rules: readonly CharacterRule[] } = { rules: [] };
reloadCharacterSettings();

export function reloadCharacterSettings(): boolean {
  try {
    const raw = localStorage.getItem(KEY);
    const rules = parseCharacterRules(JSON.parse(raw ?? '[]'));
    if (!rules) return false;
    storedValue = raw;
    characterSettings.rules = rules;
    return true;
  } catch {
    return false;
  }
}

export function setCharacterRules(value: readonly CharacterRule[]): 'saved' | 'conflict' | 'unavailable' {
  const rules = parseCharacterRules(value);
  if (!rules) return 'unavailable';
  const result = saveRules(KEY, storedValue, rules);
  if (result === 'conflict') return result;
  // Unlike badges, characters can still apply in this tab when persistence fails.
  characterSettings.rules = rules;
  if (result === 'unavailable') return result;
  storedValue = result.json;
  return 'saved';
}

export function onCharacterStorageChange(fn: () => void): void {
  addEventListener('storage', (event) => {
    if (event.key === null || event.key === KEY) fn();
  });
}
