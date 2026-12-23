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
try{
 await mkdir(output,{recursive:true});await start();
 expect(path.resolve((await state()).dataDirectory)).toBe(path.resolve(env.AIROOM_DATA_DIR));
 const header=page.locator('.team-header-actions'),entry=header.locator('.team-inbox');
 await expect(header.locator('button').first()).toHaveClass(/team-inbox/);
 await expect(page.locator('.attention-entry')).toHaveCount(0);
 const mock=async total=>{
   const snapshot=await state();
   snapshot.attention={total,counts:{approval:total},generatedAt:new Date().toISOString(),
    items:Array.from({length:total},(_,i)=>({id:String(i),kind:'approval',title:'确认工位操作 '+(i+1),detail:'等待你的确认',at:new Date().toISOString(),action:{view:'room',label:'查看'}}))};
   await app.evaluate(({BrowserWindow},s)=>BrowserWindow.getAllWindows()[0].webContents.send('airoom:event',{type:'snapshot',snapshot:s}),snapshot);
   await expect(entry).toHaveText(total>99?'99+':total?String(total):'');
 };
 await mock(0);await entry.click();await expect(page.locator('.attention-empty')).toBeVisible();
 await page.keyboard.press('Escape');await expect(entry).toBeFocused();await entry.evaluate(el=>el.blur());
 await mock(3);
 await page.setViewportSize({width:1000,height:700});
 await page.getByRole('switch',{name:'白天模式',exact:true}).click();await delay(850);
 await mock(3);
 const {y}=await header.boundingBox();
 const shot=async name=>page.screenshot({path:path.join(output,name+'.png'),clip:{x:0,y:Math.floor(y)-13,width:226,height:52},scale:'device'});
 await shot('inbox-icon');
 await entry.click();await expect(page.locator('.attention-item')).toHaveCount(3);
 const panel=page.locator('.attention-panel');await expect(panel).toBeVisible();
 const rect=await panel.boundingBox();expect(rect.x).toBeGreaterThanOrEqual(226);
 await delay(350);await snap('attention-pop');
 await btn('关闭待处理').click();await mock(120);await entry.click();
 const box=await panel.boundingBox();expect(box.y+box.height).toBeLessThanOrEqual(700);
 await page.keyboard.press('Escape');await mock(0);await entry.evaluate(el=>el.blur());await page.mouse.move(470,220);await delay(220);await shot('inbox-empty');
 expect(errors).toEqual([]);console.log('PASS toolbar icon, empty state, badge 3/99+/0, panel bounds, Escape and close');
}catch(e){await snap('attention-error').catch(()=>{});throw e;}
finally{await app?.close();cleanupTestEnvironment(profile.directory);}
