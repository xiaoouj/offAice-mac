import {useEffect,useRef,useState} from 'react';
import {ArrowUp,ArrowDownLeft,Check,Copy,MessageSquareText,NotebookText,Sparkles,Square,Trash2} from 'lucide-react';
import {Avatar,linkedCards,useTeam} from './members';
import {Markdown} from './Markdown';
import {runnable} from './ui';
import type {VisibleTopic} from './tool-context';
import type {Snapshot} from '../shared/types';

interface Reply {question:string;memberId:string;name:string;text?:string;error?:string;stopped?:boolean;source?:string}
interface Thread {
  turns:Reply[];draft:string;quote?:boolean;member?:string;
  busy?:boolean;id?:string;digest?:Reply;stamp?:string;
}
const empty:Thread={turns:[],draft:''};
function CopyText({text}:{text:string}){
  const [done,setDone]=useState(false);
  return <button className="ft-action" onClick={()=>void navigator.clipboard.writeText(text).then(()=>{setDone(true);setTimeout(()=>setDone(false),1300);}).catch(()=>setDone(false))}>
    {done?<Check/>:<Copy/>}{done?'已复制':'复制'}</button>;
}

export function ToolConversation({topic,scope,snapshot,visible,overview,onSettings}:{
  topic?:VisibleTopic;scope:string;snapshot:Snapshot;visible:boolean;overview:boolean;onSettings:()=>void;
}){
  const team=useTeam(),[threads,setThreads]=useState<Record<string,Thread>>({});
  const key=topic?.key??scope, state=threads[key]??empty;
  const change=(data:Partial<Thread>)=>setThreads(prev=>({...prev,[key]:{...(prev[key]??empty),...data}}));
  const ready=(id:string)=>runnable(snapshot.providers.find(p=>p.id===id));
  const members=linkedCards(team,snapshot);
  const member=members.find(m=>m.id===(state.member??topic?.owner))??members.find(m=>ready(m.executor))??members[0];
  const available=member&&ready(member.executor)&&snapshot.backendReady;
  const messages=topic?.messages.filter(m=>m.text.trim())??[];
  const author=(id:string)=>id==='user'?'我':team.get(id)?.name??'成员';
  const question=messages.findLast(m=>m.author==='user'), answer=messages.findLast(m=>m.author!=='user');
  const stamp=[messages.length,messages.at(-1)?.id,messages.at(-1)?.text.length].join('/');
  const context=[topic?.summary,...messages.slice(-24).map(m=>(m.authorName??author(m.author))+'：'+m.text)].filter(Boolean).join('\n').slice(-32000);
  const list=useRef<HTMLDivElement>(null);
  const scroll=()=>{if(list.current)list.current.scrollTop=list.current.scrollHeight;};
  useEffect(()=>{if(visible&&!overview)scroll();},[visible,overview,state.turns,key]);
  const live=useRef(true);
  useEffect(()=>{live.current=true;return ()=>{live.current=false;};},[]);
  async function submit(digest=false){
    if(!available||state.busy)return;
    const input=digest?'提炼这段会话的目标、已达成的结论、分歧和下一步。保留明确的负责人和时间，未定事项不要推断。用简洁中文列点。':state.draft.trim();
    if(!input||digest&&!context)return;
    const source=(digest||state.quote)&&context?topic?.title:undefined;
    const item:Reply={question:input,memberId:member.id,name:member.name,source};
    const turns=state.turns;
    const history=digest?'':turns.filter(t=>t.memberId===member.id&&t.text).slice(-6).map(t=>'问：'+t.question+'\n答：'+t.text).join('\n').slice(-16000);
    change({busy:true,...digest?{digest:item,stamp}:{turns:[...turns,item],draft:''}});
    let reply:Partial<Reply>={};
    try{
      const {id}=await window.airoom.invoke<{id:string}>('r1.side.ask',{memberId:member.id,question:input,context:source?context:'',history});
      change({id});
      while(live.current){
        const result=await window.airoom.invoke<Partial<Reply>&{pending?:boolean}>('r1.side.result',{id});
        if(!result.pending){reply=result;break;}
        await new Promise(r=>setTimeout(r,650));
      }
    }catch(e){reply={error:(e as Error).message};}
    if(!live.current)return;
    const done={...item,...reply};
    change({id:undefined,busy:false,...digest?{digest:done}:{turns:[...turns,done]}});
  }
  const picker=member?<div className="ft-member">
    <Avatar member={member} size={26}/><select aria-label="旁路成员" value={member.id} disabled={state.busy} onChange={e=>change({member:e.target.value})}>
    {members.map(m=><option key={m.id} value={m.id}>{m.name}{ready(m.executor)?'':' · 未就绪'}</option>)}</select>
    {!available?<button className="ft-action" onClick={onSettings}>检查连接</button>:<small>使用成员额度</small>}
  </div>:<button className="ft-action" onClick={onSettings}>先配置成员</button>;
  const stop=<button className="ft-action" disabled={!state.id} onClick={()=>void window.airoom.invoke('r1.stop',{id:state.id}).catch(()=>{})}><Square/>停止</button>;
  function result(t:Reply){
    if(t.text)return <><Markdown text={t.text}/><div className="ft-row"><CopyText text={t.text}/>
      {topic?.writable&&<button className="ft-action" onClick={()=>topic.append(t.text!)}><ArrowDownLeft/>放入主输入框</button>}</div></>;
    if(t.error||t.stopped)return <p className="ft-hint">{t.error||'提问已停止'}</p>;
    return <div className="ft-row"><span className="ft-hint">正在思考…</span>{stop}</div>;
  }
  if(overview){
    if(!context)return <div className="ft-blank"><NotebookText/><strong>{topic?'当前话题还没有内容':'尚未打开会话'}</strong><p>进入工位、茶歇室、会议室或圆桌后，这里会跟随当前话题更新。</p></div>;
    const blocks=[{label:'已有摘要',value:topic?.summary},{label:'最近提问',value:question?.text},
      {label:'最近回复 · '+(answer?.authorName??author(answer?.author??'')),value:answer?.text}].filter(b=>b.value);
    return <div className="ft-scroll ft-summary" key={key}>
      <h3>{topic?.title}</h3><p className="ft-hint">{topic?.active?'进行中':'本地概览'} · {topic?.more?'已加载 ':''}{messages.length} 条消息 · {new Set(messages.map(m=>m.author)).size} 位参与者</p>
      {blocks.map(b=><section key={b.label}><small>{b.label}</small><p>{b.value!.length>420?b.value!.slice(0,420)+'…':b.value}</p></section>)}
      <div className="ft-row"><CopyText text={[topic?.title,...blocks.map(b=>b.label+'\n'+b.value)].join('\n\n')}/></div>
      <div className="ft-divider"/>{picker}
      <button className="ft-primary" disabled={!available||state.busy} onClick={()=>void submit(true)}><Sparkles/>生成会话概要</button>
      <p className="ft-hint">发送已有摘要和最近 24 条文字，最多 3.2 万字符。不会改写主会话。</p>
      {state.digest&&<section><small>{state.digest.name} · {stamp===state.stamp?'会话概要':'概要生成后会话已有变化'}</small>{result(state.digest)}</section>}
    </div>;
  }
  return <>
    {picker}
    <div className="ft-scroll ft-talk" ref={list}>
      {!state.turns.length?<div className="ft-blank"><MessageSquareText/><strong>单独问问{member?' '+member.name:''}</strong>
        <p>不打断主会话。可以先在这里确认细节，再把答案带回去。</p></div>:
        state.turns.map((t,i)=><article key={i}><div className="ft-ask">{t.question}{t.source&&<small>引用 · {t.source}</small>}</div>
          <div className="ft-row"><Avatar id={t.memberId} size={24}/><strong>{t.name}</strong></div>{result(t)}
          {(t.error||t.stopped)&&<button className="ft-action" onClick={()=>change({draft:t.question})}>重新编辑</button>}</article>)}
    </div>
    <div className="ft-compose">
      <div className="ft-row"><label title="发送已有摘要和最近 24 条文字，最多 3.2 万字符。同一成员会收到最近 6 轮旁路问答。">
        <input type="checkbox" checked={!!state.quote&&!!context} disabled={!context} onChange={e=>change({quote:e.target.checked})}/>引用当前会话</label>
        {state.turns.length>0&&<button className="ft-icon" aria-label="清空旁路问答" title="清空旁路面板中的问答" disabled={state.busy} onClick={()=>change({turns:[],quote:false})}><Trash2/></button>}</div>
      <textarea aria-label="旁路问题" maxLength={12000} placeholder="单独提问…" rows={3} value={state.draft} onChange={e=>change({draft:e.target.value})}
        onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();void submit();}}}/>
      <div className="ft-row"><small>仅在本次窗口中保留问答</small>
        {state.busy?stop:<button className="ft-send" aria-label="发送旁路问题" disabled={!available||!state.draft.trim()} onClick={()=>void submit()}><ArrowUp/></button>}</div>
    </div>
  </>;
}
