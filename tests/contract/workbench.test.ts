import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

import { createRequire } from 'node:module';
import { transformSync } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SidebarData } from '../../apps/workbench/src/Workbench.tsx';

const tsx = readFileSync(new URL('../../apps/workbench/src/Workbench.tsx', import.meta.url), 'utf8');
const compiled = transformSync(tsx, {loader:'tsx', format:'cjs', jsx:'automatic'});
const { Sidebar, Overview } = runInNewContext(compiled.code+';module.exports', {
  require:createRequire(import.meta.url), module:{exports:{}},
}) as typeof import('../../apps/workbench/src/Workbench.tsx');

const source = readFileSync(new URL('../../apps/studio/app.js', import.meta.url), 'utf8');
const logic = source.slice(source.indexOf('const engineLabels ='),source.indexOf('const modeLabels ='))
  + source.slice(source.indexOf('const engineLabel ='),source.indexOf('function draftProfile()'))
  + source.slice(source.indexOf('const surfaces ='), source.indexOf('function openBenchComposer('));

function workbench() {
  const ui = {
    surface: 'personal', view: 'session', activeSessionId: 'assistant', draft: 'assistant draft',
    draftAttachments: ['private'], inspectorTab: 'files', sessionQuery: '', benchStep: '',
    workspaces: [], folded: new Set<string>(), expandedMembers: new Set<string>(),
    providers: { services: { id1: {name:'One',engine:'pi'}, id2: {name:'Two',engine:'vercel'} } },
    sessions: [
      {id:'assistant',mode:'solo',origin:'personal',workspaceId:'p'},
      {id:'team',mode:'auto',origin:'office',workspaceId:'p',serviceId:'id1'},
      {id:'direct',mode:'solo',origin:'desk',workspaceId:'q',serviceId:'id2',engine:'vercel',leadRoleId:'other'},
    ],
    assignments: [
      {id:'draft',sessionId:'team',serviceId:'id1',engine:'acp:codex',roleId:'fable',status:'done'},
      {id:'review',dependsOnSubtaskId:'draft',sessionId:'team',serviceId:'id2',engine:'vercel',roleId:'ernie',status:'running'},
    ],
  };
  const helpers = runInNewContext(logic+'\n({ switchSurface,workbenchGroups,focusStep,sidebarData })', {
    ui, refreshVersion:0, stage:()=>ui.surface,
    getCharacter:(id:string)=>({id,name:id}), workspaceName:()=> '同名项目',
    deskStage:(step:{dependsOnSubtaskId:string})=>step.dependsOnSubtaskId ? '复核' : '初稿',
    avatarUrlFor:()=>'/avatar.png', rooms:{}, statusLabels:{},
  }) as {
    switchSurface:(id:string)=>void;
    workbenchGroups:()=>Array<{ws:string;name:string;members:Map<string,{tasks:Array<{session:{id:string};step?:{id:string}}>}>}>;
    sidebarData:(groups:unknown)=>SidebarData;
    focusStep:(detail:unknown)=>{id:string};
  };
  const renderOfficeSidebar = () => renderToStaticMarkup(createElement(Sidebar, helpers.sidebarData(helpers.workbenchGroups())));
  return {ui,...helpers,renderOfficeSidebar};
}

test('assistant and workbench keep independent drafts, files and selection', () => {
  const {ui,switchSurface} = workbench();
  switchSurface('office');
  assert.equal(ui.view,'office');
  assert.equal(ui.draftAttachments.length,0);
  assert.equal(ui.draft,'');
  Object.assign(ui,{view:'session',draft:'worker draft',activeSessionId:'direct',inspectorTab:'team'});
  switchSurface('personal');
  assert.equal(ui.activeSessionId,'assistant');
  assert.equal(ui.draft,'assistant draft');
  assert.deepEqual(ui.draftAttachments,['private']);
  assert.equal(ui.inspectorTab,'files');
  switchSurface('office');
  assert.equal(ui.activeSessionId,'direct');
  assert.equal(ui.draft,'worker draft');
  assert.equal(ui.inspectorTab,'team');
});

test('project tree combines stations, keeps distinct workspace IDs and opens the right step', () => {
  const {ui,workbenchGroups,renderOfficeSidebar} = workbench();
  const [one,two] = workbenchGroups();
  assert.equal(one.name,two.name);
  assert.equal(one.ws,'p');
  assert.equal(two.ws,'q');
  assert.deepEqual([...one.members.keys()],['fable','ernie']);
  assert.equal(one.members.get('fable')!.tasks[0].step?.id,'draft');
  assert.equal(two.members.get('other')!.tasks[0].session.id,'direct');
  const html = renderOfficeSidebar();
  assert.match(html,/data-workspace="p"/);
  assert.match(html,/data-step="draft".*<strong>fable<\/strong><small>Codex · 初稿/s);
  assert.match(html,/data-step="review".*<strong>ernie<\/strong><small>内置引擎 · 复核/s);
  assert.doesNotMatch(html,/data-id="assistant"|wb-connector/);
  for (const query of ['ERNIE','复核','内置引擎','轻量','Two']) {
    ui.sessionQuery = query;
    assert.deepEqual([...workbenchGroups()[0].members.keys()],['ernie']);
  }
});

test('multiple tasks for one member expand with individual stations and session IDs', () => {
  const {ui,workbenchGroups,renderOfficeSidebar} = workbench();
  Object.assign(ui.sessions[2], {workspaceId:'staging',projectWorkspaceId:'p',leadRoleId:'fable',title:'写报告'});
  assert.equal(workbenchGroups().length,1);
  assert.equal(workbenchGroups()[0].members.get('fable')!.tasks.length,2);
  assert.match(renderOfficeSidebar(),/data-action="toggle-member"/);
  ui.expandedMembers.add(JSON.stringify(['p','fable']));
  const html = renderOfficeSidebar();
  assert.match(html,/data-id="direct".*<strong>写报告<\/strong><small>内置引擎 · 直连/s);
  assert.match(html,/Codex · 初稿/);
  ui.folded.add(JSON.stringify(['project','p',false]));
  assert.doesNotMatch(renderOfficeSidebar(),/data-action="bench-task"/);
  ui.sessionQuery = '写报告';
  assert.match(renderOfficeSidebar(),/data-id="direct"/);
  Object.assign(ui.sessions[2],{workspaceId:null,projectWorkspaceId:null});
  assert.match(renderOfficeSidebar(),/无目录对话.*data-workspace=""/s);
});

test('work record follows the active desk unless the user chose another one', () => {
  const {ui,focusStep} = workbench();
  const detail = {subtasks:ui.assignments,runs:[{subtaskId:'review'}]};
  assert.equal(focusStep(detail).id,'review');
  ui.benchStep = 'draft';
  assert.equal(focusStep(detail).id,'draft');
  ui.benchStep = 'some-other-session';
  assert.equal(focusStep(detail).id,'review');
});

test('React overview renders task names as text and keeps navigation actions', () => {
  const html = renderToStaticMarkup(createElement(Overview, {
    roster:[], projects:[{ws:'p',name:'Project',sessions:[{
      id:'desk',title:'<b>user content</b>',people:[],subtitle:'Codex',bucket:'settled',status:'done',label:'已完成',
    }]}],
  }));
  assert.match(html,/&lt;b&gt;user content&lt;\/b&gt;/);
  assert.match(html,/data-action="bench-task" data-id="desk"/);
  assert.match(html,/data-action="new-task" data-id="auto"/);
});

test('切换工位后其他成员仍以自己的实际进度、依赖和卡面呈现',()=>{
 const {workState,workStatus}=runInNewContext(logic+'\n({workStatus,workState})',{statusLabels:{}});
 const current={id:'current',status:'done',teamDelivery:'submitted'};
 const blocked={id:'lead',teamPhase:'executing',status:'waiting',teamBlocked:true};
 const review={id:'architecture',parentSessionId:'lead',status:'done',teamDelivery:'review'};
 const qc={id:'qc',parentSessionId:'lead',status:'waiting',dispatchDependsOn:'architecture'};
 assert.equal(workStatus(current,current),'已交付');
 assert.equal(workStatus(blocked,current),'待核对');
 assert.equal(workStatus({...blocked,teamBlocked:false},current),'团队执行中');
 assert.equal(workStatus(review,current),'待核对');
 assert.equal(workStatus(qc,current),'等待上游');
 assert.equal(workState(review),'needs_check');
 const {ui,renderOfficeSidebar}=workbench();
 Object.assign(ui.sessions[2],{leadRoleId:'ernie',displayRoleId:'minimax',modelId:'auto/minimax-m4',teamDelivery:'submitted'});
 const html=renderOfficeSidebar();
 assert.match(html,/minimax/);
 assert.match(html,/auto\/minimax-m4 · 已交付/);
});
