import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {BUILTIN_MEMBERS,DEFAULT_SETTINGS,DEFAULT_PROFILE,isAcpId,normalizeExecutor,normalizeMember,splitSecretEnv} from '../shared/defaults';
import type {AcpExecutor,MemberProfile,PermissionMember,Settings,UserProfile} from '../shared/types';
import {API_KEY_VARIABLE} from '../shared/api-connection';
import type {Source,MigrationPreview,MigrationResult} from '../shared/r1-migration';
import {isPortraitId,PORTRAITS} from '../shared/portraits';
import {ModernStore} from './modern-store';

type CryptoBox={encryptString:(s:string)=>Buffer;decryptString:(b:Buffer)=>string;isEncryptionAvailable:()=>boolean};
type Transfer={file:string;label:string;kind:'asset'|'native'|'encrypted'|'modern';bytes?:Buffer;service?:{id:string;provider:string;baseUrl:string}};
type Plan={preview:MigrationPreview;members:MemberProfile[];executors:AcpExecutor[];profile?:UserProfile;settings:Settings;files:Transfer[];dirs:Set<string>;root:string};
const hash=(s:string|Buffer)=>createHash('sha256').update(s).digest('hex');
const included=(root:string,file:string)=>path.resolve(file).startsWith(path.resolve(root)+path.sep);
const isFile=(root:string,rel:string)=>{
  try{
    const file=path.resolve(root,rel),stat=fs.lstatSync(file);
    return included(root,file)&&stat.isFile()&&(rel.endsWith('.sqlite')||stat.size<=25*1024*1024)&&fs.realpathSync(file)===file;
  }catch{return false;}
};
const open=(file:string)=>{
  const db=new DatabaseSync(file,{readOnly:true});
  db.exec('PRAGMA query_only=ON;PRAGMA trusted_schema=OFF;PRAGMA busy_timeout=1500;BEGIN');
  return db;
};
function one<T>(db:DatabaseSync,entity:string,id:string,def:T):T {
  const row=db.prepare('SELECT value FROM entities WHERE entity=? AND id=?').get(entity,id);
  return row?JSON.parse(String(row.value)):def;
}
function all<T>(db:DatabaseSync,entity:string):T[]{
  return db.prepare('SELECT value FROM entities WHERE entity=? ORDER BY rowid').all(entity).map(row=>JSON.parse(String(row.value)));
}
const starter=(m:MemberProfile)=>{
  const base=BUILTIN_MEMBERS.find(b=>b.id===m.id);
  if(!base)return false;
  const expected:MemberProfile={...base,name:({codex:'GPT',dsh:'大肥鱼',claude:'Claudia'} as Record<string,string>)[m.id],createdAt:m.createdAt};
  return Object.keys({...m,...expected}).every(k=>m[k as keyof MemberProfile]===expected[k as keyof MemberProfile]);
};
const paths=(home:string,source:Source)=>source==='beta'?path.join(home,'.airoom-mac-beta','data'):path.join(home,'.ai-room');
const validAsset=(file?:string)=>!!file&&/^[a-f0-9-]{8,64}\.(png|jpe?g|webp|gif)$/i.test(file);

function plan(source:Source,home:string,dest:string):Plan{
  if(source!=='beta'&&source!=='modern')throw Error('未知版本');
  const root=paths(home,source),file=source==='beta'?'airoom.sqlite':'ai-room.sqlite';
  const preview:MigrationPreview={source,available:isFile(root,file),imported:false,names:[],connections:[],login:[],skipped:[],signature:''};
  const p:Plan={preview,root,files:[],members:[],executors:[],settings:structuredClone(DEFAULT_SETTINGS),dirs:new Set()};
  if(!preview.available)return p;
  const target=open(path.join(dest,'airoom.sqlite'));
  try{
    const previous=one(target,'r1_migration',source,false);
    preview.imported=Boolean(previous);
    const current=all<MemberProfile>(target,'members'),existing=all<AcpExecutor>(target,'executors');
    p.settings={...p.settings,...one(target,'settings','main',{})};
    const db=open(path.join(root,file));
    try{
      if(source==='beta')readBeta(p,db,dest);else readModern(p,db);
    }finally{db.close();}
    const conflicts=new Set<string>();
    p.executors=p.executors.filter(ex=>{
      const prior=existing.find(e=>e.id===ex.id);
      if(!prior&&!one(target,'removed_providers',ex.id,false))return true;
      if(!prior||prior.api?.baseUrl!==ex.api?.baseUrl||prior.command!==ex.command)conflicts.add(ex.id);
      preview.skipped.push(ex.name+' · 已有或已移除的连接');
      return false;
    });
    let count=current.length;
    p.members=p.members.filter(m=>{
      const prev=current.find(x=>x.id===m.id);
      if(conflicts.has(m.executor)||prev&&(previous||!starter(prev))||current.some(x=>x.id!==m.id&&x.name===m.name)||one(target,'removed_members',m.id,false)){
        preview.skipped.push(m.name+' · 保留 R1 设置');return false;
      }
      if(!prev&&++count>16){preview.skipped.push(m.name+' · 成员已满');return false;}
      return true;
    });
    if(one(target,'profile','main',null))p.profile=undefined;
    const selected=new Set(p.members.map(m=>m.executor));
    if(source==='beta'){
      const initial={...structuredClone(DEFAULT_SETTINGS),...one<Partial<Settings>>(target,'settings','main',{})};
      for(const id of ['codex','claude','dsh'] as const)if(!selected.has(id)) {
        if(initial.paths[id])p.settings.paths[id]=initial.paths[id];else delete p.settings.paths[id];
        if(id==='dsh')p.settings.dshProfile=initial.dshProfile;
        if(id==='claude')p.settings.claudeAuthMode=initial.claudeAuthMode;
      }
      for(const dir of p.dirs)if(![...Object.values(p.settings.paths),...p.executors.map(e=>e.command)].some(cmd=>cmd&&included(path.join(dest,dir),cmd)))p.dirs.delete(dir);
    }
    p.files=p.files.filter(t=>{
      if(fs.existsSync(path.join(dest,t.file)))return false;
      if(t.kind==='asset')return [p.profile?.avatar,...p.members.flatMap(m=>[m.avatar,m.portrait])].includes(path.basename(t.file));
      if(t.kind==='native'||t.kind==='encrypted'){
        const owner=t.file.startsWith('native/')?t.file.split('/')[1]:t.file==='deepseek.secret'?'dsh':t.file.includes('claude')?'claude':null;
        if(owner&&!selected.has(owner as PermissionMember))return false;
      }
      const acp=t.file.match(/^secrets\/(acp-[a-z0-9]+)\.secret$/);
      if(acp&&!p.executors.some(x=>x.id===acp[1]))return false;
      return true;
    });
    preview.names=p.members.map(m=>m.name);
    preview.connections=p.executors.map(e=>e.name);
    if(source==='beta')for(const id of ['codex','dsh','claude'] as const){
      if(p.members.some(m=>m.executor===id)&&p.settings.paths[id])preview.connections.push(id==='dsh'?'DSH':id==='codex'?'Codex':'Claude');
    }
    preview.login=[...new Set(p.files.filter(t=>t.kind!=='asset').map(t=>t.label))];
    preview.signature=hash(JSON.stringify([source,p.members,p.executors,p.profile,p.settings,p.files.map(f=>[f.file,f.service]),preview.skipped],(key,val)=>key==='createdAt'?undefined:val));
  }finally{target.close();}
  return p;
}

function readBeta(p:Plan,db:DatabaseSync,dest:string){
  const saved=one<Settings>(db,'settings','main',DEFAULT_SETTINGS);
  const members=all<MemberProfile>(db,'members');
  const add=(file:string,label:string,kind:Transfer['kind']='native')=>{
    if(isFile(p.root,file))p.files.push({file,label,kind});
  };
  const asset=(name?:string)=>{
    if(!name||!validAsset(name)||!isFile(p.root,'assets/'+name))return undefined;
    add('assets/'+name,'立绘','asset');return name;
  };
  function program(file:string|undefined,owner:string){
    if(!file||!path.isAbsolute(file)||!fs.existsSync(file))return;
    const rel=path.relative(p.root,file);
    if(!included(p.root,file))return file;
    const dir=rel.match(/^members\/(codex|dsh|claude|antigravity|gemini)\/[a-z0-9][a-z0-9._+-]*(?=\/)/i)?.[0];
    if(!dir||fs.realpathSync(path.join(p.root,dir))!==path.join(p.root,dir)||!included(path.join(p.root,dir),fs.realpathSync(file)))return;
    if(owner!=='acp'&&dir.split('/')[1]!==owner)return;
    if(!fs.existsSync(path.join(dest,dir)))p.dirs.add(dir);
    return path.join(dest,rel);
  }
  const profile=one<UserProfile>(db,'profile','main',DEFAULT_PROFILE);
  p.profile={name:String(profile.name||'你').slice(0,40),avatar:asset(profile.avatar)};
  const config=p.settings;
  if(!Object.values(config.paths).some(Boolean)&&config.networkMode==='tun'&&saved.networkMode==='proxy'&&/^https?:\/\/(127\.0\.0\.1|localhost):\d{1,5}$/.test(saved.proxyUrl)){
    config.networkMode='proxy';config.proxyUrl=saved.proxyUrl;
  }
  for(const id of ['codex','claude','dsh'] as const){
    if(!members.some(m=>m.executor===id)||config.paths[id])continue;
    const command=program(saved.paths?.[id],id);
    if(command)config.paths[id]=command;
    else if(saved.paths?.[id])p.preview.skipped.push(id+' · 程序路径失效');
    if(id==='codex')add('native/codex/home/auth.json','Codex');
    if(id==='claude'){
      add('native/claude/.credentials.json','Claude');
      add('secrets/claude-api.secret','Claude API','encrypted');
      add('claude-token.secret','Claude','encrypted');
      config.claudeAuthMode=saved.claudeAuthMode;
    }
    if(id==='dsh'){
      const name=saved.dshProfile;
      if(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(name)){
        config.dshProfile=name;
        for(const f of ['package.json','cordis.yml','cordis.patch.yml','pnpm-workspace.yaml'])add('native/dsh/profiles/'+name+'/'+f,'DSH 配置');
      }
      add('native/dsh/.credentials.yaml','DSH');
      add('deepseek.secret','DeepSeek API','encrypted');
    }
  }
  for(const item of all<AcpExecutor>(db,'executors')){
    if(!isAcpId(item.id)||!members.some(m=>m.executor===item.id))continue;
    try{
      const command=item.api?'':program(item.command,'acp');
      if(!item.api&&!command)throw Error();
      const ex=normalizeExecutor({...item,permissions:undefined,command,env:splitSecretEnv(item.env??{}).plain},undefined,item.id);
      ex.secretKeys=(item.secretKeys??[]).filter(x=>/^[A-Z0-9_]+$/i.test(x));
      p.executors.push(ex);
      add('secrets/'+item.id+'.secret',ex.name,'encrypted');
    }catch{p.preview.skipped.push(item.name+' · 需要重新接入');}
  }
  for(const m of members){
    if(!['codex','dsh','claude'].includes(m.id)&&!/^m-[a-z0-9-]{6,64}$/i.test(m.id)||isAcpId(m.executor)&&!p.executors.some(e=>e.id===m.executor)){
      p.preview.skipped.push(m.name+' · 未找到可用连接');continue;
    }
    const clean=normalizeMember({...m,portrait:asset(m.portrait),avatar:asset(m.avatar)},undefined,m.id);
    clean.createdAt=m.createdAt??clean.createdAt;
    p.members.push(clean);
    const id=m.executor;
    if(saved.models?.[id])config.models[id]??=saved.models[id];
    if(saved.efforts?.[id])config.efforts[id]??=saved.efforts[id];
  }
}

function readModern(p:Plan,db:DatabaseSync){
  const get=<T>(key:string,def:T):T=>{
    const row=db.prepare('SELECT value_json FROM settings WHERE key=?').get(key);
    return row?JSON.parse(String(row.value_json)):def;
  };
  type Service={name:string;provider:string;modelId?:string;baseUrl?:string;engine?:string};
  type Custom={id:string;name:string;desc?:string;avatarUrl?:string;portraitUrl?:string};
  const services=get<Record<string,Service>>('modelServices',{});
  const matched=new Map<string,AcpExecutor>();
  for(const [id,s] of Object.entries(services)){
    if(s.engine?.startsWith('acp:')||!['openai','deepseek','gemini','stepfun'].includes(s.provider))continue;
    try{
      const protocol=s.provider==='gemini'?'gemini':'openai';
      const baseUrl=s.baseUrl||({openai:'https://api.openai.com/v1',gemini:'https://generativelanguage.googleapis.com/v1beta',deepseek:'https://api.deepseek.com',stepfun:'https://api.stepfun.com/v1'} as Record<string,string>)[s.provider];
      const ex=normalizeExecutor({name:s.name,api:{protocol,baseUrl},model:s.modelId},undefined,('acp-'+hash('modern/'+id).slice(0,12)) as AcpExecutor['id']);
      ex.secretKeys=[API_KEY_VARIABLE];
      matched.set(id,ex);p.executors.push(ex);
      if(isFile(p.root,'vault.enc.json')&&isFile(p.root,'.vault.key'))p.files.push({kind:'modern',label:ex.name+' API',file:'secrets/'+ex.id+'.secret',service:{id,provider:s.provider,baseUrl:s.baseUrl||''}});
    }catch{p.preview.skipped.push(s.name+' · 协议不兼容');}
  }
  const bindings=get<Record<string,{systemPrompt?:string;modelId?:string;serviceId?:string;engine?:string}>>('roleBindings',{});
  const characters=get<Custom[]>('customCharacters',[]);
  const images=get<Record<string,Partial<Custom>>>('characterArtOverrides',{});
  const efforts=get<Record<string,string>>('reasoningEfforts',{});
  const active=get('activeProvider',''),fallback=get('lastService:'+active,'');
  function art(value?:string){
    const match=typeof value==='string'&&value.length<16000000&&value.match(/^data:image\/(png|jpg|jpeg|webp|gif);base64,([a-z0-9+/=]+)$/i);
    if(!match)return;
    const bytes=Buffer.from(match[2],'base64'),file=hash(bytes)+'.'+match[1];
    p.files.push({file:'assets/'+file,kind:'asset',label:'立绘',bytes});return file;
  }
  const roles=new Set([...get<string[]>('officeRoster',[]),...characters.map(c=>c.id),...Object.keys(bindings)]);
  for(const id of roles){
    const custom=characters.find(c=>c.id===id),binding=bindings[id],sid=binding?.serviceId||fallback;
    const kind=binding?.engine||services[sid]?.engine;
    const native=({'acp:codex':'codex','acp:claude':'claude','acp:dsh':'dsh'} as Record<string,PermissionMember>)[kind||''];
    const executor=native??matched.get(sid)?.id;
    const template=({opus:'claude',deepseek:'dsh',gpt:'codex'} as Record<string,string>)[id]??id;
    const name=custom?.name??(id==='opus'?'Opus':id==='ernie'?'Ernie':isPortraitId(template)?PORTRAITS[template].name:id);
    if(!executor){p.preview.skipped.push(name+' · 需要手动绑定服务');continue;}
    const card=normalizeMember({name,executor,templateId:template,persona:binding?.systemPrompt||custom?.desc,model:binding?.modelId,effort:efforts[id],portrait:art(images[id]?.portraitUrl||custom?.portraitUrl),avatar:art(images[id]?.avatarUrl||custom?.avatarUrl)},undefined,'m-'+hash('modern/'+id).slice(0,12));

    p.members.push(card);
  }
}

export const scanMigration=(source:Source,home:string,dest:string)=>plan(source,home,dest).preview;
export async function applyMigration(source:Source,home:string,dest:string,signature:string,login:boolean,box:CryptoBox):Promise<MigrationResult>{
  const p=plan(source,home,dest),v=p.preview;
  if(!v.available||v.imported||!signature||signature!==v.signature)throw Error('来源已变化或已迁移，请重新检查。');
  if(!p.members.length&&!p.executors.length)throw Error('没有可合并的成员或连接。');
  if(!login&&source==='beta'){
    const current=open(path.join(dest,'airoom.sqlite'));
    try{
      const before=one(current,'settings','main',DEFAULT_SETTINGS);
      p.settings.dshProfile=before.dshProfile;
      p.settings.claudeAuthMode=before.claudeAuthMode;
    }finally{current.close();}
  }
  const created:string[]=[],copied=new Set<string>(),warnings=new Set(v.skipped);
  const target=new DatabaseSync(path.join(dest,'airoom.sqlite'));
  let modern:ModernStore|undefined;
  function write(rel:string,buf:Buffer){
    const file=path.join(dest,rel),parent=path.dirname(file);
    if(!included(dest,file))throw Error('无效的资料路径');
    fs.mkdirSync(parent,{recursive:true,mode:0o700});
    if(fs.realpathSync(parent)!==parent)throw Error('目标不是本机资料目录');
    if(fs.existsSync(file))return;
    fs.writeFileSync(file,buf,{mode:0o600,flag:'wx'});created.push(file);
  }
  try{
    for(const dir of p.dirs){
      const to=path.join(dest,dir);
      fs.mkdirSync(path.dirname(to),{mode:0o700,recursive:true});
      if(fs.realpathSync(path.dirname(to))!==path.dirname(to)||fs.existsSync(to))throw Error('程序路径冲突');
      created.push(to);
      await promisify(execFile)('/bin/cp',['-cR',path.join(p.root,dir),to]);
    }
    for(const t of p.files){
      if(t.kind!=='asset'&&!login)continue;
      if(t.kind==='modern'&&(!isFile(p.root,'vault.enc.json')||!isFile(p.root,'.vault.key')))throw Error('来源文件已变更');
      if(t.kind==='modern'||t.kind==='encrypted'){
        try{
          if(!box.isEncryptionAvailable())throw Error();
          let value='';
          if(t.service){
            modern??=new ModernStore(p.root);
            const key=modern.get(t.service.id,t.service.provider,t.service.baseUrl);
            if(!key)throw Error();
            value=JSON.stringify({[API_KEY_VARIABLE]:key});
          }else{
            if(!isFile(p.root,t.file))throw Error();
            value=box.decryptString(fs.readFileSync(path.join(p.root,t.file)));
            if(t.file.startsWith('secrets/acp-')&&!Object.keys(JSON.parse(value)).length)throw Error();
          }
          if(!value)throw Error();
          write(t.file,box.encryptString(value));copied.add(t.label);
        }catch{warnings.add(t.label+' · 请重新登录或填写密钥');}
      }else{
        if(!t.bytes&&!isFile(p.root,t.file))throw Error('来源文件已变更');
        write(t.file,t.bytes??fs.readFileSync(path.join(p.root,t.file)));
        if(t.kind==='native')copied.add(t.label);
      }
    }
    target.exec('BEGIN IMMEDIATE');
    const stmt=target.prepare('INSERT INTO entities(entity,id,value) VALUES(?,?,?) ON CONFLICT(entity,id) DO UPDATE SET value=excluded.value');
    function put(kind:string,id:string,value:unknown){stmt.run(kind,id,JSON.stringify(value));}
    for(const ex of p.executors){
      // A key name from the source does not prove the key was usable in R1.
      if(!isFile(dest,'secrets/'+ex.id+'.secret'))ex.secretKeys=[];
      put('executors',ex.id,ex);p.settings.permissions[ex.id]=ex.permissions;
      if(ex.model)p.settings.models[ex.id]??=ex.model;
    }
    for(const m of p.members)put('members',m.id,m);
    if(p.profile)put('profile','main',p.profile);
    put('settings','main',p.settings);
    put('r1_migration',source,{at:new Date().toISOString(),names:v.names,login:[...copied]});
    target.exec('COMMIT');
    return {names:v.names,copied:[...copied],skipped:[...warnings]};
  }catch{
    try{target.exec('ROLLBACK');}catch{}
    for(const f of created.reverse())fs.rmSync(f,{recursive:true,force:true});
    throw Error('迁移失败，已取消本次修改。请检查磁盘空间、文件权限和来源。');
  }finally{target.close();}
}
