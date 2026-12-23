import {memo,useRef,useState,type PointerEvent} from 'react';
import {ChevronsLeft} from 'lucide-react';
import {packProgress} from '../shared/card-pack';

const prismFaces=[
 ['160,121 92,235 160,208','#d4e6ff'],['160,121 160,208 228,235','#aa98fc'],
 ['160,121 125,216 92,235','#f6ffe8'],['160,121 228,235 192,219','#fdd3f9'],
 ['92,235 160,208 160,269','#8e75de'],['228,235 160,208 160,269','#6fbdff'],
 ['125,216 160,208 160,269','#c3adff'],['192,219 160,208 160,269','#96eeff'],
 ['160,121 125,216 160,208','#ffe8ea'],['160,121 192,219 160,208','#c4ceff']
];
const ticks=Array.from({length:144},(_,i)=>{
  const a=Math.PI*i/72, r=i%6===0?112:116;
  return 'M'+(160+r*Math.cos(a)).toFixed(1)+' '+(202+r*Math.sin(a)).toFixed(1)+'L'+(160+119*Math.cos(a)).toFixed(1)+' '+(202+119*Math.sin(a)).toFixed(1);
}).join('');
const printStars=Array.from({length:94},(_,i)=>[20+(i*73.51)%282,67+(i*i*47.31)%362,.4+(i%4)*.18]);
const Print=memo(function Print(){
  return <div className="pack-print" aria-hidden="true">
    <svg viewBox="0 0 320 480">
      <defs>
        <linearGradient id="foil-metal" x2="1" y2="1"><stop stopColor="#fdf7d1"/><stop offset=".28" stopColor="#b4f5ff"/><stop offset=".47" stopColor="#c2a9fc"/><stop offset=".65" stopColor="#fddcc7"/><stop offset=".85" stopColor="#9fe3f9"/><stop offset="1" stopColor="#ffecdf"/></linearGradient>
        <radialGradient id="portal"><stop stopColor="#c6d1ff"/><stop offset=".4" stopColor="#aab0ff" stopOpacity=".36"/><stop offset="1" stopColor="#6a4bfa" stopOpacity="0"/></radialGradient>
      </defs>
      <circle cx="160" cy="202" r="146" fill="url(#portal)"/>
      <g fill="#fff">{printStars.map(([x,y,r],i)=><circle key={i} cx={x} cy={y} r={r} opacity={.21+i%4*.16}/>)}</g>
      <g fill="none" stroke="url(#foil-metal)" strokeWidth=".8">
        <rect x="18" y="65" width="284" height="368" rx="4" opacity=".66"/>
        <path d="M18 106L59 65M302 106L261 65M18 392L59 433M302 392L261 433M12 137V363M308 137V363" opacity=".7"/>
        <circle cx="160" cy="202" r="122" opacity=".6"/>
        <circle cx="160" cy="202" r="109" opacity=".36"/>
        <circle cx="160" cy="202" r="95" strokeDasharray="1 4"/>
        <path d={ticks} opacity=".86"/>
        {[24,-24].map(angle=><ellipse key={angle} cx="160" cy="202" rx="153" ry="46" transform={'rotate('+angle+' 160 202)'} opacity=".84"/>)}
        <path d="M160 72V322M24 202H296M39 281L281 123M39 123L281 281" opacity=".38"/>
      </g>
      <g stroke="#ffffffb8" strokeWidth=".65" strokeLinejoin="round">{prismFaces.map(([points,fill],i)=><polygon key={i} points={points} fill={fill}/>)}</g>
      <path d="M51 244Q140 312 247 195" stroke="url(#foil-metal)" strokeWidth="1.7" fill="none"/>
      {[[56,142,1],[246,127,1.6],[278,220,.8],[67,254,1.27],[160,295,.7],[206,230,.52],[129,179,.5],[28,356,.48],[292,356,.48]].map(([x,y,k],i)=>
        <path key={i} transform={'translate('+x+' '+y+') scale('+k+')'} d="M0 -13Q1 -1 10 0Q1 1 0 13Q-1 1 -10 0Q-1 -1 0 -13" fill="#fff7e9"/>)}
      <g fill="url(#foil-metal)" textAnchor="middle" fontFamily="system-ui, sans-serif">
        <text x="163" y="360" fontWeight="800" fontSize="37" letterSpacing="5">AIROOM</text>
        <text x="162" y="382" fontWeight="600" fontSize="10.6" letterSpacing="4.6">PRISM SERIES</text>
        <text x="161" y="413" fontSize="10.5" letterSpacing="2.7">R1   ✦   3 CARDS</text>
      </g>
    </svg>
    <i className="pack-shimmer"/><i className="pack-crimp"/>
  </div>;
});

// Bend the loose strip along its centreline. Normals give the two torn edges
// different radii; each rib catches the light at a different angle.
function Seam({p}:{p:number}){
  const n=96;
  const arc=(f:number)=>{
    const phase=f*Math.PI,slide=148-118*p;
    const x=320*(1-p)+p*(f*slide+Math.sin(phase)*102);
    const y=26-p*(f*108+7*Math.sin(phase));
    const angle=Math.atan2(108+7*Math.PI*Math.cos(phase),slide+102*Math.PI*Math.cos(phase))*Math.min(1,p*3);
    const dx=Math.sin(angle)*15,dy=21*Math.cos(angle);
    return {x,y,a:(x-dx).toFixed(1)+','+(y-dy).toFixed(1),b:(x+dx).toFixed(1)+','+(y+dy+(Math.round(f*n)%2)*1.7).toFixed(1)};
  };
  const edge=320*(1-p),handle=arc(1);
  return <svg className="pack-seam" viewBox="0 0 320 52" aria-hidden="true" overflow="visible">
    <defs>
      <linearGradient id="seal-blue"><stop stopColor="#6c678a"/><stop offset=".09" stopColor="#f4e7ff"/><stop offset=".18" stopColor="#948fbf"/><stop offset=".43" stopColor="#716d9b"/><stop offset=".8" stopColor="#b7c8ed"/><stop offset="1" stopColor="#7a718c"/></linearGradient>
      <pattern id="seal-ribs" patternUnits="userSpaceOnUse" width="4.5" height="52"><path stroke="#fff" strokeOpacity=".43" d="M1 2V37"/><path stroke="#1c194d" strokeOpacity=".7" d="M3 2V37"/></pattern>
    </defs>
    <path d={'M0 0H'+edge+'V49H0Z'} fill="url(#seal-blue)"/>
    <path d={'M0 0H'+edge+'V46H0Z'} fill="url(#seal-ribs)"/>
    <path d={'M0 39H'+edge+'V52H0Z'} fill="#272343"/>
    <path d={'M7 47H'+Math.max(7,edge-2)} stroke="#f0e3ff" strokeDasharray="5 4"/>
    {p>0&&<g>{Array.from({length:n},(_,i)=>{
      const u=arc(i/n),v=arc((i+1)/n);
      const l=61+25*Math.cos(i*.106+p*2)+(i%2?5:-5);
      return <polygon key={i} points={[u.a,u.b,v.b,v.a].join(' ')} fill={'hsl('+(230+i*.27)+' 40% '+l+'%)'} stroke="#a7a1cb" strokeWidth=".52"/>;
    })}</g>}
    <g transform={'translate('+(handle.x-4)+' '+(handle.y+4)+')'}>
      <path d="M-25 -12H4V13H-25L-36 0Z" fill="#ffeaaf" stroke="white" strokeWidth=".9"/>
      <path d="M-14 -5L-20 0L-14 5M-7 -5L-13 0L-7 5" stroke="#473955" strokeWidth="2" fill="none"/>
    </g>
  </svg>;
}

export function FoilPack({onOpen,reduced,dealt}:{onOpen:()=>void;reduced:boolean;dealt:boolean}){
  const [p,progress]=useState(0);
  const drag=useRef<{x:number;width:number;p:number;id:number}|null>(null);
  const last=useRef(0);
  const opened=useRef(false);
  const open=()=>{if(opened.current)return;opened.current=true;progress(1);onOpen();};
  function move(e:PointerEvent<HTMLDivElement>){
    const el=e.currentTarget,r=el.getBoundingClientRect(),d=drag.current;
    if(!reduced){
      const px=Math.max(0,Math.min(1,(e.clientX-r.left)/r.width)),py=Math.max(0,Math.min(1,(e.clientY-r.top)/r.height));
      el.style.setProperty('--foil-rx',(4-8*py)+'deg');
      el.style.setProperty('--foil-ry',(px*14-7)+'deg');
      el.style.setProperty('--shine-x',100*px+'%');
    }
    if(d&&d.id===e.pointerId&&!opened.current){
      last.current=Math.max(last.current,packProgress(d.p,d.x,e.clientX,d.width));
      progress(last.current);
      if(last.current>=.96){drag.current=null;open();}
    }
  }
  return <div className="foil-pack" inert={dealt} data-progress={Math.round(p*100)} onPointerMove={move}
    onPointerLeave={e=>{if(!drag.current)e.currentTarget.removeAttribute('style');}}
    onPointerCancel={()=>{drag.current=null;}}
    onLostPointerCapture={()=>{drag.current=null;}}
    onPointerUp={e=>{
      if(drag.current?.id!==e.pointerId)return;
      const click=Math.abs(e.clientX-drag.current.x)<5&&last.current===drag.current.p;
      drag.current=null;
      if(click||last.current>.88)open();
    }}>
    <Print/>
    <button className="tear-grip" type="button" aria-label="向左撕开卡包" onClick={e=>{if(e.detail===0)open();}}
      onPointerDown={e=>{
        if(e.button!==0||!e.isPrimary||opened.current)return;
        e.preventDefault(); // No text selection when a drag ends over the newly dealt hand.
        const el=e.currentTarget;
        el.setPointerCapture(e.pointerId);
        drag.current={x:e.clientX,width:el.getBoundingClientRect().width,p,id:e.pointerId};
        last.current=p;
      }}><Seam p={dealt?1:p}/></button>
    {p===0&&<span className="tear-cue"><ChevronsLeft size={18}/>向左撕</span>}
  </div>;
}
