import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync } from 'node:fs';
import { basename, join } from 'node:path';

export function assertArcIdentity(config, cargo) {
  const version = cargo.match(/\[package\][\s\S]*?^version\s*=\s*"([^"]+)"/m)?.[1];
  if (
    config.productName !== 'Arc' ||
    config.mainBinaryName !== 'Arc' ||
    config.identifier !== 'com.dhiranreddy.arc' ||
    !version ||
    config.version !== version ||
    config.app.windows.length !== 1 ||
    config.app.windows[0].title !== 'Arc'
  ) {
    throw new Error(
      'Arc product, executable, bundle identity, window and Cargo/config version must match.',
    );
  }
}

// Retire generated product artifacts, never installed applications or user data.
// Keep unrelated files and every retired artifact recoverable; no recursive delete.
export function retireBundles(roots, archiveRoot) {
  const product =
    /^(?:(?:Arc|AI Auto Scrum)\.app(?:\.tar\.gz(?:\.sig)?)?|(?:rw\.\d+\.)?(?:Arc|AI Auto Scrum)_[^/]+\.dmg)$/;
  let archive;
  const moved = [];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    for (const name of readdirSync(root).filter((name) => product.test(name))) {
      if (!archive) {
        mkdirSync(archiveRoot, { recursive: true });
        archive = mkdtempSync(join(archiveRoot, 'arc-'));
      }
      const bucket = join(archive, String(moved.length), basename(root));
      mkdirSync(bucket, { recursive: true });
      // An archived .app should not remain another launchable/Discoverable app.
      const retiredName = name.endsWith('.app') ? `${name}.retired` : name;
      renameSync(join(root, name), join(bucket, retiredName));
      moved.push(name);
    }
  }
  return { archive, moved };
}
