import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const src = readFileSync(new URL('../../apps/studio/app.js', import.meta.url),'utf8');
const logic = src.slice(src.indexOf('function officePeople('), src.indexOf('function officeCast('));
function scene(patch: object) {
  const ui = { allCommandApprovals:[], allChangesets:[], roles:[], roomActiveRoles:[], sessions:[], assignments:[], ...patch };
  const getCharacter = (id:string) => ({ id });
  return runInNewContext(logic+'\nofficePeople().map(p=>[p.role.id,p.pose,p.label,p.model,officeAction(p)].join("|")).join("\\n")', {
    ui, getCharacter, normalizeCharId:String, esc:String,
    assignedSteps:(id:string)=>ui.assignments.filter((s:{sessionId:string})=>s.sessionId===id),
    officeRosterCharacters:()=>['opus','gemini','deepseek'].map(getCharacter),
    isTeamSession:()=>true,
  }) as string;
}

test('Office uses actual assignee and engine model, never animates the entire roster as working',()=>{
  const sessions=[{id:'team',leadRoleId:'opus',status:'running'}];
  const assignments=[{id:'step',sessionId:'team',roleId:'fable',modelId:'deepseek-1',status:'running'}];
  const out=scene({sessions,assignments,officeTools:{team:'read_workspace_file'}});
  assert.match(out,/fable\|work\|查资料\|deepseek-1\|.*data-step="step"/);
  assert.match(out,/deepseek\|idle/);
  assert.match(out,/opus\|idle/);
  const waiting=scene({sessions,assignments,allCommandApprovals:[{sessionId:'team',roleId:'fable',status:'pending'}]});
  assert.match(waiting,/fable\|wait\|等授权/);
  assert.doesNotMatch(waiting,/\|work\|/);
});

test('Meeting, handoff, and finished jobs select the correct seat and navigation',()=>{
  const out=scene({
    sessions:[{id:'plan',leadRoleId:'opus',status:'waiting'},{id:'old',leadRoleId:'deepseek',status:'done'}],
    assignments:[{sessionId:'plan',status:'review',id:'up',roleId:'gemini',modelId:'gemini-3'}],
    roomActiveRoles:[{room:'meeting',roleId:'opus',title:'status'}],
  });
  assert.match(out,/opus\|talk\|开会中.*data-id="meeting"/);
  assert.match(out,/gemini\|wait\|等交接.*data-step="up"/);
  assert.match(out,/deepseek\|idle.*open-desk/);
});

test('Multiple live jobs on one character share a sprite and expose the picker',()=>{
  const out=scene({sessions:['a','b'].map(id=>({id,leadRoleId:'gemini',status:'running'}))});
  assert.equal(out.split('\n').length,3);
  assert.match(out,/gemini\|work.*office-jobs/);
});
