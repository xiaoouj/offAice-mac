import {memo,useEffect,useState,type CSSProperties,type ReactNode} from 'react';
import {BookPlus,Folder,Globe,MessageSquareText,PanelRight,Terminal,X} from 'lucide-react';
import type {Snapshot,Project} from '../shared/types';
import {TopicContext,type VisibleTopic} from './tool-context';
import {ToolBrowser} from './tool-browser';
import {ToolConversation} from './tool-conversation';
import {ToolFiles,type FolderTools} from './tool-files';
import {ToolTerminal} from './tool-terminal';
import {ErrorBoundary} from './ErrorBoundary';

const tools=[
  ['ask','旁路提问',MessageSquareText],['term','终端',Terminal],['summary','会话概要',BookPlus],['web','浏览器',Globe],['files','文件',Folder]
] as const;
type Tool=typeof tools[number][0];
// Keep the mounted file preview while the home page has no folder of its own.
const FilePanel=memo(function FilePanel({scope,folder}:{home:boolean;scope:string;folder:FolderTools}){
  return <ToolFiles key={scope+folder.root} {...folder}/>;
},(_,next)=>next.home);
const widthKey='r1.tools.width';
const clamp=(width:number)=>Math.round(Math.max(320,Math.min(width,Math.min(760,window.innerWidth*.58))));
export function FloatingWorkbench({children,snapshot,project,memberId,view,onSettings}:{
  children:ReactNode;snapshot:Snapshot;project?:Project;memberId?:string;view:string;onSettings:()=>void;
}){
  const [topic,publish]=useState<VisibleTopic>();
  const [active,setActive]=useState<Tool>('ask'),[expanded,setOpen]=useState(false);
  const home=view==='work'||(!project&&(view==='project'||view==='reports'));
  const open=!home&&expanded;
  const [width,setWidth]=useState(()=>clamp(Number(localStorage.getItem(widthKey))||374));
  const [drag,setDrag]=useState(false);
  const [folders,setFolders]=useState<Record<string,string>>({}),[error,setError]=useState('');
  const desk=snapshot.rooms?.find(r=>r.roomId==='desk:'+memberId);
  const session=snapshot.sessions.find(s=>s.id===desk?.sessionId);
  const scope=JSON.stringify([view,memberId,project?.id,desk?.folderKey,view==='desk'?desk?.currentThreadId:topic?.key]);
  const custom=folders[scope];
  const root=custom||session?.workspace||desk?.folder||project?.directory;
  const folder={
    root,label:custom?'自选目录':session?.workspace&&session.workspaceKind!=='original'?'任务副本':root?'工作目录':'未选目录',
    pick:async()=>{try{const value=await window.airoom.invoke<string|undefined>('tool.pick');if(value)setFolders(f=>({...f,[scope]:value}));}catch(e){setError((e as Error).message);}},
    reset:custom?()=>setFolders(f=>({...f,[scope]:''})):undefined
  };
  useEffect(()=>{
    if(!open)return;
    const closeOutside=(e:PointerEvent)=>{
      const side=document.getElementById('float-side');
      if(side&&getComputedStyle(side).position==='absolute'&&e.target instanceof Element&&e.target.closest('.workspace'))setOpen(false);
    };
    document.addEventListener('pointerdown',closeOutside,true);
    return ()=>document.removeEventListener('pointerdown',closeOutside,true);
  },[open]);
  function select(id:Tool){setActive(id);setOpen(!open||active!==id);setError('');}
  function resize(value:number){const next=clamp(value);setWidth(next);localStorage.setItem(widthKey,String(next));}
  useEffect(()=>{
    const update=()=>setWidth(w=>clamp(w));
    window.addEventListener('resize',update);
    return ()=>window.removeEventListener('resize',update);
  },[]);
  const current=tools.find(t=>t[0]===active)!;
  const toggle=open?'收起右栏':'展开右栏';
  return <TopicContext.Provider value={publish}>
    <div className={'float-stage'+(open?' is-open':'')+(drag?' sizing':'')} data-scene={view} style={{'--tools-width':width+'px'} as CSSProperties}>
      {children}
      {!home&&<nav className="float-bar" aria-label="右栏工具">
        <button aria-label={toggle} data-hint={toggle} aria-expanded={open} aria-controls="float-side" onClick={()=>setOpen(!open)}><PanelRight/></button>
        {tools.map(([id,title,Icon])=><button key={id} data-hint={title} aria-label={title} aria-pressed={open&&active===id} aria-controls="float-side" onClick={()=>select(id)}><Icon/></button>)}
      </nav>}
      <aside className="float-side" id="float-side" aria-label="工作工具" hidden={!open}>
        <div role="separator" aria-label="调整右栏宽度" aria-orientation="vertical" aria-valuenow={width} tabIndex={0} className="ft-split"
          onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);setDrag(true);}}
          onLostPointerCapture={()=>setDrag(false)}
          onKeyDown={e=>{if(e.key==='ArrowLeft')resize(width+12);if(e.key==='ArrowRight')resize(width-12);}}
          onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))resize(e.currentTarget.parentElement!.getBoundingClientRect().right-e.clientX);}}/>
        <div className="ft-title"><h2>{current[1]}</h2>
          <button type="button" className="ft-icon" aria-label="关闭右栏" onClick={()=>setOpen(false)}><X/></button></div>
        {error&&<p className="ft-hint">{error}</p>}
        <div className="ft-panel" hidden={active!=='ask'&&active!=='summary'}>
          <ErrorBoundary area="旁路与概要" resetKey={scope}><ToolConversation {...{topic,scope,snapshot,onSettings}} visible={open&&active==='ask'} overview={active==='summary'}/></ErrorBoundary>
        </div>
        <div className="ft-panel" hidden={active!=='term'}><ErrorBoundary area="终端"><ToolTerminal {...folder} visible={open&&active==='term'}/></ErrorBoundary></div>
        <div className="ft-panel" hidden={active!=='web'}><ErrorBoundary area="浏览器"><ToolBrowser/></ErrorBoundary></div>
        <div className="ft-panel" hidden={active!=='files'}><ErrorBoundary area="文件" resetKey={root}>{expanded&&active==='files'&&<FilePanel home={home} scope={scope} folder={folder}/>}</ErrorBoundary></div>
      </aside>
    </div>
  </TopicContext.Provider>;
}
