import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import path from 'node:path';
import type { EngineKind, LocalCliDetection } from '@ai-room/contracts';
import { buildScrubbedChildEnv } from './acp-runner.ts';

export interface DetectLocalClisOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly homeDir?: string;
  readonly extraPaths?: readonly string[];
  readonly appBundleRoots?: readonly string[];
  readonly skipVersionProbe?: boolean;
}

const DEFAULT_EXTRA_PATH_SEGMENTS = [
  '.local/bin',
  '.npm-global/bin',
  '.cargo/bin',
  '.bun/bin',
  '.volta/bin',
  'Library/pnpm',
  '.pnpm-global/bin',
  '.claude/local',
];

const SYSTEM_EXTRA_PATHS = process.platform === 'win32'
  ? []
  : ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];

/** Build a deterministic executable search list that also works inside Electron GUI apps (minimal launchd PATH). */
export function buildCliSearchDirs(env: NodeJS.ProcessEnv = process.env, homeDir = homedir(), extraPaths: readonly string[] = []): string[] {
  const rawPath = env.PATH ?? env.Path ?? '';
  const dirs = [
    ...extraPaths,
    ...rawPath.split(path.delimiter).filter(Boolean),
    ...DEFAULT_EXTRA_PATH_SEGMENTS.map(seg => path.join(homeDir, seg)),
    ...SYSTEM_EXTRA_PATHS,
  ];
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const dir of dirs) {
    const resolved = path.resolve(dir);
    if (!seen.has(resolved)) {
      seen.add(resolved);
      unique.push(resolved);
    }
  }
  return unique;
}

function isExecutableFile(filePath: string): boolean {
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile()) return false;
    if (process.platform === 'win32') return true;
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveExecutableInDirs(binaryName: string, dirs: readonly string[]): string | null {
  const candidates = process.platform === 'win32'
    ? [binaryName, `${binaryName}.cmd`, `${binaryName}.exe`, `${binaryName}.bat`]
    : [binaryName];
  for (const dir of dirs) {
    for (const candidate of candidates) {
      const full = path.join(dir, candidate);
      if (isExecutableFile(full)) return full;
    }
  }
  return null;
}

function probeVersion(binaryPath: string, env: NodeJS.ProcessEnv): string | null {
  try {
    const out = execFileSync(binaryPath, ['--version'], {
      encoding: 'utf8',
      timeout: 2500,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: buildScrubbedChildEnv(undefined, undefined, env),
    });
    const first = String(out || '').trim().split(/\r?\n/)[0]?.trim();
    return first ? first.slice(0, 80) : null;
  } catch {
    return null;
  }
}

function hasAnyPath(paths: readonly string[]): boolean {
  return paths.some(p => {
    try {
      return fs.existsSync(p);
    } catch {
      return false;
    }
  });
}

function resolveBundledClaudeAcp(): string | null {
  try {
    const require = createRequire(import.meta.url);
    return require.resolve('@zed-industries/claude-code-acp/dist/index.js');
  } catch {
    return null;
  }
}

const APP_BUNDLE_BINARIES: Record<'codex' | 'claude' | 'gemini' | 'opencode' | 'agy' | 'dsh', readonly string[]> = {
  codex: [
    'ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex',
    'ChatGPT.app/Contents/Resources/codex-cli/bin/codex',
    'Codex.app/Contents/Resources/codex',
    'Codex.app/Contents/Resources/bin/codex',
  ],
  claude: [],
  gemini: [],
  opencode: [], agy: [], dsh: [],
};

function defaultAppBundleRoots(homeDir: string): string[] {
  if (process.platform !== 'darwin') return [];
  return ['/Applications', path.join(homeDir, 'Applications')];
}

/** Desktop apps (e.g. ChatGPT.app) ship CLIs inside their bundle, which GUI-launched daemons never see on PATH. */
export function resolveAppBundleBinary(
  id: 'codex' | 'claude' | 'gemini' | 'opencode' | 'agy' | 'dsh',
  roots: readonly string[],
): string | null {
  for (const root of roots) {
    for (const rel of APP_BUNDLE_BINARIES[id]) {
      const full = path.join(root, rel);
      if (isExecutableFile(full)) return full;
    }
  }
  return null;
}

/** Resolve the best available executable for a given external CLI engine. */
export function resolveCliBinary(
  id: 'codex' | 'claude' | 'gemini' | 'opencode' | 'agy' | 'dsh',
  options: DetectLocalClisOptions = {},
): { source: LocalCliDetection['source']; binaryPath: string | null } {
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? homedir();
  const envKeys: Record<typeof id, readonly string[]> = {
    codex: ['AI_ROOM_ACP_CODEX_BIN', 'AI_ROOM_CODEX_BIN'],
    claude: ['AI_ROOM_ACP_CLAUDE_BIN', 'AI_ROOM_CLAUDE_BIN'],
    gemini: ['AI_ROOM_ACP_GEMINI_BIN', 'AI_ROOM_GEMINI_BIN'],
    agy: ['AI_ROOM_AGY_BIN'], dsh: ['AI_ROOM_DSH_BIN'],
    opencode: ['AI_ROOM_ACP_OPENCODE_BIN', 'AI_ROOM_OPENCODE_BIN'],
  };
  for (const key of envKeys[id]) {
    const val = env[key]?.trim();
    if (val && isExecutableFile(val)) return { source: 'env', binaryPath: val };
  }
  const dirs = buildCliSearchDirs(env, homeDir, options.extraPaths);
  const found = resolveExecutableInDirs(id, dirs);
  if (found) return { source: 'path', binaryPath: found };
  const fromApp = resolveAppBundleBinary(id, options.appBundleRoots ?? defaultAppBundleRoots(homeDir));
  if (fromApp) return { source: 'app-bundle', binaryPath: fromApp };
  if (id === 'claude') {
    const bundled = resolveBundledClaudeAcp();
    if (bundled) return { source: 'bundled', binaryPath: bundled };
  }
  return { source: 'missing', binaryPath: null };
}

interface CliSpec {
  readonly id: 'codex' | 'claude' | 'gemini' | 'opencode' | 'agy' | 'dsh';
  readonly engine: EngineKind | null;
  readonly label: string;
  readonly binaryName: string;
  readonly sandboxSupport: 'native-os' | 'acp-permission-gate' | 'none';
  readonly authPaths: (home: string, env: NodeJS.ProcessEnv) => string[];
  readonly authHint: string;
  readonly note?: string;
}

const CLI_SPECS: readonly CliSpec[] = [
  ...(['agy', 'dsh'] as const).map((id): CliSpec => ({
    id, engine: null, label: id === 'agy' ? 'Antigravity (Agy)' : 'DSH', binaryName: id,
    sandboxSupport: 'none', authPaths: () => [], authHint: '仅检测命令行程序，尚未接入执行引擎',
  })),
  {
    id: 'codex',
    engine: 'acp:codex',
    label: 'Codex CLI',
    binaryName: 'codex',
    sandboxSupport: 'native-os',
    authPaths: (home, env) => {
      const codexHome = env.CODEX_HOME?.trim() || path.join(home, '.codex');
      return [path.join(codexHome, 'auth.json'), path.join(codexHome, 'config.toml')];
    },
    authHint: '检测到本机 ~/.codex 配置或可通过 OpenAI / Magpie 网关运行',
  },
  {
    id: 'claude',
    engine: 'acp:claude',
    label: 'Claude Code',
    binaryName: 'claude',
    sandboxSupport: 'acp-permission-gate',
    authPaths: home => [path.join(home, '.claude.json'), path.join(home, '.claude')],
    authHint: '支持本机 Claude 登录或 Anthropic / Magpie 网关',
  },
  {
    id: 'gemini',
    engine: 'acp:gemini',
    label: 'Gemini CLI',
    binaryName: 'gemini',
    sandboxSupport: 'acp-permission-gate',
    authPaths: home => [path.join(home, '.gemini', 'oauth_creds.json'), path.join(home, '.gemini', 'settings.json')],
    authHint: '支持本机 ~/.gemini 登录态',
    note: '个人 Google 账号登录已停用，需 API Key 或企业账号；它不是 Antigravity (Agy)',
  },
  {
    id: 'opencode',
    engine: 'acp:opencode',
    label: 'OpenCode',
    binaryName: 'opencode',
    sandboxSupport: 'acp-permission-gate',
    authPaths: home => [path.join(home, '.config', 'opencode'), path.join(home, '.local', 'share', 'opencode')],
    authHint: '支持本机 OpenCode 配置或多模型网关',
  },
];

/** Probe installed local external CLIs without touching or exposing user secret tokens. */
export function detectLocalClis(
  options: DetectLocalClisOptions = {},
  registeredEngines: ReadonlySet<string> = new Set(['acp:claude', 'acp:codex']),
): LocalCliDetection[] {
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? homedir();
  return CLI_SPECS.map(spec => {
    const resolved = resolveCliBinary(spec.id, options);
    const installed = resolved.source !== 'missing';
    const version = installed && !options.skipVersionProbe && resolved.source !== 'bundled' && resolved.binaryPath
      ? probeVersion(resolved.binaryPath, env)
      : resolved.source === 'bundled'
        ? 'bundled claude-code-acp'
        : null;
    const hasLocalAuth = hasAnyPath(spec.authPaths(homeDir, env));
    const runnable = installed && !!spec.engine && registeredEngines.has(spec.engine);
    return {
      id: spec.id,
      engine: spec.engine,
      label: spec.label,
      binaryName: spec.binaryName,
      installed,
      source: resolved.source,
      binaryPath: resolved.binaryPath,
      version,
      hasLocalAuth,
      authHint: !spec.engine || hasLocalAuth ? spec.authHint : `未检测到本机登录态，可配置兼容网关或先运行 ${spec.binaryName} 登录`,
      runnable,
      sandboxSupport: spec.sandboxSupport,
      ...(spec.note ? { note: spec.note } : {}),
    };
  });
}
