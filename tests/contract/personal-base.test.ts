import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { AiRoomService, dispatchRpc } from '@ai-room/runtime';
import {
  htmlToReadableText,
  isBlockedNetworkHost,
  parseBingRss,
  parseDuckDuckGoHtml,
  validateNetworkUrl,
} from '@ai-room/tools';
import { providerFixture, testModels, type FixtureReply } from './provider-fixture.ts';

function tempRoot(prefix = 'ai-room-base-') {
  const root = mkdtempSync(join(tmpdir(), prefix));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function writeTestMcpServer(scriptPath: string) {
  writeFileSync(scriptPath, `#!/usr/bin/env node
import { createInterface } from 'node:readline';
const write = obj => process.stdout.write(JSON.stringify(obj) + '\\n');
for await (const line of createInterface({ input: process.stdin })) {
  const trimmed = line.trim();
  if (!trimmed) continue;
  const msg = JSON.parse(trimmed);
  const { id, method, params } = msg;
  if (id === undefined || id === null) continue;
  if (method === 'initialize') {
    write({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: params?.protocolVersion || '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'demo-mcp', version: '1.0.0' },
      },
    });
  } else if (method === 'tools/list') {
    write({
      jsonrpc: '2.0',
      id,
      result: {
        tools: [{
          name: 'ping_echo',
          description: 'Echo text with prefix from custom MCP server',
          inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false },
        }],
      },
    });
  } else if (method === 'tools/call' && params?.name === 'ping_echo') {
    const val = String(params?.arguments?.text || '');
    write({
      jsonrpc: '2.0',
      id,
      result: { content: [{ type: 'text', text: 'MCP_PONG:' + val + ':' + (process.env.DEMO_MCP_TOKEN || '') }] },
    });
  } else {
    write({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
  }
}
`, 'utf8');
  chmodSync(scriptPath, 0o755);
}

test('web-tools: SSRF guard blocks loopback/private/file hosts and enforces domain policies', () => {
  for (const host of ['localhost', 'api.localhost', 'printer.local', 'db.internal', '127.0.0.1', '10.0.0.8', '172.16.5.1', '192.168.1.10', '169.254.169.254', '::1', '[::ffff:127.0.0.1]']) {
    assert.equal(isBlockedNetworkHost(host), true, `expected ${host} to be blocked`);
  }
  assert.equal(isBlockedNetworkHost('example.com'), false);

  const settings = {
    enabled: true,
    searchProvider: 'auto' as const,
    customSearchEndpoint: '',
    proxyUrl: '',
    allowedDomains: ['docs.python.org', 'github.com'],
    blockedDomains: ['evil.github.com'],
    requireFetchApproval: false,
    timeoutMs: 15_000,
    maxFetchBytes: 512 * 1024,
  };

  assert.throws(() => validateNetworkUrl('file:///etc/passwd', settings), /http/);
  assert.throws(() => validateNetworkUrl('http://127.0.0.1:8080/secret', settings), /内网或本机/);
  assert.throws(() => validateNetworkUrl('https://evil.github.com/test', settings), /黑名单/);
  assert.throws(() => validateNetworkUrl('https://example.org/docs', settings), /白名单/);
  assert.equal(validateNetworkUrl('https://docs.python.org/3/', settings).hostname, 'docs.python.org');
});

test('web-tools: parsers extract Bing RSS, DuckDuckGo HTML redirects, and clean readable HTML text', () => {
  const rss = `<?xml version="1.0"?><rss><channel>
    <item><title>AI ROOM &amp; Docs</title><link>https://example.com/a</link><description>&lt;b&gt;Snippet&lt;/b&gt; line</description></item>
  </channel></rss>`;
  const bing = parseBingRss(rss, 5);
  assert.equal(bing.length, 1);
  assert.equal(bing[0].title, 'AI ROOM & Docs');
  assert.equal(bing[0].url, 'https://example.com/a');
  assert.equal(bing[0].snippet, 'Snippet line');

  const ddg = `<div class="result"><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fguide">Guide Page</a><a class="result__snippet">Useful guide snippet</a></div>`;
  const ddgItems = parseDuckDuckGoHtml(ddg, 5);
  assert.equal(ddgItems.length, 1);
  assert.equal(ddgItems[0].url, 'https://example.org/guide');
  assert.equal(ddgItems[0].snippet, 'Useful guide snippet');

  const text = htmlToReadableText('<html><head><style>.x{}</style><script>alert(1)</script></head><body><h1>Title</h1><p>Hello &amp; world</p></body></html>');
  assert.equal(text, 'Title\nHello & world');
});

test('Personal Agent base: web_search, fetch_url, read_skill, and save_memory work even without a workspace, and persist across restarts', { timeout: 20_000 }, async (t: TestContext) => {
  const { root, cleanup } = tempRoot('ai-room-base-web-');
  t.after(cleanup);
  const dataDir = join(root, 'data');
  const skillDir = join(dataDir, 'skills', 'code-review');
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(join(skillDir, 'SKILL.md'), `---\nname: Code Review Guide\ndescription: Checklist for reviewing diffs carefully.\n---\n# Checklist\n1. Verify edge cases.\n`, 'utf8');

  const gateway = await providerFixture('openai', [
    { tool: 'web_search', input: { query: 'typescript 5.8 release' } },
    { tool: 'fetch_url', input: { url: 'https://example.com/release-notes' } },
    { tool: 'read_skill', input: { skill: 'code-review' } },
    { tool: 'save_memory', input: { entry: 'Prefer concise Chinese answers', mode: 'append' } },
    { text: '已查到资料并记住偏好。' },
    { text: '第二轮已带入记忆。' },
  ] satisfies FixtureReply[]);
  t.after(async () => { await gateway.close(); });

  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes('bing.com/search')) {
      return new Response(`<rss><channel><item><title>TS 5.8 Notes</title><link>https://example.com/release-notes</link><description>Official notes</description></item></channel></rss>`, {
        status: 200, headers: { 'content-type': 'application/xml' },
      });
    }
    if (url === 'https://example.com/release-notes') {
      return new Response(`<html><body><h1>TS 5.8</h1><p>Clean syntax improvements.</p></body></html>`, {
        status: 200, headers: { 'content-type': 'text/html' },
      });
    }
    return new Response('not found', { status: 404 });
  };

  const openService = () => new AiRoomService({ dataDir, useKeychain: false, fetchImpl });
  let service = openService();
  service.configureProvider({
    provider: 'openai',
    baseUrl: gateway.baseUrl,
    modelId: testModels.openai,
    apiKey: 'synthetic-r01-key',
    defaultEngine: 'builtin-vercel',
  });

  // Home Personal Agent session WITHOUT binding any workspace directory!
  const created = service.createSession({ prompt: '帮我查一下 TS 5.8 并记住用中文回答', origin: 'personal' });
  const idle = async () => {
    for (let i = 0; i < 300; i++) {
      await wait(20);
      if (service.activeRunCount === 0) return;
    }
    throw new Error('timeout');
  };
  await idle();

  const detail = service.getSessionDetail(created.session.id)!;
  assert.equal(detail.session.status, 'done');
  assert.equal(detail.session.outputText, '已查到资料并记住偏好。');
  assert.match(service.getPersonalMemory().content, /Prefer concise Chinese answers/);

  const firstBody = JSON.stringify(gateway.bodies[0]);
  assert.match(firstBody, /web_search/);
  assert.match(firstBody, /fetch_url/);
  assert.match(firstBody, /read_skill/);
  assert.match(firstBody, /save_memory/);
  assert.match(firstBody, /Code Review Guide/);

  const toolTranscript = JSON.stringify(gateway.bodies[4]);
  assert.match(toolTranscript, /TS 5\.8 Notes/);
  assert.match(toolTranscript, /Clean syntax improvements/);
  assert.match(toolTranscript, /Verify edge cases/);

  // Restart service and verify network/memory/skill settings persist & next turn injects <personal_memory>
  await service.close();
  service = openService();
  t.after(async () => { await service.close(); });

  assert.match(service.getPersonalMemory().content, /Prefer concise Chinese answers/);
  service.sendChatMessage({ sessionId: created.session.id, content: '下一轮测试记忆' });
  await idle();
  const resumedBody = JSON.stringify(gateway.bodies[5]);
  assert.match(resumedBody, /<personal_memory>[\s\S]*Prefer concise Chinese answers/);

  // Disabling skill via RPC hides it from listSkills enabled flags
  const rpcMeta = { socketPath: '', httpUrl: null, startedAt: Date.now() };
  const toggled = await dispatchRpc(service, 'skills.toggle', { skillId: 'code-review', enabled: false }, rpcMeta) as Array<{ id: string; enabled: boolean }>;
  assert.equal(toggled.find(s => s.id === 'code-review')?.enabled, false);

  // Room & worker sessions remain strictly isolated from personal base tools & memory
  const roomReplyGateway = await providerFixture('openai', [{ text: '房间回复' }]);
  t.after(async () => { await roomReplyGateway.close(); });
  service.configureProvider({ provider: 'openai', baseUrl: roomReplyGateway.baseUrl, modelId: testModels.openai, apiKey: 'synthetic-r01-key', defaultEngine: 'builtin-vercel' });
  service.startRoom('roundtable', '纯文本讨论', 'opus', ['gemini']);
  await idle();
  const roomBody = JSON.stringify(roomReplyGateway.bodies[0]);
  assert.doesNotMatch(roomBody, /web_search/);
  assert.doesNotMatch(roomBody, /save_memory/);
  assert.doesNotMatch(roomBody, /<personal_memory>/);
});

test('Personal Agent base: user MCP server executes dynamically via PiRunner and RPC enforces validation', { timeout: 25_000 }, async (t: TestContext) => {
  const { root, cleanup } = tempRoot('ai-room-base-mcp-');
  t.after(cleanup);
  const dataDir = join(root, 'data');
  const wsDir = join(root, 'ws');
  mkdirSync(wsDir, { recursive: true });
  const mcpScript = join(root, 'demo-mcp.mjs');
  writeTestMcpServer(mcpScript);

  const gateway = await providerFixture('openai', [
    { tool: 'mcp__demo_mcp__ping_echo', input: { text: 'hello-world' } },
    { text: 'MCP 工具调用成功！' },
  ]);
  t.after(async () => { await gateway.close(); });

  const service = new AiRoomService({ dataDir, useKeychain: false });
  t.after(async () => { await service.close(); });

  const rpcMeta = { socketPath: '', httpUrl: null, startedAt: Date.now() };

  // Reject reserved name & invalid URL
  await assert.rejects(
    dispatchRpc(service, 'mcp.save', { name: 'ai-room', transport: 'stdio', command: 'echo' }, rpcMeta),
    /保留名/,
  );
  await assert.rejects(
    dispatchRpc(service, 'settings.updateNetwork', { proxyUrl: 'ftp://bad.local' }, rpcMeta),
    /http/,
  );

  // Register valid stdio MCP server via RPC
  const saved = await dispatchRpc(service, 'mcp.save', {
    name: 'demo-mcp',
    transport: 'stdio',
    command: process.execPath,
    args: [mcpScript],
    env: { DEMO_MCP_TOKEN: 'ok-77' },
    enabled: true,
  }, rpcMeta) as Array<{ id: string; name: string; enabled: boolean }>;
  assert.equal(saved.length, 1);
  assert.equal(saved[0].name, 'demo-mcp');

  service.configureProvider({
    provider: 'openai',
    baseUrl: gateway.baseUrl,
    modelId: testModels.openai,
    apiKey: 'synthetic-r01-key',
    defaultEngine: 'pi',
  });

  const ws = service.registerWorkspace(wsDir, { displayName: 'MCP Workspace' });
  const created = service.createSession({
    workspaceId: ws.id,
    origin: 'personal',
    prompt: '请调用 ping_echo 工具测试 MCP',
    engine: 'pi',
  });

  for (let i = 0; i < 400; i++) {
    await wait(25);
    if (service.activeRunCount === 0) break;
  }

  const detail = service.getSessionDetail(created.session.id)!;
  assert.equal(detail.session.status, 'done');
  assert.equal(detail.session.outputText, 'MCP 工具调用成功！');
  const secondBody = JSON.stringify(gateway.bodies[1]);
  assert.match(secondBody, /MCP_PONG:hello-world:ok-77/);
});
