import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

function extractFn(src: string, name: string): string {
  const start = src.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} found`);
  let i = src.indexOf('{', start), depth = 0, end = -1;
  for (; i < src.length; i++) { const ch = src[i]; if (ch === '{') depth++; else if (ch === '}') { depth--; if (depth === 0) { end = i + 1; break; } } }
  return src.slice(start, end);
}

function extractArrayConst(src: string, name: string): string {
  const start = src.indexOf(`const ${name} = [`);
  assert.ok(start >= 0, `${name} found`);
  return src.slice(start, src.indexOf('];', start) + 2);
}

const src = fs.readFileSync(path.join(process.cwd(), 'apps/studio/app.js'), 'utf8');
const build = () => new Function(
  `${extractArrayConst(src, 'SETTINGS_INDEX')}\n${extractFn(src, 'settingsMatchesQuery')}\n${extractFn(src, 'settingsItemHits')}\nreturn { settingsItemHits };`,
)() as { settingsItemHits: (q: string, limit?: number) => Array<{ tab: string; label: string }> };

test('settings search finds setting items, not only page names', () => {
  const { settingsItemHits } = build();
  const sound = settingsItemHits('通知声音').map(h => h.label);
  assert.ok(sound.includes('轻柔提示音'), '「通知声音」应能找到提示音开关');
  assert.ok(settingsItemHits('审批策略').some(h => h.label === '终端命令审批策略'));
  assert.equal(settingsItemHits('声音审批').length, 0, '两个词不在同一项里不应命中');
  assert.ok(settingsItemHits('通知 声音').some(h => h.label === '轻柔提示音'), '空格分词按「且」匹配');
  const timeout = settingsItemHits('超时').map(h => `${h.tab}:${h.label}`);
  assert.ok(timeout.every(hit => !hit.startsWith('general:')));
  assert.ok(timeout.includes('permissions:命令超时上限（秒）'));
  assert.ok(timeout.includes('permissions:单轮时间预算（分钟）'));
  assert.deepEqual(settingsItemHits('   '), [], '空查询不返回结果');
  assert.equal(settingsItemHits('zzz不存在').length, 0);
  assert.equal(settingsItemHits('超时', 1).length, 1, '结果数受上限约束');
});

test('every indexed label is a real row or section title on its page', () => {
  const { settingsItemHits } = build();
  const all = settingsItemHits('a b c'); // empty match; read the index through the module instead
  assert.equal(all.length, 0);
  const index = new Function(`${extractArrayConst(src, 'SETTINGS_INDEX')}\nreturn SETTINGS_INDEX;`)() as Array<{ tab: string; label: string }>;
  for (const item of index) {
    if (item.tab === 'models') continue; // the service form has no setting rows
    const asRow = `settingRow('${item.label}'`;
    const asSection = `setting-section-title">${item.label}<`;
    assert.ok(src.includes(asRow) || src.includes(asSection), `${item.tab}:${item.label} 应在页面上有对应的行或分组`);
  }
});

test('成员审批和终端说明跟随同一组默认权限，旧策略不能再覆盖用户选择',()=>{
  const {settingsItemHits}=build();
  assert.ok(settingsItemHits('主控 代批').some(row=>row.label==='默认执行权限'));
  assert.ok(settingsItemHits('审批记录').some(row=>row.tab==='permissions'));
  const modes=new Function(extractArrayConst(src,'PERMISSION_MODES')+';return PERMISSION_MODES')();
  assert.deepEqual(modes.map((item:{label:string})=>item.label),['请求批准','帮我批准','全自动']);
  for(const {id,label} of modes)assert.ok(src.match(new RegExp("id: '"+id+"', iconName: '[a-z-]+', title: '"+label+"'")));
  assert.doesNotMatch(src,/data-key="commandApprovalPolicy"|harness-preset|save-harness-settings/);
  assert.match(src,/settings.updateHarness', \{ defaultPermission: val \}/);
});
