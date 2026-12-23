import {useEffect,useLayoutEffect,useRef,useState,type CSSProperties} from 'react';
import {createPortal} from 'react-dom';
import {Check,ChevronDown,Lightbulb,LoaderCircle,RefreshCw,SlidersHorizontal} from 'lucide-react';
import type {MemberProfile,ModelOption,Session,Snapshot} from '../shared/types';
import {requestedConfig} from '../shared/executor-config';
import {useProviderConfiguration} from './provider-configuration';
import type {Invoke} from './ui';
import {isBusy} from './interactions';

type Selection=Pick<Session,'model'|'effort'|'useModelEffort'>;
const names:Record<string,string>={on:'开启',off:'关闭',none:'关闭',minimal:'极低',low:'低',medium:'中',high:'高',xhigh:'很高',max:'最高',ultra:'超高',persistent:'持续'};
const nameOf=(v:string)=>names[v]||v;
const match=(list:ModelOption[],id?:string)=>id?list.find(m=>m.id===id||m.aliases?.includes(id)):list.find(m=>m.isDefault)??list[0];
const empty:Selection={};

// A continuous pointer preview snaps to an actual executor level on release.
// Keep the native range for keyboard control and accessibility.
function Strength({items,value,select,disabled}:{items:string[];value:string;select:(v:string)=>void;disabled:boolean}){
  const [draft,preview]=useState<number>(),pointer=useRef<number|undefined>(undefined);
  const max=items.length-1,index=items.indexOf(value);
  const amount=draft??Math.max(0,index)/max;
  const position=draft===undefined?index:Math.round(amount*max);
  const hue=203+73*amount;
  function read(e:React.PointerEvent<HTMLInputElement>){
    const r=e.currentTarget.getBoundingClientRect();
    return Math.min(1,Math.max(0,(e.clientX-r.left-16)/(r.width-32)));
  }
  function release(){pointer.current=undefined;preview(undefined);}
  function commit(next:number){
    release();
    if(!disabled&&index!==next&&items[next])select(items[next]);
  }
  const style={'--fraction':amount,'--stops':items.length,'--hue':hue} as CSSProperties;
  return <div className="strength-scale" style={style} data-dragging={draft!==undefined}>
    <div className="depth-rail">
      <div className="depth-line">
        {items.map((item,i)=><i key={item} style={{left:100*i/max+'%'}}/>)}
      </div>
      <div className="depth-water" aria-hidden="true">
        <div className="depth-wind">{[0,1,2,3,4,5].map(n=><i key={n}/>)}</div>
        <span className="depth-stars"/><span className="depth-stars far"/>
      </div>
      <div className="depth-line"><span className="depth-knob"/></div>
      <input type="range" disabled={disabled} aria-label="推理强度" min={0} max={max} step={1}
        value={Math.max(0,position)} aria-valuetext={position<0?'跟随默认':nameOf(items[position])}
        onPointerDown={e=>{
          if(e.button!==0||!e.isPrimary||disabled)return;
          e.preventDefault();e.currentTarget.focus({preventScroll:true});
          e.currentTarget.setPointerCapture(e.pointerId);pointer.current=e.pointerId;preview(read(e));
        }}
        onPointerMove={e=>{if(pointer.current===e.pointerId)preview(read(e));}}
        onPointerUp={e=>{if(pointer.current===e.pointerId)commit(Math.round(read(e)*max));}}
        onPointerCancel={release} onLostPointerCapture={release}
        onChange={e=>{if(pointer.current===undefined)commit(+e.currentTarget.value);}}/>
    </div>
    <div className="strength-stops">{items.map((v,i)=><button type="button" key={v} title={v} aria-pressed={i===position}
      disabled={disabled} onClick={()=>commit(i)}>{nameOf(v)}</button>)}</div>
  </div>;
}

export function DeskChoices({member,session,folder,folderKey,prepared=empty,snapshot,invoke,onSettings,locked}:{
  member:MemberProfile;session?:Session;folder?:string;folderKey?:string;prepared?:Selection;snapshot:Snapshot;invoke:Invoke;onSettings:()=>void;locked:boolean;
}){
  const [open,panel]=useState(false),[pending,wait]=useState(false),[error,fail]=useState(''),[typed,type]=useState('');
  const holder=useRef<HTMLDivElement>(null),dialog=useRef<HTMLDivElement>(null),trigger=useRef<HTMLButtonElement|null>(null);
  const provider=session?.provider??member.executor;
  const info=snapshot.providers.find(p=>p.id===provider);
  const project=snapshot.projects.find(p=>session?p.id===session.projectId:p.directory===folder&&!p.kind);
  const base=requestedConfig(project??{},member,snapshot.settings,undefined,snapshot.executors?.find(e=>e.id===provider));
  const choice=session??prepared,model=choice.model||base.model;
  const config=useProviderConfiguration(provider,info,model,invoke);
  const {options,active,efforts,checking}=config;
  const current=match(options,model);
  const family=current?.presetFor?match(options,current.presetFor):undefined;
  const display=family?.label||current?.label||model||info?.model||'选择模型';
  // Inheriting a level from a different model may cause the CLI to reject a turn.
  const incompatible=(id?:string,option?:ModelOption)=>!!(id&&base.effort&&!option?.efforts.includes(base.effort));
  const inherited=choice.useModelEffort?undefined:base.effort;
  const fallback=incompatible(choice.model,current)?current?.defaultEffort:base.effort||current?.defaultEffort;
  const selected=choice.effort||inherited||current?.defaultEffort;
  const strength=selected?nameOf(selected):checking?'读取中':active?.effortSource==='unsupported'||info?.configuration?.effort==='unsupported'?'自动':'默认';
  const blocked=locked||!!member.unlinked||!!snapshot.removedProviders?.includes(provider)||
    (provider.startsWith('acp-')&&!snapshot.executors?.some(e=>e.id===provider))||!snapshot.backendReady||!!session?.restoredHistoryOnly||!!session&&isBusy(snapshot,session.id);
  const disabled=blocked||pending;
  const before=!session;
  const scope=before?'仅用于这个文件夹的下一个话题':'仅对当前话题生效';
  function close(){panel(false);fail('');}
  useEffect(()=>{if(blocked)close();},[blocked]);
  useLayoutEffect(()=>{
    if(!open)return;
    const root=dialog.current!,anchor=holder.current!;
    function place(){
      const r=anchor.getBoundingClientRect();
      root.style.left=Math.max(10,Math.min(innerWidth-root.offsetWidth-10,r.right-root.offsetWidth))+'px';
      root.style.bottom=(innerHeight-r.top+10)+'px';
      root.style.maxHeight=Math.max(90,r.top-54)+'px';
    }
    place();
    const ro=new ResizeObserver(place);ro.observe(anchor);ro.observe(root);
    const outside=(e:Event)=>{if(!anchor.contains(e.target as Node)&&!root.contains(e.target as Node))close();};
    const key=(e:KeyboardEvent)=>{
      if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close();trigger.current?.focus();}
      if(!root.contains(e.target as Node)||!['ArrowUp','ArrowDown'].includes(e.key)||!(e.target instanceof HTMLButtonElement))return;
      const keys=[...root.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
      e.preventDefault();keys[(keys.indexOf(e.target)+(e.key==='ArrowUp'?keys.length-1:1))%keys.length]?.focus();
    };
    document.addEventListener('pointerdown',outside,true);document.addEventListener('focusin',outside);
    window.addEventListener('resize',place);window.addEventListener('keydown',key,true);
    const slider=root.querySelector<HTMLInputElement>('.strength-scale input:enabled');
    const focus=slider?.getClientRects().length?slider:root.querySelector<HTMLElement>('.desk-line[aria-pressed=true]:not(:disabled),.desk-manual input')??root;
    focus.focus({preventScroll:true});
    root.querySelector<HTMLElement>('.model-list [aria-pressed=true]')?.scrollIntoView({block:'nearest'});
    return ()=>{ro.disconnect();document.removeEventListener('pointerdown',outside,true);document.removeEventListener('focusin',outside);window.removeEventListener('resize',place);window.removeEventListener('keydown',key,true);};
  },[open]);
  const toggle=(button:HTMLButtonElement)=>{
    trigger.current=button;type('');fail('');panel(!open);
  };
  async function save(next:Selection){
    if(disabled)return;
    const config={model:next.model??null,effort:next.effort??null};
    const useModelEffort=next.useModelEffort===true;
    const sliderFocused=document.activeElement?.matches('.depth-rail input');
    wait(true);fail('');
    try{
      if(session)await invoke('session.update',{sessionId:session.id,...config,useModelEffort});
      else await invoke('desk.prepare',{memberId:member.id,provider,folderKey,config,useModelEffort});
      type('');
    }catch(err){fail((err as Error).message);}
    finally{
      wait(false);
      if(sliderFocused)requestAnimationFrame(()=>{
        if(document.activeElement===document.body)dialog.current?.querySelector<HTMLInputElement>('.depth-rail input:enabled')?.focus({preventScroll:true});
      });
    }
  }
  function pickModel(id?:string){
    const next=match(options,id||base.model);
    if(id&&next?.presetFor){
      void save({model:next.presetFor,effort:next.defaultEffort});
      return;
    }
    const effort=choice.effort&&next?.efforts.includes(choice.effort)?choice.effort:undefined;
    void save({model:id,effort,useModelEffort:!effort&&incompatible(id,next)});
  }
  function pickEffort(effort?:string){
    // Set the independent model and effort fields together, so a "High" preset
    // cannot override an explicit selection of "Low" on the next turn.
    const target=effort&&family?family.id:choice.model;
    void save({model:target,effort,useModelEffort:!effort&&incompatible(target,current)});
  }
  const note=blocked?'请等待当前操作结束':scope;
  return <div className="desk-choices" ref={holder}>
    <button type="button" aria-label="选择模型和推理强度" title={display+' · '+strength+' · '+note} onClick={e=>toggle(e.currentTarget)}
      aria-haspopup="dialog" aria-expanded={open} disabled={disabled}>
      {pending?<LoaderCircle className="spin" size={14}/>:<Lightbulb size={14}/>}
      <span>{display}</span><small>{strength}</small><ChevronDown size={12}/>
    </button>
    {open&&createPortal(<div className="desk-pop" ref={dialog} tabIndex={-1} role="dialog" aria-label="模型和推理强度">
      <header><strong>模型</strong>
        {choice.model&&<button className="depth-reset" type="button" disabled={disabled} onClick={()=>pickModel()}>跟随默认</button>}
        <button type="button" aria-label="刷新选项" title="从执行端重新读取选项" disabled={pending||checking} onClick={()=>void config.refresh()}><RefreshCw size={13} className={checking?'spin':''}/></button>
      </header>
      <div className="desk-list model-list">{options.filter(o=>o.id).map(o=>
        <button type="button" className="desk-line" key={o.id} title={o.description||o.id} aria-pressed={o===current}
          disabled={disabled||!config.modelConfigurable} onClick={()=>pickModel(o.id)}>
          <span>{o.label||o.id}</span>{o===current?<Check size={14}/>:o.isDefault&&<small>默认</small>}</button>)}</div>
      {!options.length&&config.modelConfigurable&&<form className="desk-manual" onSubmit={e=>{e.preventDefault();if(typed.trim())pickModel(typed.trim());}}>
        <input value={typed} maxLength={120} placeholder={model||'输入模型 ID'} aria-label="模型 ID" onChange={e=>type(e.target.value)}/>
        <button type="submit" disabled={!typed.trim()||disabled}>应用</button></form>}
      {!config.modelConfigurable&&<p>这个连接由执行端指定模型。</p>}
      <div className="depth-heading"><strong>推理强度</strong>
        {choice.effort&&<button type="button" className="depth-reset" title={'跟随默认 · '+(fallback?nameOf(fallback):'模型默认')} disabled={disabled} onClick={()=>pickEffort()}>恢复默认强度</button>}
      </div>
      {efforts.length>1&&<Strength key={JSON.stringify([model,efforts])} items={efforts} value={selected??''} select={pickEffort} disabled={disabled||checking}/>}
      <div className={'desk-list effort-list '+(efforts.length>1?'with-slider':'')}>{efforts.map(v=>
        <button className="desk-line" key={v} type="button" disabled={disabled||checking} aria-pressed={v===selected} onClick={()=>pickEffort(v)}>
          <span>{nameOf(v)} <small>{v}</small></span>{v===selected&&<Check size={14}/>}</button>)}</div>
      {!efforts.length&&<p>{active?.effortSource==='unsupported'?'这个模型不支持手动调整推理强度，使用模型默认设置。':config.hint}</p>}
      {!!efforts.length&&!!selected&&!efforts.includes(selected)&&<p>当前值「{selected}」不在新模型的档位中，请重新选择。</p>}
      {(error||config.error)&&<p role="alert">{error||config.error}</p>}
      <footer><small title={member.name+' · '+scope}>{pending?'保存中…':checking?'正在读取…':before?'用于本文件夹的下个话题':'用于当前话题'}</small>
        <button type="button" aria-label="成员默认设置" title="成员默认设置" disabled={pending} onClick={()=>{close();onSettings();}}><SlidersHorizontal size={14}/></button></footer>
    </div>,document.body)}
  </div>;
}
