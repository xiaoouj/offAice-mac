import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nativeToolPermissionDecision } from '@ai-room/runtime';

// Permission mode semantics (architecture §6.1): ask / auto-edit / full-auto.
test('ask: both file-write and command need approval', () => {
  assert.equal(nativeToolPermissionDecision('ask', { kind: 'file-write' }), 'approval');
  assert.equal(nativeToolPermissionDecision('ask', { kind: 'command' }), 'approval');
});

test('auto-edit: file-write auto-applies but command still needs approval', () => {
  assert.equal(nativeToolPermissionDecision('auto-edit', { kind: 'file-write' }), 'auto-allow');
  assert.equal(nativeToolPermissionDecision('auto-edit', { kind: 'command' }), 'approval');
});

test('full-auto: everything auto-allowed', () => {
  assert.equal(nativeToolPermissionDecision('full-auto', { kind: 'file-write' }), 'auto-allow');
  assert.equal(nativeToolPermissionDecision('full-auto', { kind: 'command' }), 'auto-allow');
  assert.equal(nativeToolPermissionDecision('full-auto', { kind: 'network' }), 'auto-allow');
});
