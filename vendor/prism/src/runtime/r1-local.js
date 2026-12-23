/* AIROOM R1 local adapter · GPL-3.0-only. Only status and preferences cross this boundary. */
function localTasks(scan) {
  let state={phase:'idle',busy:false},last,clear;
  listen(win,'r1-task',({detail})=>{
    const key=[detail.id,detail.phase,detail.activity].join('/');
    if (key===last) return;
    last=key;
    const busy=detail.phase==='working';
    if (!busy && !state.busy) return;
    clearTimeout(clear);
    state={...detail,busy};
    if (!busy) clear=setTimeout(()=>{state={phase:'idle',busy:false};scan();},2800);
    scan();
  });
  return {read:()=>state,destroy(){if(disposed)clearTimeout(clear);}};
}

// Keep local media in this profile, independently of chats, logins and exported databases.
let galleryDB,mediaRequest=0;
async function gallery(store,method,...args) {
  galleryDB ??= new Promise((resolve,reject)=>{
    const req=indexedDB.open('airoom-prism',1);
    req.onupgradeneeded=()=>{for(const key of ['media','thumbs'])req.result.createObjectStore(key);};
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
  });
  const db=await galleryDB;
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(store,method==='get'?'readonly':'readwrite');
    const req=tx.objectStore(store)[method](...args);
    tx.oncomplete=()=>resolve(req.result);
    tx.onabort=()=>reject(tx.error);
  });
}
function saveLocal(){
  config=validate(config);
  localStorage.setItem('r1.prism.v1',JSON.stringify(config));
}
async function localImport(media,thumb,mime) {
  if(config.wallpaper.library.length>=catalogs.maxLibrary)throw new Error('full');
  const file=crypto.randomUUID()+'.'+mime.split('/')[1];
  const entry={file,name:media.name.slice(0,128),mime};
  const jpeg='data:image/jpeg;base64,'+thumb;
  await gallery('media','put',media.slice(0,media.size,mime),file);
  await gallery('thumbs','put',jpeg,file);
  thumbs[file]=jpeg;
  const wp=config.wallpaper;
  Object.assign(wp,entry,{scene:'',enabled:true,library:[entry,...wp.library],recent:[file,...wp.recent]});
  config.enabled=true;
  saveLocal();
  await syncLocalMedia();
}
async function syncLocalMedia(){
  const seq=++mediaRequest;
  const wp=config.wallpaper;
  if (!config.enabled || !wp.enabled || wp.scene || !wp.file) {
    paper.setMediaBlob(null,'',config);
  } else if(!paper.getPreviewUrl(wp.file)) {
    const builtIn=wp.file===catalogs.spectrum.file;
    const blob=builtIn?await (await fetch('./prism/spectrum.mp4')).blob():await gallery('media','get',wp.file);
    if(seq!==mediaRequest || disposed)return;
    if(!blob?.size)throw new Error(builtIn?'spectrum':'failed');
    paper.setMediaBlob(blob,wp.mime,config);
  }
  applyAll();
  dock.synced(true);
}
async function localCommand({type,patch,file}) {
  try{
    const wp=config.wallpaper;
    if (type==='requestSync'){
      await Promise.all(wp.library.map(async item=>{thumbs[item.file]=await gallery('thumbs','get',item.file);}));
    } else if(type==='wallpaperClear'){
      if(!wp.library.some(item=>item.file===file))return;
      wp.library=wp.library.filter(item=>item.file!==file);
      if(file===wp.file)Object.assign(wp,{file:'',mime:'',name:'',enabled:!!wp.scene && wp.enabled});
      saveLocal();
      delete thumbs[file];
      await Promise.all(['media','thumbs'].map(store=>gallery(store,'delete',file)));
    } else if(type==='resetConfig'){
      config=structuredClone(defaults);
      Object.assign(config.wallpaper,{library:wp.library,favorites:wp.favorites});
      saveLocal();
      win.dispatchEvent(new CustomEvent('r1-prism-theme',{detail:'dark'}));
    } else if(type==='patchConfig'){
      saveLocal();
      if(patch.themeMode&&config.themeMode!=='auto')win.dispatchEvent(new CustomEvent('r1-prism-theme',{detail:config.themeMode}));
      if(!('enabled' in patch) && !['file','scene','enabled'].some(k=>k in (patch.wallpaper||{})))return;
    } else return;
    await syncLocalMedia();
  }catch(e){ dock.mediaError(e.message); }
}
function mountLocalEvents(){
  listen(win,'r1-theme-choice',()=>{config.themeMode='auto';saveLocal();applyAll();});
  listen(win.matchMedia('(prefers-color-scheme: dark)'),'change',()=>applyAll());
}

// R1's scrollable textareas keep their native input/selection and IME candidate rectangle.
function textareaCaret(){
  let input,mark,frame,composing=false,priorY;
  const good=()=>config.smoothCaret&&moving()&&!doc.hidden&&doc.hasFocus()&&!composing&&
    doc.activeElement?.matches('textarea'+':is('+editorSel+')')&&
    doc.activeElement.selectionStart===doc.activeElement.selectionEnd&&doc.activeElement.value.length<32000;
  function remove(){
    input?.removeAttribute('data-r1-caret');
    input=null;mark?.remove();mark=null;priorY=null;
  }
  function paint(){
    frame=0;
    if(!good())return remove();
    const el=doc.activeElement,cs=getComputedStyle(el),r=el.getBoundingClientRect();
    const mirror=doc.createElement('div'),pin=doc.createElement('span');
    mirror.style.cssText='position:fixed;visibility:hidden;pointer-events:none;top:0;left:0;margin:0;white-space:pre-wrap;overflow-wrap:break-word;box-sizing:border-box;';
    for(const k of ['font','fontKerning','letterSpacing','wordSpacing','lineHeight','tabSize','padding','direction','textIndent','textAlign'])mirror.style[k]=cs[k];
    mirror.style.width=el.clientWidth+'px';
    mirror.textContent=el.value.slice(0,el.selectionStart);
    pin.textContent=el.value.slice(el.selectionStart)||'\u200b';
    mirror.append(pin);doc.body.append(mirror);
    const rect=pin.getClientRects()[0];mirror.remove();
    if(!rect)return remove();
    const x=r.left+el.clientLeft+rect.left-el.scrollLeft,y=r.top+el.clientTop+rect.top-el.scrollTop;
    if(y<r.top-1||y+rect.height>r.bottom+1||x<r.left||x>r.right)return remove();
    if(input!==el||!mark?.isConnected){
      remove();input=el;mark=doc.createElement('div');mark.className='r1-caret';
      mark.setAttribute('aria-hidden','true');doc.body.append(mark);
      el.setAttribute('data-r1-caret','1');
    }
    mark.style.transition=Math.abs(priorY-y)<2?'transform 78ms ease-out':'none';
    priorY=y;mark.style.height=rect.height+'px';mark.style.transform='translate3d('+x+'px,'+y+'px,0)';
  }
  const schedule=()=>{if(!frame&&(input||good()))frame=requestAnimationFrame(paint);};
  for (const e of ['focusin','input','selectionchange','scroll'])listen(doc,e,schedule,{capture:true,passive:true});
  listen(win,'resize',schedule);listen(win,'focus',schedule);listen(win,'blur',remove);
  listen(doc,'focusout',()=>{composing=false;remove();});
  listen(doc,'compositionstart',()=>{composing=true;remove();},{capture:true});
  listen(doc,'compositionend',()=>{composing=false;schedule();},{capture:true});
  return {apply:schedule,destroy(){cancelAnimationFrame(frame);frame=0;remove();}};
}

function holidayScene(){
  const layer=doc.createElement('div'),sign=doc.createElement('b'),sled=doc.createElement('canvas');
  layer.className='r1-snow';layer.setAttribute('aria-hidden','true');
  sled.width=60;sled.height=21;
  const ctx=sled.getContext('2d');
  const art=[
    '    g g   g g                              wwww',
    '    ggg   ggg                             wrwww',
    '      g   g                              wrrrrrw',
    '     bbbbb                              wwwwrrrw',
    '    bbyyybb                            yyywwwww   ggg',
    '   bbywbybb                           wyywwwww   gggrg',
    '  rbyyyyybb             gg           wwwwwwwww   ggggg',
    '   bbbbbbbb            ggg          rrrwwwwrrr  yryyyry',
    '      brrrbbbbbbbbbb   g        rrrwrrrrrrrrrr  yryyyry',
    '      bbybbbbbbbbbbbbbb         wwwwrrrrrrrrrr  yryyyry',
    '       yyybbbbbbbbbbb       g     rrrrrrrrrrrrrrrrrrrrrg',
    '       bbyyybbbbbbbbb        gggggrrrrrrrrrrrrrrrrrrrrg',
    '      bb bbbbbbbbbbbb       g    grrrrrrrrrrrrrrrrrrrg',
    '     bb bb       bb bb      g    gggggggggggggggggggg',
    '    bb bb         bb bb      g      b             b',
    '    ww ww          ww ww      ggggggggggggggggggggggggg',
  ];
  const colors={g:'#f7c977',b:'#aa633b',y:'#f7c88d',w:'#fffaf1',r:'#fa515a'};
  art.forEach((line,y)=>[...line].forEach((c,x)=>{if(colors[c]){ctx.fillStyle=colors[c];ctx.fillRect(x,y,1,1);}}));
  layer.append(sled,sign);
  for(let i=1;i<=36;i++){
    const dot=doc.createElement('i');
    dot.style.cssText='left:'+((i*59)%101)+'%;animation-delay:-'+i*.9+'s;animation-duration:'+(7+i%8)+'s';
    layer.append(dot);
  }
  const sync=()=>{
    const pane=doc.querySelector('.workspace');
    if(!config.enabled||!config.sleigh||!pane||doc.hidden)return layer.remove();
    if(layer.parentElement!==pane)pane.append(layer);
    const today=new Date(),y=today.getFullYear();
    const left=Math.round((Date.UTC(y+(today.getMonth()===11&&today.getDate()>25?1:0),11,25)-Date.UTC(y,today.getMonth(),today.getDate()))/86400000);
    sign.textContent=left?text('圣诞 · '+left+' 天',left+' days to Christmas'):text('圣诞快乐','Merry Christmas');
    sign.hidden=!config.countdown;
    layer.dataset.move=+(moving()&&!config.performanceMode);
  };
  listen(doc,'visibilitychange',sync);listen(win,'r1-view',sync);
  const timer=setInterval(sync,60000);
  lifetime.signal.addEventListener('abort',()=>{clearInterval(timer);layer.remove();});
  return sync;
}
