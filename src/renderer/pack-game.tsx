import {useEffect,useRef,useState,type CSSProperties} from 'react';
import {createPortal} from 'react-dom';
import {ArrowLeft,BookOpen,ChevronRight,PackageOpen,RotateCcw,Sparkles,X} from 'lucide-react';
import {presetPortraits,useTeam,type PortraitSource} from './members';
import {ReliefPortrait,shine,clear} from './relief-portrait';
import {HoloGlass} from './holo-card';
import {FoilPack} from './pack-foil';
import {drawPack} from '../shared/card-pack';
import './pack-game.css';

const collectionKey='r1.collectibles.v1';
function readCollection(){
  try{
    const value=JSON.parse(localStorage.getItem(collectionKey)||'[]');
    return new Set<string>(Array.isArray(value)?value.filter(id=>typeof id==='string'):[]);
  }catch{return new Set<string>();}
}
function catalogue(members:PortraitSource[]){
  const all=[...presetPortraits];
  for(const m of members){
    const {portrait,templateId,portraitScale,portraitOffset}=m.card;
    const preset=presetPortraits.find(c=>c.id===(templateId||m.id));
    if(m.art&&!portrait&&preset&&preset.name===m.name)continue;
    all.push({id:'member-'+m.id,name:m.name,art:m.art,aspect:m.aspect,color:m.color,
      card:{portrait,templateId:templateId??preset?.card.templateId,portraitScale,portraitOffset}});
  }
  return all;
}
function Burst(){
  const ref=useRef<HTMLCanvasElement>(null);
  useEffect(()=>{
    const canvas=ref.current!,ctx=canvas.getContext('2d')!;
    const w=canvas.clientWidth,h=canvas.clientHeight,r=Math.min(devicePixelRatio,2);
    canvas.width=w*r;canvas.height=h*r;ctx.scale(r,r);
    const colors=['#92efff','#fffac3','#ffdca3','#deaeff','#ffc3ec','#fff'];
    const particles=Array.from({length:390},(_,i)=>{
      const phi=Math.random()*Math.PI*2,speed=140+Math.random()*520;
      return {x:w*.5+(Math.random()-.5)*Math.min(w*.2,264),y:h*.36,
        vx:Math.cos(phi)*speed,vy:Math.sin(phi)*speed*.61-240,spin:Math.random()*12,
        size:i%8?Math.random()*1.9+.35:3+Math.random()*5,life:.5+Math.random()*1.43,color:colors[i%6]};
    });
    let frame=0;
    const start=performance.now();
    function paint(now:number){
      const t=(now-start)/1000,drag=(1-Math.exp(-1.4*t))/1.4;
      ctx.clearRect(0,0,w,h);ctx.globalCompositeOperation='lighter';
      for(const s of particles){
        if(t>s.life)continue;
        ctx.save();ctx.translate(s.x+s.vx*drag,s.y+s.vy*drag+252*t*t);
        ctx.rotate(s.spin*t);ctx.globalAlpha=(1-t/s.life)**.75;ctx.fillStyle=s.color;
        if(s.size>3){
          ctx.scale(.5+Math.abs(Math.sin(t*s.spin))*.5,1);
          ctx.beginPath();ctx.moveTo(0,-s.size*1.9);
          for(let i=0;i<4;i++){ctx.quadraticCurveTo(0,0,s.size*1.9,0);ctx.rotate(Math.PI/2);}
          ctx.fill();
        }else {ctx.beginPath();ctx.arc(0,0,s.size,0,2*Math.PI);ctx.fill();}
        ctx.restore();
      }
      if(t<2)frame=requestAnimationFrame(paint);
    }
    frame=requestAnimationFrame(paint);
    return ()=>cancelAnimationFrame(frame);
  },[]);
  return <canvas ref={ref} className="powder-burst" aria-hidden="true"/>;
}

function Collectible({item,n,isNew,select,index}:{item:PortraitSource;n:number;isNew:boolean;select:()=>void;index:number}){
  return <div className="pop-place" style={{'--i':index-1,'--n':index,'--m':item.color} as CSSProperties}>
    <div className="pop-flight">
      <div className="prism-card pack-card" data-foil={n%4} onPointerMove={shine} onPointerLeave={clear} onPointerCancel={clear}>
        <div className="prism-tilt">
          <button type="button" className="prism-side prism-front" onClick={select} aria-label={'查看收藏卡 '+item.name}>
            <ReliefPortrait member={item} variant={n%4}/><span className="prism-veil"/><HoloGlass/>
            <span className="prism-number">Nº {String(n+1).padStart(2,'0')}</span>
            {isNew&&<span className="pack-new">NEW</span>}
            <span className="prism-caption"><strong>{item.name}</strong><small>{item.id.startsWith('member-')?'✧　自定义　✧':'✧　PRISM　✧'}</small></span>
          </button>
        </div>
      </div>
      <span className="pack-back" aria-hidden="true">✧</span>
    </div>
  </div>;
}
function PackRoom({members,close}:{members:PortraitSource[];close:()=>void}){
  const dialog=useRef<HTMLDialogElement>(null);
  // Keep the numbering and the current hand stable while the dialog is open.
  const [pool]=useState(()=>catalogue(members));
  const [owned,setOwned]=useState(readCollection),[hand,setHand]=useState<PortraitSource[]>([]);
  const [reveal,setReveal]=useState(false);
  const [fresh,setFresh]=useState<string[]>([]);
  const [pack,setPack]=useState(0),[album,setAlbum]=useState(false),[focus,inspect]=useState<PortraitSource>();
  const [reduced]=useState(()=>matchMedia('(prefers-reduced-motion: reduce)').matches||
    ['off','reduced'].includes(document.documentElement.dataset.codexPrismMotion??'')||
    !!document.documentElement.dataset.codexPrismPerfMode||document.documentElement.dataset.codexPrismEnabled==='0');
  const count=pool.filter(c=>owned.has(c.id)).length;
  useEffect(()=>{
    const el=dialog.current!,previous=document.activeElement as HTMLElement|null;
    el.showModal();
    return ()=>{el.close();previous?.focus({preventScroll:true});};
  },[]);
  function open(){
    if(hand.length)return;
    const cards=drawPack(pool,owned);
    const next=new Set(owned);
    for(const c of cards)next.add(c.id);
    setFresh(cards.filter(c=>!owned.has(c.id)).map(c=>c.id));
    setReveal(!reduced);setOwned(next);setHand(cards);
    try{localStorage.setItem(collectionKey,JSON.stringify([...next]));}catch{/* private mode */}
  }
  function reset(){inspect(undefined);setAlbum(false);setHand([]);setPack(v=>v+1);}
  function back(){if(focus)inspect(undefined);else if(album)setAlbum(false);else close();}
  const page=focus?'detail':album?'album':hand.length?'dealt':'sealed';
  useEffect(()=>{
    if(page!=='dealt')setReveal(false);
    const target={sealed:'.tear-grip',dealt:'.pack-actions button',detail:'.pack-card button',album:'nav button'}[page];
    dialog.current?.querySelector<HTMLButtonElement>(target)?.focus({preventScroll:true,focusVisible:false} as FocusOptions);
  },[pack,page]);
  return createPortal(<dialog className="pack-room" data-page={page} ref={dialog} aria-label="星光卡包"
    data-reveal={reveal&&page==='dealt'} data-quiet={reduced} onCancel={e=>{e.preventDefault();back();}}
    onKeyDown={e=>{
      if(e.key==='Escape'){e.preventDefault();e.stopPropagation();back();}
      if(e.key.toLowerCase()==='r'&&!e.metaKey&&!e.ctrlKey&&!e.altKey&&page==='sealed'){e.preventDefault();reset();}
    }}>
    <header className="pack-bar">
      <div><span className="pack-mark">✦</span><strong>星光卡包</strong><i/>AIROOM　R1</div>
      <nav>{(focus||album)?<button onClick={back}><ArrowLeft size={15}/>返回</button>:
        <button onClick={()=>setAlbum(true)} aria-label="查看卡册"><BookOpen size={15}/>卡册 <b>{count} / {pool.length}</b></button>}
        <button aria-label="关闭开包" onClick={close}><X size={19}/></button></nav>
    </header>
    {page==='album'&&<section className="collect-album">
      <header><h2>我的卡册</h2><p>已收集 {count} / {pool.length}　·　收藏只保存在这台电脑上</p></header>
      <div>{pool.map((item,n)=><button key={item.id} disabled={!owned.has(item.id)} onClick={()=>inspect(item)}>
        {owned.has(item.id)?<>{item.art?<img src={item.art} alt=""/>:<span style={{color:item.color}}>{[...item.name.trim()][0]??'?'}</span>}<b>{item.name}</b></>:<><span>✧</span><b>尚未收集</b></>}
        <small>{String(n+1).padStart(2,'0')}</small>
      </button>)}</div>
      </section>}
      <section className="pack-play" hidden={page==='album'}>
        <div className="pack-aura" aria-hidden="true"/>
        <FoilPack key={pack} onOpen={open} reduced={reduced} dealt={!!hand.length}/>
        {page!=='album'&&(hand.length>0||focus)&&<div className="pack-hand" key={focus?.id??'reveal'}>
          {(focus?[focus]:hand).map((item,i)=><Collectible key={item.id} item={item} n={pool.indexOf(item)} index={focus?1:i}
             isNew={fresh.includes(item.id)} select={()=>inspect(focus?undefined:item)}/>)}
        </div>}
        {page==='dealt'&&reveal&&<Burst/>}
      </section>
      {page!=='album'&&<footer className="pack-actions" aria-live="polite">
        {focus?<><button onClick={back}><ArrowLeft size={16}/>返回</button><p>移动鼠标，查看立绘的光影与纵深</p></>:
          hand.length?<><button onClick={reset}><RotateCcw size={16}/>再拆一包</button>
          <p>{count===pool.length?'已集齐全部角色':fresh.length?'新收集 '+fresh.length+' 张':'本包均已收集'}　·　点卡片可以放大</p></>:
          <><button onClick={open}><Sparkles size={17}/>撕开卡包<ChevronRight size={15}/></button>
          <p>从右上角向左拖动封条，可松手再继续　·　每包 3 张</p></>}
      </footer>}
    </dialog>,document.body);
}
export function PackEntry({ready}:{ready:boolean}){
  const [shown,set]=useState(false);
  const {cards}=useTeam();
  return <>
    <button className="pack-entry" disabled={!ready} type="button" aria-label="拆卡包" title="拆星光卡包，收集全部角色" onClick={()=>set(true)}>
      <span><PackageOpen size={18} strokeWidth={1.75}/><i>✧</i></span>拆卡包
    </button>
    {shown&&<PackRoom members={cards} close={()=>set(false)}/>}
  </>;
}
