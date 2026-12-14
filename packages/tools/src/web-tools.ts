import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import type { RegisteredTool } from '@ai-room/broker';
import type { NetworkSettings } from '@ai-room/contracts';

export const WEB_TOOL_NAMES = {
  search: 'web_search',
  fetch: 'fetch_url',
} as const;

export interface WebSearchResultItem {
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
}

export interface WebToolContext {
  readonly settings: NetworkSettings;
  readonly fetchImpl?: typeof fetch;
  readonly allowPrivateForTest?: boolean;
  readonly redact?: (text: string) => string;
  readonly requestFetchApproval?: (input: { url: string; reason: string }) => Promise<{ approved: boolean; rejectedReason?: string }>;
}

const DEFAULT_USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) AI-ROOM/0.5';

function stripIpv6Zone(hostname: string): string {
  const clean = hostname.replace(/^\[|\]$/g, '');
  const zoneIdx = clean.indexOf('%');
  return (zoneIdx >= 0 ? clean.slice(0, zoneIdx) : clean).toLowerCase();
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  return false;
}

/** SSRF protection: reject loopback, link-local, RFC1918 private networks, and internal hostnames. */
export function isBlockedNetworkHost(rawHostname: string): boolean {
  const host = stripIpv6Zone(rawHostname);
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return true;
  }
  const ipVer = net.isIP(host);
  if (ipVer === 4) return isPrivateIpv4(host);
  if (ipVer === 6) {
    if (host === '::' || host === '::1') return true;
    if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')) return true;
    const v4Mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(host);
    if (v4Mapped) return isPrivateIpv4(v4Mapped[1]);
  }
  return false;
}

export function domainMatchesPattern(hostname: string, patterns: readonly string[]): boolean {
  const cleanHost = stripIpv6Zone(hostname);
  for (const raw of patterns) {
    const pattern = raw.trim().toLowerCase().replace(/^\*\./, '');
    if (!pattern) continue;
    if (pattern === '*' || cleanHost === pattern || cleanHost.endsWith('.' + pattern)) return true;
  }
  return false;
}

export function validateNetworkUrl(rawUrl: string, settings: NetworkSettings, allowPrivate = false): URL {
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    throw new Error(`无效的 URL：${rawUrl}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('仅允许访问 http:// 或 https:// 协议地址');
  }
  if (!allowPrivate && isBlockedNetworkHost(url.hostname)) {
    throw new Error(`安全策略拦截了内网或本机地址：${url.hostname}`);
  }
  if (settings.blockedDomains.length > 0 && domainMatchesPattern(url.hostname, settings.blockedDomains)) {
    throw new Error(`域名在黑名单中：${url.hostname}`);
  }
  if (settings.allowedDomains.length > 0 && !domainMatchesPattern(url.hostname, settings.allowedDomains)) {
    throw new Error(`域名不在白名单内：${url.hostname}`);
  }
  return url;
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    });
}

export function htmlToReadableText(html: string): string {
  const withoutNoise = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');
  const withBreaks = withoutNoise.replace(/<\/(?:p|div|li|tr|h[1-6]|blockquote|section|article|br)\s*>/gi, '\n');
  const stripped = decodeHtmlEntities(withBreaks.replace(/<[^>]+>/g, ' '));
  return stripped
    .split(/\r?\n/)
    .map(line => line.replace(/[ \t\f\v]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

function extractTagText(block: string, tag: string): string {
  const match = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i').exec(block);
  if (!match) return '';
  const inner = decodeHtmlEntities(match[1].replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/, '$1'));
  return htmlToReadableText(inner).trim();
}

export function parseBingRss(xml: string, limit: number): WebSearchResultItem[] {
  const results: WebSearchResultItem[] = [];
  const items = xml.match(/<item\b[\s\S]*?<\/item>/gi) ?? [];
  for (const item of items) {
    const title = extractTagText(item, 'title');
    const url = extractTagText(item, 'link');
    const snippet = extractTagText(item, 'description');
    if (!title || !url || !/^https?:\/\//i.test(url)) continue;
    results.push({ title, url, snippet });
    if (results.length >= limit) break;
  }
  return results;
}

export function parseDuckDuckGoHtml(html: string, limit: number): WebSearchResultItem[] {
  const results: WebSearchResultItem[] = [];
  const anchorRe = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>([\s\S]{0,1200})/gi;
  for (const match of html.matchAll(anchorRe)) {
    let href = decodeHtmlEntities(match[1]).trim();
    if (href.startsWith('//')) href = 'https:' + href;
    try {
      const parsed = new URL(href, 'https://duckduckgo.com');
      const uddg = parsed.searchParams.get('uddg');
      if (uddg && /^https?:\/\//i.test(uddg)) href = uddg;
    } catch {
      continue;
    }
    if (!/^https?:\/\//i.test(href)) continue;
    const title = htmlToReadableText(match[2]).trim();
    const tail = match[3] ?? '';
    const snippetMatch = /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|span)>/i.exec(tail);
    const snippet = snippetMatch ? htmlToReadableText(snippetMatch[1]).trim() : '';
    if (!title) continue;
    results.push({ title, url: href, snippet });
    if (results.length >= limit) break;
  }
  return results;
}

async function fetchViaHttpProxy(
  targetUrl: URL,
  proxyUrlStr: string,
  options: { method?: string; headers?: Record<string, string>; body?: string; maxBytes: number; signal: AbortSignal },
): Promise<{ status: number; contentType: string; text: string }> {
  const proxy = new URL(proxyUrlStr);
  if (proxy.protocol !== 'http:' && proxy.protocol !== 'https:') {
    throw new Error('仅支持 http:// 或 https:// 代理地址');
  }
  const proxyPort = Number(proxy.port) || (proxy.protocol === 'https:' ? 443 : 80);
  const targetPort = Number(targetUrl.port) || (targetUrl.protocol === 'https:' ? 443 : 80);

  const authHeader = proxy.username || proxy.password
    ? `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64')}`
    : null;

  const readIncoming = (res: http.IncomingMessage) =>
    new Promise<{ status: number; contentType: string; text: string }>((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      let truncated = false;
      res.on('data', (chunk: Buffer) => {
        if (truncated) return;
        const remain = options.maxBytes - size;
        if (remain <= 0) {
          truncated = true;
          res.destroy();
          return;
        }
        chunks.push(chunk.length > remain ? chunk.subarray(0, remain) : chunk);
        size += Math.min(chunk.length, remain);
      });
      res.on('end', () => {
        resolve({
          status: res.statusCode ?? 0,
          contentType: String(res.headers['content-type'] ?? ''),
          text: Buffer.concat(chunks).toString('utf8'),
        });
      });
      res.on('close', () => {
        if (truncated) {
          resolve({
            status: res.statusCode ?? 200,
            contentType: String(res.headers['content-type'] ?? ''),
            text: Buffer.concat(chunks).toString('utf8'),
          });
        }
      });
      res.on('error', reject);
    });

  if (targetUrl.protocol === 'http:') {
    return new Promise((resolve, reject) => {
      const req = http.request({
        host: proxy.hostname,
        port: proxyPort,
        method: options.method ?? 'GET',
        path: targetUrl.toString(),
        headers: {
          Host: targetUrl.host,
          ...(authHeader ? { 'Proxy-Authorization': authHeader } : {}),
          ...options.headers,
        },
        signal: options.signal,
      }, res => {
        void readIncoming(res).then(resolve, reject);
      });
      req.on('error', reject);
      if (options.body) req.write(options.body);
      req.end();
    });
  }

  return new Promise((resolve, reject) => {
    const connectReq = (proxy.protocol === 'https:' ? https : http).request({
      host: proxy.hostname,
      port: proxyPort,
      method: 'CONNECT',
      path: `${targetUrl.hostname}:${targetPort}`,
      headers: {
        Host: `${targetUrl.hostname}:${targetPort}`,
        ...(authHeader ? { 'Proxy-Authorization': authHeader } : {}),
      },
      signal: options.signal,
    });
    connectReq.on('connect', (res, socket) => {
      if ((res.statusCode ?? 0) !== 200) {
        socket.destroy();
        reject(new Error(`代理 CONNECT 失败：HTTP ${res.statusCode}`));
        return;
      }
      const tlsSocket = tls.connect({ socket, servername: targetUrl.hostname });
      const agent = new https.Agent({ keepAlive: false });
      const req = https.request({
        agent,
        createConnection: () => tlsSocket,
        hostname: targetUrl.hostname,
        port: targetPort,
        method: options.method ?? 'GET',
        path: targetUrl.pathname + targetUrl.search,
        headers: { Host: targetUrl.host, ...options.headers },
        signal: options.signal,
      }, httpsRes => {
        void readIncoming(httpsRes).then(resolve, reject);
      });
      req.on('error', reject);
      if (options.body) req.write(options.body);
      req.end();
    });
    connectReq.on('error', reject);
    connectReq.end();
  });
}

async function performHttpRequest(
  url: URL,
  settings: NetworkSettings,
  signal: AbortSignal,
  options: { method?: string; headers?: Record<string, string>; body?: string; fetchImpl?: typeof fetch; allowPrivate?: boolean },
): Promise<{ status: number; contentType: string; text: string }> {
  const timeoutMs = Math.max(2_000, Math.min(60_000, settings.timeoutMs || 15_000));
  const combinedSignal = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
  const maxBytes = Math.max(16_384, Math.min(2 * 1024 * 1024, settings.maxFetchBytes || 512 * 1024));
  const headers = { 'User-Agent': DEFAULT_USER_AGENT, ...options.headers };

  if (settings.proxyUrl?.trim() && !options.fetchImpl) {
    return fetchViaHttpProxy(url, settings.proxyUrl.trim(), {
      method: options.method,
      headers,
      body: options.body,
      maxBytes,
      signal: combinedSignal,
    });
  }

  const doFetch = options.fetchImpl ?? fetch;
  let current = url;
  for (let redirects = 0; redirects < 4; redirects++) {
    const res = await doFetch(current, {
      method: options.method ?? 'GET',
      headers,
      body: options.body,
      redirect: 'manual',
      signal: combinedSignal,
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) throw new Error(`HTTP ${res.status} 重定向缺少 Location`);
      const nextUrl = new URL(location, current);
      current = validateNetworkUrl(nextUrl.toString(), settings, options.allowPrivate);
      continue;
    }
    const contentType = res.headers.get('content-type') ?? '';
    const reader = res.body?.getReader();
    if (!reader) {
      const text = (await res.text()).slice(0, maxBytes);
      return { status: res.status, contentType, text };
    }
    const chunks: Buffer[] = [];
    let total = 0;
    while (total < maxBytes) {
      const { value, done } = await reader.read();
      if (done) break;
      const buf = Buffer.from(value);
      const remain = maxBytes - total;
      chunks.push(buf.length > remain ? buf.subarray(0, remain) : buf);
      total += Math.min(buf.length, remain);
      if (total >= maxBytes) {
        await reader.cancel().catch(() => {});
        break;
      }
    }
    return { status: res.status, contentType, text: Buffer.concat(chunks).toString('utf8') };
  }
  throw new Error('网页重定向次数过多');
}

export function createWebTools(context: WebToolContext): RegisteredTool[] {
  const redact = context.redact ?? (t => t);

  const webSearch: RegisteredTool = {
    name: WEB_TOOL_NAMES.search,
    description: 'Search the live web for up-to-date facts, documentation, or references. Returns ranked titles, URLs, and snippets.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query keywords' },
        maxResults: { type: 'number', description: 'Optional max results (1-10, default 6)' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    resourceFor(args) {
      if (!args || typeof args !== 'object') return undefined;
      const obj = args as Record<string, unknown>;
      if (typeof obj.query !== 'string' || !obj.query.trim()) return undefined;
      return '*';
    },
    async execute(_resource, signal, rawArgs) {
      signal.throwIfAborted();
      if (!context.settings.enabled) {
        throw new Error('联网功能已在「设置 → 网络与搜索」中关闭');
      }
      const args = rawArgs as { query: string; maxResults?: number };
      const query = args.query.trim();
      const limit = Math.max(1, Math.min(10, Number(args.maxResults) || 6));

      const providers: Array<'bing' | 'duckduckgo' | 'custom'> =
        context.settings.searchProvider === 'custom'
          ? ['custom']
          : context.settings.searchProvider === 'duckduckgo'
            ? ['duckduckgo']
            : context.settings.searchProvider === 'bing'
              ? ['bing']
              : ['bing', 'duckduckgo'];

      let lastError: string | null = null;
      for (const provider of providers) {
        try {
          if (provider === 'custom') {
            const rawEndpoint = context.settings.customSearchEndpoint?.trim();
            if (!rawEndpoint) throw new Error('未配置自定义搜索端点');
            const endpointUrl = rawEndpoint.includes('{query}')
              ? rawEndpoint.replace(/\{query\}/g, encodeURIComponent(query))
              : `${rawEndpoint}${rawEndpoint.includes('?') ? '&' : '?'}q=${encodeURIComponent(query)}`;
            const validated = validateNetworkUrl(endpointUrl, context.settings, context.allowPrivateForTest);
            const res = await performHttpRequest(validated, context.settings, signal, {
              headers: { Accept: 'application/json' },
              fetchImpl: context.fetchImpl,
              allowPrivate: context.allowPrivateForTest,
            });
            if (res.status < 200 || res.status >= 400) throw new Error(`搜索请求返回 HTTP ${res.status}`);
            const parsed = JSON.parse(res.text) as { results?: Array<Partial<WebSearchResultItem>> } | Array<Partial<WebSearchResultItem>>;
            const list = (Array.isArray(parsed) ? parsed : (parsed.results ?? []))
              .filter(item => typeof item?.url === 'string' && typeof item?.title === 'string')
              .slice(0, limit)
              .map(item => ({
                title: redact(String(item.title).trim()),
                url: String(item.url).trim(),
                snippet: redact(String(item.snippet ?? '').trim()),
              }));
            return JSON.stringify({ provider, query, results: list }, null, 2);
          }

          if (provider === 'bing') {
            const target = validateNetworkUrl(
              `https://www.bing.com/search?q=${encodeURIComponent(query)}&format=rss&count=${limit}`,
              context.settings,
              context.allowPrivateForTest,
            );
            const res = await performHttpRequest(target, context.settings, signal, {
              fetchImpl: context.fetchImpl,
              allowPrivate: context.allowPrivateForTest,
            });
            if (res.status < 200 || res.status >= 400) throw new Error(`Bing 返回 HTTP ${res.status}`);
            const items = parseBingRss(res.text, limit).map(r => ({
              title: redact(r.title),
              url: r.url,
              snippet: redact(r.snippet),
            }));
            if (items.length > 0 || providers.length === 1) {
              return JSON.stringify({ provider, query, results: items }, null, 2);
            }
          }

          if (provider === 'duckduckgo') {
            const target = validateNetworkUrl(
              `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
              context.settings,
              context.allowPrivateForTest,
            );
            const res = await performHttpRequest(target, context.settings, signal, {
              fetchImpl: context.fetchImpl,
              allowPrivate: context.allowPrivateForTest,
            });
            if (res.status < 200 || res.status >= 400) throw new Error(`DuckDuckGo 返回 HTTP ${res.status}`);
            const items = parseDuckDuckGoHtml(res.text, limit).map(r => ({
              title: redact(r.title),
              url: r.url,
              snippet: redact(r.snippet),
            }));
            return JSON.stringify({ provider, query, results: items }, null, 2);
          }
        } catch (err) {
          lastError = err instanceof Error ? err.message : String(err);
        }
      }
      throw new Error(lastError || '联网搜索未返回有效结果');
    },
  };

  const fetchUrl: RegisteredTool = {
    name: WEB_TOOL_NAMES.fetch,
    description: 'Fetch and extract readable text from an http/https URL respecting domain policies and SSRF guards.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Target http or https URL' },
        maxChars: { type: 'number', description: 'Optional character limit (500-40000, default 12000)' },
      },
      required: ['url'],
      additionalProperties: false,
    },
    resourceFor(args) {
      if (!args || typeof args !== 'object') return undefined;
      const obj = args as Record<string, unknown>;
      if (typeof obj.url !== 'string' || !obj.url.trim()) return undefined;
      return obj.url.trim();
    },
    async execute(resource, signal, rawArgs) {
      signal.throwIfAborted();
      if (!context.settings.enabled) {
        throw new Error('联网功能已在「设置 → 网络与搜索」中关闭');
      }
      const validated = validateNetworkUrl(resource, context.settings, context.allowPrivateForTest);
      if (context.settings.requireFetchApproval && context.requestFetchApproval) {
        const decision = await context.requestFetchApproval({
          url: validated.toString(),
          reason: '抓取网页正文内容',
        });
        if (!decision.approved) {
          throw new Error(decision.rejectedReason || '用户拒绝抓取该网页');
        }
      }
      const res = await performHttpRequest(validated, context.settings, signal, {
        fetchImpl: context.fetchImpl,
        allowPrivate: context.allowPrivateForTest,
      });
      if (res.status < 200 || res.status >= 400) {
        throw new Error(`抓取失败：HTTP ${res.status}`);
      }
      const args = (rawArgs ?? {}) as { maxChars?: number };
      const maxChars = Math.max(500, Math.min(40_000, Number(args.maxChars) || 12_000));
      const isHtml = /text\/html|application\/xhtml/i.test(res.contentType) || /^\s*<!doctype\s+html/i.test(res.text);
      const bodyText = redact(isHtml ? htmlToReadableText(res.text) : res.text);
      const clipped = bodyText.length > maxChars ? bodyText.slice(0, maxChars) + '\n...[truncated]' : bodyText;
      return `[URL ${validated.toString()} | HTTP ${res.status} | ${res.contentType || 'unknown'}]\n${clipped}`;
    },
  };

  return [webSearch, fetchUrl];
}
