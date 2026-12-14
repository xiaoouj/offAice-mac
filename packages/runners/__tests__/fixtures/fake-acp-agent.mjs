// Minimal fake ACP agent over stdio, for deterministic AcpRunner contract tests.
// Speaks the ACP wire protocol via @zed-industries/agent-client-protocol AgentSideConnection.
import { Readable, Writable } from 'node:stream';
import { AgentSideConnection, ndJsonStream, PROTOCOL_VERSION } from '@agentclientprotocol/sdk';

let n = 0;
const sessionHistory = new Map();
let cancelled = false;

const agent = {
  async initialize() {
    return {
      protocolVersion: PROTOCOL_VERSION,
      agentCapabilities: { loadSession: true, mcpCapabilities: { http: true, sse: true } },
      authMethods: [],
    };
  },
  async authenticate() { return {}; },
  async newSession(params) {
    const id = `fake-acp-${++n}`;
    sessionHistory.set(id, []);
    return { sessionId: id, modes: { currentModeId: 'default' } };
  },
  async loadSession(params) {
    if (!sessionHistory.has(params.sessionId)) sessionHistory.set(params.sessionId, []);
    return { sessionId: params.sessionId, modes: { currentModeId: 'default' } };
  },
  async prompt(params) {
    cancelled = false;
    const history = sessionHistory.get(params.sessionId) ?? [];
    sessionHistory.set(params.sessionId, history);
    const texts = (params.prompt || []).filter(part => part.type === 'text').map(part => part.text);
    const text = texts.at(-1) ?? '';
    history.push(texts.join(' '));
    const emit = (update) => conn.sessionUpdate({ sessionId: params.sessionId, update });

    if (text === 'hold') {
      await emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'partial' } });
      // Interruptible wait: poll the shared cancelled flag so session/cancel returns promptly.
      for (let i = 0; i < 100 && !cancelled; i++) await new Promise(r => setTimeout(r, 50));
      if (cancelled) return { stopReason: 'cancelled' };
      return { stopReason: 'end_turn' };
    }

    if (text === 'tools') {
      // Simulate a permission-gated bash tool call.
      const callId = 'call-fake-bash';
      await emit({ sessionUpdate: 'tool_call', toolCallId: callId, title: 'bash', kind: 'execute', status: 'pending', rawInput: { command: 'echo hi' } });
      const perm = await conn.requestPermission({
        sessionId: params.sessionId,
        toolCall: { toolCallId: callId, title: 'bash', rawInput: { command: 'echo hi' } },
        options: [
          { optionId: 'allow_once', name: 'Allow', kind: 'allow_once' },
          { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' },
        ],
      });
      const chosen = perm?.outcome?.optionId;
      const allowed = chosen === 'allow_once';
      if (allowed) await emit({ sessionUpdate: 'tool_call_update', toolCallId: callId, status: 'completed', rawOutput: 'hi\n' });
      else await emit({ sessionUpdate: 'tool_call_update', toolCallId: callId, status: 'failed' });
    }

    const answer = history.join(' / ');
    await emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: answer } });
    return { stopReason: cancelled ? 'cancelled' : 'end_turn' };
  },
  async cancel() { cancelled = true; },
};

const stream = ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin));
const conn = new AgentSideConnection(() => agent, stream);
// Keep process alive until stdin closes.
process.stdin.on('end', () => process.exit(0));
