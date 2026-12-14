#!/usr/bin/env node
// Minimal zero-dependency stdio MCP (JSON-RPC 2.0) bridge for external ACP CLIs.
// Worker capabilities are scoped to the current turn. Direct sessions retain progress reporting.
import net from 'node:net';

const SOCKET_PATH = process.env.AI_ROOM_SOCKET || '';
const SESSION_ID = process.env.AI_ROOM_SESSION_ID || '';

const GRANT=process.env.AI_ROOM_GRANT;
const TOOLS = GRANT ? JSON.parse(process.env.AI_ROOM_TOOLS||'[]') : [
  {
    name: 'report_progress',
    description: 'Report a concise live progress update for the currently executing AI ROOM task.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Short progress update in Chinese or English' },
        percent: { type: 'number', description: 'Optional completion percentage (0-100)' },
      },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    name: 'complete_task',
    description: 'Submit the final task summary and list of artifact paths to AI ROOM.',
    inputSchema: {
      type: 'object',
      properties: {
        summary: { type: 'string', description: 'Final concise task summary' },
        artifacts: { type: 'array', items: { type: 'string' }, description: 'Optional relative paths produced or modified' },
        status: { type: 'string', enum: ['done', 'blocked','needs_check'], description: 'Completion status (default done)' },
      },
      required: ['summary'],
      additionalProperties: false,
    },
  },
];

function callDaemon(method, params) {
  return new Promise((resolve, reject) => {
    if (!SOCKET_PATH || !SESSION_ID) {
      reject(new Error('AI ROOM MCP bridge is missing socket or session context'));
      return;
    }
    const socket = net.createConnection(SOCKET_PATH);
    let buf = '';
    const reqId = `mcp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('AI ROOM daemon RPC timed out'));
    }, 8000);
    socket.on('error', err => {
      clearTimeout(timer);
      reject(err);
    });
    socket.on('connect', () => {
      socket.write(`${JSON.stringify({ id: reqId, method, params })}\n`);
    });
    socket.on('data', chunk => {
      buf += chunk.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl === -1) return;
      clearTimeout(timer);
      const line = buf.slice(0, nl).trim();
      socket.end();
      try {
        const res = JSON.parse(line);
        if (res.ok) resolve(res.result);
        else reject(new Error(res.error || 'AI ROOM daemon error'));
      } catch (err) {
        reject(err);
      }
    });
  });
}

function writeMessage(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

async function handleRequest(msg) {
  const { id, method, params } = msg || {};
  if (!method) return;
  // Notifications have no id and expect no reply.
  if (id === undefined || id === null) return;

  if (method === 'initialize') {
    const protocolVersion = typeof params?.protocolVersion === 'string' ? params.protocolVersion : '2024-11-05';
    writeMessage({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'ai-room-mcp-bridge', version: '0.5.0' },
      },
    });
    return;
  }

  if (method === 'ping') {
    writeMessage({ jsonrpc: '2.0', id, result: {} });
    return;
  }

  if (method === 'tools/list') {
    writeMessage({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    return;
  }

  if (method === 'tools/call') {
    const name = String(params?.name || '');
    const args = (params?.arguments && typeof params.arguments === 'object') ? params.arguments : {};
    try {
      if(GRANT){
        const result=await callDaemon('worker.tool',{token:GRANT,name,args});
        writeMessage({jsonrpc:'2.0',id,result:{isError:!result.ok,content:[{type:'text',text:result.ok?result.content:result.code}]}});
        return;
      }
      if (name === 'report_progress') {
        const text = String(args.text || '').trim();
        if (!text) throw new Error('report_progress requires non-empty text');
        const percent = typeof args.percent === 'number' && Number.isFinite(args.percent)
          ? Math.max(0, Math.min(100, Math.round(args.percent)))
          : undefined;
        await callDaemon('session.reportProgress', { sessionId: SESSION_ID, text, percent });
        writeMessage({
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: JSON.stringify({ recorded: true, text, percent: percent ?? null }) }] },
        });
        return;
      }
      if (name === 'complete_task') {
        const summary = String(args.summary || '').trim();
        if (!summary) throw new Error('complete_task requires non-empty summary');
        const artifacts = Array.isArray(args.artifacts) ? args.artifacts.map(String) : [];
        const status = args.status === 'blocked' ? 'blocked' : 'done';
        await callDaemon('session.completeTask', { sessionId: SESSION_ID, summary, artifacts, status });
        writeMessage({
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: JSON.stringify({ completed: true, status, artifacts }) }] },
        });
        return;
      }
      writeMessage({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Unknown tool: ${name}` },
      });
    } catch (error) {
      writeMessage({
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
        },
      });
    }
    return;
  }

  writeMessage({
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${method}` },
  });
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  buffer += chunk;
  let nl = buffer.indexOf('\n');
  while (nl !== -1) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (line) {
      try {
        void handleRequest(JSON.parse(line));
      } catch {
        // ignore malformed input lines
      }
    }
    nl = buffer.indexOf('\n');
  }
});
process.stdin.on('end', () => process.exit(0));
