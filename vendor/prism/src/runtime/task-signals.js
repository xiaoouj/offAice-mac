/* Codex Prism · GPL-3.0-only · 2026-12-14
 * Observe controls and state attributes in the active conversation only.
 * A disappearing Stop button alone is not evidence of a successful reply. */
const stopControl = '[data-stop-response],button:is([aria-label="停止"],[aria-label^="停止生成"],[aria-label^="停止响应"],[aria-label^="停止任务"],[aria-label^="中断"],[aria-label="Stop" i],[aria-label^="Stop generating" i],[aria-label^="Stop response" i],[aria-label^="Interrupt" i])';
const taskError = '[data-turn-error]:not([data-turn-error="false"]),[data-response-error]:not([data-response-error="false"]),[data-turn-status="error"],[data-turn-status="failed"],[role="alert"]:is([data-variant="error"],[data-type="error"])';
const taskStop = '[data-turn-status="cancelled"],[data-turn-status="canceled"],[data-turn-status="interrupted"],[data-turn-status="stopped"]';
const taskDone = '[data-final-response="true"],[data-turn-status="completed"]';
const taskApproval='[data-approval-pending="true"],[data-approval-request]:not([hidden]),[data-approval-prompt]:not([hidden]),[data-turn-status="waiting_for_approval"]';
const taskDetails=[taskApproval,'[data-turn-summary-slot]','[data-turn-disclosure-button]','[data-tool-kind]','[data-activity-text-slot]','[data-test-status]','[data-changed-file-count]','[data-changed-file]'].join(',');
const taskMarkers=[stopControl,taskError,taskStop,taskDone,taskDetails,'[data-turn-transcript]','[data-turn-status]'].join(',');

// Use only explicit metrics and the host's short activity status. Never infer
// a test result from command output, a message, or the absence of an error.
function readTaskDetails(turn,owner,busy) {
  const last=selector=>{
    if(turn?.matches(selector))return turn;
    const nodes=turn?.querySelectorAll(selector);
    return nodes?.[nodes.length-1];
  };
  const waiting=!!(owner?.querySelector(taskApproval) || last(taskApproval));
  // Only inspect accessibility labels belonging to the current turn summary.
  const summary=last('[data-turn-summary-slot][aria-label],[data-turn-summary-slot] button[aria-label],[data-turn-disclosure-button][aria-label]')?.getAttribute('aria-label')||'';
  const count=summary.match(/(?:已(?:更改|编辑|修改)\s*|(?:changed|edited)\s+)(\d{1,5})\s*(?:个文件|files?\b)/i) ||
    summary.match(/(\d{1,5})\s*(?:个文件已(?:更改|修改)|files? (?:changed|modified)\b)/i);
  const status=last('[data-test-status]')?.getAttribute('data-test-status');
  const test=['failed','passed','running'].includes(status)?status:'';
  const raw=last('[data-changed-file-count]')?.getAttribute('data-changed-file-count') ?? count?.[1];
  const files=/^\d{1,5}$/.test(raw) ? Number(raw) : new Set(Array.from(turn?.querySelectorAll('[data-changed-file]')||[],
    n=>n.getAttribute('data-changed-file')).filter(Boolean)).size;
  let activity='working';
  if(busy) {
    const slot=last('[data-activity-text-slot]');
    const kind=last('[data-tool-kind]')?.getAttribute('data-tool-kind');
    const caption=slot?.closest('[data-markdown-text-style],[data-conversation-role="user"]')?'':slot?.textContent?.trim().slice(0,60)||'';
    if(waiting || /^(?:等待(?:批准|授权|确认)|Waiting for (?:approval|permission))/i.test(caption)) activity='approval';
    else if(test==='running' || kind==='test' || /^(?:正在(?:运行)?测试|Running tests|Testing\b)/i.test(caption)) activity='testing';
    else if(['edit','write','apply_patch'].includes(kind) || /^(?:正在(?:编辑|修改|写入)|Editing\b|Writing\b)/i.test(caption)) activity='editing';
    else if(['shell','command','exec_command'].includes(kind) || /^(?:正在运行|Running\b)/i.test(caption)) activity='running';
  }
  return {activity,files,test};
}
function mountTaskSignals(rescan) {
  let owner, tracking, initialFinal, pending, cancelled, wasBusy, settle, expiry;
  let phase='idle',details={},slot;
  const activityObserver=new MutationObserver(rescan);
  function watchActivity(next) {
    if(slot===next)return;
    activityObserver.disconnect();slot=next;
    if(slot)activityObserver.observe(slot,{subtree:true,characterData:true});
  }
  const has=(turn,selector)=>!!(turn?.matches(selector) || turn?.querySelector(selector));
  function reset() {
    clearTimeout(settle); clearTimeout(expiry);
    tracking=initialFinal=null;watchActivity(null);
    pending=cancelled=wasBusy=false;
    phase='idle';details={};
  }
  function finish(result) {
    const final=details;
    reset();
    phase=result;details=final;
    expiry=setTimeout(()=>{phase='idle';rescan();},result==='stopped'?1050:2450);
  }
  listen(doc,'click',ev=>{
    if (wasBusy && owner?.contains(ev.target) && ev.target.closest?.(stopControl)) cancelled=true;
  },{capture:true});
  function read(composer,pane,cachedLast) {
    if (owner!==composer) {reset();owner=composer;}
    if (!owner || !pane) return {busy:false,phase:'idle'};
    const busy=!!owner.querySelector(taskApproval) || (!cancelled && tracking?.isConnected && has(tracking,taskApproval) && !has(tracking,[taskStop,taskError,taskDone].join(','))) || !![...owner.querySelectorAll(stopControl)].find(b=>b.offsetWidth && !b.closest('[hidden],[aria-hidden="true"]'));
    if (!busy && !wasBusy && !pending) return {busy,phase,...details};
    const scope=owner.closest('[data-app-shell-active-page="true"]') || pane;
    const last=cachedLast || [...scope.querySelectorAll('[data-turn-transcript]')].reverse().find(t=>
      !t.closest('[data-app-shell-active-page="false"],[aria-hidden="true"],[hidden]'));
    if (busy) {
      if (!wasBusy && !pending) {
        reset();
        if (last && has(last,[taskDone,taskStop,taskError].join(','))) initialFinal=last;
      }
      clearTimeout(settle);
      pending=false;
      if (last && last!==initialFinal && (!tracking || !tracking.isConnected ||
          has(last,'[data-live-response-surface],[data-turn-status="running"]'))) tracking=last;
      wasBusy=true;
      phase='working';
      if(config.taskIsland || config.petWorkbench) {
        details=readTaskDetails(tracking,owner,true);
        const slots=tracking?.querySelectorAll('[data-activity-text-slot]');
        watchActivity(slots?.[slots.length-1]);
      }else watchActivity(null);
    } else {
      wasBusy=false;
      const turn=tracking?.isConnected ? tracking : last!==initialFinal ? last : null;
      if(turn && config.taskIsland) details=readTaskDetails(turn,owner,false);
      if (cancelled || has(turn,taskStop)) finish('stopped');
      else if (has(turn,taskError)) finish('error');
      else if (has(turn,taskDone)) finish('done');
      else if (!pending) {
        // React can commit the final answer and the button in separate frames.
        pending=true;
        settle=setTimeout(()=>{reset();rescan();},1100);
      }
    }
    return {busy,phase,...details,turn:tracking};
  }
  return {read,destroy(){reset();owner=null;}};
}
