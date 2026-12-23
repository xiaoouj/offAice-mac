import {useEffect,useRef,useState} from 'react';
import {ArrowLeft,ArrowRight,Globe,RotateCw,X} from 'lucide-react';

export function normalizeAddress(input:string){
  const value=input.trim();
  if(!value||/^(?:javascript|data|file|about|blob|airoom-asset):/i.test(value))throw Error('请输入 HTTP 或 HTTPS 网址。');
  const local=/^(?:localhost|127\.\d+\.\d+\.\d+|\[::1\])(?::|\/|$)/i.test(value);
  const url=new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(value)?value:(local?'http://':'https://')+value);
  if(!/^https?:$/.test(url.protocol)||url.username||url.password)throw Error('只支持不含登录信息的 HTTP 或 HTTPS 网址。');
  return url.href;
}
export function ToolBrowser(){
  const ref=useRef<Electron.WebviewTag|null>(null);
  const [initial,setInitial]=useState(''),[value,setValue]=useState(''),[error,setError]=useState('');
  const [can,setCan]=useState({back:false,forward:false}),[loading,setLoading]=useState(false);
  useEffect(()=>{
    const w=ref.current;if(!w)return;
    function update(){
      if(!w)return;
      setCan({back:w.canGoBack(),forward:w.canGoForward()});
      const url=w.getURL();if(/^https?:/.test(url))setValue(url);
    }
    function fail(e:Electron.DidFailLoadEvent){if(e.isMainFrame&&e.errorCode!==-3){setError('页面加载失败 · '+e.errorDescription);setLoading(false);}}
    function start(){setLoading(true);setError('');}
    function stop(){setLoading(false);update();}
    w.addEventListener('did-start-loading',start);w.addEventListener('did-stop-loading',stop);
    w.addEventListener('did-fail-load',fail);w.addEventListener('did-navigate-in-page',update);
    return ()=>{w.removeEventListener('did-start-loading',start);w.removeEventListener('did-stop-loading',stop);
      w.removeEventListener('did-fail-load',fail);w.removeEventListener('did-navigate-in-page',update);};
  },[initial]);
  function go(){
    try{
      const url=normalizeAddress(value);setValue(url);setError('');
      if(initial&&ref.current)void ref.current.loadURL(url).catch(e=>{if(!e.message.includes('ERR_ABORTED'))setError('无法打开此页面。');});
      else setInitial(url);
    }catch(e){setError((e as Error).message);}
  }
  return <>
    <form className="ft-row ft-nav" onSubmit={e=>{e.preventDefault();go();}}>
      <button type="button" className="ft-icon" aria-label="后退" disabled={!can.back} onClick={()=>ref.current?.goBack()}><ArrowLeft/></button>
      <button type="button" className="ft-icon" aria-label="前进" disabled={!can.forward} onClick={()=>ref.current?.goForward()}><ArrowRight/></button>
      <button type="button" className="ft-icon" disabled={!initial} aria-label={loading?'停止加载':'重新加载'} onClick={()=>loading?ref.current?.stop():ref.current?.reload()}>{loading?<X/>:<RotateCw/>}</button>
      <input aria-label="网页地址" spellCheck={false} onFocus={e=>e.target.select()} value={value} onChange={e=>setValue(e.target.value)} placeholder="输入网址或 localhost:端口"/>
      <button type="submit" className="ft-icon" disabled={!value.trim()} aria-label="访问网页"><ArrowRight/></button>
    </form>
    {error&&<p className="ft-hint">{error}</p>}
    {initial?<webview partition="r1-preview" ref={el=>{ref.current=el as unknown as Electron.WebviewTag;}} src={initial} className="ft-web"/>:
      <div className="ft-blank"><Globe/><strong>预览网页</strong><p>输入网址或本地服务地址，按回车打开。浏览记录和登录状态仅在本次启动期间保留。</p></div>}
  </>;
}
