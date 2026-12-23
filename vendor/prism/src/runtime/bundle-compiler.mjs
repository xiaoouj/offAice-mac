/* Codex Prism · GPL-3.0-only · 2026-12-14
 * Keep the port scoped to one closure. The previous build must dispose before
 * any replacement factories or listeners are created. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { SPECTRUM, readSpectrumAsset, spectrumPoster } from '../config/spectrum.mjs';
import { readSupportCode, supportImages } from './support-codes.mjs';
import { createDefaultConfig, normalizeConfig, SCENES, HABITATS, MAX_LIBRARY } from '../config/schema.mjs';

const scripts = [
  'optics/spring.js', 'optics/ripple-core.js', 'optics/rim.js', 'optics/caret.js',
  'optics/bond.js', 'optics/winter.js', 'optics/rig.js',
  'optics/color.js', 'optics/glass.js', 'scenes.js', 'spectrum-loop.js', 'wallpaper-engine.js', 'smooth-caret.js', 'mascot-companion.js',
  'r1-local.js','scheduling.js', 'task-signals.js', 'task-feedback.js', 'composer-controls.js', 'conversation.js', 'dock-views.js', 'prism-dock.js', 'runtime-entry.js',
];
const styles = ['theme-styles.css','composer-controls.css','task-feedback.css'];
const dock = ['optics/dock-tokens.css', 'optics/dock-layout.css', 'dock.css'];
const cache = new Map();
let lastTemplate;

function readPart(name) {
  const url = new URL(name, import.meta.url);
  const stat = fs.statSync(url);
  const stamp = stat.mtimeMs + '/' + stat.size;
  if (cache.get(name)?.stamp !== stamp) {
    cache.set(name, { stamp, source: fs.readFileSync(url, 'utf8') });
    lastTemplate = null;
  }
  return cache.get(name).source;
}

export function compileRuntimeBundle(initialConfig = createDefaultConfig()) {
  [...scripts, ...styles, ...dock].forEach(readPart);
  if (!lastTemplate) {
    const support = {};
    // Ship only the poster to idle windows. The daemon sends the MP4 on selection.
    const jpeg = readSpectrumAsset(spectrumPoster);
    const videoPreview = jpeg ? 'data:image/jpeg;base64,' + jpeg.toString('base64') : '';
    const data = JSON.stringify({ scenes: SCENES, habitats: HABITATS, maxLibrary: MAX_LIBRARY,
      support, spectrum: SPECTRUM, videoPreview });
    const body = `(() => {
      'use strict';
      const win = window, doc = document;
      let de = doc.documentElement;
      if (win.top !== win || !['file:', 'http:', 'https:'].includes(location.protocol)) return;
      if (!doc.getElementById('root')) return;
      if (new URLSearchParams(location.search).get('initialRoute')?.startsWith('/avatar-overlay')) return;
      const excluded = () => ['extension', 'avatar', 'pet'].includes(de?.dataset.codexWindowType);
      if (excluded()) return;
      const VERSION = '__VERSION__';
      if (win.__codexPrismVersion === VERSION && doc.getElementById('codex-prism-dock-host')) return;
      win.__codexPrismDispose?.();
      const STYLE_CSS = ${JSON.stringify(styles.map(readPart).join('\n'))};
      const DOCK_CSS = ${JSON.stringify(dock.map(readPart).join('\n'))};
      const catalogs = ${data};
      const defaults = __CONFIG__;
      const validate=(()=>{const SPECTRUM=catalogs.spectrum;
      ${readPart('../config/schema.mjs').replace(/^import .*?;$/gm,'').replace(/^export /gm,'')}
      return normalizeConfig;})();
      let initial=defaults;
      try{const raw=localStorage.getItem('r1.prism.v1'); if(raw)initial=validate(JSON.parse(raw));}catch{}
      ${scripts.map(readPart).join('\n;\n')}
    })()`;
    const version = crypto.createHash('sha256').update(body).digest('hex').slice(0, 12);
    lastTemplate = { version, body: body.replace('__VERSION__', version) };
  }
  const cfg = JSON.stringify(normalizeConfig(initialConfig));
  // Polls normally see the same settings and version. Keep a single compiled
  // string until either changes, instead of copying the whole UI every tick.
  if (lastTemplate.config !== cfg) {
    lastTemplate.config = cfg;
    lastTemplate.script = lastTemplate.body.replace('__CONFIG__', () => cfg);
  }
  return { version: lastTemplate.version, script: lastTemplate.script };
}
