import type { ToolBroker } from '@ai-room/broker';
import type {
  LegacyAgentRunner, CancelRun, RunEvent, RunOutcome, RunStartParams, RunnerEngineKind, RunnerEvent, ToolEvent, ToolGrant,
} from '@ai-room/contracts';

export { Harness } from './harness.ts';
export type { PromptRun, SessionRunEvent, SessionTurn } from './harness.ts';
export { AiRoomService, hardDeniedCommandReason, nativeToolPermissionDecision, inspectFullAuto } from './service.ts';
export type { FullAutoEligibility } from './service.ts';
export type { CreateSessionInput, LiveUpdateEvent } from './service.ts';
export { LocalIpcServer, LocalIpcClient, defaultDataDir, ipcEndpointFor, dispatchRpc } from './ipc.ts';
export { startDaemon } from './daemon.ts';
export type { StartDaemonOptions, RunningDaemon } from './daemon.ts';

export interface StartRun extends Pick<RunStartParams,
  'runId' | 'idempotencyKey' | 'modelConfig' | 'systemPrompt' | 'messages' | 'limits'> {
  readonly engine: RunnerEngineKind;
  readonly grants: readonly ToolGrant[];
}

export interface RunHandle {
  readonly runId: string;
  readonly done: Promise<RunOutcome>;
  events(): AsyncIterable<RunEvent>;
}

type UnsequencedEvent = RunnerEvent | ToolEvent
  | { type: 'started'; runner: RunnerEngineKind }
  | { type: 'completed'; outcome: RunOutcome };

interface ActiveRun {
  readonly handle: RunHandle;
  readonly fingerprint: string;
  readonly cancel: () => boolean;
}

function validate(request: StartRun) {
  if (!request.runId || !request.idempotencyKey) throw new Error('Run and idempotency IDs are required');
  if (request.messages.at(-1)?.role !== 'user') throw new Error('A run requires a final user message');
  const maxTokens = request.modelConfig.maxTokens;
  if (maxTokens !== undefined && (!Number.isSafeInteger(maxTokens) || maxTokens < 1)) {
    throw new Error('The model output limit must be a positive integer');
  }
  if (!Number.isSafeInteger(request.limits.maxSteps) || request.limits.maxSteps < 1) {
    throw new Error('The model-step limit must be a positive integer');
  }
  if (!Number.isSafeInteger(request.limits.timeoutMs) || request.limits.timeoutMs < 1 ||
      request.limits.timeoutMs > 2_147_483_647) {
    throw new Error('The timeout must be within the supported timer range');
  }
}

/** In-memory ownership of a run for R01. Storage and IPC are subsequent milestones. */
export class LegacyHarness {
  readonly #broker: ToolBroker;
  readonly #runners: ReadonlyMap<RunnerEngineKind, LegacyAgentRunner>;
  readonly #runs = new Map<string, ActiveRun>();
  readonly #keys = new Map<string, ActiveRun>();

  constructor(broker: ToolBroker, runners: readonly LegacyAgentRunner[]) {
    if (new Set(runners.map(runner => runner.kind)).size !== runners.length) {
      throw new Error('Duplicate runner kind');
    }
    this.#broker = broker;
    this.#runners = new Map(runners.map(runner => [runner.kind, runner]));
  }

  start(request: StartRun): RunHandle {
    const input = structuredClone(request);
    validate(input);
    const fingerprint = JSON.stringify([
      input.runId, input.engine, input.systemPrompt,
      [input.modelConfig.provider, input.modelConfig.modelId, input.modelConfig.maxTokens],
      input.messages.map(message => [message.role, message.content]),
      [input.limits.maxSteps, input.limits.timeoutMs],
      input.grants.map(({ name, resources }) => ({ name, resources: [...new Set(resources)].sort() }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    ]);
    const existing = this.#keys.get(input.idempotencyKey);
    if (existing) {
      if (existing.fingerprint !== fingerprint) throw new Error('Idempotency key conflicts with an existing run');
      return existing.handle;
    }
    if (this.#runs.has(input.runId)) throw new Error('Run ID already exists');
    const runner = this.#runners.get(input.engine);
    if (!runner) throw new Error('Runner is unavailable');

    const controller = new AbortController();
    const log: RunEvent[] = [];
    let changed = Promise.withResolvers<void>();
    let closed = false;
    let steps = 0;
    let stepLimitReached = false;
    let stopReason: 'cancelled' | 'timed_out' | undefined;
    const emit = (event: UnsequencedEvent) => {
      log.push({ ...event, runId: input.runId, seq: log.length + 1 });
      changed.resolve();
      changed = Promise.withResolvers<void>();
    };
    const assertActive = () => {
      controller.signal.throwIfAborted();
      if (closed) throw new Error('Run is closed');
    };
    const stop = (reason: 'cancelled' | 'timed_out') => {
      if (closed || stopReason) return false;
      stopReason = reason;
      controller.abort(new DOMException(reason, 'AbortError'));
      return true;
    };
    const { tools, callTool } = this.#broker.bind(input.grants, controller.signal, () => {
      assertActive();
      if (steps === 0 || stepLimitReached) throw new Error('No authorized model step for this tool call');
    }, emit);

    const done = Promise.resolve().then(async (): Promise<RunOutcome> => {
      const timer = setTimeout(() => stop('timed_out'), input.limits.timeoutMs);
      let outcome: RunOutcome = { status: 'failed', code: 'engine_failed' };
      let runnerFailed = false;
      emit({ type: 'started', runner: runner.kind });
      try {
        assertActive();
        for await (const event of runner.run({
          runId: input.runId,
          idempotencyKey: input.idempotencyKey,
          modelConfig: input.modelConfig,
          systemPrompt: input.systemPrompt,
          messages: input.messages,
          tools,
          limits: input.limits,
          signal: controller.signal,
          beginModelStep: () => {
            assertActive();
            if (steps >= input.limits.maxSteps) {
              stepLimitReached = true;
              throw new Error('Model-step budget exhausted');
            }
            steps += 1;
          },
          callTool,
        })) {
          if (controller.signal.aborted || stepLimitReached) continue;
          emit(event);
          if (event.type === 'model_finished' && !runnerFailed) outcome = { status: 'done', reason: event.reason };
          if (event.type === 'runner_error') {
            runnerFailed = true;
            outcome = { status: 'failed', code: event.code };
          }
        }
      } catch {
        // Adapter/provider errors stay out of the public ledger; finalized below.
        if (!runnerFailed) outcome = { status: 'failed', code: 'engine_failed' };
      } finally {
        clearTimeout(timer);
        if (stopReason) outcome = { status: stopReason };
        else if (stepLimitReached) outcome = { status: 'done', reason: 'tool_limit' };
        closed = true;
        // Revoke even callbacks retained by a settled adapter.
        controller.abort(new DOMException('Run is closed', 'AbortError'));
        emit({ type: 'completed', outcome });
      }
      return outcome;
    });

    const handle: RunHandle = {
      runId: input.runId,
      done,
      async *events() {
        let cursor = 0;
        while (true) {
          if (cursor < log.length) yield structuredClone(log[cursor++]);
          else if (closed) return;
          else await changed.promise;
        }
      },
    };
    const entry = { handle, fingerprint, cancel: () => stop('cancelled') };
    this.#runs.set(input.runId, entry);
    this.#keys.set(input.idempotencyKey, entry);
    return handle;
  }

  cancel({ runId }: CancelRun): boolean {
    return this.#runs.get(runId)?.cancel() ?? false;
  }
}
