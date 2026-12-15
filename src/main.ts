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
import { createMap } from './map';
import { store } from './store';
import { mountUi } from './ui';
import { usage } from './usage';
import { schedules } from './schedule-store';

// Both sources plug into the same stores and UI.
const demo = import.meta.env.MODE === 'demo';
if (demo) {
  document.body.classList.add('demo');
  document.getElementById('demo-banner')?.removeAttribute('hidden');
}
const source = demo ? createDemoSource() : api;
const mapEl = document.getElementById('map');
if (!mapEl) throw new Error('missing #map');
const ui = mountUi(createMap(mapEl, (id, at) => ui.tap(id, at)), source);
usage.start(source);
store.start(source);
schedules.start(source);
