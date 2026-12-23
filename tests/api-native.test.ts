import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtemp, rm, readFile, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ApiAdapter } from '../src/backend/adapters/api';
import { normalizeApiConnection } from '../src/shared/api-connection';
import { DEFAULT_SETTINGS, normalizeExecutor } from '../src/shared/defaults';
import type { AcpExecutor, AdapterContext } from '../src/shared/types';
import { Engine } from '../src/backend/engine';

const key='airoom-local-fixture-secret-12345678';
const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
async function server(handler:(req:IncomingMessage,res:ServerResponse)=>void|Promise<void>){
  const instance=createServer((req,res)=>{void Promise.resolve(handler(req,res)).catch(()=>{res.writeHead(500);res.end();});});
  await new Promise<void>(resolve=>instance.listen(0,'127.0.0.1',resolve));
  return {url:`http://127.0.0.1:${(instance.address() as any).port}/v1`,close:async()=>{instance.closeAllConnections();await new Promise<void>(resolve=>instance.close(()=>resolve()));}};
}
async function body(req:IncomingMessage){let text='';for await(const chunk of req)text+=chunk;return JSON.parse(text);}
function executor(url:string,protocol:'openai'|'gemini'='openai'):AcpExecutor{return {id:'acp-apitest1234',name:'测试 API',api:{protocol,baseUrl:url,maxOutputTokens:2048},model:'fixture-model',command:'',args:[],env:{AIROOM_API_KEY:key},secretKeys:['AIROOM_API_KEY'],permissions:{commands:'deny',fileScope:'workspace',network:true},createdAt:new Date().toISOString()};}
function context(root:string){
  const events:{kind:string;text:string;data?:unknown}[]=[],deliveries:string[]=[],configs:unknown[]=[];
  const ctx={cwd:root,run:{id:'run-one'},session:{id:'session-one'},settings:{...DEFAULT_SETTINGS,networkMode:'tun',models:{}},env:{},emit:(kind:string,text:string,data?:unknown)=>events.push({kind,text,data}),markDelivery:(state:string)=>deliveries.push(state),recordConfig:(value:unknown)=>configs.push(value),persistNativeSession:()=>{},registerProcess:()=>{},approve:async()=>{throw new Error('No tools permitted');}} as unknown as AdapterContext;
  return {ctx,events,deliveries,configs};}
import {writeFile} from 'node:fs/promises';
for(const kind of ['codex','claude'] as const)test('native API '+kind,{skip:!process.env.TEST_CODEX||!process.env.TEST_CC,timeout:45000},async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'native-test-'));
 const file=path.join(root,'sample.txt');await writeFile(file,'FIXTURE_OK');
 const cc=kind==='claude';
 let verified=false;
 const endpoint=await server(async(req,res)=>{
   const data=await body(req);
   assert.equal(req.headers.authorization,'Bearer '+key);assert.equal(data.model,'auto/minimax-m4');
   const names=data.tools?.map((t:any)=>t.function.name)??[];
   console.log(kind,names.join(','),data.messages.map((m:any)=>[m.role,m.content?.length,m.content?.includes('Read sample.txt')]));
   const name=cc?'Read':names.includes('exec_command')?'exec_command':'shell_command';
   const args=cc?{file_path:file}:name==='exec_command'?{cmd:'cat sample.txt'}:{command:'cat sample.txt'};
   const tool=data.messages.find((m:any)=>m.role==='tool');
   if(tool)verified=tool.content.includes('FIXTURE_OK');
   res.setHeader('content-type','application/json');
   res.end(JSON.stringify({choices:[!tool&&names.includes(name)?{finish_reason:'tool_calls',message:{content:null,tool_calls:[{id:'call_one',type:'function',function:{name,arguments:JSON.stringify(args)}}]}}:{finish_reason:'stop',message:{content:'COMPLETE'}}],usage:{prompt_tokens:22,completion_tokens:5}}));
 });
 const ex=executor(endpoint.url);ex.api!.harness=kind;ex.model='auto/minimax-m4';
 const {ctx,events}=context(root);
 ctx.run.provider=ctx.session.provider=ex.id;ctx.session.writeMode=true;
 ctx.settings.paths={...ctx.settings.paths,claude:process.env.TEST_CC!,codex:process.env.TEST_CODEX!};
 ctx.settings.permissions={...ctx.settings.permissions,[ex.id]:{commands:'ask',network:true,fileScope:'workspace'}};
 ctx.env={PATH:'/usr/bin:/bin:/usr/sbin:/sbin',HOME:root,AIROOM_APP_ROOT:process.cwd(),AIROOM_NODE_EXE:process.execPath};
 ctx.approve=async req=>({choice:req.options.find(o=>o.label.includes('允许'))?.id??'deny'});
 const a=new ApiAdapter(ex,root);
 const stop=setTimeout(()=>a.stop(),30000);
 try{
   const result=await a.start(ctx,'Read sample.txt');
   console.log(kind,result.summary,result.unknownReason);
   assert.ok(verified);assert.ok(events.some(e=>e.kind==='delta'&&e.text.includes('COMPLETE')));
 }finally{console.log(events.map(e=>e.kind+':'+e.text?.slice(0,110)).slice(-10));clearTimeout(stop);await endpoint.close();await rm(root,{recursive:true,force:true});}
});
