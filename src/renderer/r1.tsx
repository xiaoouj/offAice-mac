import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, ArrowUpRight, Check, ChevronRight, CircleStop, CornerDownLeft, Inbox, Network, Plus, Radio, Send, Settings2, Users, Waypoints, X } from 'lucide-react';
import type { Snapshot } from '../shared/types';
import { deskInput, modeName, stageName, type BetaExcerpt, type R1Card, type R1Index, type R1Job, type Brief, type R1Mode } from '../shared/r1';
import { Avatar, useTeam } from './members';
import { Modal } from './modals';
import { runnable, type Invoke } from './ui';
import { Markdown } from './Markdown';

type Draft = Partial<Brief> & {goal?:string; mode?:R1Mode; memberId?:string; expanded?:string};
type Controls = {
  index:R1Index; start:(d:Draft)=>void; inspect:(id:string)=>void; desk:(id:string)=>void;
  round:(d?:Draft)=>void; connect:()=>void; openCard:(id:string)=>void; reload:()=>Promise<void>;
};
const Ctx=createContext<Controls|null>(null);
export function useR1(){return useContext(Ctx)!;}
const empty:R1Index={desks:[],cards:[],jobs:[]};
const status={working:'协作中',done:'已完成',failed:'未完成',stopped:'已停止',saved:'已存入',sent:'已发送',sending:'发送中',unknown:'待核对'};
const modes=[
  {key:'direct',icon:Send,detail:'交给一个具体的工位话题'},
  {key:'swarm',icon:Waypoints,detail:'独立作答，可选交叉评审'},
  {key:'lead',icon:Network,detail:'由本次负责人分工并汇总'},
] as const;
const date=(s:string)=>new Date(s).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
export function R1Provider({snapshot,invoke,children,desk,round,connect}:{
  snapshot:Snapshot;invoke:Invoke;children:ReactNode;desk:Controls['desk'];round:Controls['round'];connect:Controls['connect']
}){
  const [index,setIndex]=useState<R1Index>(empty),[draft,setDraft]=useState<Draft>(),[detail,setDetail]=useState<R1Job|R1Card>();
  const counter=useRef(0);
  const reload=useCallback(async()=>{
    const ticket=++counter.current;
    const next=await invoke<R1Index>('r1.list',{},undefined,{background:true});
    if(ticket===counter.current)setIndex(next);
  },[invoke]);
  const stamp=snapshot.rooms?.map(r=>r.roomId+'/' +r.currentThreadId).join('|');
  useEffect(()=>{if(snapshot.backendReady)void reload().catch(()=>{});},[snapshot.backendReady,snapshot.restoreEpoch,stamp,reload]);
  const active=index.jobs.find(j=>j.status==='working')??index.cards.find(c=>c.mention&&c.state==='sending');
  useEffect(()=>{
    if(!active)return;
    const t=window.setInterval(()=>void reload().catch(()=>{}),1200);
    return ()=>window.clearInterval(t);
  },[active?.id,reload]);
  const inspect=async(id:string)=>{try{setDetail(await invoke<R1Job|R1Card>('r1.get',{id}));}catch{}};
  const show=async(id:string)=>{
    try{
      const c=await invoke<R1Card>('r1.get',{id});
      await invoke('r1.open',{memberId:c.memberId,deskId:c.deskId});
      setDetail(undefined);desk(c.memberId);await reload();
    }catch{}
  };
  const start=(d:Draft)=>{setDetail(undefined);setDraft(d);};
  const live=detail&&'steps' in detail&&detail.status==='working'?index.jobs.find(j=>j.id===detail.id):undefined;
  useEffect(()=>{if(live&&live.status!=='working')void inspect(live.id);},[live?.status,live?.id]);
  return <Ctx.Provider value={{index,start,inspect,desk,round,connect,openCard:show,reload}}>
    {children}
    {draft&&<Dispatch {...{snapshot,invoke,draft}} close={()=>setDraft(undefined)} done={async(id,memberId)=>{
      setDraft(undefined);if(memberId)desk(memberId);else void inspect(id);await reload();
    }}/>}
    {detail&&<RecordDialog detail={detail} invoke={invoke} close={()=>setDetail(undefined)}/>}
  </Ctx.Provider>;
}

function Dispatch({snapshot,invoke,draft,close,done}:{snapshot:Snapshot;invoke:Invoke;draft:Draft;close:()=>void;done:(id:string,memberId?:string)=>Promise<void>}){
  const {index,reload,connect}=useR1(),team=useTeam();
  const members=team.members,ready=(id:string)=>runnable(snapshot.providers.find(p=>p.id===team.get(id)?.executor));
  const origin=index.desks.find(d=>d.id===draft.originDeskId);
  const [mode,setMode]=useState<R1Mode>(draft.mode??'direct');
  const [member,setMember]=useState(draft.memberId??origin?.memberId??'');
  const [deskId,setDesk]=useState(origin&&origin.memberId===member?origin.id:'');
  const [cross,setCross]=useState(true);
  const [ids,setIds]=useState<string[]>([]),[lead,setLead]=useState('');
  const [goal,setGoal]=useState(draft.goal??''),[material,setMaterial]=useState(draft.material??'');
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const lock=useRef(false),ticket=useRef(crypto.randomUUID());
  const desks=index.desks.filter(d=>d.memberId===member),dest=desks.find(d=>d.id===deskId);
  const choose=(id:string)=>{setMember(id);setDesk(id===origin?.memberId?origin.id:index.desks.find(d=>d.memberId===id&&d.current)?.id??'');};
  const direct=mode==='direct',disabled=!member||!!deskId&&!dest||(!goal.trim()&&!material.trim());
  const ok=direct?!disabled&&ready(member):ids.length>=2&&ids.length<=8&&ids.every(ready)&&(!index.jobs.some(j=>j.status==='working'))&&(mode==='swarm'||ids.includes(lead));
  const submit=async(action:'save'|'send')=>{
    if(lock.current)return;lock.current=true;setBusy(true);setError('');
    const title=(draft.title||goal.trim()||material.trim()).split('\n')[0].slice(0,80);
    const id=ticket.current;
    try{
      const brief={id,title,source:draft.source||'协作与交接',originDeskId:draft.originDeskId,material,goal};
      if(direct){
        const result=await invoke<R1Card>('r1.deliver',{...brief,action,memberId:member,deskId,newTopic:!deskId},action==='save'?'已存入工位，可随时带入对话。':'已交给工位。');
        await done(result.id,member);
      }else{
        await invoke('r1.launch',{...brief,mode,memberIds:ids,leadId:lead,crossReview:cross});
        await done(id);
      }
    }catch(e){setError((e as Error).message);await reload().catch(()=>{});}
    finally{lock.current=false;setBusy(false);}
  };
  return <Modal title={draft.source?'分发与协作':'安排任务'} subtitle={draft.source?'来自 '+draft.source+' · '+draft.title:'成员和负责人只对这次任务生效。'} className="r1-modal" onClose={()=>{if(!busy)close();}}>
    <div className="modal-body r1-form">
      <div className="r1-modes">{modes.map(m=><button type="button" key={m.key} className={mode===m.key?'chosen':''} aria-pressed={mode===m.key} onClick={()=>setMode(m.key)}><m.icon size={16}/>{modeName[m.key]}</button>)}</div>
      {draft.material&&<details className="r1-paper" open={draft.source?.startsWith('Beta · ')}><summary>随附材料 · {material.length.toLocaleString()} 字符</summary>
        {draft.expanded&&<div className="r1-choices"><button onClick={()=>setMaterial(draft.material??'')}>仅结论</button><button onClick={()=>setMaterial(draft.expanded!)}>结论及评审记录</button></div>}
        <textarea aria-label="交接材料" value={material} rows={6} onChange={e=>setMaterial(e.target.value)}/></details>}
      <label className="field">{direct?'交给对方的任务':'大家要解决什么问题'}<textarea rows={3} maxLength={12000} placeholder={direct?'告诉对方下一步做什么。只存材料时可以留空。':'写明要解决的问题、限制和期望的结果…'} value={goal} onChange={e=>setGoal(e.target.value)}/></label>
      {direct?<><div className="r1-destination">
        <label className="field">接收人<select value={member} onChange={e=>choose(e.target.value)}><option value="">选择成员</option>{members.map(m=><option key={m.id} value={m.id}>{m.name} · {m.product}</option>)}</select></label>
        <label className="field">工位话题<select disabled={!member} value={deskId} onChange={e=>setDesk(e.target.value)}><option value="">新建话题</option>{desks.map(d=><option key={d.id} value={d.id}>{d.id===origin?.id?'原话题 · ':d.current?'当前 · ':''}{d.title} · {d.directory.split('/').at(-1)}</option>)}</select></label>
      </div>
      {origin&&<button className="link-button" onClick={()=>choose(origin.memberId)}><CornerDownLeft size={13}/> 回到原工位 · {team.get(origin.memberId)?.name} / {origin.title}</button>}
      {member&&<div className="r1-hint">{dest?.directory||snapshot.rooms?.find(r=>r.memberId===member&&r.kind==='desk')?.folder||'成员的当前工作目录'}<br/>{dest?'接续该话题，沿用原工作目录和权限。':'将在当前工作目录新建话题。'}只存材料不会调用模型。</div>}</>:<>
        <div className="r1-field-title">参与成员 · {ids.length} / 8</div>
        <div className="r1-choices">{members.map(m=><button key={m.id} aria-pressed={ids.includes(m.id)} disabled={!ready(m.id)} onClick={()=>{
          if(ids.includes(m.id)){setIds(ids.filter(x=>x!==m.id));if(lead===m.id)setLead('');}
          else if(ids.length<8)setIds([...ids,m.id]);
        }}><Avatar member={m} size={23}/>{m.name}{!ready(m.id)?' · 待连接':ids.includes(m.id)&&<Check size={14}/>}</button>)}</div>
        {mode==='lead'&&<label className="field">本次负责人<select value={lead} onChange={e=>setLead(e.target.value)}><option value="">从参与者中指定</option>{ids.map(id=><option key={id} value={id}>{team.get(id)?.name}</option>)}</select></label>}
        {mode==='swarm'&&<label className="cross-option"><input type="checkbox" checked={cross} onChange={e=>setCross(e.target.checked)}/>独立作答后，再进行一轮交叉评审</label>}
        <div className="r1-hint">{mode==='swarm'?cross?'先独立作答，再阅读全部初稿并互评。每位成员各两轮。':'各自作答，成员之间不共享答案。':'负责人拟定分工，其他成员分别处理，最后由负责人汇总。'}仅分析本次文字材料，不在工位执行修改。{ids.length>=2&&'预计 '+(mode==='swarm'?(cross?2:1)*ids.length:ids.length+1)+' 轮模型调用，将使用账号额度。'}</div>
        {index.jobs.some(j=>j.status==='working')&&<span>已有协作正在进行，请结束后再发起。</span>}
      </>}
      {(!direct&&members.filter(m=>ready(m.id)).length<2||direct&&(!members.length||member&&!ready(member)))&&<div className="r1-hint">{direct?'执行任务需要连接对应成员。':'至少需要两位已连接的成员。'}<button className="link-button" onClick={()=>{close();connect();}}>管理连接 →</button></div>}
      {error&&<div role="alert" className="r1-error">{error}</div>}
    </div>
    <div className="modal-footer"><button className="button quiet" disabled={busy} onClick={close}>取消</button>
      {direct&&<button className="button secondary" disabled={busy||disabled} onClick={()=>void submit('save')}><Inbox size={15}/>只存材料</button>}
      <button className="button primary" disabled={!ok||busy||!goal.trim()} onClick={()=>void submit('send')}>{busy?'处理中…':direct?'发送并执行':'开始协作'}<ArrowRight size={15}/></button>
    </div>
  </Modal>;
}

function RecordDialog({detail:d,invoke,close}:{detail:R1Job|R1Card;invoke:Invoke;close:()=>void}){
  const {index,start,openCard,reload}=useR1(),team=useTeam(),job='steps' in d?d:undefined,card='deskId' in d?d:undefined;
  const row=index.jobs.find(j=>j.id===d.id);
  const work=job?.steps.map(s=>'【'+stageName[s.stage]+' · '+s.name+'】\n'+s.output).join('\n\n')??'';
  const result=job?.steps.filter(s=>s.stage===(job.mode==='lead'?'summary':job.crossReview===false?'solo':'cross')).map(s=>s.name+'\n'+s.output).join('\n\n')||work;
  const draft:Draft=job?{source:(job.mode==='swarm'&&job.crossReview===false?'独立作答':modeName[job.mode])+(job.status==='done'?'':' · 部分结果'),title:d.title,originDeskId:job.originDeskId,material:result,expanded:'原任务\n'+d.goal+'\n\n'+work}:{title:d.title,source:d.source,material:d.material,goal:d.goal,originDeskId:d.originDeskId};
  return <Modal title={d.title} subtitle={job?modeName[job.mode]+(job.leadId?' · '+(team.get(job.leadId)?.name??'负责人'):'')+' · '+status[job.status]:d.source} onClose={close} className="r1-modal">
    <div className="modal-body r1-form">
      {d.goal&&<div className="r1-quote">{d.goal}</div>}
      {d.material&&<details open={!!card}><summary>交接材料</summary><div className="r1-quote">{d.material}</div></details>}
      {job?.status==='working'&&<div className="r1-hint" role="status">{row?.current??job.current} · 已完成 {row?.count??0} 轮。可以关闭窗口，稍后回到「协作与交接」查看。</div>}
      {job?.error&&<span className="r1-error">{job.error}</span>}
      {job?.steps.map((s,i)=><details key={i} className="r1-paper" open={i===job.steps.length-1}><summary>{stageName[s.stage]} · {s.name}</summary><Markdown text={s.output}/></details>)}
      {card&&<span className="r1-hint">{team.get(card.memberId)?.name} / {card.deskTitle} · {status[card.state]}</span>}
    </div>
    <div className="modal-footer">
      {job?.status==='working'?<button className="button secondary" onClick={async()=>{await invoke('r1.stop',{id:job.id});await reload();}}><CircleStop size={16}/>停止协作</button>:<>
      {job&&<button className="button secondary" onClick={()=>start({...draft,material:job.material,mode:'lead',goal:job.goal})}>重新指定负责人</button>}
      {(card||work)&&<button className="button primary" onClick={()=>start(draft)}>分发到工位 <ArrowRight size={15}/></button>}
      {card&&<button className="button secondary" onClick={()=>openCard(card.id)}>查看工位</button>}</>}
    </div>
  </Modal>;
}

export function R1Inbox({threadId,invoke,insert}:{threadId:string;invoke:Invoke;insert:(value:string)=>void}){
  const {index,reload,inspect}=useR1();
  const cards=index.cards.filter(c=>c.deskId===threadId&&!c.dismissed&&c.state==='saved');
  const pending=index.cards.filter(c=>c.deskId===threadId&&c.mention&&c.state==='sending');
  if(!cards.length&&!pending.length)return null;
  async function dismiss(id:string){await invoke('r1.dismiss',{id});await reload();}
  return <details className="r1-inbox" open><summary><Inbox size={14}/> 工位收件箱 · {cards.length+pending.length}</summary>
    {pending.map(c=><div key={c.id}><span>{c.title} · 等待回复…</span><button onClick={()=>void invoke('r1.stop',{id:c.id})}>停止</button></div>)}
    {cards.map(c=><div key={c.id}><button title={c.title} onClick={()=>inspect(c.id)}>{c.title}</button>
      <button onClick={async()=>{const full=await invoke<R1Card>('r1.get',{id:c.id});insert(deskInput(full,full.goal));}}>带入输入框</button>
      <button title="收起这条材料，仍可在「协作与交接」中查看" aria-label="收起材料" onClick={()=>void dismiss(c.id)}><X size={13}/></button>
    </div>)}
  </details>;
}

export function R1BoardView({onProject,meeting,invoke}:{invoke:Invoke;onProject:()=>void;meeting:()=>void}){
 const team=useTeam(),{start,round,connect,index,inspect}=useR1();
 const [more,setMore]=useState(false),[filter,setFilter]=useState<'all'|'job'|'card'>('all');
 const rows=[...index.jobs.map(j=>({id:j.id,title:j.title,at:j.updated,kind:'job',subtitle:(j.mode==='swarm'&&j.crossReview===false?'独立作答':modeName[j.mode])+' · '+j.memberIds.length+' 人',label:j.current??status[j.status]})),
   ...index.cards.map(c=>({id:c.id,title:c.title,at:c.created,kind:'card',subtitle:c.source+' → '+(team.get(c.memberId)?.name??'原成员'),label:c.runStatus==='failed'?'执行失败':status[c.state]}))]
   .filter(r=>filter==='all'||r.kind===filter).sort((a,b)=>b.at.localeCompare(a.at));
 return <main className="r1-home">
  <div className="r1-page">
    <header className="r1-top"><h1>协作与交接</h1><span><button onClick={connect}><Settings2 size={15}/> 管理连接</button></span></header>
    <section>
      <div className="r1-mode-grid">{modes.map(m=><button key={m.key} onClick={()=>start({mode:m.key})}><i><m.icon size={19}/></i><span><strong>{modeName[m.key]}</strong><small>{m.detail}</small></span><ArrowUpRight size={16}/></button>)}</div>
    </section>
    <div className="r1-section"><h2>最近记录</h2><div className="r1-filter">{(['all','job','card'] as const).map((f,i)=><button key={f} aria-pressed={filter===f} onClick={()=>{setFilter(f);setMore(false);}}>{['全部','协作','交接'][i]}</button>)}</div></div>
    <section className="r1-log">
      {!rows.length&&<div className="r1-blank"><span><Inbox size={21}/></span><div><strong>暂无{filter==='job'?'协作':filter==='card'?'交接':'工作'}记录</strong><small>从工位或会议消息选择“分发”，就能在这里追踪去向。</small></div></div>}
      {rows.slice(0,more?undefined:5).map(r=><button key={r.id} onClick={()=>inspect(r.id)}>{r.kind==='job'?<Users size={18}/>:<Inbox size={18}/>}<span><strong>{r.title}</strong><small>{r.subtitle}</small></span><span>{r.label}</span><time>{date(r.at)}</time><ChevronRight size={14}/></button>)}
      {rows.length>5&&<button onClick={()=>setMore(!more)}>{more?'收起':'显示全部 '+rows.length+' 条'}</button>}
    </section>
    <div className="r1-tools"><BetaPicker invoke={invoke}/><button onClick={()=>round()}><Radio size={15}/> 发起圆桌评审</button><button onClick={meeting}><Users size={15}/> 进入项目会议</button><button onClick={onProject}><Plus size={15}/> 添加项目</button></div>
  </div>
 </main>;
}

function BetaPicker({invoke}:{invoke:Invoke}){
  const {start}=useR1();
  const [open,setOpen]=useState(false),[rows,setRows]=useState<BetaExcerpt[]>([]);
  const [filter,setFilter]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const ticket=useRef(0);
  function close(){ticket.current++;setOpen(false);setRows([]);setFilter('');}
  async function read(ref?:string){
    const id=++ticket.current;
    setOpen(true);setBusy(true);setError('');
    try{
      const result=await invoke<BetaExcerpt[]>('r1.beta',{filter:ref?'':filter,ref},undefined,{background:true});
      if(ticket.current!==id)return;
      if(!ref){setRows(result);return;}
      if(!result[0]){setError('这条材料已变更或移除，请重新搜索。');return;}
      const {title,source,material}=result[0];
      if(material.length>90000){setError('材料超过 9 万字，请选用较短的摘要。');return;}
      close();start({title,source,material});
    }catch{if(id===ticket.current)setError('无法读取 Beta 资料，请检查旧版数据库是否可用。');}
    finally{if(id===ticket.current)setBusy(false);}
  }
  return <>
    <button onClick={()=>void read()}><Inbox size={15}/>从 Beta 取材料</button>
    {open&&<Modal className="r1-modal" title="从 Beta 取材料" subtitle="只读查看本机最近 60 条匹配内容。选中后可以编辑，保存或发送前不会写入 R1。" onClose={close}>
      <div className="modal-body r1-form">
        <form className="beta-search" onSubmit={e=>{e.preventDefault();void read();}}>
          <input maxLength={120} aria-label="搜索旧版资料" placeholder="搜索话题、圆桌、会议室或正文…" value={filter} onChange={e=>setFilter(e.target.value)}/>
          <button type="submit" disabled={busy} className="button secondary">搜索</button>
        </form>
        {busy?<div role="status">正在读取…</div>:error?<span className="r1-error" role="alert">{error}</span>:rows.length?
        <div className="r1-log">{rows.map(r=><button key={r.ref} onClick={()=>void read(r.ref)}>
          <span><strong>{r.source} · {r.title}</strong><small>{r.material}</small></span><time>{r.at&&date(r.at)}</time><ChevronRight size={14}/>
        </button>)}</div>:<p>未找到可用的 Beta 讨论记录或圆桌结论。</p>}
      </div>
    </Modal>}
  </>;
}
