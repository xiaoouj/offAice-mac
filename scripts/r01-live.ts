import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { arch, platform, release } from 'node:os';
import { ToolBroker } from '@ai-room/broker';
import type { LegacyAgentRunner, ModelProvider } from '@ai-room/contracts';
import { VercelAIRunner } from '@ai-room/runners';
import type { RunnerConnections } from '@ai-room/runners';
import { LegacyHarness as Harness } from '@ai-room/runtime';
import { fixtureTool, fixtureToolName } from '@ai-room/tools';

const config = {
  openai: { key: 'AI_ROOM_R01_OPENAI_API_KEY', model: 'AI_ROOM_R01_OPENAI_MODEL', defaultModel: 'gpt-4.1-mini' },
  anthropic: { key: 'AI_ROOM_R01_ANTHROPIC_API_KEY', model: 'AI_ROOM_R01_ANTHROPIC_MODEL', defaultModel: 'claude-sonnet-4-6' },
} as const;

function report(payload: Record<string, unknown>) {
  process.stdout.write(JSON.stringify(payload) + '\n');
}

async function main() {
  const requested = process.argv.slice(2);
  const selected = requested.length ? requested : ['openai', 'anthropic'];
  if (!selected.every((value): value is ModelProvider => Object.hasOwn(config, value))) {
    report({ status: 'not_run', reason: 'Use openai, anthropic, or no arguments for both' });
    process.exitCode = 2;
    return;
  }
  const providers = [...new Set(selected)];
  const missing = providers.filter(provider => !process.env[config[provider].key]?.trim());
  if (missing.length) {
    report({ status: 'not_run', missing: missing.map(provider => config[provider].key) });
    process.exitCode = 2;
    return;
  }

  const connections: RunnerConnections = Object.fromEntries(providers.map(provider => [
    provider, { apiKey: process.env[config[provider].key]!.trim() },
  ]));
  const { dependencies: versions } = JSON.parse(readFileSync(
    new URL('../packages/runners/package.json', import.meta.url), 'utf8',
  ));
  report({
    type: 'environment', platform: platform(), arch: arch(), osRelease: release(), node: process.version,
    pi: versions['@earendil-works/pi-agent-core'], ai: versions.ai, providers,
  });

  for (const provider of providers) {
    for (const runner of [new VercelAIRunner(connections)]) {
      const modelId = process.env[config[provider].model]?.trim() || config[provider].defaultModel;
      const modelConfig = { provider, modelId, maxTokens: 512 };
      const health = await runner.healthCheck(modelConfig);
      if (!health.ok) {
        report({ provider, runner: runner.kind, modelId, status: 'failed_preflight' });
        process.exitCode = 1;
        continue;
      }
      for (const scenario of ['allowed', 'cancel-tool'] as const) {
        const started = performance.now();
        const reads: string[] = [];
        const broker = new ToolBroker([fixtureTool({
          delayMs: scenario === 'cancel-tool' ? 5_000 : 0,
          onRead: resource => reads.push(resource),
        })]);
        const legacy: LegacyAgentRunner = {
          kind: runner.legacyKind,
          run: runner.run.bind(runner),
          healthCheck: runner.preflight.bind(runner),
        };
        const harness = new Harness(broker, [legacy]);
        const runId = ['live', provider, runner.kind, scenario].join('-');
        const eventTypes: string[] = [];
        let acceptedCancel = false;
        try {
          const handle = harness.start({
            runId,
            idempotencyKey: runId,
            engine: legacy.kind,
            modelConfig,
            systemPrompt: 'This is a tool integration check with synthetic data.',
            messages: [{
              role: 'user',
              content: 'Call read_sample now with resource set to timber-chain. After receiving the tool result, send a one-sentence answer.',
            }],
            grants: [{ name: fixtureToolName, resources: ['timber-chain'] }],
            limits: { maxSteps: 2, timeoutMs: 60_000 },
          });
          for await (const event of handle.events()) {
            eventTypes.push(event.type);
            if (event.type === 'tool_call_start' && scenario === 'cancel-tool') {
              acceptedCancel = harness.cancel({ runId });
            }
          }
          const outcome = await handle.done;
          if (scenario === 'allowed') {
            assert.deepEqual(outcome, { status: 'done', reason: 'stop' });
            assert.deepEqual(reads, ['timber-chain']);
            assert.ok(eventTypes.includes('text_delta') && eventTypes.includes('tool_call_end'));
          } else {
            assert.equal(acceptedCancel, true);
            assert.deepEqual(outcome, { status: 'cancelled' });
            assert.deepEqual(reads, []);
            assert.ok(!eventTypes.includes('tool_call_end'));
          }
          report({ provider, runner: runner.kind, modelId, scenario, status: 'pass', outcome, eventTypes,
            durationMs: Math.round(performance.now() - started) });
        } catch {
          report({ provider, runner: runner.kind, modelId, scenario, status: 'fail', eventTypes,
            durationMs: Math.round(performance.now() - started) });
          process.exitCode = 1;
        }
      }
    }
  }
}

await main();
