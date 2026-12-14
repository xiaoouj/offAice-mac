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
const src = fs.readFileSync(path.join(process.cwd(), 'apps/studio/app.js'), 'utf8');
// Extract the SLASH_COMMANDS const + the pure helpers into a sandbox.
const slashBlock = src.slice(src.indexOf('const SLASH_COMMANDS'), src.indexOf('];', src.indexOf('const SLASH_COMMANDS')) + 2);
const helpers = ['slashCommands', 'computeCompletionMenu', 'applyCompletion', 'formatAttachmentNote'].map(n => extractFn(src, n)).join('\n');
const make = new Function(`${slashBlock}\n${helpers}\nreturn { slashCommands, computeCompletionMenu, applyCompletion, formatAttachmentNote };`);
const api = make();

test('slash command menu: typing "/" lists commands; "/mo" filters to /model', () => {
  const all = api.computeCompletionMenu('/', 1, []);
  assert.equal(all.kind, 'slash');
  assert.ok(all.matches.length >= 3);
  const mo = api.computeCompletionMenu('/mo', 3, []);
  assert.equal(mo.kind, 'slash');
  assert.deepEqual(mo.matches.map((m: any) => m.cmd), ['/model']);
});

test('@ mention menu: an @token lists matching workspace files', () => {
  const files = ['src/app.ts', 'src/main.ts', 'README.md', 'docs/spec.md'];
  const m = api.computeCompletionMenu('please read @app', 'please read @app'.length, files);
  assert.equal(m.kind, 'mention');
  assert.deepEqual(m.matches.map((x: any) => x.path), ['src/app.ts']);
  // no @ => no menu
  assert.equal(api.computeCompletionMenu('hello world', 11, files), null);
  // bare @ lists up to 12
  const bare = api.computeCompletionMenu('@', 1, files);
  assert.equal(bare.kind, 'mention');
  assert.ok(bare.matches.length === files.length);
});

test('applyCompletion inserts the mention path (with trailing space) at the caret', () => {
  const text = 'look @ap';
  const caret = text.length;
  const m = api.computeCompletionMenu(text, caret, ['src/app.ts']);
  const r = api.applyCompletion(text, caret, m, m.matches[0]);
  assert.equal(r.text, 'look @src/app.ts ');
  assert.equal(r.caret, r.text.length);
});

test('formatAttachmentNote summarizes staged attachments', () => {
  assert.equal(api.formatAttachmentNote([]), '');
  const note = api.formatAttachmentNote([{ name: 'shot.png', mimeType: 'image/png' }, { name: 'a.txt' }]);
  assert.match(note, /shot\.png/);
  assert.match(note, /a\.txt/);
});

test('renderPermissionSwitch greys full-auto when workspace is not an isolated worktree', () => {
  const esc = (v: unknown) => String(v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));
  const icon = () => '<i></i>';
  const modes = src.slice(src.indexOf('const PERMISSION_MODES'), src.indexOf('];', src.indexOf('const PERMISSION_MODES')) + 2);
  const fn = extractFn(src, 'renderPermissionSwitch');
  const makeWith = (permissionInfo: any) => new Function('esc', 'icon', 'ui', `${modes}\n${fn}\nreturn renderPermissionSwitch;`)(esc, icon, { permissionInfo });
  // blocked: label carries "(需独立 worktree)" and data-disabled on the option
  const blocked = makeWith({ fullAuto: { allowed: false, reason: '需要独立 Git worktree', kind: 'plain-dir' } })({ permission: 'ask' });
  assert.match(blocked, /全自动（需独立 worktree）/);
  assert.match(blocked, /data-disabled="true"/);
  // allowed: no disabled marker
  const ok = makeWith({ fullAuto: { allowed: true, reason: '', kind: 'git-worktree' } })({ permission: 'ask' });
  assert.doesNotMatch(ok, /data-disabled="true"/);
  assert.doesNotMatch(ok, /需独立 worktree/);
});

test('cleanErrorMessage strips Electron IPC wrapping', () => {
  const fn = extractFn(src, 'cleanErrorMessage');
  const clean = new Function(`${fn}\nreturn cleanErrorMessage;`)();
  assert.equal(clean(new Error("Error invoking remote method 'airoom:rpc': Error: 全自动需要在独立的 Git worktree 中运行")),
    '全自动需要在独立的 Git worktree 中运行');
  assert.equal(clean(new Error('Error: 普通错误')), '普通错误');
  assert.equal(clean(''), '操作失败，请稍后重试');
});
