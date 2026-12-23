import { _electron as electron,expect } from '@playwright/test';
import {isolatedTestEnvironment, cleanupTestEnvironment} from './test-environment.mjs';
import path from 'node:path';
import {mkdir,copyFile} from 'node:fs/promises';
const output=path.resolve('.test-cache/r1');
const profile=isolatedTestEnvironment(),env={...profile.env,HOME:process.env.HOME,PATH:'/usr/bin:/bin:/usr/sbin:/sbin'};
delete env.ELECTRON_RUN_AS_NODE;
const launch=()=>electron.launch({...process.argv.includes('--dev')?{args:[process.cwd()]}:{args:['--use-mock-keychain'],executablePath:path.resolve('release-mac/mac-arm64/AIROOM R1.app/Contents/MacOS/AIROOM R1')},env,timeout:25000});
let app,page;
const errors=[];
async function start(){
  app=await launch();page=await app.firstWindow();page.setDefaultTimeout(6800);
  page.on('pageerror',e=>errors.push(e.message));
  await page.getByText('本机工作台已连接',{exact:true}).waitFor({timeout:22000});
}
const btn=name=>page.getByRole('button',{name,exact:true});
const snap=name=>page.screenshot({path:path.join(output,name+'.png'),scale:'css'});
const delay=n=>page.waitForTimeout(n);
import {existsSync} from 'node:fs';
const call=(method,params={})=>page.evaluate(([method,params])=>window.airoom.invoke(method,params),[method,params]);
const state=()=>call('snapshot');
import http from 'node:http';
import assert from 'node:assert/strict';
import {writeFile,readFile} from 'node:fs/promises';
const key='isolated-fake-key',model='auto/minimax-m4';
let count=0,testRoot;
const server=http.createServer(async(req,res)=>{
 if(req.url==="/v1/models"){res.end(JSON.stringify({data:[{id:model}]}));return;}
 let raw='';for await(const chunk of req)raw+=chunk;
 const body=JSON.parse(raw);
 assert.equal(req.headers.authorization,'Bearer '+key);assert.equal(body.model,model);
 const names=body.tools?.map(t=>t.function.name);
 console.log('request',++count,names,JSON.stringify(body.messages.at(-1)).slice(-250));
 if(names?.includes('Read')||names?.includes('exec_command')){
   const cc=names.includes('Read'),tool=body.messages.find(m=>m.role==='tool');
   const fn={name:cc?'Read':'exec_command',arguments:JSON.stringify(cc?{file_path:path.join(testRoot,'sample.txt')}:{cmd:'cat sample.txt'})};
   res.setHeader('content-type','application/json');
   res.end(JSON.stringify({choices:[tool?{finish_reason:'stop',message:{content:tool.content.includes('FIXTURE_OK')?'READ_OK':'FAILED'}}:{finish_reason:'tool_calls',message:{tool_calls:[{id:'call_read',type:'function',function:fn}]}}]}));return;
 }
 if(names?.includes('create_file')){
   const done=body.messages.at(-1).role==='tool';
   res.end(JSON.stringify({choices:[done?{finish_reason:'stop',message:{content:'新建完成'}}:{finish_reason:'tool_calls',message:{tool_calls:[{id:'abc',type:'function',function:{name:'create_file',arguments:JSON.stringify({path:'new.txt',content:'OK'})}}]}}]}));return;
 }
 const tool=body.tools?.find(t=>t.function.name==='bash');
 if(count===1)console.log(JSON.stringify(tool)?.slice(0,330));
 const call=count===1&&tool?{name:'bash',arguments:JSON.stringify({description:'Exercise isolated fixture',command:'cat demo.txt && echo VERIFIED > approved.txt'})}:null;
 const packet=(delta,finish_reason=null)=>'data: '+JSON.stringify({id:'chatcmpl-mock',object:'chat.completion.chunk',created:1,model,choices:[{index:0,delta,finish_reason}]})+'\n\n';
 res.writeHead(200,{'Content-type':'text/event-stream'});
 res.end(packet({role:'assistant',...call?{tool_calls:[{index:0,id:'call_example',type:'function',function:call}]}:{content:'任务已完成'}})+packet({},call?'tool_calls':'stop')+'data: [DONE]\n\n');
});

try{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 await start();
 expect(path.resolve((await state()).dataDirectory)).toBe(path.resolve(env.AIROOM_DATA_DIR));
 await call('settings.save',{settings:{paths:{dsh:process.env.TEST_DSH}}});
 const api=await call('executor.save',{executor:{name:'Fixture Gateway',api:{protocol:'openai',baseUrl:'http://127.0.0.1:'+server.address().port+'/v1'},model,env:{AIROOM_API_KEY:key}}});
 const member=await call('team.save',{member:{name:'MiniMax',executor:api.id,templateId:'minimax'}});
 await call('provider.probe',{provider:api.id});
 await page.getByRole('switch',{name:'白天模式',exact:true}).click();
 await btn('管理人物卡').click();await btn('连接与版本').click();
 await btn('添加 API 连接').click();
 const fresh=page.getByLabel('执行方式 · Harness',{exact:true});
 await expect(fresh).toHaveValue('dsh');
 expect(await fresh.locator('option').count()).toBe(4);
 await fresh.evaluate(el=>el.scrollIntoView({block:'center'}));await delay(400);
 await fresh.click();await delay(300);
 expect(await fresh.evaluate(el=>el.matches(':open')&&getComputedStyle(el,'::picker(select)').appearance==='base-select')).toBe(true);
 await snap('prism-picker');
 await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter');await expect(fresh).toHaveValue('claude');await fresh.selectOption('codex');await fresh.selectOption('files');
 await btn('添加 API 连接').click();
 const card=page.locator('[aria-label="Fixture Gateway 的 API 连接"]');
 await card.getByRole('button',{name:'设置',exact:true}).click();
 const picker=page.getByLabel('执行方式 · Harness',{exact:true});
 await picker.selectOption('dsh');await picker.scrollIntoViewIfNeeded();await delay(360);await snap('api-harness');
 await btn('保存 API 连接').click();await picker.waitFor({state:'hidden'});
 await btn('保存设置').click();await call('provider.probe',{provider:api.id});
 await expect(page.locator('.prism-caption .desk-tool').first()).toHaveText('DeepSeek HarnessAPI');await call('team.save',{member:{name:'大肥鱼',executor:'dsh',templateId:'dsh'}});
 await expect(page.locator('.prism-caption .desk-tool b')).toHaveCount(1);
 await expect(page.locator('.prism-caption .desk-tool')).toHaveCount(2);
 await delay(900);await snap('desk-label');
 const s=await state();
 expect(s.executors[0].api.harness).toBe('dsh');
 console.log('permissions',s.settings.permissions[api.id],s.providers.find(v=>v.id===api.id)?.capabilities);
 const root=s.rooms.find(r=>r.roomId==='desk:'+member.id).folder;
 expect(root.startsWith(profile.directory)).toBe(true);
 await writeFile(path.join(root,'demo.txt'),'ORIGINAL');
 await btn('进入 MiniMax 的工位').click();
 await call('desk.topic',{memberId:member.id,title:'隔离测试'});
 const input=page.getByLabel('在工位里说话',{exact:true});await input.fill('仅测试临时目录');await input.press('Enter');
 console.log(profile.directory, s.settings.paths.dsh);await delay(7000);console.log((await state()).events.slice(-7).map(e=>[e.kind,e.text?.slice(0,140)]));
 const allow=btn('仅允许这次');await allow.waitFor({timeout:42000});
 expect(existsSync(path.join(root,'approved.txt'))).toBe(false);
 await snap('harness-confirm');await allow.click();
 await expect.poll(async()=>existsSync(path.join(root,'approved.txt')),{timeout:10000}).toBe(true);
 expect((await readFile(path.join(root,'approved.txt'),'utf8')).trim()).toBe('VERIFIED');
 await page.getByText('任务已完成',{exact:true}).first().waitFor();
 console.log('PASS real DSH, mock API, preserved key, command paused for approval, file verified',count);
 const files=await call('executor.save',{executor:{name:'Test Files',api:{protocol:'openai',harness:'files',baseUrl:api.api.baseUrl},model,env:{AIROOM_API_KEY:key}}});
 const other=await call('team.save',{member:{name:'Files',executor:files.id}});
 await call('provider.probe',{provider:files.id});await btn('团队主页').click();
 await btn('进入 Files 的工位').click();
 await call('desk.topic',{memberId:other.id,title:'审批'});
 const dir=(await state()).rooms.find(r=>r.roomId==='desk:'+other.id).folder;
 expect(dir.startsWith(profile.directory)).toBe(true);
 await input.fill('新建测试');await input.press('Enter');await allow.waitFor();
 expect(existsSync(path.join(dir,'new.txt'))).toBe(false);
 await allow.click();await page.getByText('新建完成',{exact:true}).first().waitFor();
 expect(await readFile(path.join(dir,'new.txt'),'utf8')).toBe('OK');
 console.log('PASS Files');
 if(process.env.TEST_CODEX&&process.env.TEST_CC){
   await call('settings.save',{settings:{paths:{codex:process.env.TEST_CODEX,dsh:process.env.TEST_DSH}}});
   const bin=path.join(env.AIROOM_DATA_DIR,'api-harness','bin');
   await mkdir(bin,{recursive:true});await copyFile(process.env.TEST_CC,path.join(bin,'claude'));
   for(const harness of ['codex','claude']){
     const connection=await call('executor.save',{executor:{name:'Test '+harness,api:{protocol:'openai',harness,baseUrl:api.api.baseUrl},model,env:{AIROOM_API_KEY:key}}});
     const user=await call('team.save',{member:{name:'Native'+harness,executor:connection.id}});
     await call('provider.probe',{provider:connection.id});await btn('团队主页').click();
     await btn('进入 Native'+harness+' 的工位').click();
     await call('desk.topic',{memberId:user.id,title:'Harness'});
     testRoot=(await state()).rooms.find(r=>r.roomId==='desk:'+user.id).folder;
     expect(testRoot.startsWith(profile.directory)).toBe(true);
     await writeFile(path.join(testRoot,'sample.txt'),'FIXTURE_OK');
     await input.fill('读取 sample.txt');await input.press('Enter');
     const permit=btn('允许这次');await Promise.race([permit.waitFor({timeout:14000}),page.getByText('READ_OK',{exact:true}).first().waitFor({timeout:14000})]);if(await permit.isVisible()){await page.getByText(/cat sample.txt|sample.txt/).first().waitFor();await permit.click();}
     await page.getByText('READ_OK',{exact:true}).first().waitFor({timeout:14000});
     console.log('PASS packaged '+harness);
   }
 }
}catch(e){await snap('harness-error').catch(()=>{});console.log(errors,(await state()).runs.map(r=>[r.status,r.error]));throw e;}
finally{server.closeAllConnections();server.close();await app?.close();cleanupTestEnvironment(profile.directory);}
