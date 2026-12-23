import { _electron as electron,expect } from '@playwright/test';
import {isolatedTestEnvironment, cleanupTestEnvironment} from './test-environment.mjs';
import path from 'node:path';
import {mkdir,copyFile} from 'node:fs/promises';
const output=path.resolve('.test-cache/r1');
const profile=isolatedTestEnvironment(),env={...profile.env,HOME:process.env.HOME,PATH:'/usr/bin:/bin:/usr/sbin:/sbin'};
delete env.ELECTRON_RUN_AS_NODE;
const launch=()=>electron.launch({...process.argv.includes('--dev')?{args:[process.cwd()]}:{executablePath:path.resolve('release-mac/mac-arm64/AIROOM R1.app/Contents/MacOS/AIROOM R1')},env,timeout:25000});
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
try{
  await mkdir(output,{recursive:true});await start();
  await btn('拆卡包').click();
  const dialog=page.locator('.pack-room');
  await expect(dialog).toHaveAttribute('data-page','sealed');
  await expect(btn('查看卡册')).toContainText('0 / 13');
  const grip=btn('向左撕开卡包'),rect=await grip.boundingBox();
  const x=rect.x+.92*rect.width,y=rect.y+.56*rect.height;
  await page.mouse.move(x,y);await delay(400);await snap('pack');
  await page.mouse.down();await page.mouse.move(x-.45*rect.width,y-30,{steps:15});await page.mouse.up();await delay(310);
  const pack=page.locator('.foil-pack');
  const fraction=Number(await pack.getAttribute('data-progress'));
  expect(fraction).toBeGreaterThan(32);expect(fraction).toBeLessThan(65);
  await snap('half');
  await btn('查看卡册').click();await btn('返回').click();
  expect(Number(await pack.getAttribute('data-progress'))).toBe(fraction);
  const loose=await grip.locator('svg g:last-child').boundingBox();
  await page.mouse.move(loose.x+loose.width*.5,loose.y+loose.height*.5);
  await page.mouse.down();await page.mouse.move(x-rect.width,y-98,{steps:14});await page.mouse.up();
  await expect(dialog).toHaveAttribute('data-page','dealt');
  await delay(200);await snap('burst');await delay(1350);await snap('dealt');
  await expect(page.locator('.pack-card')).toHaveCount(3);
  await expect(btn('查看卡册')).toContainText('3 / 13');
  expect(await page.evaluate(()=>getSelection()?.toString())).toBe('');
  await expect(page.locator('.pack-card .prism-caption').first()).toHaveCSS('user-select','none');
  const smallCard=await page.locator('.pack-card').nth(1).boundingBox();
  await page.locator('.pack-card').nth(1).getByRole('button').click();
  await expect(dialog).toHaveAttribute('data-page','detail');await snap('detail');
  expect((await page.locator('.pack-card').boundingBox()).width).toBeGreaterThan(smallCard.width*1.12);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveAttribute('data-page','dealt');
  await expect(page.locator('.powder-burst')).toHaveCount(0);
  await btn('再拆一包').click();
  await expect(grip).toBeFocused();await page.keyboard.press('Enter');
  await expect(btn('查看卡册')).toContainText('6 / 13');
  await btn('查看卡册').click();await snap('album');
  await expect(page.locator('.collect-album button:enabled')).toHaveCount(6);
  await btn('关闭开包').click();
  const room=await page.evaluate(()=>window.airoom.invoke('snapshot'));
  expect([room.members.length,room.sessions.length,room.runs.length]).toEqual([0,0,0]);
  const file='abcdef123abc.webp';
  await mkdir(path.join(env.AIROOM_DATA_DIR,'assets'),{recursive:true});
  await copyFile('src/renderer/assets/members/seed.webp',path.join(env.AIROOM_DATA_DIR,'assets',file));
  await page.evaluate(async file=>{
    const m=await window.airoom.invoke('team.save',{member:{executor:'codex',name:'自定义立绘',portrait:file}});
    await window.airoom.invoke('team.visibility',{id:m.id,hidden:true});
  },file);
  await expect(btn('管理人物卡')).toBeVisible();
  await app.close();await start();
  await page.setViewportSize({width:1000,height:700});await page.emulateMedia({reducedMotion:'reduce'});
  await btn('拆卡包').click();
  await expect(btn('查看卡册')).toContainText('6 / 14');await snap('small-pack');
  for(let i=0;i<3;i++){
    if(i)await btn('再拆一包').click();
    await btn('撕开卡包').click();
    await expect(page.locator('.pack-card')).toHaveCount(3);
    await expect(page.locator('.powder-burst')).toHaveCount(0);
    const boxes=await page.locator('.pop-place').evaluateAll(items=>items.map(item=>item.getBoundingClientRect().toJSON()));
    for(const b of boxes)expect(b.left>0&&b.right<1000&&b.bottom<636&&b.top>32).toBe(true);
  }
  await snap('small-dealt');
  await expect(btn('查看卡册')).toContainText('14 / 14');
  await btn('查看卡册').click();await expect(page.locator('.collect-album button:enabled')).toHaveCount(14);
  await page.getByText('自定义立绘',{exact:true}).click();
  await expect(page.locator('.pack-card .relief-ready')).toHaveCount(1,{timeout:25000});
  await btn('关闭开包').click();await expect(page.locator('.prism-card')).toHaveCount(0);
  const snapshot=await page.evaluate(()=>window.airoom.invoke('snapshot'));
  expect([snapshot.members.length,snapshot.members[0].cardHidden,snapshot.sessions.length,snapshot.runs.length]).toEqual([1,true,0,0]);
  // A member with no illustration still gets a collectible initial.
  await page.evaluate(async()=>{
    const extra=await window.airoom.invoke('team.save',{member:{executor:'codex',name:'无立绘'}});
    await window.airoom.invoke('team.visibility',{id:extra.id,hidden:true});
  });
  await expect(page.locator('.prism-deck .prism-card')).toHaveCount(0);
  await btn('拆卡包').click();await expect(btn('查看卡册')).toContainText('14 / 15');
  await btn('撕开卡包').click();await expect(btn('查看卡册')).toContainText('15 / 15');
  await btn('查看卡册').click();await page.getByText('无立绘',{exact:true}).click();
  await expect(page.locator('.pack-card .portrait-initial')).toHaveText('无');
  await btn('关闭开包').click();
  expect(errors).toEqual([]);
  console.log('PASS: empty roster, tear/pause/regrip, particles, 3-card reveal, inspect, keyboard, collection persistence, hidden custom portrait, 14 illustrated cards plus a hidden initial-only card unlocked, reduced motion, no tasks or membership changes.');
}catch(e){
  console.log(errors.slice(0,3));await snap('pack-error').catch(()=>{});throw e;
}finally{await app?.close();cleanupTestEnvironment(profile.directory);}

