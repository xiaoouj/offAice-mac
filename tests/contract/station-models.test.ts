import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempDisposableSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AcpRunner, CodexRunner } from '@ai-room/runners';
import { AiRoomService } from '@ai-room/runtime';

test('Codex discovery pages through unused models without opening a thread', async t => {
  const dir=mkdtempDisposableSync(join(tmpdir(),'station-catalog-'));
  t.after(()=>dir.remove());
  const script=join(dir.path,'cli.mjs');
  writeFileSync(script,`
import {createInterface} from 'node:readline';
import {appendFileSync} from 'node:fs';
for await(const line of createInterface({input:process.stdin})){
  const {method,params,id}=JSON.parse(line);
  appendFileSync(process.argv[1]+'.log',method+'\\n');
  if(method==='initialized')continue;
  let result={};
  if(method==='model/list'){
    if(params.includeHidden!==false)process.exit(3);
    result=!params.cursor?{data:[{model:'gpt-astra',isDefault:true},{model:'hidden',hidden:true}],nextCursor:'cursor-2'}:
      {data:[{model:'gpt-astra'},{model:'gpt-6.2-sol',displayName:'Sol',inputModalities:['image'],supportedReasoningEfforts:['high']}],
        nextCursor:process.argv[2]==='loop'?'cursor-2':null};
  }
  console.log(JSON.stringify({id,result}));
}`);
  const runner=(flag:string)=>new CodexRunner({},{command:process.execPath,argsPrefix:[script,flag]});
  const list=await runner('once').listModels();
  assert.deepEqual(list.map(m=>m.id),['gpt-astra','gpt-6.2-sol']);
  assert.equal(list[0].isDefault,true);
  assert.equal(list[1].image,true);
  assert.equal(list[1].reasoning,true);
  assert.equal(readFileSync(script+'.log','utf8'),'initialize\ninitialized\nmodel/list\nmodel/list\n');
  await assert.rejects(runner('loop').listModels(),/分页/);
});

test('station defaults pin the selected connection and switching them preserves non-model role settings', async t => {
  const tmp=mkdtempDisposableSync(join(tmpdir(),'station-role-'));
  const s=new AiRoomService({dataDir:tmp.path,useKeychain:false});
  t.after(async()=>{await s.close();tmp.remove()});
  s.configureProvider({provider:'openai',serviceId:'api',apiKey:'synthetic-r01-key',modelId:'api-default',engine:'builtin-vercel',activate:true});
  s.configureRole('codex',{systemPrompt:'Keep this prompt',defaultPermission:'ask',harnessTools:['read_workspace_file']});
  const bound=s.configureRoleRoute('codex','@local/codex','gpt-6.2-sol');
  assert.equal(bound.engine,'acp:codex');
  assert.equal(bound.serviceId,'@local/codex');
  assert.ok(bound.systemPrompt.includes('Keep this prompt'));
  assert.deepEqual(bound.harnessTools,['read_workspace_file']);
  const project=mkdtempDisposableSync(join(tmpdir(),'station-role-project-'));
  t.after(()=>project.remove());
  const {session}=s.createSession({mode:'manual',workspaceId:s.registerWorkspace(project.path).id,prompt:'test',leadRoleId:'codex',origin:'personal'});
  assert.deepEqual([session.serviceId,session.modelId,session.engine],['@local/codex','gpt-6.2-sol','acp:codex']);
  assert.throws(()=>s.configureRoleRoute('codex','unknown','gpt-6.2-sol'),/已连接/);
  const inherited=s.configureRoleRoute('codex');
  assert.equal(inherited.serviceId,undefined);
  assert.equal(inherited.model,'api-default');
  assert.deepEqual(inherited.harnessTools,['read_workspace_file']);
  assert.equal(s.activeRunCount,0);
});

test('plan changes persist a station and model together and reject mixed routes without modifying the other step', async t => {
  const tmp=mkdtempDisposableSync(join(tmpdir(),'station-plan-'));
  const project=mkdtempDisposableSync(join(tmpdir(),'station-project-'));
  const s=new AiRoomService({dataDir:tmp.path,useKeychain:false});
  t.after(async()=>{await s.close();tmp.remove();project.remove()});
  s.configureProvider({provider:'openai',serviceId:'api',apiKey:'synthetic-r01-key',modelId:'api-default',engine:'builtin-vercel',activate:true});
  s.configureProvider({provider:'openai',serviceId:'local-cli',modelId:'gpt-astra',engine:'acp:codex',activate:false});
  const plan=s.createSession({mode:'auto',prompt:'plan',workspaceId:s.registerWorkspace(project.path).id});
  const step={sessionId:plan.session.id,subtaskId:plan.subtasks[0].id,roleId:'codex',serviceId:'local-cli',modelId:'gpt-6.2-sol'};
  assert.throws(()=>s.configureSubtask({...step,engine:'builtin-vercel'}),/不匹配/);
  assert.throws(()=>s.configureSubtask({...step,provider:'anthropic'}),/不匹配/);
  const result=s.configureSubtask(step);
  assert.deepEqual(result.subtasks.map(i=>[i.serviceId,i.modelId]),[['local-cli','gpt-6.2-sol'],['api','api-default']]);
  assert.equal(result.subtasks[0].engine,'acp:codex');
  assert.equal(s.activeRunCount,0);
});

test('model display preferences survive restart, isolate identical IDs per station and can be reset',async t=>{
  const tmp=mkdtempDisposableSync(join(tmpdir(),'station-prefs-'));
  const open=()=>new AiRoomService({dataDir:tmp.path,useKeychain:false});
  let svc=open();
  t.after(async()=>{await svc.close();tmp.remove()});
  for(const cli of ['codex','claude','gemini','opencode','custom']){
    const pin=cli==='codex';
    svc.updateAppPreferences({modelDisplay:{['@local/'+cli]:{priority:['a','b','a'],hidden:pin?['b']:['a'],onlyPriority:pin}}});
  }
  svc.updateAppPreferences({soundEffects:true});
  await svc.close();
  svc=open();
  const settings=svc.getAppPreferences().modelDisplay!;
  assert.deepEqual(settings['@local/codex'],{priority:['a'],hidden:['b'],onlyPriority:true});
  for(const cli of ['claude','gemini','opencode','custom'])
    assert.deepEqual(settings['@local/'+cli],{priority:['b'],hidden:['a'],onlyPriority:false});
  assert.throws(()=>svc.updateAppPreferences({modelDisplay:{missing:{priority:[],hidden:[],onlyPriority:false}}}),/工位/);
  const reset=svc.updateAppPreferences({modelDisplay:{'@local/codex':{priority:[],hidden:[],onlyPriority:false}}});
  assert.equal(reset.modelDisplay?.['@local/codex'],undefined);
  assert.deepEqual(reset.modelDisplay?.['@local/claude'],settings['@local/claude']);
  assert.ok(reset.soundEffects);
});

for(const kind of ['acp:custom','acp:opencode','acp:gemini','acp:claude'] as const){
  test(kind+' discovers model choices and sends the selection to the bridge before prompting', async t=>{
    const dir=mkdtempDisposableSync(join(tmpdir(),'station-acp-'));
    const script=join(dir.path,'mock.mjs');
    const legacy=kind==='acp:claude'||kind==='acp:custom';
    writeFileSync(script,`
import {createInterface} from 'node:readline';
import {appendFileSync} from 'node:fs';
const opts=currentValue=>[{id:'model-picker',name:'Model',category:'model',type:'select',currentValue,options:[{group:'vendor',name:'Group',options:[{value:'default',name:'D'},{value:'unseen',name:'U'}]}]}];
for await(const line of createInterface({input:process.stdin})){
  const {method,params,id}=JSON.parse(line);
  let result={};
  if(method==='initialize')result={protocolVersion:params.protocolVersion,agentCapabilities:{},authMethods:[]};
  if(method==='session/new')result={sessionId:'station',...(${legacy}?
    {models:{currentModelId:'default',availableModels:[{modelId:'default',name:'D'},{modelId:'unseen',name:'U'}]}}:
    {configOptions:opts('default')})};
  if(method==='session/set_config_option')result={configOptions:opts(params.value)};
  if(method==='session/prompt')result={stopReason:'end_turn'};
  appendFileSync(process.argv[1]+'.log',[method,params?.modelId||params?.value||''].join(':')+'\\n');
  if(id!=null)console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
}`);
    const s=new AiRoomService({dataDir:dir.path,useKeychain:false,runnerFactories:{
      [kind]:()=>new AcpRunner({},{engineKind:kind,command:process.execPath,args:[script]}),
    }});
    t.after(async()=>{await s.close();dir.remove()});
    const sid='@local/'+kind.slice(4),provider=kind==='acp:claude'?'anthropic':'openai';
    const models=await s.listStationModels(sid);
    assert.deepEqual(models.map(row=>row.id),['default','unseen']);
    const log=()=>readFileSync(script+'.log','utf8');
    assert.doesNotMatch(log(),/session\/prompt/);
    s.createSession({mode:'solo',origin:'desk',engine:kind,provider,serviceId:sid,modelId:'unseen',prompt:'test'});
    for(let i=0;i<180&&s.activeRunCount;i++)await new Promise(r=>setTimeout(r,20));
    const change=legacy?'session/set_model:unseen':'session/set_config_option:unseen';
    assert.ok(log().includes(change)&&log().indexOf(change)<log().indexOf('session/prompt'),log());
  });
}
