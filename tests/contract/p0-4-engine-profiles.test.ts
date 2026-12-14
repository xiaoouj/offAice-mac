import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ENGINE_PROFILES, getEngineProfile, normalizeEngineKind } from '@ai-room/contracts';
import { AcpRunner } from '@ai-room/runners';
import { AiRoomService } from '@ai-room/runtime';

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function tempDirs() {
  const root = mkdtempSync(join(tmpdir(), 'ai-room-p0-4-'));
  const dataDir = join(root, 'data');
  const workspaceDir = join(root, 'repo');
  mkdirSync(workspaceDir, { recursive: true });
  return { root, dataDir, workspaceDir, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('P0-4: ENGINE_PROFILES defines unified capabilities for all EngineKinds and exposes them in provider.list', async t => {
  const { dataDir, cleanup } = tempDirs();
  const service = new AiRoomService({ dataDir, useKeychain: false });
  t.after(async () => { await service.close(); cleanup(); });

  assert.equal(normalizeEngineKind('builtin-pi'), 'pi');
  assert.equal(normalizeEngineKind('builtin-vercel'), 'vercel');
  assert.equal(normalizeEngineKind('builtin-demo'), 'readonly');
  assert.equal(normalizeEngineKind('external-cli-isolated'), 'acp:claude');

  assert.equal(getEngineProfile('pi').supportsDispatch, true);
  assert.equal(getEngineProfile('pi').supportsCompaction, true);
  assert.equal(getEngineProfile('readonly').readonly, true);
  assert.equal(getEngineProfile('readonly').supportsDispatch, false);
  assert.equal(getEngineProfile('acp:claude').isExternalCli, true);
  assert.equal(getEngineProfile('acp:codex').defaultProvider, 'openai');
  assert.equal(getEngineProfile('acp:custom').supportsLocalLogin, true);
  assert.equal(getEngineProfile('acp:custom').needsIsolatedCwdWithoutWorkspace, true);

  const catalog = service.listProviderProfiles();
  assert.deepEqual(catalog.engineProfiles, ENGINE_PROFILES);
});

test('P0-4: generic AcpRunner runs non-Claude ACP engine (acp:custom) via ENGINE_PROFILES without hardcoding', { timeout: 10_000 }, async t => {
  const { dataDir, cleanup } = tempDirs();
  const fixture = fileURLToPath(new URL('../../packages/runners/__tests__/fixtures/fake-acp-agent.mjs', import.meta.url));
  const service = new AiRoomService({
    dataDir,
    useKeychain: false,
    runnerFactories: {
      'acp:custom': connections => new AcpRunner(connections, {
        engineKind: 'acp:custom',
        command: process.execPath,
        args: [fixture],
      }),
    },
  });
  t.after(async () => { await service.close(); cleanup(); });

  // Local login engine: configuring a service with empty baseUrl + empty apiKey + empty modelId succeeds.
  service.configureProvider({
    serviceId: 'my-custom-acp',
    serviceName: 'My Custom ACP',
    engine: 'acp:custom',
    provider: 'openai',
    modelId: '',
  });

  const { session } = service.createSession({
    engine: 'acp:custom',
    provider: 'openai',
    prompt: 'HELLO_GENERIC_ACP',
  });
  for (let i = 0; i < 100 && service.activeRunCount > 0; i++) await wait(20);

  const detail = service.getSessionDetail(session.id)!;
  assert.equal(detail.session.status, 'done');
  assert.equal(detail.session.engine, 'acp:custom');
  assert.match(detail.session.outputText, /HELLO_GENERIC_ACP/);
  // ACP engines do not claim dispatch capability until MCP dispatch bridge is wired (P2).
  assert.equal(detail.runs[0].grantedTools.some(tool => tool.name === 'dispatch_task'), false);
});

test('P0-4: modern harness settings unchain step limits (0..500) and support 3-level defaultPermission with safe worktree fallback', async t => {
  const { dataDir, workspaceDir, cleanup } = tempDirs();
  const service = new AiRoomService({ dataDir, useKeychain: false });
  t.after(async () => { await service.close(); cleanup(); });

  const defaults = service.getHarnessSettings();
  assert.equal(defaults.maxStepsPerRun, 0);
  assert.equal(defaults.maxTokensPerRun, 0);
  assert.equal(defaults.maxMinutesPerRun, 30);
  assert.equal(defaults.commandTimeoutMs, 120_000);
  assert.equal(defaults.defaultPermission, 'ask');

  // High step limits (previously choked at 30) and 0 (unlimited) are both accepted.
  assert.equal(service.updateHarnessSettings({ maxStepsPerRun: 250 }).maxStepsPerRun, 250);
  assert.equal(service.updateHarnessSettings({ maxStepsPerRun: 0 }).maxStepsPerRun, 0);
  assert.equal(service.updateHarnessSettings({ commandTimeoutMs: 300_000 }).commandTimeoutMs, 300_000);

  // 3-level defaultPermission: auto-edit applies to new sessions.
  const autoEditSettings = service.updateHarnessSettings({ defaultPermission: 'auto-edit' });
  assert.equal(autoEditSettings.defaultPermission, 'auto-edit');
  assert.equal(autoEditSettings.commandApprovalPolicy, 'session_allowlist');

  const plainWs = service.registerWorkspace(workspaceDir);
  const s1 = service.createSession({ workspaceId: plainWs.id, mode: 'manual', prompt: 'auto-edit session' }).session;
  assert.equal(s1.permission, 'auto-edit');

  // Global default full-auto safely falls back to auto-edit on a plain directory (doesn't crash session creation),
  // and grants full-auto on an isolated Git worktree.
  service.updateHarnessSettings({ defaultPermission: 'full-auto' });
  const s2 = service.createSession({ workspaceId: plainWs.id, mode: 'manual', prompt: 'plain folder fallback' }).session;
  assert.equal(s2.permission, 'auto-edit');

  const git = (...args: string[]) => execFileSync('git', ['-C', workspaceDir, '-c', `core.hooksPath=${join(workspaceDir, 'no-hooks')}`, ...args], { stdio: 'ignore' });
  git('init');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@invalid', '-c', 'commit.gpgSign=false', 'commit', '--allow-empty', '-m', 'init');
  const wtDir = join(workspaceDir, 'wt-isolated');
  git('worktree', 'add', '--detach', wtDir);
  const wtWs = service.registerWorkspace(wtDir);

  const s3 = service.createSession({ workspaceId: wtWs.id, mode: 'manual', prompt: 'isolated worktree full-auto' }).session;
  assert.equal(s3.permission, 'full-auto');
});
