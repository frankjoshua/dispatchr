import type { Agent, Artifact } from './types';
import type { Tab } from './tabs';
import { artifactList, artifactView, newestFirst } from './artifacts';
import { focusedWithin, node, placeChild, restoreFocus, setText } from './dom';
import './artifact-panel.css';

export interface ArtifactPanel {
  readonly agentId: string | null;
  open(agent: Agent, at: { x: number; y: number }): void;
  update(agent: Agent | undefined): void;
  close(): void;
}

let panelSequence = 0;

export function mountArtifactPanel(
  onOpen: (agentId: string, artifact: Artifact, tab: Tab) => void,
): ArtifactPanel {
  const panel = node('section', 'artifact-panel');
  panel.hidden = true;
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'false');
  const id = `artifact-panel-${++panelSequence}`;
  panel.setAttribute('aria-labelledby', `${id}-title`);
  panel.setAttribute('aria-describedby', `${id}-agent`);

  const header = node('header');
  const heading = node('div', 'artifact-panel-heading');
  const title = node('h2', '', 'Artifacts');
  title.id = `${id}-title`;
  const description = node('p');
  description.id = `${id}-agent`;
  const name = node('span');
  const count = node('span', 'artifact-panel-count');
  description.append(name, count);
  heading.append(title, description);
  const closeButton = node('button', 'artifact-panel-close', '×');
  closeButton.setAttribute('aria-label', 'Close artifacts');
  header.append(heading, closeButton);

  const body = node('div', 'artifact-panel-body');
  const list = node('ol', 'artifact-panel-list');
  const empty = node('p', 'artifact-panel-empty', 'No artifacts for this agent.');
  body.append(list, empty);
  panel.append(header, body);
  document.body.append(panel);

  let agentId: string | null = null;
  let at = { x: 0, y: 0 };
  let returnFocus: HTMLElement | null = null;
  type ArtifactRow = ReturnType<typeof createRow>;
  let rows: ArtifactRow[] = [];
  const focusClose = () => closeButton.focus({ preventScroll: true });

  function position() {
    if (panel.hidden) return;
    const viewport = window.visualViewport;
    const left = viewport?.offsetLeft ?? 0;
    const top = viewport?.offsetTop ?? 0;
    const width = viewport?.width ?? window.innerWidth;
    const height = viewport?.height ?? window.innerHeight;
    const pad = 8;
    panel.style.maxWidth = `${Math.max(0, width - pad * 2)}px`;
    panel.style.maxHeight = `${Math.max(0, height - pad * 2)}px`;
    const rect = panel.getBoundingClientRect();
    const below = at.y + 14;
    const y = below + rect.height <= top + height - pad ? below : at.y - 14 - rect.height;
    panel.style.left = `${Math.max(left + pad, Math.min(at.x + 10, left + width - rect.width - pad))}px`;
    panel.style.top = `${Math.max(top + pad, Math.min(y, top + height - rect.height - pad))}px`;
  }

  function close() {
    if (panel.hidden) return;
    const restore = panel.contains(document.activeElement);
    agentId = null;
    panel.hidden = true;
    if (restore && returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    returnFocus = null;
  }

  function createRow(artifact: Artifact, metadataJson: string) {
    const view = artifactView(artifact);
    const element = node('li', 'artifact-panel-item');
    const link = node('a', 'artifact-panel-link');
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.href = view.url;
    const title = node('strong', '', view.title);
    link.append(title, node('span', 'artifact-panel-host', view.host), node('span', 'artifact-panel-url', view.url));

    const actions = node('div', 'artifact-panel-actions');
    const open = node('button', '', 'Open');
    open.title = 'Open in the shared tab';
    const newTab = node('button', '', 'New tab');
    newTab.title = 'Open in its own tab';
    actions.append(open, newTab);

    const details = node('details');
    const metadata = node('pre', '', metadataJson);
    details.append(node('summary', '', 'Details'), metadata);
    element.append(link, actions, details);
    const row = { element, artifact, metadataJson, title, metadata };
    const invoke = (tab: Tab) => {
      if (agentId !== null) onOpen(agentId, row.artifact, tab);
    };
    link.addEventListener('click', (event) => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      invoke('shared');
    });
    open.addEventListener('click', () => invoke('shared'));
    newTab.addEventListener('click', () => invoke('own'));
    return row;
  }

  function render(agent: Agent) {
    const artifacts = newestFirst(artifactList(agent.artifacts));
    const scrollTop = body.scrollTop;
    const focused = focusedWithin(panel);
    setText(name, agent.name);
    setText(count, ` · ${artifacts.length} ${artifacts.length === 1 ? 'artifact' : 'artifacts'}`);

    // Match URL occurrences, not unique URLs: rostr may return several entries for one address.
    const available = new Map<string, ArtifactRow[]>();
    for (const row of rows) {
      const matches = available.get(row.artifact.url);
      if (matches) matches.push(row);
      else available.set(row.artifact.url, [row]);
    }
    rows = artifacts.map((artifact, index) => {
      const metadataJson = JSON.stringify(artifact.metadata, null, 2);
      const row = available.get(artifact.url)?.shift() ?? createRow(artifact, metadataJson);
      row.artifact = artifact;
      if (row.metadataJson !== metadataJson) {
        setText(row.title, artifactView(artifact).title);
        row.metadata.textContent = row.metadataJson = metadataJson;
      }
      placeChild(list, row.element, index);
      return row;
    });
    for (const matches of available.values()) {
      for (const row of matches) row.element.remove();
    }
    list.hidden = artifacts.length === 0;
    empty.hidden = artifacts.length !== 0;
    restoreFocus(focused, focusClose);
    body.scrollTop = scrollTop;
    position();
  }

  closeButton.addEventListener('click', close);
  for (const event of ['click', 'auxclick', 'dblclick', 'pointerup', 'keydown']) {
    panel.addEventListener(event, (e) => e.stopPropagation());
  }
  // Guard before document capture handlers, so presses and scrolling here do not close other panels.
  window.addEventListener('pointerdown', (event) => {
    if (panel.hidden) return;
    if (event.composedPath().includes(panel)) event.stopPropagation();
    else close();
  }, true);
  window.addEventListener('wheel', (event) => {
    if (!panel.hidden && event.composedPath().includes(panel)) event.stopPropagation();
  }, { capture: true, passive: true });
  window.addEventListener('keydown', (event) => {
    if (panel.hidden || event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    close();
  }, true);
  window.addEventListener('resize', position);
  window.visualViewport?.addEventListener('resize', position);
  window.visualViewport?.addEventListener('scroll', position);
  body.addEventListener('toggle', position, true);

  return {
    get agentId() { return agentId; },
    open(agent, point) {
      const changedAgent = agentId !== agent.id;
      if (panel.hidden) {
        returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      }
      if (changedAgent) {
        for (const row of rows) row.element.remove();
        rows = [];
        body.scrollTop = 0;
      }
      agentId = agent.id;
      at = { x: point.x, y: point.y };
      const wasHidden = panel.hidden;
      panel.hidden = false;
      render(agent);
      if (wasHidden || changedAgent) focusClose();
    },
    update(agent) {
      if (agentId === null) return;
      if (!agent) close();
      else if (agent.id === agentId) render(agent);
    },
    close,
  };
}
