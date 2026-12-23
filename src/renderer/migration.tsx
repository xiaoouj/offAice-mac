import {useEffect,useState} from 'react';
import {ArrowRight,Check,FolderInput,ShieldCheck} from 'lucide-react';
import type {MigrationPreview,MigrationResult,Source} from '../shared/r1-migration';
import type {Invoke} from './ui';

export function Migration({invoke,lock,updated}:{invoke:Invoke;lock:(v:boolean)=>void;updated:()=>void}){
  const [list,setList]=useState<MigrationPreview[]>(),[source,select]=useState<Source>('beta'),[login,setLogin]=useState(true);
  const [busy,setBusy]=useState(false),[done,setDone]=useState<MigrationResult>(),[error,setError]=useState('');
  useEffect(()=>{void invoke<MigrationPreview[]>('r1.migration.scan',{}).then(rows=>{
    setList(rows);select(rows.find(x=>x.available&&!x.imported)?.source??'beta');
  }).catch(()=>setError('暂时无法读取其他版本。'));},[invoke]);
  const info=list?.find(x=>x.source===source);
  async function migrate(){
    if(!info||busy)return;
    setBusy(true);lock(true);setError('');
    try{
      const result=await invoke<MigrationResult>('r1.migration.apply',{source,login,signature:info.signature,confirm:true});
      setDone(result);updated();
    }catch(e){setError((e as Error).message);}finally{setBusy(false);lock(false);}
  }
  return <section className="migration-settings">
    <h3>一键迁移</h3>
    {done?<div className="settings-group">
      <strong><Check size={16}/> 已导入 {done.names.join('、')||'连接设置'}</strong>
      <p>已复制的登录或配置　{done.copied.join('、')||'无'}</p>
      <p>请在「连接与版本」检查登录。过期或设备绑定的授权可能需要重新登录。</p>
      {done.skipped.map((s,i)=><small key={i}>{s}</small>)}
      <small>{done.detail||'迁移前的 R1 资料已备份。'} {done.backup}</small>
    </div>:<>
      <p>选择这台 Mac 上的来源，合并成员、人设、记忆、头像和连接。已有的自定义人物卡与登录会保留。</p>
      <div className="migration-sources">{list?.map(s=><button className="button secondary" key={s.source} aria-pressed={s.source===source} disabled={busy} onClick={()=>select(s.source)}>
        <FolderInput size={16}/>{s.source==='beta'?'Mac Beta':'AI ROOM 新版'} · {s.imported?'已迁移':s.available?s.names.length+' 人':'未找到'}
      </button>)}</div>
      {info&&!info.imported&&info.available&&<div className="settings-group">
        <div>人物卡　{info.names.join('、')||'没有新增成员'}</div>
        <div>连接　　{info.connections.join('、')||'没有新增连接'}</div>
        <label className="cross-option"><input type="checkbox" disabled={busy||!info.login.length} checked={login&&!!info.login.length} onChange={e=>setLogin(e.target.checked)}/>迁移可用登录和本机配置</label>
        <small>{info.login.join('、')||'未检测到可单独迁移的凭据。'}　登录刷新后，原客户端可能需要重新授权。</small>
        <small>不带入会话、工作目录、自动化或原应用的自动批准设置。迁移前自动备份 R1，随后重启执行服务。</small>
        <div><button className="button primary" disabled={busy||!(info.names.length+info.connections.length)} onClick={()=>void migrate()}>{busy?'正在备份和迁移…':'一键迁移到 R1'}<ArrowRight size={15}/></button></div>
      </div>}
      {info?.imported?<p>这个版本已导入，原有数据仍保留在来源应用中。</p>:info?.skipped.map((s,i)=><p key={i}>{s}</p>)}
      <small><ShieldCheck size={14}/> 仅在本机处理。迁移时不会发送对话或调用模型。</small>
    </>}
    {error&&<p role="alert" className="r1-error">{error}</p>}
  </section>;
}
