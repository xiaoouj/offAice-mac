import {useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {LoaderCircle,Trash2} from 'lucide-react';
import {isAcpId,PROVIDER_NAMES} from '../shared/defaults';
import {memberPrograms,withoutConnection,type ConnectionChoice} from '../shared/connection-removal';
import type {PermissionMember,Settings,Snapshot} from '../shared/types';
import {Avatar,useTeam} from './members';
import type {Invoke} from './ui';
import './remove-connection.css';

type Props={
  id:PermissionMember; snapshot:Snapshot; invoke:Invoke; disabled:boolean;
  setSettings:(update:(previous:Settings)=>Settings)=>void;
  onDeleted?:()=>void;
};

export function RemoveConnection(props:Props){
  const {id,snapshot,disabled}=props;
  const [open,setOpen]=useState(false);
  const connection=snapshot.executors?.find(e=>e.id===id);
  const label=connection?.api?'删除连接及密钥':'删除连接';
  return <>
    <button type="button" className="button small quiet danger remove-connection" disabled={disabled||!snapshot.backendReady}
      aria-label={`${connection?.name??PROVIDER_NAMES[id]} ${label}`} onClick={()=>setOpen(true)}>
      <Trash2 size={13}/>{label}
    </button>
    {open&&createPortal(<RemovalDialog {...props} close={()=>setOpen(false)}/>,document.body)}
  </>;
}

function RemovalDialog({id,snapshot,invoke,setSettings,onDeleted,close}:Props&{close:()=>void}){
  const ref=useRef<HTMLDialogElement>(null);
  const team=useTeam();
  // Pin the confirmation to the exact cards shown. The backend checks again
  // before applying the entire change in a single transaction.
  const [users]=useState(()=>snapshot.members.filter(m=>m.executor===id));
  const [selection,setSelection]=useState<Record<string,PermissionMember>>({});
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const connection=snapshot.executors?.find(e=>e.id===id);
  const name=connection?.name??PROVIDER_NAMES[id];
  const programs=memberPrograms(snapshot).filter(p=>p!==id);
  const source=connection?.api?'API 连接':connection?'外接程序':'内置程序';
  const label=connection?.api?'确认删除连接及密钥':'确认删除连接';
  const bindings:ConnectionChoice[]=users.map(m=>({memberId:m.id,executor:selection[m.id]||null}));
  const unlinked=bindings.filter(b=>!b.executor).length;
  useEffect(()=>{
    const el=ref.current!;
    el.showModal();
    el.querySelector<HTMLButtonElement>('.cancel-remove')?.focus();
    return ()=>el.close();
  },[]);
  async function remove(){
    if(busy)return;
    setBusy(true);setError('');
    try{
      await invoke('executor.delete',{id,bindings},`已删除「${name}」连接。${unlinked?'可在「团队成员」中重新关联人物卡。':''}`);
      setSettings(previous=>withoutConnection(previous,id));
      onDeleted?.();close();
    }catch(e){setError((e as Error).message);setBusy(false);}
  }
  return <dialog ref={ref} className="modal connection-removal" aria-label={'删除连接「'+name+'」'}
    onKeyDown={e=>e.stopPropagation()} onCancel={e=>{e.preventDefault();if(!busy)close();}}>
    <header className="modal-header">
      <span className="removal-icon"><Trash2 size={19}/></span>
      <div><h2>删除「{name}」连接？</h2><p>{source}{connection?.api?' · '+connection.api.baseUrl:''}</p></div>
    </header>
    <div className="modal-body">
      <p>{connection?.api?'将移除本机保存的这条连接和 API 密钥。':isAcpId(id)?'将移除这条连接及其在 R1 保存的密钥，保留已安装的程序。':'将移除本机的连接配置，保留已下载的程序和登录资料。'}历史对话和文件会保留。</p>
      {users.length>0&&<>
        <strong>关联的人物卡 · {users.length}</strong>
        <div className="removal-members">
          {users.map(m=><label className="field" key={m.id}>
            <Avatar member={team.get(m.id)} size={32}/>
            <span>{m.name}{m.cardHidden&&<small>已隐藏</small>}</span>
            <select aria-label={m.name+' 的处理方式'} value={selection[m.id]||''} disabled={busy}
              onChange={e=>setSelection({...selection,[m.id]:e.target.value as PermissionMember})}>
              <option value="">保留人物卡，暂不关联</option>
              {programs.map(p=>{
                const item=snapshot.executors?.find(e=>e.id===p);
                return <option key={p} value={p}>改用 {item?.name??PROVIDER_NAMES[p]} · {item?.api?'API 连接':item?'外接程序':'内置程序'}</option>;
              })}
            </select>
          </label>)}
        </div>
        <p className="removal-hint">人设和记忆会保留。{unlinked>0?'未关联的卡会从首页移出，可在「团队成员」重新关联。':''}{users.length>unlinked?'更换程序后，请新开话题使用新连接。':''}</p>
      </>}
      {error&&<p role="alert">{error}</p>}
    </div>
    <footer className="modal-footer">
      <button type="button" className="button quiet cancel-remove" disabled={busy} onClick={close}>取消</button>
      <button type="button" className="button danger-solid" disabled={busy||!snapshot.backendReady} onClick={()=>void remove()}>
        {busy?<LoaderCircle size={14} className="spin"/>:<Trash2 size={14}/>}{label}
      </button>
    </footer>
  </dialog>;
}
