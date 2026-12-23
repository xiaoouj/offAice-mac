/* Codex Prism Dock · GPL-3.0-only · 2026-12-14
 * Only trusted paths go into SVG. Filenames and labels are always text nodes. */
const paths = {
  appearance:'M12 3a9 9 0 1 0 0 18c1.7 0 2.1-1.4 1.3-2.6-1.1-1.7.1-3.5 2.2-3.5H18a3 3 0 0 0 3-3C21 7 17 3 12 3ZM7.4 11h.1m2.4-3.8h.1m4.2.1h.1m2.8 3.2h.1',
  wallpaper:'M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM3 16l5-5 5 5 3-3 5 5M14.5 8a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0Z',
  motion:'M2 13h4l3.5-9 5 16 3.5-10 2 3h2',
  mascot:'M4 13V4l5 3h6l5-3v9c0 4-3 7-8 7s-8-3-8-7Zm5-1v1m6-1v1m-4 3h2',
  system:'m9 4 1-2h4l1 2 2 1 2.4-.1 2 3.6L20 11v2l1.4 2.5-2 3.6L17 19l-2 1-1 2h-4l-1-2-2-1-2.4.1-2-3.6L4 13v-2L2.6 8.5l2-3.6L7 5l2-1Zm-.5 8a3.5 3.5 0 1 0 7 0 3.5 3.5 0 1 0-7 0Z',
  close:'M6 6l12 12m0-12L6 18', pin:'M8 3h8l-1 7 3 3v2H6v-2l3-3-1-7Zm4 12v6', check:'m5 12 4.2 4.2L19 6.5',
  add:'M12 4v16M4 12h16', heart:'M20 5c-2.5-2.5-6.2-1.6-8 1-1.8-2.6-5.5-3.5-8-1-5.4 5.4 1 10 8 16 7-6 13.4-10.6 8-16Z',
  star:'m12 2.5 3 6.1 6.8 1-4.9 4.7 1.2 6.7-6.1-3.2L5.9 21l1.2-6.7-4.9-4.7 6.8-1Z',
  copy:'M9 9h12v12H9zM15 6V3H3v12h3',
  upload:'M5 15v4q0 1 1 1h12q1 0 1-1v-4M12 16V4m-5 5 5-5 5 5',
  undo:'M4 10h10a6 6 0 0 1 0 12M9 5 4 10l5 5', play:'M7 4v16l13-8Z', arrow:'m9 6 6 6-6 6',
  moon:'M20 14A8 8 0 0 1 10 4a8.5 8.5 0 1 0 10 10Z',
  sun:'M8 12a4 4 0 1 0 8 0 4 4 0 0 0-8 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M19 5l-1.4 1.4M6.4 17.6 5 19',
  eye:'M2 12q10-15 20 0-10 15-20 0ZM9 12a3 3 0 1 0 6 0 3 3 0 0 0-6 0Z',
  hide:'m3 3 18 18M6 7q-2 2-4 5 6 9 13 6m3-2q2-1 4-4-5-8-12-7M9 10q-2 6 5 5',
  reload:'M4 11a8 8 0 1 1 2 7M4 4v7h7', keyboard:'M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2Zm3 4h.1m3 0h.1m3 0h.1m3 0h.1M7 12h.1m3 0h.1m3 0h.1m3 0h.1M9 15h6',
};
function el(tag, cls, ...content) {
  const node = doc.createElement(tag);
  if (cls) node.className = cls;
  for (const item of content) if (item != null && item !== false) node.append(item);
  return node;
}
function icon(name, size = 18) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = doc.createElementNS(ns,'svg');
  const attr = (item,obj) => Object.entries(obj).forEach(([k,v])=>item.setAttribute(k,v));
  attr(svg,{ width:size,height:size,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',
    'stroke-width':1.7,'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':true });
  const path = doc.createElementNS(ns,'path');
  attr(path,{ d: paths[name] });
  svg.append(path);
  return svg;
}
const mark = () => el('span','prism-logo',el('i'),el('i'),el('i'));
function button(cls,label,run,...content) {
  const node = el('button',cls,...(content.length ? content : [label]));
  node.type = 'button';
  node.setAttribute('aria-label',label);
  node.dataset.focus = label;
  node.onclick = run;
  return node;
}
function action(name,label,run) {
  const node = button('icon-button',label,run,icon(name,16));
  node.title = label;
  return node;
}
const pressed = (b,on) => { setAttr(b,'aria-pressed',!!on);return b; };
const note = label => el('p','hint',label);
const line = (label,control) => el('div','setting',el('span','setting-label',label),control);
const card = (...items) => el('section','dock-group',...items);
const heading = (label,end) => el('div','section-head',el('h3','',label),end);
function toggle(label,on,run) {
  const b = button('switch',label,()=>run(!on),el('span'));
  b.setAttribute('role','switch');
  setAttr(b,'aria-checked',!!on);
  return b;
}
function segments(label,pairs,current,pick,cls='') {
  const bar = el('div','segments '+cls);
  bar.setAttribute('role','group');
  bar.setAttribute('aria-label',label);
  for (const [value,title] of pairs) {
    const b = pressed(button('segment',title,()=>pick(value)),current === value);
    b.dataset.focus=label+'/'+value;
    bar.append(b);
  }
  return bar;
}
function slider(title,key,max,group='',unit='%') {
  const value = group ? config[group][key] : config[key];
  const control = el('input','slider');
  const output = el('output','metric');
  Object.assign(control,{type:'range', min:'0',max:String(max),value});
  control.setAttribute('aria-label',title);
  control.dataset.focus=key;
  const update = () => {
    control.style.setProperty('--amount', (+control.value / max * 100)+'%');
    output.textContent = control.value + unit;
  };
  update();
  const change = save => {
    update();
    const patch = { [key]: +control.value };
    patchConfig(group ? { [group]:patch } : patch,save);
  };
  control.oninput = () => change(false);
  control.onchange = () => change(true);
  return el('label','range-row',el('span','',title),control,output);
}
const tabInfo = () => [
  ['appearance',text('外观','Look')],['wallpaper',text('壁纸','Gallery')],
  ['motion',text('动效','Motion')],['mascot',text('伙伴','Pets')],['system',text('系统','System')],
];
function appearanceView() {
  const themes = el('div','theme-grid');
  const auto = config.themeMode === 'auto';
  const native = palette() === 'host';
  for (const [key,variant,name] of [
    ['obsidian','dark',text('黑曜','Obsidian')],['warm','dark',text('暖炭','Charcoal')],
    ['crystal','light',text('冷晶','Crystal')],['alabaster','light',text('暖白','Alabaster')],
  ]) {
    const selected = palette() === key;
    const image = el('div','model',el('div','model-side',el('i'),el('i'),el('i')),el('div','model-chat',el('b'),el('i'),el('i'),el('div','model-input',el('span'))));
    const label = el('span','model-name',icon(variant==='dark'?'moon':'sun',14),name,selected && el('span','checked',icon('check',13)));
    const b = button('theme-card',name,() => {
      patchConfig({ enabled:true, themeMode:auto && mode()===variant ? 'auto' : variant, [variant==='dark'?'darkPalette':'lightPreset']:key });
    }, image,label);
    b.dataset.themeKey = key;
    themes.append(pressed(b,selected));
  }
  const follow = text('跟随 R1','Follow R1');
  const tone = el('div','swatches');
  for (const [key,label] of [['follow',text('随主题','Theme')],['cobalt',text('钴蓝','Cobalt')],['iris',text('鸢尾','Iris')],['amber',text('琥珀','Amber')],['mono',text('银灰','Silver')]]) {
    const b = pressed(button('dot',label,()=>patchConfig({accent:key}),config.accent===key ? icon('check',14) : el('i')),config.accent===key);
    b.title=label; b.dataset.tone=key;
    tone.append(b);
  }
  const autoLabel=text('壁纸智能取色','Wallpaper colors');
  const glassLabel=text('液态玻璃','Liquid glass');
  const autoOn=config.autoTint && config.accent==='follow';
  const tintStrip=el('div','tint-strip',...Array.from({length:4},()=>el('i')));
  tintStrip.setAttribute('aria-hidden','true');
  const nativeLabel=text('原生配色','Native colors');
  const bubble=text('气泡材质','Message style'), corner=text('圆角','Corners'), glow=text('环境光','Ambient light');
  return [
    el('section','themes',heading(text('配色方案','Palette'),el('label','mini-switch',follow,toggle(follow,auto,on=>patchConfig({themeMode:on?'auto':mode()})))),themes),
    card(line(el('span','tint-label',autoLabel,tintStrip),
          toggle(autoLabel,autoOn,on=>patchConfig(on?{accent:'follow',autoTint:true}:{autoTint:false}))),
      autoOn && !config.wallpaper.enabled && note(text('打开壁纸后，强调色会随画面变化。','Enable a wallpaper to sample its colors.')),
      line(text('强调色','Accent'),tone),
      line(glassLabel,toggle(glassLabel,config.liquidGlass,on=>patchConfig({liquidGlass:on}))),
      config.liquidGlass && slider(text('折射强度','Refraction'),'glassStrength',100),
      line(bubble,segments(bubble,[['prism',text('棱镜','Prism')],['aura',text('柔雾','Mist')],['classic',text('经典','Classic')]],config.bubbleStyle,v=>patchConfig({bubbleStyle:v}))),
      line(corner,segments(corner,[['sharp',text('利落','Crisp')],['balanced',text('均衡','Balanced')],['soft',text('圆润','Soft')]],config.cornerStyle,v=>patchConfig({cornerStyle:v})))),
    card(line(glow,toggle(glow,config.ambientGlow,v=>patchConfig({ambientGlow:v}))),slider(text('光效强度','Intensity'),'intensity',100),
      line(text('字符波纹','Ripples'),segments('ripples',[['off',text('关闭','Off')],['home',text('首页','Home')],['all',text('全部','All')]],config.ripple,v=>patchConfig({ripple:v})))),
    line(nativeLabel,toggle(nativeLabel,native,on=>patchConfig(on ? {themeMode:'auto',darkPalette:'host',lightPreset:'host'} : {darkPalette:'obsidian',lightPreset:'crystal'}))),
  ];
}
function wallpaperView(ui) {
  const wp = config.wallpaper;
  const update = obj => patchConfig({wallpaper:obj});
  const active = wp.scene || wp.file;
  const names = [
    text('极光湾','Aurora'),text('晚霞','Afterglow'),text('月海','Moonrise'),
    text('雾岚','Haze'),text('暖沙','Dunes'),text('碧湖','Lagoon'),
  ];
  const items = [
    {key:catalogs.spectrum.file,name:text('极光流光','Prism Spectrum'),media:catalogs.spectrum,featured:true},
    ...catalogs.scenes.map((key,i)=>({key,name:names[i],scene:true})),
    ...wp.library.map(m=>({key:m.file,name:m.name,media:m})),
  ];
  const filters = [['all',text('精选','Scenes')],['local',text('本地','Local')],['favorites',text('收藏','Saved')],['recent',text('最近','Recent')]];
  const tabs = segments(text('图库','Gallery'),filters,ui.filter,v=>{ui.filter=v;ui.refresh();},'wide');
  const list = ui.filter==='all' ? items.filter(x=>x.scene || x.featured) : ui.filter==='local' ? items.filter(x=>x.media && !x.featured)
    : wp[ui.filter].map(key=>items.find(x=>x.key===key)).filter(Boolean);
  const tiles = el('div','scene-grid');
  for (const {key,scene,name,media,featured} of list) {
    const selected = key === active && wp.enabled;
    const fav = wp.favorites.includes(key);
    const thumb = featured ? catalogs.videoPreview : scene ? sceneImage(key)
      : thumbs[key] || (!media.mime.startsWith('video/') && paper.getPreviewUrl(key));
    const tile = el('div',featured ? 'scene-tile featured-video' : 'scene-tile');
    const apply = () => {
      const recent = [key,...wp.recent.filter(x=>x!==key)].slice(0,12);
      if (featured && selected && !paper.getPreviewUrl(key)) {
        if (!ui.busy && sendHost({type:'requestSync'})) ui.loading();
        return;
      }
      if (media && !paper.getPreviewUrl(key)) ui.loading();
      patchConfig({enabled:true,wallpaper:{enabled:true,scene:scene?key:'',recent,
        ...(media && {...media,kind:media.mime.startsWith('video/')?'video':'image'})}});
    };
    const preview = thumb ? el('img','') : icon(media?.mime.startsWith('video/')?'play':'wallpaper',22);
    if (thumb) {preview.src=thumb; preview.alt='';}
    const pick = pressed(button('preview',name,apply,preview,
      el('span','scene-name',name),selected && el('span','checked',icon('check',13))),selected);
    if (featured) {
      pick.append(el('span','scene-video-label',icon('play',12),text('视频','Video'),' · 0:12'));
      pick.title=name+' · 1080p60';
      pick.setAttribute('aria-description',text('演示同款视频壁纸，12 秒循环','Video wallpaper from the demo, 12-second loop'));
    } else pick.title=name;
    const like = pressed(action('heart',(fav?text('取消收藏 ','Unsave '):text('收藏 ','Save '))+name,
      ()=> update({favorites:fav?wp.favorites.filter(f=>f!==key):[key,...wp.favorites]})),fav);
    tile.append(pick,like);
    if (media && !featured && ui.filter==='local') tile.append(action('close',text('移除 ','Remove ')+name,()=>
      ui.ask(text('从图库移除这张壁纸？','Remove from library?'),text('移除','Remove'),()=>sendHost({type:'wallpaperClear',file:key}))));
    tiles.append(tile);
  }
  const title = text('壁纸','Wallpaper');
  const power = toggle(title,wp.enabled,v=>update({enabled:v}));
  power.disabled = !active;
  const uploadLabel = text('导入图片或视频','Import image or video');
  const upload = button('upload',uploadLabel,ui.pick,icon('upload',16),uploadLabel);
  upload.disabled = ui.busy;
  const empty = ui.filter==='local' ? text('可导入 25 MB 内的图片或 50 MB 内的视频。','Images up to 25 MB or videos up to 50 MB.') :
    ui.filter==='favorites' ? text('点击缩略图上的心形即可收藏。','Select a heart to save a wallpaper.') : text('用过的壁纸会出现在这里。','Recently used wallpapers appear here.');
  const fit=text('填充方式','Fit'),pos=text('对齐','Align'),pause=text('失焦时暂停视频','Pause video on blur');
  return [
    el('section','themes',heading(text('壁纸画廊','Wallpapers'),power),tabs,list.length?tiles:note(empty),upload),
    card(heading(text('光学调节','Optics')),
      ...[['dim',text('底色遮罩','Tint'),90],['blur',text('景深模糊','Blur'),24],['panelAlpha',text('面板浓度','Panels'),100],['bubbleAlpha',text('气泡浓度','Bubbles'),100],['convOverlay',text('对话蒙版','Chat mask'),85]].map(([key,label,max])=>slider(label,key,max,'wallpaper',key==='blur'?'px':'%'))),
    card(line(fit,segments(fit,[['cover',text('铺满','Cover')],['contain',text('完整','Contain')]],wp.fit,v=>update({fit:v}))),
      segments(pos,[['left','←'],['top','↑'],['center',text('居中','Center')],['bottom','↓'],['right','→']],wp.position,v=>update({position:v}),'wide'),
      line(pause,toggle(pause,wp.pauseOnBlur,v=>update({pauseOnBlur:v})))),
  ];
}
function motionView(ui) {
  function option(key,label,hint) {
    const control=toggle(label,config[key],v=>patchConfig({[key]:v}));
    control.dataset.setting=key;
    return el('div','cp-motion-option',el('div','',el('strong','',label),note(hint)),control);
  }
  const previews=el('div','tricks task-previews');
  for(const [kind,name] of [['editing',text('写代码','Coding')],['testing',text('测试','Tests')],['approval',text('待确认','Approval')]]) {
    const b=button('chip',name,()=>{
      if(!effects.preview(kind))ui.toast(text('打开对话后即可预览','Open a conversation to preview'));
    },icon('play',12),name);
    b.dataset.activity=kind;
    b.disabled=!config.enabled || !(config.taskIsland || (moving() && (config.taskFlow || (config.petWorkbench && config.mascot.enabled))));
    previews.append(b);
  }
  const control=(k,zh,en)=>line(text(zh,en),toggle(text(zh,en),config[k],v=>patchConfig({[k]:v})));
  const light=text('Prism 轻量模式','Lightweight Prism'), reduce=text('简化 R1 动效','Reduce R1 motion');
  const caretTitle=text('平滑光标','Smooth caret'),liga=text('代码连字','Code ligatures');
  function font(key,label,sample) {
    const preview = el('p','font-sample',sample);
    if (config[key]!=='default') preview.style.fontFamily=config[key];
    else if (key==='codeFont') preview.style.fontFamily='var(--font-mono)';
    const input = el('input','font-input');
    input.placeholder=text('输入本机字体名称','Local font name');
    input.value=config[key]==='default'?'':config[key];
    input.dataset.focus=key;
    input.setAttribute('aria-label',label);
    input.maxLength=80;
    input.onkeydown = e => { if (e.key==='Enter') input.blur(); };
    input.onchange = () => patchConfig({[key]:input.value.replace(/[\u0000-\u001f\u007f;"'<>\\]/g,'').trim()||'default'});
    const choices = /Mac/i.test(navigator.platform)
      ? (key==='codeFont' ? ['Menlo','Monaco','SF Mono'] : ['PingFang SC','Helvetica Neue','system-ui'])
      : key==='codeFont' ? ['Cascadia Code','Consolas','JetBrains Mono'] : ['Segoe UI Variable Text','Microsoft YaHei UI','Inter'];
    return card(heading(label),preview,input,el('div','wrap',...['default',...choices].map(val=>pressed(
      button('chip',val==='default'?text('默认','Default'):val,()=>patchConfig({[key]:val})),config[key]===val))));
  }
  return [
    card(heading(text('动效强度','Motion')),
      segments('motion',[['off',text('关闭','Off')],['reduced',text('轻微','Minimal')],['smooth',text('顺滑','Smooth')],['ultra',text('灵动','Ultra')]],config.motionLevel,v=>patchConfig({motionLevel:v}),'wide'),
      line(caretTitle,toggle(caretTitle,config.smoothCaret,v=>patchConfig({smoothCaret:v}))),
      !moving() && note(text('轻微、关闭或系统减少动态效果时，使用原生光标。','Minimal, Off and reduced motion use the native caret.'))),
    card(heading(text('任务反馈','Task feedback'),icon('motion',16)),
      option('taskFlow',text('任务流光','Task glow'),text('任务开始和完成时，流光沿输入框边缘掠过。','Trace the input edge at start and completion.')),
      option('taskIsland',text('灵动岛','Task island'),text('显示进度、计时和可确认的文件数与测试结果。','Show activity, elapsed time and reported file and test data.')),
      option('petWorkbench',text('桌宠工作台','Pet workbench'),text('让伙伴使用终端、戴护目镜或举起提示牌。','Give your companion a terminal, goggles or a sign.')),
      !config.mascot.enabled && note(text('在「伙伴」中打开桌宠即可看到工作台。','Enable a companion in Pets to see its desk.')),
      previews,note(text('只在本机预览，不会执行命令或发送消息。','Local previews never run commands or send messages.'))),
    card(heading(text('人物卡与输入框','Cards & composer')),
      control('hologram','全息人物卡','Holographic cards'),
      config.hologram && slider(text('全息强度','Foil strength'),'foilStrength',100),
      config.hologram && slider(text('人物立体深度','Portrait depth'),'reliefDepth',100),
      control('cardTilt','人物卡跟随倾斜','Pointer tilt'),control('cardGlint','人物卡虹彩高光','Card gloss'),
      control('frost','输入框磨砂','Frosted composer'),control('liveBeam','思考时持续流光','Thinking beam'),
      control('thinkingSlider','思考程度滑块','Effort slider'),control('scrollMotion','平滑回到底部','Smooth scroll to end'),
      control('compactSidebar','紧凑侧栏','Compact sidebar'),control('sidebarPulse','工作中的头像光环','Working halo')),
    card(heading(text('渲染性能','Rendering'),icon('system',16)),
      option('adaptiveFps',text('自适应帧率','Adaptive frame rate'),text('连续掉帧时减少特效绘制，流畅后逐级恢复。','Ease off visual effects under load, then recover gradually.')),
      option('highRefresh',text('高刷新率适配','High refresh rate'),text('边光和玻璃跟随屏幕节奏，背景以较低频率刷新。','Sync pointer lighting to the display and draw backgrounds less often.')),
      option('longChat',text('长对话优化','Long conversations'),text('从第 24 轮起，跳过远处消息的装饰效果。','After 24 turns, keep effects near the viewport and latest turn.')),
      option('deepSleep',text('后台深度休眠','Deep sleep'),text('窗口隐藏时释放特效画布并暂停视频壁纸。','Release effects and pause video when the window is hidden.'))),
    card(heading(text('性能','Performance')),
      line(light,toggle(light,config.performanceMode,v=>patchConfig({performanceMode:v}))),
      note(text('保留主题、光标和伙伴。使用静态光晕，暂停折射、动态边光和字符波纹。','Keep the theme, caret and pets. Use static lighting and pause refraction, moving rims and ripples.')),
      line(reduce,toggle(reduce,config.reduceCodexMotion,v=>patchConfig({reduceCodexMotion:v}))),
      note(text('精简侧栏、对话和菜单的过渡效果，保留进度提示。','Simplify sidebar, chat and menu transitions. Progress indicators remain active.'))),
    font('uiFont',text('界面字体','Interface font'),text('光线穿过棱镜 Aa 0123','Light through glass Aa 0123')),
    font('codeFont',text('代码字体','Code font'),'const hue = x => x * 360'),
    line(liga,toggle(liga,config.codeLigatures,v=>patchConfig({codeLigatures:v}))),
  ];
}

function bondPanel() {
  const snapshot = mascot.bond();
  const level = bondCore.resolveBondLevel(snapshot.pets[config.mascot.species].xp);
  const names = text('轻触,抚摸,甜甜圈,咖啡,唤醒,叠叠乐,抛接,彩虹猫,标点,敬礼,小剧场,交接,复制代码,水波,完成任务,导入壁纸,碰面,迷你蟹',
    'Poke,Pet,Donut,Coffee,Wake,Stack,Toss,Rainbow,Typing,Salute,Theater,Switch,Copy code,Ripple,Complete,Import,Meet,Minis').split(',');
  const progress = el('div','bond-meter',el('i'));
  progress.firstChild.style.width = level.progress*100+'%';
  const entries = el('div','bond-grid', ...bondCore.CODEX_CATALOG.map((e,i)=>{
    const count = snapshot.codex[e.id]?.n || 0;
    const entry = el('span',count?'found':'',names[i]);
    entry.title = count ? names[i]+' × '+count : text('尚未发现','Undiscovered');
    return entry;
  }));
  return el('div','bond',heading(text('互动图鉴','Discoveries'),el('span','metric',Object.keys(snapshot.codex).length+' / '+names.length)),
    el('div','setting','Lv. '+level.lv,el('small','',level.xp+' XP')),progress,entries);
}
function mascotView(ui) {
  const pet = config.mascot, update = obj => patchConfig({mascot:obj});
  const title = text('像素伙伴','Pixel companions');
  const roster = el('div','roster');
  for (const [kind,label] of [['cat',text('紫猫','Cat')],['clawd','Clawd'],['dragon',text('小龙','Dragon')],['whale',text('蓝鲸','Whale')]]) {
    const canvas = el('canvas','portrait');
    canvas.width=100;canvas.height=72;
    mascotRig.mascotArt.drawMainActor(canvas.getContext('2d'),kind,'idle',0,4,6,4);
    roster.append(pressed(button('portrait-button',label,()=>patchConfig({enabled:true,mascot:{species:kind,enabled:true}}),canvas,label),pet.species===kind));
  }
  const modeTitle = text('出场阵容','Group'),sizeTitle=text('尺寸','Size'),tiny=text('迷你蟹','Mini crabs');
  const winter=text('冬装与打字落雪','Winter outfit and snow'),sleep=text('空闲时打盹','Nap when idle');
  const taskLabel=text('任务联动','Task reactions');
  const taskButtons=el('div','tricks task-previews');
  for(const [phase,label] of [['working',text('敲键盘','Typing')],['done',text('庆祝','Cheer')],['error',text('抱头','Oops')]]) {
    const preview=button('chip',label,()=>{
      if (!mascot.previewTask(phase)) ui.toast(text('请先打开带输入框的对话','Open a conversation to preview'));
    },icon('play',12),label);
    preview.dataset.previewTask=phase;
    preview.disabled=!config.enabled || !pet.enabled || !moving() || !pet.taskReactions;
    taskButtons.append(preview);
  }
  const actions = el('div','tricks');
  for (const [k,l] of [['poke',text('摸摸','Pet')],['feedDonut',text('甜甜圈','Donut')],['feedCoffee',text('咖啡','Coffee')],
      ['stack',text('叠叠乐','Stack')],['toss',text('抛高高','Toss')],['theater',text('小剧场','Duet')],
      ['slash',text('做计划','Plan')],['switch',text('换班','Switch')],['doze',text('打个盹','Nap')]]) {
    const play=button('chip',l,()=>{
      if(!mascot.play(k)) ui.toast(text('请先打开带输入框的对话','Open a conversation to play'));
    },icon('play',12),l);
    play.disabled=!config.enabled || !pet.enabled || !moving() || (pet.group==='solo' && ['stack','theater','switch'].includes(k));
    actions.append(play);
  }
  const habitats=text('昼夜自动,台灯,灯笼,蜡烛,篝火,水晶,星光瓶,仙人掌,沙漏,咖啡,书堆,黑胶',
    'Auto,Lamp,Lantern,Candle,Campfire,Crystal,Star jar,Cactus,Sandglass,Coffee,Books,Vinyl').split(',');
  return [
    el('section','themes',heading(title,toggle(title,pet.enabled,v=>update({enabled:v}))),roster),
    card(line(modeTitle,segments(modeTitle,[['solo',text('单只','Solo')],['pair',text('双宠','Pair')],['quad',text('全员','All')]],pet.group,v=>update({group:v}))),
      line(sizeTitle,segments(sizeTitle,[['sm',text('小巧','Small')],['md',text('标准','Regular')]],pet.size,v=>update({size:v}))),
      line(tiny,toggle(tiny,pet.minis,v=>update({minis:v}))),
      line(winter,toggle(winter,pet.winter,v=>update({winter:v}))),line(sleep,toggle(sleep,pet.sleepOnIdle,v=>update({sleepOnIdle:v})))),
    card(heading(text('节日场景','Holidays')),
      line(text('驯鹿雪橇与飘雪','Sleigh & snow'),toggle(text('驯鹿雪橇与飘雪','Sleigh & snow'),config.sleigh,v=>patchConfig({sleigh:v}))),
      config.sleigh && line(text('圣诞倒计时','Countdown'),toggle(text('圣诞倒计时','Countdown'),config.countdown,v=>patchConfig({countdown:v})))),
    card(heading(taskLabel,toggle(taskLabel,pet.taskReactions,v=>update({taskReactions:v}))),
      taskButtons,note(text('点击预览动作。手动停止时，伙伴会点头收工。','Preview a reaction. Stopping a reply gets a nod.'))),
    card(heading(text('互动','Play')),actions,
      note(!moving()?text('顺滑或灵动模式下可以互动。','Select Smooth or Ultra to play.'):text('拖动伙伴可以换位置，长按可以抚摸。','Drag a companion to move it. Hold to pet it.'))),
    card(heading(text('桌面摆件','Desk ornaments')),
      el('div','tricks',...catalogs.habitats.map((key,i)=>pressed(button('chip',habitats[i],()=>update({habitat:key})),pet.habitat===key)))),
    card(bondPanel()),
  ];
}
function supportCard(ui) {
  const repo = 'https://github.com/XiGuaOhh/codex-prism';
  const star = el('a','chip project-star',icon('star',15),'GitHub Star');
  Object.assign(star, { href:repo, target:'_blank', rel:'noopener noreferrer', title:repo });
  star.dataset.focus='project-star';
  const copy = action('copy',text('复制仓库链接','Copy repository link'),async()=>{
    try {
      await navigator.clipboard.writeText(repo);
      ui.toast(text('已复制仓库链接','Repository link copied'));
    } catch {
      address.hidden=false;
    }
  });
  const address = el('code','source',repo);
  address.hidden=true;
  const actions = el('div','project-actions',star);
  const group = card(heading(text('支持项目','Support Codex Prism'),copy),actions,address);
  const codes = catalogs.support || {};
  const methods = [['wechat',text('微信赞赏','WeChat')],['alipay',text('支付宝','Alipay')]]
    .filter(([id])=>codes[id]);
  if (!methods.length) return group;

  const qr = el('img');
  qr.draggable=false;
  const hint = note('');
  hint.setAttribute('role','status');
  const panel = el('div','support-panel');
  panel.id='prism-support';
  panel.hidden=true;
  const picker = segments(text('赞助方式','Payment method'),methods,methods[0][0],selectMethod,'wide');
  function selectMethod(id) {
    methods.forEach(([key],i)=>pressed(picker.children[i],id===key));
    const wechat = id==='wechat';
    qr.alt=wechat ? text('微信赞赏码','WeChat reward code') : text('支付宝收款码','Alipay payment code');
    hint.textContent=wechat ? text('用微信扫一扫，蟹蟹喵！','Scan with WeChat. Thank you!') :
      text('用支付宝扫一扫，蟹蟹喵！','Scan with Alipay. Thank you!');
    qr.dataset.method=id;
    qr.src=codes[id];
  }
  panel.append(picker,el('div','support-paper',el('div','support-code',qr)),hint);
  const label=text('赞助','Sponsor');
  const sponsor=button('chip project-sponsor',label,()=>{
    panel.hidden=!panel.hidden;
    setAttr(sponsor,'aria-expanded',!panel.hidden);
    if (panel.hidden) qr.removeAttribute('src');
    else {
      selectMethod(methods[0][0]);
      group.scrollIntoView({block:'nearest',container:'nearest'});
    }
  },icon('heart',15),label);
  setAttr(sponsor,'aria-controls',panel.id);
  setAttr(sponsor,'aria-expanded',false);
  actions.append(sponsor);
  group.append(panel);
  return group;
}
function systemView(ui) {
  const title=text('启用 R1 Prism','Enable R1 Prism');
  const lang=text('界面语言','Language');
  return [
    card(line(title,toggle(title,config.enabled,v=>patchConfig({enabled:v}))),
      line(lang,segments(lang,[['auto',text('自动','Auto')],['zh-CN','简'],['zh-TW','繁'],['en','EN']],config.language,v=>patchConfig({language:v}))),
      line(text('面板宽度','Dock width'),button('chip',config.dockWidth+' px',()=>patchConfig({dockWidth:424}),config.dockWidth+' px',icon('reload',13)))),

    card(heading(text('用量与诊断','Usage & diagnostics')),
      button('upload',text('打开 R1 用量面板','Open R1 usage dashboard'),()=>ui.usage()),
      note(text('可在偏好设置中调整用量栏、额度周期和配色。','Set meter density, quota period and colors under Preferences.'))),
    card(heading(text('显示页签','Visible tabs')),...tabInfo().slice(0,-1).map(([id,label])=>line(label,toggle(label,!config.hiddenTabs.includes(id),v=>ui.hide(id,!v)))),
      note(text('右键点击右侧页签也可以隐藏。','Right-click a tab to hide it.'))),
    card(heading(text('快捷键','Keyboard'),icon('keyboard')),
      line(text('开关面板','Toggle dock'),el('kbd','',/Mac/i.test(navigator.platform)?'⌥ ⇧ P':'Alt + Shift + P')),
      line(text('切换页签','Switch tab'),el('kbd','','1 – 5')),line(text('收起面板','Close'),el('kbd','','Esc'))),
    card(heading('AIROOM R1 · Prism',el('span','metric','GPL-3.0')),
      note(text('非官方移植，原作来自 RMvdesi / Obsidian Prism。','Unofficial port of Obsidian Prism by RMvdesi.')),
      el('code','source','github.com/RMvdesi/obsidian-prism'),
      /Mac/i.test(navigator.platform) && note(text('macOS 移植版 · 基于 XiGuaOhh / codex-prism','macOS port · Based on XiGuaOhh / codex-prism')),
      note('0DNANCY · AG Pulse · LLYSH-HANNARI · yiheng8023 · chimney'),
      el('code','source',VERSION)),
    button('upload',text('重置界面设置','Reset appearance'),()=>ui.ask(text('恢复初始设置？保留壁纸图库和收藏。','Restore defaults and keep the gallery?'),text('重置','Reset'),()=>sendHost({type:'resetConfig'}))),
  ];
}
