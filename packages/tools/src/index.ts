import { setTimeout as wait } from 'node:timers/promises';
import type { RegisteredTool } from '@ai-room/broker';

export { createWorkspaceTools, WORKSPACE_TOOL_NAMES } from './workspace-tools.ts';
export { createHarnessTools, DispatchRefusal, HARNESS_TOOL_NAMES, HARNESS_TOOL_LIST } from './harness-tools.ts';
export {
  WEB_TOOL_NAMES,
  createWebTools,
  isBlockedNetworkHost,
  domainMatchesPattern,
  validateNetworkUrl,
  htmlToReadableText,
  parseBingRss,
  parseDuckDuckGoHtml,
} from './web-tools.ts';
export {
  SKILL_MEMORY_TOOL_NAMES,
  discoverSkills,
  readSkillContent,
  createSkillAndMemoryTools,
} from './skills-loader.ts';
export type { HarnessToolContext } from './harness-tools.ts';
export type { WorkspaceToolContext, CommandApprovalRequest, CommandApprovalOutcome } from './workspace-tools.ts';
export type { WebToolContext, WebSearchResultItem } from './web-tools.ts';
export type { DiscoverSkillsOptions } from './skills-loader.ts';

export const fixtureToolName = 'read_sample';
export const sampleDocuments = Object.freeze({
  'timber-chain': '双排链木材输送机。载荷待确认。',
  'steel-chain': '三排链钢材输送机。节距待确认。',
  'heavy-roller': '重载滚筒输送机。滚筒直径待确认。',
});

/** This R01 tool only reads synthetic data from memory. */
export function fixtureTool(options: { delayMs?: number; onRead?: (resource: string) => void } = {}): RegisteredTool {
  return {
    name: fixtureToolName,
    description: 'Read a synthetic conveyor note by resource ID.',
    inputSchema: {
      type: 'object',
      properties: { resource: { type: 'string' } },
      required: ['resource'],
      additionalProperties: false,
    },
    resourceFor(args) {
      if (!args || typeof args !== 'object' || Object.keys(args).length !== 1 ||
        !Object.hasOwn(args, 'resource') || !('resource' in args) || typeof args.resource !== 'string') return;
      return args.resource;
    },
    async execute(resource, signal) {
      if (options.delayMs) await wait(options.delayMs, undefined, { signal });
      signal.throwIfAborted();
      if (!Object.hasOwn(sampleDocuments, resource)) throw new Error('Unknown sample');
      options.onRead?.(resource);
      return sampleDocuments[resource as keyof typeof sampleDocuments];
    },
  };
}
