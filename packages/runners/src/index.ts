import { fileURLToPath } from 'node:url';
export { PiRunner } from './pi-runner.ts';
export { AcpRunner, BASE_CHILD_ENV_ALLOWLIST, buildScrubbedChildEnv } from './acp-runner.ts';
export { CodexRunner } from './codex-runner.ts';
export { detectLocalClis, resolveCliBinary, buildCliSearchDirs } from './cli-detect.ts';
export type { CodexRunnerOptions } from './codex-runner.ts';
export type { DetectLocalClisOptions } from './cli-detect.ts';
export type { AcpMcpServerConfig, AcpRunnerOptions } from './acp-runner.ts';
export type { PiMcpServerConfig, PiRunnerOptions } from './pi-runner.ts';
export { VercelAIRunner } from './vercel.ts';
export { DemoRunner } from './demo.ts';
export type { RunnerConnections } from './config.ts';
export { adaptLegacyRunner } from './session-adapter.ts';

/** Absolute file path to the bundled stdio MCP progress/completion bridge script. */
export function resolveMcpBridgeEntry(): string {
  return fileURLToPath(new URL('./mcp-bridge.mjs', import.meta.url));
}
