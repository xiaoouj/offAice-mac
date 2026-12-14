import { once } from 'node:events';
import { createServer } from 'node:http';
import type { ServerResponse } from 'node:http';
import type { ModelProvider } from '@ai-room/contracts';

export type FixtureReply =
  | { tool: string; resource?: string; input?: Record<string, unknown> }
  | { text: string; hold?: boolean };

export const testModels: Record<ModelProvider, string> = {
  openai: 'gpt-4.1-mini',
  anthropic: 'claude-sonnet-4-6',
};

const usage = { input_tokens: 13, output_tokens: 7, total_tokens: 20 };

function send(response: ServerResponse, type: string, body: Record<string, unknown>) {
  response.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...body }) + '\n\n');
}

function anthropicReply(response: ServerResponse, reply: FixtureReply, index: number) {
  send(response, 'message_start', {
    message: {
      id: 'msg_r01_' + index, type: 'message', role: 'assistant', model: testModels.anthropic,
      content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 13, output_tokens: 0 },
    },
  });
  if ('tool' in reply) {
    send(response, 'content_block_start', {
      index: 0, content_block: { type: 'tool_use', id: 'toolu_r01_' + index, name: reply.tool, input: {} },
    });
    send(response, 'content_block_delta', {
      index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(reply.input ?? { resource: reply.resource }) },
    });
  } else {
    send(response, 'content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
    send(response, 'content_block_delta', { index: 0, delta: { type: 'text_delta', text: reply.text } });
    if (reply.hold) return;
  }
  send(response, 'content_block_stop', { index: 0 });
  send(response, 'message_delta', {
    delta: { stop_reason: 'tool' in reply ? 'tool_use' : 'end_turn', stop_sequence: null },
    usage: { output_tokens: 7 },
  });
  send(response, 'message_stop', {});
  response.end();
}

function openaiReply(response: ServerResponse, reply: FixtureReply, index: number) {
  const model = testModels.openai;
  const meta = { id: 'resp_r01_' + index, object: 'response', created_at: 1_700_000_000, model };
  send(response, 'response.created', { response: { ...meta, status: 'in_progress', output: [] } });
  let item: Record<string, unknown>;
  if ('tool' in reply) {
    const id = 'fc_r01_' + index;
    const stub = { id, type: 'function_call', call_id: 'call_r01_' + index, name: reply.tool };
    const args = JSON.stringify(reply.input ?? { resource: reply.resource });
    send(response, 'response.output_item.added', {
      output_index: 0, item: { ...stub, status: 'in_progress', arguments: '' },
    });
    send(response, 'response.function_call_arguments.delta', { item_id: id, output_index: 0, delta: args });
    item = { ...stub, status: 'completed', arguments: args };
  } else {
    const id = 'msg_r01_' + index;
    const stub = { id, type: 'message', role: 'assistant' };
    send(response, 'response.output_item.added', {
      output_index: 0, item: { ...stub, status: 'in_progress', content: [] },
    });
    send(response, 'response.output_text.delta', {
      item_id: id, output_index: 0, content_index: 0, delta: reply.text, logprobs: [],
    });
    if (reply.hold) return;
    item = { ...stub, status: 'completed', content: [{ type: 'output_text', text: reply.text, annotations: [] }] };
  }
  send(response, 'response.output_item.done', { output_index: 0, item });
  send(response, 'response.completed', { response: { ...meta, status: 'completed', output: [item], usage } });
  response.end();
}

export async function providerFixture(provider: ModelProvider, replies: readonly FixtureReply[], catalog?: readonly string[]) {
  const basePath = provider === 'openai' ? '/v1/responses' : '/v1/messages';
  const bodies: Record<string, unknown>[] = [];
  const errors: string[] = [];
  const aborted = Promise.withResolvers<void>();
  const server = createServer((request, response) => {
    void (async () => {
      try {
        if (catalog && request.method === 'GET' && request.url?.split('?')[0] === '/v1/models') {
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ data: catalog.map(id => ({ id })) }));
          return;
        }
        if (request.method !== 'POST' || request.url?.split('?')[0] !== basePath) {
          errors.push('Unexpected provider request path');
          response.writeHead(404).end();
          return;
        }
        const expectedAuth = provider === 'openai'
          ? request.headers.authorization === 'Bearer synthetic-r01-key'
          : request.headers['x-api-key'] === 'synthetic-r01-key';
        if (!expectedAuth) {
          errors.push('Missing explicit test credential');
          response.writeHead(401).end();
          return;
        }
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        const index = bodies.length;
        bodies.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        const reply = replies[index];
        if (!reply) {
          errors.push('Unexpected extra model request');
          response.writeHead(500).end();
          return;
        }
        response.once('close', () => {
          if (!response.writableEnded) aborted.resolve();
        });
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        if (provider === 'openai') openaiReply(response, reply, index);
        else anthropicReply(response, reply, index);
      } catch {
        errors.push('Error handling fixture request');
        response.destroy();
      }
    })();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture server port');

  return {
    baseUrl: 'http://127.0.0.1:' + address.port + (provider === 'openai' ? '/v1' : ''),
    bodies,
    errors,
    aborted: aborted.promise,
    async close() {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}
