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
const esc = (v: unknown) => String(v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));
const icon = () => '<i></i>';
const badge = (l: string) => `<b>${l}</b>`;

test('compact and continue targets the original chat after navigation', async () => {
  const start = src.indexOf("if (act === 'compact-and-continue')");
  const end = src.indexOf("if (act === 'save-phase-summary')", start);
  assert.ok(start >= 0 && end > start);
  const handler = new Function('ui', 'rpc', 'render', 'refreshAll', 'toast',
    "const act = 'compact-and-continue'; return (async () => {" + src.slice(start, end) + "})();");
  const ui = { activeSessionId: 'A', streamingText: '' };
  const calls: string[] = [];
  const noop = () => {};
  await handler(ui, async (method: string, args: { sessionId: string }) => {
    calls.push(method + '/' + args.sessionId);
    if (method === 'session.compact') {
      ui.activeSessionId = 'B';
      ui.streamingText = 'B running';
    }
    return { nativeCompacted: true };
  }, noop, noop, noop);
  assert.deepEqual(calls, ['session.compact/A', 'session.continue/A']);
  assert.equal(ui.streamingText, 'B running');
});

test('compaction waits for measured context instead of estimating from the original transcript', () => {
  const ui = { harnessSettings: {}, liveUsage: { sessionId: 'B', contextUsed: 95000 } };
  const stats = new Function('ui', extractFn(src, 'computeContextStats') + '; return computeContextStats;')(ui);
  const session = { id: 'A', status: 'running', lastCompaction: {}, contextMaxTokens: 100000 };
  const pending = stats({ session, messages: [{ content: 'x'.repeat(150000) }] });
  assert.equal(pending.contextPending, true);
  assert.equal(pending.contextReported, false);
  assert.equal(pending.pct, 0);
  const updated = stats({ session: { ...session, contextUsedTokens: 12500 } });
  assert.equal(updated.contextPending, false);
  assert.equal(updated.pct, 12.5);
});

test('renderPermissionSwitch renders three modes, current selected', () => {
  const permModes = src.slice(src.indexOf('const PERMISSION_MODES'), src.indexOf('];', src.indexOf('const PERMISSION_MODES')) + 2);
  const fn = extractFn(src, 'renderPermissionSwitch');
  const render = new Function('esc', 'icon', 'ui', `${permModes}\n${fn}\nreturn renderPermissionSwitch;`)(esc, icon, { permissionInfo: null });
  const onAuto = render({ permission: 'auto-edit' });
  assert.match(onAuto, /data-change="session-permission"/);
  assert.match(onAuto, /value="ask"/);
  assert.match(onAuto, /value="auto-edit"[^>]*selected/, 'auto-edit selected when current');
  assert.match(onAuto, /value="full-auto"/);
  assert.match(render({ permission: 'ask' }), /value="ask"[^>]*selected/);
});

test('renderCommandsLine renders a retry button for a failed command', () => {
  const fn = extractFn(src, 'renderCommandsLine');
  const render = new Function('esc', 'icon', 'badge', `${fn}\nreturn renderCommandsLine;`)(esc, icon, badge);
  const html = render([{ id: 'c1', status: 'failed', command: 'pnpm test', cwdRelative: '.', reason: 'x', outputPreview: 'boom', exitCode: 1 }], 'sess-1');
  assert.match(html, /data-action="retry-command"/);
  assert.match(html, /data-id="sess-1"/);
  assert.match(html, /data-command="pnpm test"/);
  assert.match(html, /cmd-fail-reason/);
  // completed exit 0 should not show retry
  const ok = render([{ id: 'c2', status: 'completed', command: 'echo ok', outputPreview: 'ok', exitCode: 0 }], 'sess-1');
  assert.doesNotMatch(ok, /retry-command/);
});
