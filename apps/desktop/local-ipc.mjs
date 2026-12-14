import { randomUUID } from 'node:crypto';
import net from 'node:net';

export function runtimeRequest(endpoint, method, params = {}, timeoutMs = 15_000) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(endpoint);
    const id = randomUUID();
    let buffer = '';
    const timer = setTimeout(() => fail(new Error('连接本地 Runtime 超时')), timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      socket.destroy();
    };
    const fail = error => { cleanup(); reject(error); };
    socket.setEncoding('utf8');
    socket.once('connect', () => socket.write(JSON.stringify({ id, method, params }) + '\n'));
    socket.once('error', fail);
    socket.once('end', () => fail(new Error('本地 Runtime 已断开')));
    socket.on('data', chunk => {
      buffer += chunk;
      const boundary = buffer.indexOf('\n');
      if (boundary < 0) return;
      try {
        const reply = JSON.parse(buffer.slice(0, boundary));
        if (reply.id !== id) throw new Error('本地 Runtime 回包不匹配');
        if (!reply.ok) throw new Error(reply.error?.message || '本地 Runtime 未能完成请求');
        cleanup();
        resolve(reply.result);
      } catch (error) {
        fail(error);
      }
    });
  });
}

export function subscribeToRuntime(endpoint, onUpdate, onStatus) {
  const socket = net.createConnection(endpoint);
  const id = randomUUID();
  let buffer = '';
  let ready = false;
  const timeout = setTimeout(() => socket.destroy(), 3_000);
  socket.setEncoding('utf8');
  socket.once('connect', () => socket.write(JSON.stringify({ id, method: 'daemon.subscribe' }) + '\n'));
  socket.once('error', () => socket.destroy());
  socket.once('close', () => {
    clearTimeout(timeout);
    onStatus(false);
  });
  socket.on('data', chunk => {
    buffer += chunk;
    let boundary;
    try {
      while ((boundary = buffer.indexOf('\n')) >= 0) {
        const message = JSON.parse(buffer.slice(0, boundary));
        buffer = buffer.slice(boundary + 1);
        if (!ready) {
          if (message.id !== id || !message.ok || !message.result?.subscribed) {
            socket.destroy();
            return;
          }
          ready = true;
          clearTimeout(timeout);
          onStatus(true);
        } else if (message.update) {
          onUpdate(message.update);
        }
      }
    } catch {
      socket.destroy();
    }
  });
  return () => socket.destroy();
}
