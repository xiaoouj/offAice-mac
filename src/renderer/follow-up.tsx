import {useSyncExternalStore} from 'react';
import type {FollowUp} from '../shared/follow-up';

const key='r1.desk.follow-up';
const subscribe=(update:()=>void)=>{
  window.addEventListener(key,update);
  return ()=>window.removeEventListener(key,update);
};
const read=():FollowUp=>localStorage.getItem(key)==='queue'?'queue':'steer';
export function useFollowUp(){return useSyncExternalStore(subscribe,read);}
function choose(mode:FollowUp){
  localStorage.setItem(key,mode);
  window.dispatchEvent(new Event(key));
}
export const reverseKey=navigator.platform.startsWith('Mac')?'⌘ Enter':'Ctrl + Enter';

export function FollowUpChoice({hint,disabledReason}:{hint?:string;disabledReason?:string}){
  const mode=useFollowUp();
  return <div className={'follow-up-choice'+(hint?' inline':'')}>
    <div><strong>{hint?'后续消息':'后续消息处理方式'}</strong>
      <small>{hint||('成员工作时，排队会等当前一轮结束，引导会立即补充要求。按 '+reverseKey+' 可临时切换一次。附件和不支持引导的连接会自动排队。选择后立即生效。')}</small></div>
    <div role="group" aria-label="后续消息处理方式" className="segmented">
      {(['queue','steer'] as const).map(value=>{
        const selected=(disabledReason?'queue':mode)===value;
        const guide=value==='steer';
        return <button type="button" key={value} aria-pressed={selected} className={selected?'selected':''}
          disabled={!!disabledReason} title={guide?disabledReason||'立即引导正在执行的这一轮':'等当前一轮结束后发送'}
          onClick={()=>choose(value)}>{guide?'引导':'排队'}</button>;
      })}
    </div>
  </div>;
}
