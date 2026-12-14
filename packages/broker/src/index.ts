import type { ToolCall, ToolDefinition, ToolEvent, ToolGrant, ToolResult } from '@ai-room/contracts';

export { WorkspaceBroker, computeUnifiedDiff, isSensitiveRelativePath, sha256, EMPTY_FILE_HASH } from './workspace.ts';

export interface RegisteredTool extends ToolDefinition {
  resourceFor(args: unknown): string | undefined;
  execute(resource: string, signal: AbortSignal, args?: unknown): Promise<string>;
}

/**
 * The runner receives schemas and a scoped callback. Registered tool handlers stay in
 * the Broker. Grant and resource checks are repeated at execution, even for calls the
 * SDK was not supposed to advertise.
 */
export class ToolBroker {
  readonly #registry: ReadonlyMap<string, RegisteredTool>;

  constructor(tools: readonly RegisteredTool[]) {
    if (new Set(tools.map(tool => tool.name)).size !== tools.length) {
      throw new Error('Duplicate tool name');
    }
    this.#registry = new Map(tools.map(tool => [tool.name, tool]));
  }

  bind(
    grants: readonly ToolGrant[],
    signal: AbortSignal,
    assertActive: () => void,
    emit: (event: ToolEvent) => void,
  ) {
    const allowed = new Map<string, ReadonlySet<string>>();
    const definitions: ToolDefinition[] = [];
    const usedCallIds = new Set<string>();
    for (const { name, resources } of grants) {
      const tool = this.#registry.get(name);
      if (!tool || allowed.has(name)) throw new Error('Unknown or duplicate tool grant');
      if (!resources.length) throw new Error('Tool grants require at least one resource');
      allowed.set(name, new Set(resources));
      definitions.push({ name, description: tool.description, inputSchema: structuredClone(tool.inputSchema) });
    }

    return {
      tools: definitions,
      callTool: async (call: ToolCall): Promise<ToolResult> => {
        assertActive();
        const { callId, name, args } = call;
        const deny = (reason: Extract<ToolResult, { ok: false }>['code']): ToolResult => {
          emit({ type: 'tool_call_denied', callId, reason });
          return { ok: false, code: reason };
        };
        if (usedCallIds.has(callId)) return deny('duplicate_call');
        usedCallIds.add(callId);

        const tool = this.#registry.get(name);
        const resources = allowed.get(name);
        if (!tool || !resources) return deny('not_granted');
        const resource = tool.resourceFor(args);
        if (resource === undefined) return deny('invalid_arguments');
        if (!resources.has('*') && !resources.has(resource)) return deny('outside_scope');

        emit({ type: 'tool_call_start', callId, toolName: name });
        try {
          const content = await tool.execute(resource, signal, args);
          assertActive();
          emit({ type: 'tool_call_end', callId, toolName: name, ok: true });
          return { ok: true, content };
        } catch {
          assertActive();
          emit({ type: 'tool_call_end', callId, toolName: name, ok: false });
          return { ok: false, code: 'tool_failed' };
        }
      },
    };
  }
}
