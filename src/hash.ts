/** Keep existing colors, characters and scenery stable: mix the first UTF-16 unit of each code point. */
export function fnv1a(text: string): number {
  let h = 2166136261;
  for (const ch of text) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}
