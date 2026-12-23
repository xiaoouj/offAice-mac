import {useEffect,useRef,useState} from 'react';
import {Eraser,Square,Terminal as Prompt} from 'lucide-react';
import {Terminal} from '@xterm/xterm';
import {FitAddon} from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import {RootBar,type FolderTools} from './tool-files';

export function ToolTerminal({visible,...folder}:FolderTools&{visible:boolean}){
  const host=useRef<HTMLDivElement>(null),term=useRef<Terminal|null>(null);
  const current=useRef(''),starting=useRef(false);
  const [cwd,setCwd]=useState(''),[working,setWorking]=useState(false),[error,setError]=useState('');
  useEffect(()=>{
    const terminal=new Terminal({fontFamily:'Menlo, monospace',fontSize:12,lineHeight:1.24,cursorBlink:true,scrollback:3000,
      theme:{background:'#181821',foreground:'#ebebf7',cursor:'#b8b3ff',selectionBackground:'#454165'}});
    const fit=new FitAddon();terminal.loadAddon(fit);
    const node=host.current!;
    term.current=terminal;terminal.open(node);
    function update(){if(node.clientWidth>60&&node.clientHeight>36)fit.fit();}
    const observer=new ResizeObserver(update);observer.observe(node);
    const send=(method:string,params:object)=>{if(current.current)void window.airoom.invoke('tool.pty.'+method,{id:current.current,...params}).catch(e=>setError(e.message));};
    terminal.onData(data=>{
      if(data.length>65536){setError('粘贴内容过长，请分段输入。');return;}
      send('write',{data});
    });
    terminal.onResize(size=>send('resize',size));
    const dispose=window.airoom.onTerminal?.(({id,data,exit})=>{
      if(id!==current.current)return;
      if(data)terminal.write(data);
      if(exit!==undefined){
        current.current='';setWorking(false);terminal.writeln('\r\n[终端已退出 · '+exit+']');
      }
    });
    return ()=>{send('stop',{});current.current='';dispose?.();observer.disconnect();terminal.dispose();term.current=null;};
  },[]);
  useEffect(()=>{if(visible&&working)term.current?.focus();},[visible,working]);
  async function start(){
    const terminal=term.current;
    if(!folder.root||!terminal||current.current||starting.current)return;
    const id=crypto.randomUUID();
    current.current=id;starting.current=true;
    terminal.reset();setError('');setCwd(folder.root);setWorking(true);
    try{
      await window.airoom.invoke('tool.pty.start',{id,root:folder.root,cols:terminal.cols,rows:terminal.rows});
      if(term.current!==terminal)await window.airoom.invoke('tool.pty.stop',{id});
      else terminal.focus();
    }catch(e){current.current='';setError((e as Error).message);setWorking(false);}
    finally{starting.current=false;}
  }
  return <>
    {working?<div className="ft-row ft-path">
      <strong title={'启动目录 · '+cwd}>{cwd.split('/').at(-1)||cwd}</strong>
      <button className="ft-icon" aria-label="清屏" title="清屏" onClick={()=>term.current?.clear()}><Eraser/></button>
      <button className="ft-action" onClick={()=>void window.airoom.invoke('tool.pty.stop',{id:current.current}).catch(e=>setError(e.message))}><Square/>结束终端</button>
    </div>:<><RootBar {...folder}/><button className="ft-primary" disabled={!folder.root} onClick={()=>void start()}><Prompt/>启动终端</button></>}
    {error&&<div className="ft-hint">{error}</div>}
    <div className="ft-terminal" ref={host} hidden={!cwd}/>
    {!cwd&&<div className="ft-blank"><Prompt/><strong>本机终端</strong><p>命令会以当前 Mac 用户的权限执行。切换面板时，进程和工作目录保持不变。</p></div>}
    {cwd&&<div className="ft-hint ft-cwd" title={cwd}>{working?'运行中':'已退出'} · 启动于 {cwd}</div>}
  </>;
}
