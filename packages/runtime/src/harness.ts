import type { ToolBroker } from '@ai-room/broker';
import type {
  AgentEvent, AgentRunner, Attachment, CancelRun, RunHandle, RunOutcome, RunnerToolRuntime, StartOptions, ToolEvent, ToolGrant,
} from '@ai-room/contracts';

type TurnEvent = AgentEvent | ToolEvent | { type: 'completed'; outcome: RunOutcome };
export type SessionRunEvent = TurnEvent & { readonly runId: string; readonly seq: number };

export interface SessionTurn {
  readonly runId: string;
  readonly done: Promise<RunOutcome>;
  events(): AsyncIterable<SessionRunEvent>;
}

export interface PromptRun {
  readonly runId: string;
  readonly idempotencyKey: string;
  readonly broker: ToolBroker;
  readonly grants: readonly ToolGrant[];
  readonly limits: { readonly maxSteps: number; readonly timeoutMs: number };
  /** A desk can finish a cut-off answer within the same run and its original limits. */
  readonly continuation?: { tokenBudget: number; outputLimit: number; onStart: (part: number) => void };
  readonly text: string;
  readonly attachments?: readonly Attachment[];
}

interface ActiveTurn {
  readonly finished: Promise<RunOutcome>;
  emit(event: AgentEvent): void;
  binding(): ReturnType<RunnerToolRuntime['bind']>;
  assertActive(): void;
  cancel(): boolean;
}

interface SessionState {
  cancelEngine?: () => Promise<void>;
  seq: number;
  active?: ActiveTurn;
  disposed: boolean;
}

interface TurnEntry {
  readonly session: RunHandle;
  readonly turn: SessionTurn;
  readonly fingerprint: string;
  readonly idempotencyKey: string;
  active?: ActiveTurn;
}

/** Owns per-turn policy and ordered events; the runner alone owns conversation state. */
export class Harness {
  readonly #sessions = new WeakMap<RunHandle, SessionState>();
  readonly #runs = new Map<string, TurnEntry>();
  readonly #keys = new Map<string, TurnEntry>();

  async start(runner: AgentRunner, options: Omit<StartOptions, 'emit' | 'toolRuntime'>, resumeRef?: string): Promise<RunHandle> {
    const state: SessionState = { seq: 0, disposed: false };
    const currentTurn = () => {
      if (!state.active) throw new Error('No active Harness turn');
      return state.active;
    };
    const opts: StartOptions = {
      ...options,
      emit: event => state.active?.emit(event),
      toolRuntime: { bind: () => currentTurn().binding() },
      permissionGate: async req => {
        const turn = currentTurn();
        turn.assertActive();
        const decision = await options.permissionGate(req);
        turn.assertActive();
        return decision;
      },
    };
    if (resumeRef !== undefined && (!runner.capabilities().resume || !runner.resume)) throw new Error('Runner does not support resuming sessions');
    const engineHandle = await (resumeRef === undefined ? runner.start(opts) : runner.resume!(opts, resumeRef));
    state.cancelEngine = () => engineHandle.cancel();
    const handle: RunHandle = {
      prompt: async input => {
        currentTurn().assertActive();
        return engineHandle.prompt(input);
      },
      cancel: async () => {
        const turn = state.active;
        if (turn) {
          turn.cancel();
          await turn.finished;
        } else {
          await engineHandle.cancel();
        }
      },
      dispose: async () => {
        if (state.disposed) return;
        state.disposed = true;
        state.active?.cancel();
        await engineHandle.dispose();
      },
      ...(engineHandle.steer ? { steer: async (text:string) => {
        currentTurn().assertActive();
        await engineHandle.steer!(text);
      } } : {}),
      ...(engineHandle.compact ? { compact: (instructions?: string) => engineHandle.compact!(instructions) } : {}),
      engineSessionRef: () => engineHandle.engineSessionRef(),
    };
    this.#sessions.set(handle, state);
    return handle;
  }

  prompt(handle: RunHandle, request: PromptRun): SessionTurn {
    const session = this.#sessions.get(handle);
    if (!session || session.disposed) throw new Error('Harness session is not available');
    const { runId, idempotencyKey, broker, text } = request;
    const { maxSteps, timeoutMs } = request.limits;
    if (!runId || !idempotencyKey) throw new Error('Run and idempotency IDs are required');
    if (!Number.isSafeInteger(maxSteps) || maxSteps < 1) throw new Error('The model-step limit must be a positive integer');
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
      throw new Error('The timeout must be within the supported timer range');
    }
    const attachments = structuredClone(request.attachments);
    const grants = structuredClone(request.grants);
    const fingerprint = JSON.stringify([runId, text, attachments, maxSteps, timeoutMs, request.continuation,
      grants.map(({ name, resources }) => ({ name, resources: [...new Set(resources)].sort() })).sort((a, b) => a.name.localeCompare(b.name))]);
    const previous = this.#keys.get(idempotencyKey);
    if (previous) {
      if (previous.session !== handle || previous.fingerprint !== fingerprint) throw new Error('Idempotency key conflicts with an existing run');
      return previous.turn;
    }
    if (this.#runs.has(runId)) throw new Error('Run ID already exists');
    if (session.active) throw new Error('Harness session already has an active turn');

    const controller = new AbortController();
    const timedOut = Promise.withResolvers<void>();
    const log: SessionRunEvent[] = [];
    const activeTools = new Set<string>();
    let changed = Promise.withResolvers<void>();
    let closed = false;
    let steps = 0;
    let exhausted = false;
    let stopReason: 'cancelled' | 'timed_out' | undefined;
    let terminal: Extract<AgentEvent, { type: 'done' }> | undefined;
    let prefix = '';
    let segment = '';
    let offset = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
    let usage = { ...offset, contextUsed: 0 };
    let handleCancel: Promise<void> | undefined;
    const emit = (event: TurnEvent) => {
      log.push({ ...structuredClone(event), runId, seq: ++session.seq });
      changed.resolve();
      changed = Promise.withResolvers<void>();
    };
    const assertActive = () => {
      controller.signal.throwIfAborted();
      if (closed || terminal) throw new Error('Run is closed');
    };
    const stop = (reason: 'cancelled' | 'timed_out') => {
      if (closed || stopReason) return false;
      stopReason = reason;
      controller.abort(new DOMException(reason, 'AbortError'));
      handleCancel = Promise.resolve().then(() => session.cancelEngine?.()).catch(() => {});
      return true;
    };
    const bound = broker.bind(grants, controller.signal, () => {
      assertActive();
      if (steps === 0 || exhausted) throw new Error('No authorized model step for this tool call');
    }, emit);
    const binding = {
      definitions: bound.tools,
      callTool: bound.callTool,
      beginModelStep: () => {
        assertActive();
        if (steps >= maxSteps) {
          exhausted = true;
          throw new Error('Model-step budget exhausted');
        }
        steps++;
      },
    };
    const done = Promise.resolve().then(async (): Promise<RunOutcome> => {
      const timer = setTimeout(() => {
        stop('timed_out');
        timedOut.resolve();
      }, timeoutMs);
      try {
        if (!stopReason) {
          const prompt = (content: string, first = false) =>
            Promise.race([handle.prompt({ text: content, attachments: first ? attachments : undefined }), timedOut.promise]);
          await prompt(text, true);
          const policy = request.continuation;
          for (let part = 2; policy && part <= 3 && !stopReason && !exhausted && steps < maxSteps; part++) {
            if (terminal?.stopReason !== 'end_turn' || terminal.finishReason !== 'length' || !segment.trim()) break;
            const remaining = policy.tokenBudget - usage.inputTokens - usage.outputTokens;
            if (policy.tokenBudget && (!usage.contextUsed || remaining < usage.contextUsed + policy.outputLimit + 256)) break;
            prefix += segment;
            segment = '';
            offset = { ...usage };
            const incomplete = terminal;
            terminal = undefined;
            policy.onStart(part);
            try {
              await prompt('上一段因输出长度限制中断。只从最后一个字符之后续写，补完原任务。不要重复原文、重做分析或调用工具。');
            } catch {
              terminal = incomplete;
              break;
            }
            const result = terminal as typeof incomplete | undefined;
            if (segment.length >= 12 && prefix.endsWith(segment)) {
              // The provider restarted the same answer. Keep just one copy and leave it resumable.
              emit({ type: 'text.done', text: prefix });
              terminal = incomplete;
              break;
            }
            if (!segment.trim() || !result || result.stopReason === 'error') {
              terminal = incomplete;
              break;
            }
          }
        }
        if (handleCancel) await Promise.race([handleCancel, timedOut.promise]);
      } catch {
        terminal = { type: 'done', stopReason: 'error', errorCode: 'engine_failed' };
      } finally {
        clearTimeout(timer);
      }
      if (stopReason === 'cancelled') terminal = { type: 'done', stopReason: 'cancelled' };
      else if (stopReason === 'timed_out') terminal = { type: 'done', stopReason: 'budget', budgetReason: 'max_minutes' };
      else if (exhausted) terminal = { type: 'done', stopReason: 'budget', budgetReason: 'max_steps' };
      const final = terminal ?? { type: 'done', stopReason: 'error', errorCode: 'engine_failed' };
      const outcome: RunOutcome = stopReason ? { status: stopReason }
        : final.stopReason === 'cancelled' ? { status: 'cancelled' }
          : final.stopReason === 'budget' ? { status: 'done', reason: 'tool_limit' }
            : final.stopReason === 'end_turn' ? { status: 'done', reason: final.finishReason ?? 'stop' }
              : { status: 'failed', code: final.errorCode ?? 'engine_failed' };
      closed = true;
      session.active = undefined;
      entry.active = undefined;
      controller.abort(new DOMException('Run is closed', 'AbortError'));
      if (stopReason === 'timed_out') void handle.dispose().catch(() => {});
      for (const callId of activeTools) {
        emit({ type: 'tool.end', callId, ok: false,
          summary: stopReason === 'timed_out' ? '超出单轮时间预算' : stopReason ?? final.stopReason });
      }
      emit(final);
      emit({ type: 'completed', outcome });
      return outcome;
    });
    const active: ActiveTurn = {
      finished: done,
      binding: () => {
        assertActive();
        return prefix ? { ...binding, definitions: [], callTool: async () => ({ ok: false, code: 'not_granted' }) } : binding;
      },
      assertActive,
      cancel: () => stop('cancelled'),
      emit: event => {
        // Accounting (usage) and compaction telemetry must survive budget/exhaustion.
        if (event.type === 'usage') {
          usage = {
            inputTokens: offset.inputTokens + event.inputTokens,
            outputTokens: offset.outputTokens + event.outputTokens,
            cacheReadTokens: offset.cacheReadTokens + (event.cacheReadTokens ?? 0),
            contextUsed: event.contextUsed ?? 0,
          };
          emit(prefix ? { ...event, ...usage } : event);
          return;
        }
        if (event.type === 'compaction.start' || event.type === 'compaction.end') { emit(event); return; }
        if (closed || stopReason || exhausted || terminal) return;
        if (event.type === 'done') { terminal = event; return; }
        if (request.continuation && event.type === 'text.delta') segment += event.text;
        if (request.continuation && event.type === 'text.done') {
          segment = event.text;
          emit({ ...event, text: prefix + segment });
          return;
        }
        if (event.type === 'tool.start') activeTools.add(event.callId);
        else if (event.type === 'tool.end') activeTools.delete(event.callId);
        emit(event);
      },
    };
    session.active = active;

    const turn: SessionTurn = {
      runId, done,
      async *events() {
        let cursor = 0;
        while (true) {
          if (cursor < log.length) yield structuredClone(log[cursor++]);
          else if (closed) return;
          else await changed.promise;
        }
      },
    };
    const entry: TurnEntry = { session: handle, turn, fingerprint, active, idempotencyKey };
    this.#runs.set(runId, entry);
    this.#keys.set(idempotencyKey, entry);
    return turn;
  }

  cancel({ runId }: CancelRun): boolean {
    return this.#runs.get(runId)?.active?.cancel() ?? false;
  }

  /** Release in-memory replay after the service has committed the result to SQLite. */
  releaseRun(runId: string): void {
    const entry = this.#runs.get(runId);
    if (!entry || entry.active) return;
    this.#runs.delete(runId);
    this.#keys.delete(entry.idempotencyKey);
  }
}
