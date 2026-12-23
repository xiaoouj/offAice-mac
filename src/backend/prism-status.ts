// Optional terminal display. The desktop app never installs a shell hook.
import {DatabaseSync} from 'node:sqlite';
import {homedir} from 'node:os';
import path from 'node:path';
import {UsageMeter,sample,sumMetrics,hit} from '../shared/prism-usage';
import {quotaFresh} from '../shared/quota';
import type {QuotaWindow} from '../shared/types';
const flag=(name:string)=>process.argv.find(x=>x.startsWith('--'+name+'='))?.split('=')[1];
const lang=flag('lang'),member=flag('member');
const labels=lang==='en'?['Cache','Context','5h','7d']:lang==='zh-TW'?['快取','上下文','5 小時','每週']:['缓存','上下文','5 小时','每周'];
const percent=(n?:number)=>n==null?'—':Math.round(100*n)+'%';
const dir=process.env.AIROOM_DATA_DIR||path.join(homedir(),'.airoom-r1','data');
function status(db:DatabaseSync){
  db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN');
  const runs=db.prepare(`SELECT r.id, json_extract(r.value,'$.provider') AS provider,
    COALESCE(json_extract(s.value,'$.memberId'),json_extract(r.value,'$.provider')) AS member
    FROM entities r LEFT JOIN entities s ON s.entity='sessions' AND json_extract(r.value,'$.sessionId')=s.id
    WHERE r.entity='runs' AND json_extract(r.value,'$.delivery') IN ('confirmed','sent')
    ORDER BY json_extract(r.value,'$.createdAt') DESC`).all().filter(r=>!member||r.member===member);
  const ids=new Set(runs.map(r=>r.id)),meter=new UsageMeter();
  if(ids.size)for(const row of db.prepare("SELECT run_id,json_extract(value,'$.data') AS data FROM events WHERE json_extract(value,'$.kind')='usage' ORDER BY sequence").iterate()){
    if(!ids.has(row.run_id)||typeof row.data!=='string')continue;
    const info=sample(String(row.run_id),JSON.parse(row.data));
    if(info)meter.record(info);
  }
  const total=sumMetrics([...meter.runs.values()]),last=meter.runs.get(String(runs[0]?.id));
  const owner=member?db.prepare("SELECT json_extract(value,'$.executor') AS p FROM entities WHERE entity='members' AND id=?").get(member)?.p:runs[0]?.provider;
  const windows=db.prepare("SELECT id,value FROM entities WHERE entity='quotas'").all().filter(r=>!owner||r.id===owner).flatMap(r=>JSON.parse(String(r.value)).windows??[]) as QuotaWindow[];
  function remaining(label:string){
    const w=windows.find(w=>quotaFresh(w)&&w.label===label&&w.usedPercent!=null);
    return percent(w?1-w.usedPercent!/100:undefined);
  }
  const fields=[percent(hit(total)),percent(last?.limit&&last.context!=null?last.context/last.limit:undefined),remaining('5 小时'),remaining('每周')];
  return ['Token '+(total.total?.toLocaleString('en-US')??'—'),...fields.map((f,i)=>labels[i]+' '+f)].join('  |  ');
}
try{
  const db=new DatabaseSync(path.join(dir,'airoom.sqlite'),{readOnly:true});
  try{console.log(status(db));}finally{db.close();}
}catch{console.error('R1 · '+(lang==='en'?'Local usage unavailable':'本地用量暂不可用'));process.exitCode=1;}
