import {useEffect,useState} from 'react';
import {X} from 'lucide-react';
import type {RoomMessage,Snapshot} from '../shared/types';
import {Avatar,linkedCards,useTeam,type TeamMember} from './members';
import {useR1} from './r1';
import type {Invoke} from './ui';

type Intent='consult'|'relay'|'review';
const labels={consult:'咨询',relay:'传话',review:'监督复核'};
export function useDeskMention(owner:string|undefined,topic:string,snapshot:Snapshot,draft:string,messages:RoomMessage[],attached:boolean,invoke:Invoke,setDraft:(v:string)=>void){
  const team=useTeam(),r1=useR1();
  const [selection,select]=useState<{topic:string;member:TeamMember;intent:Intent;quote:string;include:boolean;id:string}>();
  const pool=owner?linkedCards(team,snapshot).filter(m=>m.id!==owner):[];
  const picked=selection?.topic===topic&&owner&&draft.includes('@'+selection.member.name)?selection:undefined;
  useEffect(()=>{if(selection&&!picked)select(undefined);},[selection,picked]);
  const choose=(member:TeamMember)=>{
    const quote=messages.filter(m=>m.author===owner&&m.status==='done'&&m.text.trim()).at(-1)?.text.slice(-12000)??'';
    select({topic,member,intent:'consult',quote,include:false,id:crypto.randomUUID()});
  };
  if(!picked)return {pool,choose};
  const {member,intent,quote,include}=picked;
  const relay=intent==='relay';
  const dest=r1.index.desks.find(d=>d.current&&d.memberId===member.id);
  const body=draft.replace('@'+member.name,'').trim();
  const ready=snapshot.providers.some(p=>p.id===member.executor&&p.available);
  const blocked=attached?'请先移除附件，跨工位只传文字':!pool.some(m=>m.id===member.id&&m.executor===member.executor)?'成员已变化，请重新点名':
    !relay&&!ready?'成员未连接，可改为传话':!body?'请输入要发送的内容':body.length>12000?'内容超过 12000 字，请精简':undefined;
  const source=team.get(owner!)?.name??'工位';
  const submit=async()=>{
    if(blocked)return;
    if(relay){
      await invoke('r1.deliver',{id:picked.id,memberId:member.id,action:'save',deskId:dest?.id,newTopic:!dest,
        title:source+' 的传话 · '+body.slice(0,26),source,originDeskId:topic,material:body+(include?'\n\n引用：'+quote:'')},'已送到 '+member.name+' 的工位收件箱');
    }else{
      await invoke('r1.side.ask',{memberId:member.id,owner,originDeskId:topic,intent,question:body,context:include?quote:''});
    }
    select(undefined);void r1.reload().catch(()=>{});
  };
  const panel=<div className="desk-address">
    <div><Avatar member={member} size={22}/><strong>{member.name}</strong>
      <div className="segmented" role="group" aria-label="点名用途">
        {(['consult','relay','review'] as const).map(k=><button type="button" key={k} className={intent===k?'selected':''} aria-pressed={intent===k} onClick={()=>select({...picked,intent:k,include:k==='review'&&!!quote})}>{labels[k]}</button>)}
      </div>
      {quote&&<label><input type="checkbox" checked={include} onChange={e=>select({...picked,include:e.target.checked})}/>附上最近回复</label>}
      <button type="button" className="icon-button" style={{marginLeft:'auto'}} aria-label="取消点名" onClick={()=>{setDraft(body);select(undefined);}}><X size={15}/></button>
    </div>
    <small role="status">{blocked&&(body||attached)?blocked:relay?'仅存入'+(dest?'「'+dest.title+'」':'新话题')+'，不调用模型':(intent==='review'?'单次核查遗漏、风险和验收依据':'独立征求意见')+' · 仅发送本条'+(include?'和引用':'')+'，回复回到此话题，可能计费'}</small>
    {include&&<details><summary>查看引用的文字（{quote.length} 字）</summary><pre>{quote}</pre></details>}
  </div>;
  return {pool,choose,submit,panel,blocked,relay,label:labels[intent]+' · '+member.name};
}
