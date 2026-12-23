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
import {writeFile,symlink} from 'node:fs/promises';
const requests=[];
const server=http.createServer(async(req,res)=>{
 if(req.url==='/v1/models'){res.writeHead(200,{'content-type':'application/json'});return res.end(JSON.stringify({data:[{id:'fixture'}]}));}
 if(req.url==='/v1/chat/completions'){
   let raw='';for await(const chunk of req)raw+=chunk;
   requests.push(raw);
   res.writeHead(200,{'content-type':'text/event-stream'});
   return res.end('data: '+JSON.stringify({choices:[{index:0,delta:{content:'已核对，建议先保留原始文件，再处理副本。'}}]})+'\n\ndata: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');
 }
 res.writeHead(200,{'content-type':'text/html;charset=utf-8'});
 res.end('<style>body{font:15px system-ui;background:#f5f4fa;color:#272338;padding:24px}small{color:#7551b5}</style><small>AIROOM · LOCAL</small><h2>本地预览</h2><p>'+req.url+'</p><a href="/two">下一页</a>');
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+server.address().port;
const tab=title=>page.locator('.float-bar').getByRole('button',{name:title,exact:true}).click();
async function checkHome(){
 await page.locator('.studio-welcome').waitFor();
 await expect(page.locator('.float-bar')).toHaveCount(0);
 await expect(page.locator('.float-side')).toBeHidden();
 await expect(page.locator('.float-stage')).not.toHaveClass(/is-open/);
 const pack=btn('拆卡包');
 await expect(pack).toBeVisible();
 const bounds=await pack.boundingBox();
 expect(bounds.y).toBeLessThan(40);
 expect(await pack.evaluate(el=>getComputedStyle(el).getPropertyValue('app-region'))).toBe('no-drag');
}
async function returnToDesk(){
 await btn('团队主页').click();await checkHome();
 await btn('进入 大肥鱼 的工位').click();await expect(page.locator('.float-side')).toBeVisible();
}
try{
 await mkdir(output,{recursive:true});await start();
 expect(path.resolve((await state()).dataDirectory)).toBe(path.resolve(env.AIROOM_DATA_DIR));
 await page.setViewportSize({width:1480,height:900});
 const api=await call('executor.save',{executor:{name:'示例服务',api:{protocol:'openai',baseUrl:base+'/v1'},model:'fixture',env:{AIROOM_API_KEY:'fake-local-fixture'}}});
 await call('team.save',{member:{id:'codex',name:'GPT',executor:'codex',templateId:'codex'},addTemplate:true});
 const fish=await call('team.save',{member:{id:'dsh',name:'大肥鱼',executor:api.id,templateId:'dsh'},addTemplate:true});
 await call('team.save',{member:{id:'claude',name:'Claudia',executor:'claude',templateId:'claude'},addTemplate:true});
 await call('team.save',{member:{name:'Gemini',executor:'codex',templateId:'gemini'}});
 await call('provider.probe',{provider:api.id});
 console.log((await state()).providers.find(p=>p.id===api.id)?.detail);
 const roomId='desk:'+fish.id;
 await page.locator('.prism-card').last().waitFor();await checkHome();await delay(440);await snap('tools-home');
 await btn('进入 大肥鱼 的工位').click();
 await page.locator('.room-owner img').waitFor();
 await expect(page.locator('.room-empty .avatar')).toHaveCount(0);
 await delay(400);await snap('tools-owner');
 const toggle=page.getByRole('switch',{name:'白天模式',exact:true});
 const closeup=async name=>{
   await delay(800);
   const pixels=await page.locator('.pixel-glass').evaluate(c=>({w:c.width,css:c.getBoundingClientRect().width,dpr:window.devicePixelRatio}));
   expect(pixels.w).toBe(Math.round(pixels.css*pixels.dpr));
   await page.screenshot({path:path.join(output,name+'.png'),clip:{x:0,y:0,width:264,height:105},scale:'device'});
 };
 await closeup('r16-night');await toggle.click();await closeup('r16-day');
 await snap('tools-light');
 const root=(await state()).rooms.find(r=>r.roomId===roomId).folder;
 expect(root.startsWith(profile.directory)).toBe(true);
 await mkdir(path.join(root,'资料'),{recursive:true});await writeFile(path.join(root,'资料','README.md'),'受限预览测试');await symlink(osTmp(),path.join(root,'escape'));
 function osTmp(){return path.dirname(root);}
 await expect(call('tool.list',{root,path:'escape'})).rejects.toThrow(/目录以外/);
 await expect(call('tool.read',{root,path:'../host'})).rejects.toThrow(/离开/);
 await expect(call('tool.list',{root:'/'})).rejects.toThrow(/选择/);
 await tab('文件');await btn('资料').click();await btn('README.md').click();await page.getByText('受限预览测试').waitFor();
 await btn('团队主页').click();await checkHome();await delay(500);await snap('tools-home-light');
 await btn('进入 大肥鱼 的工位').click();await expect(page.getByText('受限预览测试')).toBeVisible();
 await btn('上一级').click();await btn('上一级').click();await delay(280);await snap('tools-files');
 const grab=await page.locator('.ft-split').boundingBox();
 await page.mouse.move(grab.x+5,grab.y+120);await page.mouse.down();await page.mouse.move(grab.x-44,grab.y+120,{steps:10});await page.mouse.up();
 expect((await page.locator('.float-side').boundingBox()).width).toBeGreaterThan(408);
 await page.locator('.ft-split').press('ArrowRight');
 await tab('终端');await btn('启动终端').click();
 await btn('结束终端').waitFor();await delay(500);
 await page.locator('.ft-terminal .xterm-helper-textarea').focus();
 await page.keyboard.type('printf "R1-PTY-%s\\n" OK');await page.keyboard.press('Enter');
 await expect(page.locator('.xterm-rows')).toContainText('R1-PTY-OK');
 await delay(180);await snap('tools-term');
 await tab('浏览器');const address=page.getByLabel('网页地址',{exact:true});
 await address.fill('file:///etc/passwd');await address.press('Enter');await expect(page.locator('webview')).toHaveCount(0);
 await address.fill(base+'/one');await address.press('Enter');
 const guest=()=>app.evaluate(async({webContents})=>{
   const w=webContents.getAllWebContents().find(w=>w.getType()==='webview');
   if(w&&!w.isLoading())return w.executeJavaScript('({bridge:typeof window.airoom,node:typeof require,path:location.pathname})');return null;
 });
 await expect.poll(guest).toEqual({bridge:'undefined',node:'undefined',path:'/one'});
 await address.fill(base+'/two');await address.press('Enter');await expect.poll(async()=>(await guest())?.path).toBe('/two');
 await btn('后退').click();await expect.poll(async()=>(await guest())?.path).toBe('/one');await snap('tools-web');
 await returnToDesk();await expect(address).toHaveValue(base+'/one');
 await tab('终端');await returnToDesk();await expect(page.locator('.xterm-rows')).toContainText('R1-PTY-OK');
 await btn('结束终端').click();await btn('启动终端').waitFor();
 await tab('旁路提问');await delay(300);await snap('tools-ask');
 const field=page.getByLabel('旁路问题',{exact:true});
 await field.fill('只在旁路的草稿');await returnToDesk();await expect(field).toHaveValue('只在旁路的草稿');await tab('收起右栏');
 await btn('团队主页').click();await btn('进入 GPT 的工位').click();await tab('展开右栏');
 await expect(field).toHaveValue('');await expect(page.locator('.room-owner')).toHaveClass(/member-codex/);
 await tab('收起右栏');await btn('团队主页').click();await btn('进入 大肥鱼 的工位').click();await tab('展开右栏');await expect(field).toHaveValue('只在旁路的草稿');
 await call('desk.topic',{memberId:fish.id,title:'资料整理'});
 await expect(field).toHaveValue('');
 const main=page.getByLabel('在工位里说话',{exact:true});
 await main.fill('保留原稿');
 await field.fill('单独核对工作顺序');await btn('发送旁路问题').click();
 await btn('放入主输入框').waitFor();await expect(main).toHaveValue('保留原稿');
 const data=await call('room.get',{roomId});expect(data.messages).toHaveLength(0);
 await btn('放入主输入框').click();await expect(main).toHaveValue(/保留原稿\n\n已核对/);
 await delay(280);await snap('tools-dialog');
 await main.fill('主话题测试内容');await main.press('Enter');
 await expect.poll(async()=> (await call('room.get',{roomId})).messages.length,{timeout:8000}).toBeGreaterThan(1);
 await toggle.click();await delay(550);await tab('会话概要');await page.getByText('最近提问',{exact:true}).waitFor();
 await btn('生成会话概要').click();await btn('放入主输入框').waitFor();await delay(330);await snap('tools-summary');
 expect(requests.length).toBe(3);expect(requests[2]).toContain('主话题测试内容');
 await page.setViewportSize({width:1000,height:700});await delay(340);await snap('tools-compact');
 await tab('收起右栏');await delay(300);await snap('tools-small');
 await btn('团队主页').click();await checkHome();await delay(350);await snap('tools-home-small');
 const notice=await page.locator('#codex-prism-task-island').boundingBox();
 if(notice){
   const greeting=await page.locator('.welcome-eyebrow').first().boundingBox();
   expect(notice.x+notice.width).toBeLessThan(greeting.x);
 }
 await btn('进入 大肥鱼 的工位').click();await expect(page.locator('.float-side')).toBeHidden();await expect(btn('展开右栏')).toBeVisible();
 expect(errors).toEqual([]);console.log('PASS home without tools, restored preview/browser/terminal/draft, floating tools, folder boundaries, avatar, PTY, browser navigation + isolation, private side thread and summary using localhost fixture.');
}catch(e){console.log(errors.slice(0,3));await snap('tools-error').catch(()=>{});throw e;}
finally{server.close();await app?.close();cleanupTestEnvironment(profile.directory);}
