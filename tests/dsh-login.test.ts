import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';

function login(format:string, failure=''){
  const probe=spawnSync(process.execPath,['--input-type=module','-e',`
    import {apply} from './scripts/dsh-account-plugin.mjs';
    const mode=${JSON.stringify(format)},failure=${JSON.stringify(failure)};
    let saved=false;
    const account={
      async getState(){return {status:saved?'credential-stored':'signed-out'}},
      async getProfile(){return {}},
      async startSignIn(){},
      async *watch(){
        const event=(attempt)=> {
          const state={status:saved?'credential-stored':'signed-out',attempt};
          return mode==='legacy'?state:{type:saved?'credentials-changed':'snapshot',state};
        };
        yield event({phase:'initializing'});
        if(failure==='network'){yield event({phase:'failed',errorCode:'network'});return;}
        const authorizeUrl=failure==='origin'?'https://example.org/dsh/authorize':'https://platform.deepseek.com/dsh/authorize?state=test';
        yield event({phase:'waiting-browser',authorizeUrl});
        yield event({phase:'waiting-browser',authorizeUrl});
        saved=true;
        yield event(null);
      }
    };
    apply({webServer:{port:1234},deepseekAccount:account,on(){},appReady:{onReady:cb=>cb()},appExit:code=>process.exit(code)},{mode:'login',version:'test'});
  `],{encoding:'utf8',timeout:5000});
  assert.equal(probe.error,undefined);
  const events=probe.stdout.trim().split('\n').map(line=>JSON.parse(line.slice('AIROOM_DSH_ACCOUNT '.length)));
  return {code:probe.status,events};
}
for(const format of ['legacy','wrapped']){
  test('DSH login handles '+format+' updates, opens once and confirms stored credentials',()=>{
    const {code,events}=login(format);
    assert.equal(code,0);
    assert.deepEqual(events.filter(e=>e.type==='login-url'),[{type:'login-url',url:'https://platform.deepseek.com/dsh/authorize?state=test'}]);
    assert.equal(events.at(-1).authenticated,true);
  });
}
for(const failure of ['origin','network']){
  test('DSH login reports '+failure+' failure without opening an untrusted page',()=>{
    const {code,events}=login('wrapped',failure);
    assert.equal(code,2);
    assert.equal(events.some(e=>e.type==='login-url'),false);
    assert.equal(events.at(-1).code,failure==='network'?'network':'protocol');
  });
}
