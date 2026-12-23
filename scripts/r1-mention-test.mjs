import { _electron as electron, expect } from '@playwright/test';
import { isolatedTestEnvironment, cleanupTestEnvironment } from './test-environment.mjs';
import path from 'node:path';
import { mkdir, readFile, copyFile } from 'node:fs/promises';

const output=path.resolve('.test-cache/r1');
const profile=isolatedTestEnvironment();
const binary=path.resolve(process.argv[2]??'release-mac/mac-arm64/AIROOM R1.app/Contents/MacOS/AIROOM R1');
const env={...profile.env,HOME:process.env.HOME,PATH:'/usr/bin:/bin:/usr/sbin:/sbin'};
delete env.ELECTRON_RUN_AS_NODE;
const problems=[];
const dev=process.argv.includes('--dev');
let app,page;
async function start(){
 app=await electron.launch({...dev?{args:[process.cwd()]}:{args:['--use-mock-keychain'],executablePath:binary},env,timeout:30000});
 page=await app.firstWindow();page.setDefaultTimeout(6500);
 page.on('pageerror',e=>problems.push(e.message));
 page.on('console',m=>{if(/Portrait relief|WebGL|GL_INVALID|shader/i.test(m.text()))console.log(m.text().slice(0,260));});
 await page.getByText('本机工作台已连接',{exact:true}).waitFor({timeout:22000});
 await page.locator('.studio-welcome').waitFor();
 await page.waitForFunction(()=>Array.from(document.images).every(i=>i.complete));
}
const button=(name)=>page.getByRole('button',{name,exact:true});
const snap=async name=>page.screenshot({path:path.join(output,name+'.png'),animations:'disabled',scale:'css'});
const finish=async()=>{if(app)await app.close();app=undefined;};
const server=(await import("node:http")).createServer(async(req,res)=>{for await(const part of req){}res.setHeader("content-type","application/json");res.end(JSON.stringify(req.url.endsWith("models")?{data:[{id:"model"}]}:{choices:[{message:{content:"测试建议：检查边界"},finish_reason:"stop"}]}));});
try{
 await mkdir(output,{recursive:true});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 await start();
 const call=(method,params={})=>page.evaluate(([method,params])=>window.airoom.invoke(method,params),[method,params]);
 await page.getByRole('switch',{name:'白天模式'}).click();
 const members=[];
 for(const [name,templateId] of [['GPT','codex'],['大肥鱼','dsh'],['Gemini','gemini'],['MiniMax','minimax']]){
  const e=await call('executor.save',{executor:{name:'Test '+name,model:'model',api:{protocol:'openai',baseUrl:'http://127.0.0.1:'+server.address().port+'/v1'},env:{AIROOM_API_KEY:'fake-fixture-only'}}});
  members.push(await call('team.save',{member:{name,templateId,executor:e.id}}));await call('provider.probe',{provider:e.id});
 }
 const directory=path.join(profile.directory,'studio-demo');await mkdir(directory);
 await call('project.create',{directory,name:'studio-demo'});
 await page.getByText('studio-demo',{exact:true}).first().click();await button('进入会议室').click();await button('展开看板').waitFor();await page.waitForTimeout(700);
 await snap('project11');await button('标准复核').click();await expect(page.getByLabel('项目复核程度',{exact:true})).toBeVisible();await button('标准复核').click();await button('成员汇报').click();await expect(page.locator('.report-switcher')).toBeVisible();await button('成员汇报').click();await button('展开看板').click();await page.getByRole('tab',{name:'项目进度'}).click();
 await page.setViewportSize({width:1000,height:700});await page.waitForTimeout(280);await snap('project11-board');
 await button('收起看板').click();await snap('project11-small');
 await page.setViewportSize({width:1480,height:886});
 await button('团队主页').click();await button('进入 GPT 的工位').click();
 await call('desk.topic',{memberId:members[0].id,title:'项目讨论'});
 const box=page.getByLabel('在工位里说话',{exact:true});await expect(box).toBeEnabled();
 await box.fill('请检查本次改动');await box.press('Enter');await page.getByText('测试建议：检查边界',{exact:true}).first().waitFor();
 await box.fill('@');await page.getByRole('option',{name:'@大肥鱼'}).waitFor();await snap('peers11');
 await box.press('Enter');await box.pressSequentially('review');await box.fill('@大肥鱼 请帮我检查这份方案的遗漏和风险。');await button('监督复核').click();await expect(page.getByLabel('附上最近回复')).toBeChecked();await snap('review11');
 await box.press('Enter');await page.getByText('大肥鱼 · 监督复核',{exact:true}).first().waitFor({timeout:15000});
 await button('带入输入框').click();await expect(box).toHaveValue(/测试建议/);
 await box.fill('');await button('点名其他成员').click();await page.getByRole('option',{name:'@Gemini'}).click();await box.pressSequentially('hello');
 await button('传话').click();await box.press('Enter');await expect(box).toHaveValue('');
 const {cards}=await call('r1.list');expect(cards.some(c=>c.memberId===members[2].id&&c.state==='saved')).toBe(true);
 expect(problems).toEqual([]);console.log('PASS project and mentions');
}catch(e){await snap('project-error').catch(()=>{});throw e;}finally{server.closeAllConnections();server.close();await finish();cleanupTestEnvironment(profile.directory)}
