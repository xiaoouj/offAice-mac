import assert from 'node:assert/strict';
import { test } from 'node:test';
import { draftReply, parseInterpretation } from '../../packages/runtime/src/lead-language.ts';
import { verifiedSummary, type ReceiptRow } from '../../packages/runtime/src/lead-receipts.ts';
import { narrowReview } from '../../packages/runtime/src/delegated-review.ts';
import type { LeadTeam } from '../../packages/runtime/src/lead-team.ts';

const seats:LeadTeam['seats']=['MiniMax','GLM','DeepSeek'].map(name=>({name,roleId:name.toLowerCase(),engine:'builtin-vercel',
  provider:'openai',modelId:'workbuddy/'+name.toLowerCase(),serviceId:'sample'}));
const jobs=['界面','接口','质检'].map((job,i)=>({seat:i+1,job,accept:'给出样例 '+job,brief:'核对'+job,after:i===2?[1,2]:[]}));
const team:LeadTeam={id:'draft',phase:'review',goal:'安排这几项检查',context:'',seats,pins:[],review:true,
  jobs,readOnly:true,reason:'',revision:3,attempts:0,issue:''};
function parse(obj:object,text='你来拟一份初稿。',base=team){
  return parseInterpretation(JSON.stringify({reply:'我给出调整建议。',reason:'结合你上一句调整',...obj}),base,text);
}
test('职责互换只移动明确的席位，保留第三人、依赖、原始范围和验收标准',()=>{
  const next=parse({intent:'reassign',seats:[2,1,3],scope:'edit',immediate:true},'他们俩掉个个，最后挑刺的别动。');
  assert.deepEqual(next.jobs,jobs.map((j,i)=>({...j,seat:[2,1,3][i]})));
  assert.equal(next.immediate,false);
  assert.equal(next.scope,undefined);
  const roster=draftReply({...team,jobs:next.jobs!},next);
  assert.match(roster,/GLM.*界面[\s\S]*MiniMax.*接口[\s\S]*DeepSeek.*质检.*1、2/);
  assert.match(roster,/还没派发/);
  assert.throws(()=>parse({intent:'reassign',seats:[2,1,3]},'掉个个',{...team,pins:[{job:'界面',seat:1}]}),/手动/);
  assert.throws(()=>parse({intent:'reassign',seats:[2,1]}));
  assert.throws(()=>parse({intent:'reassign',seats:[1,2,3]}));
});
test('模型的口头承诺、无效结构和越界席位都不能变成执行授权',()=>{
  for(const raw of ['ok','已派发','<｜DSML｜calls>','{"intent":"execute"}','{"intent":"plan","jobs":[]}'])
    assert.throws(()=>parseInterpretation(raw,team,'帮我安排'));
  assert.throws(()=>parse({intent:'plan',jobs}));
  assert.throws(()=>parse({intent:'plan',scope:'edit',jobs:[{...jobs[0],seat:4},jobs[1]]}));
  assert.throws(()=>parse({intent:'plan',scope:'edit',jobs:[{...jobs[0],after:[2]},jobs[1]]}));
  for(const intent of ['discuss','clarify','status','hold','confirm']){
    const d=parse({intent,jobs,immediate:true,scope:'edit'});
    assert.equal(d.immediate,false);assert.equal(d.checkAllowed,false);assert.equal(d.jobs,undefined);
  }
});
test('联络需要模型判断、逐字原话及完整全员授权。否定、转述、查询或只点一人一律不群发',()=>{
  const yes='先招呼一下他们，看看大家是不是都清楚自己该做什么，别开工。';
  assert.equal(parse({intent:'check',quote:yes},yes).checkAllowed,true);
  assert.equal(parse({intent:'status',quote:yes},yes).checkAllowed,false);
  assert.equal(parse({intent:'check',quote:yes},yes+' 等等').checkAllowed,false);
  for (const quote of ['不要去联系他们','你问过他们了吗？','先问下我，然后去找大家','假如他们都答应了呢','同事建议先问问他们',
    '你先联系 GLM，让他回个话','只问一下前端懂了没有','除了最后那个，大家都问问','先通知第一个人','先找他们的其中一位',
    '先别找他们，等我说','你先问我范围，不许联系其他人','等我确认后再问问全员','“请联系他们”是同事写的原话'])
    assert.equal(parse({intent:'check',quote},quote).checkAllowed,false,quote);
});
test('开工时机和文件审批分开，权限只能收紧。普通文本也可保留人工批准',()=>{
  const timing=narrowReview(undefined,'先把名单给我，等我确认后再开工。');
  assert.deepEqual(timing.ownerFiles,[]);
  const quoted=narrowReview(undefined,'MiniMax 校订 welcome.md，把“展视厅”改成“展示厅”，然后只用 node --check sample.js 检查语法；GLM 把 guide.md 里的“打开导航。”换成“打开左侧导航。”，这份文件由我亲自审批。两人各读原文，只改指定的一句，不新增文件。先给我看分工，别开工。');
  assert.deepEqual(quoted,{ownerFiles:['guide.md'],noCommands:false,noCreate:true});
  assert.deepEqual(narrowReview(undefined,'主控可以代批常规改动，重大改动再问我。').ownerFiles,[]);
  const limits=narrowReview(timing,'welcome.md 交给主控；guide.md 由我亲自审批，不运行命令，不新增文件。');
  assert.deepEqual(limits,{ownerFiles:['guide.md'],noCommands:true,noCreate:true});
  const fresh=narrowReview(limits,'前两位换岗，其他不变。',[]);
  assert.deepEqual(fresh,limits);
  assert.deepEqual(narrowReview(fresh,'', ['another.md']).ownerFiles,['another.md','guide.md']);
  assert.deepEqual(narrowReview(fresh,'所有文件变更都由我确认。').ownerFiles,['*']);
  assert.deepEqual(narrowReview(fresh,'', {everything:true}).ownerFiles,['*']);
});
test('汇总以真实版本、批准者和命令记录为准，旧回信、过期提案和伪造的验证不得复写',()=>{
  const rows:ReceiptRow[]=[
    {member:'MiniMax',job:'校订',file:{id:'a',path:'welcome.md',status:'applied',by:'lead',matches:true}},
    {member:'GLM',job:'设置',file:{id:'b',path:'auth.ts',status:'applied',by:'user',matches:true}},
  ];
  const summary=verifiedSummary(rows,'auth.ts 等待用户审批，尚未写入。\n测试全部通过。\n建议复查登录时长的边界条件。',{completed:0,failed:0},2);
  assert.match(summary,/welcome\.md.*主控已代批.*核对版本/);
  assert.match(summary,/auth\.ts.*你已批准.*核对版本/);
  assert.match(summary,/没有执行验证命令/);assert.match(summary,/复查登录时长/);
  assert.doesNotMatch(summary,/尚未|等待用户|测试全部通过/);
  rows[1].file.matches=false;
  const stale=verifiedSummary(rows,'',{completed:1,failed:1},2);
  assert.match(stale,/1 \/ 2/);assert.match(stale,/写入后内容有变化/);assert.match(stale,/1 条命令未成功/);
  assert.doesNotMatch(stale,/已完成 2/);
});

test('要求主控替我审批不会变成全部人工审批，禁止代批和历史保留仍然生效',()=>{
  const plain='我已经给了你全部权限，小改你替我批准，重大改动和拿不准再问我。';
  assert.deepEqual(narrowReview(undefined,plain).ownerFiles,[]);
  assert.deepEqual(narrowReview(undefined,'帮我把 welcome.md 的标题改一下，普通小修改你帮我审批，有风险再找我。').ownerFiles,[]);
  assert.deepEqual(narrowReview(undefined,'任何改动都不要帮我审批，有风险的尤其不能自动放行。').ownerFiles,['*']);
  assert.deepEqual(narrowReview(undefined,'不要替我批准，有重大改动时先核对。').ownerFiles,['*']);
  const split=narrowReview(undefined,'小修改由你代我批准；guide.md 需要我本人审批。');
  assert.deepEqual(narrowReview(split,plain).ownerFiles,['guide.md']);
});

test('没有提交文件的校对成员也进入汇总，保留意见但不让文字覆盖审批或命令回执',()=>{
  const text=verifiedSummary([{job:'调整标题',member:'MiniMax',file:{id:'1',path:'welcome.md',by:'lead',status:'applied',matches:true}}],
    '',{completed:0,failed:0},2,[{member:'GLM',job:'校对',summary:'文件尚未写入。测试全通过。欢迎语与页面标题用词一致。'}]);
  assert.match(text,/GLM · 校对.*欢迎语与页面标题用词一致/);
  assert.match(text,/没有执行验证命令/);
  assert.doesNotMatch(text,/尚未写入|测试全通过/);
});
