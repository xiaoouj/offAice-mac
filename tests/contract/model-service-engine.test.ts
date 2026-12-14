import assert from 'node:assert/strict';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AiRoomService } from '@ai-room/runtime';

const GATEWAY = 'http://127.0.0.1:9/v1';

function newService(t: import('node:test').TestContext) {
  const db = mkdtempDisposableSync(join(tmpdir(), 'airoom-service-data-'));
  const service = new AiRoomService({ dataDir: db.path, useKeychain: false });
  t.after(async () => { await service.close(); db.remove(); });
  return service;
}

test('saving a service keeps its own engine without touching the global default', async t => {
  const service = newService(t);
  assert.equal(service.getDefaultEngine(), 'builtin-pi');

  service.configureProvider({
    provider: 'openai', serviceId: 'gateway', serviceName: 'Gateway', modelId: 'gpt-4.1-mini',
    apiKey: 'sk-synthetic-test-key-0001', baseUrl: GATEWAY, engine: 'builtin-vercel', generation: { apiFormat: 'chat' },
  });
  assert.equal(service.getDefaultEngine(), 'builtin-pi', 'global default is untouched');
  const listed = service.listProviderProfiles();
  assert.equal(listed.defaultEngine, 'builtin-pi');
  assert.equal(listed.activeEngine, 'builtin-vercel');
  assert.equal(listed.services.gateway.engine, 'builtin-vercel');

  const project = mkdtempDisposableSync(join(tmpdir(), 'airoom-service-ws-'));
  t.after(() => project.remove());
  const workspace = service.registerWorkspace(project.path);
  const session = service.createSession({ prompt: 'hello', workspaceId: workspace.id, mode: 'manual' }).session;
  assert.equal(session.engine, 'builtin-vercel', 'a new session follows the service in use');

  service.configureProvider({
    provider: 'openai', serviceId: 'pi-gateway', activate: false, modelId: 'gpt-4.1-mini', apiKey: 'sk-synthetic-test-key-0001',
    baseUrl: GATEWAY, engine: 'builtin-pi', generation: { apiFormat: 'chat' },
  });
  assert.equal(service.listProviderProfiles().activeService, 'gateway', 'saving a second engine leaves the default connection intact');
  assert.equal(service.getSessionDetail(session.id)?.session.serviceId, 'gateway');
  assert.throws(() => service.configureSession(session.id, { engine: 'pi', serviceId: 'gateway' }), /不匹配/);
  assert.equal(service.configureSession(session.id, { engine: 'pi', serviceId: 'pi-gateway' }).session.serviceId, 'pi-gateway');

  service.setDefaultEngine('builtin-vercel');
  assert.equal(service.listProviderProfiles().services.gateway.engine, 'builtin-vercel', 'the switch keeps the service in step');
  service.setDefaultEngine('builtin-pi');
  assert.equal(service.listProviderProfiles().activeEngine, 'builtin-pi');
});

test('removing a service forgets its keys and falls back to the next service, then to demo', async t => {
  const service = newService(t);
  const secrets = service.storage.secrets;
  for (const [id, model] of [['svc-a', 'model-a'], ['svc-b', 'model-b']] as const) {
    service.configureProvider({
      provider: 'openai', serviceId: id, serviceName: id.toUpperCase(), modelId: model,
      apiKey: `sk-synthetic-${id}-key-0001`, baseUrl: GATEWAY, engine: 'builtin-vercel', generation: { apiFormat: 'chat' },
    });
  }
  assert.equal(service.listProviderProfiles().activeService, 'svc-b');
  assert.ok(secrets.get(`service:svc-a:openai:${GATEWAY}`));
  assert.ok(secrets.get(`service:svc-b:openai:${GATEWAY}`));

  const first = service.removeModelService('svc-b');
  assert.equal(first.activeProvider, 'openai');
  assert.equal(first.activeService, 'svc-a');
  assert.equal(secrets.get(`service:svc-b:openai:${GATEWAY}`), undefined, 'deleted service loses its key');
  assert.equal(secrets.get('provider:openai:apiKey'), secrets.get(`service:svc-a:openai:${GATEWAY}`), 'the fallback connection uses its own key');
  assert.equal(service.listProviderProfiles().profiles.find(p => p.provider === 'openai')?.modelId, 'model-a');

  const second = service.removeModelService('svc-a');
  assert.equal(second.activeProvider, 'demo');
  assert.equal(secrets.get(`service:svc-a:openai:${GATEWAY}`), undefined);
  assert.equal(secrets.get('provider:openai:apiKey'), undefined);
  assert.equal(service.listProviderProfiles().activeProvider, 'demo');
  assert.throws(() => service.removeModelService('svc-a'), /无需删除/);
});
