import type { ChangeSetRecord, CommandApprovalRecord } from '@ai-room/contracts';

export const WATCH = { interval:15_000, quiet:15_000, starvation:120_000, soft:180_000, hard:360_000 };
export const HANDOFF = { max:10_000, delta:6_000, files:50, tasks:16, posts:8, own:2, ownSize:1500 };
export function excerpt(text:string, max:number) {
  if (text.length<=max) return text;
  const marker='\n…[节选，完整内容见工位记录]…\n';
  if(max<=marker.length+4) return text.slice(0,max);
  const head=Math.floor((max-marker.length)*0.65);
  return text.slice(0,head)+marker+text.slice(-(max-marker.length-head));
}

// Structural data is untrusted model output. Only the broker can attest to operations.
export type WorkerReport = {status:'done'|'blocked'|'needs_check'; summary:string; artifacts:string[];checks?:string[];openIssues?:string[]};
export function parseReport(text:string): WorkerReport | null {
  try {
    const obj=JSON.parse(text.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,''));
    if(!['done','blocked','needs_check'].includes(obj.status) || typeof obj.summary!=='string'|| !obj.summary.trim())return null;
    obj.artifacts??=obj.changedFiles;
    for(const key of ['checks','openIssues'])if(obj[key]!==undefined&&(!Array.isArray(obj[key])||obj[key].some((x:unknown)=>typeof x!=='string')))return null;
    if(obj.artifacts!==undefined && (!Array.isArray(obj.artifacts)||obj.artifacts.some((a:unknown)=>typeof a!=='string')))return null;
    return {status:obj.status,summary:obj.summary,artifacts:obj.artifacts??[],checks:obj.checks,openIssues:obj.openIssues};
  } catch {return null}
}

// Some compatible endpoints serialize a tool envelope into the assistant's
// text channel. Treat a single complete report as DATA only. Never dispatch an
// operation from this parser. Unknown, mixed or truncated envelopes fail closed.
const dsmlTag=/<\/?\s*[|｜]{1,2}\s*DSML\s*[|｜]{1,2}\s*/i;
export function textReport(text:string):WorkerReport|null {
  if(text.length>64_000 || !dsmlTag.test(text))return null;
  const source=text.trim().replace(/<(\/?)\s*[|｜]{1,2}\s*DSML\s*[|｜]{1,2}\s*/gi,'<$1ds:');
  const envelope=/^<ds:(calls|function_calls)>\s*<ds:invoke\s+name="complete_task">\s*([\s\S]*?)\s*<\/ds:invoke>\s*<\/ds:\1>$/.exec(source);
  if(!envelope)return null;
  const fields:Record<string,unknown>=Object.create(null);
  const param=/<ds:parameter\s+name="(status|summary|artifacts|checks|openIssues)"\s+string="(true|false)">([\s\S]*?)<\/ds:parameter>\s*/y;
  const body=envelope[2];
  let offset=0;
  while(offset<body.length){
    const part=param.exec(body);
    if(!part||Object.hasOwn(fields,part[1])||/<\/?ds:/i.test(part[3]))return null;
    const [,key,type,raw]=part;
    const scalar=key==='summary'||key==='status';
    if(scalar!==(type==='true'))return null;
    try{fields[key]=scalar?raw.trim():JSON.parse(raw)}
    catch{return null}
    offset=param.lastIndex;
  }
  if(!Array.isArray(fields.artifacts))return null;
  return parseReport(JSON.stringify(fields));
}
export function reportBody(report:WorkerReport) {
  return [report.summary,...(report.checks??[]).map(s=>'核对：'+s),...(report.openIssues??[]).map(s=>'待核对：'+s)].join('\n');
}
export function readableOutput(text:string) {
  if(!text||!dsmlTag.test(text))return text;
  const report=textReport(text);
  if(report)return reportBody(report);
  // Never paint or forward the payload of a text-encoded tool request.
  const before=text.slice(0,text.search(dsmlTag)).trimEnd();
  return [before,'模型返回了无法识别的工具请求，未执行。请让它用文字说明结论。'].filter(Boolean).join('\n\n');
}

/** A follow-up can verify an earlier edit on this task. Keep the actual write
 * and its run id. A path from another checkout or an unapproved edit never counts. */
export function taskChanges<T extends Pick<ChangeSetRecord,'id'|'sessionId'|'workspaceId'|'runId'|'relativePath'|'status'|'appliedHash'>>(
  chronological:T[],sessionId:string,checkoutId:string|null,runId:string|undefined
){
  const same=chronological.filter(c=>c.sessionId===sessionId&&c.workspaceId===checkoutId);
  const lastApplied=new Map<string,string>();
  for(const c of same)if(c.status==='applied'&&c.appliedHash)lastApplied.set(c.relativePath,c.id);
  return same.filter(c=>c.runId===runId||c.status==='pending'||c.status==='conflict'||lastApplied.get(c.relativePath)===c.id);
}

export function attest(input:{
  runId:string; checkoutId:string|null; expectedFiles?:string[]; report:WorkerReport|null; text:string;
  changes:ChangeSetRecord[]; commands:CommandApprovalRecord[]; hash:(file:string)=>string|null;
  operations:{opId:string;tool:string;status:string}[];
}) {
  const {runId,checkoutId,report,changes,commands,operations}=input;
  const summary=excerpt(readableOutput(report?.summary || input.text).trim(),1200);
  const receipts=commands.map(c=>({opId:c.id,tool:'run_command',status:c.status,exitCode:c.exitCode,
    timedOut:c.exitCode===124||/timed out|超时/i.test(c.outputPreview),cancelled:c.status==='cancelled'}));
  const writes=changes.map(c=>({opId:c.id,tool:'propose_file_change',status:c.status,path:c.relativePath,sha256:c.appliedHash,
    ...(c.runId===runId?{}:{sourceRunId:c.runId,carried:true})}));
  const files=new Map<string,string>();
  const pending=changes.some(c=>c.status==='pending'||c.status==='conflict');
  let problem='';
  for(const c of changes) if(c.status==='applied' && c.appliedHash)files.set(c.relativePath,c.appliedHash);
  for(const [file,hash] of files) if(input.hash(file)!==hash)problem='文件版本已变化：'+file;
  for(const file of new Set([...(input.expectedFiles??[]),...(report?.artifacts??[])])){
    const oldOnly=files.has(file)&&!changes.some(c=>c.runId===runId&&c.relativePath===file&&c.status==='applied');
    if(oldOnly&&((input.expectedFiles??[]).includes(file)||!receipts.some(r=>r.status==='completed'&&r.exitCode===0&&!r.timedOut))){
      problem='只有历史写入回执，缺少本轮验证：'+file;break;
    }
    if(!files.has(file)&& !changes.some(c=>c.relativePath===file&&c.status==='pending')){
      problem='缺少本轮写入回执：'+file; break;
    }
  }
  if(operations.some(op=>op.status==='unknown'))problem='存在未结束的工具操作';
  if(changes.some(c=>!['applied','pending'].includes(c.status)))problem='存在冲突、拒绝或取消的写入';
  if(receipts.some(r=>r.status!=='completed'||r.exitCode!==0||r.timedOut))problem='命令失败、被拒绝或未完成';
  if(operations.some(op=>op.status==='failed'&&['propose_file_change','run_command'].includes(op.tool)))
    problem='写入或命令未成功，需核对后返工';
  const canVerify=report?.status==='needs_check' && !problem && !pending && files.size>0;
  const negative=!report && /(?:遇到阻塞|无法完成|未(?:能)?(?:创建|写入|完成|交付)|任务阻塞|^blocked\b|^无法执行)/i.test(summary);
  const blocked=report?.status==='blocked'||negative;
  if(blocked)problem='工位报告阻塞';
  else if(!problem && (report?.status==='needs_check'||!summary))problem='工位需要核对';
  if(!problem && report?.status==='done' && (report.openIssues?.length??0)>0)problem='工位报告了未解决的问题';
  const status=blocked?'blocked':problem?'needs_check':pending?'pending':'done';
  return {runId, status, summary, requiresVerification:canVerify&&!blocked,
    checks:report?.checks?.slice(0,16)??[],openIssues:report?.openIssues?.slice(0,16)??[], structured:Boolean(report), reason:problem||(pending?'等待写入审批':''),
    evidence:{trust:'host_attested' as const,checkoutId,headOid:null as string|null,treeOid:null as string|null,capturedAt:new Date().toISOString(),files:[...files].map(([path,sha256])=>({path,sha256})),
      operations:[...operations,...writes,...receipts]}, ready:status==='done'&&Boolean(report)};
}
export type Delivery=ReturnType<typeof attest>;

export function handoff(directive:string, sections:string[], output:string, max=HANDOFF.max as number) {
  const first=excerpt(directive,Math.floor(max*0.40));
  const details=excerpt(sections.filter(Boolean).join('\n'),Math.floor(max*0.28));
  const prefix=[first,details].filter(Boolean).join('\n')+'\n';
  return prefix+excerpt(output,max-prefix.length);
}
