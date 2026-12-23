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
try{
 await mkdir(output,{recursive:true});
 await start();
 for(const [id,name] of [['codex','GPT'],['dsh','大肥鱼'],['claude','Claudia']])await page.evaluate(member=>window.airoom.invoke('team.save',{member,addTemplate:true}),{id,name,executor:id,templateId:id});
 await page.getByRole('switch',{name:'白天模式',exact:true}).click();
 for(const width of [1480,1000]){
   await page.setViewportSize({width,height:width===1480?886:700});
   let y;
   for(const title of ['茶歇室','圆桌']){
    await page.locator('.room-entry').filter({hasText:title}).click();
    const heading=page.getByRole('heading',{name:title,exact:true}).first();
    await heading.waitFor();await page.waitForTimeout(550);
    const box=await heading.boundingBox();
    if(y!==undefined)expect(Math.abs(y-box.y)).toBeLessThan(1);
    y=box.y;
    await expect(page.locator('.room-backdrop-layer.current')).toHaveCount(1);
    await snap((title==='圆桌'?'meeting':'tea')+width);
   }
 }
 await page.getByRole('switch',{name:'白天模式',exact:true}).click();await page.waitForTimeout(600);await snap('meeting-dark');
 await page.locator('.roundtable-top').getByText('开新议题').click();
 await expect(page.getByText('开圆桌议题',{exact:true}).first()).toBeVisible();
 expect(problems).toEqual([]);console.log('PASS room headers and backdrops');
}finally{await finish();cleanupTestEnvironment(profile.directory)}
