import {useEffect,useMemo,useState} from 'react';
import {PixelToggle} from './pixel-toggle/PixelToggle';
import type {ThemeChoice} from './settings';

function reduceMotion(){
  const prefs=document.documentElement.dataset;
  return matchMedia('(prefers-reduced-motion: reduce)').matches||
    ['off','reduced'].includes(prefs.codexPrismMotion??'')||!!prefs.codexPrismPerfMode;
}
export function TitlebarTheme({theme,onTheme}:{theme:ThemeChoice;onTheme:(v:ThemeChoice)=>void}){
  const [darkSystem,dark]=useState(()=>matchMedia('(prefers-color-scheme:dark)').matches);
  const [reduced,reduce]=useState(reduceMotion);
  useEffect(()=>{
    const mode=matchMedia('(prefers-color-scheme:dark)'),motion=matchMedia('(prefers-reduced-motion: reduce)');
    const sync=()=>{dark(mode.matches);reduce(reduceMotion());};
    const observer=new MutationObserver(sync);
    observer.observe(document.documentElement,{attributes:true,attributeFilter:['data-codex-prism-motion','data-codex-prism-perf-mode']});
    mode.addEventListener('change',sync);motion.addEventListener('change',sync);sync();
    return ()=>{observer.disconnect();mode.removeEventListener('change',sync);motion.removeEventListener('change',sync);};
  },[]);
  const day=theme==='system'?!darkSystem:theme==='light';
  const options=useMemo(()=>({checked:day,reducedMotion:reduced,sound:false,
    onCheckedChange:(checked:boolean)=>onTheme(checked?'light':'dark')}),[day,reduced,onTheme]);
  return <div className="titlebar-theme" title={day?'切换到黑夜模式':'切换到白天模式'}><PixelToggle options={options}/></div>;
}
