import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hardDeniedCommandReason } from '@ai-room/runtime';

// Broker hard-deny rules (architecture §6.3): never runnable, fail-closed, no approval card.
test('hard-deny blocks destructive commands outright', () => {
  for (const cmd of [
    'rm -rf /',
    'sudo rm -rf ~',
    'rm -rf *',
    'mkfs.ext4 /dev/sda1',
    'dd if=/dev/zero of=/dev/sda',
    'shutdown -h now',
    'reboot',
    ': () { :; }; :',
    'chmod -R 777 /',
    'git push --force origin main',
  ]) {
    assert.ok(hardDeniedCommandReason(cmd), `expected hard-deny for: ${cmd}`);
  }
});

test('hard-deny allows normal safe commands', () => {
  for (const cmd of [
    'ls -la',
    'pnpm test',
    'echo hello',
    'cat README.md',
    'git status',
    'rm -f ./dist/bundle.js',
    'node scripts/build.mjs',
  ]) {
    assert.equal(hardDeniedCommandReason(cmd), undefined, `should not deny: ${cmd}`);
  }
  assert.ok(hardDeniedCommandReason('   '), 'blank command is denied');
});
