import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const SECRET_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{12,}\b/g,
  /\bsk-ant-[A-Za-z0-9_-]{12,}\b/g,
  /\bBearer\s+[A-Za-z0-9._-]{12,}\b/gi,
  /(api[_-]?key|token|secret|password)["']?\s*[:=]\s*["']?[^\s"',}]{8,}/gi,
];

export function redactString(input: string, knownSecrets: readonly string[] = []): string {
  let out = input;
  for (const secret of knownSecrets) {
    if (secret && secret.length >= 6) {
      out = out.split(secret).join('[REDACTED]');
    }
  }
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, '[REDACTED]');
  }
  return out;
}

export function redactUnknown(value: unknown, knownSecrets: readonly string[] = []): unknown {
  if (typeof value === 'string') return redactString(value, knownSecrets);
  if (Array.isArray(value)) return value.map(item => redactUnknown(item, knownSecrets));
  if (value && typeof value === 'object') {
    const clean: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value)) {
      if (/api.?key|secret|token|password/i.test(key) && typeof val === 'string' && val.length > 0) {
        clean[key] = '[REDACTED]';
      } else {
        clean[key] = redactUnknown(val, knownSecrets);
      }
    }
    return clean;
  }
  return value;
}

/**
 * Local credential store. Uses macOS Keychain when enabled, and falls back to
 * an AES-256-GCM owner-only (0600) vault file inside the runtime data directory
 * so automated tests and headless Linux/Windows runners work deterministically.
 */
export class SecretStore {
  readonly #vaultPath: string;
  readonly #keyPath: string;
  readonly #useKeychain: boolean;
  readonly #serviceName = 'com.ai-room.runtime.credentials';
  readonly #cache = new Map<string, string>();

  constructor(dataDir: string, options: { useKeychain?: boolean } = {}) {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    this.#vaultPath = path.join(dataDir, 'vault.enc.json');
    this.#keyPath = path.join(dataDir, '.vault.key');
    this.#useKeychain = Boolean(options.useKeychain && process.platform === 'darwin');
    this.#loadVaultIntoCache();
  }

  #ensureMasterKey(): Buffer {
    if (fs.existsSync(this.#keyPath)) {
      return fs.readFileSync(this.#keyPath);
    }
    const key = crypto.randomBytes(32);
    fs.writeFileSync(this.#keyPath, key, { mode: 0o600 });
    try { fs.chmodSync(this.#keyPath, 0o600); } catch {}
    return key;
  }

  #loadVaultIntoCache(): void {
    if (!fs.existsSync(this.#vaultPath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.#vaultPath, 'utf8')) as {
        iv: string;
        tag: string;
        data: string;
      };
      const key = this.#ensureMasterKey();
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(raw.iv, 'base64'));
      decipher.setAuthTag(Buffer.from(raw.tag, 'base64'));
      const plain = Buffer.concat([decipher.update(Buffer.from(raw.data, 'base64')), decipher.final()]).toString('utf8');
      const parsed = JSON.parse(plain) as Record<string, string>;
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'string' && v) this.#cache.set(k, v);
      }
    } catch {
      // Ignore corrupt/empty vault on clean start
    }
  }

  #persistVault(): void {
    const key = this.#ensureMasterKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const payload = JSON.stringify(Object.fromEntries(this.#cache.entries()));
    const encrypted = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()]);
    const blob = JSON.stringify({
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      data: encrypted.toString('base64'),
    });
    const tmp = `${this.#vaultPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, blob, { mode: 0o600 });
    fs.renameSync(tmp, this.#vaultPath);
    try { fs.chmodSync(this.#vaultPath, 0o600); } catch {}
  }

  set(account: string, secret: string): void {
    const trimmed = secret.trim();
    if (!trimmed) {
      this.delete(account);
      return;
    }
    this.#cache.set(account, trimmed);
    if (this.#useKeychain) {
      try {
        execFileSync('security', ['add-generic-password', '-U', '-s', this.#serviceName, '-a', account, '-w', trimmed], {
          stdio: 'ignore',
        });
        return;
      } catch {
        // Fallback to encrypted local file
      }
    }
    this.#persistVault();
  }

  get(account: string): string | undefined {
    const cached = this.#cache.get(account);
    if (cached) return cached;
    if (this.#useKeychain) {
      try {
        const value = execFileSync(
          'security',
          ['find-generic-password', '-s', this.#serviceName, '-a', account, '-w'],
          { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
        ).trim();
        if (value) {
          this.#cache.set(account, value);
          return value;
        }
      } catch {
        // Not found in keychain
      }
    }
    return undefined;
  }

  delete(account: string): void {
    this.#cache.delete(account);
    if (this.#useKeychain) {
      try {
        execFileSync('security', ['delete-generic-password', '-s', this.#serviceName, '-a', account], {
          stdio: 'ignore',
        });
      } catch {
        // Ignore if missing
      }
    }
    this.#persistVault();
  }

  listKnownSecrets(): string[] {
    return [...this.#cache.values()];
  }

  /**
   * Remove every entry whose account starts with the prefix. Used when a whole service is deleted.
   * With the Keychain backend, accounts this process never cached cannot be enumerated, so those
   * would survive; the file vault (the default) always holds the full set.
   */
  deletePrefix(prefix: string): number {
    const keys = [...this.#cache.keys()].filter(key => key.startsWith(prefix));
    for (const key of keys) {
      if (this.#useKeychain) {
        try { execFileSync('security', ['delete-generic-password', '-s', this.#serviceName, '-a', key], { stdio: 'ignore' }); } catch { /* not in the Keychain */ }
      }
      this.#cache.delete(key);
    }
    if (keys.length) this.#persistVault();
    return keys.length;
  }
}
