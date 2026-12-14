import assert from 'node:assert/strict';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AiRoomService } from '@ai-room/runtime';

test('lead character and default workspace survive a restart and can be cleared', async t => {
  const db = mkdtempDisposableSync(join(tmpdir(), 'airoom-prefs-data-'));
  const project = mkdtempDisposableSync(join(tmpdir(), 'airoom-prefs-ws-'));
  let service = new AiRoomService({ dataDir: db.path, useKeychain: false });
  t.after(async () => { await service.close(); db.remove(); project.remove(); });

  const fresh = service.getAppPreferences();
  assert.equal(fresh.leadCharId, null, 'nothing saved yet');
  assert.equal(fresh.selectedWorkspaceId, null);

  const workspace = service.registerWorkspace(project.path);
  const saved = service.updateAppPreferences({ leadCharId: 'gemini', selectedWorkspaceId: workspace.id, showTelemetry: false });
  assert.equal(saved.leadCharId, 'gemini');
  assert.equal(saved.selectedWorkspaceId, workspace.id);
  assert.equal(saved.showTelemetry, false);

  // An unrelated patch keeps both; a wrong type is ignored instead of overwriting.
  service.updateAppPreferences({ sendKey: 'cmd_enter' });
  service.updateAppPreferences({ leadCharId: 42, selectedWorkspaceId: { id: 'x' } } as never);

  await service.close();
  service = new AiRoomService({ dataDir: db.path, useKeychain: false });
  const restarted = service.getAppPreferences();
  assert.equal(restarted.leadCharId, 'gemini');
  assert.equal(restarted.selectedWorkspaceId, workspace.id);
  assert.equal(restarted.sendKey, 'cmd_enter');

  const cleared = service.updateAppPreferences({ leadCharId: null, selectedWorkspaceId: null });
  assert.equal(cleared.leadCharId, null);
  assert.equal(cleared.selectedWorkspaceId, null);
  assert.equal(service.getAppPreferences().leadCharId, null);
});
