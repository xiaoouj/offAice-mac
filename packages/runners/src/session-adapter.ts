import type {
  AgentEvent, AgentRunner, LegacyAgentRunner, PermissionRequest, RunHandle, RunnerCapabilities, RunStartParams, StartOptions, ToolCall,
} from '@ai-room/contracts';

export const adapterCapabilities: RunnerCapabilities = {
  resume: false, cancel: true, streamingToolOutput: false, nativeHarnessTools: false, reportsContext: false,
};

function permissionRequest({ name, args }: ToolCall): PermissionRequest | undefined {
  const values = args && typeof args === 'object' ? args as Record<string, unknown> : {};
  if (name === 'run_command' || name === 'bash') {
    return { kind: 'command', tool: name, command: typeof values.command === 'string' ? values.command : undefined };
  }
  if (name === 'propose_file_change' || name === 'write' || name === 'edit') {
    const path = typeof values.path === 'string' ? values.path : undefined;
    return { kind: 'file-write', tool: name, paths: path ? [path] : undefined,
      ...(path && typeof values.content === 'string' ? { diff: [{ path, after: values.content }] } : {}) };
  }
  return undefined;
}

/** Temporary bridge until the remaining one-shot Pi runner is replaced by the SDK session. */
export function adaptLegacyRunner(runner: LegacyAgentRunner, kind: AgentRunner['kind']): AgentRunner {
  return { kind, capabilities: () => ({ ...adapterCapabilities }), start: async opts => createSessionHandle(opts, runner.run.bind(runner)) };
}

export function createSessionHandle(opts: StartOptions, run: LegacyAgentRunner['run']): RunHandle {
  const history = (opts.initialHistory ?? []).map(message => ({ ...message }));
  const modelConfig = { ...(opts.modelConfig ?? { provider: opts.session.provider, modelId: opts.session.modelId }) };
  const names = new Set(opts.harnessTools);
  const maxSteps = opts.budget?.maxSteps ?? Number.MAX_SAFE_INTEGER;
  if (!Number.isSafeInteger(maxSteps) || maxSteps < 1) throw new Error('Model-step budget must be a positive integer');
  let disposed = false;
  let ref: string | undefined;
  let active: { controller: AbortController; done: Promise<void> } | undefined;

  async function runTurn(text: string, signal: AbortSignal): Promise<void> {
    let steps = 0;
    let exhausted = false;
    let answer = '';
    let terminal: Extract<AgentEvent, { type: 'done' }> | undefined;
    const user = { role: 'user' as const, content: text };
    try {
      signal.throwIfAborted();
      const binding = opts.toolRuntime?.bind();
      const params: RunStartParams = {
        runId: opts.session.id,
        idempotencyKey: opts.session.id,
        messages: [...history, user], modelConfig, systemPrompt: opts.systemPrompt,
        tools: binding?.definitions.filter(tool => names.has(tool.name)) ?? [],
        limits: { maxSteps, maxTokens: opts.budget?.maxTokens, timeoutMs: (opts.budget?.maxMinutes ?? 5) * 60_000 },
        signal,
        beginModelStep() {
          signal.throwIfAborted();
          if (steps >= maxSteps) {
            exhausted = true;
            throw new Error('Model-step budget exhausted');
          }
          binding?.beginModelStep();
          steps++;
        },
        async callTool(call) {
          signal.throwIfAborted();
          if (!steps || exhausted) throw new Error('No authorized model step for this tool call');
          const args = call.args;
          opts.emit({ type: 'tool.start', callId: call.callId, tool: call.name, title: call.name, input: args });
          // The Broker still owns resource grants and the actual command/ChangeSet approvals.
          const request = permissionRequest(call);
          try {
            const decision = request && names.has(call.name) ? await opts.permissionGate(request) : undefined;
            signal.throwIfAborted();
            if (decision !== undefined && decision !== 'allow') {
              opts.emit({ type: 'tool.end', callId: call.callId, ok: false, summary: 'denied' });
              return { ok: false, code: 'denied' };
            }
            const result = await binding?.callTool(call) ?? { ok: false, code: 'not_granted' } as const;
            signal.throwIfAborted();
            opts.emit({ type: 'tool.end', callId: call.callId, ok: result.ok, ...(!result.ok ? { summary: result.code } : {}) });
            return result;
          } catch (error) {
            if (!signal.aborted) opts.emit({ type: 'tool.end', callId: call.callId, ok: false, summary: 'tool_failed' });
            throw error;
          }
        },
      };
      for await (const event of run(params)) {
        if (signal.aborted || exhausted) break;
        switch (event.type) {
          case 'text_delta':
            answer += event.delta;
            opts.emit({ type: 'text.delta', text: event.delta });
            break;
          case 'usage': opts.emit(event); break;
          case 'model_finished':
            if (terminal?.stopReason === 'error') break;
            terminal = event.reason === 'tool_limit'
              ? { type: 'done', stopReason: 'budget', budgetReason: 'max_steps' }
              : { type: 'done', stopReason: 'end_turn', ...(event.reason === 'length' ? { finishReason: 'length' } : {}) };
            break;
          case 'runner_error': terminal = { type: 'done', stopReason: 'error', errorCode: event.code }; break;
        }
      }
    } catch {
      if (terminal?.stopReason !== 'error') terminal = { type: 'done', stopReason: 'error', errorCode: 'engine_failed' };
    }
    if (signal.aborted) terminal = { type: 'done', stopReason: 'cancelled' };
    else if (exhausted) terminal = { type: 'done', stopReason: 'budget', budgetReason: 'max_steps' };
    terminal ??= { type: 'done', stopReason: 'error', errorCode: 'engine_failed' };
    if (terminal.stopReason === 'end_turn' || terminal.stopReason === 'budget') {
      history.push(user);
      if (answer.trim()) history.push({ role: 'assistant', content: answer });
      if (answer) opts.emit({ type: 'text.done', text: answer });
      ref = opts.session.id;
    }
    opts.emit(terminal);
  }

  async function cancel() {
    const turn = active;
    turn?.controller.abort(new DOMException('Cancelled', 'AbortError'));
    await turn?.done;
  }

  return {
    async prompt({ text, attachments }) {
      if (disposed) throw new Error('Runner session is disposed');
      if (active) throw new Error('Runner session already has an active turn');
      const controller = new AbortController();
      // Attachment metadata can be included without reading caller-supplied paths or inlining raw bytes.
      const references = attachments?.map(item => `[attachment: ${item.name} (${item.mimeType})${item.path ? ` · ${item.path}` : ''}]`);
      const input = references?.length ? [text, ...references].join('\n') : text;
      const done = Promise.resolve().then(() => runTurn(input, controller.signal));
      active = { controller, done };
      try { await done; }
      finally {
        controller.abort(new DOMException('Turn is closed', 'AbortError'));
        active = undefined;
      }
    },
    cancel,
    async dispose() {
      disposed = true;
      try { await cancel(); }
      finally { history.length = 0; }
    },
    engineSessionRef: () => ref,
  };
}
