import { isObj, type Obj } from './data';

interface Envelope {
  seq: number;
  at: string;
  space_id: string | null;
  node_id: string | null;
  agent_id: string | null;
  actor_id: string | null;
}

const text = (v: unknown): v is string => typeof v === 'string' && v !== '';
const nullable = (v: unknown): v is string | null => v === null || typeof v === 'string';
const list = (v: unknown): v is unknown[] => Array.isArray(v);
const oneOf = <const T extends string[]>(...values: T) => (v: unknown): v is T[number] => text(v) && values.includes(v);
const status = oneOf('idle', 'working', 'blocked', 'done', 'exited', 'unknown', 'asleep', 'missing');
const agent = (v: unknown): v is Obj & { name?: string } => isObj(v) && (v.name === undefined || text(v.name));
const inference = (v: unknown): v is Obj | null => v === null || isObj(v);
const instance = { instance_id: text, pane_id: text };
const channel = {
  channel_id: text, type: text, label: nullable, by: text,
  to: oneOf('pending', 'attached', 'detached', 'failed', 'ok', 'gone'),
};
const transition = { ...channel, from: oneOf('pending', 'attached', 'detached', 'failed'), reason: nullable };
const schedule = { schedule_id: text, name: text };

// rostr's Event.oneOf, projected to the fields we use. Nested observations, tokens and changes
// still have their own readers: a malformed entry must not hide its well-formed neighbours.
const payloads = {
  principal_created: {}, credential_added: {}, credential_revoked: {}, grant_issued: {}, grant_revoked: {},
  agent_created: { agent },
  adopted: { ...instance, agent, reason: text },
  agent_changed: { changes: isObj, by: text },
  agent_retired: { instance_id: nullable, pane_id: nullable, reason: text },
  agent_restored: { ...instance, agent },
  session_recorded: { old: nullable, new: text },
  reports_to_changed: { old: nullable, new: nullable, reason: text },
  channel_added: channel, channel_changed: channel, channel_removed: channel, channel_gone: channel,
  channel_attached: { ...transition, to: oneOf('attached') },
  channel_detached: { ...transition, to: oneOf('detached') },
  channel_failed: { ...transition, to: oneOf('failed') },
  address_changed: channel,
  links_changed: { ...instance, old: isObj, new: isObj },
  tokens_changed: { ...instance, old: list, new: list },
  inference_changed: { ...instance, old: inference, new: inference },
  status_changed: { ...instance, old: status, new: status },
  conflict: { instance_ids: list, pane_ids: list },
  untracked_seen: { ...instance, kind: text, cwd: nullable },
  launched: { ...instance, continued: (v: unknown): v is true => v === true },
  resumed: instance,
  launch_failed: { error: text }, launch_refused: { reason: text },
  renamed: { ...instance, name: text, herdr_name: text },
  relabeled: { label: text }, exited: instance, expire_failed: { error: text },
  node_enrolled: { name: text }, node_connected: { versions: isObj },
  node_disconnected: {}, node_stale: {}, node_offline: {},
  schedule_created: schedule, schedule_changed: { ...schedule, fields: list }, schedule_removed: schedule,
  slept: { reason: text }, woke: { reason: text }, sleep_after_changed: { old: nullable, new: nullable },
};

type Payloads = typeof payloads;
type Projected<S> = Obj & { [K in keyof S]?: S[K] extends (v: unknown) => v is infer T ? T : never };
type Known = { [K in keyof Payloads]: { type: K; data: Projected<Payloads[K]> } }[keyof Payloads];
export type RostrEvent = Envelope & (Known | { type: 'unknown'; wireType: string; data: Obj });

export function isChannelEvent(e: RostrEvent): e is Extract<RostrEvent, { type: `channel_${string}` }> {
  return e.type.startsWith('channel_');
}

function isEnvelope(v: unknown): v is Envelope & { type: string; data: Obj } {
  return isObj(v) && typeof v.seq === 'number' && Number.isSafeInteger(v.seq) && v.seq >= 0 && text(v.at) && Number.isFinite(Date.parse(v.at)) &&
    nullable(v.space_id) && nullable(v.node_id) && nullable(v.agent_id) && nullable(v.actor_id) && text(v.type) && isObj(v.data);
}

/** Shared by the log and stream. Older rows and redacted events can lack fields; ignore bad
 * fields the same way, without copying the common case or changing the source object. */
export function parseEvent(value: unknown): RostrEvent | null {
  if (!isEnvelope(value)) return null;
  if (!Object.hasOwn(payloads, value.type)) return { ...value, type: 'unknown', wireType: value.type };
  const fields: Record<string, (v: unknown) => boolean> = payloads[value.type as keyof Payloads];
  let data = value.data;
  for (const key in fields) {
    if (data[key] === undefined || fields[key](data[key])) continue;
    if (data === value.data) data = { ...data };
    delete data[key];
  }
  return (data === value.data ? value : { ...value, data }) as RostrEvent;
}
