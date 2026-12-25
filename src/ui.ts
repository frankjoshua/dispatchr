import {
  STATUS_ORDER, ago, basename, channelColor, clock, describe, esc, hostOf, isUp, kindOf, linksOf, nodeStateOf, shortNameHtml,
  spaceColor, statusIcon, statusOf, wholeNameHtml, type LinkLook,
} from './format';
import { agentByRef, refOf } from './agent-ref';
import { trackPress } from './dom';
import { launches, reports, runsIn } from './hosts';
import type { MapTap, MapView } from './map';
import type { api } from './api';
import { BASE } from './http';
import { connectPreferences, onPreferencesChanged } from './storage';
import type { SyncState } from './preferences';
import { ledger, mountCounter, usageBlock } from './spend';
import { facets, filter, filterActive, saveFilter } from './filter';
import { badges, folds, sections, setSetting, settings, toggleFold, toggleSection } from './settings';
import { mountBadgeEditor } from './badge-editor';
import { mountModelCharacterEditor } from './model-character-editor';
import { characterSettings } from './character-settings';
import { mountArtifactPanel } from './artifact-panel';
import { badgeLook, badgesFor, coalesce, iconName, type Badge } from './badges';
import { iconSvg } from './icons';
import { hasOwnTab, openLink, type AgentLink, type Tab } from './tabs';
import { store } from './store';
import { groupAgents, teamMembers } from './teams';
import { byRecency, foldQuiet, isQuiet, type Item } from './presence';
import { presence } from './presence-state';
import { DIMMEST } from './recency';
import { portraitArt } from './painters';
import { spriteUrl } from './sprites';
import { castFor } from './inference';
import { serviceById, serviceOf } from './service';
import { THEMES, theme } from './theme';
import type { Agent, InferenceEffort, InferenceModel } from './types';
import type { RostrEvent } from './events';
import { usage } from './usage';
import { currentScheduleCounts, schedules } from './schedule-store';
import { mountUpcoming } from './schedule-panel';
import { limits } from './limits-store';
import { limitsHtml } from './limits-panel';
import { mountInbox } from './inbox-panel';
import { mountLegend } from './legend';
import { searchAgents } from './search';

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => {
  const el = document.querySelector<T>(sel);
  if (!el) throw new Error(`missing ${sel}`);
  return el;
};

function portrait(a: Agent): string {
  const src = spriteUrl(portraitArt(theme.id, castFor(a, characterSettings.rules), a.kind));
  return `<img src="${src}" alt="" style="width:100%;height:100%;object-fit:cover;object-position:50% 6%">`;
}

const rawObservation = (value: string | null | undefined) =>
  value == null ? '<span class="dim">unknown · not reported</span>' : `<code>${esc(value)}</code>`;

function observationSource(value: InferenceModel | InferenceEffort | null | undefined): string {
  if (!value) return '';
  return ` <small class="observation-source">source ${esc(value.source)} · ${value.reported_at ? `reported <time title="${esc(value.reported_at)}">${esc(ago(value.reported_at))}</time>` : 'time not reported'}</small>`;
}


export function mountUi(map: MapView, source: Pick<typeof api, 'me'> & Partial<Pick<typeof api, 'preferences'>>) {
  const stats = $('#stats'), conn = $('#conn');
  const roster = $('#roster'), unitsCount = $('#units-count'), card = $('#card'), ledgerEl = $('#ledger'), limitsEl = $('#limits');
  const badgesDialog = $('#badges-dialog');
  const counter = mountCounter($('#spend'));
  const upcoming = mountUpcoming($('#upcoming'), (id) => flyTo(id));
  let selected: string | null = null;
  const agentExists = (id: string) => store.agents.has(id);
  /** The agent the card shows, whose hourly spend is loaded; null while it is closed. */
  let cardFor: string | null = null;

  // Redrawing under a pointer can lose the click. Preserve focus by data-k when a redraw is needed.
  const drawn = new WeakMap<HTMLElement, string>();
  function draw(el: HTMLElement, html: string): boolean {
    if (drawn.get(el) === html) return false;
    const active = document.activeElement;
    const focused = active instanceof HTMLElement && el.contains(active) ? active.dataset.k : undefined;
    el.innerHTML = html;
    drawn.set(el, html);
    if (focused) el.querySelector<HTMLElement>(`[data-k="${CSS.escape(focused)}"]`)?.focus();
    return true;
  }

  /** Coalesce live updates until the native click has finished. */
  function pressGuard(el: HTMLElement, render: () => void): () => boolean {
    let dirty = false;
    const pressed = trackPress(el, () => {
      if (!dirty || pressed()) return;
      dirty = false;
      render();
    });
    return () => {
      if (!pressed()) return false;
      dirty = true;
      return true;
    };
  }

  // Selection follows every input method; only Show info or I opens the card.

  /** `sync`: keep a pending units-list double tap, whose timer made this call. */
  function select(id: string | null, sync = false) {
    if (!sync) cancelRowTap();
    selected = id && agentExists(id) ? id : null;
    map.select(selected);
    const agent = selected ? store.agents.get(selected) : undefined;
    history.replaceState(null, '', agent ? `#agent=${encodeURIComponent(refOf(agent, store.all.values()))}` : location.pathname + location.search);
    markSelectedRows();
    showCard(cardFor !== null);
    renderRoster();
    inbox.render();
    renderLedger();
  }

  function showCard(open: boolean) {
    const shown = open ? selected : null;
    if (shown !== cardFor) {
      cardFor = shown;
      usage.watch(shown);
    }
    document.body.classList.toggle('has-card', shown !== null);
    renderCard();
  }

  // ─── unit menu

  const menu = $('#unit-menu');
  let menuFor: string | null = null;
  let menuAt = { x: 0, y: 0 };
  const DOUBLE_TAP_MS = 500;
  let lastTap = { id: '', at: 0 };
  const linkItem = (agentId: string, l: LinkLook, hint = '') => {
    const popped = hasOwnTab(agentId, l.name);
    const data = `data-agent="${esc(agentId)}" data-link="${esc(l.name)}" data-href="${esc(l.href)}"`;
    return `<span class="linkrow"><a class="link" href="${esc(l.href)}" target="_blank" rel="noopener noreferrer" ${data} data-k="link/${esc(l.name)}"><i>${esc(l.icon)}</i><span>${esc(l.label)}<small>${hint}${esc(l.host)}</small></span></a>`
      + `<span class="linkbtns"><button type="button" class="linkbtn" data-open ${data} data-k="open/${esc(l.name)}" title="${popped ? 'In its own tab' : 'In the shared tab'}">Open</button>`
      + `<button type="button" class="linkbtn${popped ? ' on' : ''}" data-popout ${data} data-k="own/${esc(l.name)}" title="${popped ? 'Its own tab is open: links for this agent go there' : 'In its own tab (or Shift + double-tap on the map)'}">${popped ? 'Its tab' : 'New tab'}</button></span></span>`;
  };

  const linkTo = (agentId: string, l: LinkLook): AgentLink => ({ agentId, link: l.name, href: l.href });
  const webLink = (a: Agent) => linksOf(a).find((l) => l.name === 'web');

  // Defer a Shift-open until after native dispatch, or Chrome opens a new window.
  function openAgentLink(l: AgentLink, tab: Tab, shiftHeld: boolean) {
    if (l.link !== 'artifacts' && agentExists(l.agentId)) select(l.agentId);
    const go = () => {
      if (!openLink(l, tab)) window.open(l.href, '_blank', 'noopener,noreferrer');
      if (selected === l.agentId) renderCard(); // New tab turns into "Its tab" while it is open
    };
    if (shiftHeld) setTimeout(go);
    else go();
  }

  const artifactPanel = mountArtifactPanel((agentId, artifact, tab) => {
    openAgentLink({ agentId, link: 'artifacts', href: artifact.url, itemId: artifact.url }, tab, false);
  });

  function showArtifacts(id: string, at: { x: number; y: number }) {
    const agent = store.agents.get(id);
    if (!agent) return;
    select(id);
    closeMenu();
    artifactPanel.open(agent, at);
  }

  function showSchedules(agentId: string | null) {
    if (agentId && agentExists(agentId)) select(agentId);
    closeMenu();
    artifactPanel.close();
    upcoming.setAgent(agentId);
    if (folds.has('right')) togglePanel('right');
    setTab('upcoming');
  }

  const tokenChip = (b: Badge) => {
    const name = b.icon ? iconName(b.icon) : null;
    const icon = name ? iconSvg(name, 12) : esc(b.icon);
    return `<span class="token${b.urgency === 'alarm' ? ' alarm' : ''}${b.ruled ? '' : ' unruled'}"${b.color ? ` style="--c:${b.color}"` : ''} title="${esc(b.name)} · ${esc(b.source)}${b.ruled ? '' : ' · no rule'}">${icon}${esc(b.text || b.name)}</span>`;
  };

  const menuWaits = pressGuard(menu, renderMenu);
  function renderMenu(): void {
    if (menuWaits()) return;
    const a = menuFor ? store.agents.get(menuFor) : undefined;
    if (!a) { closeMenu(); return; }
    const k = kindOf(a.kind), st = statusOf(a.status);
    const links = linksOf(a).map((l) => linkItem(a.id, l, l.name === 'web' ? 'double-tap · ' : '')).join('');
    const scheduleCount = currentScheduleCounts().get(a.id) ?? 0;
    draw(menu, `<header style="--k:${k.c};--s:${st.c}"><i>${esc(k.glyph)}</i><b>${esc(a.name)}</b><small>${esc(st.label)}</small></header>
      <button type="button" class="link" data-info data-k="info"><i>ⓘ</i><span>Show info<small>status, folder, spend, events</small></span></button>${a.artifacts?.length ? `<button type="button" class="link" data-artifacts="${esc(a.id)}" data-k="artifacts"><i>${iconSvg('artifacts')}</i><span>Artifacts<small>${a.artifacts.length} available</small></span></button>` : ''}${scheduleCount ? `<button type="button" class="link" data-schedules="${esc(a.id)}" data-k="schedules"><i>${iconSvg('clock')}</i><span>Upcoming<small>${scheduleCount} schedules</small></span></button>` : ''}${links}`);
    menu.hidden = false;
    const r = menu.getBoundingClientRect(), pad = 8;
    const below = menuAt.y + 14 + r.height <= innerHeight - pad;
    menu.style.left = `${Math.min(Math.max(pad, menuAt.x + 10), innerWidth - r.width - pad)}px`;
    menu.style.top = `${below ? menuAt.y + 14 : Math.max(pad, menuAt.y - 14 - r.height)}px`;
  }

  function closeMenu() {
    menuFor = null;
    menu.hidden = true;
  }

  function tap(id: string | null, at: MapTap) {
    const agent = id ? store.agents.get(id) : undefined;
    if (!id || !agent) { closeMenu(); select(null); return; }
    if (at.action) {
      lastTap = { id: '', at: 0 };
      if (at.action === 'artifacts') showArtifacts(id, at);
      else showSchedules(id);
      return;
    }
    const double = lastTap.id === id && at.t - lastTap.at < DOUBLE_TAP_MS;
    lastTap = double ? { id: '', at: 0 } : { id, at: at.t };
    const web = double && webLink(agent);
    if (web) {
      closeMenu();
      openAgentLink(linkTo(id, web), at.shift ? 'own' : 'shared', at.shift);
      return;
    }
    select(id);
    menuFor = id;
    menuAt = at;
    renderMenu();
  }

  function flyTo(id: string, sync = false) {
    closeMenu();
    if (!sync || selected !== id) select(id, sync);
    setTab('map');
    // After switching tabs, let resize and Fit run before the flight.
    requestAnimationFrame(() => requestAnimationFrame(() => { if (selected === id) map.focus(id); }));
  }

  // ─── inbox: a row opens the agent where it runs and flies the map there.

  function goTo(id: string, shift: boolean) {
    const a = store.agents.get(id);
    if (!a) return;
    const web = webLink(a);
    if (web) openAgentLink(linkTo(id, web), shift ? 'own' : 'shared', shift);
    flyTo(id, true);
  }
  const inbox = mountInbox($('.left'), { selected: () => selected, pills: pillsOf, go: goTo });
  // Only the phone card covers the map; on desktop the card occupies its own row.
  const mapEl = $('#map');
  new ResizeObserver(() => {
    map.setInset(card.offsetHeight ? Math.max(0, mapEl.getBoundingClientRect().bottom - card.getBoundingClientRect().top) : 0);
  }).observe(card);

  document.addEventListener('pointerdown', (e) => {
    if (!menu.hidden && !menu.contains(e.target as Node)) closeMenu();
  }, true);
  document.addEventListener('wheel', () => { if (!menu.hidden) closeMenu(); }, { capture: true, passive: true });
  addEventListener('resize', closeMenu);
  menu.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (t.closest('[data-info]') && menuFor) {
      select(menuFor, true);
      showCard(true);
      closeMenu();
    } else if (t.closest('a, [data-open], [data-popout]')) setTimeout(closeMenu);
  });

  document.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    const artifactButton = t.closest<HTMLElement>('[data-artifacts]');
    if (artifactButton?.dataset.artifacts) {
      e.preventDefault();
      const rect = artifactButton.getBoundingClientRect();
      showArtifacts(artifactButton.dataset.artifacts, { x: rect.left, y: rect.bottom });
      return;
    }
    const scheduleButton = t.closest<HTMLElement>('[data-schedules]');
    if (scheduleButton?.dataset.schedules) { e.preventDefault(); showSchedules(scheduleButton.dataset.schedules); return; }
    const button = t.closest<HTMLElement>('[data-open], [data-popout]');
    const el = button ?? t.closest<HTMLElement>('a[data-link]');
    if (!el) return;
    const { agent: agentId, link, href } = el.dataset;
    if (!agentId || !link || !href) return;
    // Leave a modified click to the browser's native link handling.
    if (!button && (e.ctrlKey || e.metaKey || e.button !== 0)) return;
    e.preventDefault();
    openAgentLink({ agentId, link, href }, el.hasAttribute('data-popout') ? 'own' : 'shared', e.shiftKey);
  });

  function fromHash() {
    const m = /(?:^#|&)agent=([^&]+)/.exec(location.hash);
    if (!m) return;
    let ref: string;
    try { ref = decodeURIComponent(m[1]); } catch { return; }
    const a = agentByRef(ref, store.all.values());
    if (a) flyTo(a.id);
  }

  // ─── top bar

  function renderStats() {
    const counts = new Map<string, number>();
    for (const { status } of store.agents.values()) counts.set(status, (counts.get(status) ?? 0) + 1);
    const ns = [...store.nodes.values()];
    const online = ns.filter((n) => n.state === 'online').length;
    const cells: string[] = [
      cell('computers', `${online}/${ns.length}`, online === ns.length ? nodeStateOf('online').c : nodeStateOf('stale').c),
      cell('agents', String(store.agents.size), 'var(--txt)'),
    ];
    for (const s of STATUS_ORDER) {
      const n = counts.get(s) ?? 0;
      if (n || s === 'working' || s === 'blocked') cells.push(cell(statusOf(s).label, String(n), n ? statusOf(s).c : 'var(--faint)', s));
    }
    stats.innerHTML = cells.join('');
    counter.update();
  }
  const cell = (label: string, value: string, c: string, status?: string) =>
    `<div class="stat${status ? ` st-${status}` : ''}"><small>${esc(label)}</small><b style="color:${c}">${esc(value)}</b></div>`;

  function renderConn() {
    const label = { loading: 'CONNECTING', live: 'LIVE', reconnecting: 'RECONNECTING', error: 'ERROR' }[store.conn];
    conn.className = `conn ${store.conn}`;
    conn.title = store.error ?? (store.conn === 'live' ? `following the event stream from seq ${store.lastSeq}` : '');
    conn.innerHTML = `<i></i><span>${label}</span>`;
  }

  // ─── units list

  let rowTap: { id: string; at: number; timer: number } | null = null;
  let rosterDirty = false;
  window.addEventListener('blur', cancelRowTap);
  const rosterPressed = trackPress(roster, flushRoster);

  function flushRoster() {
    if (rosterDirty && rowTap === null) renderRoster();
  }

  function cancelRowTap() {
    if (rowTap) clearTimeout(rowTap.timer);
    rowTap = null;
  }

  function renderRoster() {
    // A live reorder must not move or replace the second click's target.
    if (rosterPressed() || rowTap !== null) { rosterDirty = true; return; }
    rosterDirty = false;
    const agents = [...store.agents.values()].filter((a) => !presence.packed.has(a.id));
    const away = store.agents.size - agents.length;
    unitsCount.textContent = `${agents.filter((a) => isUp(a.status)).length}/${agents.length} up${away ? ` · ${away} packed away` : ''}`;
    if (!agents.length) {
      const why = store.conn === 'loading' ? 'Loading…' : filterActive() && store.all.size ? 'No agents match the filter.' : away ? 'Every agent is packed away (quiet for over a week): search finds them.' : 'No agents visible to this token.';
      draw(roster, `<p class="empty">${why}</p>`);
      return;
    }
    const at = presence.at;
    const groups = groupAgents(agents, (a) => `${a.node_id}/${a.space_id}`);
    const recency = (list: Agent[]) => Math.max(-Infinity, ...list.map((a) => at(a) ?? -Infinity));
    const titled = [...groups].map(([key, list]) => {
      const name = store.spaces.get(list[0].space_id)?.name ?? list[0].space_slug;
      return { key, list, name, when: recency(list), title: `${name} ${list[0].node_name}` };
    }).sort((a, b) => b.when - a.when || a.title.localeCompare(b.title));
    draw(roster, titled.map(({ key, list, name }) => {
      const a0 = list[0];
      const where = `data-node="${esc(a0.node_id)}" data-space="${esc(a0.space_id)}"`;
      const open = !sections.has(key);
      const small = `${esc(a0.node_name)}${open ? '' : ` · ${list.length} agent${list.length === 1 ? '' : 's'}`}${presence.packedLabel(a0.node_id, a0.space_id)}`;
      return `<div class="group" style="--c:${spaceColor(a0.space_slug)}">${header('space', { key, name, small, where })}${open ? sectionBody(byRecency(store.teams(list), at), where, key) : ''}</div>`;
    }).join(''));
  }

  interface Head { key: string; name: string; small: string; where: string }

  function header(kind: 'space' | 'team', h: Head): string {
    const open = !sections.has(h.key);
    const tag = kind === 'space' ? 'h3' : 'h4';
    return `<${tag}><button type="button" class="secfold" data-section="${esc(h.key)}" data-k="section/${esc(h.key)}" aria-expanded="${open}" aria-label="${open ? 'Fold' : 'Unfold'} ${esc(h.name)}">${open ? '▾' : '▸'}</button>`
      + `<button type="button" class="goto" ${h.where} data-k="goto/${esc(h.key)}" title="Show this ${kind} on the map"><i></i>${esc(h.name)}<small>${h.small}</small></button></${tag}>`;
  }

  function sectionBody(items: Item[], where: string, key: string): string {
    const { shown, quiet } = foldQuiet(items, quietAgent);
    if (!quiet.length) return itemRows(shown, where, key);
    const n = quiet.reduce((sum, i) => sum + ('agent' in i ? 1 : teamMembers(i.team).length), 0);
    const open = sections.has(`quiet/${key}`);
    return `${itemRows(shown, where, key)}<button type="button" class="quietfold" data-quiet="${esc(key)}" data-k="quiet/${esc(key)}" aria-expanded="${open}" title="Agents outside the most recent third, at the map's dimmest">${open ? '▾' : '▸'} ${n} quiet</button>${open ? itemRows(quiet, where, key) : ''}`;
  }

  function itemRows(items: Item[], where: string, parent: string): string {
    return items.map((i) => {
      if ('agent' in i) return row(i.agent);
      const lead = i.team.manager;
      const key = `${parent}/${lead?.id ?? ''}`;
      const open = !sections.has(key);
      const members = teamMembers(i.team);
      const working = members.filter((a) => a.status === 'working').length;
      const head: Head = { key, name: lead?.name ?? '', small: `team · ${members.length}${working ? ` · ${working} working` : ''}`, where: `${where} data-lead="${esc(lead?.id ?? '')}"` };
      return `<section class="team">${header('team', head)}${open ? sectionBody(i.items, where, key) : ''}</section>`;
    }).join('');
  }

  const ROW_DIMMEST = 0.4;

  // Keep even the dimmest names legible.
  function rowLight(a: Agent): number {
    if (!settings.dimQuiet || a.status === 'blocked' || a.id === selected) return 1;
    const b = presence.lit.get(a.id) ?? 1;
    return Math.round((ROW_DIMMEST + (1 - ROW_DIMMEST) * (b - DIMMEST) / (1 - DIMMEST)) * 100) / 100;
  }

  const quietAgent = (a: Agent) => settings.dimQuiet && isQuiet(presence.lit.get(a.id) ?? 1, a, selected);

  function row(a: Agent): string {
    const st = statusOf(a.status);
    const pills = pillsOf(a);
    const svc = settings.showService ? serviceOf(a) : null;
    const modelId = a.inference?.model?.id;
    const svcPip = svc ? `<i class="svc" style="--sv:${svc.color}" role="img" aria-label="${esc(svc.label)}" title="${esc(svc.label)}${modelId ? ` · ${esc(modelId)}` : ''}">${esc(svc.glyph)}</i>` : '';
    return `<div class="unit st-${esc(a.status)}${a.id === selected ? ' sel' : ''}" data-unit="${esc(a.id)}" style="--s:${st.c};--lit:${rowLight(a)}">
      <button type="button" class="unit-target" data-id="${esc(a.id)}" data-k="${esc(a.id)}">${statusIcon(a.status)}${rowName(a, a.id === selected)}${svcPip}</button>
      ${pills ? `<span class="pills">${pills}</span>` : ''}
      <span class="bar"></span>
    </div>`;
  }

  const rowName = (a: Agent, selectedRow: boolean) => (selectedRow ? wholeNameHtml(a.name) : shortNameHtml(a.name));

  // Selection must show immediately even during the double-tap delay.
  function markSelectedRows() {
    for (const el of roster.querySelectorAll<HTMLElement>('.unit')) {
      const on = el.dataset.unit === selected;
      if (el.classList.contains('sel') === on) continue;
      el.classList.toggle('sel', on);
      const nm = el.querySelector('.nm'), a = store.agents.get(el.dataset.unit ?? '');
      if (nm && a) nm.outerHTML = rowName(a, on);
      if (on) el.scrollIntoView({ block: 'nearest' });
    }
  }

  function pillsOf(a: Agent): string {
    return (presence.badges.get(a.id) ?? []).filter((b) => b.ruled).map((b) => badgePill(b, a.id)).join('');
  }

  function badgePill(b: Badge, agentId: string): string {
    const look = badgeLook(b, false);
    const name = look.icon ? iconName(look.icon) : null;
    const icon = name ? iconSvg(name, 11) : look.icon ? `<span class="emo">${esc(look.icon)}</span>` : '';
    const content = `${icon}${look.marker ? '' : esc(look.text)}`;
    const attributes = `class="badge${look.marker ? ' marker' : ''}${b.urgency === 'alarm' ? ' alarm' : ''}"${b.color ? ` style="--c:${b.color}"` : ''} title="${esc(b.name)}${b.text ? ` · ${esc(b.text)}` : ''}"`;
    return b.action
      ? `<button type="button" ${attributes} data-${b.action}="${esc(agentId)}" aria-label="Open ${esc(b.text)} ${b.action}">${content}</button>`
      : `<span ${attributes}>${content}</span>`;
  }

  function showSpace(node: string, space: string, lead?: string) {
    closeMenu();
    setTab('map');
    requestAnimationFrame(() => requestAnimationFrame(() => map.focusSpace(node, space, lead || undefined)));
  }

  // Select immediately, but wait to fly: a second tap opens the web link instead (Shift: own tab).
  roster.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (t.closest('[data-artifacts], [data-schedules]')) { cancelRowTap(); return; }
    const fold = t.closest<HTMLElement>('[data-section], [data-quiet]');
    if (fold) {
      cancelRowTap();
      toggleSection(fold.dataset.section ?? `quiet/${fold.dataset.quiet ?? ''}`);
      renderRoster();
      return;
    }
    const head = t.closest<HTMLElement>('[data-space]');
    if (head?.dataset.node && head.dataset.space) { cancelRowTap(); showSpace(head.dataset.node, head.dataset.space, head.dataset.lead); return; }
    const id = t.closest<HTMLElement>('[data-unit]')?.dataset.unit;
    if (!id) return;
    const double = rowTap?.id === id && e.timeStamp - rowTap.at < DOUBLE_TAP_MS;
    cancelRowTap();
    if (double) {
      const a = store.agents.get(id);
      const web = a ? webLink(a) : undefined;
      if (web) openAgentLink(linkTo(id, web), e.shiftKey ? 'own' : 'shared', e.shiftKey);
      else flyTo(id);
      flushRoster();
      return;
    }
    select(id);
    rowTap = { id, at: e.timeStamp, timer: window.setTimeout(() => { rowTap = null; if (agentExists(id)) flyTo(id, true); flushRoster(); }, DOUBLE_TAP_MS) };
  });
  presence.onChange(() => { renderRoster(); inbox.render(); }); // dimming and badges follow the map

  // ─── unit card (read-only)

  const cardWaits = pressGuard(card, renderCard);
  /** The card's spend block as last written: it is swapped apart from the rest (renderCardUsage). */
  let cardUsage = '';

  function renderCard(): void {
    if (cardWaits()) return;
    const a = cardFor ? store.agents.get(cardFor) : undefined;
    if (!a) { draw(card, ''); return; }
    const k = kindOf(a.kind), st = statusOf(a.status);
    const team = store.reports(a.id), links = linksOf(a);
    const host = hostOf(a.node_id), where = runsIn(a);
    const since = store.statusSince.get(a.id);
    const space = store.spaces.get(a.space_id);
    const node = store.nodes.get(a.node_id);
    const policy = launches(node?.host);
    // What a host never reports is said once, not shown as an unknown that the next report might fill.
    const unreported = `<span class="dim">not reported by ${esc(host.name)}</span>`;
    const model = reports(node?.host, 'model')
      ? `<dt>observed model</dt><dd>${rawObservation(a.inference?.model?.id)}${observationSource(a.inference?.model)}</dd>
          <dt>provider</dt><dd>${rawObservation(a.inference?.model?.provider)}</dd>`
      : `<dt>model</dt><dd>${unreported}</dd>`;
    const effort = reports(node?.host, 'effort')
      ? `<dt>configured effort</dt><dd>${rawObservation(a.inference?.effort?.configured)}</dd>
          <dt>reported effort</dt><dd>${rawObservation(a.inference?.effort?.level)}${observationSource(a.inference?.effort)}</dd>`
      : `<dt>effort</dt><dd>${unreported}</dd>`;
    const scheduleCount = currentScheduleCounts().get(a.id) ?? 0;
    const channels = a.channels.map((c) =>
      `<li><i style="background:${channelColor(c.state)}"></i>${esc(c.type)}${c.label ? ` · ${esc(c.label)}` : ''}<small>${esc(c.state)} · ${esc(c.source)}</small></li>`).join('') || '<li class="empty">none</li>';
    const events = store.agentEvents(a.id, 25).map(eventItem).join('') || '<li class="empty">no events in the log</li>';
    const scrolled = [...card.querySelectorAll<HTMLElement>('.body > *, .recent ol')].map((el) => el.scrollTop);
    const redrawn = draw(card, `
      <header style="--k:${k.c};--s:${st.c};--sp:${spaceColor(a.space_slug)}">
        <span class="badge" title="${esc(k.label)}">${portrait(a)}</span>
        <div class="title"><b>${esc(a.name)}</b><small>${esc(k.label)} · <span class="sp">${esc(space?.name ?? a.space_slug)}</span> · ${esc(a.node_name)}</small></div>
        <span class="pill st-${esc(a.status)}">${esc(st.icon)} ${esc(st.label)}${since ? ` · <time data-at="${esc(since)}">${ago(since)}</time>` : ''}</span>
        <button type="button" class="fold" data-fold="card" data-k="fold" title="Fold the card" aria-label="Fold the unit card" aria-expanded="${!folds.has('card')}">▾</button>
        <button type="button" class="close" data-k="close" aria-label="Close">✕</button>
      </header>
      <div class="body">
        <dl>
          ${links.length ? `<dt>open</dt><dd class="links">${links.map((l) => linkItem(a.id, l)).join('')}</dd>` : ''}
          ${a.tokens?.length ? `<dt>tokens</dt><dd class="tokens">${coalesce(badgesFor(a.tokens, badges.rules)).map(tokenChip).join('')}</dd>` : ''}
          ${a.artifacts?.length ? `<dt>artifacts</dt><dd><button type="button" class="chip" data-artifacts="${esc(a.id)}" data-k="artifacts">${iconSvg('artifacts')} ${a.artifacts.length} artifacts</button></dd>` : ''}
          ${scheduleCount ? `<dt>upcoming</dt><dd><button type="button" class="chip" data-schedules="${esc(a.id)}" data-k="schedules">${iconSvg('clock')} ${scheduleCount} schedules</button></dd>` : ''}
          ${a.reports_to ? `<dt>reports to</dt><dd>${reportsTo(a)}</dd>` : ''}
          ${team.length ? `<dt>team</dt><dd class="team">${team.map(agentButton).join('')}</dd>` : ''}
          <dt>folder</dt><dd class="path" title="${esc(a.cwd)}">${esc(a.cwd)}</dd>
          <dt>${esc(host.instance)}</dt><dd>${where ? `<code>${esc(where)}</code>` : '<span class="dim">not reported</span>'}</dd>
          <dt>computer</dt><dd>${esc(a.node_name)} <span style="color:${nodeStateOf(node?.state ?? a.node_state).c}">${esc(nodeStateOf(node?.state ?? a.node_state).label)}</span>${host.name ? ` · ${esc(host.name)}` : ''}</dd>
          <dt>session</dt><dd class="path" title="${esc(a.current_session ?? '')}">${a.current_session ? esc(basename(a.current_session)) : '<span class="dim">unknown</span>'}</dd>
          ${a.session_id && a.session_id !== a.current_session ? `<dt>resume</dt><dd class="path" title="${esc(a.session_id)}">${esc(basename(a.session_id))}</dd>` : ''}
          ${model}
          ${effort}
          <dt>profile</dt><dd><code>${esc(a.profile)}</code>${a.workspace_label ? ` · workspace ${esc(a.workspace_label)}` : ''}</dd>
          ${policy ? `<dt>policy</dt><dd>${a.enabled ? 'enabled' : 'disabled'} · ${a.resume ? 'resumes its session' : 'fresh start'} · ${a.relaunch_on_exit ? 'relaunches on exit' : 'stays down on exit'}</dd>` : ''}
          ${a.tags.length ? `<dt>tags</dt><dd>${a.tags.map((t) => `<code>${esc(t)}</code>`).join(' ')}</dd>` : ''}
          ${a.notes ? `<dt>notes</dt><dd>${esc(a.notes)}</dd>` : ''}
          <dt>channels</dt><dd><ul class="chans">${channels}</ul></dd>
        </dl>
        <div class="recent"><h3>RECENT EVENTS</h3><ol>${events}</ol></div>
      </div>`);
    if (redrawn) cardUsage = '';
    renderCardUsage();
    if (redrawn) card.querySelectorAll<HTMLElement>('.body > *, .recent ol').forEach((el, i) => { el.scrollTop = scrolled[i] ?? 0; });
  }

  /** The card's spend block alone: live usage changes it every few seconds, and it has no controls to lose. */
  function renderCardUsage() {
    if (cardWaits()) return;
    const recent = card.querySelector('.recent');
    if (!cardFor || !recent) return;
    const html = usageBlock(cardFor);
    if (html === cardUsage) return;
    const old = card.querySelector<HTMLElement>('.usage');
    const top = old?.scrollTop ?? 0;
    if (old) old.outerHTML = html;
    else recent.insertAdjacentHTML('beforebegin', html);
    cardUsage = html;
    const next = card.querySelector<HTMLElement>('.usage');
    if (next) next.scrollTop = top;
  }

  function agentButton(a: Agent): string {
    const id = esc(a.id);
    return `<button type="button" class="goto" data-goto="${id}" data-k="goto/${id}" style="--s:${statusOf(a.status).c}"><i></i>${esc(a.name)}</button>`;
  }

  function reportsTo(a: Agent): string {
    const r = a.reports_to;
    if (!r) return '';
    if (!('type' in r)) return `<span class="dim">an agent in a space you can't see</span>`;
    if (r.type === 'person') return `${esc(r.name)} <span class="dim">· person</span>`;
    const boss = store.agents.get(r.agent_id);
    if (boss) return agentButton(boss) + (boss.space_slug === a.space_slug ? '' : ` <span class="dim">· ${esc(r.space)}</span>`);
    return `${esc(r.name)} <span class="dim">· ${r.retired ? 'retired' : esc(r.space)}</span>`;
  }

  card.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    if (target.closest('.close')) showCard(false);
    const go = target.closest<HTMLElement>('[data-goto]')?.dataset.goto;
    if (go) flyTo(go);
  });

  // ─── the card's recent events

  function eventItem(e: RostrEvent): string {
    const d = describe(e);
    const type = e.type === 'unknown' ? e.wireType : e.type;
    return `<li class="${d.quiet ? 'quiet' : ''}" style="--c:${d.c}" title="${esc(new Date(e.at).toLocaleString())} · ${esc(type)} · seq ${e.seq}">
      <time>${clock(e.at)}</time><i>${esc(d.icon)}</i><span><b>${esc(d.who)}</b> ${d.what}</span></li>`;
  }

  function rowsFlyTo(list: HTMLElement, rows: string, idOf: (row: HTMLElement) => string | undefined) {
    const go = (e: Event) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>(rows);
      const id = row ? idOf(row) : undefined;
      if (!id || !store.agents.has(id)) return false;
      flyTo(id);
      return true;
    };
    list.addEventListener('click', go);
    list.addEventListener('keydown', (e) => {
      if (plainKey(e) && (e.key === 'Enter' || e.key === ' ') && go(e)) e.preventDefault();
    });
  }

  // ─── spend ledger

  const ledgerWaits = pressGuard(ledgerEl, renderLedger);
  function renderLedger(): void {
    if (document.body.dataset.view !== 'spend' || ledgerWaits()) return;
    draw(ledgerEl, ledger(selected));
  }

  function renderUpcoming() {
    if (document.body.dataset.view !== 'upcoming') return;
    upcoming.render({
      schedules: schedules.items, state: schedules.state, error: schedules.error,
      spaceSlugs: filter.spaces, navigableAgents: new Set(store.agents.keys()),
    });
  }

  function renderLimits() {
    if (document.body.dataset.view !== 'limits') return;
    draw(limitsEl, limitsHtml(limits));
  }

  rowsFlyTo(ledgerEl, 'tr[data-id]', (row) => row.dataset.id);

  // ─── phone tabs

  function setTab(tab: string) {
    document.body.dataset.tab = tab;
    map.setCovered(tab !== 'map');
    for (const b of document.querySelectorAll<HTMLElement>('.tabs button')) {
      b.classList.toggle('on', b.dataset.tab === tab);
      b.setAttribute('aria-current', b.dataset.tab === tab ? 'page' : 'false');
    }
    if (tab === 'units' || tab === 'spend' || tab === 'upcoming' || tab === 'limits') setView(tab);
    // The selected agent's row, scrolled to while the list was hidden, is brought into view now.
    if (tab === 'units') roster.querySelector('.unit.sel')?.scrollIntoView({ block: 'nearest' });
  }
  for (const b of document.querySelectorAll<HTMLElement>('.tabs button')) b.addEventListener('click', () => {
    if (b.dataset.tab === 'upcoming') upcoming.setAgent(null);
    setTab(b.dataset.tab ?? 'map');
  });

  // The right panel shows units, session usage, the schedule inventory or subscription limits.
  const viewTabs = [...document.querySelectorAll<HTMLButtonElement>('.views button[role="tab"]')];
  function setView(view: string) {
    document.body.dataset.view = view;
    for (const b of viewTabs) {
      const on = b.dataset.view === view;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
    }
    renderLedger();
    renderUpcoming();
    renderLimits();
  }
  for (const b of viewTabs) b.addEventListener('click', () => {
    if (b.dataset.view === 'upcoming') upcoming.setAgent(null);
    setView(b.dataset.view ?? 'units');
  });
  $('.views').addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    const i = viewTabs.indexOf(e.target as HTMLButtonElement);
    if (i < 0) return;
    let next = -1;
    if (e.key === 'ArrowRight') next = (i + 1) % viewTabs.length;
    else if (e.key === 'ArrowLeft') next = (i - 1 + viewTabs.length) % viewTabs.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = viewTabs.length - 1;
    if (next < 0) return;
    e.preventDefault();
    const tab = viewTabs[next];
    if (tab.dataset.view === 'upcoming') upcoming.setAgent(null);
    setView(tab.dataset.view ?? 'units');
    tab.focus();
  });
  setView('units');
  setTab('map');

  // ─── wiring

  $('#fit').addEventListener('click', () => map.fit());
  const plainKey = (e: KeyboardEvent) => !e.defaultPrevented && !e.isComposing && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey;
  addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.isComposing || e.repeat || document.querySelector('dialog[open]')) return;
    if (e.key.toLowerCase() === 'k' && (e.ctrlKey !== e.metaKey) && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      openSearch(true);
      return;
    }
    if (!plainKey(e) || !searchMenu.hidden) return;
    if (e.target instanceof HTMLElement && (e.target.closest('input, textarea, select') || e.target.isContentEditable)) return;
    // An open popover takes the key: its own Escape closes it, and nothing else.
    if (!settingsMenu.hidden || !filterMenu.hidden || !badgesDialog.hidden) return;
    if (e.key === 'Escape') { if (!menu.hidden) closeMenu(); else if (cardFor !== null) showCard(false); else select(null); }
    if (e.key === 'i' && selected) showCard(cardFor === null);
    if (e.key === 'f' || e.key === 'F') map.fit();
    if (e.key === '[') togglePanel('left');
    if (e.key === ']') togglePanel('right');
    if (e.key === '/') { e.preventDefault(); openSearch(true); }
    if (e.key === '.') { e.preventDefault(); inbox.step(1); }
    if (e.key === ',') { e.preventDefault(); inbox.step(-1); }
    if (e.key === '>') { e.preventDefault(); inbox.nextWaiting(); }
  });

  // ─── collapsible panels

  function applyFolds() {
    for (const p of ['left', 'right', 'card']) document.body.classList.toggle(`fold-${p}`, folds.has(p));
    for (const b of document.querySelectorAll<HTMLElement>('[data-fold]')) b.setAttribute('aria-expanded', String(!folds.has(b.dataset.fold ?? '')));
  }
  function togglePanel(panel: string) {
    toggleFold(panel);
    applyFolds();
  }
  document.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-fold]');
    if (b?.dataset.fold) togglePanel(b.dataset.fold);
  });
  applyFolds();

  // ─── settings

  const settingsBtn = $('#settings-btn'), settingsMenu = $('#settings-menu');
  function bindCheckbox(selector: string, key: keyof typeof settings, changed?: () => void) {
    const input = $<HTMLInputElement>(selector);
    input.checked = settings[key];
    onPreferencesChanged((changed) => { if (changed.includes('settings')) input.checked = settings[key]; });
    input.addEventListener('change', () => {
      setSetting(key, input.checked);
      changed?.();
    });
  }
  bindCheckbox('#opt-map-details', 'mapDetails');
  bindCheckbox('#opt-show-service', 'showService', renderRoster);
  bindCheckbox('#opt-dim-quiet', 'dimQuiet', renderRoster);
  bindCheckbox('#opt-pack-quiet', 'packQuiet', () => map.refresh());
  bindCheckbox('#opt-hide-sleepers', 'hideSleepers');

  function refreshBadges() {
    map.refresh();
    renderRoster();
    inbox.render();
    renderCard();
  }
  const badgeEditor = mountBadgeEditor(badgesDialog, refreshBadges);
  $('#open-badges').addEventListener('click', () => { openSettings(false); badgeEditor.open(); });
  const characterEditor = mountModelCharacterEditor($<HTMLDialogElement>('#model-characters-dialog'), () => {
    map.refresh();
    renderCard();
  });
  const legend = mountLegend($('#legend'));
  function openDialog(dialog: { open(): void }) {
    closeMenu();
    artifactPanel.close();
    badgeEditor.close();
    openSearch(false);
    openFilter(false);
    openSettings(false);
    dialog.open();
  }
  $('#open-model-characters').addEventListener('click', () => openDialog(characterEditor));
  $('#legend').addEventListener('click', () => openDialog(legend));
  /** A header menu: opening one closes the others and focuses its first control; Escape closes it and returns focus to its button. */
  function menuToggle(button: HTMLElement, panel: HTMLElement, first: string, onOpen: () => void) {
    const open = (show: boolean, restoreFocus = false) => {
      const hadFocus = panel.contains(document.activeElement);
      panel.hidden = !show;
      button.setAttribute('aria-expanded', String(show));
      if (show) {
        closeMenu();
        badgeEditor.close();
        openSearch(false);
        onOpen();
        panel.querySelector<HTMLElement>(first)?.focus({ preventScroll: true });
      } else if (restoreFocus && hadFocus) button.focus({ preventScroll: true });
    };
    button.addEventListener('click', () => open(panel.hidden));
    addEventListener('keydown', (e) => {
      if (panel.hidden || !plainKey(e) || e.key !== 'Escape' || document.querySelector('dialog[open]')) return;
      e.preventDefault();
      open(false, true);
    });
    return open;
  }
  const openSettings = menuToggle(settingsBtn, settingsMenu, 'select, input, button', () => openFilter(false));
  document.addEventListener('click', (e) => {
    if (!settingsMenu.hidden && !(e.target as HTMLElement).closest('.settings')) openSettings(false);
  });

  const who = $('#who'), syncStatus = $('#preference-status');
  const messages: Record<SyncState, string> = {
    loading: 'Loading your settings…',
    pending: 'Saving your settings…',
    synced: 'Settings synced with rostr.',
    conflict: 'Settings changed elsewhere. Kept saved values for conflicting edits. Review before editing again.',
    offline: 'Settings not synced. Retrying on reconnect.',
    oversize: 'Settings exceed 64 KiB. Reduce saved rules or navigation history to sync.',
  };
  const showSync = (state: SyncState) => {
    syncStatus.hidden = false;
    syncStatus.textContent = messages[state];
  };
  const loadWho = () => source.me().then((m) => {
    who.innerHTML = m.tailscale_login
      ? `Viewing as <b>${esc(m.principal.name)}</b> · ${esc(m.tailscale_login)} via Tailscale`
      : `Viewing as <b>${esc(m.principal.name)}</b> · a shared token: everyone sees the same`;
    if (source.preferences) return connectPreferences(`${BASE}/${m.principal.id}`, source.preferences, showSync);
  }).catch(() => {
    who.textContent = 'rostr did not say who you are';
    if (source.preferences) showSync('offline');
  });
  store.onOpen(loadWho);
  if (source.preferences) {
    // Preferences are not part of the event stream.
    void loadWho();
    addEventListener('online', loadWho);
    setInterval(() => { if (!document.hidden) void loadWho(); }, 60_000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) void loadWho(); });
    onPreferencesChanged((changed) => {
      if (changed.includes('folded')) applyFolds();
      store.refilter();
    });
  }

  // ─── filter: spaces, services and tags

  const filterBtn = $('#filter-btn'), filterMenu = $('#filter-menu'), filterCount = $('#filter-count'), filterbar = $('#filterbar');
  const spaceName = (slug: string) => [...store.spaces.values()].find((s) => s.slug === slug)?.name ?? slug;
  const setOf = (kind?: string) => kind === 'space' ? filter.spaces : kind === 'service' ? filter.services : filter.tags;

  function renderFilter() {
    const n = filter.spaces.size + filter.tags.size + filter.services.size;
    filterCount.textContent = n ? String(n) : '';
    filterBtn.classList.toggle('on', n > 0);
    filterBtn.setAttribute('aria-label', n ? `Filter by space, service or tag, ${n} active` : 'Filter by space, service or tag');
    const focusedHere = () => filterMenu.contains(document.activeElement) || filterbar.contains(document.activeElement);
    const held = focusedHere();
    const chosen = [
      ...[...filter.spaces].map(spaceName),
      ...[...filter.services].map((id) => serviceById(id).label),
      ...[...filter.tags].map((t) => `#${t}`),
    ];
    filterbar.hidden = !n;
    draw(filterbar, n
      ? `<button type="button" class="what" data-open-filter data-k="what"><svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true"><path d="M1.5 2.5h13l-5 6v5l-3 1.5v-6.5z" fill="currentColor"/></svg>${esc(chosen.join(' · '))}<small>${store.agents.size} of ${store.all.size}</small></button><button type="button" class="clear" data-clear-filter data-k="clear" aria-label="Clear the filter" title="Clear the filter">✕</button>`
      : '');
    if (!filterMenu.hidden) {
      const { spaces, tags, services } = facets(store.all.values(), filter);
      const chip = (kind: 'space' | 'service' | 'tag', key: string, label: string, count: number, color?: string) =>
        `<button type="button" class="chip" data-filter-kind="${kind}" data-key="${esc(key)}" data-k="${kind}/${esc(key)}" aria-pressed="${setOf(kind).has(key)}"${color ? ` style="--c:${color}"` : ''}>${color ? '<i></i>' : ''}${esc(label)}<small>${count}</small></button>`;
      draw(filterMenu, `<h3>FILTER</h3>
      <h4>Spaces</h4><div class="chips">${[...spaces].sort(([a], [b]) => spaceName(a).localeCompare(spaceName(b))).map(([slug, count]) => chip('space', slug, spaceName(slug), count, spaceColor(slug))).join('')}</div>
      <h4>Services</h4><div class="chips">${services.size ? [...services].sort(([, a], [, b]) => b - a).map(([id, count]) => { const s = serviceById(id); return chip('service', id, s.label, count, s.color); }).join('') : '<p class="note">No model service reported yet.</p>'}</div>
      <h4>Tags</h4><div class="chips">${tags.size ? [...tags].sort(([a], [b]) => a.localeCompare(b)).map(([t, count]) => chip('tag', t, t, count)).join('') : '<p class="note">No agent has tags yet.</p>'}</div>
      <footer><span>${store.agents.size} of ${store.all.size} agents</span><button type="button" class="clear" data-clear-filter data-k="clear"${n ? '' : ' disabled'}>Clear</button></footer>`);
    }
    // Clearing takes its own control away (Clear disables itself, the bar hides): focus stays with the filter.
    if (held && !focusedHere()) ((filterMenu.hidden ? null : filterMenu.querySelector<HTMLElement>('.chip')) ?? filterBtn).focus();
  }

  function changeFilter() {
    saveFilter();
    store.refilter();
  }

  const openFilter = menuToggle(filterBtn, filterMenu, 'button:not(:disabled)', () => { openSettings(false); renderFilter(); });
  document.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    const chip = t.closest<HTMLElement>('[data-filter-kind]');
    const key = chip?.dataset.key;
    if (chip && key) {
      const set = setOf(chip.dataset.filterKind);
      if (!set.delete(key)) set.add(key);
      changeFilter();
    } else if (t.closest('[data-clear-filter]')) {
      filter.spaces.clear();
      filter.services.clear();
      filter.tags.clear();
      changeFilter();
    } else if (t.closest('[data-open-filter]')) openFilter(true);
    else if (!filterMenu.hidden && !t.closest('.filter')) openFilter(false);
  });


  const searchBtn = $('#search-btn'), searchMenu = $('#search-menu'), searchResults = $('#search-results');
  const searchQ = $<HTMLInputElement>('#search-q');
  let searchHits: Agent[] = [];
  let searchAt = 0;
  let searchReturnFocus: HTMLElement | null = null;

  const searchWaits = pressGuard(searchResults, renderSearch);
  function renderSearch(reset = false) {
    // Live activity reorders hits. Enter must still open the highlighted agent, or none if it left.
    const previous = searchAt;
    const highlighted = searchHits[previous]?.id;
    searchHits = searchAgents(store.agents.values(), searchQ.value, store.lastActive, Date.now());
    if (reset) searchAt = 0;
    else if (highlighted) searchAt = searchHits.findIndex((a) => a.id === highlighted);
    const held = searchResults.contains(document.activeElement);
    draw(searchResults, searchHits.length ? searchHits.map((a, i) => {
      const k = kindOf(a.kind), st = statusOf(a.status), t = store.lastActive.get(a.id);
      const when = a.status === 'working' ? 'now' : t ? ago(new Date(t).toISOString()) : 'not lately';
      const web = webLink(a);
      return `<li><button type="button" class="search-open"${i === searchAt ? ' aria-current="true"' : ''} data-find="${esc(a.id)}" data-k="open/${esc(a.id)}" aria-label="Open web UI for ${esc(a.name)}" title="${web ? 'Open web UI (Enter)' : 'No web UI link reported'}"${web ? '' : ' disabled'}><i style="color:${k.c}">${esc(k.glyph)}</i><span>${esc(a.name)}<small>${esc(a.space_slug)} · ${esc(when)}${web ? '' : ' · no web UI'}</small></span><em style="color:${st.c}">${esc(st.label)}</em></button><button type="button" class="search-select" data-find-select="${esc(a.id)}" data-k="select/${esc(a.id)}" aria-label="Select ${esc(a.name)} on map" title="Select on map without opening the web UI">Select</button></li>`;
    }).join('') : '<li class="none">No agent by that name</li>');
    if (held && !searchResults.contains(document.activeElement)) searchQ.focus();
    if (!reset && previous !== searchAt && searchAt >= 0 && document.activeElement === searchQ) {
      searchResults.children.item(searchAt)?.scrollIntoView({ block: 'nearest' });
    }
  }

  function openSearch(open: boolean) {
    const wasOpen = !searchMenu.hidden;
    searchMenu.hidden = !open;
    searchBtn.setAttribute('aria-expanded', String(open));
    if (!open) return;
    if (!wasOpen) {
      searchReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      searchQ.value = '';
      renderSearch(true);
      searchResults.scrollTop = 0;
      badgeEditor.close();
      openSettings(false);
      openFilter(false);
    }
    searchQ.focus();
  }

  function pick(id: string) {
    const agent = store.agents.get(id);
    const web = agent && webLink(agent);
    if (!web) { renderSearch(); return; }
    // Open in the input/click event, before the map's asynchronous flight, to retain popup permission.
    openAgentLink(linkTo(id, web), 'shared', false);
    openSearch(false);
    flyTo(id, true);
  }

  searchBtn.addEventListener('click', () => openSearch(searchMenu.hidden));
  searchQ.addEventListener('input', () => { renderSearch(true); searchResults.scrollTop = 0; });
  searchQ.addEventListener('keydown', (e) => {
    if (!plainKey(e)) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      searchAt = (e.key === 'ArrowDown' ? searchAt + 1 : Math.max(0, searchAt) - 1 + searchHits.length) % Math.max(1, searchHits.length);
      renderSearch();
      searchResults.children.item(searchAt)?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter' && searchHits[searchAt]) {
      e.preventDefault();
      pick(searchHits[searchAt].id);
    }
  });
  function restoreFocusAfterSearch() {
    const target = searchReturnFocus;
    if (target?.isConnected && target.getClientRects().length && !target.closest('[hidden], [inert], :disabled') && target !== document.body) {
      target.focus();
    }
    if (document.activeElement === searchQ || searchMenu.contains(document.activeElement) || document.activeElement === document.body) searchBtn.focus();
  }
  addEventListener('keydown', (e) => {
    if (searchMenu.hidden || !plainKey(e) || e.key !== 'Escape') return;
    e.preventDefault();
    openSearch(false);
    restoreFocusAfterSearch();
  });
  searchResults.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    const selectId = target.closest<HTMLElement>('[data-find-select]')?.dataset.findSelect;
    if (selectId && agentExists(selectId)) { openSearch(false); flyTo(selectId); return; }
    const id = target.closest<HTMLElement>('[data-find]')?.dataset.find;
    if (id) pick(id);
  });
  document.addEventListener('click', (e) => {
    if (!searchMenu.hidden && !(e.target as HTMLElement).closest('.search')) openSearch(false);
  });

  // A theme switch invalidates inline colors.

  const themeSel = $<HTMLSelectElement>('#theme');
  themeSel.innerHTML = THEMES.map((t) => `<option value="${t.id}">${esc(t.label)}</option>`).join('');
  themeSel.value = theme.id;
  themeSel.addEventListener('change', () => {
    const next = THEMES.find((t) => t.id === themeSel.value);
    if (next) theme.set(next.id);
  });
  function renderPanels() {
    renderRoster();
    inbox.render();
    renderCard();
    renderLedger();
    renderUpcoming();
  }

  theme.onChange(() => {
    themeSel.value = theme.id;
    map.refresh(); // district colours are fixed when the world is built
    renderStats();
    renderPanels();
  });
  addEventListener('hashchange', () => fromHash());

  let hashApplied = false;
  store.onChange(() => {
    renderFilter();
    if (selected && !store.agents.has(selected)) select(null);
    if (!menu.hidden) renderMenu(); // links follow the agent to where it runs
    if (!searchMenu.hidden && !searchWaits()) renderSearch();
    artifactPanel.update(store.agents.get(artifactPanel.agentId ?? ''));
    map.refresh();
    renderStats();
    renderConn();
    renderPanels();
    if (!hashApplied && store.agents.size) { hashApplied = true; fromHash(); }
  });
  store.onEvent((e) => {
    if (store.visible(e)) map.event(e); // filtered out: no effect
  });
  usage.onChange(() => {
    map.refresh();
    counter.update();
    renderRoster();
    renderCardUsage();
    renderLedger();
  });
  usage.onFrame((id, cost, toks) => map.usage(id, cost, toks));
  schedules.onChange(() => {
    refreshBadges();
    renderUpcoming();
    if (!menu.hidden) renderMenu();
  });

  limits.onChange(renderLimits);
  setInterval(renderLimits, 30_000); // countdowns and pace move without new data

  setInterval(() => {
    const now = Date.now();
    for (const t of document.querySelectorAll<HTMLElement>('time[data-at]')) t.textContent = ago(t.dataset.at, now);
  }, 5000);

  renderConn();
  renderCard();
  return { tap };
}
