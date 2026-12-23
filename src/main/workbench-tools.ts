import { dialog, shell, session, type BrowserWindow, type WebContents } from 'electron';
import { constants } from 'node:fs';
import { open, readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import type { IPty } from 'node-pty';
import type { Snapshot } from '../shared/types';

function webURL(raw:string){
  try{const u=new URL(raw);return ['https:','http:'].includes(u.protocol)&&!u.username&&!u.password;}catch{return false;}
}
export function isolatePreview(host:WebContents){
  const sandbox=session.fromPartition('r1-preview');
  sandbox.setPermissionCheckHandler(()=>false);
  sandbox.setPermissionRequestHandler((_c,_p,cb)=>cb(false));
  sandbox.on('will-download',event=>event.preventDefault());
  sandbox.webRequest.onBeforeRequest((request,reply)=>{
    reply({cancel:request.resourceType==='mainFrame'&&!webURL(request.url)});
  });
  host.on('will-attach-webview',(e,prefs,params)=>{
    if(params.partition!=='r1-preview'||!webURL(params.src)||params.preload||params.allowpopups){
      e.preventDefault();return;
    }
    delete prefs.preload;
    Object.assign(prefs,{partition:'r1-preview',nodeIntegration:false,nodeIntegrationInWorker:false,
      nodeIntegrationInSubFrames:false,contextIsolation:true,sandbox:true,webSecurity:true,
      webviewTag:false,allowRunningInsecureContent:false,disableDialogs:true});
  });
  host.on('did-attach-webview',(_e,child)=>{
    child.setWindowOpenHandler(()=>({action:'deny'}));
    child.on('will-navigate',(e,url)=>{if(!webURL(url))e.preventDefault();});
    child.on('will-redirect',(e,url)=>{if(!webURL(url))e.preventDefault();});
    child.on('will-attach-webview',e=>e.preventDefault());
  });
}

// Only an existing work folder or a directory chosen by the user can be a root.
export async function insideRoot(root:string,relative:string){
  if(typeof relative!=='string'||path.isAbsolute(relative)||relative.split(/[\\/]/).includes('..')||relative.includes('\0'))throw Error('不能离开当前目录。');
  const base=await realpath(root), target=await realpath(path.join(base,relative));
  const rel=path.relative(base,target);
  if(rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel))throw Error('链接指向当前目录以外。');
  return target;
}

export async function previewFile(file:string){
  const max=256*1024;
  if(!(await stat(file)).isFile())throw Error('仅可预览普通文件。');
  const f=await open(file,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
  try{
    const info=await f.stat();
    if(!info.isFile())throw Error('仅可预览普通文件。');
    const mime=({'.png':'png','.jpeg':'jpeg','.jpg':'jpeg','.webp':'webp','.gif':'gif'} as Record<string,string>)[path.extname(file).toLowerCase()];
    if(mime){
      if(info.size>6*1024*1024)throw Error('图片超过 6 MB，请在 Finder 中查看。');
      const b=Buffer.alloc(info.size);
      await f.read(b,0,b.length,0);
      return {image:'data:image/'+mime+';base64,'+b.toString('base64')};
    }
    const b=Buffer.alloc(Math.min(info.size,max));
    const {bytesRead}=await f.read(b,0,b.length,0);
    const part=b.subarray(0,bytesRead);
    if(part.includes(0))throw Error('二进制文件，请在 Finder 中查看。');
    return {text:part.toString('utf8'),truncated:info.size>max};
  }finally{await f.close();}
}

const dimension=(n:unknown,min:number,max:number)=>Math.min(max,Math.max(min,Math.floor(Number(n)||min)));
export class LocalTools {
  private chosen=new Set<string>();
  private term?:{id:string;pty:IPty};
  dispose(){
    this.chosen.clear();
    const t=this.term;this.term=undefined;
    try{t?.pty.kill();}catch{}
  }
  async invoke(win:BrowserWindow,method:string,p:any,snapshot?:Snapshot){
    if(method==='tool.pick'){
      const choice=await dialog.showOpenDialog(win,{title:'为右栏选择工作文件夹',properties:['openDirectory']});
      if(choice.canceled||!choice.filePaths.length)return;
      const root=await realpath(choice.filePaths[0]);
      this.chosen.add(root);return root;
    }
    if(method.startsWith('tool.pty.')&&method!=='tool.pty.start'){
      const t=this.term;
      if(!t||t.id!==p?.id)return;
      if(method==='tool.pty.write'&&typeof p.data==='string'&&p.data.length<=65536)t.pty.write(p.data);
      if(method==='tool.pty.resize')t.pty.resize(dimension(p.cols,10,500),dimension(p.rows,2,250));
      if(method==='tool.pty.stop')t.pty.kill();
      return;
    }
    const root=p?.root;
    if(typeof root!=='string'||!path.isAbsolute(root)||!this.chosen.has(root)&&
        !snapshot?.projects.some(project=>!project.kind&&project.directory===root)&&
        !snapshot?.rooms?.some(room=>room.folder===root)&&
        !snapshot?.sessions.some(s=>s.workspace===root&&!s.purpose))throw Error('请重新选择工作文件夹。');
    if(method==='tool.pty.start'){
      if(this.term)throw Error('请先结束已打开的终端。');
      const cwd=await insideRoot(root,'');
      const {spawn}=await import('node-pty');
      if(this.term||win.isDestroyed())throw Error('终端已存在或窗口已关闭。');
      const id=p.id;
      if(typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id))throw Error('无效的终端编号。');
      const env:Record<string,string>={TERM:'xterm-256color',COLORTERM:'truecolor',TERM_PROGRAM:'AIROOM',LANG:process.env.LANG||'zh_CN.UTF-8'};
      for(const k of ['HOME','USER','LOGNAME','SHELL','PATH','TMPDIR','LC_CTYPE','SystemRoot','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','ComSpec']){
        if(process.env[k])env[k]=process.env[k]!;
      }
      const windows=process.platform==='win32';
      const command=windows?env.ComSpec||'cmd.exe':os.userInfo().shell||'/bin/zsh';
      const pty=spawn(command,windows?[]:['-l'],{cwd,env,name:'xterm-256color',cols:dimension(p.cols,10,500),rows:dimension(p.rows,2,250)});
      const emit=(packet:object)=>{if(!win.isDestroyed()&&!win.webContents.isDestroyed())win.webContents.send('airoom:terminal',{id,...packet});};
      this.term={id,pty};
      pty.onData(data=>emit({data}));
      pty.onExit(({exitCode})=>{if(this.term?.id===id)this.term=undefined;emit({exit:exitCode});});
      return {id};
    }
    const target=await insideRoot(root,p.path??'');
    if(method==='tool.reveal'){shell.showItemInFolder(target);return;}
    if(method==='tool.read')return previewFile(target);
    if(method==='tool.list'){
      const entries=(await readdir(target,{withFileTypes:true})).filter(e=>e.isFile()||e.isDirectory());
      return entries.map(e=>({name:e.name,dir:e.isDirectory()})).sort((a,b)=>Number(b.dir)-Number(a.dir)||a.name.localeCompare(b.name,'zh-CN',{numeric:true}));
    }
    throw Error('未知工具。');
  }
}
