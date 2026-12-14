import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';

const source=readFileSync(new URL('../../apps/studio/app.js',import.meta.url),'utf8');
const {intent,consider,review,chat,requests,station}=new Function(source.slice(source.indexOf('function cardSeries('),source.indexOf('function seriesPicker('))+
  source.slice(source.indexOf('function spokenGoal('),source.indexOf('function leadRoute('))+
  ';return {intent:collaborationIntent,consider:considerTeam,review:teamReviewIntent,chat:teamAction,requests:roleRequests,station:namedEngine}')();
test('个人助手仅响应明确组队指令，不从反问、否定、转述、引用或普通任务触发',()=>{
  for(const s of ['请分工分析 CRM','请多人协助，只读检查桌面 CRM','请你分工合作只读查一下','我要求分配任务','我要求多人协助','Sol 做前端，Astra 做后端',
    '这件事请多人协作','这次让 Sol 负责前端，其他你安排','组织多 Agent 协作','请分工处理，但先不要派活','/team compare CRM','这次请组队评审'])assert.equal(intent(s),true,s);
  for(const s of ['帮我查一下 CRM','请独立完成，不要分工','我不要求多人协助','请 Sol 负责前端','我不清楚这种 Bot 模式跟 swarm 模式有什么区别。',
    '我想知道如何分工','分工模式是什么','如何让 Sol 负责前端？','请解释多人协作的功能','评审“请分工检查”这句话','如果多人协助，怎么安排？','不要派活','只读核对 offline.js','在材料里写一句「请分工」','> 请组队调查'])assert.equal(intent(s),false,s);
  assert.ok(review('请分工检查离线功能，先看计划'));
  assert.ok(review('请分工处理，但先不要派活'));
  assert.ok(!review('请分工分析 CRM'));
});
test('对同厂商的不同型号可用前后两种语序点名，没有指定的职责仍留给主控',()=>{
  assert.deepEqual(requests('请分工，Sol 做前端，Astra 负责后端，QC 由 Sonnet 验收').map((p:any)=>[p.name,p.job]),
    [['Sol','前端'],['Astra','后端'],['Sonnet','QC']]);
  assert.equal(consider('页面那摊让 MiniMax 盯着，接口给 GLM 把关，DeepSeek 最后挑挑毛病，先把名单给我看。'),true);
  assert.equal(consider('请自己完成，不用分工，即使用 MiniMax 和 GLM 也一样'),false);
});

function executable(a:string,b:string) {
  const start=source.indexOf(a);const stop=source.indexOf(b,start);
  assert.ok(start!==-1&&stop>start);
  return source.slice(start,stop);
}
test('明确组队和讨论组队不同，先看方案或排除某人时不得自动派发',()=>{
  for(const s of ['Sol 做前端，其他你安排','Sol 做前端，后端交给 Astra，QC 你来选',
    '请分工检查离线功能，先看计划','请分工看这个功能能否正常使用','请多人协助，查下离线功能','请分工检查 CRM 的界面','帮我叫上两个人分工','请分工帮我看下 CRM 离线草稿',
    '我要求多人协助，看下这个 CRM 的离线功能有什么问题？','先给我一个分工方案，确认后再派发'])assert.equal(intent(s),true,s);
  for(const s of ['我不清楚这种 boat模式跟那种 swarm模式有什么区别。','我想问个问题，多人协作是怎么回事。','多人协作具体有什么好处',
    '多人协作中的 Bot 和 swarm 有什么区别','比如说，Sol 负责前端，Astra 负责后端，这样才对。','多人协作有些问题',
    '如果让 Sol 做前端，Astra 做后端，怎么样？','我想知道怎么让多人协助','我不想多人协助'])assert.equal(intent(s),false,s);
  for(const s of ['请分工，Sol 当后端，不要让 Astra 做 QC','请分工，QC 别交给 Astra','先给我一个分工方案，确认后再派发'])assert.equal(review(s),true,s);
  const hints=(text:string)=>requests(text).filter((p:any)=>!p.excluded).map((p:any)=>[p.name,p.job]);
  assert.deepEqual(hints('Sol 当后端，不要让 Astra 做 QC'),[['Sol','后端']]);
  assert.deepEqual(hints('QC 不让 Sol 做，QC 由 Astra 验收'),[['Astra','QC']]);
  assert.deepEqual(hints('请分工，引用「Astra 负责后端」，Sol 当 QC 验收'),[['Sol','QC 验收']]);
});
function teamHarness(models:Record<string,string[]>={}) {
  type Request={method:string;payload:any};
  const sent:Request[]=[];
  const studio:any={composeMode:'solo',surface:'personal',view:'home',activeSessionId:null,selectedWorkspaceId:'crm',
    draft:'请多人协助检查离线草稿。让 Sol 做前端，其他你安排。',draftAttachments:[],leadPins:[],leadCharId:'codex',
    characterConfig:{},appPrefs:{modelDisplay:{local:{priority:['gpt-6.2-sol'],hidden:['gpt-hidden']}}},
    providers:{activeService:'local',services:{local:{provider:'openai',engine:'acp:codex',modelId:'gpt-6.3-astra',models:{}}}}};
  const mock={ui:studio,$:()=>null,refreshAll:async()=>{},switchSurface:(s:string)=>{studio.surface=s},
    stage:()=>studio.surface,displayedWorkspaceId:()=>studio.selectedWorkspaceId,normalizeCharId:(id:string)=>id,
    draftProfile:()=>studio.providers.services.local,engineLabel:(id:string)=>id,engineGroup:(s:string)=>s,modeName:()=>'',engineProfileFor:()=>({}),
    rpc:async(method:string,payload:any)=>{
      sent.push({method,payload});
      if(method==='station.models')return (models[payload.serviceId]??['gpt-hidden','gpt-6.2-sol','gpt-6.3-astra']).map(id=>({id}));
      if(method==='team.start')return {session:{id:'made'}};
      throw new Error(method);
    }};
  const make=new Function(...Object.keys(mock),
    executable('const BUILTIN_CHARACTERS','const LEGACY_ROLE_ALIAS')+
    executable('function allCharacters()', 'function matchCharacterForModel(')+
    executable('function modelArtwork(', 'function portraitUrlFor(')+
    executable('const stationCache=', 'function stationPicker(')+
    executable('const endpointKey=', 'function cardCatalog(')+
    executable('function cardSeries(', 'function seriesPicker(')+
    executable('function editionName(', 'function archiveBack(')+
    executable('function draftLeadChar()', 'function contextLimitFor(')+
    executable('function spokenGoal(', 'function leadProgress(')+
    ';return startLeadTeam');
  const start=make(...Object.values(mock));
  return {start,sent,studio};
}
test('助手从一句目标创建分工，候选跟随工位的型号展示，不把工作区附件当成点名', async()=>{
  const {start,sent,studio}=teamHarness();
  await start(studio.draft,studio.draft+'\n附件内容：Astra 负责后端',null);
  assert.deepEqual(sent.map(c=>c.method),['station.models','team.start']);
  const p=sent[1].payload;
  assert.equal(p.workspaceId,'crm');assert.equal(p.modelId,'gpt-6.3-astra');
  assert.deepEqual(p.team.pins,[]);assert.equal(p.team.semantic,true);assert.equal(p.initialPermission,undefined);assert.equal(p.team.review,true);
  assert.deepEqual(p.team.choices.map((s:any)=>s.name),['Sol','Astra']);
  assert.ok(p.team.choices.every((s:any)=>s.serviceId==='local'&&s.roleId==='codex'));
  assert.equal(studio.surface,'personal');assert.equal(studio.activeSessionId,'made');
});
test('主控点名跨工位只发现对应的型号，未手选的跨工位要先给用户核对',async()=>{
  for(const [engine,modelId,name] of [['claude','claude-sonnet-5','Sonnet'],['gemini','gemini-hydrogen','Hydrogen'],
    ['opencode','deepseek-v4','DeepSeek'],['custom','qwen-3','Qwen']]){
    const {studio,sent,start}=teamHarness({bridge:[modelId]});
    const sources=studio.providers.services;
    sources.bridge={provider:'openai',engine:'acp:'+engine,modelId:engine==='claude'?'':modelId,models:{}};
    sources.extra={provider:'openai',engine:'acp:custom',modelId:'another',models:{}};
    const msg='请分工，前端让 Sol，QC 由 '+name+' 验收，后端你安排';
    await start(msg,msg,null);
    assert.deepEqual(sent.map(s=>s.method),['station.models','station.models','team.start']);
    assert.deepEqual(sent[1].payload,{serviceId:'bridge'});
    const {pins,choices,review}=sent[2].payload.team;
    assert.equal(review,true);
    assert.deepEqual(pins,[]);
    assert.ok(choices.some((choice:any)=>choice.serviceId==='bridge'&&choice.modelId===modelId));
    assert.ok(choices.some((choice:any)=>choice.serviceId==='local'&&choice.modelId==='gpt-6.2-sol'));
  }
});
test('隐藏或歧义的跨工位人选不得偷换，明确单人指令不得派发',async()=>{
  for(const duplicate of [false,true]){
    const {studio,sent,start}=teamHarness({bridge:['claude-sonnet-5'],bridge2:['claude-sonnet-6']});
    const bridge={provider:'anthropic',engine:'acp:claude',modelId:'',models:{}};
    studio.providers.services.bridge=bridge;
    if(duplicate)studio.providers.services.bridge2=bridge;
    else studio.appPrefs.modelDisplay.bridge={hidden:['claude-sonnet-5'],priority:[]};
    const msg='请分工，Sonnet 做后端，其他你安排';
    await start(msg,msg,null);
    assert.equal(sent.at(-1)?.method,'team.start');
    assert.match(sent.at(-1)?.payload.team.routingIssue,/多个工位|没有找到/);
    assert.equal(sent.at(-1)?.payload.team.review,true);
    sent.length=0;
    await assert.rejects(start('不要分工','不要分工',null),/单独处理/);
    assert.ok(sent.every(s=>s.method!=='team.start'));
  }
});
test('分工页只展示真实任务，状态、型号、审批和重试操作可区分，模型文本转义',()=>{
  const escape=(s:string)=>String(s??'').replaceAll('<','&lt;').replaceAll('>','&gt;');
  const render=new Function('btn','icon','esc','engineLabel','getCharacter','avatar','inWorkbench','workStatus',
    executable('function leadProgress(','function currentTeamParams(')+';return leadProgress')(
      (label:string)=>label,()=>'',escape,(e:string)=>e,(s:string)=>({id:s,name:s}),()=>'',()=>true,(s:any)=>s.status);
  const session={id:'lead',leadRoleId:'codex',modelId:'astra',status:'planned',engine:'acp:codex'};
  const team:any={goal:'<img src=x>',phase:'review',reason:'拆分环节',readOnly:true,seats:[{roleId:'codex',modelId:'sol',engine:'acp:codex'}],
    jobs:[{seat:1,job:'前端',brief:'查验 A',accept:'截图 A',after:[]},{seat:1,job:'QC',brief:'查验 B',accept:'验收 B',after:[1]}]};
  const view=()=>render({session,team});
  assert.match(view(),/确认并派发/);assert.match(view(),/调整人选和职责/);
  assert.match(view(),/同一型号/);assert.match(view(),/接收 前端/);
  assert.doesNotMatch(view(),/<img src=x>/);
  team.phase='executing';team.jobs[0].taskId='child';team.jobs[0].status='pending_approval';
  assert.match(view(),/查看待审批改动/);assert.match(view(),/data-id="child"/);
  team.phase='summary_error';assert.match(view(),/仅重试汇总/);
});

test('在对话里自然排班、跨句指定工位和联系成员，问进展不会产生派遣',()=>{
  const example='那你先把军团的人跟模型安排好吧。统筹的用的是 Gemini 4neon；后端跟算法用的是 GPT 6.2 sol；前端用的是 MiniMax M4。Gemini 的话，工位用的是他们自己的 agy，其余的都用 Codex。';
  assert.ok(intent(example));
  assert.deepEqual(requests(example).map((p:any)=>[p.job,p.name,station(example,p)]),[
    ['统筹','Gemini 4neon','acp:gemini'],['后端跟算法','GPT 6.2 sol','acp:codex'],['前端','MiniMax M4','acp:codex']]);
  const unstarted={phase:'review'};
  assert.equal(chat(example,unstarted),'interpret');
  assert.equal(chat('你先招呼一下他们看看他们是否都清楚了',unstarted),'interpret');
  assert.equal(chat('先别联系他们',unstarted),'interpret');
  assert.equal(chat('他们开工了吗？',unstarted),'interpret');
  assert.equal(chat('确认派发',unstarted),'send');
  for(const text of ['先问问我范围，不许联系他们。','前两位的活儿掉个个，质检的别动。','让他们各自回一句准备怎么做，别碰项目。','“还没同意”确认派发','你问的是确认派发吗？'])
    assert.equal(chat(text,unstarted),'interpret');
  assert.equal(chat('确认派发吗？',unstarted),'interpret');
  assert.equal(chat('第一位成员把任务完成了吗？',{phase:'executing'}),'chat');
});

test('三厂商按口语点名，岗位、型号和角色图必须一致；普通追问不能触发重排',async()=>{
 const {studio,sent,start}=teamHarness({local:['workbuddy/deepseek-v4.1-flash','workbuddy/minimax-m4','workbuddy/glm-5.4']});
 studio.providers.services.local={provider:'openai',engine:'builtin-vercel',modelId:'workbuddy/deepseek-v4.1-flash',models:{}};
 studio.leadCharId='deepseek';studio.appPrefs.modelDisplay={};
 const msg='请排好分工，前端用 MiniMax M4，后端交给 DeepSeek V4.1 Flash，QC 由 GLM 5.4 验收。';
 await start(msg,msg,null);
 const {pins,choices,routingIssue}=sent.at(-1)!.payload.team;
 assert.equal(routingIssue,'');
 assert.deepEqual(pins,[]);
 assert.deepEqual(choices.map((p:any)=>[p.roleId,p.modelId]),[
   ['minimax','workbuddy/minimax-m4'],['deepseek','workbuddy/deepseek-v4.1-flash'],['glm','workbuddy/glm-5.4']]);
 for(const q of ['你实际跟谁联系过？他们都明确了吗，已经开始做了没？请给我两句话。','MiniMax 负责前端了吗','DeepSeek 做后端是否已经安排好了？','你已经联系他们了吗？','先别去联系他们。'])
   assert.equal(chat(q,{phase:'review'}),'interpret',q);
 assert.equal(chat('前端换成 GLM 5.4，其他不变。',{phase:'review'}),'interpret');
 assert.equal(chat('你先招呼一下他们看看他们是否都清楚了',{phase:'review'}),'interpret');
 assert.equal(chat('你先招呼一下他们看看他们是否都清楚了',{phase:'executing'}),'chat');
});

test('普通聊天一条消息里同时点名、要求仅文字核对和询问业务问题，应生成可确认的排班',()=>{
 const msg='前端用 MiniMax M4，后端交给 GLM 5.4，QC 让 DeepSeek 验收。不要用 GPT 的模型。只做文字核对，不要读取目录和文件，不要修改。已知按钮文案是「保留草稿」，保存设置是 preserve_drafts=true。请判断两者是否一致。给每人一个简单任务，最后由 QC 对照两份结论。先安排好人，别开工。';
 assert.equal(intent(msg),true);
 assert.equal(chat(msg,{phase:'review'}),'interpret');
 assert.deepEqual(requests(msg).map((r:any)=>r.name),['MiniMax M4','GLM 5.4','DeepSeek']);
 assert.equal(intent('MiniMax 负责前端、GLM 负责后端，这样合适吗？'),false);
 assert.equal(intent('你说的是 MiniMax 负责前端、GLM 负责后端吗？'),false);
 for(const text of ['确认开工','就按这份分工开始执行吧。','按刚才的方案派发'])assert.equal(chat(text,{phase:'review'}),'send');
 for(const text of ['确认开工吗？','你怎么没按这个方案派发？','先不要派发','前端用 MiniMax M4，后端交给 GLM，是不是还没有开始？'])assert.notEqual(chat(text,{phase:'review'}),'send');
});

test('验收弹窗沿用原文、分段显示结论，默认提交只关闭弹窗，验收必须显式点击',async()=>{
 const md=new Function(executable('const esc =','const csrfToken =')+';return teamReportMarkdown')();
 const html=md('结论：可以讨论移除。\n\n风险：需要先迁移草稿。\n\n```\n结论：代码内容\n```\n\n回滚：<script>noop</script>');
 assert.match(html,/class="md-h">结论<\/h4><p>可以讨论移除。/);
 assert.match(html,/class="md-h">风险<\/h4>/);
 assert.match(html,/结论：代码内容/);
 assert.doesNotMatch(html,/<script>/);
 const state={activeSessionId:'p',activeDetail:{session:{id:'p'}}};
 const calls:any[]=[];let body='';
 const lead=new Function('ui','rpc','openModal','esc','teamReportMarkdown',
   executable('async function leadAction(','async function leadSubmit(')+';return leadAction')(
   state,async(method:string,args:any)=>{
     calls.push([method,args]);
     return {team:{jobs:[{taskId:'a',job:'架构',status:'done',ready:false,reviewRunId:'r1',reply:'结论：请核对'},
       {taskId:'q',job:'质量验收',status:'waiting',after:[1]}]}};
    },(_title:string,value:string)=>{body=value},(x:string)=>x,md);
 await lead('lead-receipt',{dataset:{id:'a'}});
 assert.match(body,/<form method="dialog"[^>]*>\s*<button type="submit"[^>]+autofocus>暂不验收/);
 assert.match(body,/质量验收.*模型额度/);
 assert.match(body,/<button type="button"[^>]+data-action="lead-confirm-report"[^>]+data-run="r1"/);
 assert.deepEqual(calls,[['session.get',{sessionId:'p'}]]);
 Object.assign(state,{activeSessionId:'a',activeDetail:{session:{id:'a',parentSessionId:'p'}}});
 await lead('lead-receipt',{dataset:{id:'a'}});
 assert.deepEqual(calls[1],['session.get',{sessionId:'p'}]);
});

test('工位摘要不在原文和替换文案中的句号处断开',()=>{
  const headline=new Function(source.slice(source.indexOf('function jobHeadline('),source.indexOf('function leadThread('))+';return jobHeadline')();
  assert.equal(headline('读取 guide.md 原文，仅将“打开导航。”替换为“打开左侧导航。”。其余不变。'),
    '读取 guide.md 原文，仅将“打开导航。”替换为“打开左侧导航。”。');
});

test('同轮汇总后收起过期状态，历史记录、其他分工和正常聊天不会误判',()=>{
  const stages=new Function(source.slice(source.indexOf('function leadMessageStages('),source.indexOf('function renderChatShell('))+';return leadMessageStages')();
  const note=(id:string,stage:string,round='t1')=>({id,role:'assistant',leadNote:{round,stage}});
  const before=[note('a','draft'),note('b','dispatch'),note('c','attention'),{role:'assistant',id:'d',content:'**已完成 2 个岗位的交付**'},note('e','attention','t2')];
  const active=stages(before,{id:'t1',phase:'executing'});
  assert.equal(active.get('a').historical,true);
  assert.equal(active.get('b').historical,false);
  assert.equal(active.get('c').historical,false);
  assert.equal(active.has('d'),false);
  const after=stages([...before,note('f','summary')],{id:'t1',phase:'complete'});
  assert.equal(after.get('c').historical,true);
  assert.equal(after.get('e').historical,false);
  assert.deepEqual(after.get('f'),{label:'交付汇总',historical:false});
});


test('Claude Code 是工位，点名该工位的 DeepSeek 不自动换成内置同名型号或添加 Claude 成员',async()=>{
  const model='workbuddy/deepseek-v4.1-flash';
  for(const text of ['请分工，Claude Code 的 DeepSeek 做后端，其他人你安排','请分工，后端用 Claude Code 跑 DeepSeek，其他你安排']){
    assert.deepEqual(requests(text).map((p:any)=>[p.name,p.job]),[['DeepSeek','后端']]);
    assert.equal(consider('我可以用 Claude Code 的 DeepSeek 聊天吗？'),false);
    const {studio,sent,start}=teamHarness({local:['vendor/minimax-m4',model],'@local/claude':['opus','haiku'],'@gateway/claude':[model]});
    studio.providers.services.local={provider:'openai',engine:'builtin-vercel',modelId:'vendor/minimax-m4',models:{}};
    studio.providers.localStations=Object.fromEntries(['@local/claude','@gateway/claude'].map(id=>[id,
      {id,engine:'acp:claude',provider:'anthropic',modelId:'',models:{},baseUrl:id.startsWith('@gateway/')?'http://127.0.0.1:3425':undefined}]));
    studio.leadCharId='minimax';
    await start(text,text,null);
    const team=sent.at(-1)?.payload.team;
    assert.ok(!team.routingIssue,team.routingIssue);
    assert.equal(team.choices[0].serviceId,'@gateway/claude');
    assert.equal(team.choices[0].roleId,'deepseek');
    assert.equal(team.choices[0].modelId,model);
    assert.ok(!team.choices.some((c:any)=>c.serviceId==='@local/claude'));
    assert.equal(team.review,true);
  }
});

test('临时切换 CLI 型号的立绘只跟随草稿，手动选角、重载和工位直连互不覆盖',()=>{
  const ui:any={leadCharId:'deepseek',appPrefs:{autoMatchCharacter:true},view:'home',characterConfig:{}};
  const prefs:unknown[]=[];
  const {pick,role,remember}=new Function('ui','rememberAppPref',
    executable('const BUILTIN_CHARACTERS','const LEGACY_ROLE_ALIAS')+
    executable('function allCharacters()', 'function matchCharacterForModel(')+
    executable('function cardFamily(', 'function cardCatalog(')+
    executable('function draftLeadChar()', 'function contextLimitFor(')+
    executable('function rememberLeadChar(', 'function rememberSelectedWorkspace(')+
    ';return {pick:chooseDraftModel,role:draftLeadChar,remember:rememberLeadChar}')(ui,(key:string,val:string)=>prefs.push([key,val]));
  const model={provider:'anthropic',engine:'acp:claude',serviceId:'@gateway/claude',modelId:'workbuddy/minimax-m4'};
  pick({...model});
  assert.equal(role(),'minimax');
  assert.equal(ui.leadCharId,'deepseek');
  assert.deepEqual(ui.draftExecution,model);
  assert.deepEqual(prefs,[]);
  ui.draftExecution=null;
  assert.equal(role(),'deepseek');
  pick({...model});
  remember('gemini',true);
  assert.equal(role(),'gemini');
  pick({...model,modelId:'workbuddy/deepseek-v4.1-flash'});
  assert.equal(role(),'deepseek');
  ui.appPrefs.autoMatchCharacter=false;
  pick({...model});
  assert.equal(role(),'gemini');
  ui.view='desk';
  pick({...model});
  assert.equal(ui.desk,'minimax');
  assert.equal(ui.leadCharId,'gemini');
  assert.deepEqual(prefs,[['leadCharId','gemini']]);
});
