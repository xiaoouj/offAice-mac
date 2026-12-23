import {randomUUID} from 'node:crypto';
import type {ServerResponse} from 'node:http';

const text=(v:any):string=>typeof v==='string'?v:Array.isArray(v)?v.map(p=>p.text||'').join('\n'):JSON.stringify(v);
export function asChat(input:any,model:string,cc:boolean){
  const messages:any[]=[];
  const system=text(input.system??input.instructions??'');
  if(system)messages.push({role:'system',content:system});
  const tools:any[]=[];
  for(const t of input.tools??[]){
    if(!cc&&t.type!=='function'||!t.name||!/^[a-zA-Z0-9_-]{1,64}$/.test(t.name))continue;
    tools.push({type:'function',function:{name:t.name,description:t.description,parameters:t.input_schema??t.parameters??{type:'object',properties:{}}}});
  }
  for(const item of cc?input.messages:input.input){
    if(item.type==='function_call_output'){messages.push({role:'tool',tool_call_id:item.call_id,content:text(item.output)});continue;}
    if(item.type==='function_call'){
      const call={id:item.call_id,type:'function',function:{name:item.name,arguments:item.arguments}};
      if(messages.at(-1)?.tool_calls)messages.at(-1).tool_calls.push(call);
      else messages.push({role:'assistant',content:null,tool_calls:[call]});
      continue;
    }
    if(!item.role)continue;
    const parts=Array.isArray(item.content)?item.content:[];
    for(const p of parts)if(p.type==='tool_result')messages.push({role:'tool',tool_call_id:p.tool_use_id,content:text(p.content)});
    const calls=parts.filter((p:any)=>p.type==='tool_use').map((p:any)=>({id:p.id,type:'function',function:{name:p.name,arguments:JSON.stringify(p.input)}}));
    const content=text(item.content).trim();
    if(content||calls.length)messages.push({role:item.role==='developer'?'system':item.role,content:content||null,...calls.length?{tool_calls:calls}:{}});
  }
  // Some Chat Completions services require a single system prompt at the start.
  const prompts=messages.filter(m=>m.role==='system').map(m=>m.content);
  const turns=messages.filter(m=>m.role!=='system');
  if(prompts.length)turns.unshift({role:'system',content:prompts.join('\n\n')});
  return {model,messages:turns,stream:false,...tools.length?{tools}:{}};
}
export function sendNative(res:ServerResponse,cc:boolean,input:any,chat:any,reply:any){
  const choice=reply.choices?.[0],m=choice?.message;
  if(!m||!['stop','tool_calls'].includes(choice.finish_reason)||(!m.content&&!m.tool_calls?.length))throw Error('未返回完整文本或工具请求');
  const calls=(m.tool_calls??[]).map((c:any)=>{
    if(!c.id||!chat.tools?.some((t:any)=>t.function.name===c.function.name))throw Error('未知工具');
    return {id:c.id,name:c.function.name,input:JSON.parse(c.function.arguments)};
  });
  const id=randomUUID().replaceAll('-',''),model=input.model;
  const usage={input_tokens:reply.usage?.prompt_tokens??0,output_tokens:reply.usage?.completion_tokens??0};
  const event=(type:string,data:any)=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,...data})+'\n\n');
  if(cc){
    const content=[...m.content?[{type:'text',text:m.content}]:[],...calls.map((c:any)=>({type:'tool_use',...c}))];
    const msg={id:'msg_'+id,type:'message',model,role:'assistant',content,stop_reason:calls.length?'tool_use':'end_turn',stop_sequence:null,usage};
    if(!input.stream){res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(msg));return;}
    res.writeHead(200,{'content-type':'text/event-stream'});
    event('message_start',{message:{...msg,content:[],stop_reason:null,usage:{...usage,output_tokens:0}}});
    content.forEach((block,index)=>{
      const tool=block.type==='tool_use';
      event('content_block_start',{index,content_block:tool?{...block,input:{}}:{type:'text',text:''}});
      event('content_block_delta',{index,delta:tool?{type:'input_json_delta',partial_json:JSON.stringify(block.input)}:{type:'text_delta',text:block.text}});
      event('content_block_stop',{index});
    });
    event('message_delta',{delta:{stop_reason:msg.stop_reason,stop_sequence:null},usage});event('message_stop',{});
  }else{
    const output=[...m.content?[{type:'message',id:'msg_'+id,role:'assistant',status:'completed',content:[{type:'output_text',text:m.content,annotations:[]}]}]:[],
      ...calls.map((c:any)=>({type:'function_call',id:'fc_'+randomUUID(),call_id:c.id,name:c.name,arguments:JSON.stringify(c.input),status:'completed'}))];
    const response={id:'resp_'+id,object:'response',created_at:Math.floor(Date.now()/1000),model};
    res.writeHead(200,{'content-type':'text/event-stream'});
    event('response.created',{response:{...response,status:'in_progress',output:[]}});
    output.forEach((item,output_index)=>{
      event('response.output_item.added',{output_index,item:{...item,status:'in_progress',...item.type==='message'?{content:[]}:{arguments:''}}});
      if(item.type==='message')event('response.output_text.delta',{output_index,item_id:item.id,content_index:0,delta:m.content});
      event('response.output_item.done',{output_index,item});
    });
    event('response.completed',{response:{...response,status:'completed',output,usage:{...usage,total_tokens:usage.input_tokens+usage.output_tokens}}});
  }
  res.end();
}
