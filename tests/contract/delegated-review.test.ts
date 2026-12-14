import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { mkdtempDisposableSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { AiRoomService } from '@ai-room/runtime';
import type { AgentRunner, PermissionMode, ToolResult } from '@ai-room/contracts';
import { approvalVerdict, delegatedCheck } from '../../packages/runtime/src/delegated-review.ts';

const yes=JSON.stringify({decision:'approve',reason:'任务明确要求订正文案，改动局限于欢迎语，可从检查点恢复。',inScope:true,reversible:true,confident:true});
const seats=[
 {name:'MiniMax',modelId:'minimax-m4',roleId:'minimax',serviceId:'@local/codex'},
 {name:'GLM',modelId:'glm-5.4',roleId:'glm',serviceId:'@local/codex'},
];
const lead='deepseek-v4.1-flash';
const tasks=seats.map((_,i)=>({job:['文案','校对'][i],seat:i+1,after:i?[1]:[],brief:i?'核对标题用词':'修改欢迎页标题',accept:'核实欢迎文案并列明结果'}));
const done=JSON.stringify({status:'done',summary:'文案核对结束。',checks:['检查标题'],openIssues:[],artifacts:[]});
type Call=(name:string,args:Record<string,string>)=>Promise<ToolResult>;
function fixture(t:TestContext,options:{
  review?:(text:string)=>string|Promise<string>;
  path?:string;skipRead?:boolean;content?:string;parallel?:boolean;
  worker?:(call:Call,worker:number)=>Promise<void|string>;
  permission?:PermissionMode;prompt?:string;readOnly?:boolean;
}={}){
  const root=mkdtempDisposableSync(join(tmpdir(),'ai-room-vote-'));
  const project=mkdtempDisposableSync(join(tmpdir(),'ai-room-vote-project-'));
  const path=options.path??'welcome.md';
  const before='# 欢迎烂临\n',after=options.content??'# 欢迎光临\n';
  const write=(text:string)=>writeFileSync(join(project.path,path),text);
  const read=()=>readFileSync(join(project.path,path),'utf-8');
  write(before);
  const calls:{model:string;text:string;tools:readonly string[];native:boolean}[]=[];
  const results:ToolResult[]=[];
  const runner:AgentRunner={kind:'acp:codex',capabilities:()=>({resume:false,cancel:true,streamingToolOutput:false,nativeHarnessTools:false,reportsContext:false}),
    async start(opts){return {
      async prompt({text}){
        const model=opts.modelConfig!.modelId;
        calls.push({model,text,tools:opts.harnessTools,native:!!opts.nativeWorkspaceTools});
        let output=done;
        if(model===lead){
          if(text.includes('主控审批人'))output=options.review?await options.review(text):yes;
          else if(calls.length===1)output=JSON.stringify({reply:'先改欢迎语，再核对。',jobs:tasks.map(job=>options.parallel?{...job,after:[]}:job)});
          else output='已按分工核对';
        }else{
          const binding=opts.toolRuntime!.bind();
          let n=0;
          const call:Call=async(name,args)=>{
            binding.beginModelStep();
            const result=await binding.callTool({callId:'worker_'+(++n),name,args});
            results.push(result);
            return result;
          };
          const i=seats.findIndex(s=>s.modelId===model);
          if(options.worker)output=(await options.worker(call,i))||done;
          else if(i===0&&!options.readOnly){
            if(!options.skipRead)await call('read_workspace_file',{path});
            await call('propose_file_change',{path,content:after});
          }
        }
        opts.emit({type:'text.delta',text:output});
        opts.emit({type:'done',stopReason:'end_turn'});
      },async cancel(){},async dispose(){},engineSessionRef:()=>undefined
    }}
  };
  const s=new AiRoomService({dataDir:root.path,useKeychain:false,runnerFactories:{'acp:codex':()=>runner}});
  t.after(async()=>{await s.close();project.remove();root.remove()});
  s.setDefaultEngine('acp:codex');
  const ws=s.registerWorkspace(project.path);
  const id=s.startLeadTeam({workspaceId:ws.id,prompt:options.prompt||'请分工修改欢迎页标题错别字，然后校对。',engine:'acp:codex',provider:'openai',
    initialPermission:options.permission??'auto-edit',serviceId:'@local/codex',modelId:lead,leadRoleId:'deepseek',
    team:{choices:seats,review:true,readOnly:options.readOnly}}).session.id;
  const detail=()=>s.getSessionDetail(id)!;
  const job=()=>detail().team!.jobs[0];
  const votes=()=>calls.filter(c=>c.text.includes('主控审批人'));
  async function until(check:()=>boolean){
    for(let n=0;n<350;n++){if(check())return;await wait(10)}
    const d=detail();
    assert.fail(JSON.stringify({phase:d.team?.phase,issue:d.team?.issue,jobs:d.team?.jobs.map(x=>[x.status,x.result,x.decisions]),results,
      calls:calls.map(c=>[c.model,c.tools]),errors:d.events.filter(e=>e.eventType==='run_failed').map(e=>e.message)}));
  }
  const approve=async()=>{
    await until(()=>detail().team?.phase==='review');
    const {id:round,revision}=detail().team!;
    s.approveLeadTeam(id,round,revision);
    await until(()=>!!job()?.taskId);
  };
  const idle=()=>until(()=>!!job().status&& !['ready','running','waiting'].includes(job().status!)&&s.activeRunCount===0);
  return {s,id,project,ws,write,read,before,after,calls,results,path,detail,job,votes,approve,until,idle};
}

test('常规代批需要独立的主控审查回合、Broker 落盘和可恢复检查点，不污染主控聊天',async t=>{
  const x=fixture(t);await x.approve();await x.idle();
  assert.equal(x.read(),x.after,JSON.stringify([x.job(),x.results]));
  assert.equal(x.votes().length,1);const vote=x.votes()[0];
  assert.equal(vote.model,lead);assert.deepEqual(vote.tools,[]);assert.equal(vote.native,false);
  assert.match(vote.text,/欢迎烂临/);assert.match(vote.text,/欢迎光临/);
  assert.equal(x.job().decisions?.[0].decision,'approved');
  assert.ok(x.job().decisions?.[0].reviewerRunId);
  assert.ok(!x.detail().messages.some(m=>m.content.includes('"decision"')));
  const child=x.job().taskId!;
  assert.equal(x.s.getSessionDetail(child)!.session.permission,'auto-edit');
  const cp=x.s.listCheckpoints(child)[0];assert.ok(cp);
  x.s.undoCheckpoint(child,cp.id);assert.equal(x.read(),x.before);
});
for(const [name,options,review] of [
  ['登录模块',{path:'auth.ts'},false],['修改项目配置',{path:'package.json'},false],['清空文件',{content:'\n'},false],
  ['未读就改',{skipRead:true},false],['改动收集用户信息',{content:'fetch(userToken)'},false],
  ['主控不能确认',{review:()=>yes.replace('"confident":true','"confident":false')},true],
  ['模型答非所问',{review:()=>'看起来没什么问题'},true],
] as const)test(name+' 不自动写入，主控能看到提案和原因',async t=>{
  const x=fixture(t,options);await x.approve();await x.idle();
  assert.equal(x.read(),x.before);assert.equal(x.votes().length,review?1:0);
  assert.equal(x.job().pendingChanges,1);assert.equal(x.job().decisions?.[0].decision,'ask');
  assert.ok(x.job().decisions![0].reason);
  assert.equal(x.detail().team?.jobs[1].sent,false);
});
test('每次确认和只读分工不得获得代批',async t=>{
  for(const readOnly of [true,false]){
    const x=fixture(t,{readOnly,permission:readOnly?'auto-edit':'ask'});await x.approve();await x.idle();
    assert.equal(x.votes().length,0);assert.equal(x.read(),x.before);
    const child=x.job().taskId!;
    assert.equal(x.s.getSessionDetail(child)!.session.permission,'ask');
    assert.throws(()=>x.s.setSessionPermission(child,'auto-edit'));
    if(readOnly)assert.ok(!x.calls.find(c=>c.model===seats[0].modelId)?.tools.includes('propose_file_change'));
    else assert.equal(x.job().pendingChanges,1);
  }
});
for(const revoke of [true,false])test(revoke?'审查中收回再授权，不能复用之前的签字':'审查期间有人改动文件，拒绝覆盖新内容',async t=>{
  const gate=Promise.withResolvers<string>();
  const x=fixture(t,{review:()=>gate.promise});await x.approve();await x.until(()=>x.votes().length===1);
  try{
    if(revoke){x.s.setSessionPermission(x.id,'ask');x.s.setSessionPermission(x.id,'auto-edit')}
    else x.write('同事刚保存的修改');
  }finally{gate.resolve(yes)}
  await x.idle();assert.equal(x.read(),revoke?x.before:'同事刚保存的修改');
  assert.equal(x.job().decisions?.[0].decision,'ask');assert.equal(x.s.listCheckpoints(x.job().taskId!).length,0);
});
test('无法确信、结构矛盾、命令带额外参数时不准代批',()=>{
  assert.equal(approvalVerdict(yes).allowed,true);
  assert.equal(approvalVerdict(yes.replace('任务明确','无法判断，但任务明确')).allowed,false);
  assert.equal(approvalVerdict('{}').allowed,false);
  for(const reason of ['我拿不准是否要做。','需由用户本人批准。','超出本次授权范围。','无法回滚。','请人工复核。','Not confident this is safe.','确认'.repeat(121)+'有重大风险'])
    assert.equal(approvalVerdict(JSON.stringify({...JSON.parse(yes),reason})).allowed,false,reason);
  for(const reason of ['范围明确，改动可撤销，无重大风险。','已确认，不涉及权限修改，可恢复。'])
    assert.equal(approvalVerdict(JSON.stringify({...JSON.parse(yes),reason})).allowed,true,reason);
  assert.deepEqual(delegatedCheck('node --check src/a.js','.'),['--check','src/a.js']);
  for(const command of ['npm test','node --check ../index.js','node --check index.js && npm test','node --check .env.js','node --check /tmp/a.js'])
    assert.equal(delegatedCheck(command,'.'),undefined);
});

test('两名成员同时递交同一路径，不会排队覆盖上一份修改',async t=>{
  const gate=Promise.withResolvers<string>();
  const x=fixture(t,{parallel:true,review:()=>gate.promise,worker:async(call,i)=>{
    await call('read_workspace_file',{path:'welcome.md'});
    await call('propose_file_change',{path:'welcome.md',content:'版本 '+i});
  }});
  await x.approve();await x.until(()=>x.detail().team!.jobs.every(j=>!!j.pendingChanges));
  gate.resolve(yes);await x.idle();
  assert.equal(x.read(),x.before);
  assert.ok(x.detail().team!.jobs.every(j=>j.decisions?.[0].decision==='ask'));
});
test('不同文件可同时审查，审查完成后再由 Broker 写入各自的目标',async t=>{
  const gate=Promise.withResolvers<string>();
  const x=fixture(t,{parallel:true,review:()=>gate.promise,worker:async(call,i)=>{
    await call('propose_file_change',{path:'welcome-'+i+'.md',content:'欢迎 '+i});
  }});
  await x.approve();await x.until(()=>x.votes().length===2);
  gate.resolve(yes);await x.idle();
  for(const [i,j] of x.detail().team!.jobs.entries()){
    assert.equal(j.decisions?.[0].decision,'approved');
    assert.equal(readFileSync(join(x.project.path,'welcome-'+i+'.md'),'utf8'),'欢迎 '+i);
  }
  assert.equal(new Set(x.detail().team!.jobs.map(j=>j.decisions![0].reviewerRunId)).size,2);
});
test('编辑授权不会变成终端全权。请求给用户，拒绝后命令不会运行', {skip:process.platform!=='darwin'},async t=>{
  const x=fixture(t,{worker:async(call,i)=>{if(!i)await call('run_command',{command:'node --version'})}});
  await x.approve();await x.until(()=>!!x.job().pendingCommands);
  const cmd=x.s.listCommandApprovals(x.job().taskId!)[0];
  assert.equal(x.job().decisions?.[0].decision,'ask');assert.equal(x.votes().length,0);
  assert.throws(()=>x.s.approveCommand(cmd.id,'session'));
  x.s.rejectCommand(cmd.id,'本次不执行');await x.idle();
  assert.equal(x.s.listCommandApprovals(x.job().taskId!)[0].status,'rejected');
});
test('单独同意的工位命令在只读环境中运行，不能绕过文件审批', {skip:process.platform!=='darwin'},async t=>{
  const x=fixture(t,{worker:async(call,i)=>{if(!i)await call('run_command',{command:'printf new > welcome.md'})}});
  await x.approve();await x.until(()=>!!x.job().pendingCommands);
  const cmd=x.s.listCommandApprovals(x.job().taskId!)[0];
  x.s.approveCommand(cmd.id);await x.idle();assert.equal(x.read(),x.before);
  assert.notEqual(x.s.listCommandApprovals(x.job().taskId!)[0].exitCode,0);
});

test('普通文案被指定为本人审批时，跳过主控投票，批准后交付按真实回执核对',async t=>{
  const x=fixture(t,{prompt:'分工把 welcome.md 的错字修好，这份文件必须由我亲自审批。'});
  await x.approve();await x.idle();
  assert.equal(x.read(),x.before);assert.equal(x.votes().length,0);
  const pending=x.job().files?.[0];assert.ok(pending);
  assert.equal(pending.status,'pending');assert.match(x.job().decisions![0].reason,/保留/);
  await x.until(()=>x.detail().messages.some(m=>m.leadNote?.stage==='attention'));
  const pendingSnapshot=x.s.syncSession(x.id,0)!;
  assert.deepEqual(pendingSnapshot.messages.map(m=>m.leadNote?.stage).filter(Boolean),['draft','dispatch','attention']);
  await x.s.approveChangeSet(pending.id);
  await x.until(()=>x.detail().team?.phase==='complete');
  assert.equal(x.read(),x.after);
  assert.equal(x.job().files?.[0].by,'user');
  assert.match(x.job().fileStatus!,/你已批准，已写入/);
  const resumed=x.s.syncSession(x.id,pendingSnapshot.cursor)!;
  assert.equal(resumed.delta,true);
  assert.deepEqual(resumed.messages.map(m=>m.leadNote?.stage),['summary']);
  assert.equal(resumed.messages[0].leadNote?.round,pendingSnapshot.team!.id);
  const receipt=x.detail().messages.at(-1)!.content;
  assert.match(receipt,/你已批准，已写入并核对版本/);
  assert.match(receipt,/成员反馈[\s\S]*GLM · 校对.*文案核对结束/);
  assert.doesNotMatch(receipt,/等待|未写入/);
  assert.equal(x.s.listCheckpoints(x.job().taskId!).length,1);
});
test('人工保留可细分文件，不会把另一份普通改动一并冻结',async t=>{
  const x=fixture(t,{prompt:'处理 welcome.md 的文案；guide.md 保留给我亲自审批。先给我看名单，别开工。'});
  await x.approve();await x.idle();
  assert.deepEqual(x.detail().team?.limits?.ownerFiles,['guide.md']);
  assert.equal(x.read(),x.after);assert.equal(x.votes().length,1);
});
test('用户明确不执行命令，不再要求他逐条拒绝',async t=>{
  const x=fixture(t,{prompt:'分工修改文案，不运行命令。',worker:async(call,i)=>{if(!i)await call('run_command',{command:'node --version'})}});
  await x.approve();await x.idle();
  assert.equal(x.s.listCommandApprovals(x.job().taskId!).length,0);
  assert.equal(x.job().decisions?.[0].decision,'blocked');
  assert.equal(x.votes().length,0);
});
test('审批途中主控收到新增的本人确认要求，旧审查结果失效',async t=>{
  const gate=Promise.withResolvers<string>();
  const x=fixture(t,{review:()=>gate.promise});await x.approve();await x.until(()=>x.votes().length===1);
  try{
    const state=x.detail().team!;
    x.s.replyLeadTeam(x.id,state.id,state.revision,{action:'chat',content:'等等，所有文件都要由我亲自审批。'});
    await x.until(()=>!x.detail().team?.replyState);
  }finally{gate.resolve(yes)}
  await x.idle();
  assert.equal(x.read(),x.before);
  assert.equal(x.job().decisions?.[0].decision,'ask');
});
test('未选全自动的普通目录显示与正式创建相同的默认模式',async t=>{
  const x=fixture(t);
  x.s.updateHarnessSettings({defaultPermission:'full-auto'});
  const view=x.s.previewPermission(x.ws.id,'deepseek');
  assert.equal(view.fullAuto.allowed,false);
  assert.equal(view.configured,'full-auto');
  assert.equal(view.permission,'auto-edit');
  assert.throws(()=>x.s.previewPermission('未授权','deepseek'));
  assert.throws(()=>x.s.setSessionPermission(x.id,'full-auto'),/worktree/);
  await x.until(()=>x.detail().team?.phase==='review');
});

for(const modified of [false,true])test(modified?'返工不能沿用磁盘上已变更的旧版本':'同工位只补验证，原始写入证据跨轮保留，不必重复写入',{skip:process.platform!=='darwin'},async t=>{
  let first=true;
  const x=fixture(t,{parallel:true,worker:async(call,i)=>{
    if(i)return;
    if(first){
      first=false;
      await call('read_workspace_file',{path:'welcome.md'});
      await call('propose_file_change',{path:'welcome.md',content:'# 欢迎光临\n'});
      return JSON.stringify({status:'blocked',summary:'已校订文案，仍需验证',artifacts:['welcome.md']});
    }
    await call('run_command',{command:'node --version'});
    return JSON.stringify({status:'done',summary:'已补做验证，交付物沿用审批版本。',artifacts:['welcome.md']});
  }});
  await x.approve();await x.idle();
  const id=x.job().taskId!;
  const firstRun=x.s.getSessionDetail(id)!.runs[0].id;
  assert.equal(x.read(),x.after);assert.equal(x.job().status,'needs_check');
  if(modified)x.write('另一份内容。\n');
  x.s.reworkDispatch(x.id,id,'保留原文件，只补做版本确认。');
  await x.until(()=>!!x.job().pendingCommands);
  const command=x.s.listCommandApprovals(id)[0];x.s.approveCommand(command.id);
  await x.idle();
  assert.equal(x.s.listCheckpoints(id).length,1);
  assert.equal(x.job().files?.[0].sourceRunId,firstRun);
  assert.equal(x.job().files?.[0].carried,true);
  if(modified){
    assert.equal(x.job().status,'needs_check');
    assert.match(x.detail().team!.issue,/文件版本已变化/);
  }else{
    await x.until(()=>x.detail().team?.phase==='complete');
    assert.equal(x.job().status,'done');
    assert.match(x.detail().messages.at(-1)!.content,/前轮写入，本轮已核对版本/);
  }
});
test('语法检查误拼 echo 时不执行组合命令也不弹卡，必须用新请求确认真正的单条命令',{skip:process.platform!=='darwin'},async t=>{
  const x=fixture(t,{worker:async(call,i)=>{
    if(i)return;
    await call('run_command',{command:'node --check sample.js; echo "exit=$?"'});
    await call('run_command',{command:'node --check sample.js'});
  }});
  writeFileSync(join(x.project.path,'sample.js'),'const x = 4;\n');
  await x.approve();await x.until(()=>!!x.job().pendingCommands);
  const cmds=x.s.listCommandApprovals(x.job().taskId!);
  assert.equal(cmds.length,1);assert.equal(cmds[0].command,'node --check sample.js');
  assert.equal(x.job().decisions![0].decision,'blocked');
  x.s.approveCommand(cmds[0].id);
  await x.idle();assert.equal(x.job().status,'done');
  assert.equal(x.job().decisions![1].commandStatus,'completed');
});
