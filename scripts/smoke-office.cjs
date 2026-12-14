const { app, BrowserWindow } = require("electron"), assert = require('node:assert/strict');
app.whenReady().then(async () => {
  const w = new BrowserWindow({ show: false, width: 1300, height: 840, webPreferences: { backgroundThrottling: false } });
  const wc = w.webContents;
  let err = 0, clicks = 0;
  wc.on('console-message', e => { if (e.level === 'error') {
    console.error(e.message.slice(0, 180));
    err++;
  } });
  await w.loadURL(process.argv[2]);
  const run = src => wc.executeJavaScript(src);
  const wait = ms => new Promise(r => setTimeout(r, ms));
  async function until(src, ms = 6000) {
    for (let end = Date.now() + ms; Date.now() < end;) {
      if (await run(src)) return;
      await wait(85);
    }
    throw Error('timeout: ' + src);
  }
  // Verify actual hit targets before and after hover, then inject events through Chromium.
  const $ = q => 'document.querySelector(' + JSON.stringify(q) + ')';
  const click = async (q) => {
    const sel = $(q);
    await until('!!' + sel + '&&!' + sel + '.disabled');
    await run(sel + '.scrollIntoView({block:"nearest",inline:"nearest",behavior:"instant"})');
    await wait(100);
    const { x, y, hit } = await run('(()=>{const el=' + sel + ',b=el.getBoundingClientRect(),x=Math.round(b.x+b.width/2),y=Math.round(b.y+b.height/2),h=document.elementFromPoint(x,y);return {x,y,hit:el.contains(h)?true:h?.outerHTML.slice(0,95)}})()');
    if (hit !== true)
      throw Error('obstructed: ' + q + ' ' + x + ',' + y + ' ' + hit);
    wc.sendInputEvent({ type: 'mouseMove', x, y });
    await wait(55);
    assert.ok(await run(sel + '.contains(document.elementFromPoint(' + x + ',' + y + '))'), 'Target moved during hover: ' + q);
    for (const type of ['mouseDown', 'mouseUp'])
      wc.sendInputEvent({ type, x, y, button: 'left', clickCount: 1 });
    clicks++;
    await wait(150);
  };
  const key = async (keyCode, modifiers = []) => {
    for (const type of ['keyDown','keyUp']) wc.sendInputEvent({ type, keyCode, modifiers });
    await wait(120);
  };
  const type = async (q, text) => {
    await click(q);
    await until('document.activeElement===' + $(q), 600);
    wc.selectAll();
    await wait(65);
    await wc.insertText(text);
    await wait(90);
    assert.equal(await run($(q) + '.value'), text);
  };
  const act = a => '[data-action="' + a + '"]';
  try {
    await until("typeof ui!=='undefined' && !!ui.providers?.services?.first && !!findSessionById(" + JSON.stringify(process.argv[3]) + ")");
    await click('.solo-new');
    await click('.work-shortcuts ' + act('work-tools'));
    await until('document.querySelector("dialog").open');
    await key('Escape');
    await type('#draft', '写一份简短的工作笔记');
    await click(act('send-chat'));
    await until('!!' + $('.approval-card ' + act('approve-change')));
    await click('.approval-card ' + act('approve-change'));
    await until("ui.activeDetail?.session.status==='done'");
    console.log('personal file approved');
    await click('[data-action=stage][data-id=office]');
    await click('.wb-index-row[data-id="' + process.argv[3] + '"]');
    await until('!!' + $(act('accept-desk-result')));
    await click(act('dispatch-rework'));
    await until('!!' + $('#rework-note'));
    await key('Escape');
    await click(act('accept-desk-result'));
    await until('!!' + $(act('accept-handoff')));
    assert.ok(await run('ui.activeDetail.handoffs[0].openQuestions.length'));
    await click('.flow-members button:nth-child(2)');
    await type('#desk-message', 'REVIEW_ONLY');
    await key('Enter');
    await until('document.body.innerText.includes("开工时送达")');
    await click(act('accept-handoff'));
    await until('ui.activeDetail.subtasks.every(t=>t.status==="done")');
    console.log('older case resumed');
    w.setSize(1020, 736);
    await wait(200);
    await click('[data-action=stage][data-id=personal]');
    await click('.solo-new');
    await type('#draft', '研究项目的使用场景，交付一份工作简报');
    await click('[data-action=compose-mode][data-id=auto]');
    assert.ok(await run('document.querySelector("#draft").value.includes("研究项目")'));
    await click(act('send-chat'));
    const a = '.desk-plan-step:first-of-type ', b = '.desk-plan-step:nth-of-type(2) ';
    await type(a + '[name=jobTitle]', '研究顾问');
    await type(a + '[name=title]', '提炼用户需求');
    await type(b + '[name=jobTitle]', '策展编辑');
    await type(b + '[name=title]', '整理一份简报');
    await click(b + '[data-pick-station]');
    await click(b + '[data-station-tab="second"]');
    await click(b + '[data-station-model="auto/claude-sonnet-5-5"]');
    await click('.desk-plan [type=submit]');
    await until('!!' + $(act('accept-handoff')));
    await click(act('accept-handoff'));
    await until("ui.activeDetail?.session.status==='done'");
    await click('.flow-members button:first-child');
    await click('[data-action=bench-tab][data-id=log]');
    await click('.flow-members button:nth-child(2)');
    console.log('success', clicks, 'clicks, errors', err);
    assert.equal(err, 0);
    app.exit(0);
  }
  catch (e) {
    console.error(e.message, clicks, 'clicks', await run('[ui.view,ui.activeDetail?.session.status,document.querySelector(".toast")?.innerText?.slice(-90)]'));
    app.exit(1);
  }
}).catch(e => { console.error(e.message); app.exit(1); });
