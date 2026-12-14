import assert from 'node:assert/strict';
import {mkdtempDisposableSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as wait} from 'node:timers/promises';
import {runInNewContext} from 'node:vm';
import {AiRoomService} from '@ai-room/runtime';
import {providerFixture, testModels} from './provider-fixture.ts';

test('built-in page groups aliases and keeps external engines separate',()=>{
  const app=readFileSync(new URL('../../apps/studio/app.js',import.meta.url),'utf8');
  const code=app.slice(app.indexOf('const engineLabels ='),app.indexOf('const modeLabels ='))+
    app.slice(app.indexOf('const engineLabel ='),app.indexOf('function draftProfile()'));
  for(const availableEngines of [['pi','builtin-pi','builtin-vercel','acp:codex'],['vercel','acp:codex']]){
    const pages=runInNewContext(code+';enginePages()', {ui:{providers:{availableEngines}}});
    assert.deepEqual(Array.from(pages,(p:{id:string})=>p.id),['builtin','acp:codex']);
    assert.deepEqual([...pages[0].modes],availableEngines.length===2 ? ['vercel'] : ['pi','vercel']);
  }
});

test('built-in mode switch keeps original session runnable and scopes copied credentials', async t=>{
  const data=mkdtempDisposableSync(join(tmpdir(),'room-kernel-'));
  const gateway=await providerFixture('openai',[{text:'first'},{text:'second'},{text:'third'}]);
  const svc=new AiRoomService({dataDir:data.path,useKeychain:false});
  t.after(async()=>{await svc.close();await gateway.close();data.remove()});
  const config={provider:'openai',baseUrl:gateway.baseUrl,modelId:testModels.openai,
    generation:{maxTokens:987,temperature:0.3,apiFormat:'responses'}} as const;
  svc.configureProvider({...config,engine:'builtin-vercel',serviceId:'old',apiKey:'synthetic-r01-key'});
  const old=svc.createSession({prompt:'hello'}).session;
  const done=async (id:string)=>{
    for(let i=0;i<400 && svc.activeRunCount;i++)await wait(20);
    assert.equal(svc.getSessionDetail(id)?.session.status,'done');
  };
  await done(old.id);
  const copy={...config,serviceId:'new',copyFromService:'old',engine:'pi'} as const;
  assert.throws(()=>svc.configureProvider({...copy,baseUrl:gateway.baseUrl+'/other'}),/密钥/);
  assert.throws(()=>svc.configureProvider({...copy,engine:'acp:codex'}),/密钥/);
  svc.configureProvider(copy);
  assert.throws(()=>svc.configureProvider(copy),/密钥/);
  const profiles=svc.listProviderProfiles();
  assert.equal(profiles.services.old.engine,'builtin-vercel');
  assert.equal(profiles.services.new.generation?.maxTokens,987);
  assert.ok(!JSON.stringify(profiles).includes('synthetic-r01-key'));
  const next=svc.createSession({prompt:'standard'}).session;
  assert.equal(next.serviceId,'new');
  await done(next.id);
  svc.sendChatMessage({sessionId:old.id,content:'continue'});
  await done(old.id);
  assert.equal(svc.getSessionDetail(old.id)?.session.serviceId,'old');
  assert.equal(gateway.bodies.length,3);
  assert.deepEqual(gateway.errors,[]);
});
