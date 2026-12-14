import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempDisposableSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as wait} from 'node:timers/promises';
import {AiRoomService} from '@ai-room/runtime';
import {providerFixture,testModels,type FixtureReply} from './provider-fixture.ts';

async function setup(t:TestContext,replies:FixtureReply[]){
 const dir=mkdtempDisposableSync(join(tmpdir(),'air-team-'));
 const provider=await providerFixture('openai',replies);
 const dataDir=join(dir.path,'data');
 const open=()=>new AiRoomService({dataDir,useKeychain:false});
 const s=open();
 mkdirSync(join(dir.path,'ws'));
 const ws=s.registerWorkspace(join(dir.path,'ws'));
 t.after(async()=>{await s.close();await provider.close();dir.remove()});
 s.configureProvider({provider:'openai',baseUrl:provider.baseUrl,modelId:testModels.openai,apiKey:'synthetic-r01-key',defaultEngine:'builtin-vercel'});
 async function idle(){
   for(let i=0;i<300;i++){await wait(20);if(!s.activeRunCount)return}
   throw Error('timeout');
 }
 return {s,ws,idle,provider};
}

test('meeting plan waits for approval, binds criteria to a worker and rejects replay',async t=>{
 const {s,ws,idle,provider}=await setup(t,[{text:'建议'},{text:'决议\nACTION|gemini|检查清单|提交三条证据'},{text:'完成清单'}]);
 s.startRoom('meeting','审核','opus',['gemini']);await idle();
 s.summarizeRound('opus','meeting');await idle();
 const state=s.getRoomState('meeting');
 const id=state.brief!.id;
 assert.equal(state.planItems[0].criteria,'提交三条证据');
 s.meetingPlan(id,state.planItems);
 assert.equal(provider.bodies.length,2);
 assert.throws(()=>s.meetingPlan(id,[{...state.planItems[0],criteria:''}],ws.id));
 const result=s.meetingPlan(id,state.planItems,ws.id);
 assert.ok(result.sessionId);
 assert.throws(()=>s.meetingPlan(id,state.planItems,ws.id),/已经派发/);
 await idle();
 assert.equal(s.getRoomState('meeting').planItems[0].state,'待审');
 assert.equal(s.listDispatchBoard(result.sessionId).length,1);
 assert.match(JSON.stringify(provider.bodies[2]),/提交三条证据/);
});

test('shared board post wakes structured target, no duplicate model echo or text loops',async t=>{
 const {s,idle,provider}=await setup(t,[{tool:'post_message',input:{content:'请核实数据',mentions:['gemini']}},{text:'post sent'},{text:'@opus 已完成'}]);
 s.startRoom('lounge','审核','opus',['opus','gemini'],['opus']);await idle();
 const posts=s.storage.posts('lounge');
 assert.deepEqual(posts.map(p=>p.actor),['user','opus','gemini']);
 assert.deepEqual(posts[1].mentions,['gemini']);
 assert.ok(posts[1].runId);
 assert.equal(s.storage.grant(posts[1].runId!),undefined);
 assert.equal(s.storage.posts('lounge',posts[1].seq).length,1);
 assert.equal(provider.bodies.length,3);
 assert.match(JSON.stringify(provider.bodies[2]),/请核实数据/);
});

test('cursor yields only new rows, rolls projections back and recovers invalid cursors',async t=>{
 const {s,idle}=await setup(t,[{text:'alpha'},{text:'beta'}]);
 const id=s.createSession({prompt:'first'}).session.id;await idle();
 const snapshot=s.syncSession(id,0)!;
 assert.equal(snapshot.delta,false);
 assert.equal(snapshot.messages.length,2);
 const unchanged=s.syncSession(id,snapshot.cursor)!;
 assert.equal(unchanged.messages.length+unchanged.events.length,0);
 assert.throws(()=>s.storage.atomic(()=>{
   s.storage.appendMessage({id:'rollback',sessionId:id,role:'user',actor:'user',engine:null,runId:null,content:'no'});
   throw Error('rollback');
 }));
 assert.equal(s.storage.cursor(id),snapshot.cursor);
 s.sendChatMessage({sessionId:id,content:'next'});await idle();
 const delta=s.syncSession(id,snapshot.cursor)!;
 assert.ok(delta.delta);
 assert.deepEqual(delta.messages.map(m=>m.content),['next','beta']);
 assert.equal(s.syncSession(id,99999999)!.messages.length,4);
 assert.equal(s.storage.grant(delta.runs[0].id),undefined);
 assert.ok(delta.events.every(e=>e.seq>snapshot.events[0].seq));
});

test('a command allowed for this turn prompts again next turn',async t=>{
 const cmd={tool:'run_command',input:{command:'echo ok',reason:'verify'}};
 const {s,ws,idle}=await setup(t,[cmd,{text:'one'},cmd,{text:'two'}]);
 const id=s.createSession({prompt:'first',workspaceId:ws.id,mode:'solo'}).session.id;
 async function pending(){
   for(let i=0;i<250;i++){
     const row=s.getSessionDetail(id)!.commandApprovals.find(c=>c.status==='pending');
     if(row)return row;
     await wait(20);
   }
   throw Error('missing approval');
 }
 const first=await pending();
 s.approveCommand(first.id,'session');await idle();
 assert.equal(s.storage.grant(first.runId),undefined);
 s.sendChatMessage({sessionId:id,content:'next'});
 const next=await pending();
 assert.notEqual(next.runId,first.runId);
 s.rejectCommand(next.id);await idle();
});

test('structured reciprocal mentions warn at seven and stop at nine',async t=>{
 const replies=Array.from({length:9},(_,i)=>[
   {tool:'post_message',input:{content:'第'+i+'条',mentions:[i%2?'opus':'gemini']}},{text:'sent'}
 ]).flat();
 const {s,idle,provider}=await setup(t,replies);
 s.startRoom('lounge','审核','opus',['opus','gemini'],['opus']);await idle();
 const notices=s.storage.posts('lounge').filter(p=>p.kind==='notice');
 assert.equal(notices.length,2);
 assert.match(notices[0].content,/7/);
 assert.match(notices[1].content,/暂停/);
 assert.equal(provider.bodies.length,18);
});
