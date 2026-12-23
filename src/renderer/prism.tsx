import {apiToolName} from '../shared/api-connection';
import {useRef, useState, type CSSProperties} from 'react';
import {ArrowRight, FlipHorizontal2, Globe2, IdCard, Laptop, MoonStar, Send, Sun, Users} from 'lucide-react';
import type {Project, Snapshot} from '../shared/types';
import {Avatar, linkedCards, MOOD_TEXT, useTeam, type Mood, type TeamMember} from './members';
import {greeting, providerSummary} from './ui';
import {HoloGlass} from './holo-card';
import {useR1} from './r1';
import {ReliefPortrait,shine,clear} from './relief-portrait';
import {PackEntry} from './pack-game';

export function PrismMark(){
  return <svg width="40" height="40" viewBox="0 0 40 40" aria-hidden="true">
    <defs><linearGradient id="prism-mark" x1="0" x2="1" y1="0" y2="1">
      <stop stopColor="#fff3bf"/><stop offset=".35" stopColor="#fdbdad"/><stop offset=".68" stopColor="#baacff"/><stop offset="1" stopColor="#77e5f1"/>
    </linearGradient></defs>
    <path d="M19.4 3 37 31 20 37 3 31Z" fill="url(#prism-mark)" stroke="#ffffff80" strokeLinejoin="round"/>
    <path d="m19.4 3 .6 34L3 31Z" fill="#fff" fillOpacity=".34"/>
    <path d="M3 31 20 21 37 31 20 37Z" fill="#532e72" fillOpacity=".4"/>
    <path d="M3 31 20 21 37 31M20 21V4" stroke="#fff" strokeOpacity=".75" fill="none"/>
  </svg>;
}

interface Props {
  project?: Project; snapshot: Snapshot; moods: Record<string,Mood>;
  manage: (id?:string)=>void; onInvite:()=>void; onCard:(id:string,anchor:Element)=>void;
}
export function Welcome({project,snapshot,moods,manage,onInvite,onCard}: Props) {
  const team=useTeam();
  const visible=linkedCards(team,snapshot);
  const columns=[5,6,9].includes(visible.length)?3:Math.min(4,visible.length)||1;
  const hour=new Date().getHours(),DayIcon=hour<6||hour>=18?MoonStar:Sun;
  const ready=snapshot.backendReady;
  return <main className={'studio-welcome'+(visible.length?'':' no-roster')}>
    <PackEntry ready={ready}/>
    <div className="welcome-hero">
      <span className="welcome-eyebrow"><DayIcon size={14}/>{greeting()}<i/>{project?.name||'AIROOM'}</span>
      <h1>{visible.length?'今天想请谁来帮忙？':ready?'组建你的团队':'正在打开工作台'}</h1>
      <p className="welcome-description">{!ready?'正在连接本机工作台…':!visible.length?team.cards.length?'在管理人物卡中显示已隐藏的成员，或重新关联执行端。':'添加一位成员并关联 AI 程序，人物卡就会出现在这里。':visible.length===1?'点人物卡进入工位，也可以继续添加成员。':
        '点一位成员进入工位，或邀请大家一起讨论。'}</p>
      <div className="welcome-buttons">
        {visible.length>1&&<button className="button secondary" disabled={!ready} onClick={onInvite}><Users size={16}/>请大家一起来</button>}
        <button className="button secondary" disabled={!ready} onClick={()=>manage(team.cards.length?undefined:'new')}><IdCard size={16}/>{team.cards.length?'管理人物卡':'添加第一位成员'}</button>
      </div>
    </div>
    <div className="prism-deck" role="list" aria-label="团队人物卡" style={{'--columns':columns} as CSSProperties}>
      {visible.map((m,i)=><PrismCard key={m.id} member={m} mood={moods[m.id]} number={i+1} {...{snapshot,onCard}}/>)}
    </div>
    <div className="r1-habitat"><div data-r1-stage="home"/></div>
    <div className="welcome-footer"><span><Globe2 size={13}/>{snapshot.settings.networkMode==='tun'?'网络沿用当前 TUN 环境':'网络使用已配置的代理'} · 所有记录保存在本机</span></div>
  </main>;
}

function PrismCard({member:m,mood,number,snapshot,onCard}: Pick<Props,'snapshot'|'onCard'> & {
  member:TeamMember; mood?:Mood; number:number;
}){
  const [back,setBack]=useState(false);
  const flipButton=useRef<HTMLButtonElement>(null);
  const {desk,index,start}=useR1();
  const info=snapshot.providers.find(p=>p.id===m.executor);
  const api=snapshot.executors?.find(e=>e.id===m.executor)?.api;
  const viaApi=api||(m.executor==='claude'&&snapshot.settings.claudeAuthMode==='api');
  const tool=<span className="desk-tool">{api?apiToolName(api):m.product}{viaApi&&<b>API</b>}</span>;
  const status=mood&&['working','waiting','resting'].includes(mood)?MOOD_TEXT[mood]:providerSummary(info);
  const topic=index.desks.find(d=>d.current&&d.memberId===m.id);
  const news=index.cards.filter(c=>!c.dismissed&&c.state==='saved'&&c.memberId===m.id).length;
  const enter=()=>desk(m.id);
  return <article role="listitem" className={'prism-card member-'+m.id+(back?' flipped':'')} data-foil={(number-1)%4} onPointerMove={shine}
    onPointerLeave={clear} onPointerCancel={clear} onKeyDown={e=>{if(e.key==='Escape'&&back){setBack(false);flipButton.current?.focus();}}}>
    <div className="prism-tilt">
      <div className="prism-turn">
        <button type="button" className="prism-side prism-front" aria-label={'进入 '+m.name+' 的工位'} aria-hidden={back} disabled={back} onClick={enter}>
          <ReliefPortrait key={m.art} member={m} variant={(number-1)%4}/>
          <span className="prism-veil"/>
          <HoloGlass/>
          <span className="prism-number" aria-hidden="true">Nº {String(number).padStart(2,'0')}</span>
          <span className="prism-caption">
            <strong>{m.name}</strong><small>{tool}</small>
            <span className={'prism-status '+(mood??'away')}>{news?news+' 份材料待查看':status}</span>
            <span className="prism-motto">{m.motto?'「'+m.motto+'」':topic?.title||'进入工位'}</span>
          </span>
        </button>
        <div className="prism-side prism-back" aria-hidden={!back} inert={!back}>
          <Avatar member={m} size={64}/>
          <strong>{m.name}</strong><small>{tool} · {status}</small>
          <p>{topic?'当前话题 · '+topic.title:'还没有进行中的话题'}</p>
            <button onClick={enter}><Laptop size={15}/>进入工位</button>
            <button onClick={()=>start({memberId:m.id,originDeskId:topic?.id})}><Send size={14}/>交办任务</button>
            <button onClick={e=>onCard(m.id,e.currentTarget)}><IdCard size={15}/>人物资料<ArrowRight size={12}/></button>
        </div>
      </div>
      <button type="button" className="prism-flip" ref={flipButton} aria-pressed={back} aria-label={'翻转 '+m.name+' 的人物卡'} title={back?'返回正面':'翻转人物卡'} onClick={()=>setBack(!back)}><FlipHorizontal2 size={16}/></button>
    </div>
  </article>;
}
