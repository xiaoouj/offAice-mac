import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempDisposableSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as wait} from 'node:timers/promises';
import {AcpRunner} from '@ai-room/runners';
import {AiRoomService} from '@ai-room/runtime';

const first='vendor/deepseek-v4.1-flash',second='vendor/minimax-m4';
const engine='acp:claude',provider='anthropic', serviceId='@gateway/claude';
const builtIn={provider:'openai',serviceId:'local-chat',baseUrl:'http://127.0.0.1:3425/v1',modelId:first,engine:'builtin-vercel',apiKey:'separate-key-fixture'} as const;

async function finished(s:AiRoomService,id:string) {
  for(let i=0;i<350;i++){
    const d=s.getSessionDetail(id)!;
    if(!s.activeRunCount && d.runs.length)return d;
    await wait(20);
  }
  throw new Error('worker did not finish');
}

test('Claude Code 的本机登录和已接入的本地网关各自列出，选择工位不借用内置凭据、不改全局默认', async t=>{
  const root=mkdtempDisposableSync(join(tmpdir(),'cc-route-'));
  const routed:unknown[]=[];
  const s=new AiRoomService({dataDir:root.path,useKeychain:false,runnerFactories:{
    [engine]:connections=>{
      routed.push(connections);
      return new AcpRunner(connections,{command:process.execPath,args:[join(root.path,'bridge.mjs')]});
    }
  }});
  t.after(async()=>{await s.close();root.remove()});
  writeFileSync(join(root.path,'bridge.mjs'),bridge);
  assert.ok(!s.listProviderProfiles().localStations[serviceId]);
  s.configureProvider(builtIn);
  const p=s.listProviderProfiles();
  assert.ok(p.localStations['@local/claude']);
  assert.equal(p.localStations[serviceId].baseUrl,'http://127.0.0.1:3425');
  assert.equal(p.localStations[serviceId].modelId,'');
  assert.equal(p.activeService,builtIn.serviceId);
  assert.deepEqual(Object.keys(p.services),[builtIn.serviceId]);
  s.updateAppPreferences({modelDisplay:{[serviceId]:{priority:[first],hidden:[second],onlyPriority:false}}});
  assert.equal(s.getAppPreferences().modelDisplay?.['@local/claude'],undefined);
  assert.throws(()=>s.createSession({engine,provider,serviceId,prompt:'no model'}),/具体型号/);
  const {session}=s.createSession({engine,provider,serviceId,modelId:first,prompt:'first',leadRoleId:'deepseek'});
  const d=await finished(s,session.id);
  assert.equal(d.session.status,'done');
  assert.deepEqual(routed[0],{anthropic:{baseUrl:'http://127.0.0.1:3425',apiKey:'local-gateway'}});
  s.configureSession(session.id,{serviceId:'@local/claude',engine,provider});
  assert.equal(s.getSessionDetail(session.id)!.session.modelId,'');
  s.sendChatMessage({sessionId:session.id,content:'next'});
  await finished(s,session.id);
  assert.deepEqual(routed[1],{});
  assert.equal(s.listProviderProfiles().activeService,builtIn.serviceId);
});

test('Claude 网关目录保留未用过的型号，拒绝时不拿原生登录列表充数',async t=>{
  const root=mkdtempDisposableSync(join(tmpdir(),'cc-models-'));
  const s=new AiRoomService({dataDir:root.path,useKeychain:false});
  let fail=false;
  const requests:unknown[]=[];
  const server=createServer((req,res)=>{
    requests.push([req.url,req.headers['x-api-key'],req.headers['anthropic-version']]);
    res.writeHead(fail?403:200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({data:[{id:first},{id:second,display_name:'MiniMax M4',native_endpoints:['/v1/chat/completions']}]}));
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{server.closeAllConnections();server.close();await s.close();root.remove()});
  const addr=server.address();
  assert.ok(addr && typeof addr!=='string');
  const opts={provider,engine,serviceId:'messages',baseUrl:'http://127.0.0.1:'+addr.port+'/v1/messages',apiKey:'messages-credential',activate:false} as const;
  assert.throws(()=>s.configureProvider({...opts,modelId:'default'}),/具体型号/);
  s.configureProvider({...opts,modelId:first});
  assert.deepEqual((await s.listStationModels('messages')).map(m=>m.id),[first,second]);
  assert.deepEqual(requests,[['/v1/models','messages-credential','2023-06-01']]);
  fail=true;
  await assert.rejects(s.listStationModels('messages'),/403/);
  s.configureProvider({...opts,baseUrl:'http://127.0.0.1:3425/v1',modelId:first});
  assert.ok(s.listProviderProfiles().localStations['@local/claude']);
  assert.ok(!s.listProviderProfiles().localStations[serviceId]);
});

// Tiny local JSON-RPC peer. No authentication, third-party executable or inference.
const bridge=`
import {createInterface} from 'node:readline';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
let boot,selection,seen=[],startup;
const write=x=>console.log(JSON.stringify({jsonrpc:'2.0',...x}));
for await(const line of createInterface({input:process.stdin})){
  const {id,method,params}=JSON.parse(line);
  seen.push(method);
  let result={};
  if(method==='initialize')result={protocolVersion:params.protocolVersion,agentCapabilities:{loadSession:true},authMethods:[{id:'login',name:'login'}]};
  if(method==='session/load'){write({id,error:{code:-32603,message:'Session not found'}});continue}
  if(method==='session/new'){
    if(process.argv[2]==='exit')process.exit(3);
    boot=params._meta?.claudeCode?.options;
    if(process.argv[2]==='worker'){
      let blocked=false;
      try{writeFileSync(join(params.cwd,'unexpected.txt'),'no')}catch{blocked=true}
      writeFileSync(join(process.env.TMPDIR,'private.log'),'ok');
      startup={blocked,disabled:params._meta?.disableBuiltInTools};
    }
    result={sessionId:'test',models:{currentModelId:'default',availableModels:[{modelId:'default',name:'Default'},{modelId:'opus',name:'Opus'}]}};
  }
  if(method==='session/set_model'){
    if(process.argv[2]==='refuse'){write({id,error:{code:-32602,message:'unsupported model'}});continue}
    selection=params.modelId;
  }
  if(method==='session/prompt'){
    const content=JSON.stringify({selection,boot,startup,seen,model:process.env.ANTHROPIC_MODEL,alias:process.env.ANTHROPIC_DEFAULT_SONNET_MODEL,history:params.prompt.some(p=>p.text.includes('PREVIOUS_TAG'))});
    write({method:'session/update',params:{sessionId:'test',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:content}}}});
    result={stopReason:'end_turn'};
  }
  if(id!=null)write({id,result});
}`;

function fixture(mode:string) {
  const root=mkdtempDisposableSync(join(tmpdir(),'cc-bridge-')),script=join(root.path,'bridge.mjs');
  writeFileSync(script,bridge);
  const s=new AiRoomService({dataDir:join(root.path,'db'),useKeychain:false,runnerFactories:{
    [engine]:connections=>new AcpRunner(connections,{command:process.execPath,args:[script,mode],claudeDataDir:join(root.path,'db')})
  }});
  s.configureProvider(builtIn);
  return {s,root,cleanup:async()=>{await s.close();root.remove()}};
}

test('网关切换必须在发问前应用精确型号，重建会话只带一次本对话的历史',async t=>{
  const {s,cleanup}=fixture('ok');
  t.after(cleanup);
  const {session}=s.createSession({engine,provider,serviceId,modelId:first,prompt:'PREVIOUS_TAG',leadRoleId:'deepseek'});
  const info=JSON.parse((await finished(s,session.id)).session.outputText);
  assert.deepEqual(info.seen,['initialize','session/new','session/set_model','session/prompt']);
  assert.equal(info.model,first);
  assert.equal(info.selection,first);
  assert.equal(info.boot.model,first);
  assert.deepEqual(info.boot.settingSources,[]);
  assert.equal(info.alias,undefined);
  s.configureSession(session.id,{engine,provider,serviceId,modelId:second,leadRoleId:'minimax'});
  s.sendChatMessage({sessionId:session.id,content:'what did I say?'});
  const switched=JSON.parse((await finished(s,session.id)).session.outputText);
  assert.equal(switched.selection,second);
  assert.equal(switched.history,true);
  s.sendChatMessage({sessionId:session.id,content:'another question'});
  const continued=JSON.parse((await finished(s,session.id)).session.outputText);
  assert.equal(continued.history,false);
});

for(const mode of ['refuse','exit']){
  test('Claude Code '+(mode==='exit'?'打开会话中途退出':'拒绝自定义型号')+'时明确失败，不换模型继续跑',{timeout:10_000},async t=>{
    const {s,cleanup}=fixture(mode);
    t.after(cleanup);
    const {session}=s.createSession({engine,provider,serviceId,modelId:second,prompt:'not delivered'});
    const d=await finished(s,session.id);
    assert.equal(d.session.status,'failed');
    assert.match(JSON.stringify(d.events),mode==='exit'?/退出|关闭|closed/i:/unsupported model|选择型号|invalid params/i);
  });
}

test('Claude Code 分工只可写自己的运行文件，原生修改工具关闭，项目仍受保护',{skip:process.platform!=='darwin'},async t=>{
  const {s,root,cleanup}=fixture('worker');
  t.after(cleanup);
  const project=join(root.path,'project');mkdirSync(project);
  const parent=s.createSession({mode:'manual',workspaceId:s.registerWorkspace(project).id,origin:'personal',prompt:'test'});
  const child=s.dispatchManual({sessionId:parent.session.id,serviceId,modelId:first,roleId:'deepseek',title:'inspect',isolatedWorktree:false});
  const d=await finished(s,child.taskId);
  assert.equal(d.session.status,'done');
  assert.deepEqual(JSON.parse(d.session.outputText).startup,{blocked:true,disabled:true});
  assert.equal(existsSync(join(project,'unexpected.txt')),false);
});
test('已保存的 Claude Code 网关默认型号仅用于这一条线路，本机账号仍可留空',async t=>{
  const {s,cleanup}=fixture('ok');
  t.after(cleanup);
  const profile={engine,provider,serviceId:'saved-messages',baseUrl:'http://127.0.0.1:3425/v1',modelId:second} as const;
  s.configureProvider(profile);
  const automatic=s.createSession({prompt:'use saved default'});
  const current=await finished(s,automatic.session.id);
  assert.equal(current.session.serviceId,profile.serviceId);
  assert.equal(current.session.modelId,second);
  assert.equal(JSON.parse(current.session.outputText).selection,second);
  const login=s.createSession({engine,provider,serviceId:'@local/claude',prompt:'use login'});
  const local=await finished(s,login.session.id);
  assert.equal(local.session.modelId,'');
  assert.equal(JSON.parse(local.session.outputText).model,undefined);
  assert.equal(s.getProviderProfile().modelId,second);
});
