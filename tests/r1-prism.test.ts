import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,realpathSync,mkdirSync,rmSync,existsSync,symlinkSync,writeFileSync,readFileSync,statSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import os from 'node:os';
import path from 'node:path';
import {applyMigration,scanMigration} from '../src/main/migrate';
import {sample,cacheFlag,hit,UsageMeter,sumMetrics} from '../src/shared/prism-usage';

const fakeBox={isEncryptionAvailable:()=>true,encryptString:(v:string)=>Buffer.from('R1'+v),decryptString:(v:Buffer)=>v.toString()};
function fixture(t:import('node:test').TestContext) {
  const home=realpathSync(mkdtempSync(path.join(os.tmpdir(),'prism-transfer-')));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const beta=home+'/.airoom-mac-beta/data',dest=home+'/r1';
  const put=(dir:string,kind:string,id:string,v:unknown)=>{
    const db=new DatabaseSync(dir+'/airoom.sqlite');
    try{db.prepare('INSERT OR REPLACE INTO entities VALUES(?,?,?)').run(kind,id,JSON.stringify(v));}finally{db.close();}
  };
  for(const dir of [beta,dest]){
    mkdirSync(dir,{recursive:true});
    const db=new DatabaseSync(dir+'/airoom.sqlite');
    db.exec('CREATE TABLE entities(entity TEXT,id TEXT,value TEXT,PRIMARY KEY(entity,id))');db.close();
  }
  const auth='/native/codex/home/auth.json',api='/secrets/acp-112233445566.secret';
  for(const file of [auth,api])mkdirSync(path.dirname(beta+file),{recursive:true});
  writeFileSync(beta+auth,'dummy');
  writeFileSync(beta+api,JSON.stringify({DEMO_KEY:'fixture'}));
  put(beta,'members','codex',{id:'codex',executor:'codex',name:'甲',persona:'角色说明',memory:'喜欢简短回复'});
  put(beta,'members','m-11223344',{id:'m-11223344',executor:'acp-112233445566',name:'乙'});
  put(beta,'executors','acp-112233445566',{id:'acp-112233445566',api:{protocol:'openai',baseUrl:'https://example.com/v1'},name:'API',secretKeys:['DEMO_KEY']});
  put(beta,'sessions','excluded',{id:'excluded'});
  const rows=(kind:string)=>{
    const db=new DatabaseSync(dest+'/airoom.sqlite',{readOnly:true});
    try{return db.prepare('SELECT value FROM entities WHERE entity=?').all(kind).map(r=>JSON.parse(String(r.value)));}finally{db.close();}
  };
  return {home,beta,dest,auth,api,rows,put,preview:()=>scanMigration('beta',home,dest)};
}
test('R1 Beta migration copies only selected settings, preserves source and refuses repeat',async t=>{
  const {home,beta,dest,auth,api,preview,rows}=fixture(t);
  const p=preview();
  assert.deepEqual(p.names,['甲','乙']);
  assert(!JSON.stringify(p).includes('fixture'));
  const result=await applyMigration('beta',home,dest,p.signature,true,fakeBox);
  assert.deepEqual(result.names,p.names);
  assert.equal(rows('members')[0].memory,'喜欢简短回复');
  assert.deepEqual(rows('sessions'),[]);
  assert.equal(statSync(dest+auth).mode&0o777,0o600);
  assert.equal(readFileSync(dest+api,'utf8'),'R1'+readFileSync(beta+api,'utf8'));
  assert.equal(readFileSync(beta+auth,'utf8'),'dummy');
  assert(preview().imported);
  await assert.rejects(applyMigration('beta',home,dest,preview().signature,true,fakeBox));
});
test('R1 migration excludes credentials on request and protects customized cards on stale preview',async t=>{
  const {home,dest,auth,api,put,preview,rows}=fixture(t);
  const signature=preview().signature;
  put(dest,'members','codex',{id:'codex',name:'本机卡片',executor:'codex'});
  await assert.rejects(applyMigration('beta',home,dest,signature,true,fakeBox));
  assert.deepEqual(preview().names,['乙']);
  await applyMigration('beta',home,dest,preview().signature,false,fakeBox);
  assert.equal(rows('members')[0].name,'本机卡片');
  assert(!existsSync(dest+api)&&!existsSync(dest+auth));
});
test('R1 migration rolls back files and partial records on a failed transaction',async t=>{
  const {home,dest,auth,api,preview,rows}=fixture(t);
  const db=new DatabaseSync(dest+'/airoom.sqlite');
  db.exec("CREATE TRIGGER fail BEFORE INSERT ON entities WHEN NEW.entity='settings' BEGIN SELECT RAISE(ABORT,'fixture'); END");
  db.close();
  await assert.rejects(applyMigration('beta',home,dest,preview().signature,true,fakeBox),/迁移失败/);
  assert(!existsSync(dest+auth)&&!existsSync(dest+api));
  assert.deepEqual(rows('members'),[]);
  assert(!preview().imported);
});
test('R1 migration ignores a symlink and reports a locked login without copying it',async t=>{
  const {home,beta,dest,auth,api,preview}=fixture(t);
  rmSync(beta+auth);symlinkSync(beta+api,beta+auth);
  assert(!preview().login.includes('Codex'));
  const r=await applyMigration('beta',home,dest,preview().signature,true,{...fakeBox,isEncryptionAvailable:()=>false});
  assert(r.skipped.some(s=>s.includes('重新登录')));
  const checked=new DatabaseSync(dest+'/airoom.sqlite',{readOnly:true});
  assert.equal(checked.prepare("SELECT json_array_length(value,'$.secretKeys') AS n FROM entities WHERE entity='executors'").get()?.n,0);
  checked.close();
  assert(!existsSync(dest+api)&&!existsSync(dest+auth));
});
test('R1 modern source converts a role and leaves the vault alone',async t=>{
  const {home,dest,rows}=fixture(t);
  mkdirSync(home+'/.ai-room');
  const db=new DatabaseSync(home+'/.ai-room/ai-room.sqlite');
  db.exec('CREATE TABLE settings(key TEXT PRIMARY KEY,value_json TEXT)');
  for(const [key,value] of Object.entries({modelServices:{a:{name:'One',provider:'deepseek'}},officeRoster:['gpt'],roleBindings:{gpt:{serviceId:'a',systemPrompt:'原人设'}}}))db.prepare('INSERT INTO settings VALUES(?,?)').run(key,JSON.stringify(value));
  db.close();
  const p=scanMigration('modern',home,dest);
  await applyMigration('modern',home,dest,p.signature,false,fakeBox);
  assert.equal(rows('members')[0].persona,'原人设');
  assert.equal(rows('members')[0].executor,rows('executors')[0].id);
});
test('Prism usage deduplicates cumulative samples, keeps missing values unknown, compares reported cache only',()=>{
  const meter=new UsageMeter();
  const report=(run:string,totalTokens:number)=>meter.record(sample(run,{threadId:'abc',tokenUsage:{total:{totalTokens},last:{totalTokens:20},modelContextWindow:100}})!);
  report('a',500);report('a',500);report('b',533);
  meter.record(sample('c',{used:0,size:128})!);
  meter.record(sample('d',{usage:{input_tokens:6,output_tokens:2,cache_read_input_tokens:4}})!);
  assert.equal(meter.runs.get('c')?.total,undefined);
  assert.equal(sumMetrics([...meter.runs.values()]).total,65);
  assert.equal(hit(meter.runs.get('d')!),.4);
  assert.equal(cacheFlag({input:10,cached:2},{input:10,cached:9}),'命中骤降');
  assert.equal(cacheFlag({input:30},{input:10,cached:9}),'');
  assert.equal(sample('a',{rateLimits:{}}),undefined);
});

import {Store} from '../src/backend/store';
test('Prism queries only new usage samples without sending conversation text to the dashboard',t=>{
  const data=mkdtempSync(path.join(os.tmpdir(),'prism-report-'));
  const store=new Store(data);t.after(()=>{store.close();rmSync(data,{recursive:true,force:true});});
  const base={fidelity:'native',provider:'codex',sessionId:'s',runId:'r',at:new Date().toISOString(),text:'fixture-content'} as const;
  store.appendEvent({...base,kind:'message',id:'m'});
  store.appendEvent({...base,kind:'usage',id:'u',data:{prompt_tokens:20,total_tokens:23,prompt_tokens_details:{cached_tokens:12},content:'fixture-content'}});
  const page=store.usagePage(0);
  assert.equal(page.samples.length,1);
  assert.equal(page.samples[0].cached,12);
  assert(!JSON.stringify(page).includes('fixture-content'));
  assert.deepEqual(store.usagePage(page.cursor).samples,[]);
  store.appendEvent({...base,kind:'usage',id:'u2',data:{size:3000,used:10}});
  assert.equal(store.usagePage(page.cursor).samples[0].limit,3000);
});
