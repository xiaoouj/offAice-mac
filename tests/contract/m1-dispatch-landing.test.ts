import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DispatchLandPlan, DispatchLandResult } from '@ai-room/contracts';
import { CodexRunner } from '@ai-room/runners';
import { AiRoomService, dispatchRpc } from '@ai-room/runtime';

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function tempRoot(prefix = 'ai-room-m1-') {
  const root = mkdtempSync(join(tmpdir(), prefix));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function initGitRepo(repoDir: string, initialFiles: Record<string, string>) {
  mkdirSync(repoDir, { recursive: true });
  for (const [name, content] of Object.entries(initialFiles)) {
    writeFileSync(join(repoDir, name), content, 'utf8');
  }
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', repoDir, '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false', ...args], {
      encoding: 'utf8',
    });
  git('init', '-b', 'main');
  git('add', '-A');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@invalid', 'commit', '-m', 'init');
  return git;
}

function writeFakeCodexScript(scriptPath: string) {
  writeFileSync(scriptPath, `#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const args = process.argv.slice(2);
if (args.includes('--version')) {
  console.log('codex-cli 0.177.1-mock');
  process.exit(0);
}
if (args[0] !== 'app-server') process.exit(1);

const emit = obj => process.stdout.write(JSON.stringify(obj) + '\\n');
const iter = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
async function read() { return JSON.parse((await iter.next()).value); }

const init = await read();
emit({ id: init.id, result: {} });
await read();
const req = await read();
const threadId = req.params.threadId || 'thr_m1_mock_01';
const workdir = req.params.cwd;
emit({ id: req.id, result: { thread: { id: threadId } } });
const start = await read();
const stdin = start.params.input[0].text;
emit({ id: start.id, result: { turn: { id: 'turn1' } } });

const notify = (method, params) => emit({ method, params: { threadId, turnId: 'turn1', ...params } });
const match = /WRITE_FILE:([^:\\s]+):([^\\n]+)/.exec(stdin);
emit({id:77,method:'item/tool/call',params:{threadId,turnId:'turn1',tool:'propose_file_change',callId:'change',
  arguments:{path:match?.[1] || 'feature.txt',content:(match?.[2] || 'implemented in worktree')+'\\n'}}});
const response=await read();
if(!response.result?.success)process.exit(5);
notify('item/completed', { item: { id: 'm1', type: 'agentMessage', text: 'done writing worktree file' } });
notify('turn/completed', { turn: { id: 'turn1', status: 'completed' } });
`, 'utf8');
  chmodSync(scriptPath, 0o755);
}

async function setupDispatchedWorker(t: test.TestContext, initialFiles: Record<string, string>, brief: string) {
  const { root, cleanup } = tempRoot();
  t.after(cleanup);

  const dataDir = join(root, 'data');
  const repoDir = join(root, 'repo');
  const git = initGitRepo(repoDir, initialFiles);

  const mockCodex = join(root, 'fake-codex.mjs');
  writeFakeCodexScript(mockCodex);

  const service = new AiRoomService({
    dataDir,
    useKeychain: false,
    runnerFactories: {
      'acp:codex': connections => new CodexRunner(connections, { command: process.execPath, argsPrefix: [mockCodex] }),
    },
  });
  t.after(async () => { await service.close(); });

  service.updateHarnessSettings({ defaultPermission: 'auto-edit' });
  const ws = service.registerWorkspace(repoDir, { displayName: 'Landing Repo' });
  const parent = service.createSession({
    workspaceId: ws.id,
    origin: 'personal',
    mode: 'manual',
    prompt: 'Coordinate M1 landing test',
  }).session;

  const dispatched = await service.dispatchTaskFromTool(parent.id, {
    title: 'M1 工位任务',
    brief,
    roleId: 'ernie',
    engine: 'acp:codex',
    permission: 'auto-edit',
    isolatedWorktree: true,
  });

  for (let i = 0; i < 150; i++) {
    const task = service.getDispatchedTask(dispatched.taskId, parent.id);
    if (task && ['done', 'failed', 'cancelled'].includes(task.status) && service.activeRunCount === 0) break;
    await wait(25);
  }
  const doneTask = service.getDispatchedTask(dispatched.taskId, parent.id);
  assert.equal(doneTask?.status, 'done');

  return { root, dataDir, repoDir, git, service, parent, taskId: dispatched.taskId, worktreePath: dispatched.worktreePath! };
}

function approve(plan: DispatchLandPlan) {
  return {expectedHead:plan.targetHeadOid!,expectedBranch:plan.targetBranch!,expectedMerge:plan.mergedTree!,
    approvedFiles:plan.reviews!.map(r=>r.path)};
}
test('M1 (a): dispatch.plan previews clean worktree diff and dispatch.land verifies, fast-forwards main, cleans up, and rejects duplicate land', { timeout: 20_000 }, async t => {
  const ctx = await setupDispatchedWorker(
    t,
    { 'README.md': '# Base\n', 'check.mjs': 'process.exit(0);\n' },
    'WRITE_FILE:feature.txt:hello-m1',
  );
  const headBefore = ctx.git('rev-parse', 'HEAD').trim();

  const rpcMeta = { socketPath: '', httpUrl: null, startedAt: Date.now() };
  const plan = await dispatchRpc(
    ctx.service,
    'dispatch.plan',
    { sessionId: ctx.parent.id, taskId: ctx.taskId },
    rpcMeta,
  ) as DispatchLandPlan;

  assert.equal(plan.mode, 'git-merge-tree');
  assert.equal(plan.canLand, true);
  assert.deepEqual(plan.blockers, []);
  assert.equal(plan.targetBranch, 'main');
  assert.equal(plan.targetHeadOid, headBefore);
  assert.ok(plan.capturedTreeOid);
  assert.equal(plan.candidateTreeOid, plan.capturedTreeOid);
  assert.equal(plan.verifiedTreeOid,null);
  assert.equal(plan.stagingTreeOid,plan.mergedTree);
  assert.equal(plan.staleVerification, false);
  assert.deepEqual(plan.conflictFiles, []);
  assert.deepEqual(plan.changedFiles, ['feature.txt']);

  const landed = await dispatchRpc(
    ctx.service,
    'dispatch.land',
    {
      sessionId: ctx.parent.id,
      taskId: ctx.taskId,
      ...approve(plan), expectedTreeOid: plan.candidateTreeOid,
      verifyCommand: 'node check.mjs && node -e "const fs=require(\'node:fs\'); if(!fs.existsSync(\'feature.txt\')) process.exit(3)"',
      note: 'clean M1 merge',
    },
    rpcMeta,
  ) as DispatchLandResult;

  assert.equal(landed.landed, true);
  assert.equal(ctx.service.storage.dispatchLanded(ctx.parent.id,ctx.taskId)?.verificationExitCode,0);
  assert.equal(landed.mode, 'git-merge-tree');
  assert.ok(landed.mergeCommitOid);
  assert.notEqual(landed.mergeCommitOid, headBefore);
  assert.equal(landed.verificationExitCode, 0);
  assert.equal(landed.worktreeRemoved, true);
  assert.equal(existsSync(ctx.worktreePath), false);
  assert.equal(readFileSync(join(ctx.repoDir, 'feature.txt'), 'utf8'), 'hello-m1\n');
  assert.equal(ctx.git('rev-parse', 'HEAD').trim(), landed.mergeCommitOid);

  const boardRow = ctx.service.listDispatchBoard(ctx.parent.id).find(row => row.taskId === ctx.taskId)!;
  assert.equal(boardRow.landed, true);
  assert.equal(boardRow.accepted, true);
  assert.equal(boardRow.canLand, false);
  assert.equal(boardRow.canAccept, false);
  assert.equal(boardRow.landedCommitOid, landed.mergeCommitOid);
  assert.equal(boardRow.verifiedTreeOid, plan.mergedTree);
  assert.equal(landed.landedCommitOid,landed.mergeCommitOid);

  const detail = ctx.service.getSessionDetail(ctx.parent.id)!;
  assert.ok(detail.events.some(e => e.eventType === 'dispatch_landed' && e.payload.taskId === ctx.taskId));

  // Duplicate land must be rejected by plan and execute.
  const secondPlan = ctx.service.planDispatchLanding(ctx.parent.id, ctx.taskId);
  assert.equal(secondPlan.canLand, false);
  await assert.rejects(ctx.service.executeDispatchLanding(ctx.parent.id, ctx.taskId), /已合入/);
});

test('M1 (b): git merge-tree detects target branch conflict and blocks landing without touching repo or worktree', { timeout: 20_000 }, async t => {
  const ctx = await setupDispatchedWorker(
    t,
    { 'shared.txt': 'line-1\nline-2\n' },
    'WRITE_FILE:shared.txt:worker-version',
  );

  // Advance main branch with a conflicting edit on shared.txt.
  writeFileSync(join(ctx.repoDir, 'shared.txt'), 'main-branch-version\n', 'utf8');
  ctx.git('add', 'shared.txt');
  ctx.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@invalid', 'commit', '-m', 'conflicting main update');
  const headAfterConflictCommit = ctx.git('rev-parse', 'HEAD').trim();

  const plan = ctx.service.planDispatchLanding(ctx.parent.id, ctx.taskId);
  assert.equal(plan.canLand, false);
  assert.ok(plan.conflictFiles.includes('shared.txt'));
  assert.ok(plan.blockers.some(b => b.includes('merge-tree') && b.includes('shared.txt')));

  await assert.rejects(ctx.service.executeDispatchLanding(ctx.parent.id, ctx.taskId), /冲突|shared\.txt/);
  assert.equal(ctx.git('rev-parse', 'HEAD').trim(), headAfterConflictCommit);
  assert.equal(readFileSync(join(ctx.repoDir, 'shared.txt'), 'utf8'), 'main-branch-version\n');
  assert.equal(existsSync(ctx.worktreePath), true);
});

test('M1 (c): dirty target files tolerance vs dirty overlap block', { timeout: 20_000 }, async t => {
  const ctx = await setupDispatchedWorker(
    t,
    { 'README.md': '# Dirty Guard\n', 'feature.txt': 'v0\n' },
    'WRITE_FILE:feature.txt:v1-from-worker',
  );

  // Case 1: overlapping dirty edit in target repo blocks landing.
  writeFileSync(join(ctx.repoDir, 'feature.txt'), 'local-dirty-edit\n', 'utf8');
  const overlapPlan = ctx.service.planDispatchLanding(ctx.parent.id, ctx.taskId);
  assert.equal(overlapPlan.canLand, false);
  assert.ok(overlapPlan.dirtyOverlaps.includes('feature.txt'));
  await assert.rejects(ctx.service.executeDispatchLanding(ctx.parent.id, ctx.taskId), /重叠/);

  // Revert overlapping file, leave an unrelated dirty file in target repo -> should warn and land cleanly.
  ctx.git('checkout', '--', 'feature.txt');
  writeFileSync(join(ctx.repoDir, 'scratch-notes.txt'), 'keep me untouched\n', 'utf8');

  const cleanPlan = ctx.service.planDispatchLanding(ctx.parent.id, ctx.taskId);
  assert.equal(cleanPlan.canLand, true);
  assert.deepEqual(cleanPlan.dirtyOverlaps, []);
  assert.ok(cleanPlan.dirtyTargetFiles.includes('scratch-notes.txt'));
  assert.ok(cleanPlan.warnings.some(w => w.includes('无重叠')));

  const landed = await ctx.service.executeDispatchLanding(ctx.parent.id, ctx.taskId, {
    ...approve(cleanPlan), expectedTreeOid: cleanPlan.candidateTreeOid!,
  });
  assert.equal(landed.landed, true);
  assert.equal(landed.verifiedTreeOid,null);
  assert.equal(readFileSync(join(ctx.repoDir, 'feature.txt'), 'utf8'), 'v1-from-worker\n');
  assert.equal(readFileSync(join(ctx.repoDir, 'scratch-notes.txt'), 'utf8'), 'keep me untouched\n');
});

test('M1 (d): stale verifiedTreeOid and failing verifyCommand both abort safely and preserve main repo and worktree', { timeout: 20_000 }, async t => {
  // Part 1: failing verifyCommand in integration worktree preserves main HEAD & worker worktree.
  const ctx = await setupDispatchedWorker(
    t,
    { 'README.md': '# Verify Fail\n' },
    'WRITE_FILE:feature.txt:good-file',
  );
  const headBefore = ctx.git('rev-parse', 'HEAD').trim();
  const plan = ctx.service.planDispatchLanding(ctx.parent.id, ctx.taskId);
  assert.equal(plan.canLand, true);
  assert.equal(plan.staleVerification, false);

  const failedLand = await ctx.service.executeDispatchLanding(ctx.parent.id, ctx.taskId, {
    ...approve(plan), expectedTreeOid: plan.candidateTreeOid!,
    verifyCommand: 'echo "verify failed deliberately" >&2 && exit 4',
  });
  assert.equal(failedLand.landed, false);
  assert.equal(failedLand.verificationExitCode, 4);
  assert.equal(failedLand.verifiedTreeOid,null);
  assert.equal(failedLand.stagingTreeOid,plan.mergedTree);
  await assert.rejects(ctx.service.executeDispatchLanding(ctx.parent.id,ctx.taskId,{
    ...approve(plan),expectedTreeOid:plan.candidateTreeOid!,
    verifyCommand:'node -e "require(\'fs\').writeFileSync(\'feature.txt\',\'altered\')"',
  }),/改变了整合树/);
  assert.ok(failedLand.verificationOutput?.includes('verify failed deliberately'));
  assert.equal(failedLand.worktreeRemoved, false);
  assert.equal(ctx.git('rev-parse', 'HEAD').trim(), headBefore);
  assert.equal(existsSync(join(ctx.repoDir, 'feature.txt')), false);
  assert.equal(existsSync(ctx.worktreePath), true);

  // Part 2: post-completion mutation in worktree makes verifiedTreeOid stale and blocks landing.
  writeFileSync(join(ctx.worktreePath, 'tampered.txt'), 'edited after worker finished\n', 'utf8');
  const stalePlan = ctx.service.planDispatchLanding(ctx.parent.id, ctx.taskId);
  assert.equal(stalePlan.staleVerification, true);
  assert.equal(stalePlan.canLand, false);
  assert.notEqual(stalePlan.candidateTreeOid, stalePlan.capturedTreeOid);
  assert.ok(stalePlan.blockers.some(b => b.includes('发生变化')));

  await assert.rejects(
    ctx.service.executeDispatchLanding(ctx.parent.id, ctx.taskId, { expectedTreeOid: plan.candidateTreeOid! }),
    /快照已变化/,
  );
  await assert.rejects(
    ctx.service.executeDispatchLanding(ctx.parent.id, ctx.taskId),
    /发生变化/,
  );
  assert.equal(existsSync(ctx.worktreePath), true);
  assert.equal(ctx.git('rev-parse', 'HEAD').trim(), headBefore);
});

test('landing requires complete review and rejects same-HEAD branch switch',async t=>{
 const ctx=await setupDispatchedWorker(t,{'README.md':'test'},'WRITE_FILE:feature.txt:feature');
 const p=ctx.service.planDispatchLanding(ctx.parent.id,ctx.taskId);
 const opts={...approve(p),expectedTreeOid:p.candidateTreeOid!};
 await assert.rejects(ctx.service.executeDispatchLanding(ctx.parent.id,ctx.taskId,{...opts,approvedFiles:[]}),/逐文件/);
 ctx.git('switch','-c','another');
 await assert.rejects(ctx.service.executeDispatchLanding(ctx.parent.id,ctx.taskId,opts),/重新预演/);
 assert.equal(existsSync(join(ctx.repoDir,'feature.txt')),false);
});

test('meeting approval stages worker writes only in Git isolation, then lands the reviewed file', {timeout:20000},async t=>{
  const {root,cleanup}=tempRoot();
  t.after(cleanup);
  const repo=join(root,'project');
  const git=initGitRepo(repo,{'README.md':'initial\n'});
  const {providerFixture,testModels}=await import('./provider-fixture.ts');
  const gateway=await providerFixture('openai',[{text:'讨论'},{text:'ACTION|codex|创建 feature.txt|文件内容为 implemented in worktree'}]);
  t.after(()=>gateway.close());
  const mock=join(root,'codex.mjs');
  writeFakeCodexScript(mock);
  const s=new AiRoomService({dataDir:join(root,'data'),useKeychain:false,runnerFactories:{
    'acp:codex':connections=>new CodexRunner(connections,{command:process.execPath,argsPrefix:[mock]})
  }});
  t.after(()=>s.close());
  const ws=s.registerWorkspace(repo);
  s.configureRole('codex',{engine:'acp:codex'});
  s.configureProvider({provider:'openai',baseUrl:gateway.baseUrl,modelId:testModels.openai,apiKey:'synthetic-r01-key',defaultEngine:'builtin-vercel'});
  async function idle(){
    for(let i=0;i<300;i++){await wait(25);if(!s.activeRunCount)return}
    assert.fail('timeout');
  }
  s.startRoom('meeting','会议期间勿使用工具','opus',['gemini']);await idle();
  s.summarizeRound('opus','meeting');await idle();
  const state=s.getRoomState('meeting');
  const rpcMeta={socketPath:'',httpUrl:null,startedAt:Date.now()};
  const {sessionId}=await dispatchRpc(s,'room.plan',{briefId:state.brief!.id,items:state.planItems,workspaceId:ws.id,isolatedWorktree:true},rpcMeta) as {sessionId:string};
  await idle();
  const task=s.listDispatchBoard(sessionId)[0]!;
  assert.ok(task.worktreePath);
  assert.equal(task.engine,'acp:codex');
  assert.doesNotMatch(s.getSessionDetail(task.taskId)!.session.prompt,/会议期间勿使用工具/);
  assert.equal(readFileSync(join(task.worktreePath,'feature.txt'),'utf8'),'implemented in worktree\n');
  assert.equal(existsSync(join(repo,'feature.txt')),false);
  const plan=s.planDispatchLanding(sessionId,task.taskId);
  assert.ok(plan.canLand);
  const params={sessionId,taskId:task.taskId,...approve(plan),expectedTreeOid:plan.candidateTreeOid};
  await assert.rejects(dispatchRpc(s,'dispatch.land',{...params,approvedFiles:[]},rpcMeta));
  assert.equal(existsSync(join(repo,'feature.txt')),false);
  await dispatchRpc(s,'dispatch.land',params,rpcMeta);
  assert.equal(s.getRoomState('meeting').planItems[0].state,'已合入');
  assert.equal(s.getSessionDetail(sessionId)!.session.status,'done');
  assert.equal(git('status','--short'),'');
});
