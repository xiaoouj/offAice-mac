/**
 * Codex Prism — Atomic Local Config & Wallpaper Storage (%USERPROFILE%\.codex-prism)
 * Licensed under GPL-3.0-only
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ALLOWED_IMAGE_MIMES,
  ALLOWED_VIDEO_MIMES,
  MAX_IMAGE_BYTES,
  MAX_LIBRARY,
  MAX_VIDEO_BYTES,
  createDefaultConfig,
  normalizeConfig,
} from './schema.mjs';

export function getDataRoot(homeDir = os.homedir()) {
  if (process.platform === 'darwin') {
    // macOS system aliases used by tmpdir(). Never follow links inside a profile.
    const base = path.resolve(homeDir).replace(/^\/(var|tmp)(?=\/|$)/, '/private/$1');
    return path.join(base, 'Library', 'Application Support', 'Codex Prism');
  }
  return path.join(path.resolve(homeDir), '.codex-prism');
}

export function getPaths(homeDir = os.homedir()) {
  const root = getDataRoot(homeDir);
  return {
    root,
    configFile: path.join(root, 'config.json'),
    wallpapersDir: path.join(root, 'wallpapers'),
    stateFile: path.join(root, 'state.json'),
    pidFile: path.join(root, 'daemon.pid'),
    stopFlagFile: path.join(root, 'stop.flag'),
    logFile: path.join(root, 'daemon.log'),
    launcherVbs: path.join(root, 'LaunchCodexPrism.vbs'),
    daemonVbs: path.join(root, 'StartDaemonSilent.vbs'),
    officialCmd: path.join(root, 'LaunchOfficialCodex.cmd'),
  };
}

export function assertNoSymlink(targetPath) {
  const resolved = path.resolve(targetPath);
  const parts = [];
  let cur = resolved;
  while (true) {
    parts.unshift(cur);
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  for (const p of parts) {
    try {
      const st = fs.lstatSync(p);
      if (st.isSymbolicLink()) {
        throw new Error(`Refusing symbolic link path: ${p}`);
      }
    } catch (err) {
      if (err && err.code === 'ENOENT') continue;
      if (err && err.message?.startsWith('Refusing symbolic link')) throw err;
    }
  }
  return resolved;
}

export function atomicWriteFileSync(filePath, content, encoding = 'utf8') {
  const resolved = assertNoSymlink(filePath);
  const dir = path.dirname(resolved);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  assertNoSymlink(dir);
  const tmp = path.join(
    dir,
    `.${path.basename(resolved)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
  );
  try {
    if (Buffer.isBuffer(content)) {
      fs.writeFileSync(tmp, content, { mode: 0o600, flag: 'wx' });
    } else {
      fs.writeFileSync(tmp, String(content), { encoding, mode: 0o600, flag: 'wx' });
    }
    fs.renameSync(tmp, resolved);
  } catch (err) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {}
    throw err;
  }
}

export function ensureDataDirs(homeDir = os.homedir()) {
  const p = getPaths(homeDir);
  assertNoSymlink(p.root);
  fs.mkdirSync(p.root, { recursive: true, mode: 0o700 });
  assertNoSymlink(p.wallpapersDir);
  fs.mkdirSync(p.wallpapersDir, { recursive: true, mode: 0o700 });
  return p;
}

export function readConfig(homeDir = os.homedir()) {
  const p = ensureDataDirs(homeDir);
  if (!fs.existsSync(p.configFile)) {
    const def = createDefaultConfig();
    if (process.platform === 'darwin') def.language = 'zh-CN';
    atomicWriteFileSync(p.configFile, `${JSON.stringify(def, null, 2)}\n`);
    return def;
  }
  try {
    assertNoSymlink(p.configFile);
    const raw = fs.readFileSync(p.configFile, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    return normalizeConfig(parsed);
  } catch {
    return createDefaultConfig();
  }
}

export function writeConfig(nextConfig, homeDir = os.homedir()) {
  const p = ensureDataDirs(homeDir);
  const normalized = normalizeConfig(nextConfig);
  atomicWriteFileSync(p.configFile, `${JSON.stringify(normalized, null, 2)}\n`);
  return normalized;
}

export function updateConfigPatch(patch, homeDir = os.homedir()) {
  const cur = readConfig(homeDir);
  const src = patch && typeof patch === 'object' && !Array.isArray(patch) ? patch : {};
  const merged = {
    ...cur,
    ...src,
    wallpaper: {
      ...cur.wallpaper,
      ...(src.wallpaper && typeof src.wallpaper === 'object' && !Array.isArray(src.wallpaper) ? src.wallpaper : {}),
    },
    mascot: {
      ...cur.mascot,
      ...(src.mascot && typeof src.mascot === 'object' && !Array.isArray(src.mascot) ? src.mascot : {}),
    },
  };
  return writeConfig(merged, homeDir);
}

const MIME_TO_EXT = Object.freeze({
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/avif': '.avif',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
});

export function resolveWallpaperFilePath(fileName, homeDir = os.homedir()) {
  if (typeof fileName !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(fileName)) return null;
  const { wallpapersDir } = getPaths(homeDir);
  const candidate = path.resolve(wallpapersDir, fileName);
  const rel = path.relative(path.resolve(wallpapersDir), candidate);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  assertNoSymlink(candidate);
  return candidate;
}

export function saveWallpaperBuffer({ buffer, name, mime, thumb = ''}, homeDir = os.homedir()) {
  const normMime = String(mime || '').trim().toLowerCase();
  const isVideo = ALLOWED_VIDEO_MIMES.includes(normMime);
  const isImage = ALLOWED_IMAGE_MIMES.includes(normMime);
  if (!isVideo && !isImage) {
    throw new Error(`Unsupported media type: ${normMime || 'unknown'}`);
  }
  const maxBytes = isVideo ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
  if (!Buffer.isBuffer(buffer) || buffer.byteLength === 0 || buffer.byteLength > maxBytes) {
    throw new Error(`Media size must be between 1 B and ${Math.round(maxBytes / (1024 * 1024))} MB`);
  }

  const { wallpaper } = readConfig(homeDir);
  const ext = MIME_TO_EXT[normMime];
  const digest = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 24);
  const fileName = `active-wallpaper-${digest}${ext}`;
  if (wallpaper.library.length >= MAX_LIBRARY && !wallpaper.library.some(x => x.file === fileName)) {
    throw new Error('library-full');
  }
  const target = resolveWallpaperFilePath(fileName, homeDir);
  if (!target) throw new Error('Invalid wallpaper target path');
  atomicWriteFileSync(target, buffer);
  if (typeof thumb === 'string' && thumb.length <= 24000 && /^\/9j\/[A-Za-z0-9+/]+=*$/.test(thumb)) {
    atomicWriteFileSync(target + '.preview', Buffer.from(thumb, 'base64'));
  }
  const updated = updateConfigPatch(
    {
      wallpaper: {
        enabled: true,
        scene: '',
        recent: [fileName, ...wallpaper.recent],
        kind: isVideo ? 'video' : 'image',
        file: fileName,
        name: String(name || fileName).slice(0, 128),
        mime: normMime,
      },
    },
    homeDir
  );
  return { fileName, target, config: updated };
}

// Only thumbnails for registered wallpapers are transported. Originals stay on disk
// until selected. Older installations may have a reference without a thumbnail.
export function readPreviews(wallpaper, homeDir = os.homedir()) {
  const result = Object.create(null);
  for (const { file } of wallpaper.library) {
    if (!/^active-wallpaper-[a-f0-9]+\.[a-z0-9]+$/.test(file)) continue;
    const full = resolveWallpaperFilePath(file + '.preview', homeDir);
    if (full && fs.existsSync(full) && fs.statSync(full).size <= 18000) {
      result[file] = 'data:image/jpeg;base64,' + fs.readFileSync(full).toString('base64');
    }
  }
  return result;
}

export function clearWallpaper(homeDir = os.homedir(), file) {
  const { wallpaper } = readConfig(homeDir);
  const target = file ?? wallpaper.file;
  if (!wallpaper.library.some(item => item.file === target)) return readConfig(homeDir);
  const current = target === wallpaper.file;
  const next = updateConfigPatch({
    wallpaper: {
      ...(current && { enabled: Boolean(wallpaper.scene && wallpaper.enabled), file: '', name: '', mime: '' }),
      library: wallpaper.library.filter(item => item.file !== target),
    },
  }, homeDir);
  // A migrated backup or a user-managed file is never removed from disk.
  if (/^active-wallpaper-[0-9a-f]+\.(png|jpg|webp|gif|avif|mp4|webm)$/.test(target)) {
    for (const name of [target, target + '.preview']) {
      const full = resolveWallpaperFilePath(name, homeDir);
      if (full && fs.existsSync(full)) fs.unlinkSync(full);
    }
  }
  return next;
}

export function writeRuntimeState(state, homeDir = os.homedir()) {
  const p = ensureDataDirs(homeDir);
  const payload = {
    ...(state && typeof state === 'object' ? state : {}),
    updatedAt: new Date().toISOString(),
  };
  try {
    atomicWriteFileSync(p.stateFile, `${JSON.stringify(payload, null, 2)}\n`);
  } catch {}
  return payload;
}

export function readRuntimeState(homeDir = os.homedir()) {
  const p = getPaths(homeDir);
  try {
    if (!fs.existsSync(p.stateFile)) return null;
    assertNoSymlink(p.stateFile);
    return JSON.parse(fs.readFileSync(p.stateFile, 'utf8'));
  } catch {
    return null;
  }
}

export function appendLog(line, homeDir = os.homedir()) {
  const p = ensureDataDirs(homeDir);
  try {
    assertNoSymlink(p.logFile);
    // Rotate log if > 512 KB
    if (fs.existsSync(p.logFile) && fs.statSync(p.logFile).size > 512 * 1024) {
      const old = fs.readFileSync(p.logFile, 'utf8');
      atomicWriteFileSync(p.logFile, old.slice(-128 * 1024));
    }
    const sanitized = String(line || '').replaceAll(os.homedir(), '<USER_HOME>');
    fs.appendFileSync(p.logFile, `[${new Date().toISOString()}] ${sanitized}\n`, {encoding:'utf8',mode:0o600});
  } catch {}
}
