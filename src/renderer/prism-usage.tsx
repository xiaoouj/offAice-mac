import {useEffect,useMemo,useRef,useState,type CSSProperties} from 'react';
import {createPortal} from 'react-dom';
import {Coins,Database,Hourglass,ScanLine,Settings2} from 'lucide-react';
import {cacheFlag,hit,sumMetrics,UsageMeter,type UsagePage,type Metrics} from '../shared/prism-usage';
import {quotaFresh} from '../shared/quota';
import type {Snapshot} from '../shared/types';
import {Modal} from './modals';
import type {Invoke} from './ui';

const names=['Token','缓存命中','上下文','5 小时额度'];
const icons=[Coins,Database,ScanLine,Hourglass];
const tabs=['总览','当前会话','日周活动','模型用量','请求与缓存','偏好设置'];
const schemes=[['#87c7ff','#7ad4b4','#ccb1ff','#f0bb7c'],['#1b638f','#006644','#7043aa','#97500b']];
const base={density:'auto',colors:schemes,weekly:false,show:true};
function read(){
  try{return {...base,...JSON.parse(localStorage.getItem('r1.meter')||'{}')} as typeof base;}catch{return base;}
}
const short=(x?:number)=>x==null?'—':Intl.NumberFormat('en',{notation:'compact',maximumFractionDigits:1}).format(x);
const num=(x?:number)=>x==null?'未上报':x.toLocaleString('zh-CN');
const percent=(x?:number)=>x==null?'—':Math.round(x*100)+'%';
const context=(x?:Metrics)=>x?.limit&&x.context!=null?x.context/x.limit:undefined;
const day=(d:Date)=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
const clock=(s:string)=>new Date(s).toLocaleString('zh-CN',{hour12:false});
function Heatmap({dates}:{dates:string[]}){
  const freq=new Map<string,number>();
  dates.forEach(date=>freq.set(date,(freq.get(date)??0)+1));
  const now=new Date(),index=(now.getDay()+6)%7;
  const cells=Array.from({length:53*7},(_,i)=>{
    const when=new Date(now.getFullYear(),now.getMonth(),now.getDate()-364-index+i);
    const date=day(when),count=freq.get(date)??0;
    return <i key={date} title={date+' · '+count+' 次'} data-heat={when>now?'future':Math.min(4,Math.ceil(Math.log2(1+count)))}/>;
  });
  return <section className="meter-heat"><h3>近 53 周<span>共 {freq.size} 个活跃日</span></h3><div>{cells}</div><small>每列一周，从周一开始。颜色越深，当天发出的任务越多。</small></section>;
}
export function PrismUsage({snapshot,invoke,current,provider}:{snapshot:Snapshot;invoke:Invoke;current?:string;provider?:string}){
  const [pref,configure]=useState(read),[tab,show]=useState(-1),[filter,search]=useState(''),[kind,select]=useState('全部'),[max,more]=useState(60);
  const [enabled,switchOn]=useState(()=>document.documentElement.dataset.codexPrismEnabled!=='0');
  const [rev,update]=useState(0),meter=useRef(new UsageMeter()),pointer=useRef(0);
  const [now,tick]=useState(Date.now);
  const active=tab>=0||enabled&&pref.show;
  useEffect(()=>{
    const open=()=>show(0),html=document.documentElement;
    const watch=new MutationObserver(()=>switchOn(html.dataset.codexPrismEnabled!=='0'));
    watch.observe(html,{attributes:true,attributeFilter:['data-codex-prism-enabled']});
    window.addEventListener('r1-usage',open);
    const id=setInterval(()=>tick(Date.now()),30000);
    return ()=>{clearInterval(id);watch.disconnect();window.removeEventListener('r1-usage',open);};
  },[]);
  useEffect(()=>{try{localStorage.setItem('r1.meter',JSON.stringify(pref));}catch{}},[pref]);
  const changed=snapshot.runs.map(r=>r.id+r.status+r.completedAt).join('|');
  useEffect(()=>{
    if(!active||!snapshot.backendReady||!snapshot.runs.length)return;
    let stopped=false;
    async function refresh(){
      if(stopped||document.hidden)return;
      const page=await invoke<UsagePage>('r1.usage',{after:pointer.current},undefined,{background:true}).catch(()=>null);
      if(!page||stopped)return;
      for(const s of page.samples)meter.current.record(s);
      pointer.current=page.cursor;
      update(n=>n+1);
    }
    void refresh();
    const timer=snapshot.runs.some(r=>r.status==='running')?setInterval(refresh,4000):undefined;
    document.addEventListener('visibilitychange',refresh);
    return ()=>{stopped=true;clearInterval(timer);document.removeEventListener('visibilitychange',refresh);};
  },[snapshot.backendReady,active,changed,tab,invoke]);
  const rows=useMemo(()=>{
    const prev=new Map<string,Metrics>();
    const sessions=new Map(snapshot.sessions.map(s=>[s.id,s]));
    return snapshot.runs.filter(r=>r.delivery==='sent'||r.delivery==='confirmed').sort((a,b)=>a.createdAt.localeCompare(b.createdAt)).map(r=>{
      const model=r.effectiveConfig?.model||r.requestedConfig?.model||'未报告模型';
      const member=snapshot.members.find(m=>m.id===(sessions.get(r.sessionId)?.memberId||r.provider))?.name||snapshot.providers.find(p=>p.id===r.provider)?.name||r.provider;
      const m=meter.current.runs.get(r.id)??{},key=JSON.stringify([r.sessionId,r.provider,model]);
      const flag=cacheFlag(m,prev.get(key));if(hit(m)!=null)prev.set(key,m);
      return {id:r.id,session:r.sessionId,provider:r.provider,member,model,at:r.createdAt,date:day(new Date(r.createdAt)),flag,m,status:r.status};
    }).reverse();
  },[snapshot.runs,snapshot.sessions,snapshot.members,snapshot.providers,rev]);
  const here=rows.filter(r=>r.session===current);
  const recent=here[0],scope=provider||recent?.provider;
  const focus=current?here:rows,totals=sumMetrics(focus.map(r=>r.m)),last=current?recent:rows[0];
  const windows=Object.values(snapshot.quotas??{}).flatMap(q=>q&&(!scope||scope===q.provider)?q.windows.map(w=>({...w,who:snapshot.providers.find(p=>p.id===q.provider)?.name||q.provider})):[]);
  const quota=windows.find(w=>(pref.weekly?w.label==='每周':w.label==='5 小时')&&quotaFresh(w,now)&&w.usedPercent!=null);
  const labels=[...names];if(pref.weekly)labels[3]='每周额度';
  const values=[short(totals.total),percent(hit(totals)),percent(context(last?.m)),quota?percent(1-quota.usedPercent!/100):'—'];
  const info=[num(totals.total)+' · '+(current?'本话题':'全部记录'),num(totals.cached)+' / '+num(totals.input)+' 输入',last?.m.limit?num(last.m.context)+' / '+num(last.m.limit):'未上报',
    windows.map(w=>w.who+' '+w.label+' · '+(quotaFresh(w,now)&&w.usedPercent!=null?'剩余 '+percent(1-w.usedPercent/100):'未上报或已过期')).join(' ｜ ')||'未上报'];
  function configureColor(mode:number,i:number,color:string){
    const colors=pref.colors.map(set=>[...set]);colors[mode][i]=color;configure({...pref,colors});
  }
  const body=()=>{
    const scoped=tab===1?here:rows;
    const agg=sumMetrics(scoped.map(r=>r.m));
    const table=scoped.filter(r=>!filter||[r.model,r.member,r.date,r.flag,r.id].join(' ').toLowerCase().includes(filter.toLowerCase()))
      .filter(r=>kind==='全部'||kind==='缓存变化'&&r.flag||kind==='失败'&&r.status==='failed'||kind==='未上报'&&r.m.total==null);
    function group(field:'date'|'model'){
      const records=new Map<string,typeof rows>();
      for(const row of rows){const key=row[field];if(!records.has(key))records.set(key,[]);records.get(key)!.push(row);}
      return records;
    }
    const models=group('model'),days=group('date');
    const date=day(new Date(now)),weekAgo=new Date(now);weekAgo.setHours(0,0,0,0);weekAgo.setDate(weekAgo.getDate()-6);
    const dates=rows.map(r=>r.date).filter(d=>d>=day(weekAgo));
    const heat=<Heatmap dates={rows.map(r=>r.date).filter(d=>{const since=new Date(now);since.setDate(since.getDate()-364-(since.getDay()+6)%7);return d>=day(since);})}/>;
    return <div className="meter-content" onScroll={e=>{const s=e.currentTarget;if(s.scrollHeight-s.scrollTop-s.clientHeight<120&&max<table.length)more(n=>n+60);}}>
      {tab<2&&<><div className="meter-stats">{[['已发出',String(scoped.length)],['已上报 Token',short(agg.total)],['缓存命中率',percent(hit(agg))],['已上报用量',scoped.filter(r=>r.m.total!=null).length+' / '+scoped.length]].map(([label,value])=><div key={label}>{label}<strong>{value}</strong></div>)}</div>
        {tab===0&&<>{heat}<h3>订阅额度</h3><p>{info[3]}</p></>}
        {tab===1&&!current&&<p>进入成员工位并选择话题后，这里会显示该话题的用量。</p>}</>}
      {tab===2&&<><div className="meter-stats"><div>今日任务<strong>{days.get(date)?.length??0}</strong></div><div>近 7 天<strong>{dates.length}</strong></div><div>活跃天数<strong>{new Set(dates).size}</strong></div></div>{heat}</>}
      {(tab===3||tab===2)&&<><h3>{tab===3?'按模型统计':'按日期统计'}</h3><table><thead><tr><th>{tab===3?'模型':'日期'}</th><th>任务数</th><th>Token</th><th>缓存命中率</th></tr></thead><tbody>{Array.from(tab===3?models:days,([key,items])=>{
        const sum=sumMetrics(items.map(r=>r.m));return <tr key={key}><td>{key}</td><td>{items.length}</td><td>{num(sum.total)}</td><td>{percent(hit(sum))}</td></tr>;
      })}</tbody></table></>}
      {tab===4&&<><p>比较同一话题、同一模型的相邻已上报样本。命中率下降至少 50 个百分点标为骤降，归零只表示本次未命中。</p>
        <div className="meter-filter"><input type="search" value={filter} placeholder="搜索成员、模型、日期或任务编号" onChange={e=>{search(e.target.value);more(60);}}/>
        <select value={kind} onChange={e=>{select(e.target.value);more(60);}}>{['全部','缓存变化','失败','未上报'].map(k=><option key={k}>{k}</option>)}</select></div></>}
      {[0,1,4].includes(tab)&&<><h3>{tab===0?'最近任务':'任务明细'}</h3><table><thead><tr><th>发出时间</th><th>成员</th><th>模型</th><th>Token</th><th>命中率</th><th>上下文</th><th>缓存变化</th></tr></thead><tbody>
       {table.slice(0,tab===0?5:max).map(r=><tr key={r.id} title={r.id}><td>{clock(r.at)}</td><td>{r.member}</td><td>{r.model}</td><td>{num(r.m.total)}</td><td>{percent(hit(r.m))}</td><td>{percent(context(r.m))}</td><td>{r.flag||'—'}</td></tr>)}
      </tbody></table>{tab!==0&&table.length>max&&<button className="button secondary" onClick={()=>more(n=>n+60)}>查看更多</button>}</>}
      {tab!==5&&!scoped.length&&<p className="meter-empty">还没有已发出的任务。开始工作后，统计会随成员回报更新。</p>}
      {tab===5&&<div className="meter-prefs"><h3>侧栏用量显示</h3>
        <label><input type="checkbox" checked={pref.show} onChange={e=>configure({...pref,show:e.target.checked})}/>显示四项用量</label>
        <label>显示密度<select value={pref.density} onChange={e=>configure({...pref,density:e.target.value})}>{['自动','完整','紧凑','仅图标','极简'].map((k,i)=><option key={k} value={['auto','full','compact','icons','minimal'][i]}>{k}</option>)}</select></label>
        <label><input type="checkbox" checked={pref.weekly} onChange={e=>configure({...pref,weekly:e.target.checked})}/>优先显示每周额度</label>
        {['深色','浅色'].map((s,j)=><div key={s}><h3>{s}配色</h3>{labels.map((t,i)=><label key={t}>{t}<input type="color" value={pref.colors[j][i]} onChange={e=>configureColor(j,i,e.target.value)}/></label>)}</div>)}
        <button className="button secondary" onClick={()=>configure(base)}>恢复默认显示</button></div>}
    </div>;
  };
  return <>{enabled&&pref.show&&<div className="meter-rail" data-density={pref.density}>{icons.map((Icon,i)=>
    <button key={i} type="button" style={{'--night':pref.colors[0][i],'--day':pref.colors[1][i]} as CSSProperties}
      aria-label={labels[i]+' · 打开用量面板'} onClick={()=>show(i===1?4:i===2&&current?1:0)}>
      <Icon size={14}/><span>{values[i]}</span><em>{labels[i]} · {info[i]}</em>
    </button>)}</div>}
    {tab>=0&&createPortal(<Modal title="PRISM 用量" subtitle="每次已发出的 R1 任务计一次。只统计成员实际返回的用量，横线表示缺少数据。" className="meter-modal" onClose={()=>show(-1)}>
      <nav>{tabs.map((label,i)=><button key={label} aria-pressed={i===tab} onClick={()=>{show(i);search('');select('全部');more(60);}}>{i===5&&<Settings2 size={14}/>}{label}</button>)}</nav>
      <section key={tab}>{body()}</section>
    </Modal>,document.body)}
  </>;
}
