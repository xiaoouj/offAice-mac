import {memo,useSyncExternalStore} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {flushSync} from 'react-dom';

type Row={id:string;content:string;user?:boolean;name?:string;image?:string;time?:string;
  label?:string;historical?:boolean;step?:string;session?:string;status?:string;activity?:string};
type Model={id:string;rows:Row[];markdown:(text:string)=>string;live?:{name:string;image:string;status:string;delegated:boolean};text:string};
// Activity HTML is produced by Studio's escaping renderer, never by the model.
const Message=memo(function Message({user,content,name,image,time,step,session,status,markdown,activity,label,historical}:Row & {markdown:Model['markdown']}) {
  if(user)return <div className="msg-row user"><div className="msg-bubble"><div className="msg-text">{content}</div></div></div>;
  if(step)return <button className="wb-summary" data-action="bench-task" data-id={session} data-step={step}>
    <span className="avatar"><img src={image} alt=""/></span><span><strong>{name}</strong><small>{status}</small>
    <span className="wb-excerpt">{content}</span></span><span>›</span></button>;
  if(activity)return <div style={{display:'contents'}} dangerouslySetInnerHTML={{__html:activity}}/>;
  if(historical)return <details className="msg-lead-history">
    <summary><span>{label}</span><time>{time}</time></summary>
    <div className="msg-text md" dangerouslySetInnerHTML={{__html:markdown(content)}}/>
  </details>;
  return <div className="msg-row assistant">
    {name && <div className="msg-meta"><img src={image} alt=""/><strong>{name}</strong>{label && <span className="msg-lead-phase">{label}</span>}<span>{time}</span></div>}
    <div className="msg-text md" dangerouslySetInnerHTML={{__html:markdown(content)}}/>
  </div>;
});

let text='';
const listeners=new Set<()=>void>();
function subscribe(fn:()=>void){ listeners.add(fn);return ()=>{listeners.delete(fn)} }
export function streamText(value:string){
  if(value===text)return;
  text=value;
  flushSync(()=>listeners.forEach(fn=>fn()));
}
function Stream(){
  const value=useSyncExternalStore(subscribe,()=>text);
  return <div id="live-stream-text" className="msg-text">{value}</div>;
}
function Conversation({rows,markdown,live}:Model){
  return <>{rows.map(row=><Message key={row.id} {...row} markdown={markdown}/>)}
    {live && (live.delegated?<div className="run-status"><span className="spinner"/>{live.name} 正在工作台执行任务</div>:
      <div className="msg-row assistant live">
        <div className="msg-meta"><img src={live.image} alt=""/><strong>{live.name}</strong></div>
        <Stream/><div className="run-status"><span className="spinner"/><span>{live.status}</span></div>
      </div>)}</>;
}
let mounted:{id:string;host:HTMLElement;root:Root}|undefined;
export function conversation(slot:HTMLElement|null,model:Model|null){
  if(mounted && (!slot || mounted.id!==model?.id)){
    mounted.root.unmount();
    mounted=undefined;
  }
  if(!slot || !model)return;
  if(!mounted)mounted={id:model.id,host:slot,root:createRoot(slot)};
  else if(slot!==mounted.host)slot.replaceWith(mounted.host);
  text=model.text;
  const {root}=mounted;
  flushSync(()=>root.render(<Conversation {...model}/>));
}
