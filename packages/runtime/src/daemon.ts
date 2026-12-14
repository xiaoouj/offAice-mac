import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { defaultDataDir, dispatchRpc, ipcEndpointFor, LocalIpcServer } from './ipc.ts';
import { AiRoomService } from './service.ts';

export interface StartDaemonOptions {
  readonly dataDir?: string;
  readonly socketPath?: string;
  readonly httpPort?: number; // 0 = random loopback port, undefined = default 4318
  readonly enableHttp?: boolean;
  readonly studioDir?: string;
  readonly assetsDir?: string;
  readonly useKeychain?: boolean;
  readonly demoStepDelayMs?: number;
}

export interface RunningDaemon {
  readonly service: AiRoomService;
  readonly socketPath: string;
  readonly httpUrl: string | null;
  readonly csrfToken: string;
  close(): Promise<void>;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
};

export async function startDaemon(options: StartDaemonOptions = {}): Promise<RunningDaemon> {
  const dataDir = path.resolve(options.dataDir ?? defaultDataDir());
  const socketPath = options.socketPath ?? ipcEndpointFor(dataDir);
  const startedAt = Date.now();
  const csrfToken = crypto.randomBytes(24).toString('hex');

  const service = new AiRoomService({
    dataDir,
    useKeychain: options.useKeychain ?? false,
    demoStepDelayMs: options.demoStepDelayMs,
  });

  let httpServer: http.Server | null = null;
  let httpUrl: string | null = null;
  const sseClients = new Set<http.ServerResponse>();

  const runtimeMetaPath = path.join(dataDir, 'runtime.json');

  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    for (const res of sseClients) {
      try {
        res.end();
      } catch {
        // Ignore
      }
    }
    sseClients.clear();
    if (httpServer) {
      await new Promise<void>(resolve => httpServer!.close(() => resolve()));
    }
    await ipcServer.close();
    await service.close();
    if (fs.existsSync(runtimeMetaPath)) {
      try {
        fs.unlinkSync(runtimeMetaPath);
      } catch {
        // Ignore
      }
    }
  };

  const ipcServer = new LocalIpcServer(service, {
    socketPath,
    onShutdown: () => {
      void close().then(() => {
        if (process.env.AI_ROOM_DAEMON_STANDALONE === '1') process.exit(0);
      });
    },
  });
  await ipcServer.start();

  const unsubscribe = service.subscribe(update => {
    const payload = `data: ${JSON.stringify(update)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(payload);
      } catch {
        sseClients.delete(res);
      }
    }
  });

  const wrappedClose = async () => {
    unsubscribe();
    await close();
  };

  if (options.enableHttp !== false) {
    httpServer = http.createServer(async (req, res) => {
      if (!httpUrl || req.headers.host !== new URL(httpUrl).host) {
        res.writeHead(403).end();
        return;
      }
      const url = new URL(req.url || '/', 'http://127.0.0.1');

      if (url.pathname === '/api/events' && req.method === 'GET') {
        if (url.searchParams.get('token') !== csrfToken) {
          res.writeHead(403, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'Forbidden' }));
          return;
        }
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        });
        res.write('event: connected\ndata: {"ok":true}\n\n');
        sseClients.add(res);
        req.on('close', () => sseClients.delete(res));
        return;
      }

      if (url.pathname === '/api/rpc' && req.method === 'POST') {
        if (req.headers['x-airoom-token'] !== csrfToken) {
          res.writeHead(403, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: { code: 'forbidden', message: 'Invalid CSRF token' } }));
          return;
        }
        try {
          const chunks: Buffer[] = [];
          for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as {
            method?: string;
            params?: Record<string, unknown>;
          };
          const result = await dispatchRpc(service, String(body.method || ''), body.params ?? {}, {
            socketPath,
            httpUrl,
            startedAt,
            requestShutdown: () => void wrappedClose(),
          });
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: true, result }));
        } catch (err) {
          res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
          res.end(
            JSON.stringify({
              ok: false,
              error: { code: 'rpc_error', message: err instanceof Error ? err.message : String(err) },
            }),
          );
        }
        return;
      }

      // Serve user-uploaded custom character art from dataDir/custom-art
      if (url.pathname.startsWith('/custom-art/') && req.method === 'GET') {
        const filename = url.pathname.slice('/custom-art/'.length);
        if (/^[a-zA-Z0-9._-]+$/.test(filename)) {
          const candidate = path.join(dataDir, 'custom-art', filename);
          if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            const ext = path.extname(candidate).toLowerCase();
            res.writeHead(200, { 'content-type': MIME_TYPES[ext] || 'application/octet-stream', 'cache-control': 'public, max-age=3600' });
            fs.createReadStream(candidate).pipe(res);
            return;
          }
        }
        res.writeHead(404);
        res.end();
        return;
      }

      // Serve Studio static UI if configured
      if (options.studioDir && req.method === 'GET') {
        const cleanPath = url.pathname === '/' ? '/index.html' : url.pathname;
        let filePath: string | null = null;
        if (cleanPath.startsWith('/assets/')) {
          const rel = cleanPath.slice('/assets/'.length);
          if (!rel.includes('..') && !rel.includes('\0')) {
            const studioCandidate = path.join(options.studioDir, 'assets', rel);
            if (fs.existsSync(studioCandidate) && fs.statSync(studioCandidate).isFile()) {
              filePath = studioCandidate;
            } else if (options.assetsDir) {
              const fallback = path.join(options.assetsDir, rel);
              if (fs.existsSync(fallback) && fs.statSync(fallback).isFile()) filePath = fallback;
            }
          }
        } else {
          const rel = cleanPath.replace(/^\/+/, '');
          if (!rel.includes('..') && !rel.includes('\0')) {
            const candidate = path.join(options.studioDir, rel);
            if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) filePath = candidate;
          }
        }
        if (filePath) {
          const ext = path.extname(filePath).toLowerCase();
          const mime = MIME_TYPES[ext] || 'application/octet-stream';
          if (ext === '.html') {
            const html = fs
              .readFileSync(filePath, 'utf8')
              .replace('__AI_ROOM_CSRF_TOKEN__', csrfToken);
            res.writeHead(200, { 'content-type': mime, 'cache-control': 'no-store' });
            res.end(html);
          } else {
            res.writeHead(200, { 'content-type': mime });
            fs.createReadStream(filePath).pipe(res);
          }
          return;
        }
      }

      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
    });

    const desiredPort = options.httpPort ?? 4318;
    await new Promise<void>((resolve, reject) => {
      httpServer!.once('error', reject);
      httpServer!.listen(desiredPort, '127.0.0.1', () => {
        httpServer!.off('error', reject);
        const addr = httpServer!.address();
        const port = typeof addr === 'object' && addr ? addr.port : desiredPort;
        httpUrl = `http://127.0.0.1:${port}`;
        ipcServer.setHttpUrl(httpUrl);
        resolve();
      });
    });
  }

  fs.writeFileSync(
    runtimeMetaPath,
    JSON.stringify({ pid: process.pid, socketPath, httpUrl, dataDir, startedAt: new Date(startedAt).toISOString() }, null, 2),
    { mode: 0o600 },
  );

  return {
    service,
    socketPath,
    httpUrl,
    csrfToken,
    close: wrappedClose,
  };
}
