import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

// app.js is a browser script (not importable). Extract the pure renderActivityLine function and run it
// with minimal DOM-free stubs to lock the ordering fix: detail.events arrives newest-first (seq DESC),
// but activity output must render in arrival order (seq ASC).
function loadRenderActivityLine(): (events: any[]) => string {
  const src = fs.readFileSync(path.join(process.cwd(), 'apps/studio/app.js'), 'utf8');
  const start = src.indexOf('function renderActivityLine(');
  assert.ok(start >= 0, 'renderActivityLine found in app.js');
  let i = src.indexOf('{', start), depth = 0, end = -1;
  for (; i < src.length; i++) {
    const ch = src[i];
    if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
  }
  assert.ok(end > start, 'balanced renderActivityLine body');
  const keyStart = src.indexOf('function activityKey(');
  assert.ok(keyStart >= 0 && keyStart < start);
  const body = src.slice(keyStart, end);
  const esc = (v: unknown) => String(v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));
  const getCharacter = (id: string) => ({ name: id });
  const icon = () => '';
  // eslint-disable-next-line no-new-func
  return new Function('esc', 'getCharacter', 'icon', `${body}\nreturn renderActivityLine;`)(esc, getCharacter, icon);
}

test('workbench groups duplicate start events by run and call, preserving the file name', () => {
  const render = loadRenderActivityLine();
  const base = {eventType:'tool_call_start',actor:'fable',message:'read',createdAt:new Date().toISOString()};
  const html = render([
    {...base,runId:'second',seq:3,payload:{callId:'same'}},
    {...base,runId:'first',seq:2,payload:{callId:'same'}},
    {...base,runId:'first',seq:1,payload:{callId:'same',input:{path:'<sample>.md'}}},
  ]);
  assert.match(html,/调用 2 次受控工具/);
  assert.match(html,/&lt;sample&gt;.md/);
});

test('activity line renders tool output in arrival (seq ASC) order despite DESC events', () => {
  const render = loadRenderActivityLine();
  // Simulate detail.events: newest-first (seq DESC). FIRST arrived before SECOND.
  const events = [
    { seq: 4, id: 'e4', eventType: 'tool_call_end', createdAt: new Date().toISOString(), actor: 'luma', message: 'end', payload: { callId: 'c1', ok: true } },
    { seq: 3, id: 'e3', eventType: 'tool_output', createdAt: new Date().toISOString(), actor: 'luma', message: '', payload: { callId: 'c1', chunk: 'SECOND\n' } },
    { seq: 2, id: 'e2', eventType: 'tool_output', createdAt: new Date().toISOString(), actor: 'luma', message: '', payload: { callId: 'c1', chunk: 'FIRST\n' } },
    { seq: 1, id: 'e1', eventType: 'tool_call_start', createdAt: new Date().toISOString(), actor: 'luma', message: 'run', payload: { callId: 'c1', toolName: 'bash' } },
  ];
  const html = render(events);
  const firstIdx = html.indexOf('FIRST');
  const secondIdx = html.indexOf('SECOND');
  assert.ok(firstIdx >= 0 && secondIdx >= 0, 'both chunks rendered');
  assert.ok(firstIdx < secondIdx, `expected FIRST before SECOND, got FIRST@${firstIdx} SECOND@${secondIdx}`);
});

test('activity line coalesces cumulative snapshots without duplication or reversal', () => {
  const render = loadRenderActivityLine();
  // Cumulative snapshots (Pi bash pattern), arriving DESC in detail.events.
  const events = [
    { seq: 3, id: 'e3', eventType: 'tool_output', createdAt: new Date().toISOString(), actor: 'luma', message: '', payload: { callId: 'c2', chunk: 'line1\nline2\n' } },
    { seq: 2, id: 'e2', eventType: 'tool_output', createdAt: new Date().toISOString(), actor: 'luma', message: '', payload: { callId: 'c2', chunk: 'line1\n' } },
    { seq: 1, id: 'e1', eventType: 'tool_call_start', createdAt: new Date().toISOString(), actor: 'luma', message: 'run', payload: { callId: 'c2', toolName: 'bash' } },
  ];
  const html = render(events);
  assert.equal((html.match(/line1/g) || []).length, 1, 'line1 appears exactly once (no duplication)');
  assert.ok(html.indexOf('line1') < html.indexOf('line2'), 'line1 before line2');
});
