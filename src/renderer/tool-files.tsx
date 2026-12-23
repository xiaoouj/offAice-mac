import {useEffect,useRef,useState} from 'react';
import {ChevronLeft,FileText,Folder,FolderOpen,FolderSearch,RefreshCw,Search} from 'lucide-react';

export type FolderTools={root?:string;pick:()=>void;reset?:()=>void;label:string};
export function RootBar({root,pick,reset,label}:FolderTools){
  return <div className="ft-root">
    <div className="ft-row"><small>{label}</small>{reset&&<button className="ft-action" onClick={reset}>跟随会话</button>}
      <button className="ft-action" onClick={pick}><FolderOpen/>{root?'切换目录':'选择目录'}</button></div>
    {root&&<div dir="rtl" title={root}><bdi>{root}</bdi></div>}
  </div>;
}
type Entry={name:string;dir:boolean};
type Content={text?:string;image?:string;truncated?:boolean};
export function ToolFiles(props:FolderTools){
  const {root}=props;
  const [parts,setParts]=useState<string[]>([]), [file,setFile]=useState('');
  const [data,setData]=useState<Entry[]>([]),[content,setContent]=useState<Content>({});
  const [error,setError]=useState(''),[query,setQuery]=useState(''),[refresh,setRefresh]=useState(0);
  const [loading,setLoading]=useState(false),scroller=useRef<HTMLDivElement>(null);
  const path=(file?[...parts,file]:parts).join('/');
  useEffect(()=>{
    if(!root)return;
    let live=true;
    setLoading(true);setError('');setContent({});setData([]);scroller.current?.scrollTo(0,0);
    const request=file?window.airoom.invoke<Content>('tool.read',{root,path}).then(c=>{if(live)setContent(c);}):
      window.airoom.invoke<Entry[]>('tool.list',{root,path}).then(d=>{if(live)setData(d);});
    void request.catch(e=>{if(live)setError(e.message);}).finally(()=>{if(live)setLoading(false);});
    return ()=>{live=false;};
  },[root,path,refresh,file]);
  const matches=data.filter(e=>(query.startsWith('.')||!e.name.startsWith('.'))&&e.name.toLowerCase().includes(query.toLowerCase()));
  const up=()=>{if(file)setFile('');else{setParts(parts.slice(0,-1));setQuery('');}};
  return <>
    <RootBar {...props}/>
    {root?<><div className="ft-row ft-path">
      <button className="ft-icon" onClick={up} disabled={!path} aria-label="上一级" title="上一级"><ChevronLeft/></button>
      <strong title={path}>{file||parts.at(-1)||root.split('/').at(-1)||'根目录'}</strong>
      <button className="ft-icon" aria-label="刷新文件" title="刷新文件" onClick={()=>setRefresh(n=>n+1)}><RefreshCw/></button>
      <button className="ft-icon" title="在 Finder 中显示" aria-label="在 Finder 中显示" onClick={()=>void window.airoom.invoke('tool.reveal',{root,path}).catch(e=>setError(e.message))}><FolderSearch/></button>
    </div>
    {!file&&<label className="ft-search"><Search/><input aria-label="筛选当前目录" placeholder="筛选当前目录" title="输入 . 可查看隐藏文件" value={query} onChange={e=>setQuery(e.target.value)}/></label>}
    <div className="ft-scroll ft-files" ref={scroller}>
      {loading||error?<p className="ft-hint">{error||'读取中…'}</p>:file?<>{content.image?<img src={content.image} alt={file}/>:<pre>{content.text||'空文件'}</pre>}
        {content.truncated&&<small>只显示前 256 KB</small>}</>:matches.length?matches.slice(0,1000).map(e=>
        <button key={e.name} title={e.name} onClick={()=>{if(e.dir){setParts([...parts,e.name]);setQuery('');}else setFile(e.name);}}>
          {e.dir?<Folder className="ft-folder"/>:<FileText/>}<span>{e.name}</span></button>):<p className="ft-hint">{query?'没有匹配的文件':'这里没有可见的文件'}</p>}
      {matches.length>1000&&<small>仅显示前 1000 个，输入名称继续筛选。</small>}
    </div></>:<div className="ft-blank"><Folder/><strong>浏览工作文件</strong><p>打开工位或手动选择目录，预览文本和图片。</p></div>}
  </>;
}
