import { createAnthropic } from '@ai-sdk/anthropic';
import { createOpenAI } from '@ai-sdk/openai';
import { ToolLoopAgent, jsonSchema, stepCountIs, tool } from 'ai';
import type { AgentRunner, ModelConfig, RunnerEvent, RunStartParams, StartOptions } from '@ai-room/contracts';
import type { RunnerConnections } from './config.ts';
import { adapterCapabilities, createSessionHandle } from './session-adapter.ts';

export class VercelAIRunner implements AgentRunner {
  readonly kind = 'vercel';
  readonly legacyKind = 'builtin-vercel';
  readonly #connections: RunnerConnections;

  constructor(connections: RunnerConnections) {
    this.#connections = structuredClone(connections);
  }

  capabilities() { return { ...adapterCapabilities }; }

  async start(opts: StartOptions) { return createSessionHandle(opts, this.run.bind(this)); }

  /** @deprecated Use preflight outside the runner loop. */
  healthCheck(config: ModelConfig) { return this.preflight(config); }

  async preflight(config: ModelConfig) {
    if (config.provider === 'demo') return { ok: false, error: 'VercelAIRunner requires openai or anthropic provider' };
    if (!this.#connections[config.provider]?.apiKey) return { ok: false, error: 'Missing explicit provider credential' };
    if (!config.modelId.trim()) return { ok: false, error: 'Model ID required' };
    return { ok: true };
  }

  async *run(params: RunStartParams): AsyncIterable<RunnerEvent> {
    const { provider, modelId, maxTokens, reasoningEffort } = params.modelConfig;
    if (provider === 'demo') {
      yield { type: 'runner_error', code: 'model_unavailable' };
      return;
    }
    const connection = this.#connections[provider];
    if (!connection?.apiKey || !modelId.trim()) {
      yield { type: 'runner_error', code: 'model_unavailable' };
      return;
    }

    const apiKey = connection.apiKey;
    const model = provider === 'openai'
      ? createOpenAI({ apiKey, baseURL: connection.baseUrl ?? 'https://api.openai.com/v1' })[params.modelConfig.apiFormat === 'chat' ? 'chat' : 'responses'](modelId)
      : createAnthropic({ apiKey, baseURL: (connection.baseUrl ?? 'https://api.anthropic.com').replace(/\/$/, '') + '/v1' })(modelId);

    const tools = Object.fromEntries(params.tools.map(definition => [definition.name, tool({
      description: definition.description,
      inputSchema: jsonSchema<unknown>(definition.inputSchema),
      execute: (args, { toolCallId }) => params.callTool({ callId: toolCallId, name: definition.name, args }),
    })]));

    const supportsOpenAIEffort = Boolean(connection.baseUrl && reasoningEffort) || /^(?:o[134]|gpt-5)(?:[.-]|$)/i.test(modelId) && !/chat|pro(?:-|$)/i.test(modelId);
    const supportsAdaptive = /^claude-(?:sonnet|opus)-4-[6-9](?:-|$)/i.test(modelId);
    const tokenLimit = params.limits.maxTokens ?? 0;
    const spent = (steps: readonly { usage: { inputTokens?: number; outputTokens?: number } }[]) =>
      steps.reduce((total, { usage }) => total + (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0), 0);
    const agent = new ToolLoopAgent({
      model,
      instructions: params.systemPrompt,
      tools,
      maxRetries: 0,
      temperature: params.modelConfig.temperature,
      maxOutputTokens: maxTokens ?? 512,
      providerOptions: provider === 'openai'
        ? { openai: { store: false, ...(supportsOpenAIEffort && reasoningEffort ? { reasoningEffort, ...(connection.baseUrl ? { forceReasoning: true } : {}) } : {}) } }
        : supportsAdaptive && reasoningEffort
          ? { anthropic: { thinking: { type: 'adaptive' }, effort: reasoningEffort } }
          : undefined,
      // Check the SDK's step history before it schedules another request. The final usage
      // event alone arrives too late to stop a long sequence of workspace reads.
      stopWhen: [
        stepCountIs(params.limits.maxSteps),
        ({ steps }) => tokenLimit > 0 && spent(steps) >= tokenLimit,
      ],
      prepareStep: ({ steps, stepNumber }) => {
        params.beginModelStep();
        const last = steps.at(-1);
        if (!last) return {};
        // Each subsequent request carries the growing tool transcript. Reserve the last
        // affordable request for a response using the evidence already in the transcript.
        const remaining = tokenLimit - spent(steps);
        // Tool output is sent again in the next prompt. Reserve its cost AND room for the
        // answer before scheduling another round of reads. This is an estimate, not a tokenizer.
        const nextEstimate = spent([last]) + Math.ceil(JSON.stringify(last.toolResults).length / 2);
        const outputReserve = maxTokens ?? 512;
        const nearLimit = tokenLimit > 0 && remaining <= 2 * nextEstimate + outputReserve + 512;
        if (!nearLimit && stepNumber + 1 < params.limits.maxSteps) return {};
        return {
          activeTools: [],
          toolChoice: 'none',
          ...(tokenLimit > 0 && remaining > nextEstimate + 512
            ? { maxOutputTokens: Math.min(outputReserve, remaining - nextEstimate - 512) } : {}),
          instructions: params.systemPrompt + '\n本轮已接近执行上限。停止调用工具。请根据已有证据在 400 字内给出结论、必要出处和未完成事项，不复述过程。',
        };
      },
    });
    const response = await agent.stream({
      messages: params.messages.map(message => ({ ...message })),
      abortSignal: params.signal,
    });
    let stepInput = 0;
    let stepOutput = 0;
    let stepCache = 0;
    let lastStepContext = 0;
    for await (const part of response.fullStream) {
      if (params.signal.aborted) continue;
      switch (part.type) {
        case 'text-delta':
          yield { type: 'text_delta', delta: part.text };
          break;
        case 'finish-step': {
          const curIn = part.usage.inputTokens ?? 0;
          const curOut = part.usage.outputTokens ?? 0;
          stepInput += curIn;
          stepOutput += curOut;
          stepCache += part.usage.inputTokenDetails?.cacheReadTokens ?? 0;
          lastStepContext = curIn + curOut;
          yield {
            type: 'usage',
            inputTokens: stepInput,
            outputTokens: stepOutput,
            cacheReadTokens: stepCache,
            ...(lastStepContext > 0 ? { contextUsed: lastStepContext } : {}),
          };
          break;
        }
        case 'finish': {
          const usageAny = part.totalUsage as Record<string, unknown>;
          const details = usageAny.inputTokenDetails as Record<string, unknown> | undefined;
          const cacheReadTokens = Number(details?.cacheReadTokens ?? usageAny.cachedInputTokens ?? 0) || 0;
          yield {
            type: 'usage',
            inputTokens: part.totalUsage.inputTokens ?? 0,
            outputTokens: part.totalUsage.outputTokens ?? 0,
            ...(cacheReadTokens > 0 ? { cacheReadTokens } : {}),
            ...(lastStepContext > 0 ? { contextUsed: lastStepContext } : {}),
          };
          if (part.finishReason === 'stop' || part.finishReason === 'length' || part.finishReason === 'tool-calls') {
            yield {
              type: 'model_finished',
              reason: part.finishReason === 'tool-calls' ? 'tool_limit' : part.finishReason,
            };
          } else {
            yield { type: 'runner_error', code: 'engine_failed' };
          }
          break;
        }
        case 'error':
          yield { type: 'runner_error', code: 'engine_failed' };
          break;
      }
    }
  }
}
