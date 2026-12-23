import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {nextDelivery} from '../src/shared/follow-up';
import {Engine} from '../src/backend/engine';
import {modelChoices} from '../src/shared/executor-config';
import type {Adapter} from '../src/shared/types';
import {parsePlan} from '../src/backend/r1';
import type {R1Card,R1Index,R1Job} from '../src/shared/r1';

async function setup(steer?: (text:string)=>Promise<boolean>){
  const data=await mkdtemp(path.join(os.tmpdir(),'airoom-r1-'));
  const log:{input:string;member?:string;session:string;write:boolean}[]=[];
  let release:(()=>void)|undefined;
  const fixture:Adapter={
    steer,
    async probe(){return {id:'codex',name:'Fixture',available:true,runtimeReady:true,auth:'subscription',detail:'Fixture',capabilities:{steer:!!steer,cancel:'native',streaming:true,write:true,history:true}};},
    async start(ctx){
      const input=ctx.run.input;
      log.push({input,member:ctx.session.memberId,session:ctx.session.id,write:ctx.session.writeMode});
      ctx.markDelivery('sent');
      if(input.includes('hold-test'))await new Promise<void>(r=>{release=r;});
      const output=input.startsWith('[AIROOM R1 · 分配任务]')?'{"jobs":[{"worker":1,"task":"验证协议"},{"worker":2,"task":"核对成本"}]}':'answer-'+log.length;
      ctx.emit('delta',output);ctx.markDelivery('confirmed');return {summary:''};
    },
    async stop(){release?.();}
  };
  const engine=new Engine(data,()=>{},()=>{},()=>fixture);
  const members:string[]=[];
  for(const name of ['Alpha','Bravo','Charlie','Delta'])members.push((await engine.invoke('team.save',{member:{name,executor:'codex'}}) as {id:string}).id);
  await engine.probe('codex');
  const call=<T=unknown>(method:string,p:object={})=>engine.invoke(method,p) as Promise<T>;
  const wait=async(check:()=>Promise<boolean>)=>{const end=Date.now()+10000;while(!(await check())){assert.ok(Date.now()<end,'timeout');await new Promise(r=>setTimeout(r,16));}};
  const job=async(id:string)=>{const read=()=>call<R1Job>('r1.get',{id});await wait(async()=>(await read()).status!=='working');return read();};
  const close=async()=>{release?.();await engine.close();await rm(data,{recursive:true,force:true});};
  return {engine,call,log,members,job,wait,close,finish:()=>release?.()};
}

test('R1 round trip to exact desk, spare recipient, no model on file, no duplicate on replay',async()=>{
 const {call,log,members,wait,close}=await setup();
 try{
  const [owner,other]=members;
  const first=await call<{id:string}>('desk.topic',{memberId:owner,title:'原工位'});
  await call('desk.topic',{memberId:owner,title:'另一个话题'});
  const draft={id:randomUUID(),title:'会议纪要',material:'结论 123',source:'圆桌',memberId:owner,deskId:first.id,action:'save'};
  const saved=await call<R1Card>('r1.deliver',draft);
  assert.equal(saved.state,'saved');assert.equal(saved.deskId,first.id);assert.equal(log.length,0);
  await assert.rejects(call('r1.deliver',{...draft,id:randomUUID(),memberId:other}),/不属于/);
  const send={...draft,id:randomUUID(),action:'send',goal:'核对并执行'};
  const result=await call<R1Card>('r1.deliver',send);
  await wait(async()=>log.length===1);
  assert.equal(result.state,'sent');assert.equal('desk-topic-'+log[0].session,first.id);assert.match(log[0].input,/结论 123/);
  await call('r1.deliver',send);assert.equal(log.length,1);
  const next=await call<R1Card>('r1.deliver',{...draft,id:randomUUID(),deskId:'',newTopic:true,memberId:other});
  assert.notEqual(next.deskId,first.id);assert.equal(log.length,1);
  assert.equal((await call<R1Index>('r1.list')).cards.length,3);
 }finally{await close();}
});
test('R1 autonomous opinions are isolated until the cross review',async()=>{
 const {call,log,members,job,close}=await setup();
 try{
  const id=randomUUID();
  await call('r1.launch',{id,memberIds:members.slice(0,3),mode:'swarm',goal:'审议可行性'});
  const done=await job(id);assert.equal(done.status,'done',done.error||'协作失败');
  assert.equal(log.length,6);assert.equal(new Set(log.map(l=>l.session)).size,6);assert.ok(log.every(l=>!l.write));
  assert.ok(log.slice(0,3).every(l=>!l.input.includes('answer-')));
  assert.ok(log.slice(3).every(l=>[1,2,3].every(n=>l.input.includes('answer-'+n))&&!l.input.includes('answer-4')));
  assert.equal(done.leadId,undefined);
 }finally{await close();}
});
test('R1 leadership belongs to the selected member for one job only',async()=>{
 const {call,log,members,job,close}=await setup();
 try{
  const [a,b,c]=members;
  for(const leader of [b,c]){
    const id=randomUUID();
    await call('r1.launch',{id,memberIds:[a,b,c],mode:'lead',leadId:leader,goal:'评估方案'});
    const done=await job(id);assert.equal(done.status,'done',done.error||'协作失败');
    assert.deepEqual(log.slice(-4).map(l=>l.member),[leader,a,leader===b?c:b,leader]);
    assert.ok(log.at(-1)?.input.includes('核对成本'));
  }
  await assert.rejects(call('r1.launch',{id:randomUUID(),memberIds:[a,b],mode:'lead',leadId:c,goal:'bad'}),/负责人/);
  assert.throws(()=>parsePlan('{"jobs":[{"worker":1,"task":"x"},{"worker":1,"task":"y"}]}',2),/未向/);
 }finally{await close();}
});
test('R1 stop cancels pending handoffs and never schedules the next reviewer',async()=>{
 const {call,log,members,job,wait,close}=await setup();
 try{
  const id=randomUUID();await call('r1.launch',{id,memberIds:members,mode:'swarm',goal:'hold-test'});
  await wait(async()=>log.length===1);await call('r1.stop',{id});
  assert.equal((await job(id)).status,'stopped');assert.equal(log.length,1);
 }finally{await close();}
});

import {DatabaseSync} from 'node:sqlite';
import {readFile} from 'node:fs/promises';
import {betaMaterial} from '../src/backend/r1-beta';
import {normalizeMember} from '../src/shared/defaults';

test('Beta material picker reads public text on request and leaves the source intact',async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'r1-reader-'));
 try{
  const file=path.join(dir,'airoom.sqlite'),db=new DatabaseSync(file);
  db.exec('CREATE TABLE entities(entity TEXT,id TEXT,value TEXT,PRIMARY KEY(entity,id))');
  const put=(entity:string,id:string,v:object)=>db.prepare('INSERT INTO entities VALUES(?,?,?)').run(entity,id,JSON.stringify(v));
  put('roundtable_topics','r',{title:'试验圆桌',confirmedConclusionId:'c',conclusion:{id:'c',body:'通过。'}});
  put('roundtable_topics','hidden',{reviewId:'incomplete'});
  put('flow_joint_reviews','incomplete',{status:'completed',conclusion:{summary:'未公布'}});
  put('room_threads','t',{title:'会议记录',roomId:'project:1'});
  const base={author:'m',text:'项目讨论'.repeat(100),threadId:'t'};
  put('room_messages','visible',base);
  put('room_messages','hidden',{...base,contextOnly:true});
  put('room_messages','pending',{...base,status:'speaking'});
  put('settings','main',{text:'测试设置'});db.close();
  const before=await readFile(file);
  assert.equal(betaMaterial('',undefined,file).length,2);
  assert.match(betaMaterial('试验',undefined,file)[0].source,/已确认/);
  assert.equal(betaMaterial('讨论',undefined,file)[0].material.length,120);
  assert.equal(betaMaterial('','m/visible',file)[0].material,base.text);
  assert.equal(betaMaterial('','m/hidden',file).length,0);
  assert.deepEqual(before,await readFile(file));
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('Changing art keeps the same executor and identity',()=>{
 const original=normalizeMember({name:'独立成员',executor:'dsh',templateId:'kimi',memory:'过去的决定'},undefined,'m-a');
 const updated=normalizeMember({...original,templateId:'gemini'},original);
 assert.equal(updated.templateId,'gemini');
 assert.equal(updated.memory,original.memory);assert.equal(updated.id,'m-a');assert.equal(updated.executor,'dsh');
 assert.equal(normalizeMember({...updated,templateId:'__proto__'},updated).templateId,'gemini');
 assert.equal(normalizeMember({...updated,templateId:''},updated).templateId,undefined);
});
test('R1 can collect independent answers without sharing them with the other members',async()=>{
 const {call,log,members,job,close}=await setup();
 try{
   const id=randomUUID();
   await call('r1.launch',{id,memberIds:members.slice(0,3),mode:'swarm',goal:'独立作答',crossReview:false});
   const result=await job(id);
   assert.equal(result.status,'done');assert.equal(result.steps.length,3);
   assert.ok(result.steps.every(s=>s.stage==='solo'));
   assert.equal(log.length,3);assert.ok(log.every(entry=>!entry.input.includes('answer-')));
 }finally{await close();}
});

test('Desk preselection is isolated by folder and member, consumed once and honored by actual dispatch',async()=>{
  const {call,close,members,wait}=await setup();
  const memberId=members[0],roomId='desk:'+memberId;
  const snapshot=()=>call<import('../src/shared/types').Snapshot>('snapshot');
  const scope=async()=>(await snapshot()).rooms!.find(r=>r.roomId===roomId)!;
  const tmp=await mkdtemp(path.join(os.tmpdir(),'r1-choice-'));
  try{
    await call('desk.open',{memberId});
    const start=await scope(),config={model:'fixture-model',effort:'high'};
    assert(!start.sessionId);
    const request={provider:'codex',memberId,folderKey:start.folderKey,config};
    await call('desk.prepare',request);
    assert.deepEqual((await scope()).prepared,config);
    assert(!(await snapshot()).rooms!.find(r=>r.roomId==='desk:'+members[1])?.prepared);
    await call('desk.switchFolder',{memberId,directory:tmp});
    assert(!(await scope()).prepared);
    await assert.rejects(call('desk.prepare',request));
    await call('desk.switchFolder',{memberId,directory:start.folder});
    assert.deepEqual((await scope()).prepared,config);
    await call('room.archive',{roomId,title:'fixture'});
    const current=await scope();
    await assert.rejects(call('desk.prepare',request));
    const id=current.sessionId;
    const get=async()=>(await snapshot()).sessions.find(s=>s.id===id)!;
    assert.equal((await get()).model,config.model);
    assert.equal((await get()).effort,'high');
    await call('session.update',{sessionId:id,effort:'low'});
    await call('room.send',{roomId,threadId:current.currentThreadId,text:'fixture'});
    await wait(async()=>(await snapshot()).runs.some(r=>r.sessionId===id&&!['queued','running','stopping'].includes(r.status)));
    const run=(await snapshot()).runs.find(r=>r.sessionId===id);
    assert(['ended','completed'].includes(run!.status),[run?.status,run?.error].join(' '));
    assert.equal(run?.requestedConfig?.effort,'low');
    assert.equal(run?.requestedConfig?.model,config.model);
    await call('team.save',{member:{id:memberId,name:'Alpha',executor:'codex',effort:'high'}});
    await call('session.update',{sessionId:id,model:'fixed-model',effort:null,useModelEffort:true});
    assert.equal((await get()).useModelEffort,true);
    await call('room.send',{roomId,threadId:current.currentThreadId,text:'fixed'});
    await wait(async()=>(await snapshot()).runs.some(r=>r.sessionId===id&&r.id!==run?.id&&!['queued','running','stopping'].includes(r.status)));
    const fixed=(await snapshot()).runs.find(r=>r.sessionId===id&&r.id!==run?.id);
    assert.equal(fixed?.requestedConfig?.model,'fixed-model');
    assert.equal(fixed?.requestedConfig?.effort,undefined);
    assert.equal(fixed?.requestedConfig?.effortSource,'default');
    await call('room.archive',{roomId});
    const second=await scope();
    assert.notEqual(second.sessionId,id);
    assert(!(await snapshot()).sessions.find(s=>s.id===second.sessionId)?.model);
    await call('room.send',{roomId,threadId:second.currentThreadId,text:'inherits'});
    await wait(async()=>(await snapshot()).runs.some(r=>r.sessionId===second.sessionId&&!['queued','running','stopping'].includes(r.status)));
    assert.equal((await snapshot()).runs.find(r=>r.sessionId===second.sessionId)?.requestedConfig?.effort,'high');
  }finally{await close();await rm(tmp,{recursive:true,force:true});}
});


test('ACP effort presets use the reported family levels only for matching IDs and labels',()=>{
  const options:import('../src/shared/types').ModelOption[]=[
    {id:'gemini-neon',label:'Gemini Neon',efforts:['low','medium','high','xhigh'],effortSource:'reported',defaultEffort:'medium'},
    {id:'gemini-neon-high',label:'Gemini Neon (High)',efforts:[],effortSource:'unreported'},
    {id:'gemini-neon-ultra',label:'Gemini Neon (Ultra)',efforts:[],effortSource:'unreported'},
    {id:'gemini-neon-low',label:'Unrelated Low',efforts:[],effortSource:'unreported'},
    {id:'other-high',label:'Other (High)',efforts:[],effortSource:'unreported'},
  ];
  const result=modelChoices('acp-fixture',options);
  assert.deepEqual(result[1].efforts,options[0].efforts);
  assert.equal(result[1].defaultEffort,'high');
  assert.equal(result[1].presetFor,'gemini-neon');
  assert(result.slice(2).every(o=>!o.presetFor&&!o.efforts.length));
  assert.equal(modelChoices('codex',options),options);
  assert(!options[1].efforts.length);
});


test('Desk follow-up: queue, native steer, stale targets and single-send override',async()=>{
  assert.equal(nextDelivery('queue',true,true),'steer');
  assert.equal(nextDelivery('steer',true,true),'queue');
  assert.equal(nextDelivery('queue',false,true),'queue');
  assert.equal(nextDelivery('steer',false,true),'steer');
  assert.equal(nextDelivery('steer',false,false),'queue');
  assert.equal(nextDelivery('queue',true,false),'queue');
  const received:string[]=[];
  const {call,members,log,wait,finish,close}=await setup(async text=>{received.push(text);return text!=='decline';});
  const memberId=members[0],roomId='desk:'+memberId;
  try{
    await call('desk.open',{memberId});
    await call('desk.topic',{memberId});
    const current=await call<{currentThreadId:string}>('room.get',{roomId});
    const threadId=current.currentThreadId;
    const send=(text:string,followUp?:string,steerRunId?:string)=>call<{runId:string;delivery:string}>('room.send',{roomId,threadId,text,followUp,steerRunId});
    const first=await send('hold-test');
    await wait(async()=>log.length===1);
    assert.equal((await send('wait-1','queue',first.runId)).delivery,'queued');
    assert.equal((await send('now','steer',first.runId)).delivery,'current');
    assert.equal((await send('stale','steer','old-turn')).delivery,'queued');
    assert.equal((await send('decline','steer',first.runId)).delivery,'queued');
    assert.deepEqual(received,['now','decline']);
    assert.equal(log.length,1);
    const {messages}=await call<{messages:{followUp?:string;text:string}[]}>('room.get',{roomId});
    assert.equal(messages.find(m=>m.text==='now')?.followUp,'steer');
    assert.equal(messages.find(m=>m.text==='wait-1')?.followUp,'queue');
    finish();
    await wait(async()=>log.length===4);
    assert.deepEqual(log.map(item=>item.input),['hold-test','wait-1','stale','decline']);
  }finally{finish();await close();}
});

test('Connection removal must account for hidden users and reject a stale choice or an active task',async()=>{
  const {engine,call,members,log,wait,finish,close}=await setup();
  const id='codex',memberId=members[0],roomId='desk:'+memberId;
  const bindings=members.map((memberId,i)=>({memberId,executor:i===1?'claude':null}));
  try{
    await call('team.visibility',{id:members[1],hidden:true});
    await assert.rejects(call('executor.delete',{id}),/确认/);
    await assert.rejects(call('executor.delete',{id,bindings:bindings.slice(1)}),/确认/);
    await assert.rejects(call('executor.delete',{id,bindings:[...bindings.slice(1),bindings[1]]}),/确认/);
    for(const executor of ['codex','deepseek','acp-abcdefgh','']){
      await assert.rejects(call('executor.delete',{id,bindings:[{memberId,executor},...bindings.slice(1)]}),/替换连接不可用/);
    }
    await call('desk.open',{memberId});await call('desk.topic',{memberId});
    const {currentThreadId:threadId}=await call<{currentThreadId:string}>('room.get',{roomId});
    await call('room.send',{roomId,threadId,text:'hold-test'});
    await wait(async()=>log.length===1);
    await assert.rejects(call('executor.delete',{id,bindings}),/任务在进行/);
    assert.equal(engine.snapshot().members.length,4);
    assert(!engine.snapshot().removedProviders?.includes(id));
    finish();
    await wait(async()=>engine.snapshot().runs.every(r=>['ended','completed'].includes(r.status)));
    await call('executor.delete',{id,bindings});
    const state=engine.snapshot();
    assert(state.removedProviders?.includes(id));
    assert.deepEqual(state.members.map(m=>[m.id,m.executor,m.cardHidden]),[[members[1],'claude',true]]);
    assert.equal(state.unlinkedMembers?.length,3);
    assert.equal(state.sessions.find(s=>s.id===log[0].session)?.provider,id);
    await assert.rejects(call('session.send',{sessionId:log[0].session,text:'blocked'}),/解除关联/);
    await call('executor.restore',{id});
    assert.equal(engine.snapshot().members.length,1);
    assert.equal(log.length,1);
    await call('team.delete',{id:members[2]});
    assert.equal(engine.snapshot().unlinkedMembers?.length,2);
  }finally{await close();}
});

test('Retired API configuration stays in history only after reconnect, and deletion is atomic',async()=>{
  const {engine,call,log,close}=await setup();
  try{
    const {id}=await call<{id:string}>('executor.save',{executor:{name:'API',api:{protocol:'openai',baseUrl:'http://127.0.0.1:1/v1'},model:'old-model'}});
    const {id:memberId}=await call<{id:string}>('team.save',{member:{executor:id,name:'Test',templateId:'kimi',persona:'remember',effort:'medium'}});
    await call('desk.open',{memberId});await call('desk.topic',{memberId});
    const session=engine.snapshot().sessions.find(s=>s.memberId===memberId)!;
    const project=engine.snapshot().projects.find(p=>p.id===session.projectId)!;
    engine.store.put('projects',project.id,{...project,memberConfigs:{[memberId]:{model:'old-project-model'}}});
    const bindings=[{memberId,executor:null}];
    engine.store.put('project_flows','running-flow',{id:'running-flow',memberIds:[memberId],status:'active'});
    await assert.rejects(call('executor.delete',{id,bindings}),/项目流程/);
    engine.store.delete('project_flows','running-flow');
    assert(engine.snapshot().executors?.some(e=>e.id===id));
    await call('executor.delete',{id,bindings});
    const state=engine.snapshot(),card=state.unlinkedMembers![0];
    assert.equal(state.sessions.find(s=>s.id===session.id)?.model,'old-project-model');
    assert(!state.projects.find(p=>p.id===project.id)?.memberConfigs?.[memberId]);
    assert.equal(card.model,undefined);assert.equal(card.effort,undefined);
    assert(!state.executors?.some(e=>e.id===id));
    await assert.rejects(call('team.save',{member:{...card,executor:'codex'}}),/解除关联/);
    await call('team.save',{member:{...card,executor:'codex'},reconnect:true});
    assert.equal(engine.snapshot().members.find(m=>m.id===memberId)?.persona,'remember');
    await assert.rejects(call('session.send',{sessionId:session.id,text:'blocked'}),/原连接已删除/);
    assert.equal(log.length,0);
  }finally{await close();}
});


test('R1 旁路使用独立只读会话，不修改当前工位，不自动带入主会话内容',async()=>{
  const {call,members,log,wait,close}=await setup();
  try{
    const memberId=members[0],roomId='desk:'+memberId;
    const initial=await call<{id:string}>('desk.topic',{memberId,title:'原工作标题'});
    const side=async(question:string)=>{
      const {id}=await call<{id:string}>('r1.side.ask',{memberId,question});
      const poll=()=>call<{pending?:boolean;text?:string}>('r1.side.result',{id});
      await wait(async()=>!(await poll()).pending);
      return (await poll()).text;
    };
    assert.equal(await side('先确认第一件事'),'answer-1');
    assert.equal(await side('独立请求'),'answer-2');
    assert.equal(log[0].write,false);assert.equal(log[1].write,false);
    assert.notEqual(log[0].session,log[1].session);
    assert.doesNotMatch(log[1].input,/原工作标题|先确认第一件事/);
    const data=await call<{messages:unknown[];currentThreadId:string}>('room.get',{roomId});
    assert.equal(data.currentThreadId,initial.id);assert.deepEqual(data.messages,[]);
    await assert.rejects(call('r1.side.ask',{memberId,question:' '}));
    await assert.rejects(call('r1.side.ask',{memberId:'missing',question:'内容'}));
  }finally{await close();}
});

test('R1 旁路可独立停止，停止后不会把迟到回复写回',async()=>{
  const {call,members,log,wait,close}=await setup();
  try{
    const {id}=await call<{id:string}>('r1.side.ask',{memberId:members[1],question:'hold-test'});
    await wait(async()=>log.length===1);
    await call('r1.stop',{id});
    const poll=()=>call<{pending?:boolean;stopped?:boolean}>('r1.side.result',{id});
    await wait(async()=>!(await poll()).pending);
    assert.deepEqual(await poll(),{stopped:true});
  }finally{await close();}
});

test('Desk @ review returns only to the source topic after navigation, without starting owner or sharing files',async()=>{
 const {call,log,members,wait,close}=await setup();
 try{
   const [owner,memberId]=members;
   const source=await call<{id:string}>('desk.topic',{memberId:owner,title:'方案'});
   const args={owner,memberId,originDeskId:source.id,intent:'review',question:'核对目标',context:'本轮草案'};
   await assert.rejects(call('r1.side.ask',{...args,memberId:owner}));
   const {id}=await call<{id:string}>('r1.side.ask',args);
   await call('desk.topic',{memberId:owner,title:'其他'});
   await wait(async()=> (await call<R1Card>('r1.get',{id})).state==='saved');
   const card=await call<R1Card>('r1.get',{id});
   assert.equal(card.memberId,owner);assert.equal(card.deskId,source.id);assert.match(card.material,/answer-1/);
   assert.equal(log.length,1);assert.equal(log[0].member,memberId);assert.equal(log[0].write,false);
   assert.match(log[0].input,/监督复核/);assert.match(log[0].input,/本轮草案/);
   await assert.rejects(call('r1.side.ask',args));
 }finally{await close();}
});
