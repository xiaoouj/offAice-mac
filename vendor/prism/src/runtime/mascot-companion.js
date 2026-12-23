/* Codex Prism · GPL-3.0-only · 2026-12-14
 * The stage is a sibling of the clipped editor, never part of its editable DOM. */
function mountMascotCompanion() {
  let stage, anchor, rig, sleepOnIdle, habitat, lastType = 0;
  let previewTimer, preview, live='idle', station='';
  const species = { cat: 'k', clawd: 'c', whale: 'w', dragon: 'd' };
  const camps = { cat: 'gemini', clawd: 'claude', whale: 'deepseek', dragon: 'gpt' };
  function release() {
    clearTimeout(previewTimer);
    preview=null; live='idle';station='';
    rig?.dispose();
    stage?.remove();
    anchor?.removeAttribute('data-cp-stage-parent');
    stage = anchor = rig = habitat = null;
  }
  function avoidDock() {
    if (!stage) return 0;
    const rect = stage.getBoundingClientRect();
    const covered = Math.min(rect.width - 185,rect.right - (win.innerWidth - config.dockWidth));
    const offset = de.dataset.codexPrismOpen && !de.dataset.codexPrismDocked ? Math.max(0,Math.ceil(covered)) : 0;
    stage.style.setProperty('--cp-prop-inset', (offset + 18) + 'px');
    if (rig && stage.dataset.obstacle !== String(offset)) {
      stage.dataset.obstacle = String(offset);
      rig.setState({ popoverRightWidth:offset ? offset + 36 : 0 });
    }
    return offset ? offset + 36 : 0;
  }
  function react(phase, demo=false) {
    const before=stage.dataset.task;
    stage.dataset.task=phase;
    if (phase==='working' && !demo && before==='idle') notify('send');
    if (phase==='done') notify('task-finish',{preview:demo});
    if (phase==='error') notify('task-error');
    if (phase==='stopped') notify('task-stop');
  }
  function previewTask(phase) {
    if (!rig || !moving() || !config.mascot.taskReactions) return false;
    clearTimeout(previewTimer);
    preview=phase;
    rig.setState({streaming:phase==='working',streamTier:3,workbench:''});
    notify('activity');
    react(phase,true);
    previewTimer=setTimeout(()=>{
      preview=null;
      if(!rig) return;
      rig.setState({streaming:!!station || live==='working',workbench:station});
      stage.dataset.task=live;
    },2600);
    return true;
  }
  function apply(composer, task, activity, demo=false) {
    const pet = config.mascot;
    const target = composer?.parentElement;
    if (!config.enabled || !pet.enabled || !target) return release();
    if (anchor !== target || sleepOnIdle !== pet.sleepOnIdle || !stage?.isConnected) {
      release();
      anchor = target;
      sleepOnIdle = pet.sleepOnIdle;
      stage = doc.createElement('div');
      stage.id = 'codex-prism-mascot-host';
      stage.className = 'cp-dual-stage';
      if (getComputedStyle(anchor).position === 'static') anchor.setAttribute('data-cp-stage-parent', '');
      anchor.append(stage);
    }
    const nextTask=moving() && pet.taskReactions ? task : 'idle';
    if (live!==nextTask || !moving() || !pet.taskReactions) {
      clearTimeout(previewTimer); preview=null;
    }
    live=nextTask;
    station=config.petWorkbench && moving() && task==='working' ? (activity||'working') : '';
    setAttr(stage,'data-workbench',station||null);
    stage.dataset.size = pet.size;
    const roster = { [species[pet.species]]: 1, minis: pet.minis };
    if (pet.group === 'pair') roster[pet.species === 'clawd' ? 'k' : 'c'] = 1;
    if (pet.group === 'quad') Object.assign(roster, { k:1, c:1, d:1, w:1 });
    const state = {
      mascot: mascotRig.encodeMascotSpec(roster), camp: camps[pet.species],
      reducedMotion: !moving(), winter: pet.winter, rightReserveWidth: 55, popoverRightWidth:avoidDock(),
      leftReserveWidth: 8, sleepOnIdle, streaming: preview ? preview==='working' : !!station || live==='working', streamTier:3, workbench:preview?'':station,
    };
    if (!rig) rig = mascotRig.mountDualMascotStage(stage, state);
    else rig.setState(state);
    if (!preview && stage.dataset.task!==live) react(live,demo);
    const next = [pet.habitat, mode(), spectrum()].join(',');
    if (habitat !== next) {
      rig.setHabitatPreview(pet.habitat);
      habitat = next;
    }
  }
  function notify(event, data) {
    if (moving()) rig?.notify(event, data);
  }
  function type(ev) {
    if (!rig || !moving() || ev.isComposing || !ev.target.matches?.(editorSel) || ev.target.parentElement?.closest(composerSel)?.parentElement !== anchor) return;
    const now = performance.now();
    const mark = ev.data?.slice(-1);
    const punctuation = /^[?？!！]$/.test(mark || '');
    if (now - lastType < 54 && !punctuation) return;
    lastType = now;
    rig.onUserType(punctuation ? mark : '');
    if (config.mascot.winter && stage.childElementCount < 26) {
      const rect = doc.getSelection()?.rangeCount && doc.getSelection().getRangeAt(0).getBoundingClientRect();
      const x = rect?.left ? rect.left - anchor.getBoundingClientRect().left : 30;
      for (let i = 0; i < 3; i++) {
        const dot = doc.createElement('i');
        dot.className = 'cp-flake';
        dot.style.left = Math.max(10, Math.min(stage.clientWidth-10, x + Math.random()*34-17)) + 'px';
        dot.style.setProperty('--drift', Math.round(Math.random()*32-16) + 'px');
        dot.setAttribute('aria-hidden','true');
        stage.append(dot);
        const anim = dot.animate([
          { translate: '0 -42px', opacity: 0 }, { opacity: 1, offset: .3 },
          { translate: dot.style.getPropertyValue('--drift') + ' 2px', opacity: 0 }
        ], { duration: 460 + Math.random()*450, easing: 'ease-in' });
        anim.oncancel = anim.onfinish = () => dot.remove();
      }
    }
  }
  listen(doc, 'input', type, { capture:true });
  listen(doc, 'compositionend', type, { capture:true });
  listen(doc, 'click', ev => {
    if (ev.target.closest?.('[data-markdown-copy]')) notify('code-copied');
    if (ev.target.closest?.('[data-model-picker-list] [role="menuitemradio"]:not([aria-checked="true"])')) notify('model-shift');
  }, { capture:true });
  return {
    apply, notify, avoidDock, previewTask, destroy: release,
    light: rim => rig?.setRimLight(rim),
    play(kind) {
      if (!rig) return false;
      rig.triggerDemo('wake');
      if (kind === 'switch') rig.triggerDemo('campSwitch');
      else if (kind === 'slash') rig.triggerDemo('slash:plan');
      else rig.triggerDemo(kind);
      return true;
    },
    bond: () => rig?.getBondState() || bondCore.readSnapshot(win),
  };
}
