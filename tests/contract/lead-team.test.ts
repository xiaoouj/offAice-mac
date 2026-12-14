import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { AiRoomService } from '@ai-room/runtime';
import type { AgentRunner } from '@ai-room/contracts';
import type { LeadRequest } from '../../packages/runtime/src/lead-team.ts';

const choices = ['sol','astra'].map(id=>({roleId:'codex',modelId:'gpt-test-'+id,name:id,serviceId:'@local/codex'}));
const jobs = ['前端','后端','QC'].map((job,i)=>({job,seat:2,brief:'检查'+job+'部分',accept:'给出'+job+'证据',after:i===2?[1,2]:[]}));
const plan=JSON.stringify({reason:'两人先查，最后验收',jobs});
const reply=(summary:string)=>JSON.stringify({status:'done',summary,changedFiles:[],checks:['核对 '+summary],openIssues:[]});
function harness(t:TestContext,generate:(text:string,n:number)=>string|Promise<string>){
  const root=mkdtempDisposableSync(join(tmpdir(),'ai-room-lead-'));
  const calls:{prompt:string;model:string;tools:readonly string[];native:boolean}[]=[];
  const runner:AgentRunner={
    kind:'acp:codex',capabilities:()=>({resume:false,cancel:true,streamingToolOutput:false,nativeHarnessTools:false,reportsContext:false}),
    async start(opts){return {
      async prompt({text}){
        const n=calls.push({prompt:text,model:opts.modelConfig!.modelId,tools:opts.harnessTools,native:!!opts.nativeWorkspaceTools})-1;
        const output=await generate(text,n);
        opts.emit({type:'text.delta',text:output});
        opts.emit({type:'done',stopReason:'end_turn'});
      },async cancel(){},async dispose(){},engineSessionRef:()=>undefined
    }}
  };
  const s=new AiRoomService({dataDir:root.path,useKeychain:false,runnerFactories:{'acp:codex':()=>runner}});
  s.setDefaultEngine('acp:codex');
  t.after(async()=>{await s.close();root.remove()});
  const start=(team:Partial<LeadRequest>={})=>s.startLeadTeam({prompt:'请分工，只读检查桌面 CRM',engine:'acp:codex',provider:'openai',
    serviceId:'@local/codex',modelId:'gpt-test-astra',leadRoleId:'codex',team:{choices,review:false,...team}}).session.id;
  async function until(id:string,check:()=>boolean) {
    for(let n=0;n<300;n++){if(check())return;await wait(10)}
    const d=s.getSessionDetail(id)!;
    assert.fail(JSON.stringify({phase:d.team?.phase,issue:d.team?.issue,status:d.session.status,jobs:d.team?.jobs,errors:d.events.filter(e=>e.eventType==='run_failed'),calls:calls.length}));
  }
  const phase=(id:string,p:string)=>until(id,()=>s.getSessionDetail(id)?.team?.phase===p);
  return {s,calls,start,phase,until};
}

test('主控只拿到候选席位，遵守用户点名，两人并行后 QC 收到两个上游，再由原主控汇总',async t=>{
  const gate=Promise.withResolvers<void>();
  const {s,calls,start,phase,until}=harness(t,async(text,n)=>{
    if(n===0)return plan;
    if(text.includes('本轮岗位：前端')){await Promise.race([gate.promise,wait(4500,undefined,{ref:false})]);return reply('UI_EVIDENCE')}
    if(text.includes('本轮岗位：后端'))return reply('DB_EVIDENCE');
    if(text.includes('本轮岗位：QC'))return reply('QC_EVIDENCE');
    return '合并三份证据后的结论';
  });
  t.after(()=>gate.resolve());
  const id=start({pins:[{seat:1,job:'前端'}]});
  await until(id,()=>calls.length>=3&&s.listDispatchedTasks(id).some(c=>c.title==='后端'&&c.status==='done'));
  assert.equal(calls.length,3);
  assert.equal(calls.find(c=>c.prompt.includes('本轮岗位：前端'))!.model,'gpt-test-sol');
  assert.equal(s.listDispatchedTasks(id).filter(c=>c.status==='pending').length,1);
  const qc=s.listDispatchedTasks(id).find(c=>c.status==='pending')!.taskId;
  assert.equal((await s.directMessage(qc,undefined,'过期的补充')).delivery,'pending');
  const pending=s.pendingDirectives(qc,qc);
  s.replacePendingDirectives(qc,qc,pending.revision,'特别核对重启场景');
  assert.throws(()=>s.replacePendingDirectives(qc,qc,pending.revision,'旧要求'),/已变化/);
  assert.ok(!calls[0].prompt.includes('@local'));
  assert.deepEqual(calls[0].tools,[]);
  assert.ok(calls.slice(1).every(c=>c.tools.includes('complete_task')&&!c.tools.includes('propose_file_change')&&!c.tools.includes('run_command')&&!c.tools.includes('dispatch_task')&&!c.native));
  gate.resolve();
  await phase(id,'complete');
  assert.equal(calls.length,5);
  assert.match(calls[3].prompt,/UI_EVIDENCE/);
  assert.match(calls[3].prompt,/DB_EVIDENCE/);
  assert.match(calls[3].prompt,/特别核对重启场景/);
  assert.doesNotMatch(calls[3].prompt,/过期的补充/);
  assert.throws(()=>s.pendingDirectives(qc,qc),/已开工/);
  assert.match(calls[4].prompt,/QC_EVIDENCE/);
  assert.equal(calls[4].model,'gpt-test-astra');
  assert.deepEqual(calls[4].tools,[]);
  const detail=s.getSessionDetail(id)!;
  assert.equal(detail.runs.length,2);
  assert.deepEqual(detail.messages.map(m=>m.role),['user','assistant','assistant','assistant']);
  assert.match(detail.messages[1].content,/两人先查/);
  assert.match(detail.messages[2].content,/已派发 3 项/);
  assert.equal(detail.messages.at(-1)?.content,'合并三份证据后的结论');
  assert.equal(detail.session.status,'done');
  assert.ok(s.listDispatchedTasks(id).every(row=>s.getSessionDetail(row.taskId)!.session.authority==='worker'));
  assert.equal(s.getProjectBoard().sessions.filter(r=>r.jobTitle).length,3);
  assert.equal(s.syncSession(id,0)?.team?.phase,'complete');
});

test('先看分工不会启动成员，可改岗位和型号。无效依赖或重复确认都不会多派活',async t=>{
  const {s,calls,start,phase}=harness(t,(_,n)=>n===0?plan:n===4?'最终结论':reply('证据'+n));
  const id=start({review:true});
  await phase(id,'review');
  const d=s.getSessionDetail(id)!.team!;
  assert.equal(calls.length,1);
  assert.throws(()=>s.approveLeadTeam(id,d.id,d.revision,[{...jobs[0],after:[2]},jobs[1]]),/编号/);
  assert.equal(s.listDispatchedTasks(id).length,0);
  s.approveLeadTeam(id,d.id,d.revision,[{...jobs[0],job:'交互评审',seat:1},...jobs.slice(1)]);
  assert.throws(()=>s.approveLeadTeam(id,d.id,d.revision),/已派发/);
  await phase(id,'complete');
  assert.ok(calls.some(c=>c.model==='gpt-test-sol'&&c.prompt.includes('本轮岗位：交互评审')));
  assert.equal(calls.length,5);
});

test('主控错误可重排，漏掉指定岗位不得静默派发，拒绝越权子会话再组队',async t=>{
  const {s,start,phase,calls}=harness(t,(_,n)=>n===0?'not-json':n===1?plan:n===2?JSON.stringify({jobs:[{...jobs[0],job:'离线数据'},jobs[1]]}):reply('完成'));
  const id=start({pins:[{seat:1,job:'离线数据'}]});
  await phase(id,'plan_error');
  const retry=()=>{const d=s.getSessionDetail(id)!.team!;s.retryLeadTeam(id,d.id,d.revision)};
  retry();await phase(id,'plan_error');
  assert.match(s.getSessionDetail(id)!.team!.issue,/指定/);
  assert.equal(s.listDispatchedTasks(id).length,0);
  retry();await phase(id,'review');
  const d=s.getSessionDetail(id)!.team!;
  s.approveLeadTeam(id,d.id,d.revision);
  await phase(id,'complete');
  const child=s.listDispatchedTasks(id)[0].taskId;
  assert.throws(()=>s.startLeadTeam({prompt:'请派活',sessionId:child,team:{choices}}),/主控/);
  assert.equal(calls.length,6);
});


test('成员后来补充时不会重复计费或继续沿用过时 QC，用户更新汇总只重跑必要部分',async t=>{
  let summaries=0;
  const {s,calls,start,phase,until}=harness(t,(text,n)=>{
    if(n===0)return plan;
    if(text.includes('所有本次工位现已交付'))return '主控汇总 '+(++summaries);
    return reply('材料'+n);
  });
  const id=start();await phase(id,'complete');
  const first=s.getSessionDetail(id)!.team!;
  const [front,,qc]=first.jobs;
  s.sendChatMessage({sessionId:front.taskId!,content:'更新前端证据'});
  await until(id,()=>s.activeRunCount===0);
  assert.equal(summaries,1);
  assert.equal(s.getSessionDetail(id)?.team?.stale,true);
  assert.ok(s.getSessionDetail(id)?.team?.jobs[2].outdated);
  s.retryLeadTeam(id,first.id,first.revision);
  assert.match(s.getSessionDetail(id)!.team!.issue,/上游/);
  assert.equal(summaries,1);
  s.reworkDispatch(id,qc.taskId!,'复核最新两份交付');
  await phase(id,'complete');
  assert.equal(summaries,2);
  assert.equal(calls.length,8);
  assert.equal(s.getSessionDetail(id)?.team?.stale,false);
  assert.equal(s.getSessionDetail(id)!.session.outputText,'主控汇总 2');
});

test('暂停仅阻止后续调度，继续时按等待关系启动。停止待确认清单后禁止再派',async t=>{
  const gates=[Promise.withResolvers<void>(),Promise.withResolvers<void>()];
  const {s,calls,start,phase,until}=harness(t,async(text,n)=>{
    if(text.startsWith('你是 AI ROOM 的主控'))return plan;
    if(n===1||n===2)await Promise.race([gates[n-1].promise,wait(2700,undefined,{ref:false})]);
    return reply('证据'+n);
  });
  const id=start();
  await until(id,()=>calls.length>=3);
  s.pauseSession(id);
  gates.forEach(g=>g.resolve());
  await until(id,()=>s.activeRunCount===0);
  assert.equal(calls.length,3);
  assert.equal(s.getSessionDetail(id)?.session.status,'paused');
  s.resumeSession(id);
  await phase(id,'complete');
  assert.equal(calls.length,5);
  const second=start({review:true});await phase(second,'review');
  const draft=s.getSessionDetail(second)!.team!;
  s.cancelSession(second);
  assert.throws(()=>s.approveLeadTeam(second,draft.id,draft.revision),/已派发/);
  assert.equal(s.listDispatchedTasks(second).length,0);
});

test('当前主控从普通对话切换为协作仍保留原会话，隐藏型号不进入候选，计划工具无工作区权限',async t=>{
  const {s,calls,phase,until}=harness(t,(txt,n)=>n===0?'上一次讨论':n===1?JSON.stringify({jobs:jobs.map(job=>({...job,seat:1}))}):n===5?'已汇总':reply('证据'));
  const parent=s.createSession({origin:'personal',usePersonalWorkspace:true,prompt:'桌面 CRM',leadRoleId:'codex',
    serviceId:'@local/codex',modelId:'gpt-test-sol',engine:'acp:codex'});
  const id=parent.session.id;
  await until(id,()=>s.getSessionDetail(id)?.session.status==='done');
  s.updateAppPreferences({modelDisplay:{'@local/codex':{priority:[],hidden:['gpt-test-astra'],onlyPriority:false}}});
  assert.throws(()=>s.startLeadTeam({sessionId:id,prompt:'请分工',team:{choices}}),/隐藏/);
  assert.equal(s.getSessionDetail(id)?.messages.length,2);
  s.startLeadTeam({sessionId:id,prompt:'请分工只读检查',team:{choices:choices.slice(0,1),review:false}});
  await phase(id,'complete');
  assert.equal(s.getSessionDetail(id)?.messages.length,6);
  assert.match(calls[1].prompt,/上一次讨论/);
  assert.doesNotMatch(calls[1].prompt,/gpt-test-astra/);
  assert.equal(calls.length,6);
  assert.ok(calls.slice(1).every(c=>c.model==='gpt-test-sol'));
});

function beforeDispatch(s:AiRoomService,id:string,content:string,action:'plan'|'check'|'chat'|'send'='chat'){
  const team=s.getSessionDetail(id)!.team!;
  return s.replyLeadTeam(id,team.id,team.revision,{content,action});
}
test('即使已经选好人并允许自动派发，征求意见仍先回复。聊清楚、拟定人选、本人回信、开工各自独立',async t=>{
  const {s,phase,calls,until}=harness(t,(text)=>{
    if(text.includes('只核对你是否理解'))return text.includes('前端')?'我核对入口和未提交草稿。':'我负责回滚条件。';
    if(text.includes('所有本次工位现已交付'))return '建议先停入口。';
    if(text.includes('你是 AI ROOM 的主控'))return JSON.stringify({reply:'我建议让两人先评估。',reason:'界面和数据分开',jobs:jobs.slice(0,2)});
    if(text.includes('本轮岗位：'))return reply('已查阅');
    return '可以考虑。是否还有没同步的草稿？';
  });
  const goal='网页版已更新，离线功能很少用，能不能把它移除了？';
  const id=s.startLeadTeam({prompt:goal,usePersonalWorkspace:true,serviceId:'@local/codex',provider:'openai',engine:'acp:codex',
    modelId:'gpt-test-astra',team:{choices,pins:[{seat:1,job:'前端'}],review:false}}).session.id;
  await until(id,()=>s.activeRunCount===0);
  let d=s.getSessionDetail(id)!;
  assert.equal(d.team?.phase,'clarify');assert.equal(d.team?.jobs.length,0);
  assert.equal(d.messages.length,2);assert.match(d.messages[1].content,/草稿/);
  assert.equal(s.listDispatchedTasks(id).length,0);
  beforeDispatch(s,id,'我只是评估，只读，没有草稿。');
  await until(id,()=>s.activeRunCount===0);
  beforeDispatch(s,id,'先安排岗位和人选，不开工','plan');
  await phase(id,'review');
  d=s.getSessionDetail(id)!;
  assert.match(calls[2].prompt,/没有草稿/);assert.match(d.messages.at(-1)!.content,/两人先评估/);
  assert.doesNotMatch(d.messages.at(-1)!.content,/"jobs"/);assert.equal(s.listDispatchedTasks(id).length,0);
  assert.equal(d.team?.jobs[0].seat,1);
  const old=d.team!;
  beforeDispatch(s,id,'先招呼一下看他们清楚没','check');
  assert.throws(()=>s.approveLeadTeam(id,old.id,old.revision),/刷新/);
  await phase(id,'review');
  d=s.getSessionDetail(id)!;
  assert.equal(calls.length,5);assert.equal(calls[3].model,'gpt-test-sol');assert.equal(calls[4].model,'gpt-test-astra');
  assert.equal(d.team?.contact?.[0].ok,true);assert.match(d.messages.at(-1)!.content,/2 \/ 2/);
  assert.doesNotMatch(calls[3].prompt,/没有草稿/);
  assert.ok(calls.every(c=>!c.tools.length&&!c.native));assert.equal(s.listDispatchedTasks(id).length,0);
  assert.throws(()=>beforeDispatch(s,id,'可以开工吗？','send'),/核对/);
  beforeDispatch(s,id,'确认派发','send');
  await phase(id,'complete');
  assert.equal(s.listDispatchedTasks(id).length,2);
  const done=s.getSessionDetail(id)!;
  assert.ok(done.team?.jobs.every(j=>j.sent&&j.reply?.includes('已查阅')&&j.instruction?.includes('验收标准')));
});
test('主控默认只拟定分工。成员工作时可单独追问进度，没有增加派发、修改或抢跑汇总',async t=>{
  const gate=Promise.withResolvers<void>();
  t.after(()=>gate.resolve());
  const {s,phase,until,calls,start}=harness(t,async (text,n)=>{
    if(n===0)return JSON.stringify({jobs:jobs.slice(0,2)});
    if(text.includes('用户刚才说'))return '一个岗位仍在处理。';
    if(text.includes('所有本次工位现已交付'))return '收到两份结果';
    if(text.includes('本轮岗位：后端'))await Promise.race([gate.promise,wait(3000,undefined,{ref:false})]);
    return reply('不能覆盖之前的记录');
  });
  const id=start({review:undefined});
  await phase(id,'review');assert.equal(calls.length,1);
  beforeDispatch(s,id,'按这个分工开工','send');
  await until(id,()=>s.getSessionDetail(id)!.team?.jobs[0].ready===true);
  beforeDispatch(s,id,'他们说了什么？');
  await until(id,()=>s.getSessionDetail(id)!.messages.at(-1)?.content==='一个岗位仍在处理。');
  assert.equal(calls.length,4);assert.match(calls[3].prompt,/不能覆盖之前的记录/);
  assert.deepEqual(calls[3].tools,[]);assert.equal(s.getSessionDetail(id)!.session.status,'waiting');
  gate.resolve();await phase(id,'complete');assert.equal(calls.length,5);
});
test('成员回信失败不冒充已接单，保留已回信者，不新建派遣会话',async t=>{
  const {s,start,phase}=harness(t,(_,i)=>i===0?JSON.stringify({jobs:jobs.slice(0,2)}):i===1?'知道了':'');
  const id=start({review:true});
  await phase(id,'review');
  beforeDispatch(s,id,'先问问他们','check');await phase(id,'review');
  const d=s.getSessionDetail(id)!;
  assert.equal(d.team!.contact![0].ok,true);assert.equal(d.team!.contact![1].ok,false);
  assert.match(d.messages.at(-1)!.content,/1 \/ 2/);assert.equal(s.listDispatchedTasks(id).length,0);
});
test('规划模型信息不足时可主动澄清，未执行，不把规划 JSON 当作回复',async t=>{
  const {s,start,phase}=harness(t,()=>JSON.stringify({reply:'先保留本地数据。还有草稿吗？',jobs:[]}));
  const id=start();await phase(id,'clarify');
  assert.equal(s.getSessionDetail(id)?.team?.jobs.length,0);
  assert.match(s.getSessionDetail(id)!.messages.at(-1)!.content,/还有草稿吗/);
  assert.equal(s.listDispatchedTasks(id).length,0);
});

import {teamExclusions,eligibleTeam,requiresReadOnly,allowedForTeam,legacyTeamArt,teamStatusReply} from '../../packages/runtime/src/lead-team.ts';

const teamModels=[
 {name:'MiniMax',modelId:'workbuddy/minimax-m4',roleId:'minimax',serviceId:'@local/codex'},
 {name:'DeepSeek',modelId:'workbuddy/deepseek-v4.1-flash',roleId:'deepseek',serviceId:'@local/codex'},
 {name:'GLM',modelId:'workbuddy/glm-5.4',roleId:'glm',serviceId:'@local/codex'},
];
function otherLead(s:AiRoomService,prompt:string){
 return s.startLeadTeam({prompt,usePersonalWorkspace:true,serviceId:'@local/codex',provider:'openai',engine:'acp:codex',
  modelId:teamModels[1].modelId,leadRoleId:'deepseek',team:{choices:teamModels,review:true,
    pins:jobs.map((j,i)=>({job:j.job,seat:i+1}))}}).session.id;
}
test('三人回信和执行记录独立。追问开工状态读实际回执，既不调用模型也不改验收',async t=>{
 const {s,phase,calls,until}=harness(t,(text,n)=>{
  if(n===0)return plan;
  if(text.includes('只核对你是否理解'))return '了解岗位，资料还需核对';
  if(text.includes('所有本次工位现已交付'))return '已汇总';
  if(text.includes('本轮岗位：'))return reply('证据齐全');
  return '错误答复：无人联系';
 });
 const id=otherLead(s,'请安排三个岗位，只读查看一份说明；别用 GPT 的模型。');
 await phase(id,'review');
 beforeDispatch(s,id,'已经联系过谁？');
 assert.match(s.getSessionDetail(id)!.messages.at(-1)!.content,/还没有联系成员/);
 assert.equal(calls.length,1);
 beforeDispatch(s,id,'招呼一下他们','check');
 await until(id,()=>s.activeRunCount===0&&s.getSessionDetail(id)?.team?.phase==='review');
 const ready=s.getSessionDetail(id)!.team!;
 assert.equal(ready.contact?.[0].instruction,calls[1].prompt);
 assert.deepEqual(calls.slice(1).map(c=>c.model),teamModels.map(x=>x.modelId));
 beforeDispatch(s,id,'你实际跟谁联系过？他们都明确了吗，已经开始做了没？请给我两句话。');
 const status=s.getSessionDetail(id)!.messages.at(-1)!.content;
 assert.match(status,/已收到 MiniMax.*DeepSeek.*GLM.*回信.*没人开工/s);
 assert.equal(calls.length,4);
 assert.equal(s.listDispatchedTasks(id).length,0);
 beforeDispatch(s,id,'确认派发','send');
 await phase(id,'complete');
 const count=calls.length;
 s.sendChatMessage({sessionId:id,content:'他们都已经交付了吗？'});
 const final=s.getSessionDetail(id)!;
 assert.match(final.messages.at(-1)!.content,/已交付，未验收/);
 assert.equal(final.team!.jobs.filter(x=>x.accepted).length,0);
 assert.equal(calls.length,count);
 assert.ok(calls.every(c=>teamModels.some(x=>x.modelId===c.model)));
});
test('只读限制来自对话补充时，原草案不能继续派发；持久重拟后没有写入和命令工具',async t=>{
 const {s,phase,calls,until}=harness(t,(text)=>{
   if(text.includes('你是 AI ROOM 的主控'))return plan;
   if(text.includes('本轮岗位：'))return reply('检查完成');
   return '已了解';
 });
 const id=otherLead(s,'安排三人重构页面');
 await phase(id,'review');
 const old=s.getSessionDetail(id)!.team!;
 assert.equal(old.readOnly,false);
 beforeDispatch(s,id,'先别改，不做任何修改，只读评估。');
 await until(id,()=>!s.activeRunCount);
 assert.equal(s.getSessionDetail(id)!.team!.phase,'clarify');
 assert.throws(()=>s.approveLeadTeam(id,old.id,old.revision),/已修改/);
 beforeDispatch(s,id,'按最新要求重新安排','plan');
 await phase(id,'review');
 assert.ok(s.getSessionDetail(id)!.team!.readOnly);
 beforeDispatch(s,id,'确认派发','send');
 await phase(id,'complete');
 assert.ok(calls.filter(c=>c.prompt.includes('本轮岗位')).every(c=>!c.native&&!c.tools.some(t=>['run_command','propose_file_change'].includes(t))));
});
test('成员排除在重排后仍有效，禁止隐式路由替换，权限限制跨自然语言补充生效',()=>{
 const excluded=teamExclusions([],'你都别用 gpt 的模型，用别家的来测试');
 assert.deepEqual(excluded,['gpt']);
 const seats=[choices[0],...teamModels].map(c=>({...c,provider:'openai' as const,engine:'acp:codex' as const}));
 const result=eligibleTeam(seats,[{job:'QC',seat:4}],excluded);
 assert.equal(result.seats.length,3);
 assert.equal(result.pins[0].seat,3);
 assert.ok(eligibleTeam(seats,[{job:'前端',seat:1}],excluded).issue);
 assert.equal(allowedForTeam({modelId:'group/cheap-first',name:'分组'},excluded),false);
 assert.deepEqual(teamExclusions(excluded,'还有个要求，只读'),excluded);
 assert.deepEqual(teamExclusions(excluded,'现在允许使用 GPT'),[]);
 assert.deepEqual(teamExclusions([],'请解释“别用 GLM”这句话的意思。'),[]);
 for(const text of ['我只想确认一下风险，不改文件','只做评估','不要执行任何修改','别动代码','read-only'])assert.ok(requiresReadOnly(text),text);
});
test('主控返回自然语言澄清时显示原话，不把文字当成分工指令',async t=>{
 const {s,calls,phase}=harness(t,()=> '请明确需要验证的是入口，还是本地缓存？');
 const id=otherLead(s,'请分工梳理离线功能');
 await phase(id,'clarify');
 assert.match(s.getSessionDetail(id)!.messages.at(-1)!.content,/需要验证的是入口/);
 assert.equal(s.listDispatchedTasks(id).length,0);assert.equal(calls.length,1);
});

test('普通输入框点名并要求纯文字核对时，不授予任何文件工具，也无需选择目录',async t=>{
 const {s,phase,calls}=harness(t,(text,n)=>{
  if(n===0)return JSON.stringify({reply:'已经排好三位，等待确认。',jobs:jobs.map(j=>({...j,brief:'岗位称呼：'+j.job+'。只核对给出的两段文字'}))});
  if(text.includes('只核对你是否理解'))return '收到，仅核对文字。';
  return text.includes('所有本次工位现已交付')?'一致':reply('一致');
 });
 const id=otherLead(s,'前端用 MiniMax M4，后端交给 GLM 5.4，QC 让 DeepSeek 验收。不要用 GPT 的模型。只做文字核对，不要读取目录和文件，不要修改。已知按钮文案是「保留草稿」，保存设置是 preserve_drafts=true。请判断两者是否一致。给每人一个简单任务，最后由 QC 对照两份结论。先安排好人，别开工。');
 await phase(id,'review');
 const draft=s.getSessionDetail(id)!;
 assert.ok(draft.team?.textOnly);
 assert.equal(draft.team?.jobs[0].brief,'只核对给出的两段文字');
 assert.equal(calls.length,1);
 assert.equal(s.listDispatchedTasks(id).length,0);
 beforeDispatch(s,id,'先联系三人','check');await phase(id,'review');
 beforeDispatch(s,id,'按刚才的方案派发','send');
 await phase(id,'complete');
 assert.equal(calls.length,8);
 assert.ok(calls.every(c=>!c.native&&c.tools.every(t=>['complete_task','report_progress','get_task'].includes(t))));
 assert.equal(s.getSessionDetail(id)?.team?.jobs.filter(x=>x.ready).length,3);
});

test('旧卡面按 MiniMax 实际型号呈现，不覆盖自定义角色和原工位身份',()=>{
 assert.equal(legacyTeamArt('ernie','auto/minimax-m4'),'minimax');
 assert.equal(legacyTeamArt('deepseek','workbuddy/MiniMax-M4'),'minimax');
 assert.equal(legacyTeamArt('user-editor','auto/minimax-m4'),undefined);
 assert.equal(legacyTeamArt('ernie','auto/ernie-5.5'),undefined);
 assert.equal(legacyTeamArt('ernie','group/cheap-first'),undefined);
});

test('只有未核对的岗位阻塞 QC，不接受过期弹窗，不重复启动或提前验收',async t=>{
 const {s,phase,until,calls}=harness(t,(text,n)=>{
   if(n===0)return plan;
   if(text.includes('本轮岗位：后端'))return '已核实一处待确认的数据字段。';
   if(text.includes('本轮岗位：'))return reply('按要求完成');
   return '主控已核对';
 });
 const id=otherLead(s,'请安排三人分工，只读查看，先给我过目。');
 await phase(id,'review');
 beforeDispatch(s,id,'确认派发','send');
 await until(id,()=>!s.activeRunCount&&!!s.getSessionDetail(id)?.team?.issue);
 const d=s.getSessionDetail(id)!, team=d.team!;
 const [front,back,qc]=team.jobs;
 assert.ok(front.ready);assert.ok(!back.ready);
 assert.equal(d.session.teamBlocked,true);
 assert.equal(s.listSessions().find(x=>x.id===id)?.teamBlocked,true);
 const rows=s.getProjectBoard().sessions;
 assert.equal(rows.find(x=>x.id===front.taskId)?.teamDelivery,'submitted');
 assert.equal(rows.find(x=>x.id===back.taskId)?.teamDelivery,'review');
 assert.equal(s.getSessionDetail(back.taskId!)?.session.teamDelivery,'review');
 assert.equal(qc.waitingFor,'等待核对后端的文字交付');
 assert.equal(s.listDispatchBoard(id).find(x=>x.taskId===qc.taskId)?.waitingFor,qc.waitingFor);
 assert.ok(teamStatusReply(team,d.session.status).includes(qc.waitingFor!));
 assert.doesNotMatch(teamStatusReply(team,d.session.status),/等待前端/);
 assert.ok(back.reviewRunId);
 assert.throws(()=>s.acceptDispatchFromBoard(id,back.taskId!,{expectedRunId:'older'}),/交付已更新/);
 assert.equal(s.getSessionDetail(qc.taskId!)?.runs.length,0);
 assert.equal(calls.length,3);
 s.acceptDispatchFromBoard(id,back.taskId!,{expectedRunId:back.reviewRunId});
 await phase(id,'complete');
 assert.equal(s.getSessionDetail(qc.taskId!)?.runs.length,1);
 assert.equal(s.getSessionDetail(back.taskId!)?.session.teamDelivery,'accepted');
 assert.equal(s.getSessionDetail(id)!.session.teamBlocked,false);
 assert.equal(calls.length,5);
});

test('口语排班由所选主控结合历史判定，席位编号和岗位顺序分别校验，查进度不启动成员',async t=>{
  const position=jobs.map((j,i)=>({...j,seat:i+1}));
  const prompts:string[]=[];
  const {s,until,calls}=harness(t,(text,i)=>{
    prompts.push(text);
    if(!i)return JSON.stringify({intent:'plan',reply:'先并行核对，再交叉验证。',scope:'edit',jobs:position,reason:'质检需要两个上游'});
    if(i===1)return JSON.stringify({intent:'reassign',seats:[3,2,1],reply:'可以把这两个人换一下。',reason:'保留中间人和分工'});
    if(i===2)return JSON.stringify({intent:'status',reply:'都已经到岗。',reason:'读取回执'});
    if(i===3)return JSON.stringify({intent:'discuss',reply:'这次只核对。',reason:'调整范围'});
    throw new Error('不得调用任何成员');
  });
  const prompt='给三人安排工作，先拟名单，改界面和接口，最后质检。';
  const id=s.startLeadTeam({prompt,usePersonalWorkspace:true,serviceId:'@local/codex',provider:'openai',engine:'acp:codex',
    modelId:teamModels[1].modelId,leadRoleId:'deepseek',team:{semantic:true,choices:teamModels,review:true}}).session.id;
  const get=()=>s.getSessionDetail(id)!;
  const ready=()=>until(id,()=>!get().team?.replyState&&s.activeRunCount===0);
  const send=async(content:string)=>{const team=get().team!;s.replyLeadTeam(id,team.id,team.revision,{action:'interpret',content});await ready()};
  await ready();assert.equal(get().team?.phase,'review');
  await send('头尾两个换个位置，中间别动。');
  assert.deepEqual(get().team?.jobs.map(j=>[j.job,j.seat]),[['前端',3],['后端',2],['QC',1]]);
  assert.deepEqual(get().team?.jobs.at(-1)?.after,[1,2]);
  assert.match(prompts[1],/头尾两个/);assert.match(prompts[1],/给三人安排/);assert.match(prompts[1],/质检|QC/);
  await send('他们都知道了没？');
  assert.doesNotMatch(get().messages.at(-1)!.content,/都已经到岗/);
  assert.equal(s.listDispatchedTasks(id).length,0);
  await send('我改变主意了，只读评估。');
  assert.equal(get().team?.phase,'clarify');assert.equal(get().team?.readOnly,true);
  assert.throws(()=>s.approveLeadTeam(id,get().team!.id,get().team!.revision));
  assert.equal(calls.length,4);
  assert.ok(calls.every(c=>c.model===teamModels[1].modelId&&!c.native&&!c.tools.length));
});
test('模型误报联络意图时，否定、转述和单独点名不会变成群发',async t=>{
  const content=['先问问我范围，不准去联系他们。','只找 GLM 确认自己明不明白。','同事说让你通知大家，我还没同意。'];
  const {s,until,calls}=harness(t,(_,n)=>JSON.stringify(n===0?
    {intent:'plan',reply:'先列出人选。',scope:'read',jobs:jobs.map((j,i)=>({...j,seat:i+1}))}:
    {intent:'check',reply:'我联系了所有成员。',quote:content[n-1]}));
  const id=s.startLeadTeam({prompt:'分工评估，先给我名单。',usePersonalWorkspace:true,serviceId:'@local/codex',provider:'openai',
    engine:'acp:codex',modelId:teamModels[1].modelId,leadRoleId:'deepseek',team:{semantic:true,choices:teamModels}}).session.id;
  const ready=()=>until(id,()=>!s.getSessionDetail(id)?.team?.replyState&&s.activeRunCount===0);
  await ready();
  for(const text of content){
    const current=s.getSessionDetail(id)!.team!;
    s.replyLeadTeam(id,current.id,current.revision,{action:'interpret',content:text});await ready();
    assert.equal(s.getSessionDetail(id)?.team?.contact,undefined);
    assert.match(s.getSessionDetail(id)!.messages.at(-1)!.content,/没有联系/);
  }
  assert.equal(calls.length,4);assert.equal(s.listDispatchedTasks(id).length,0);
});
