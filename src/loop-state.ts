import { onPreferencesChanged, readJson, saveJson } from './storage';
import { preferenceKeys } from './preferences';
import { jumpLoop, savedLoop, workingLoop } from './loop';

const KEY = preferenceKeys.loop;

function load() {
  const saved = savedLoop(readJson(KEY));
  return { ...saved, dismissed: new Set(saved.dismissed) };
}

let { order, current, dismissed } = load();
const listeners = new Set<() => void>();
onPreferencesChanged((changed) => {
  if (!changed.includes('loop')) return;
  ({ order, current, dismissed } = load());
  for (const fn of listeners) fn();
});

function save() {
  saveJson(KEY, { order, current, dismissed: [...dismissed] });
  for (const fn of listeners) fn();
}

/** Makes `id` the current stop of the new order; agents no longer among the candidates leave the dismissals with it. */
function arrive(id: string, next: string[]) {
  order = next;
  const kept = new Set(order);
  dismissed = new Set([...dismissed].filter((x) => x !== id && kept.has(x)));
  current = id;
  save();
}

export const loopState = {
  get order(): readonly string[] { return order; },
  get current(): string | null { return current; },
  get dismissed(): ReadonlySet<string> { return dismissed; },
  /**
   * A direct choice goes after the current stop, including when neither agent was visited before.
   * `candidates`: every live agent, filtered out or not; the order keeps only those.
   */
  jump(id: string, from: string | null, candidates: Iterable<string>) {
    const loop = workingLoop(candidates, order);
    const anchor = from && loop.includes(from) ? from : current;
    arrive(id, jumpLoop(loop, anchor, id));
  },
  /** Next/Previous/Fast forward and restored page selections do not reorder known stops. `candidates` as for `jump`. */
  step(id: string, candidates: Iterable<string>) {
    const next = workingLoop(candidates, order);
    if (!next.includes(id)) next.push(id);
    arrive(id, next);
  },
  /** Hide this stop until a deliberate visit, without changing its place in the sequence. */
  forget(id: string) {
    dismissed.add(id);
    save();
  },
  onChange(fn: () => void) { listeners.add(fn); },
};
