import { createContext, useContext, useState } from 'react';

type Person = { id: string; name: string; avatar: string };
type State = { status: string; label: string };
type Task = State & { id: string; step: string; title: string; hint: string; station: string; duty: string; active: boolean };
type Member = { key: string; expanded: boolean; person: Person; tasks: Task[] };
type Folder = { ws: string; name: string };
type Project = Folder & { path: string; foldKey: string; expanded: boolean; members: Member[] };
type Link = { id: string; icon: string; label: string };
type WorkNode = State & { person:Person; id:string; step:string; job:string; station:string; model:string; complete:boolean };
type Session = State & { nodes?:WorkNode[]; progress?:number|null; bucket:'working'|'needs'|'settled'; id: string; title: string; people: Person[]; subtitle: string };
export type SidebarData = { projects: Project[]; view: string; searching: boolean; rooms: Link[] };
export type OverviewData = { projects: (Folder & { sessions: Session[] })[]; roster: Person[] };

// Only the bundled SVG path table is trusted markup. All user strings render as text.
export const Icons = createContext<Record<string,string>>({});
function Icon({name}: {name:string}) {
  const paths = useContext(Icons);
  return <svg className="icon" aria-hidden="true" viewBox="0 0 24 24" dangerouslySetInnerHTML={{__html:paths[name] || ''}}/>;
}
function Avatar({person}: {person:Person}) {
  return <span className="avatar" aria-hidden="true"><img src={person.avatar} alt={person.name}/></span>;
}
function Dot({item}: {item:State}) {
  return <i className="wb-dot" data-state={item.status} title={item.label}/>;
}
function TaskRow({task,person}: {task:Task;person?:Person}) {
  return <div className={'wb-tree-row' + (task.active ? ' on' : '')} data-session-ctx={task.id}>
    <button data-action="bench-task" data-id={task.id} data-step={task.step} title={task.hint} aria-current={task.active || undefined}>
      {person && <Avatar person={person}/>}
      <span className="wb-tree-text"><strong>{person?.name ?? task.title}</strong><small>{task.station} · {task.duty}</small></span>
      <Dot item={task}/>
    </button>
    <button className="wb-more" data-action="open-session-menu" data-id={task.id} aria-label="会话选项"><Icon name="more"/></button>
  </div>;
}
function MemberRow({member}: {member:Member}) {
  const {person,tasks,expanded}=member;
  if (tasks.length === 1) return <TaskRow person={person} task={tasks[0]}/>;
  const active=tasks.find(t=>t.active);
  const current=active || tasks.find(t=>t.status==='running') || tasks.find(t=>!['done','cancelled'].includes(t.status)) || tasks[0];
  const stations=[...new Set(tasks.map(t=>t.station))];
  const caption=stations.length>1 ? stations.join(' / ') : current.station+' · '+current.duty;
  return <>
    <div className={'wb-tree-row wb-person' + (active && !expanded ? ' on' : '')}>
      <button data-action="toggle-member" data-id={member.key} aria-expanded={expanded} title={caption}>
        <Avatar person={person}/>
        <span className="wb-tree-text"><strong>{person.name} <em>{tasks.length}</em></strong><small>{caption}</small></span>
        <Dot item={current}/><Icon name={expanded?'chevron':'chevron-right'}/>
      </button>
    </div>
    {expanded && <div className="wb-tasks">{tasks.map(task=><TaskRow key={task.id+':'+task.step} task={task}/>)}</div>}
  </>;
}
function ProjectTree({project:p}: {project:Project}) {
  const add='在「'+p.name+'」新建工位对话';
  return <section className="wb-group"><div className="wb-project">
    <button className="wb-folder" data-action="fold-tree" data-id={p.foldKey} aria-expanded={p.expanded} title={p.path}>
      <Icon name={p.expanded?'chevron':'chevron-right'}/><Icon name="folder"/><span>{p.name}</span>
    </button>
    <button className="icon-button" data-action="bench-new" data-workspace={p.ws} title={add} aria-label={add}><Icon name="plus"/></button>
  </div>{p.expanded && p.members.map(m=><MemberRow key={m.key} member={m}/>)}</section>;
}
export function Sidebar({projects,rooms,view,searching}:SidebarData) {
  const link=({id,icon,label}:Link)=><button key={id} className={'side-item'+(view===id?' active':'')} data-action="nav" data-id={id}>
    <Icon name={icon}/><span>{label}</span></button>;
  return <>
    {link({id:'office',icon:'layers',label:'项目总览'})}
    <button className="side-item" data-action="new-task" data-id="auto"><Icon name="plus"/>发起分工</button>
    <button className="side-item" data-action="bench-new"><Icon name="compose"/>联系成员</button>
    <div className="side-label">项目</div>
    {projects.length ? projects.map(p=><ProjectTree key={p.ws} project={p}/>) :
      <p className="side-empty">{searching?'没有匹配的项目、成员或任务':'暂无项目任务'}</p>}
    <div className="side-label">团队空间</div>
    {link({id:'studio',icon:'users',label:'办公室'})}{rooms.map(link)}
  </>;
}
export function Overview({projects,roster}:OverviewData) {
  const [filter,setFilter]=useState('all');
  const sessions=projects.flatMap(p=>p.sessions);
  const tiles=[
    {key:'all',label:'全部任务',value:sessions.length,icon:'layers'},
    {key:'working',label:'进行中',value:sessions.filter(s=>s.bucket==='working').length,icon:'activity'},
    {key:'needs',label:'待处理',value:sessions.filter(s=>s.bucket==='needs').length,icon:'alert'},
    {key:'done',label:'已完成',value:sessions.filter(s=>s.bucket==='settled'&&s.status==='done').length,icon:'check'},
  ];
  const visible=projects.map(p=>({...p,sessions:p.sessions.filter(s=>filter==='all'||s.bucket===filter||
    (filter==='done'&&s.bucket==='settled'&&s.status==='done'))})).filter(p=>p.sessions.length);
  const people=(list:Person[])=>list.map((p,i)=><Avatar key={p.id+':'+i} person={p}/>);
  return <div className="wb-index"><header><h1>项目总览</h1><div className="actions">

    <button className="btn" data-action="bench-new"><Icon name="compose"/>联系成员</button>
    <button className="btn primary" data-action="new-task" data-id="auto"><Icon name="plus"/>发起分工</button>
  </div></header>
  <button className="sky-office" data-action="nav" data-id="studio">
    <span><small>TEAM SPACE</small><strong>实时办公室 <Icon name="chevron-right"/></strong></span>
    <span className="office-faces">{people(roster.slice(0,6))}{roster.length>6&&<em>+{roster.length-6}</em>}</span>
  </button>
  <div className="sky-filters" aria-label="按任务状态筛选">{tiles.map(t=><button key={t.key} data-kind={t.key}
    aria-pressed={filter===t.key} onClick={()=>setFilter(t.key===filter?'all':t.key)}>
    <Icon name={t.icon}/><span>{t.label}</span><strong>{t.value}</strong></button>)}</div>
  {visible.length ? visible.map(p=><section className="sky-project" key={p.ws}>
    <h2><Icon name="folder"/>{p.name} <small>{p.sessions.length}</small></h2>
    {p.sessions.map(s=><div key={s.id} className="sky-task">
      <button className="wb-index-row" data-action="bench-task" data-id={s.id}>
        <span><strong>{s.title}</strong><small>{s.subtitle}</small></span>
        <span className="wb-index-actors">{s.progress==null?people(s.people):
          <i className="sky-progress" aria-hidden="true"><i style={{width:s.progress+'%'}}/></i>}</span>
        <span><Dot item={s}/>{s.label}</span><Icon name="chevron-right"/>
      </button>
      {!!s.nodes?.length&&<div className="sky-nodes">{s.nodes.map(n=>
        <button key={n.id+':'+n.step} data-action="bench-task" data-id={n.id} data-step={n.step}
          data-state={n.status} title={n.person.name+' · '+n.job+' · '+n.station+' · '+n.model}>
          <Avatar person={n.person}/><span><strong>{n.person.name}</strong>
            <small>{n.station} · {n.job}</small></span>
          <em><Dot item={n}/>{n.label}</em>
        </button>)}</div>}
    </div>)}
  </section>) : filter!=='all'?<div className="wb-welcome"><p>当前没有符合条件的任务</p>
    <button className="btn" onClick={()=>setFilter('all')}>查看全部任务</button></div> : <div className="wb-welcome">{people(roster)}<h2>让团队一起工作</h2>
    <p>发起分工安排岗位，或直接联系一位成员。</p>
    <button className="btn" data-action="bench-new"><Icon name="plus"/>联系成员</button></div>}
  </div>;
}
