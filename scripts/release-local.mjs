#!/usr/bin/env node
/**
 * pnpm release:local
 *
 * One-shot local release for macOS:
 *   checks → package to a temp dir → quit running app → backup installed app
 *   → install new build → codesign verify → launch
 *
 * Every step aborts with a clear message on failure. If the new build fails to
 * install or verify after the old one was moved away, the old build is restored.
 *
 * Usage:
 *   pnpm release:local [--skip-checks] [--no-launch]
 */
import { spawnSync } from 'node:child_process';
import fs, { existsSync, mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const APP_NAME = 'AI ROOM.app';
const INSTALL_DIR = '/Applications';
const INSTALLED = path.join(INSTALL_DIR, APP_NAME);
const MAIN_EXE = path.join(INSTALLED, 'Contents/MacOS/AI ROOM');
const PACKAGED_DAEMON = path.join(INSTALLED, 'Contents/Resources/app/apps/cli');

const flags = new Set(process.argv.slice(2));
if (flags.has('--help') || flags.has('-h')) {
  console.log('usage: pnpm release:local [--skip-checks] [--no-launch]');
  console.log('  --skip-checks  skip pnpm check / check:repo / test');
  console.log('  --no-launch    install and verify only, do not open the app');
  process.exit(0);
}
const skipChecks = flags.has('--skip-checks');
const noLaunch = flags.has('--no-launch');

const env = { ...process.env, PATH: `${path.dirname(process.execPath)}:${process.env.PATH ?? ''}` };
// An inherited ELECTRON_RUN_AS_NODE would make `open` start the app as plain
// Node, so Electron's main script dies at import time with no window at all.
delete env.ELECTRON_RUN_AS_NODE;
const state = { tempDir: null, backupMoved: false, installed: false };

function step(title) {
  console.log(`\n▶ ${title}`);
}

function die(title, detail) {
  console.error(`\n✖ [${title}] ${detail}`);
  rollback();
  process.exit(1);
}

function rollback() {
  if (state.installed) return;
  if (!state.backupMoved || !existsSync(path.join(state.tempDir ?? '', 'previous-installed.app'))) return;
  const backup = path.join(state.tempDir, 'previous-installed.app');
  console.error(`  ↺ 回滚：把旧版移回 ${INSTALLED}`);
  const res = spawnSync('mv', [backup, INSTALLED], { stdio: 'inherit' });
  if (res.status !== 0) {
    console.error(`  ! 回滚失败，旧版仍保存在：${backup}`);
  } else {
    state.backupMoved = false;
    console.error('  ↺ 已恢复旧版。');
  }
}

/** Run a command; abort the release with a clear message on non-zero exit. */
function must(title, cmd, cmdArgs, options = {}) {
  console.log(`  $ ${cmd} ${cmdArgs.map((a) => (a.includes(' ') ? JSON.stringify(a) : a)).join(' ')}`);
  const res = spawnSync(cmd, cmdArgs, { cwd: ROOT, stdio: 'inherit', env, ...options });
  if (res.error) die(title, `无法执行 ${cmd}：${res.error.message}`);
  if (res.status !== 0) die(title, `${cmd} 退出码 ${res.status}`);
  return res;
}

/** Run a command and capture stdout without aborting. */
function capture(cmd, cmdArgs) {
  const res = spawnSync(cmd, cmdArgs, { cwd: ROOT, encoding: 'utf8', env });
  if (res.error) return { ok: false, stdout: '', stderr: res.error.message };
  return { ok: res.status === 0, stdout: (res.stdout ?? '').trim(), stderr: (res.stderr ?? '').trim() };
}

/** pnpm version pinned by package.json `packageManager`. */
function pinnedPnpmVersion() {
  try {
    const match = /pnpm@([0-9][^+"']*)/.exec(JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).packageManager ?? '');
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

/** Find pnpm's own entry script inside corepack's download cache. */
function corepackPnpmEntry(version) {
  const roots = [
    path.join(os.homedir(), '.cache/node/corepack/v1/pnpm'),
    path.join(os.homedir(), 'Library/Caches/node/corepack/v1/pnpm'),
  ];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    const versions = version ? [version] : fs.readdirSync(root).sort().reverse();
    for (const candidate of versions) {
      const entry = path.join(root, candidate, 'bin/pnpm.cjs');
      if (existsSync(entry)) return { entry, version: candidate };
    }
  }
  return null;
}

/**
 * Resolve a real `pnpm` executable. turbo needs an actual binary on PATH, so a
 * corepack-only setup gets a small shim instead of `corepack pnpm`.
 */
function resolvePnpm() {
  if (process.env.AIROOM_PNPM) return { cmd: process.env.AIROOM_PNPM, args: [], note: 'AIROOM_PNPM' };
  if (capture('pnpm', ['-v']).ok) return { cmd: 'pnpm', args: [], note: 'PATH' };

  const version = pinnedPnpmVersion();
  const cached = corepackPnpmEntry(version);
  if (!cached) return null;

  const shimDir = fs.mkdtempSync(path.join(os.tmpdir(), 'airoom-pnpm-'));
  const shim = path.join(shimDir, 'pnpm');
  fs.writeFileSync(shim, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(cached.entry)} "$@"\n`);
  fs.chmodSync(shim, 0o755);
  process.on('exit', () => {
    try {
      fs.rmSync(shimDir, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  });
  env.PATH = `${shimDir}:${env.PATH}`;
  return { cmd: shim, args: [], note: `corepack cache ${cached.version}${version && version !== cached.version ? ` (package.json 要求 ${version})` : ''}` };
}

function findPids(pattern) {
  const res = spawnSync('pgrep', ['-f', pattern], { encoding: 'utf8', env });
  if (res.status !== 0) return [];
  return res.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map(Number)
    .filter((pid) => pid !== process.pid && pid !== process.ppid);
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// ---------------------------------------------------------------------------

console.log('AI ROOM 本地发布：检查 → 打包 → 退出 → 备份 → 安装 → 验签 → 启动');

step('0. 环境检查');
if (os.platform() !== 'darwin') die('0. 环境检查', '仅支持 macOS');
const major = Number(process.versions.node.split('.')[0]);
if (Number.isNaN(major) || major < 24) die('0. 环境检查', `需要 Node >= 24，当前 ${process.version}`);
for (const [label, cmdtarget] of [
  ['python3', 'python3'],
  ['codesign', 'codesign'],
  ['ditto', 'ditto'],
  ['open', 'open'],
]) {
  const probe = spawnSync(cmdtarget, cmdtarget === 'python3' ? ['-V'] : ['-h'], { encoding: 'utf8', env });
  if (probe.error) die('0. 环境检查', `缺少命令 ${label}`);
}
if (!existsSync(path.join(ROOT, 'scripts/package-mac.py'))) die('0. 环境检查', '找不到 scripts/package-mac.py');
const pnpm = resolvePnpm();
if (!pnpm) die('0. 环境检查', '找不到 pnpm（可设置 AIROOM_PNPM 指向 pnpm 可执行文件）');
console.log(`  node ${process.version} · pnpm via ${pnpm.note}`);
console.log(`  目标：${INSTALLED}`);

step('1. 释放检查（check / check:repo / test）');
if (skipChecks) {
  console.log('  跳过（--skip-checks）');
} else {
  for (const script of ['check', 'check:repo', 'test']) {
    must(`1. 释放检查 · ${script}`, pnpm.cmd, [...pnpm.args, script]);
  }
}

step('2. 打包到临时目录');
state.tempDir = mkdtempSync(path.join(os.tmpdir(), 'airoom-pkg.'));
const staged = path.join(state.tempDir, APP_NAME);
if (existsSync(staged)) die('2. 打包', `目标已存在，必须是不存在的新路径：${staged}`);
console.log(`  ${state.tempDir}`);
must('2. 打包', 'python3', ['scripts/package-mac.py', staged]);
if (!existsSync(staged)) die('2. 打包', `打包结束但未生成 ${staged}`);

step('3. 退出正在运行的 AI ROOM');
const mainPids = findPids(MAIN_EXE);
const daemonPids = findPids(PACKAGED_DAEMON);
const targets = [...new Set([...mainPids, ...daemonPids])];
if (targets.length === 0) {
  console.log('  未发现运行中的实例，跳过');
} else {
  console.log(`  主进程 ${mainPids.length ? mainPids.join(', ') : '无'} · 包内守护进程 ${daemonPids.length ? daemonPids.join(', ') : '无'}`);
  for (const pid of targets) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch (error) {
      if (error.code !== 'ESRCH') die('3. 退出', `SIGTERM ${pid} 失败：${error.message}`);
    }
  }
  const deadline = Date.now() + 10_000;
  let alive = targets.filter(isAlive);
  while (alive.length > 0 && Date.now() < deadline) {
    sleep(200);
    alive = targets.filter(isAlive);
  }
  if (alive.length > 0) {
    console.log(`  ! ${alive.join(', ')} 10 秒内未退出，发送 SIGKILL`);
    for (const pid of alive) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        /* already gone */
      }
    }
    sleep(500);
  }
  console.log('  已退出');
}

step('4. 备份已安装版本');
if (existsSync(INSTALLED)) {
  const backup = path.join(state.tempDir, 'previous-installed.app');
  must('4. 备份', 'mv', [INSTALLED, backup]);
  state.backupMoved = true;
  console.log(`  旧版备份：${backup}`);
} else {
  console.log('  未安装过，做全新安装');
}

step('5. 安装新版本');
must('5. 安装', 'ditto', [staged, INSTALLED]);
state.installed = true;

step('6. 验签');
must('6. 验签', 'codesign', ['--verify', '--deep', '--strict', INSTALLED]);
const info = capture('/usr/libexec/PlistBuddy', [
  '-c',
  'Print :CFBundleShortVersionString',
  path.join(INSTALLED, 'Contents/Info.plist'),
]);
console.log(`  codesign ok · version ${info.ok ? info.stdout : '未知'}`);

step('7. 启动');
if (noLaunch) {
  console.log('  跳过（--no-launch）');
} else {
  must('7. 启动', 'open', [INSTALLED]);
  const deadline = Date.now() + 20_000;
  let running = findPids(MAIN_EXE);
  while (running.length === 0 && Date.now() < deadline) {
    sleep(300);
    running = findPids(MAIN_EXE);
  }
  if (running.length === 0) {
    console.log('  ! 20 秒内未观察到主进程，请手动打开确认');
  } else {
    console.log(`  已启动，主进程 ${running.join(', ')}`);
  }
}

console.log(`\n✔ 发布完成：${INSTALLED}`);
console.log(`  旧版备份：${state.backupMoved ? path.join(state.tempDir, 'previous-installed.app') : '无（全新安装）'}`);
console.log(`  临时目录：${state.tempDir}`);
console.log('  回滚：把上面“旧版备份”移回 /Applications/AI ROOM.app 即可');
