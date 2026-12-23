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
 app=await electron.launch({...dev?{args:[process.cwd()]}:{executablePath:binary},env,timeout:30000});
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
 await expect(page.locator('.prism-front')).toHaveCount(0);
 await expect(button('添加第一位成员')).toBeVisible();await snap('empty');
 await button('添加第一位成员').click();
 await expect(page.getByLabel('人物形象模板',{exact:true})).toBeVisible();
 await page.keyboard.press('Escape');await expect(page.locator('.prism-front')).toHaveCount(0);
 const add=async (member,addTemplate=false)=>page.evaluate(params=>window.airoom.invoke('team.save',params),{member,addTemplate});
 const see=async n=>expect(page.locator('.prism-front')).toHaveCount(n);
 await add({id:'codex',name:'GPT',executor:'codex',templateId:'codex'},true);await see(1);await snap('solo');
 await add({id:'dsh',name:'大肥鱼',executor:'dsh',templateId:'dsh'},true);await see(2);
 await add({id:'claude',name:'Claudia',executor:'claude',templateId:'claude'},true);await see(3);await snap('three');
 await add({name:'Gemini',executor:'claude',templateId:'gemini'});await see(4);
 const extra=await add({name:'Kimi',executor:'codex',templateId:'kimi'});await see(5);await snap('five');
 await page.evaluate(id=>window.airoom.invoke('team.visibility',{id,hidden:true}),extra.id);await see(4);
 await page.waitForFunction(()=>Array.from(document.images).every(i=>i.complete));
 await page.mouse.move(8,8);
 await expect(page.locator('h1')).toContainText('今天想请谁来帮忙');
 await expect(page.locator('.prism-front')).toHaveCount(4);
 await expect(page.locator('.prism-caption strong')).toHaveText(['GPT','大肥鱼','Claudia','Gemini']);
 await expect(page.locator('.r1-mode-grid')).toHaveCount(0);
 if(process.platform==='darwin'){
   const win=await app.browserWindow(page);
   const native=await win.evaluate(w=>({buttons:w.getWindowButtonPosition(),bounds:w.getBounds(),content:w.getContentBounds()}));
   expect(native.buttons).toEqual({x:16,y:14});
   expect(native.content.height).toBe(native.bounds.height);
   expect((await page.locator('.brand').boundingBox()).y).toBeGreaterThanOrEqual(36);
   expect(await page.locator('.studio-welcome').evaluate(el=>getComputedStyle(el,'::before').getPropertyValue('app-region'))).toBe('drag');
   await win.dispose();
 }
 await expect(page.locator('.cp-rig-mascot-actor')).toHaveCount(4);
 await expect(page.locator('.cp-horizon')).toHaveCount(1);
 await expect(page.locator('.cp-runes')).toHaveCount(1);
 await snap('home');
 const day=page.getByRole('switch',{name:'白天模式',exact:true});
 await expect(day).toHaveAttribute('aria-checked','false');
 const darkTab=await day.boundingBox();
 expect(darkTab.x).toBeGreaterThan(90);
 expect(darkTab.y+darkTab.height).toBeLessThan(41);
 const dockTab=await page.locator('#codex-prism-dock-host').boundingBox();
 expect(darkTab.x+darkTab.width).toBeLessThan(dockTab.x);
 expect(await day.evaluate(e=>getComputedStyle(e).getPropertyValue('app-region'))).toBe('no-drag');
 const sideShot=async n=>{await page.waitForTimeout(790);await page.screenshot({path:path.join(output,n+'.png'),clip:{x:0,y:0,width:264,height:110},scale:'device'});};
 await sideShot('night-switch');
 await day.click();await expect(page.locator('html')).toHaveAttribute('data-theme','light');
 await sideShot('day-switch');
 expect(await page.evaluate(()=>localStorage.getItem('airoom.theme'))).toBe('light');
 await page.mouse.move(darkTab.x+darkTab.width-10,darkTab.y+darkTab.height/2);
 await page.mouse.down();await page.mouse.move(darkTab.x+8,darkTab.y+darkTab.height/2,{steps:10});await page.mouse.up();
 await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
 await day.press('Space');await expect(day).toHaveAttribute('aria-checked','true');
 await day.press('Enter');await expect(day).toHaveAttribute('aria-checked','false');
 await day.evaluate(el=>el.blur());
 await expect(page.locator('.prism-portrait.relief-ready')).toHaveCount(4);
 await expect(page.locator('.prism-portrait img').first()).toHaveCSS('mix-blend-mode','normal');
 await expect(page.locator('.holo-bed .holo-spectrum')).toHaveCount(4);
 if(process.platform==='darwin'){
   const file='a1b2c3d4e5f6.webp',dir=path.join(env.AIROOM_DATA_DIR,'assets');
   await mkdir(dir,{recursive:true});await copyFile('src/renderer/assets/members/ds.webp',path.join(dir,file));
   const derived=await page.evaluate(async file=>{
     const get=()=>window.airoom.invoke('asset.relief',{file});
     const first=await get(),second=await get();
     return first.art.startsWith('data:image/webp;base64,')&&first.depth.startsWith('data:image/png;base64,')&&
       second.depth===first.depth&&first.art===second.art;
   },file);
   expect(derived).toBe(true);
 }
 const homeBounds=await page.evaluate(()=>({width:window.innerWidth,height:window.innerHeight}));
 await page.setViewportSize({width:1000,height:700});
 await page.waitForTimeout(350);await snap('small-home');
 await page.setViewportSize(homeBounds);await page.waitForTimeout(450);
 const card=page.locator('.prism-card').nth(3);
 await expect(card.locator('.holo-glass')).toBeVisible();
 // Exercise real pointer listeners, holding the pointer stable across native Mac window events.
 const sample=async x=>{
   const result=await card.evaluate(async(el,x)=>{
     const r=el.getBoundingClientRect();
     for(let i=0;i<18;i++){
       el.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,pointerType:'mouse',clientX:r.x+x,clientY:r.y+135}));
       await new Promise(resolve=>requestAnimationFrame(resolve));
     }
     const input=el.querySelector('canvas.relief-mesh');
     if(!input||!el.querySelector('[data-mesh=active]')||getComputedStyle(el.querySelector('.prism-portrait img')).visibility!=='hidden')throw Error('No active mesh');
     if(Math.abs(parseFloat(getComputedStyle(el).getPropertyValue('--fx')))<.15)throw Error('No parallax');
     const c=document.createElement('canvas');c.width=180;c.height=320;
     const ctx=c.getContext('2d');ctx.drawImage(input,0,0,c.width,c.height);
     const pixels=ctx.getImageData(0,0,c.width,c.height).data;
     const bands=[];
     for(let y=0;y<240;y+=20){
       let sum=0,n=0;
       for(let j=y;j<y+20;j++)for(let i=0;i<180;i++){
         if(pixels[4*(j*180+i)+3]>192){sum+=i;n++;}
       }
       if(n>75)bands.push(sum/n);
     }
     return bands;
   },x);
   return result;
 };
 await card.hover({position:{x:59,y:135}});
 const left=await sample(59);
 await page.screenshot({path:path.join(output,'holo.png'),scale:'css'});
 await card.hover({position:{x:206,y:135}});
 await page.waitForTimeout(375);
 const right=await sample(206);
 expect(left.length).toBeGreaterThan(7);expect(right.length).toBeGreaterThan(7);
 const shifts=left.slice(0,right.length).map((x,i)=>+(right[i]-x).toFixed(2));
 console.log('Foreground centroid shift by band at 180px width:',shifts.join(','));
 expect(Math.max(...shifts)-Math.min(...shifts)).toBeGreaterThan(1);
 await page.screenshot({path:path.join(output,'holo-right.png'),scale:'css'});
 await page.mouse.move(8,8);
 await page.screenshot({path:path.join(output,'retina.png'),scale:'device',animations:'disabled'});
 const dock=page.locator('#codex-prism-dock-host');
 const tab=label=>dock.locator('.rail-btn').filter({hasText:label}).click();
 const option=label=>dock.locator('button').filter({hasText:label}).first().click();
 await page.locator('.sidebar-settings').click();
 await button('工作台').click();
 const follow=page.getByRole('group',{name:'后续消息处理方式'});
 await expect(follow.getByText('引导',{exact:true})).toHaveAttribute('aria-pressed','true');
 await follow.getByText('排队',{exact:true}).click();
 await follow.scrollIntoViewIfNeeded();
 await page.locator('.follow-up-choice').screenshot({path:path.join(output,'follow-pref.png'),scale:'css'});
 await snap('follow');
 await button('PRISM 外观与动效').click();
 await expect(dock).toHaveAttribute('data-dock-open','1');
 await dock.locator('[data-theme-key="crystal"]').click();
 await expect(page.locator('html')).toHaveAttribute('data-theme','light');
 await page.keyboard.press('Escape');
 await button('进入 GPT 的工位').click();
 const full=await page.evaluate(()=>({width:window.innerWidth,height:window.innerHeight}));
 await page.setViewportSize({width:1000,height:700});
 await button('选择模型和推理强度').click();await snap('light-desk');
 const small=await page.locator('.desk-pop').boundingBox();
 expect(small.y).toBeGreaterThan(33);
 expect(small.x+small.width).toBeLessThan(1000);
 await page.keyboard.press('Escape');await button('团队主页').click();
 await page.setViewportSize(full);
 await page.locator('.sidebar-settings').click();await button('PRISM 外观与动效').click();
 await dock.locator('[data-theme-key="warm"]').click();
 await snap('look');
 await tab('伙伴');
 await option('单只');await expect(page.locator('.cp-rig-mascot-actor')).toHaveCount(1);
 await option('双宠');await expect(page.locator('.cp-rig-mascot-actor')).toHaveCount(2);
 await option('全员');await expect(page.locator('.cp-rig-mascot-actor')).toHaveCount(4);
 await snap('pets');
 const holiday=dock.locator('[aria-label="驯鹿雪橇与飘雪"][role=switch]');
 await holiday.click();await expect(page.locator('.r1-snow b')).toBeVisible();
 await holiday.click();await expect(page.locator('.r1-snow')).toHaveCount(0);
 await tab('动效');
 const holoSwitch=dock.locator('[aria-label="全息人物卡"][role=switch]');
 await holoSwitch.click();await expect(card.locator('.holo-glass')).toBeHidden();
 await holoSwitch.click();await expect(card.locator('.holo-glass')).toBeVisible();
 const relief=dock.locator('input[aria-label="人物立体深度"]');
 await expect(relief).toHaveValue('78');await relief.press('Home');
 await expect(page.locator('html')).toHaveAttribute('data-codex-prism-depth','0');
 await relief.press('End');await expect(page.locator('html')).toHaveAttribute('data-codex-prism-depth','100');
 const foil=dock.locator('input[aria-label="全息强度"]');
 await expect(foil).toHaveValue('76');
 await foil.press('ArrowRight');
 await expect(foil).toHaveValue('77');
 await expect(card.locator('.holo-glass')).toHaveCSS('opacity','0.77');
 await dock.locator('[data-activity="testing"]').click();
 await expect(page.locator('.cp-task-island')).toBeVisible();
 await snap('motion');
 await tab('壁纸');
 await option('极光湾');
 await expect(page.locator('#codex-prism-wallpaper-layer img')).toBeVisible();
 await snap('wallpaper');
 await option('极光流光');
 await page.waitForFunction(()=>document.querySelector('#codex-prism-wallpaper-layer video')?.readyState>=2,null,{timeout:6500});
 await dock.locator('input[type=file]').setInputFiles(path.resolve('build/airoom.png'));
 await page.waitForFunction(()=>document.querySelector('#codex-prism-wallpaper-layer img')?.src.startsWith('blob:'));
 await dock.locator('[aria-label="壁纸"][role=switch]').click();
 await expect(page.locator('#codex-prism-wallpaper-layer')).toHaveCount(0);
 await tab('系统');await snap('system');
 await option('繁');
 await expect(dock.locator('.rail-btn').last()).toContainText('系統');
 await option('简');
 const power=dock.locator('[aria-label="启用 R1 Prism"][role=switch]');
 await power.first().click();
 await expect(page.locator('.cp-rig-mascot-actor')).toHaveCount(0);
 await power.first().click();
 await expect(page.locator('.cp-rig-mascot-actor')).toHaveCount(4);
 await page.keyboard.press('Escape');
 await page.locator('.meter-rail button').first().click();
 await expect(page.locator('.meter-heat i')).toHaveCount(371);
 await snap('usage');
 await page.locator('.meter-modal nav button').nth(4).click();
 await expect(page.locator('.meter-modal input[type=search]')).toBeVisible();
 await page.keyboard.press('Escape');
 await button('进入 GPT 的工位').click();
 await expect(page.getByLabel('在工位里说话',{exact:true})).toBeVisible();
 await expect(page.locator('.room-composer .cp-rig-mascot-actor')).toHaveCount(4);
 await snap('desk');
 const typing=page.getByLabel('在工位里说话',{exact:true});
 const model=button('选择模型和推理强度'),effort=model;
 await expect(model).toBeEnabled();await expect(effort).toBeEnabled();
 await model.click();
 const menu=page.getByRole('dialog',{name:'模型和推理强度'});
 await menu.getByLabel('模型 ID').fill('fixture-model');
 await menu.getByText('应用',{exact:true}).click();
 await expect(model).toContainText('fixture-model');
 await expect(menu).toBeVisible();
 await page.keyboard.press('Escape');
 await expect(effort).toBeFocused();
 await button('创建话题').click();await button('开始新话题').click();
 await expect(model).toContainText('fixture-model');
 await typing.fill('R1 输入光标');
 await expect(page.locator('.r1-caret')).toHaveCount(1);
 await page.evaluate(()=>window.dispatchEvent(new CustomEvent('r1-task',{detail:{id:'fake',phase:'working',activity:'approval'}})));
 await expect(page.locator('.room-input')).toHaveAttribute('data-r1-beam','1');
 await expect(page.locator('.cp-task-island')).toContainText('等待确认');
 await snap('beam');
 await model.click();await menu.getByText('跟随默认').click();
 await expect(model).not.toContainText('fixture-model');
 // Only synthesize the detected catalogue. Each selection goes to the real isolated backend.
 const fixtureCatalog=async()=>{
   const snapshot=await page.evaluate(()=>window.airoom.invoke('snapshot'));
   const provider=snapshot.providers.find(p=>p.id==='codex')??{id:'codex',name:'Codex',available:false,auth:'unknown',capabilities:{steer:true}};
   if(!snapshot.providers.includes(provider))snapshot.providers.push(provider);
   Object.assign(provider,{checkedAt:new Date().toISOString(),configuration:{model:true,effort:'reported'},modelOptions:[
     {id:'fixture-pro',label:'GPT Pro · 测试',efforts:['low','medium','high','xhigh'],defaultEffort:'medium',isDefault:true},
     {id:'fixture-lite',label:'GPT Lite · 测试',efforts:['low','medium'],defaultEffort:'low'},
     {id:'fixture-fixed',label:'GPT Auto · 测试',efforts:[],effortSource:'unsupported'},
   ]});
   await app.evaluate(({BrowserWindow},snapshot)=>BrowserWindow.getAllWindows()[0].webContents.send('airoom:event',{type:'snapshot',snapshot}),snapshot);
 };
 const liveSelection=()=>page.evaluate(async()=>{
   const data=await window.airoom.invoke('snapshot');
   const {model,effort}=data.sessions.find(s=>s.provider==='codex');
   return {model,effort};
 });
 await fixtureCatalog();await expect(model).toContainText('GPT Pro');
 const sendSnapshot=async snapshot=>app.evaluate(({BrowserWindow},snapshot)=>BrowserWindow.getAllWindows()[0].webContents.send('airoom:event',{type:'snapshot',snapshot}),snapshot);
 const saved=await page.evaluate(()=>window.airoom.invoke('snapshot'));
 const session=saved.sessions.find(s=>s.provider==='codex'),now=new Date().toISOString();
 const activity={...saved,providers:[...saved.providers.filter(p=>p.id!=='codex'),{
   id:'codex',name:'Codex',available:true,auth:'subscription',checkedAt:now,model:'GPT',detail:'',capabilities:{steer:true,history:true,write:true,streaming:true,cancel:'native'}
 }],runs:[{id:'active-fixture',sessionId:session.id,provider:'codex',projectId:session.projectId,status:'running',input:'工作中的消息处理',createdAt:now,updatedAt:now,startedAt:now,revision:1,delivery:'confirmed'}]};
 await sendSnapshot(activity);
 await expect(follow.getByText('排队',{exact:true})).toHaveAttribute('aria-pressed','true');
 await follow.getByText('引导',{exact:true}).click();
 await expect(typing).toHaveAttribute('placeholder',/引导本轮/);
 await typing.fill('先把这一轮的测试结果列出来。');
 await expect(model).toBeDisabled();await expect(page.locator('.room-send')).toBeEnabled();
 await page.waitForTimeout(270);await snap('active-follow');
 await page.locator('.room-input').screenshot({path:path.join(output,'follow-input.png'),scale:'css'});
 await follow.getByText('排队',{exact:true}).click();await expect(typing).toHaveAttribute('placeholder',/排队/);
 activity.providers.at(-1).capabilities.steer=false;
 await sendSnapshot(activity);await expect(follow.getByText('引导',{exact:true})).toBeDisabled();
 await typing.fill('');await sendSnapshot(saved);await expect(follow).toHaveCount(0);
 await fixtureCatalog();await expect(model).toContainText('GPT Pro');
 await effort.click();
 const slider=page.getByRole('slider',{name:'推理强度'});
 await expect(slider).toHaveValue('1');
 await expect(menu.getByText('GPT Lite · 测试')).toBeVisible();
 await page.waitForTimeout(320);await snap('strength');
 const rail=await slider.boundingBox();
 // Native macOS cursor motion can cancel a synthetic Playwright drag.
 // Assert preview/abort separately, then release without a screenshot during capture.
 await page.mouse.move(rail.x+rail.width/3+3,rail.y+rail.height/2);
 await page.mouse.down();await page.mouse.move(rail.x+rail.width-3,rail.y+rail.height/2,{steps:6});
 await expect(slider).toHaveValue('3');
 await slider.evaluate(el=>el.dispatchEvent(new PointerEvent('pointercancel',{bubbles:true,pointerId:1})));
 await page.mouse.up();
 await expect(slider).toHaveValue('1');
 expect((await liveSelection()).effort).toBeFalsy();
 for(let attempt=0;attempt<3;attempt++){
   await slider.evaluate(el=>{
     window.dragState='idle';
     el.onpointerdown=()=>{window.dragState='dragging';};
     el.onpointerup=()=>{if(window.dragState==='dragging')window.dragState='released';};
     el.onlostpointercapture=()=>{if(window.dragState==='dragging')window.dragState='cancelled';};
   });
   await page.mouse.move(rail.x+rail.width/3,rail.y+rail.height/2);await page.mouse.down();
   await page.mouse.move(rail.x+rail.width-3,rail.y+rail.height/2,{steps:3});
   await page.mouse.up();
   if(await page.evaluate(()=>window.dragState!=='cancelled'))break;
   expect((await liveSelection()).effort).toBeFalsy();
 }
 await expect.poll(async()=>(await liveSelection()).effort,{timeout:1800}).toBe('xhigh');
 await expect(model).toBeEnabled();await expect(menu).toBeVisible();
 await page.keyboard.press('Escape');await expect(menu).toHaveCount(0);
 expect((await liveSelection()).effort).toBe('xhigh');
 await fixtureCatalog();await model.click();
 await snap('models');
 await menu.getByText('GPT Lite · 测试').click();
 await expect(model).toBeEnabled();await expect(menu).toBeVisible();
 await page.keyboard.press('Escape');await expect(menu).toHaveCount(0);
 const lite=await liveSelection();
 expect(lite.model).toBe('fixture-lite');expect(lite.effort).toBeFalsy();
 await fixtureCatalog();await expect(effort).toContainText('低');
 await effort.click();await expect(slider).toHaveAttribute('max','1');
 await slider.press('ArrowRight');
 await expect(model).toBeEnabled();await expect(menu).toBeVisible();
 await page.keyboard.press('Escape');await expect(menu).toHaveCount(0);
 expect((await liveSelection()).effort).toBe('medium');
 await fixtureCatalog();await model.click();
 await menu.getByText('GPT Auto · 测试').click();
 await expect(model).toBeEnabled();await expect(menu).toBeVisible();
 await page.keyboard.press('Escape');await expect(menu).toHaveCount(0);
 await fixtureCatalog();await expect(effort).toContainText('自动');
 await effort.click();await expect(slider).toHaveCount(0);
 await page.keyboard.press('Escape');
 await model.click();await menu.getByText('跟随默认').click();
 await expect(model).toBeEnabled();await expect(menu).toBeVisible();
 await page.keyboard.press('Escape');await expect(menu).toHaveCount(0);
 await page.evaluate(()=>window.dispatchEvent(new CustomEvent('r1-task',{detail:{id:'fake',phase:'done'}})));
 await typing.fill('');
 if(process.platform==='darwin'){
   expect(await page.locator('.room-head').first().evaluate(el=>getComputedStyle(el).getPropertyValue('app-region'))).toBe('drag');
   expect(await page.locator('.room-head button').first().evaluate(el=>getComputedStyle(el).getPropertyValue('app-region'))).toBe('no-drag');
 }
 await button('团队主页').click();
 const size=page.viewportSize()||await page.evaluate(()=>({width:window.innerWidth,height:window.innerHeight}));
 await page.setViewportSize({width:1000,height:700});await snap('compact');
 const bottom=await page.locator('.prism-card').last().boundingBox();
 expect(bottom.y+bottom.height).toBeLessThan(700);
 const rectangles=await page.locator('.prism-card').evaluateAll(nodes=>nodes.map(n=>n.getBoundingClientRect().toJSON()));
 for(const [i,rect] of rectangles.entries()){
   expect(rect.y).toBe(rectangles[0].y);
   if(i)expect(rect.x-rectangles[i-1].right).toBeGreaterThanOrEqual(10);
 }
 await page.setViewportSize(size);
 const flip=button('翻转 GPT 的人物卡');
 await flip.hover();
 await expect(page.locator('.prism-card').first()).toHaveAttribute('style',/tilt/);
 await flip.click();await snap('back');
 await page.locator('.prism-back').first().getByText('交办任务').click();
 await expect(page.locator('.r1-form select').first()).toHaveValue('codex');
 await button('取消').click();
 await flip.focus();await page.keyboard.press('Escape');
 await expect(flip).toHaveAttribute('aria-pressed','false');
 await page.emulateMedia({reducedMotion:'reduce'});
 await card.hover();await expect(page.locator('.relief-mesh')).toHaveCount(0);
 await expect(card.locator('.holo-glass')).toHaveCSS('opacity','0.77');
 await button('管理人物卡').click();
 await page.locator('.char-card.add').click();
 const select=page.getByLabel('人物形象模板',{exact:true});
 await expect(select).toHaveValue('');
 await expect(select.locator('option')).toHaveCount(14);
 for(const id of ['kimi','mistral','grok','glm','qwen','seed','llama','hunyuan','minimax']){
   await select.selectOption(id);
   await page.locator('.card-preview-portrait img').evaluate(img=>img.decode());
 }
 await select.selectOption('gemini');await snap('template');
 await page.keyboard.press('Escape');
 await button('管理人物卡').click();await snap('gallery');await page.keyboard.press('Escape');
 await button('请大家一起来').click();await expect(page.getByRole('dialog')).toBeVisible();await page.keyboard.press('Escape');
 await button('协作与交接').click();await snap('board');
 
 for (const name of ['自主协作','指定负责人']) {
   await page.locator('.r1-mode-grid').getByText(name,{exact:true}).click();
   await expect(page.getByRole('dialog')).toBeVisible();
   await expect(button('开始协作')).toBeDisabled();
   if(name==='自主协作'){
     const cross=page.getByRole('checkbox',{name:/交叉评审/});
     await expect(cross).toBeChecked();
     await cross.uncheck();
     await expect(page.getByRole('dialog')).toContainText('成员之间不共享答案');
   }
   await button('取消').click();
 }
 await page.locator('.r1-mode-grid').getByText('直接交办',{exact:true}).click();
 const form=page.locator('.r1-form');
 await form.locator('select').first().selectOption('codex');
 await form.locator('textarea').last().fill('请核对分歧并保留三位评审的意见。');
 await snap('dispatch');await button('只存材料').click();
 await button('带入输入框').waitFor();await snap('inbox');
 await button('带入输入框').click();
 await expect(page.getByLabel('在工位里说话',{exact:true})).toHaveValue('请核对分歧并保留三位评审的意见。');
 await button('协作与交接').click();await expect(page.locator('.r1-log')).toContainText('已存入');
 await page.locator('.r1-log button').first().click();await button('查看工位').click();
 await button('带入输入框').waitFor();
 await button('协作与交接').click();await button('发起圆桌评审').click();
 await expect(page.getByRole('dialog')).toContainText('开圆桌议题');
 await page.keyboard.press('Escape');
 await finish();await start();
 await see(4);
 await page.locator('.sidebar-settings').click();await button('工作台').click();
 await expect(page.getByRole('group',{name:'后续消息处理方式'}).getByText('排队',{exact:true})).toHaveAttribute('aria-pressed','true');
 await page.keyboard.press('Escape');
 await expect(page.locator('html')).toHaveAttribute('data-codex-prism-wallpaper','0');
 await expect(page.locator('html')).toHaveAttribute('data-codex-prism-depth','100');
 await expect(page.locator('.prism-card').nth(2).locator('.holo-glass')).toHaveCSS('opacity','0.77');
 expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('r1.prism.v1')).wallpaper.library.length)).toBe(1);
 await expect(page.locator('.cp-rig-mascot-actor')).toHaveCount(4);
 await button('协作与交接').click();await expect(page.locator('.r1-log')).toContainText('已存入');
 await page.locator('.r1-log button').first().click();await button('查看工位').click();
 await button('带入输入框').waitFor();await expect(page.getByLabel('在工位里说话',{exact:true})).toHaveValue('请核对分歧并保留三位评审的意见。');
 expect(problems).toEqual([]);console.log('PASS: isolated first run, dynamic members (0,1,2,3,4,5), follow-up preference and inline mode, Prism settings, pet groups, motion, wallpaper, media, usage, task events, caret, topic model, strength dialog, home, matte/3D mesh/depth cache, foil/parallax, card flip, portrait templates, invitation, three modes, save to desk, compose, return, roundtable, restart and reopen. No inference.');
}catch(e){
 if(page&&!page.isClosed()){await snap('failure').catch(()=>{});console.error((await page.locator('body').innerText().catch(()=>'' )).slice(-420));}
 const err=await readFile(path.join(env.AIROOM_DATA_DIR,'logs','renderer-errors.log'),'utf8').catch(()=>'');
 console.error(problems,err.slice(-500));throw e;
}finally{await finish();cleanupTestEnvironment(profile.directory);}

