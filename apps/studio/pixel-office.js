// Pixel stage. Foot positions are in the original 1500 x 844 office drawing.
const PixelOffice = (() => {
  // hair outline, shadow, base, sheen, iris, outfit, trim
  const swatches = {
    codex: '34564e 729987 b4d3bb f1f7dc 448354 176553 f3ce7d',
    opus: '703421 af5429 ef8d43 ffd797 a64f12 653d31 ff9c37',
    gemini: '23175e 4926ab 5246e1 aa9bff f3539e 253075 6beaff',
    deepseek:'142966 17429c 286be5 85cfff 218bfc 1a55ba 95eaff',
    fable: '522124 842e22 b94932 f38b65 a35a14 84243c ffc361',
    kimi: '504778 8885c1 c5c9f6 ffffff 7368dd 716fb8 b1eeff',
    glm: '272337 38344c 575572 a29cbe 73749c 36324c a3cafa',
    grok: '663822 d47524 ffb337 fff0ac 318ae5 433849 e84948',
    qwen: '332054 583695 8553d3 cbb2ff 9753c7 472575 d5adff',
    mimo: '41212a 703c32 985541 e9a16b cf630c 555064 ff8a15',
    minimax:'362133 482d3a 7a4654 b9767a f290a2 4f425c efb2bd',
    ernie:'362830 50403e 69524a b29978 728448 758143 f4e19e',
  };
  const palettes = Object.fromEntries(Object.entries(swatches).map(([key,p]) => [key,p.split(' ').map(c=>'#'+c)]));
  function draw(canvas,id,pose,frame,face,blink,phase) {
    const ctx = canvas.getContext('2d');
    const [ink,shade,hair,shine,eye,coat,trim] = palettes[id] || palettes.qwen;
    const skin='#ffdfc6', white='#fff9ee', dark='#332942', laptop='#454465';
    const walking=pose==='walk', sitting=pose==='work'||pose==='talk'||pose==='wait';
    const step=walking ? [0,2,0,-2][frame%4] : 0;
    const lift=walking ? Number(step!==0) : (frame%18<7 ? 1 : 0);
    const short = ['mimo','fable','gemini'].includes(id);
    const box=(c,x,y,w,h)=>{ctx.fillStyle=c;ctx.fillRect(x,y,w,h)};
    function oval(c,x,y,w,h) {
      for(let row=0;row<h;row++) {
        const edge=Math.round(w/2*(1-Math.sqrt(1-((row+.5)*2/h-1)**2)));
        box(c,x+edge,y+row,w-2*edge,1);
      }
    }
    function spark(x,y,c) {
      box(c,x-3,y,7,1);box(c,x,y-3,1,7); box(c,x-1,y-1,3,3);box(white,x,y,1,1);
    }
    ctx.clearRect(0,0,48,56);
    ctx.save();
    if(face<0){ctx.translate(48,0);ctx.scale(-1,1)}
    const shadowHeight = sitting? 4:3;
    oval('#3a204d46',8,52,32,shadowHeight);
    ctx.translate(0,sitting?4:0);
    // Back hair and bouncing side locks.
    ctx.save(); ctx.translate(0,-lift);
    oval(ink,7,12,33,short?24:33);oval(shade,8,13,31,short?22:31);
    if(!short) for (const x of [6,35]) {
      box(ink,x,21,7,19);box(shade,x+1,20,5,19);box(hair,x+2,25,2,12);
      box(ink,x-1,36,2,5);box(ink,x+1,41,3,1);
    }
    if(['grok','gemini','fable'].includes(id)) for(const x of (id==='fable'?[33]:[1,35])){
      const accent=id==='gemini'?'#a237cc':hair;
      oval(ink,x,14+lift,12,13);oval(accent,x+1,15+lift,10,10);box(shine,x+2,17+lift,5,2);
      if(id==='grok'){oval(ink,x,20,11,20);oval(hair,x+1,21,9,17);box(shine,x+2,25,2,7);box(dark,x+1,11,9,5)}
    }
    ctx.restore();
    // Legs are independent so the silhouette changes throughout a stride.
    for(const d of [-1,1]) {
      const x=21+d*(4+step),y=sitting?41:45-Math.max(0,d*step);
      box(dark,x,y,6,8);box(white,x+1,y,4,5);box(ink,x+1,y+6,6,2);box(trim,x+2,y+5,3,1);
    }
    ctx.save();ctx.translate(0,-lift);
    oval(dark,13,30,22,18); oval(coat,14,31,20,16);
    box(dark,14,45,20,2);box(trim,15,44,18,1);box(white,20,32,8,5);
    box(trim,22,36,4,3);box(trim,23,39,2,4);
    for (const side of [-1,1]) {
      const x=side===1?32:10,y=35+side*step;
      oval(ink,x,y,7,9);oval(coat,x+1,y+1,5,6);box(white,x+1,y+5,5,2);box(skin,x+2,y+7,3,2);
    }
    ctx.translate(walking?1:0,0);
    if(id==='ernie'){oval(ink,14,2,17,12);oval(hair,15,3,15,10);box(shine,19,4,5,1)}
    if(id==='gemini')for(const x of [7,31]){
      for(let r=0;r<11;r++){box(ink,x+4-(r>>1),4+r,2+r,1);if(r>2)box('#ff95db',x+5-(r>>1),4+r,r-2,1)}
    }
    if(['deepseek','glm','mimo','grok','gemini'].includes(id)){
      box(ink,22,4,2,5);box(ink,23,2,3,2);box(hair,25,1,6,2);box(shade,30,3,2,2)
    }
    oval(ink,7,7,34,28);oval(hair,8,8,32,26);
    oval(ink,10,15,28,20);oval('#f4b199',11,16,26,18);oval(skin,11,18,26,16);
    for(const x of [9,35]) {box(shade,x,17,4,13);box(hair,x+1,17,2,11)}
    const dx=walking?2:0;
    for(const x of [15+dx,27+dx]) {
      box('#f7a39c',x-1,28,5,2);
      box(ink,x,22,6,2);
      if(!blink){box(dark,x,23,5,5);box(x>22&&id==='gemini'?'#f6b231':eye,x+1,25,4,3);box(white,x,23,2,2);box(white,x+3,27,1,1)}
      else box(ink,x,25,5,1);
      if(id==='fable'){ctx.strokeStyle='#ad651c';ctx.strokeRect(x-1.5,21.5,9,8)}
    }
    if(id==='fable')box('#ad651c',22+dx,24,4,1);
    box('#a85755',23+dx,30,3,pose==='talk'&&frame%3?2:1);
    oval(hair,9,9,29,11);
    for(const [x,y,h] of [[11,14,9],[16,14,6],[21,12,11],[26,13,7],[31,15,8]]) {
      const col=id==='mimo'&&x===16?'#ff791c':hair;
      for(let r=0;r<h;r++){const offset=Math.floor(r/4);box(shade,x+offset,y+r,6-Math.floor(5*r/h),1);box(col,x+offset,y+r-1,5-Math.floor(5*r/h),1)}
    }
    box(shine,13,12,5,2);box(shine,18,11,3,2);box(shine,25,12,4,1);box(shine,30,13,3,2);
    if(id==='codex'){box(coat,5,12,10,5);box(coat,8,9,4,12);oval(white,7,10,9,9);oval(coat,9,12,5,5);box(white,11,13,1,3)}
    else if(id==='deepseek'){
      for(const x of [3,37]){box(ink,x,21,8,4);box(trim,x+1,22,6,2);box(hair,x+2,24,4,3)}
      oval(white,29,12,10,6);box('#268bff',30,13,8,3);box(white,37,10,2,4);
    } else if(['kimi','glm','mimo'].includes(id)){
      box(ink,29,10,10,8);box(id==='mimo'?trim:coat,30,11,8,6);box(white,32,12,2,4);box(white,34,12,2,1);box(white,35,14,2,2);
    } else if(id==='ernie'||id==='qwen'){spark(10,13,trim);spark(15,10,white)}
    else {spark(34,14,trim);if(id==='opus'||id==='fable')spark(38,17,'#ffdda2')}
    ctx.restore();
    if(sitting) {
      // Open laptop, alternating hands and a lit lid emblem.
      const key=pose==='work' && phase!=='think' ? frame%2 : 0;
      if(pose==='work'){
        const t=frame%6;
        if(phase==='read'||phase==='review'){
          const x=phase==='review'?3:35,y=24+Math.floor(t/3);
          box(ink,x,y,10,14);box(white,x+1,y+1,8,12);
          for(let i=0;i<4;i++)box(i===Math.floor(frame/2)%4?eye:'#b8b3c4',x+2,y+2+i*3,6,1);
          if(phase==='review')spark(x+8,y,trim);
        }else if(phase==='command'||phase==='test'){
          box(ink,32,8,16,10);box('#234255',33,9,14,8);
          for(let i=0;i<3;i++)box('#6ff1c2',34,10+i*2,3+(i+t)%8,1);
        }else if(phase==='write'){
          for(let i=0;i<3;i++)box(trim,37+i*3,35-(t+i*2)%6,2,2);
        }else if(phase==='think'){
          for(let i=0;i<3;i++)oval(white,32+i*5,7-(i===Math.floor(t/2)?3:0),4,4);
        }
      }
      box(dark,12,43,25,3);box('#c7cae8',13,43,23,2);
      for(const x of [14,30]){box(ink,x,38+(x===14?key:1-key),5,4);box(skin,x+1,39+(x===14?key:1-key),4,3)}
      box(laptop,14,36,21,11);box(laptop,15,35,19,13);box('#adb2d8',15,36,19,10);
      box('#eef4ff',16,36,17,1);box('#818aba',15,45,19,1);
      box(white,22,40,5,2);box(white,24,39,1,4);box(pose==='wait'?'#ffbe46':'#60f2db',31,44,2,1);
    }
    ctx.restore();
  }

  // Paths join the aisles around the table, avoiding the bookcase and sofas.
  const points = [
    [402,511],[737,403],[1047,492], // desks
    [552,523],[819,523],[569,681],[804,681], // meeting
    [1125,631],[1285,641], // lounge
    [506,414],[590,451],[736,457],[898,439],[959,523],[952,599],[965,685],
    [691,717],[410,675],[398,596],[265,583],[470,503],[1106,543],[1203,500],
  ];
  const routes = [[0,20,9,10,11,12,13,14,15,16,17,18,19,0],[1,11],[2,13,21,7,8],[2,22,21],[18,20],[3,20],[4,12],[5,17],[6,15],[10,20],[21,14]];
  const graph = points.map(()=>new Set());
  for(const path of routes) for(let i=1;i<path.length;i++) {
    graph[path[i-1]].add(path[i]); graph[path[i]].add(path[i-1]);
  }
  function route(from,to) {
    const queue=[[from]], seen=new Set([from]);
    for(const path of queue) {
      const last=path.at(-1);
      if(last===to)return path.slice(1);
      for(const n of graph[last]) if(!seen.has(n)){seen.add(n);queue.push([...path,n])}
    }
    return [];
  }
  const actors=new Map();
  let loop=0;
  function stop() { cancelAnimationFrame(loop);loop=0;actors.clear(); }
  function mount(stage) {
    cancelAnimationFrame(loop);
    const links=[...stage.querySelectorAll('path[data-from]')];
    const buttons=[...stage.querySelectorAll('[data-pixel]')];
    const paused=stage.dataset.paused==='true';
    const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches || paused;
    const members=new Set(buttons.map(el=>el.dataset.pixel));
    for(const id of actors.keys())if(!members.has(id))actors.delete(id);
    const reserved=new Set();
    const spatiallyFree=n=>[...reserved].every(k=>Math.hypot(points[n][0]-points[k][0],points[n][1]-points[k][1])>150);
    const ordered=buttons.slice().sort((a,b)=>Number(a.dataset.pose==='idle')-Number(b.dataset.pose==='idle'));
    for(const el of ordered) {
      const {pixel:id,pose}=el.dataset;
      const i=buttons.indexOf(el), prior=actors.get(id);
      const free=n=>!reserved.has(n);
      const seats=pose==='talk'?[3,4,5,6,7,8]:[i%3,(i+1)%3,(i+2)%3,3,4,5,6,7,8];
      const stroll=[18,11,21,14,17,9,22,12,19,15,13,10,16,20];
      const first=stroll[i%stroll.length];
      const dest=pose==='idle' ? (prior?.pose==='idle' && spatiallyFree(prior.dest) ? prior.dest : [first,...stroll].find(spatiallyFree) ?? stroll.find(free))
        : (prior?.pose===pose && seats.includes(prior.dest) && free(prior.dest) ? prior.dest : [...seats,...stroll].find(spatiallyFree) ?? [...seats,...stroll].find(free));
      if(dest==null){el.hidden=true; continue}
      reserved.add(dest);
      const [x,y]=points[dest];
      const actor=prior || { x,y,node:dest,path:[],dest,face:i%2?1:-1,seed:17*i,rest:0.7+i*1.1 };
      if(reduced && (!paused || prior?.pose!==pose))Object.assign(actor,{x,y,node:dest,path:[],dest});
      if(actor.dest!==dest) {
        actor.path=[actor.node,...route(actor.node,dest)]; actor.dest=dest;
      }
      Object.assign(actor,{el,pose,id,canvas:el.querySelector('canvas'),stamp:''});
      el.dataset.seat=String(dest);
      actors.set(id,actor);
    }
    let last=0;
    function tick(t) {
      if(!stage.isConnected) return;
      if(!reduced)loop=requestAnimationFrame(tick);
      if(t-last<33 && last)return;
      const dt=last?Math.min(.08,(t-last)/1000):0;
      last=t;
      for(const a of actors.values()) {
        if(!a.el.isConnected)continue;
        const walking=!reduced && a.path.length>0;
        if(a.el.matches(':hover, :focus-visible') && a.el.style.left && a.pose==='idle')continue;
        if(walking) {
          const [x,y]=points[a.path[0]], dx=x-a.x,dy=y-a.y;
          const distance=Math.hypot(dx,dy), step=dt*(a.pose==='idle'?83:350);
          if(distance<=step) { a.x=x;a.y=y;a.node=a.path.shift(); }
          else { a.x+=dx*step/distance;a.y+=dy*step/distance; }
          if(Math.abs(dx)>3)a.face=Math.sign(dx);
        } else if(!reduced && a.pose==='idle' && (a.rest-=dt)<=0) {
          const passingTable=[...reserved].some(n=>n>=3 && n<=6);
          const choices=[9,10,11,12,13,14,15,16,17,18,19,20,21,22].filter(n=>!reserved.has(n)
            && Math.hypot(points[n][0]-a.x,points[n][1]-a.y)<460
            && spatiallyFree(n) && route(a.node,n).every(v => (!passingTable || v!==16) &&
              [...reserved].every(k=>k===a.dest || Math.hypot(points[v][0]-points[k][0],points[v][1]-points[k][1])>136)));
          a.rest=2+Math.random()*4;
          if(choices.length) {
            const n=choices[Math.floor(Math.random()*choices.length)];
            reserved.delete(a.dest);a.dest=n;reserved.add(n);a.path=route(a.node,n);
          }
        }
        const pose=walking?'walk':a.pose, frame=reduced?0:Math.floor(t/125)+a.seed;
        const blink=!reduced&&frame%31===1;
        const stamp=[pose,a.face,frame%18,blink].join(':');
        if(stamp!==a.stamp) {
          draw(a.canvas,a.id,pose,frame,a.face,blink,a.el.dataset.phase);
          a.el.dataset.motion=pose;
          a.stamp=stamp;
        }
        if(walking||!a.el.style.left){
          a.el.style.left=a.x/15+'%';a.el.style.top=a.y/8.44+'%';a.el.style.zIndex=String(Math.round(a.y));
        }
      }
      for(const line of links) {
        const a=actors.get(line.dataset.from),b=actors.get(line.dataset.to);
        if(!a || !b || (!a.path.length && !b.path.length && line.dataset.settled))continue;
        line.setAttribute('d',`M ${a.x} ${a.y-38} Q ${(a.x+b.x)/2} ${Math.min(a.y,b.y)-144} ${b.x} ${b.y-38}`);
        line.dataset.settled=a.path.length || b.path.length ? '' : 'yes';
      }
    }
    tick(performance.now());
  }
  return {mount,stop};
})();

