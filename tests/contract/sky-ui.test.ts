import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const app=readFileSync(new URL('../../apps/studio/app.js',import.meta.url),'utf8');
function code(first:string,next:string){
  const start=app.indexOf(first),end=app.indexOf(next,start);
  assert.ok(start>=0&&end>start);
  return app.slice(start,end);
}
const statsFn=code('function computeContextStats(','function scrollChatToBottom(')+code('function gaugeReading(','function orbitGauge(');
test('会话双环分别显示实际上下文、单轮消耗，超限保留真实比率，环形图限定在一圈内',()=>{
  const ui={harnessSettings:{maxTokensPerRun:1000},liveUsage:{sessionId:'a',inputTokens:1100,outputTokens:75,contextUsed:406,contextMax:2000}};
  const {stats,read}=new Function('ui',statsFn+';return {stats:computeContextStats,read:gaugeReading}')(ui);
  const session={id:'a',contextMaxTokens:1000,status:'running'};
  const detail={session,runs:[{inputTokens:5000,outputTokens:300}]};
  const live=stats(detail);
  assert.equal(read(live,'ctx').text,'20.3%');
  assert.equal(read(live,'budget').text,'117.5%');
  assert.equal(read(live,'budget').value,100);
  assert.equal(live.cumulativeTokens,5300);
  const other=stats({...detail,session:{...session,id:'b'}});
  assert.equal(other.runTokens,0);
  assert.match(read(other,'ctx').text,/约/);
  const finished=stats({...detail,session:{...session,status:'done',contextUsedTokens:1}});
  assert.equal(finished.runTokens,5300);
  assert.equal(read(finished,'ctx').text,'0.1%');
});
test('压缩后等待实测值，未设预算的会话不显示虚构的可用额度',()=>{
  const {stats,read}=new Function('ui',statsFn+';return {stats:computeContextStats,read:gaugeReading}')({harnessSettings:{}});
  const data=stats({session:{id:'a',status:'done',contextMaxTokens:1000,lastCompaction:{}}});
  assert.equal(read(data,'ctx').text,'待更新');
  assert.equal(read(data,'budget').text,'不限');
});
test('仪表盘优先提示审批，忽略房间、回收站、归档和已取消项目',()=>{
  const groups=new Function('ui',code('const NEEDS_YOU_STATUSES','function workspaceName(')+code('const flightGroups =','function flightButton(')+';return flightData')({
    allCommandApprovals:[{sessionId:'cmd',status:'pending'}],allChangesets:[{sessionId:'file',status:'conflict'}]
  });
  const data=groups([{id:'cmd',status:'running'},{id:'file',status:'done'},{id:'ok',status:'done'},
    {id:'review',teamDelivery:'outdated',status:'done'},{id:'live',teamPhase:'executing',status:'waiting'},
    {id:'cancel',status:'cancelled'},{id:'archived',archivedAt:1,status:'done'},
    {id:'deleted',deletedAt:1,status:'done'},{id:'room',origin:'room',status:'running'}]);
  assert.deepEqual(data.working.map((s:{id:string})=>s.id),['live']);
  assert.deepEqual(data.needs.map((s:{id:string})=>s.id),['cmd','file','review']);
  assert.deepEqual(data.finished.map((s:{id:string})=>s.id),['ok']);
});
test('办公区预览使用草稿中的成员、岗位、型号与工位，已派发任务保持真实记录',()=>{
  const persisted={id:'a',roleId:'opus',engine:'pi',modelId:'original'};
  const shown=new Function('ui','assignedSteps','stationServices',code('function displayedSteps(','function workbenchGroups(')+';return displayedSteps')(
    {deskDrafts:new Map([['a',{roleId:'deepseek',serviceId:'bridge',modelId:'deepseek-v4'}]]),jobDrafts:new Map([['a',{jobTitle:'校对'}]])},
    ()=>[persisted],()=>({bridge:{engine:'acp:claude'}}));
  assert.deepEqual(shown({status:'planned'})[0],{id:'a',roleId:'deepseek',serviceId:'bridge',engine:'acp:claude',modelId:'deepseek-v4',jobTitle:'校对'});
  assert.equal(shown({status:'running'})[0],persisted);
});