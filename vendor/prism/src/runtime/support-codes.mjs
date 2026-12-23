/* Codex Prism · GPL-3.0-only
 * Only these two public, maintainer-supplied images may be bundled. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../../', import.meta.url));
export const supportImages = [
  { key: 'wechat', file: 'src/runtime/support/wechat.png', mime: 'image/png',
    sha256: '9d8feff3653b50a760d8728075d58b06bf795edb607ba1f2bd83e626f7608dbd' },
  { key: 'alipay', file: 'src/runtime/support/alipay.jpg', mime: 'image/jpeg',
    sha256: '1b4e46a3d6eec8fa77b9150e5aaca24b825dab935d4db57872107e2915bfef04' },
];

export function readSupportCode(asset, rootDir = root) {
  try {
    const bytes = readFileSync(join(rootDir, asset.file));
    if (createHash('sha256').update(bytes).digest('hex') === asset.sha256) {
      return 'data:' + asset.mime + ';base64,' + bytes.toString('base64');
    }
  } catch {
    // A missing image must not disable the rest of the dock.
  }
  return null;
}
