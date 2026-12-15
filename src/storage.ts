// Simple preferences are best effort. Rule editors must detect conflicting or unreadable values.
export function readJson(key: string): unknown {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null'); } catch { return null; }
}

export function saveJson(key: string, value: unknown): void {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode: keep the in-memory choice */ }
}

/** Never overwrite another tab's edit, or data we failed to read (undefined, unlike a missing key). */
export function saveRules(key: string, previous: string | null | undefined, value: unknown) {
  if (previous === undefined) return 'unavailable';
  try {
    if (localStorage.getItem(key) !== previous) return 'conflict';
    const json = JSON.stringify(value);
    localStorage.setItem(key, json);
    return { json };
  } catch {
    return 'unavailable';
  }
}
