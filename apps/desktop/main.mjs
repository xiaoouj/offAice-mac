import fs from 'node:fs';
import { runtimeRequest, subscribeToRuntime } from './local-ipc.mjs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, Menu, net, Notification, protocol, shell } from 'electron';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');
const cliEntry = path.join(repoRoot, 'apps/cli/src/index.ts');

function getDataDir() {
  return path.resolve(process.env.AI_ROOM_DATA_DIR || path.join(os.homedir(), '.ai-room'));
}

function findNodeBinary() {
  if (app.isPackaged) return path.join(process.resourcesPath, 'node');
  const candidates = [
    process.env.AI_ROOM_NODE_BIN,
    path.join(os.homedir(), '.local/bin/node'),
    '/opt/homebrew/bin/node',
    '/usr/local/bin/node',
    'node',
  ].filter(Boolean);
  for (const bin of candidates) {
    if (bin === 'node') return bin;
    if (fs.existsSync(bin)) return bin;
  }
  return 'node';
}

function readRuntimeMeta(dataDir) {
  const metaPath = path.join(dataDir, 'runtime.json');
  if (!fs.existsSync(metaPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  } catch {
    return null;
  }
}

async function probeIpcSocket(socketPath, timeoutMs = 1000) {
  if (!socketPath) return null;
  try {
    return await runtimeRequest(socketPath, 'daemon.status', {}, timeoutMs);
  } catch {
    return null;
  }
}

const studioUrl = 'airoom://studio/';
protocol.registerSchemesAsPrivileged([{
  scheme: 'airoom', privileges: { standard: true, secure: true, supportFetchAPI: true },
}]);

const rendererMethods = new Set([
  'daemon.status', 'environment.cliStatus', 'workspace.list', 'workspace.permissionInfo', 'workspace.remove', 'workspace.files', 'workspace.read', 'workspace.git',
  'station.models', 'provider.list', 'provider.configure', 'provider.test', 'provider.models', 'provider.setEngine', 'provider.removeService',
  'role.list', 'role.get', 'role.configure',
  'team.start', 'team.reply', 'team.approve', 'team.retry', 'session.list', 'session.projectBoard', 'session.sync', 'session.get', 'session.create', 'session.configure', 'session.approvePlan', 'session.subtask.create', 'session.subtask.configure', 'session.subtask.run',
  'session.attachWorkspace', 'room.plan', 'room.state', 'room.start', 'room.reveal', 'room.summarize',
  'session.pause', 'session.resume', 'session.cancel', 'session.note', 'session.sendMessage', 'session.direct', 'session.pendingDirectives', 'session.replaceDirectives',
  'session.compact', 'session.savePhaseSummary', 'session.continue', 'session.acceptDeskResult',
  'session.rename', 'session.pin', 'session.move', 'session.archive', 'session.delete', 'session.restore', 'session.purge', 'session.setPermission', 'session.permissionInfo',
  'trash.list', 'trash.clear',
  'handoff.accept', 'handoff.return', 'changeset.list', 'changeset.approve', 'changeset.reject', 'changeset.rebase',
  'checkpoint.list', 'checkpoint.undo',
  'dispatch.create', 'dispatch.recheck', 'dispatch.list', 'dispatch.cancel', 'dispatch.accept', 'dispatch.plan', 'dispatch.land', 'dispatch.rework',
  'command.list', 'command.approve', 'command.reject', 'settings.getHarness', 'settings.updateHarness',
  'settings.getApp', 'settings.updateApp', 'settings.getCustomAcp', 'settings.updateCustomAcp',
  'settings.getNetwork', 'settings.updateNetwork', 'mcp.list', 'mcp.save', 'mcp.toggle', 'mcp.remove',
  'skills.list', 'skills.toggle', 'skills.setDirs', 'memory.get', 'memory.update',
  'character.config', 'character.setRoster', 'character.uploadArt', 'character.resetArt',
  'character.saveCustom', 'character.deleteCustom', 'character.setReasoningEffort',
]);

function isStudioUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'airoom:' && url.host === 'studio' && !url.username && !url.password;
  } catch {
    return false;
  }
}

function validSender(event) {
  return mainWindow && event.sender === mainWindow.webContents &&
    event.senderFrame === event.sender.mainFrame && isStudioUrl(event.senderFrame.url);
}

function serveStudio(dataDir) {
  const studioRoot = path.join(repoRoot, 'apps/studio');
  const assetRoot = path.resolve(repoRoot, '../AI ROOM 网页原型/assets');
  const publicFiles = new Set(['index.html', 'style.css', 'harness.css', 'pixel-office.js', 'workbench.js', 'app.js']);
  function findAsset(root, name) {
    try {
      const candidate = fs.realpathSync(path.join(root, name));
      const relative = path.relative(fs.realpathSync(root), candidate);
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || !fs.statSync(candidate).isFile()) return null;
      return candidate;
    } catch {
      return null;
    }
  }
  protocol.handle('airoom', async request => {
    if (!isStudioUrl(request.url) || request.method !== 'GET') return new Response(null, { status: 404 });
    const name = new URL(request.url).pathname.slice(1) || 'index.html';
    let file = null;
    if (publicFiles.has(name)) file = findAsset(studioRoot, name);
    if (/^assets\/[a-zA-Z0-9_./-]+$/.test(name)) {
      file = findAsset(path.join(studioRoot, 'assets'), name.slice(7)) || findAsset(assetRoot, name.slice(7));
    }
    if (/^custom-art\/[a-zA-Z0-9_.-]+$/.test(name)) {
      file = findAsset(path.join(dataDir, 'custom-art'), name.slice(11));
    }
    if (!file) return new Response(null, { status: 404 });
    const response = await net.fetch(pathToFileURL(file).href);
    if (name !== 'index.html') return response;
    const headers = new Headers(response.headers);
    headers.set('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    return new Response(response.body, { status: response.status, headers });
  });
}

async function ensureDaemonRunning(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });

  // 1. Try attaching to an already running standalone daemon (V0.5 P5)
  const existing = readRuntimeMeta(dataDir);
  if (existing?.socketPath) {
    const status = await probeIpcSocket(existing.socketPath);
    if (status?.socketPath) {
      return {
        httpUrl: status.httpUrl,
        socketPath: status.socketPath,
        pid: status.pid,
        attachedExisting: true,
      };
    }
  }

  // 2. Spawn detached standalone Node 24 daemon so closing Desktop does NOT kill running sessions
  const nodeBin = findNodeBinary();
  const logPath = path.join(dataDir, 'daemon.log');
  const logFd = fs.openSync(logPath, 'a');

  const child = spawn(nodeBin, [cliEntry, 'daemon', 'start', '--no-http', '--data-dir', dataDir], {
    cwd: repoRoot,
    detached: true,
    stdio: ['ignore', logFd, logFd],
    env: {
      ...process.env,
      AI_ROOM_DAEMON_STANDALONE: '1',
    },
  });
  let spawnError;
  child.once('error', error => { spawnError = error; });
  child.unref();
  fs.closeSync(logFd);

  // 3. Wait for the owner's local Runtime socket.
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 150));
    if (spawnError) throw spawnError;
    const meta = readRuntimeMeta(dataDir);
    if (meta?.socketPath) {
      const status = await probeIpcSocket(meta.socketPath, 600);
      if (status?.socketPath) {
        return {
          httpUrl: status.httpUrl,
          socketPath: status.socketPath,
          pid: status.pid,
          attachedExisting: false,
        };
      }
    }
  }

  throw new Error(`AI ROOM 本地守护进程启动超时，请查看日志：${logPath}`);
}

let mainWindow = null;
let daemonInfo = null;

function createAppMenu(dataDir) {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac
      ? [
          {
            label: 'AI ROOM',
            submenu: [
              { role: 'about', label: '关于 AI ROOM' },
              { type: 'separator' },
              {
                label: '仅关闭桌面窗口（保持后台任务运行）',
                accelerator: 'CmdOrCtrl+W',
                click: () => mainWindow?.close(),
              },
              {
                label: '退出并停止后台守护进程',
                click: async () => {
                  if (daemonInfo?.socketPath) {
                    try { await runtimeRequest(daemonInfo.socketPath, 'daemon.shutdown'); } catch {}
                  }
                  setTimeout(() => app.quit(), 150);
                },
              },
              { type: 'separator' },
              { role: 'quit', label: '退出桌面端（后台内核继续运行）' },
            ],
          },
        ]
      : []),
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload', label: '刷新界面' },
        { role: 'toggleDevTools', label: '开发者工具' },
        { type: 'separator' },
        { role: 'resetZoom', label: '重置缩放' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        {
          label: '打开本地数据目录 (~/.ai-room)',
          click: () => shell.openPath(dataDir),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  const isMac = process.platform === 'darwin';
  const win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 920,
    minHeight: 620,
    backgroundColor: '#f7f7f8',
    title: 'AI ROOM',
    ...(isMac
      ? {
          titleBarStyle: 'hiddenInset',
          trafficLightPosition: { x: 16, y: 18 },
        }
      : {
          frame: true,
          autoHideMenuBar: true,
        }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!isStudioUrl(url)) event.preventDefault();
  });
  win.webContents.on('will-attach-webview', event => event.preventDefault());
  let unsubscribe;
  const send = (channel, value) => {
    if (!win.isDestroyed() && isStudioUrl(win.webContents.getURL())) win.webContents.send(channel, value);
  };
  win.webContents.on('did-finish-load', () => {
    unsubscribe?.();
    unsubscribe = subscribeToRuntime(daemonInfo.socketPath,
      update => send('airoom:runtime-event', update),
      connected => send('airoom:runtime-status', connected));
  });
  win.loadURL(studioUrl);
  win.on('closed', () => {
    unsubscribe?.();
    mainWindow = null;
  });
  return win;
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    const dataDir = getDataDir();
    createAppMenu(dataDir);

    serveStudio(dataDir);
    ipcMain.handle('airoom:rpc', (event, method, params) => {
      if (!validSender(event) || !rendererMethods.has(method) || !daemonInfo?.socketPath) {
        throw new Error('此桌面请求未获授权');
      }
      if (params != null && (typeof params !== 'object' || Array.isArray(params))) {
        throw new Error('无效的桌面请求参数');
      }
      return runtimeRequest(daemonInfo.socketPath, method, params ?? {}, method === 'station.models' || method === 'provider.test' || method === 'provider.models' ? 35_000 : undefined);
    });

    ipcMain.handle('airoom:notify', (_event, title, body) => {
      try {
        if (Notification.isSupported && Notification.isSupported()) {
          new Notification({ title: String(title || 'AI ROOM'), body: String(body || '') }).show();
        }
        return true;
      } catch {
        return false;
      }
    });
    ipcMain.handle('airoom:pick-workspace', async event => {
      if (!validSender(event) || !daemonInfo?.socketPath) throw new Error('此桌面请求未获授权');
      const result = await dialog.showOpenDialog(mainWindow, {
        title: '选择 AI ROOM 共享工作区目录',
        buttonLabel: '授权此目录（默认只读）',
        properties: ['openDirectory'],
      });
      if (result.canceled || !result.filePaths.length) return null;
      return runtimeRequest(daemonInfo.socketPath, 'workspace.register', { path: result.filePaths[0] });
    });

    ipcMain.handle('airoom:reveal-workspace', async (event, workspaceId) => {
      if (!validSender(event) || !daemonInfo?.socketPath || typeof workspaceId !== 'string') {
        throw new Error('此桌面请求未获授权');
      }
      const workspaces = await runtimeRequest(daemonInfo.socketPath, 'workspace.list');
      const workspace = workspaces.find(row => row.id === workspaceId);
      if (!workspace) return false;
      return (await shell.openPath(workspace.realPath)) === '';
    });

    try {
      daemonInfo = await ensureDaemonRunning(dataDir);
      mainWindow = createWindow();
      if (process.env.AI_ROOM_SMOKE_TEST === '1') {
        mainWindow.webContents.once('did-finish-load', () => {
          console.log(JSON.stringify({ smoke: 'desktop_loaded', ...daemonInfo }));
          setTimeout(() => app.quit(), 300);
        });
      }
    } catch (err) {
      dialog.showErrorBox('AI ROOM 启动失败', err instanceof Error ? err.message : String(err));
      app.quit();
    }
  });

  app.on('activate', async () => {
    if (!mainWindow && daemonInfo?.socketPath) {
      mainWindow = createWindow();
    }
  });

  app.on('window-all-closed', () => {
    // Closing desktop leaves the standalone daemon running so CLI / background runs continue!
    if (process.platform !== 'darwin' || process.env.AI_ROOM_SMOKE_TEST === '1') {
      app.quit();
    }
  });
}
