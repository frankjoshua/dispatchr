import type { Schedule, ScheduleLocation } from './schedule-types';
import type { ScheduleState } from './schedule-store';
import { classifySchedule, groupSchedules, scheduleCountdown, type ScheduleClassification } from './schedule-rules';
import { node, setText, trackPress } from './dom';
import './schedule-panel.css';

export interface UpcomingInput {
  schedules: readonly Schedule[];
  state: ScheduleState;
  error: string | null;
  spaceSlugs: ReadonlySet<string>;
  navigableAgents: ReadonlySet<string>;
}

export interface UpcomingPanel {
  render(input: UpcomingInput): void;
  setAgent(id: string | null): void;
}

interface ScheduleRow {
  element: HTMLLIElement;
  schedule: Schedule;
  name: HTMLElement;
  space: HTMLElement;
  status: HTMLElement;
  purpose: HTMLElement;
  source: HTMLElement;
  targets: HTMLElement;
  targetControls: Map<string, HTMLElement>;
  noTargets: HTMLElement;
  hiddenTargets: HTMLElement;
  nextLabel: HTMLElement;
  time: HTMLTimeElement;
  countdown: HTMLElement;
  freshness: HTMLElement;
  running: HTMLElement;
  info: HTMLElement;
}

const timeFormat: Intl.DateTimeFormatOptions = {
  year: 'numeric', month: 'short', day: 'numeric',
  hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short',
};
const localTime = new Intl.DateTimeFormat(undefined, timeFormat);
const localFractionalTime = new Intl.DateTimeFormat(undefined, { ...timeFormat, fractionalSecondDigits: 3 });

function exactTime(value: string | null): string {
  if (value === null) return 'Not reported';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return 'Not reported';
  return (date.getMilliseconds() === 0 ? localTime : localFractionalTime).format(date);
}

function locationText(location: ScheduleLocation): string {
  return `${location.label} (${location.kind})${location.ref ? ` · reference: ${location.ref}` : ''}`;
}

function targetName(schedules: readonly Schedule[], id: string) {
  for (const schedule of schedules) {
    const match = schedule.agents.find((agent) => agent.id === id);
    if (match) return match.name;
  }
}

export function mountUpcoming(el: HTMLElement, onAgent: (id: string) => void): UpcomingPanel {
  el.classList.add('schedule-panel');
  const header = node('header', 'schedule-panel-header');
  const heading = node('h2', '', 'Upcoming');
  const filter = node('p', 'schedule-agent-filter');
  const filterLabel = node('span');
  const clear = node('button', '', 'Show all agents');
  filter.append(filterLabel, clear);
  header.append(heading, filter);
  const notice = node('p', 'schedule-notice');
  notice.setAttribute('role', 'status');
  const list = node('ol', 'schedule-list');
  list.setAttribute('aria-label', 'Upcoming and unconfirmed schedules');
  const paused = node('details', 'schedule-paused');
  const pausedSummary = node('summary');
  const pausedList = node('ol', 'schedule-list');
  pausedList.setAttribute('aria-label', 'Paused schedules');
  paused.append(pausedSummary, pausedList);
  el.append(header, notice, list, paused);

  let input: UpcomingInput | null = null;
  let agentId: string | null = null;
  const rows = new Map<string, ScheduleRow>();
  let queuedUpdate = false;
  const pressed = trackPress(el, () => refresh(queuedUpdate));

  function createRow(schedule: Schedule): ScheduleRow {
    const element = node('li', 'schedule-row');
    const title = node('div', 'schedule-row-title');
    const name = node('h3');
    const status = node('span', 'schedule-status');
    title.append(name, status);
    const space = node('p', 'schedule-space');
    const purpose = node('p', 'schedule-purpose');
    const next = node('p', 'schedule-next');
    const nextLabel = node('strong');
    const time = node('time');
    const countdown = node('span', 'schedule-countdown');
    next.append(nextLabel, time, countdown);
    const targetsLabel = node('p', 'schedule-targets-label', 'Target agents');
    const targets = node('div', 'schedule-targets');
    const noTargets = node('p');
    const hiddenTargets = node('p', 'schedule-hidden-targets');
    const source = node('p', 'schedule-source');
    const details = node('details');
    const freshness = node('p');
    const running = node('p');
    const info = node('pre');
    details.append(node('summary', '', 'Schedule details'), freshness, running, info);
    element.append(title, space, purpose, next, targetsLabel, targets, noTargets, hiddenTargets, source, details);
    return {
      element, schedule, name, space, status, purpose, source, targets, targetControls: new Map(),
      noTargets, hiddenTargets, nextLabel, time, countdown, freshness, running, info,
    };
  }

  function updateData(row: ScheduleRow, schedule: Schedule, current: UpcomingInput): void {
    row.schedule = schedule;
    setText(row.name, schedule.name);
    setText(row.space, `Space: ${schedule.space_slug}`);
    setText(row.purpose, schedule.definition.summary);
    row.purpose.hidden = schedule.definition.summary === '';
    const location = locationText(schedule.source.location);
    setText(row.source, `Source: ${schedule.source.kind} · Definition location: ${location}`);
    const visible = schedule.agents.filter((agent) => schedule.execution.agent_ids.includes(agent.id));
    const ids = new Set<string>();
    for (let index = 0; index < visible.length; index++) {
      const agent = visible[index];
      ids.add(agent.id);
      const navigable = !agent.retired && current.navigableAgents.has(agent.id);
      let control = row.targetControls.get(agent.id);
      if (!control || (control instanceof HTMLButtonElement) !== navigable) {
        const element = node(navigable ? 'button' : 'span', 'schedule-target');
        if (navigable) {
          element.addEventListener('click', () => {
            if (input?.navigableAgents.has(agent.id) && !row.schedule.agents.find((target) => target.id === agent.id)?.retired) {
              onAgent(agent.id);
            }
          });
        }
        control?.replaceWith(element);
        control = element;
        row.targetControls.set(agent.id, control);
      }
      const label = `${agent.name} · ${agent.space_slug}${agent.retired ? ' · retired' : ''}`;
      setText(control, label);
      if (navigable) control.setAttribute('aria-label', `Show ${agent.name} on the map`);
      const at = row.targets.children.item(index);
      if (at !== control) row.targets.insertBefore(control, at);
    }
    for (const [id, control] of row.targetControls) {
      if (ids.has(id)) continue;
      control.remove();
      row.targetControls.delete(id);
    }
    row.noTargets.hidden = visible.length > 0;
    setText(row.noTargets, schedule.hidden_agent_count > 0 ? 'No visible target agents' : 'No target agents');
    row.hiddenTargets.hidden = schedule.hidden_agent_count === 0;
    setText(row.hiddenTargets, `${schedule.hidden_agent_count} hidden target ${schedule.hidden_agent_count === 1 ? 'association' : 'associations'}`);
    const observation = schedule.observation;
    const next = observation?.next_run_at ?? null;
    setText(row.time, exactTime(next));
    row.time.dateTime = row.time.title = next ?? '';
    const last = observation?.last_run;
    const lines = [
      `Native rule: ${schedule.definition.native ?? 'Not reported'}`,
      `Rule timezone: ${schedule.definition.timezone ?? 'Not reported'}`,
      `Native source enabled: ${schedule.enabled === null ? 'Unknown' : schedule.enabled ? 'Yes' : 'No'}`,
      `Native source key: ${schedule.source.key}`,
      `Definition location: ${location}`,
      `Execution placement: ${locationText(schedule.execution.placement)}`,
      `Observed at: ${exactTime(observation?.observed_at ?? null)}`,
      `Fresh until: ${exactTime(observation?.fresh_until ?? null)}`,
      '',
      last ? [
        'Last reported run:',
        `  Started: ${exactTime(last.started_at)}`,
        `  Finished: ${exactTime(last.finished_at)}`,
        `  Reported result: ${last.outcome ?? 'Unknown'}`,
        `  Exit code: ${last.exit_code ?? 'Not reported'}`,
        `  Executor: ${last.location ? locationText(last.location) : 'Not reported'}`,
      ].join('\n') : 'Last reported run: Not reported',
      '',
      `Source locator:\n${JSON.stringify(schedule.source.locator, null, 2)}`,
      `Metadata:\n${JSON.stringify(schedule.metadata, null, 2)}`,
    ];
    setText(row.info, lines.join('\n'));
  }

  function updateClock(row: ScheduleRow, evidence: ScheduleClassification, now: number): void {
    const labels = {
      running: `Running · ${evidence.runningCount}`,
      upcoming: 'Upcoming', due: 'Awaiting update', unconfirmed: 'Next run unconfirmed', paused: 'Paused',
    };
    setText(row.status, labels[evidence.kind]);
    row.status.dataset.kind = evidence.kind;
    setText(row.nextLabel, evidence.kind === 'paused' ? 'Last reported next run'
      : evidence.nextState === 'unconfirmed' ? 'Next run unconfirmed · last reported time' : 'Next run');
    setText(row.countdown, evidence.kind === 'paused' ? 'Native source disabled'
      : evidence.nextState === 'unconfirmed' ? 'Awaiting fresh source evidence'
      : evidence.nextRunAt === null ? 'Not reported' : scheduleCountdown(evidence.nextRunAt, now));
    setText(row.freshness, `Observation freshness: ${evidence.freshness}`);
    const count = row.schedule.observation?.running_count;
    setText(row.running, count === null || count === undefined ? 'Running count: Unknown'
      : evidence.freshness === 'fresh' ? `Running count: ${count}`
      : `Last reported running count: ${count} (${evidence.freshness}; not current evidence)`);
  }

  function refresh(dataChanged: boolean): void {
    if (!input) return;
    if (pressed()) { queuedUpdate ||= dataChanged; return; }
    queuedUpdate = false;
    const current = input;
    const scrollTop = el.scrollTop;
    const focused = document.activeElement;
    const hadFocus = focused instanceof HTMLElement && el.contains(focused);
    filter.hidden = agentId === null;
    const name = agentId === null ? null : targetName(current.schedules, agentId);
    setText(filterLabel, name ? `Schedules targeting ${name}` : 'Schedules targeting the selected agent');
    let message = '';
    if (current.state === 'loading') message = 'Loading schedule inventory…';
    else if (current.state === 'unavailable') message = 'Schedule inventory is unavailable on this rostr API version.';
    else if (current.state === 'forbidden') message = 'Schedule inventory access is forbidden. Schedule space grants are separate from agent and computer grants.';
    else if (current.state === 'error') message = `Schedule inventory could not be refreshed${current.error ? `: ${current.error}` : '.'}`;
    const now = Date.now();
    const groups = groupSchedules(current.schedules, { spaceSlugs: current.spaceSlugs, agentId }, now);
    const showInventory = current.state === 'ready' || current.state === 'error';
    const present = new Set<string>();
    for (const [schedules, destination] of [[groups.actionable, list], [groups.paused, pausedList]] as const) {
      for (let index = 0; index < schedules.length; index++) {
        const schedule = schedules[index];
        present.add(schedule.id);
        let row = rows.get(schedule.id);
        if (!row) {
          row = createRow(schedule);
          rows.set(schedule.id, row);
          updateData(row, schedule, current);
        } else if (dataChanged) updateData(row, schedule, current);
        updateClock(row, classifySchedule(schedule, now), now);
        const at = destination.children.item(index);
        if (at !== row.element) destination.insertBefore(row.element, at);
        if (destination === pausedList && hadFocus && row.element.contains(focused)) paused.open = true;
      }
    }
    for (const [id, row] of rows) {
      if (present.has(id)) continue;
      row.element.remove();
      rows.delete(id);
    }
    list.hidden = !showInventory || groups.actionable.length === 0;
    paused.hidden = !showInventory || groups.paused.length === 0;
    setText(pausedSummary, `Paused (${groups.paused.length})`);
    if (current.state === 'ready' && present.size === 0) {
      message = current.schedules.length === 0 ? 'No schedules registered in your visible inventory.'
        : 'No schedules match the selected space or agent filters.';
    }
    notice.hidden = message === '';
    setText(notice, message);
    if (hadFocus && document.activeElement !== focused) {
      if (focused.isConnected) focused.focus({ preventScroll: true });
      else focusHeading();
    }
    el.scrollTop = scrollTop;
  }

  function focusHeading() {
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }

  clear.addEventListener('click', () => {
    agentId = null;
    refresh(false);
    focusHeading();
  });
  window.setInterval(() => {
    if (el.isConnected && el.getClientRects().length > 0 && document.visibilityState !== 'hidden') refresh(false);
  }, 1000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refresh(false);
  });
  filter.hidden = true;
  list.hidden = true;
  paused.hidden = true;
  notice.textContent = 'Loading schedule inventory…';
  return {
    render(next) {
      input = next;
      refresh(true);
    },
    setAgent(id) {
      agentId = id;
      refresh(false);
    },
  };
}
