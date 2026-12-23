// R1 counts a dispatch once. No prompt, reply, file name or raw native payload is exposed.
export type Metrics={total?:number;input?:number;cached?:number;context?:number;limit?:number};
export type Sample=Metrics & {run:string;thread?:string;cumulative?:Metrics};
export type UsagePage={cursor:number;samples:Sample[]};
const n=(x:unknown)=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=0?x:undefined;
function tokens(x:any):Metrics{
  if(!x)return {};
  const cached=n(x.cachedInputTokens??x.prompt_tokens_details?.cached_tokens??x.input_tokens_details?.cached_tokens??x.cache_read_input_tokens??x.prompt_cache_hit_tokens??x.cachedContentTokenCount);
  const extra=x.cache_read_input_tokens!=null||x.cache_creation_input_tokens!=null?(cached??0)+(n(x.cache_creation_input_tokens)??0):0;
  const raw=n(x.inputTokens??x.input_tokens??x.prompt_tokens??x.promptTokenCount),input=raw==null?undefined:raw+extra;
  const out=n(x.outputTokens??x.output_tokens??x.completion_tokens??x.candidatesTokenCount);
  const total=n(x.totalTokens??x.total_tokens??x.totalTokenCount)??(input!=null&&out!=null?input+out:undefined);
  return {total,input,cached};
}
export function sample(run:string,data:any):Sample|undefined {
  const native=data?.tokenUsage;
  const current=tokens(native?.last??data?.usage??data);
  const context=n(data?.used??native?.last?.totalTokens),limit=n(data?.size??native?.modelContextWindow);
  if(current.total==null&&context==null&&current.cached==null)return;
  return {run,...current,context,limit,...(native?.total&&typeof data.threadId==='string'?{thread:data.threadId,cumulative:tokens(native.total)}:{})};
}
export class UsageMeter{
  runs=new Map<string,Metrics>();
  private totals=new Map<string,Metrics>();
  record(s:Sample){
    const prior=this.runs.get(s.run)??{};
    const metric:Metrics={...prior};
    if(s.context!=null){metric.context=s.context;metric.limit=s.limit;}
    if(s.thread&&s.cumulative?.total!=null){
      const prev=this.totals.get(s.thread);
      if(prev?.total!==s.cumulative.total){
        for(const key of ['total','input','cached'] as const){
          const a=prev?.[key],b=s.cumulative[key];
          const delta=a!=null&&b!=null&&b>=a&&prev!.total!<s.cumulative.total?b-a:s[key];
          if(delta!=null)metric[key]=(prior[key]??0)+delta;
        }
      }
      this.totals.set(s.thread,s.cumulative);
    }else for(const key of ['total','input','cached'] as const)if(s[key]!=null)metric[key]=s[key];
    this.runs.set(s.run,metric);
  }
}
export function sumMetrics(items:Metrics[]){
  const sum:Metrics={};
  for(const item of items){
    if(item.total!=null)sum.total=(sum.total??0)+item.total;
    if(item.input!=null&&item.cached!=null){
      sum.input=(sum.input??0)+item.input;
      sum.cached=(sum.cached??0)+item.cached;
    }
  }
  return sum;
}
export const hit=(m:Metrics)=>m.input&&m.cached!=null&&m.cached<=m.input?m.cached/m.input:undefined;
export function cacheFlag(m:Metrics,prev?:Metrics){
  const ratio=hit(m),last=prev&&hit(prev);
  if(ratio==null)return '';
  if(ratio===0)return last?'命中归零':'未命中';
  return last!=null && last-ratio>=0.5?'命中骤降':'';
}
