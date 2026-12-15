// Simple preferences only. Rule editors need the raw value and must distinguish failed reads from missing keys.
export function readJson(key: string): unknown {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null'); } catch { return null; }
}

export function saveJson(key: string, value: unknown): void {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode: keep the in-memory choice */ }
}
