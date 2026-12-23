import {createServer} from 'node:http';
import {mkdtemp,writeFile,readFile,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ApiAdapter} from '../src/backend/adapters/api.ts';
import {DEFAULT_SETTINGS} from '../src/shared/defaults.ts';
import assert from 'node:assert/strict';
const dir=await mkdtemp(join(tmpdir(),'r1-dsh-')),cwd=join(dir,'work');
await mkdir(cwd);await writeFile(join(cwd,'demo.txt'),'ORIGINAL');
const bin=process.argv[2],key='test-only-fake-key',model='auto/minimax-m4',id='acp-example123';
let count=0,approved=0;
const server=createServer(async(req,res)=>{
 let raw='';for await(const chunk of req)raw+=chunk;
 const body=JSON.parse(raw);
 assert.equal(req.headers.authorization,'Bearer '+key);assert.equal(body.model,model);
 const names=body.tools?.map(t=>t.function.name);
 console.log('request',++count,names,JSON.stringify(body.messages.at(-1)).slice(-250));
 const tool=body.tools?.find(t=>t.function.name==='bash');
 if(count===1)console.log(JSON.stringify(tool)?.slice(0,330));
 const call=count===1&&tool?{name:'bash',arguments:JSON.stringify({description:'Exercise isolated fixture',command:'cat demo.txt && echo VERIFIED > approved.txt'})}:null;
 const packet=(delta,finish_reason=null)=>'data: '+JSON.stringify({id:'chatcmpl-mock',object:'chat.completion.chunk',created:1,model,choices:[{index:0,delta,finish_reason}]})+'\n\n';
 res.writeHead(200,{'Content-type':'text/event-stream'});
 res.end(packet({role:'assistant',...call?{tool_calls:[{index:0,id:'call_example',type:'function',function:call}]}:{content:'任务已完成'}})+packet({},call?'tool_calls':'stop')+'data: [DONE]\n\n');
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const api={baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',protocol:'openai',harness:'dsh',maxOutputTokens:2048};
const adapter=new ApiAdapter({id,api,env:{AIROOM_API_KEY:key},model},dir);
const ctx={settings:{...DEFAULT_SETTINGS,networkMode:'tun',paths:{dsh:bin}},cwd,session:{id:'demo',provider:id,writeMode:true},conversation:'desk',run:{id:'run-demo'},
 env:{PATH:process.env.PATH,HOME:dir,AIROOM_NODE_EXE:process.execPath,AIROOM_DATA_DIRECTORY:dir},
 emit:(kind,msg)=>console.log(kind,String(msg).slice(0,240)),markDelivery(){},registerProcess(){},persistNativeSession(){},
 approve:async p=>{console.log('approval',p.title,p.detail.slice(0,120));assert(p.detail.includes('demo.txt'));approved++;assert.equal(p.allowChoice,undefined);return {choice:p.options.find(o=>o.label==='仅允许这次').id};}};
const timer=setTimeout(()=>adapter.stop(),45000);
try{console.log('result',await adapter.start(ctx,'测试工作目录'));assert.ok(approved);assert.equal((await readFile(join(cwd,'approved.txt'),'utf8')).trim(),'VERIFIED');console.log('PASS');}
finally{clearTimeout(timer);server.closeAllConnections();server.close();}

