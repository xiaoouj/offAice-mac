import {existsSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import type {BetaExcerpt} from '../shared/r1';
import {redact} from './security';

// This reader never instantiates a Beta Store. Opening one would run migrations and
// recovery hooks. Renderer input cannot change the pathname, SQL or entity names.
const betaFile=join(homedir(),'.airoom-mac-beta','data','airoom.sqlite');
export function betaMaterial(filter:string,key?:string,file=betaFile):BetaExcerpt[] {
  if(!existsSync(file))return [];
  const db=new DatabaseSync(file,{readOnly:true});
  try{
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1200; PRAGMA trusted_schema=OFF');
    const rows=db.prepare(`
    WITH material AS (
      SELECT 'r/'||r.id AS ref, json_extract(r.value,'$.title') AS title,
        json_extract(r.value,'$.updatedAt') AS at,
        CASE WHEN json_extract(r.value,'$.confirmedConclusionId')=json_extract(r.value,'$.conclusion.id')
             THEN '圆桌 · 已确认结论' ELSE '圆桌 · 评审摘要（未确认）' END AS source,
        coalesce(nullif(json_extract(r.value,'$.conclusion.body'),''),
                 nullif(json_extract(j.value,'$.conclusion.userSummary'),''),
                 json_extract(j.value,'$.conclusion.summary')) AS body
      FROM entities r LEFT JOIN entities j ON j.entity='flow_joint_reviews'
        AND j.id=json_extract(r.value,'$.reviewId') AND json_extract(j.value,'$.status')='completed'
      WHERE r.entity='roundtable_topics' AND (json_extract(r.value,'$.revealedAt') IS NOT NULL
        OR json_extract(r.value,'$.conclusion.body') IS NOT NULL)
      UNION ALL
      SELECT 'm/'||m.id, json_extract(t.value,'$.title'),json_extract(m.value,'$.at'),
        CASE WHEN json_extract(t.value,'$.roomId') LIKE 'desk:%' THEN '工位'
             WHEN json_extract(t.value,'$.roomId') LIKE 'project:%' THEN '会议室'
             WHEN json_extract(t.value,'$.roomId') LIKE 'roundtable:%' THEN '圆桌讨论'
             ELSE '茶歇室' END, json_extract(m.value,'$.text')
      FROM entities m JOIN entities t ON t.entity='room_threads' AND
        t.id=coalesce(json_extract(m.value,'$.threadId'),'room-main')
      WHERE m.entity='room_messages'
        AND coalesce(json_extract(m.value,'$.status'),'done')='done'
        AND coalesce(json_extract(m.value,'$.contextOnly'),0)=0
        AND coalesce(json_extract(m.value,'$.discussionStale'),0)=0
        AND (coalesce(json_extract(m.value,'$.system'),0)=0 OR json_extract(m.value,'$.kind')='summary')
        AND (json_extract(m.value,'$.author')<>'system' OR json_extract(m.value,'$.kind')='summary')
        AND json_extract(m.value,'$.text') NOT LIKE '围绕议题「%」审议下面已保存的意见。%'
    )
    SELECT ref,title,at,source,substr(body,1,?) AS material FROM material
      WHERE length(trim(body))>0 AND (?='' OR ref=?)
        AND (?='' OR instr(lower(coalesce(title,'')||source||body),lower(?))>0)
      ORDER BY at DESC LIMIT 60`).all(key?90001:120,key??'',key??'',filter,filter);
    return rows.map(row=>({
      ref:String(row.ref),at:String(row.at??''),title:redact(String(row.title||'未命名话题')).slice(0,100),
      source:'Beta · '+String(row.source),material:redact(String(row.material)),
    }));
  } finally {db.close();}
}
