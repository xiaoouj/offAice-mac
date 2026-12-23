import {existsSync} from 'node:fs';
import {createServer} from 'node:http';
import {randomUUID,createHash} from 'node:crypto';
import {once} from 'node:events';
import path from 'node:path';
import {fetch as requestFetch,type Dispatcher} from 'undici';
import type {AdapterContext} from '../../shared/types';
import type {ApiConnection} from '../../shared/api-connection';
import {registerSecret} from '../security';
import {asChat,sendNative} from './api-wire';
import {ClaudeAdapter} from './claude';
import {CodexAdapter} from './codex';
import {DshAdapter} from './dsh';

// Each tool only sees an ephemeral ticket. Never give the user's API key to a tool process.
export async function runApiHarness(ctx:AdapterContext,input:string,config:ApiConnection,model:string,
  data:string,headers:Record<string,string>,dispatcher:Dispatcher,signal:AbortSignal){
  const kind=config.harness==='claude'?'claude':config.harness==='codex'?'codex':'dsh';
  const cc=kind==='claude',convert=kind!=='dsh';
  const route=cc?'/v1/messages':convert?'/v1/responses':'/v1/chat/completions';
  const ticket=randomUUID();registerSecret(ticket);
  const server=createServer(async(req,res)=>{
    try{
      if(req.method!=='POST'||req.url?.split('?')[0]!==route||req.headers.authorization!=='Bearer '+ticket){
        res.writeHead(403).end();return;
      }
      let raw='';req.setEncoding('utf8');
      for await(const part of req){raw+=part;if(raw.length>8*1024*1024)throw Error('request too large');}
      const input=JSON.parse(raw);
      const body=convert?asChat(input,model,cc):input;
      if(body.model!==model||!Array.isArray(body.messages))throw Error('unexpected model');
      delete body.max_tokens;delete body.max_completion_tokens;
      body[config.tokenParameter??'max_tokens']=config.maxOutputTokens;
      const abort=new AbortController();
      res.on('close',()=>abort.abort());
      const reply=await requestFetch(config.baseUrl+'/chat/completions',{method:'POST',dispatcher,redirect:'error',
        headers:{...headers,'content-type':'application/json'},signal:AbortSignal.any([signal,abort.signal]),body:JSON.stringify(body)});
      if(convert){
        if(!reply.ok){await reply.body?.cancel();ctx.emit('warning','API 兼容请求失败 HTTP '+reply.status);res.writeHead(400).end();return;}
        let bytes=0;const chunks:Buffer[]=[];
        if(reply.body)for await(const chunk of reply.body){bytes+=chunk.length;if(bytes>8*1024*1024)throw Error('response too large');chunks.push(Buffer.from(chunk));}
        sendNative(res,cc,input,body,JSON.parse(Buffer.concat(chunks).toString()));return;
      }
      res.writeHead(reply.status,{'content-type':reply.headers.get('content-type')||'text/event-stream'});
      if(reply.body)for await(const chunk of reply.body){if(!res.write(chunk))await once(res,'drain',{signal:abort.signal});}
      res.end();
    }catch{
      if(convert&&!signal.aborted)ctx.emit('warning','API 协议转换未完成，请确认服务支持非流式文本与函数工具。');
      if(!res.headersSent)res.writeHead(convert?400:502,{'content-type':'application/json'});
      res.end(JSON.stringify({error:{message:'API 请求未完成，请检查网络、模型和工具调用支持。'}}));
    }
  });
  const identity=createHash('sha256').update(JSON.stringify([ctx.session.provider,config.baseUrl,model])).digest('hex').slice(0,24);
  const permissions=ctx.settings.permissions[ctx.session.provider as keyof typeof ctx.settings.permissions];
  const standalone=path.join(data,'api-harness','bin','claude');
  const paths=cc&&!ctx.settings.paths.claude&&existsSync(standalone)?{...ctx.settings.paths,claude:standalone}:ctx.settings.paths;
  const settings={...ctx.settings,paths,...cc?{claudeAuthMode:'api' as const}:{},dshProfile:'airoom-api',
    permissions:{...ctx.settings.permissions,[kind]:{commands:permissions?.commands==='deny'?'deny' as const:'ask' as const,fileScope:'workspace' as const,network:permissions?.network!==false}},
    models:{...ctx.settings.models,[kind]:model},efforts:{...ctx.settings.efforts,[kind]:undefined}};
  const prefix='api-'+kind+'-'+identity+'-';
  const native=ctx.session.nativeId;
  const ready=once(server,'listening');
  server.listen(0,'127.0.0.1');
  let harness:DshAdapter|ClaudeAdapter|CodexAdapter|undefined;
  const stop=()=>{void harness?.stop().catch(()=>{});};
  try{
    await ready;
    const address=server.address();
    if(!address||typeof address==='string')throw Error('启动 API 中转失败。');
    if(signal.aborted)return {stopped:true};
    const endpoint='http://127.0.0.1:'+address.port;
    harness=cc?new ClaudeAdapter({endpoint,ticket}):convert?new CodexAdapter({endpoint:endpoint+'/v1',ticket}):new DshAdapter({model,ticket,endpoint:endpoint+'/v1'});
    signal.addEventListener('abort',stop,{once:true});
    const home=path.join(data,'api-harness',identity);
    const env:NodeJS.ProcessEnv={...ctx.env,AIROOM_DSH_HOME:home,AIROOM_CODEX_HOME:path.join(home,'codex'),AIROOM_CLAUDE_HOME:path.join(home,'claude')};
    if(convert){
      for(const key of Object.keys(env))if(/^(?:AIROOM_API_KEY|ANTHROPIC_.*|OPENAI_.*|CLAUDE_CODE_OAUTH_TOKEN|CODEX_API_KEY|CLAUDE_CODE_USE_.*)$/i.test(key))delete env[key];
      env.NO_PROXY=env.no_proxy='localhost,127.0.0.1,::1';
    }
    ctx.emit('status',kind+' · '+model+' · 工作区读写，按工具策略审批');
    return await harness.start({...ctx,env,settings,roomRuntime:false,
      session:{...ctx.session,autoApprove:false,...convert?{nativeHome:'airoom' as const}:{},nativeId:native?.startsWith(prefix)?native.slice(prefix.length):undefined},
      // Keep the native one-shot options, but never delegate these approvals to session auto-allow.
      approve:request=>ctx.approve({...request,allowChoice:undefined}),
      persistNativeSession:id=>ctx.persistNativeSession(prefix+id)},input);
  }finally{
    signal.removeEventListener('abort',stop);
    server.close();server.closeAllConnections();
  }
}
