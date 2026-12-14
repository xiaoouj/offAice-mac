"""Build a self-contained, locally signed Apple Silicon app from the installed workspace."""
import json
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
DESKTOP = ROOT / 'apps/desktop'
DIST = DESKTOP / 'node_modules/electron/dist'
NODE = Path(shutil.which('node')).resolve()


def run(*args):
    subprocess.run(args, check=True)


def make_icon(resources, scratch):
    icons = scratch / 'AI ROOM.iconset'
    icons.mkdir()
    for size in (16, 32, 128, 256, 512):
        for scale in (1, 2):
            suffix = '@2x' if scale == 2 else ''
            target = icons / f'icon_{size}x{size}{suffix}.png'
            pixels = str(size * scale)
            run('sips', '-z', pixels, pixels, DESKTOP / 'icon.png', '--out', target)
    run('iconutil', '-c', 'icns', icons, '-o', resources / 'AI ROOM.icns')


def bundle_runtime(app):
    run(NODE, ROOT / 'scripts/build-studio.mjs')
    # Preserve pnpm's relative links, following only the production dependency graph.
    for name in ('apps/cli', 'apps/studio', 'fixtures'):
        shutil.copytree(ROOT / name, app / name, ignore=shutil.ignore_patterns('.DS_Store'))
    for asset in (ROOT.parent / 'AI ROOM 网页原型/assets').glob('*.webp'):
        target = app / 'apps/studio/assets' / asset.name
        if not target.exists():
            shutil.copy2(asset, target)
    for name in ('main.mjs', 'local-ipc.mjs', 'preload.cjs'):
        (app / 'apps/desktop').mkdir(exist_ok=True)
        shutil.copy2(DESKTOP / name, app / 'apps/desktop' / name)
    manifest = json.loads((DESKTOP / 'package.json').read_text())
    manifest.update(name='ai-room', productName='AI ROOM', main='apps/desktop/main.mjs')
    (app / 'package.json').write_text(json.dumps(manifest, indent=2))

    pending = list((ROOT / 'node_modules/@ai-room').iterdir())
    # claude-code-acp 0.16.2 imports zod from its MCP server through pnpm's
    # hoisted dependency link. The package's direct dependency list omits it.
    hoisted_zod = ROOT / 'node_modules/.pnpm/node_modules/zod'
    if hoisted_zod.is_symlink():
        pending.append(hoisted_zod)
    seen = set()
    while pending:
        link = pending.pop()
        source = link.resolve(strict=True)
        target = app / link.relative_to(ROOT)
        target.parent.mkdir(parents=True, exist_ok=True)
        if not target.is_symlink():
            target.symlink_to(os.path.relpath(app / source.relative_to(ROOT), target.parent))
        if source in seen:
            continue
        seen.add(source)
        dest = app / source.relative_to(ROOT)
        if source.is_relative_to(ROOT / 'packages'):
            shutil.copytree(source / 'src', dest / 'src')
            shutil.copy2(source / 'package.json', dest)
            modules = source / 'node_modules'
        else:
            shutil.copytree(source, dest, symlinks=True)
            modules = source.parents[1] if source.parent.name.startswith('@') else source.parent
        for entry in modules.glob('*'):
            if entry.name.startswith('.'):
                continue
            children = entry.iterdir() if entry.name.startswith('@') else [entry]
            pending.extend(item for item in children if item.is_symlink())
    for item in app.rglob('*'):
        if item.is_symlink() and not item.resolve(strict=True).is_relative_to(app):
            raise ValueError(f'External dependency: {item}')
    return manifest['version']


def build(destination):
    if destination.exists() or destination.suffix != '.app':
        raise SystemExit('Choose a new .app destination')
    if subprocess.check_output([NODE, '-p', 'process.platform + "-" + process.arch + "-" + process.versions.node.split(".")[0]']).strip() != b'darwin-arm64-24':
        raise SystemExit('Building requires macOS arm64 Node 24')
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent) as work:
        scratch = Path(work)
        bundle = scratch / 'AI ROOM.app'
        run('ditto', DIST / 'Electron.app', bundle)
        contents = bundle / 'Contents'
        resources = contents / 'Resources'
        (resources / 'default_app.asar').unlink()
        (resources / 'electron.icns').unlink()
        (contents / 'MacOS/Electron').rename(contents / 'MacOS/AI ROOM')
        make_icon(resources, scratch)
        version = bundle_runtime(resources / 'app')
        shutil.copy2(NODE, resources / 'node')
        shutil.copy2(NODE.parents[1] / 'LICENSE', resources / 'Node-LICENSE')
        for name in ('LICENSE', 'LICENSES.chromium.html'):
            shutil.copy2(DIST / name, resources / name)
        plist = contents / 'Info.plist'
        info = plistlib.loads(plist.read_bytes())
        info.pop('ElectronAsarIntegrity', None)
        info.update(CFBundleName='AI ROOM', CFBundleDisplayName='AI ROOM',
                    CFBundleExecutable='AI ROOM', CFBundleIdentifier='local.airoom.studio',
                    CFBundleIconFile='AI ROOM.icns', CFBundleShortVersionString=version,
                    CFBundleVersion=version)
        plist.write_bytes(plistlib.dumps(info))
        run('codesign', '--force', '--sign', '-', resources / 'node')
        # Fail before replacing the user's installed app if the packaged bridge cannot boot.
        bridge = resources / 'app/packages/runners/node_modules/@zed-industries/claude-code-acp/dist/index.js'
        subprocess.run([resources / 'node', bridge], cwd=scratch, stdin=subprocess.DEVNULL,
                       check=True, timeout=12, env={k: os.environ[k] for k in ('HOME','PATH','TMPDIR') if k in os.environ})
        run('codesign', '--force', '--deep', '--sign', '-', bundle)
        run('codesign', '--verify', '--strict', '--deep', bundle)
        bundle.rename(destination)
    print(destination)


if __name__ == '__main__':
    build(Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else ROOT / 'dist/AI ROOM.app')
