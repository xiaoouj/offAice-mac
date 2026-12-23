import {useRef,useState,useEffect,type PointerEvent} from 'react';
import {Portrait,type PortraitSource} from './members';
import {HoloBed} from './holo-card';
import {watchRelief} from './relief-mesh';

const artwork:Record<string,string>={codex:'gptia',claude:'claudia',dsh:'ds',gemini:'gemini',grok:'grok',glm:'glm',qwen:'qwen',seed:'seed',mistral:'mistral',llama:'llama',minimax:'minimax',hunyuan:'hunyuan',kimi:'kimi'};
type Layers={art:string;depth:string};
export function ReliefPortrait({member,variant}:{member:PortraitSource;variant:number}){
  const slot=useRef<HTMLSpanElement>(null);
  const [ready,setReady]=useState<Layers & {file:string}>();
  const file=member.card.portrait;
  const custom=ready?.file===file?ready:undefined;
  const key=artwork[member.card.templateId??member.id];
  const builtin=!file&&member.art&&key?'./relief/'+key+'/':undefined;
  const src=builtin?builtin+'art.webp':custom?.art;
  const map=builtin?builtin+'depth.png':custom?.depth;
  useEffect(()=>{
    if(!file||!window.airoom||/\.gif$/i.test(file))return;
    let current=true;
    window.airoom.invoke<Layers>('asset.relief',{file}).then(value=>{if(current)setReady({...value,file});}).catch(()=>{});
    return ()=>{current=false;};
  },[file]);
  useEffect(()=>{
    if(!slot.current||!map)return;
    const depth=new Image();
    const clear=watchRelief(slot.current,depth);
    depth.src=map;
    return clear;
  },[map]);
  return <Portrait member={src?{...member,art:src}:member} className={'prism-portrait'+(src?' relief-ready':'')}>
    <HoloBed variant={variant}/><span className="relief-slot" ref={slot}/>
  </Portrait>;
}

export function shine(e:PointerEvent<HTMLElement>){
    if(e.pointerType==='touch'||window.matchMedia('(prefers-reduced-motion: reduce)').matches)return;
    const prefs=document.documentElement.dataset;
    if(prefs.codexPrismEnabled==='0'||prefs.codexPrismPerfMode||['reduced','off'].includes(prefs.codexPrismMotion??''))return;
    const el=e.currentTarget,box=el.getBoundingClientRect();
    const x=(e.clientX-box.left)/box.width,y=(e.clientY-box.top)/box.height;
    el.style.setProperty('--glint-x',x*100+'%');
    el.style.setProperty('--glint-y',y*100+'%');
    el.style.setProperty('--aim-x',String(x*2-1));
    el.style.setProperty('--aim-y',String(y*2-1));
    el.style.setProperty('--tilt-x',(0.5-y)*13+'deg');
    el.style.setProperty('--tilt-y',(x-0.5)*17+'deg');
  }
export function clear(e:PointerEvent<HTMLElement>){
    for(const prop of ['--glint-x','--glint-y','--tilt-x','--tilt-y','--aim-x','--aim-y'])e.currentTarget.style.removeProperty(prop);
  }
