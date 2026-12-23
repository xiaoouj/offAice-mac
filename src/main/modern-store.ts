// Read-only subset of AI ROOM packages/storage/src/secrets.ts. Access only on explicit import.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
export class ModernStore {
  readonly #vaultPath:string;
  readonly #keyPath:string;
  readonly #cache = new Map<string,string>();
  constructor(dataDir:string){
    this.#vaultPath=path.join(dataDir,'vault.enc.json');
    this.#keyPath=path.join(dataDir,'.vault.key');
    this.#loadVaultIntoCache();
  }
  get(service:string,provider:string,endpoint:string){
    return this.#cache.get('service:'+service+':'+provider+':'+(endpoint||'official'));
  }
  #loadVaultIntoCache(): void {
    if (!fs.existsSync(this.#vaultPath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.#vaultPath, 'utf8')) as {
        iv: string;
        tag: string;
        data: string;
      };
      const key = fs.readFileSync(this.#keyPath);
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

}
