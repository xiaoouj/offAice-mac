/* Renderer coordinator · Codex Prism · GPL-3.0-only · 2026-12-14 */
let config = initial, disposed = false, dock, effects, mascot, caret, paper, colors, styleEl;
let holiday, textarea;
let thumbs = Object.create(null);
const lifetime = new AbortController();
const reducedQuery = win.matchMedia('(prefers-reduced-motion: reduce)');
const listen = (target, event, fn, options = {}) =>
  target?.addEventListener(event, fn, { ...options, signal: lifetime.signal });
const setAttr = (el, name, val) => {
  if (val == null) el.removeAttribute(name);
  else if (el.getAttribute(name) !== String(val)) el.setAttribute(name, String(val));
};
const mode = () => config.themeMode === 'auto' ? ((de.dataset.theme || (win.matchMedia('(prefers-color-scheme:dark)').matches?'dark':'light')) === 'light' ? 'light' : 'dark') : config.themeMode;
const palette = () => mode() === 'dark' ? config.darkPalette : config.lightPreset;
const spectrum = () => config.accent !== 'follow' ? config.accent :
  ['warm', 'alabaster'].includes(palette()) ? 'warm' : 'default';
const motion = () => config.enabled && !reducedQuery.matches && de.dataset.reducedMotion !== 'true' ? config.motionLevel : 'off';
const moving = () => ['smooth', 'ultra'].includes(motion());
const traditional = {"与":"與","个":"個","举":"舉","乐":"樂","书":"書","于":"於","仅":"僅","从":"從","仓":"倉","优":"優","会":"會","体":"體","侧":"側","倾":"傾","关":"關","内":"內","写":"寫","减":"減","凑":"湊","击":"擊","剧":"劇","务":"務","动":"動","单":"單","双":"雙","发":"發","变":"變","叠":"疊","后":"後","启":"啓","员":"員","唤":"喚","图":"圖","圆":"圓","圣":"聖","场":"場","坏":"壞","块":"塊","处":"處","复":"復","头":"頭","学":"學","宝":"寶","宠":"寵","宽":"寬","对":"對","导":"導","岚":"嵐","岛":"島","带":"帶","帧":"幀","并":"並","庆":"慶","库":"庫","应":"應","开":"開","张":"張","强":"強","当":"當","态":"態","执":"執","扫":"掃","抚":"撫","抛":"拋","护":"護","损":"損","换":"換","摆":"擺","数":"數","时":"時","昼":"晝","显":"顯","晕":"暈","暂":"暫","机":"機","来":"來","极":"極","标":"標","栏":"欄","检":"檢","棱":"稜","气":"氣","测":"測","浓":"濃","润":"潤","湾":"灣","满":"滿","灯":"燈","灵":"靈","点":"點","烛":"燭","猫":"貓","环":"環","现":"現","画":"畫","畅":"暢","盘":"盤","码":"碼","确":"確","礼":"禮","视":"視","称":"稱","笼":"籠","签":"簽","简":"簡","类":"類","级":"級","紧":"緊","纸":"紙","纹":"紋","线":"線","终":"終","经":"經","结":"結","绘":"繪","统":"統","续":"續","编":"編","缘":"緣","缩":"縮","联":"聯","胶":"膠","节":"節","蓝":"藍","蜡":"蠟","装":"裝","观":"觀","览":"覽","触":"觸","计":"計","认":"認","让":"讓","设":"設","试":"試","话":"話","诞":"誕","语":"語","请":"請","调":"調","败":"敗","质":"質","赏":"賞","赞":"贊","轮":"輪","轻":"輕","载":"載","较":"較","辑":"輯","输":"輸","边":"邊","过":"過","运":"運","这":"這","进":"進","远":"遠","连":"連","适":"適","选":"選","释":"釋","鉴":"鑒","钴":"鈷","银":"銀","铺":"鋪","链":"鏈","销":"銷","错":"錯","键":"鍵","镜":"鏡","长":"長","闭":"閉","闲":"閒","阵":"陣","隐":"隱","随":"隨","雾":"霧","静":"靜","页":"頁","项":"項","顺":"順","预":"預","频":"頻","题":"題","飘":"飄","饰":"飾","馈":"饋","驯":"馴","鲸":"鯨","鸢":"鳶","齐":"齊","龙":"龍"};
const text = (zh, en) => {
  const language=config.language==='auto'?de.lang||navigator.language:config.language;
  if(language==='zh-TW')return [...zh].map(c=>traditional[c]||c).join('');
  return language.startsWith('zh')?zh:en;
};
const composerSel = ':is([data-composer-surface-variant],[data-r1-stage])';
const editorSel = composerSel + ' :is(.ProseMirror, [contenteditable="true"], textarea)';
const styleVar = (name, value) => de.style.setProperty('--codex-prism-' + name, value);

function sendHost(payload) { if(disposed)return false; queueMicrotask(()=>localCommand(payload));return true; }

function patchConfig(patch, save = true) {
  config = { ...config, ...patch,
    wallpaper: { ...config.wallpaper, ...patch.wallpaper },
    mascot: { ...config.mascot, ...patch.mascot },
  };
  applyAll(save);
  if (save && !sendHost({ type: 'patchConfig', patch })) dock.offline();
}

function applyAll(refreshDock = true) {
  if (disposed) return;
  const on = config.enabled;
  const attrs = {
    enabled: +on, pets: +config.mascot.enabled, palette: config.darkPalette, 'light-preset': config.lightPreset,
    hologram: +(config.hologram && config.foilStrength>0),
    depth: config.reliefDepth,
    'cardtilt': +config.cardTilt,
    'cardglint': +config.cardGlint,
    'compactsidebar': +config.compactSidebar,
    'sidebarpulse': +config.sidebarPulse,
    'frost': +config.frost,
    'sleigh': +config.sleigh,
    'countdown': +config.countdown,
    'livebeam': +config.liveBeam,
    'scrollmotion': +config.scrollMotion,
    'thinkingslider': +config.thinkingSlider,
    theme: mode(), skin: palette(), accent: config.accent, motion: motion(),
    'perf-mode': config.performanceMode ? 'performance' : null,
    'reduce-codex-motion': config.reduceCodexMotion ? '1' : null,
    corners: config.cornerStyle, bubble: config.bubbleStyle, glow: +(config.ambientGlow && config.intensity > 0),
    ligatures: +config.codeLigatures, 'ui-font': +(config.uiFont !== 'default'),
    'code-font': +(config.codeFont !== 'default'),
  };
  for (const [k, v] of Object.entries(attrs)) setAttr(de, 'data-codex-prism-' + k, on || k === 'enabled' ? v : null);
  styleVar('ui-font', config.uiFont);
  styleVar('code-font', config.codeFont);
  styleVar('foil',config.foilStrength/100);
  styleVar('intensity', config.intensity / 100);
  styleVar('spring', moving() ? springLinear(motion() === 'ultra' ? 'default' : 'snappy').easing : 'ease-out');
  paper.apply(config);
  colors.apply(paper.media);
  caret.apply();
  textarea.apply();
  holiday();
  effects.apply();
  if (refreshDock) dock.apply();
}

function dispose() {
  if (disposed) return;
  disposed = true;
  lifetime.abort();
  for (const object of [dock, effects, mascot, caret, textarea, colors, paper]) {
    try { object?.destroy(); } catch (error) { console.warn('Prism cleanup', error.name); }
  }
  styleEl?.remove();
  // The host may preserve cloned, inactive pages across route transitions.
  for (const el of doc.querySelectorAll('[data-codex-prism-prism-box], [data-codex-prism-prism-mirror], [data-cp-stage-parent]')) {
    for (const attr of ['data-codex-prism-prism-box','data-codex-prism-prism-mirror','data-cp-stage-parent']) el.removeAttribute(attr);
  }
  for (const name of de?.getAttributeNames() || []) if (name.startsWith('data-codex-prism-')) de.removeAttribute(name);
  for (const name of [...(de?.style || [])]) if (name.startsWith('--codex-prism-')) de.style.removeProperty(name);
  for (const key of ['Version', 'StateRevision', 'Dispose', 'ApplyHostState', 'IncomingMedia', 'MediaError']) {
    delete win['__codexPrism' + key];
  }
}

function boot() {
  de = doc.documentElement;
  if (disposed || excluded() || !doc.getElementById('root')) return dispose();
  try {
    styleEl = doc.createElement('style');
    styleEl.id = 'codex-prism-styles';
    styleEl.textContent = STYLE_CSS;
    doc.head.append(styleEl);
    paper = mountWallpaperEngine({ doc, win });
    colors = mountWallpaperColors();
    caret = mountSmoothCaret();
    textarea = textareaCaret();
    holiday = holidayScene();
    mascot = mountMascotCompanion();
    effects = mountConversation();
    dock = mountPrismDock();
    const hostChanges = new MutationObserver(() => excluded() ? dispose() : applyAll());
    hostChanges.observe(de, { attributes: true, attributeFilter: ['data-theme', 'lang', 'data-codex-window-type', 'data-reduced-motion'] });
    const styleChanges = new MutationObserver(() => {
      if (!disposed && !styleEl.isConnected) doc.head.append(styleEl);
    });
    styleChanges.observe(doc.head, { childList: true });
    lifetime.signal.addEventListener('abort', () => { hostChanges.disconnect(); styleChanges.disconnect(); });
    listen(reducedQuery, 'change', applyAll);
    applyAll();
    mountLocalEvents();
    win.__codexPrismVersion = VERSION;
    sendHost({ type: 'requestSync' });
  } catch (error) {
    dispose();
    throw error;
  }
}
win.__codexPrismDispose = dispose;
if (doc.readyState === 'loading') listen(doc, 'DOMContentLoaded', boot, { once: true });
else boot();
