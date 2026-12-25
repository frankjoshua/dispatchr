import '@fontsource/chakra-petch/500.css';
import '@fontsource/chakra-petch/700.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/600.css';
import '@fontsource/ibm-plex-mono/700.css';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/fredoka/500.css';
import '@fontsource/fredoka/700.css';
import './style.css';
import './farm.css';
import './lab.css';
import './cubicles.css';
import { api } from './api';
import { createDemoSource } from './demo';
import { createMap, type MapTap, type MapView } from './map';
import { store } from './store';
import { mountUi } from './ui';
import { usage } from './usage';
import { schedules } from './schedule-store';
import { limits } from './limits-store';

function fallbackMap(host: HTMLElement, err: unknown): MapView {
  console.error('map failed to start', err);
  const note = document.createElement('p');
  note.className = 'empty';
  note.setAttribute('role', 'alert');
  note.textContent = 'The map could not start in this browser. The inbox, Units, Spend, Upcoming and Limits remain available.';
  host.append(note);
  const noop = () => {};
  return { refresh: noop, select: noop, focus: noop, focusSpace: noop, fit: noop, setInset: noop, setCovered: noop, event: noop, usage: noop };
}

// Both sources plug into the same stores and UI.
const demo = import.meta.env.MODE === 'demo';
if (demo) {
  document.body.classList.add('demo');
  document.getElementById('demo-banner')?.removeAttribute('hidden');
}
const source = demo ? createDemoSource() : api;
const mapEl = document.getElementById('map');
if (!mapEl) throw new Error('missing #map');
let ui: ReturnType<typeof mountUi>;
const onTap = (id: string | null, at: MapTap) => ui.tap(id, at);
let map: MapView;
try {
  map = createMap(mapEl, onTap);
} catch (err) {
  map = fallbackMap(mapEl, err);
}
ui = mountUi(map, source);
usage.start(source);
store.start(source);
schedules.start(source);
limits.start(source);
