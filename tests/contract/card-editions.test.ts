import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source=readFileSync(new URL('../../apps/studio/app.js',import.meta.url),'utf8');
const section=(a:string,b:string)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)));
const logic=section('const BUILTIN_CHARACTERS','const LEGACY_ROLE_ALIAS')+
  section('function allCharacters()', 'function matchCharacterForModel(')+
  section('const stationCache=', 'function stationChoice(')+section('const cardBrands =','function renderRoles()');
const service={provider:'openai',engine:'builtin-vercel',modelId:'auto/gpt-6.2-sol',models:{'group/cheap-first':{}}};
function evaluate(code:string,rpc:()=>Promise<unknown>=async()=>[]){
  const ui={view:'roles',characterConfig:{},providers:{activeService:'b',services:{a:{...service},b:{...service}}}};
  return runInNewContext(logic+'\n(async()=>{'+code+'})()', {ui,assert,rpc,render(){},toast(){},engineLabel:(id:string)=>id,engineGroup:(id:string)=>id,modeName:()=>'',engineProfileFor:()=>({})});
}
test('editions route identical models through distinct services and separate GPT from Claude Fable',()=>evaluate(`
  assert.equal(cardFamily('devin/claude-fable-5-2-fast'),'fable');
  assert.equal(cardFamily('codex/gpt-6.1-terra'),'codex');
  assert.equal(cardFamily('auto/deepseek-v4.1-flash'),'deepseek');
  assert.equal(cardFamily('group/cheap-first'),null);
  const list=cardCatalog().get('codex');
  assert.equal(list.length,2);
  assert.equal(list[0].serviceId,'b');
  cardSelections.set('codex',list[1].key);
  assert.equal(cardEdition({id:'codex'},list).pick.serviceId,'a');
  assert.equal(ui.providers.activeService,'b');
  assert.notEqual(cardEdition({id:'codex'},list).hue,cardEdition({id:'codex'},[{modelId:'gpt-6-astra'}]).hue);
`));
test('catalog preserves previous discovery on failure without carrying it to another endpoint',async()=>{
  let calls=0;
  await evaluate(`
    await syncCardCatalog();
    await syncCardCatalog(true);
    assert.equal(cardCatalog().get('gemini').length,2);
    ui.providers.services.a.baseUrl='https://new.invalid';
    assert.equal(cardCatalog().get('gemini').length,1);
    assert.equal(cardCatalog().get('codex').length,2);
  `,async()=>{if(++calls>2)throw Error('offline');return [{id:'auto/gemini-4-neon'}]});
});

test('series art follows the selected model without changing worker identity or personal overrides',()=>{
  const artwork=section('function modelArtwork(', 'function avatar(')+section('function editionName(', 'function archiveBack(');
  const ui={characterConfig:{overrides:{} as Record<string,unknown>}};
  runInNewContext(logic+artwork+`
    const sonnet='auto/claude-sonnet-5-5';
    const sol='codex/gpt-6.2-sol';
    assert.equal(getCharacter('opus',sonnet).name,'Sonnet');
    assert.equal(getCharacter('opus',sonnet).id,'opus');
    assert.equal(getCharacter('codex','gpt-6.3-astra').name,'Astra');
    assert.equal(getCharacter('codex','gpt-6.3-astra').id,'codex');
    assert.equal(avatarUrlFor('opus','thinking',sonnet),'/assets/characters/sonnet/portrait.png');
    assert.equal(portraitUrlFor('codex',sol).artId,'sol');
    assert.equal(avatarUrlFor('codex','thinking',sol),'/assets/characters/sol/thinking.png');
    assert.equal(avatarUrlFor('codex','happy','gpt-6-astra'),'/assets/characters/codex/happy.png');
    assert.equal(avatarUrlFor('gemini','happy','gemini-4-hydrogen'),'/assets/characters/hydrogen/happy.png');
    assert.equal(portraitUrlFor('fable',sol).artId,'fable');
    ui.characterConfig.overrides.codex={portraitUrl:'my-art'};
    assert.equal(portraitUrlFor('codex',sol).url,'my-art');
    assert.equal(avatarUrlFor('codex','idle',sol),'my-art');
  `,{ui,assert,normalizeCharId:(id:string)=>id});
});
