#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ChangeSetRecord, DaemonStatus, SessionDetailSnapshot, SessionRecord, WorkspaceRecord } from '@ai-room/contracts';
import { defaultDataDir, ipcEndpointFor, LocalIpcClient, startDaemon } from '@ai-room/runtime';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');
const defaultStudioDir = path.join(repoRoot, 'apps/studio');
const defaultAssetsDir = path.resolve(repoRoot, '../AI ROOM 网页原型/assets');
const defaultFixtureDir = path.join(repoRoot, 'fixtures/conveyor-catalog');

function parseFlags(argv: string[]): { positional: string[]; flags: Record<string, string | boolean> } {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function getDataDir(flags: Record<string, string | boolean>): string {
  return typeof flags['data-dir'] === 'string' ? path.resolve(flags['data-dir']) : defaultDataDir();
}

function printHelp(): void {
  console.log(`AI ROOM CLI (V0.5 Local Harness)

Usage:
  node apps/cli/src/index.ts <command> [options]

Commands:
  daemon start [--port 4318] [--no-http] [--data-dir <dir>]
  daemon status [--data-dir <dir>]
  daemon stop [--data-dir <dir>]

  workspace add <dir> [--name <label>]
  workspace list
  workspace files <workspaceId>

  run --prompt "<text>" [--workspace <id>] [--mode solo|auto|manual] [--role <id>] [--engine pi|vercel|readonly|acp:claude|builtin-demo] [--provider demo|openai|anthropic] [--model <id>]
  status [sessionId]
  result <sessionId>
  approve-plan <sessionId> [--budget 2]
  cancel <sessionId>

  changes [sessionId]
  approve <changeId>
  reject <changeId>
  rebase <changeId>
`);
}

async function main(): Promise<void> {
  const { positional, flags } = parseFlags(process.argv.slice(2));
  const [cmd, sub, arg3] = positional;
  const dataDir = getDataDir(flags);
  const socketPath = ipcEndpointFor(dataDir);
  const client = new LocalIpcClient(socketPath);

  if (!cmd || cmd === 'help' || flags.help) {
    printHelp();
    return;
  }

  if (cmd === 'daemon') {
    if (sub === 'start') {
      process.env.AI_ROOM_DAEMON_STANDALONE = '1';
      const port = typeof flags.port === 'string' ? Number(flags.port) : 4318;
      const enableHttp = !flags['no-http'];
      const daemon = await startDaemon({
        dataDir,
        httpPort: port,
        enableHttp,
        studioDir: fs.existsSync(defaultStudioDir) ? defaultStudioDir : undefined,
        assetsDir: fs.existsSync(defaultAssetsDir) ? defaultAssetsDir : undefined,
        useKeychain: Boolean(flags.keychain),
      });
      // Auto-register conveyor-catalog fixture if workspace list is empty
      if (flags.sample && daemon.service.listWorkspaces().length === 0 && fs.existsSync(defaultFixtureDir)) {
        daemon.service.registerWorkspace(defaultFixtureDir, {
          displayName: '重载输送机目录（真实样例）',
          isSample: true,
        });
      }
      console.log(
        JSON.stringify(
          {
            event: 'daemon_started',
            pid: process.pid,
            socketPath: daemon.socketPath,
            httpUrl: daemon.httpUrl,
            dataDir,
            recoveredRuns: daemon.service.recoveredCount,
          },
          null,
          2,
        ),
      );
      const shutdown = () => {
        void daemon.close().then(() => process.exit(0));
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
      return;
    }
    if (sub === 'status') {
      const status = await client.call<DaemonStatus>('daemon.status');
      console.log(JSON.stringify(status, null, 2));
      return;
    }
    if (sub === 'stop') {
      const res = await client.call('daemon.shutdown');
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    throw new Error(`Unknown daemon subcommand: ${sub ?? '(none)'}`);
  }

  if (cmd === 'workspace') {
    if (sub === 'add') {
      if (!arg3) throw new Error('workspace add requires a directory path');
      const ws = await client.call<WorkspaceRecord>('workspace.register', {
        path: path.resolve(arg3),
        displayName: typeof flags.name === 'string' ? flags.name : undefined,
      });
      console.log(JSON.stringify(ws, null, 2));
      return;
    }
    if (sub === 'list') {
      const list = await client.call<WorkspaceRecord[]>('workspace.list');
      console.log(JSON.stringify(list, null, 2));
      return;
    }
    if (sub === 'files') {
      if (!arg3) throw new Error('workspace files requires a workspaceId');
      const files = await client.call('workspace.files', { workspaceId: arg3 });
      console.log(JSON.stringify(files, null, 2));
      return;
    }
    throw new Error(`Unknown workspace subcommand: ${sub ?? '(none)'}`);
  }

  if (cmd === 'run') {
    const prompt = typeof flags.prompt === 'string' ? flags.prompt : sub;
    if (!prompt) throw new Error('run requires --prompt "<text>"');
    const detail = await client.call<SessionDetailSnapshot>('session.create', {
      prompt,
      workspaceId: typeof flags.workspace === 'string' ? flags.workspace : null,
      mode: typeof flags.mode === 'string' ? flags.mode : 'solo',
      leadRoleId: typeof flags.role === 'string' ? flags.role : undefined,
      engine: typeof flags.engine === 'string' ? flags.engine : undefined,
      provider: typeof flags.provider === 'string' ? flags.provider : undefined,
      modelId: typeof flags.model === 'string' ? flags.model : undefined,
      source: 'cli',
      origin: 'cli',
      idempotencyKey: typeof flags['idempotency-key'] === 'string' ? flags['idempotency-key'] : undefined,
    });
    console.log(JSON.stringify(detail.session, null, 2));
    return;
  }

  if (cmd === 'status') {
    if (sub) {
      const detail = await client.call<SessionDetailSnapshot | null>('session.get', { sessionId: sub });
      if (!detail) throw new Error(`Session not found: ${sub}`);
      console.log(JSON.stringify(detail, null, 2));
    } else {
      const sessions = await client.call<SessionRecord[]>('session.list');
      console.log(
        JSON.stringify(
          sessions.map(t => ({
            id: t.id,
            title: t.title,
            status: t.status,
            mode: t.mode,
            source: t.source,
            engine: t.engine,
            workspaceId: t.workspaceId,
            updatedAt: t.updatedAt,
          })),
          null,
          2,
        ),
      );
    }
    return;
  }

  if (cmd === 'result') {
    if (!sub) throw new Error('result requires <sessionId>');
    const detail = await client.call<SessionDetailSnapshot | null>('session.get', { sessionId: sub });
    if (!detail) throw new Error(`Session not found: ${sub}`);
    console.log(`# ${detail.session.title} [${detail.session.status}]`);
    console.log(`Engine: ${detail.session.engine} | Provider: ${detail.session.provider}/${detail.session.modelId}\n`);
    console.log(detail.session.outputText || '(尚无输出)');
    if (detail.changesets.length) {
      console.log('\n--- ChangeSets ---');
      for (const chg of detail.changesets) {
        console.log(`${chg.id}  [${chg.status}]  ${chg.relativePath}  base:${chg.baseHash.slice(0, 10)}`);
      }
    }
    return;
  }

  if (cmd === 'approve-plan') {
    if (!sub) throw new Error('approve-plan requires <sessionId>');
    const budgetCalls = typeof flags.budget === 'string' ? Number(flags.budget) : 2;
    const detail = await client.call<SessionDetailSnapshot>('session.approvePlan', { sessionId: sub, budgetCalls });
    console.log(JSON.stringify(detail.session, null, 2));
    return;
  }

  if (cmd === 'cancel') {
    if (!sub) throw new Error('cancel requires <sessionId>');
    const detail = await client.call<SessionDetailSnapshot>('session.cancel', { sessionId: sub });
    console.log(JSON.stringify(detail.session, null, 2));
    return;
  }

  if (cmd === 'changes') {
    const list = await client.call<ChangeSetRecord[]>('changeset.list', sub ? { sessionId: sub } : {});
    console.log(JSON.stringify(list, null, 2));
    return;
  }

  if (cmd === 'approve') {
    if (!sub) throw new Error('approve requires <changeId>');
    const updated = await client.call<ChangeSetRecord>('changeset.approve', { changeId: sub });
    console.log(JSON.stringify(updated, null, 2));
    return;
  }

  if (cmd === 'reject') {
    if (!sub) throw new Error('reject requires <changeId>');
    const updated = await client.call<ChangeSetRecord>('changeset.reject', { changeId: sub });
    console.log(JSON.stringify(updated, null, 2));
    return;
  }

  if (cmd === 'rebase') {
    if (!sub) throw new Error('rebase requires <changeId>');
    const updated = await client.call<ChangeSetRecord>('changeset.rebase', { changeId: sub });
    console.log(JSON.stringify(updated, null, 2));
    return;
  }

  throw new Error(`Unknown command: ${cmd}`);
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
