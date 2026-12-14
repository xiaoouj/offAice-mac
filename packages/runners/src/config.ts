import type { ModelProvider } from '@ai-room/contracts';

/** Supplied by the composition root. The provider key never enters a Run request. */
export type RunnerConnections = Readonly<Partial<Record<ModelProvider, {
  readonly apiKey: string;
  /** Provider API base. Anthropic uses its origin, OpenAI uses its /v1 base. */
  readonly baseUrl?: string;
}>>>;
