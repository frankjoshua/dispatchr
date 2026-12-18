// The inbox on the left, laid out like T3 Code's sidebar. Agents waiting on you come first without a header,
// then Working, Snoozed and Settled, each with a count and a fold. Clicking a row opens the agent where it
// runs and flies the map there.

import { nextNeeding } from './attention';
import { trackPress } from './dom';
import { ago, esc, shortNameHtml, statusIcon, statusOf } from './format';
import { inboxSections, SHELVES, type Shelf } from './inbox';
import { presence } from './presence-state';
import { sections, toggleSection } from './settings';
import { store } from './store';
import type { Agent } from './types';
import './inbox.css';

export interface InboxHost {
  selected(): string | null;
  pills(a: Agent): string;
  /** Opens the agent where it runs (Shift: its own tab) and flies the map there. */
  go(id: string, shift: boolean): void;
}

const LABELS: Record<Shelf, string> = { working: 'Working', snoozed: 'Snoozed', settled: 'Settled' };
// As in T3, only Working starts open. A remembered key means the viewer flipped the default.
const OPEN_BY_DEFAULT: Record<Shelf, boolean> = { working: true, snoozed: false, settled: false };
const shelfKey = (s: Shelf) => `shelf/${s}`;
const isOpen = (s: Shelf) => OPEN_BY_DEFAULT[s] !== sections.has(shelfKey(s));
// The icon and the shelf already say these.
const UNLABELLED = new Set(['working', 'idle', 'asleep']);

export function mountInbox(el: HTMLElement, host: InboxHost) {
  const list = el.querySelector<HTMLElement>('.inbox-list')!;
  const count = el.querySelector<HTMLElement>('.inbox-count')!;
  const railCount = el.querySelector<HTMLElement>('.rail i')!;
  let drawn = '', dirty = false, shownSelection: string | null = null;
  const pressed = trackPress(list, () => { if (dirty) render(); });

  const since = (a: Agent) => store.statusSince.get(a.id) ?? a.status_since;
  const current = () => inboxSections(store.agents.values(), (a) => presence.badges.get(a.id) ?? [], (a) => Date.parse(since(a)));

  /** Rows as shown: waiting, then each open shelf. */
  function order(groups = current()): string[] {
    return [groups.waiting, ...SHELVES.filter(isOpen).map((s) => groups[s])].flat().map((a) => a.id);
  }

  function row(a: Agent, selected: string | null): string {
    const st = statusOf(a.status), on = a.id === selected, pills = host.pills(a), at = since(a);
    const id = esc(a.id);
    const where = `${a.space_slug} · ${a.node_name}`;
    return `<li class="inbox-row st-${esc(a.status)}${on ? ' sel' : ''}" style="--s:${st.c}">
      <button type="button" class="inbox-go" data-go="${id}" data-k="${id}"${on ? ' aria-current="true"' : ''} title="${esc(a.name)} · ${esc(where)}">${statusIcon(a.status)}${shortNameHtml(a.name)}${UNLABELLED.has(a.status) ? '' : `<em>${esc(st.label)}</em>`}<time data-at="${esc(at)}">${ago(at)}</time></button>
      ${pills ? `<span class="pills">${pills}</span>` : ''}
    </li>`;
  }

  function shelf(s: Shelf, agents: Agent[], selected: string | null): string {
    if (!agents.length) return '';
    const open = isOpen(s);
    // A folded shelf still shows the selected agent, as T3 keeps the open thread in view.
    const shown = open ? agents : agents.filter((a) => a.id === selected);
    return `<button type="button" class="shelf" data-shelf="${s}" data-k="shelf/${s}" aria-expanded="${open}"><span>${LABELS[s]}</span><i></i><small>${agents.length}</small><b aria-hidden="true">▾</b></button>`
      + (shown.length ? `<ol aria-label="${LABELS[s]}">${shown.map((a) => row(a, selected)).join('')}</ol>` : '');
  }

  function render() {
    // A live reorder must not move the row under a press.
    if (pressed()) { dirty = true; return; }
    dirty = false;
    const groups = current(), selected = host.selected();
    const waiting = groups.waiting.length;
    count.textContent = waiting ? `${waiting} waiting` : '';
    railCount.textContent = waiting ? String(waiting) : '';
    const top = waiting
      ? `<ol aria-label="Waiting on you">${groups.waiting.map((a) => row(a, selected)).join('')}</ol>`
      : `<p class="inbox-empty">${store.conn === 'loading' ? 'Loading…' : 'Nothing waiting on you.'}</p>`;
    const html = top + SHELVES.map((s) => shelf(s, groups[s], selected)).join('');
    if (html !== drawn) {
      const active = document.activeElement;
      const focused = active instanceof HTMLElement && list.contains(active) ? active.dataset.k : undefined;
      list.innerHTML = drawn = html;
      if (focused) list.querySelector<HTMLElement>(`[data-k="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    }
    if (selected !== shownSelection) {
      shownSelection = selected;
      list.querySelector('.inbox-row.sel')?.scrollIntoView({ block: 'nearest' });
    }
  }

  list.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    // Badges that open artifacts or schedules are handled by the page (ui.ts).
    if (t.closest('[data-artifacts], [data-schedules]')) return;
    const s = t.closest<HTMLElement>('[data-shelf]')?.dataset.shelf as Shelf | undefined;
    if (s) { toggleSection(shelfKey(s)); render(); return; }
    const id = t.closest<HTMLElement>('[data-go]')?.dataset.go;
    if (id) host.go(id, e.shiftKey);
  });

  /** Next or previous row as shown, from the selected agent. */
  function step(dir: 1 | -1) {
    const ids = order();
    if (!ids.length) return;
    const i = ids.indexOf(host.selected() ?? '');
    host.go(ids[i < 0 ? (dir > 0 ? 0 : ids.length - 1) : (i + dir + ids.length) % ids.length], false);
  }

  /** The next agent waiting on you after the selected one. */
  function nextWaiting() {
    const ids = current().waiting.map((a) => a.id), selected = host.selected();
    const to = nextNeeding(ids, selected, selected, () => true);
    if (to) host.go(to, false);
  }

  return { render, step, nextWaiting };
}
