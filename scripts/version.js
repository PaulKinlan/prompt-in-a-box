#!/usr/bin/env node
/**
 * Version management and content-based auto-incrementing for Prompt in a Box.
 *
 * Usage:
 *   node scripts/version.js                       # Increment patch version of main product (e.g. 0.7.0 -> 0.7.1)
 *   node scripts/version.js minor                 # Increment minor version (e.g. 0.7.0 -> 0.8.0)
 *   node scripts/version.js major                 # Increment major version (e.g. 0.7.0 -> 1.0.0)
 *   node scripts/version.js 0.8.5                 # Set specific version
 *   node scripts/version.js sorting-hat-browser   # Increment patch version of specific example
 *   node scripts/version.js sorting-hat-browser minor
 *   node scripts/version.js --status              # Show version & content hash status across workspace
 */

import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { resolve, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const examplesRoot = resolve(repoRoot, 'examples');

function resolveValidatedExampleDir(exampleName) {
  if (!exampleName || typeof exampleName !== 'string' || !/^[a-z0-9-]+$/i.test(exampleName)) {
    throw new Error(`Invalid example slug "${exampleName}".`);
  }
  const exampleDir = resolve(examplesRoot, exampleName);
  if (!exampleDir.startsWith(examplesRoot + sep)) {
    throw new Error(`Example slug "${exampleName}" resolves outside examples/.`);
  }
  return exampleDir;
}

// ─── Content Hashing ───────────────────────────────────────────────────

/**
 * Computes a deterministic SHA-256 hash across all functional extension files.
 * Ignores the 'version' and 'pack_hash' fields so that bumping the version number
 * does not alter the content hash.
 */
export function computeExtensionContentHash(targetDir = repoRoot) {
  const dir = targetDir === '.' ? repoRoot : resolve(targetDir);
  const hash = createHash('sha256');

  // 1. prompt.md
  const promptPath = join(dir, 'prompt.md');
  if (existsSync(promptPath)) {
    hash.update('--- prompt.md ---\n');
    hash.update(readFileSync(promptPath));
  }

  // 2. config.json (normalized without version and pack_hash)
  const configPath = join(dir, 'config.json');
  if (existsSync(configPath)) {
    try {
      const cfg = JSON.parse(readFileSync(configPath, 'utf8'));
      const normalizedCfg = { ...cfg };
      delete normalizedCfg.version;
      delete normalizedCfg.pack_hash;
      hash.update('--- config.json ---\n');
      hash.update(JSON.stringify(normalizedCfg));
    } catch {
      hash.update(readFileSync(configPath));
    }
  }

  // 3. manifest.json (normalized without version and pack_hash)
  const manifestPath = join(dir, 'manifest.json');
  if (existsSync(manifestPath)) {
    try {
      const m = JSON.parse(readFileSync(manifestPath, 'utf8'));
      const normalizedManifest = { ...m };
      delete normalizedManifest.version;
      delete normalizedManifest.version_name;
      if (normalizedManifest.prompt_in_a_box) {
        normalizedManifest.prompt_in_a_box = { ...normalizedManifest.prompt_in_a_box };
        delete normalizedManifest.prompt_in_a_box.pack_hash;
      }
      hash.update('--- manifest.json ---\n');
      hash.update(JSON.stringify(normalizedManifest));
    } catch {
      hash.update(readFileSync(manifestPath));
    }
  }

  // 4. Icons
  const iconFiles = ['icon.png', 'icon-16.png', 'icon-32.png', 'icon-48.png', 'icon-128.png', 'icon-512.png'];
  for (const ic of iconFiles) {
    const icPath = join(dir, ic);
    if (existsSync(icPath)) {
      hash.update(`--- ${ic} ---\n`);
      hash.update(readFileSync(icPath));
    }
  }

  // 5. Built files in dist/ (recursively including dist/chunks/, excluding dist/examples/, dotfiles, and sourcemaps)
  const distDir = join(dir, 'dist');
  if (existsSync(distDir)) {
    const relFiles = [];
    const walkDist = (curDir, prefix = '') => {
      for (const entry of readdirSync(curDir, { withFileTypes: true })) {
        if (entry.name.startsWith('.')) continue;
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        const fullPath = join(curDir, entry.name);
        if (entry.isDirectory()) {
          if (!prefix && entry.name === 'examples') continue;
          walkDist(fullPath, rel);
        } else if (entry.isFile() && !entry.name.endsWith('.map')) {
          relFiles.push(rel);
        }
      }
    };
    walkDist(distDir);
    relFiles.sort();
    for (const rel of relFiles) {
      const fullPath = join(distDir, rel);
      try {
        hash.update(`--- dist/${rel} ---\n`);
        hash.update(readFileSync(fullPath));
      } catch {
        // ignore
      }
    }
  }

  return hash.digest('hex');
}

// ─── Semver Bumping ────────────────────────────────────────────────────

export function bumpSemver(currentVersion, releaseType = 'patch') {
  const clean = String(currentVersion || '0.0.1').trim().replace(/^v/, '');
  // If an explicit version like "1.2.3" was passed, use it directly
  if (/^\d+\.\d+\.\d+$/.test(releaseType)) {
    return releaseType;
  }

  const match = clean.match(/^(\d+)\.(\d+)\.(\d+)(.*)$/);
  if (!match) {
    return '0.7.1';
  }

  let major = parseInt(match[1], 10);
  let minor = parseInt(match[2], 10);
  let patch = parseInt(match[3], 10);

  switch (String(releaseType).toLowerCase()) {
    case 'major':
      major += 1;
      minor = 0;
      patch = 0;
      break;
    case 'minor':
      minor += 1;
      patch = 0;
      break;
    case 'patch':
    default:
      patch += 1;
      break;
  }

  return `${major}.${minor}.${patch}`;
}

// ─── File Mutators ─────────────────────────────────────────────────────

function updateJsonField(filePath, updater) {
  if (!existsSync(filePath)) return false;
  try {
    const content = JSON.parse(readFileSync(filePath, 'utf8'));
    updater(content);
    writeFileSync(filePath, JSON.stringify(content, null, 2) + '\n', 'utf8');
    return true;
  } catch (err) {
    console.warn(`Failed to update ${filePath}:`, err);
    return false;
  }
}

export function updateMainProductVersion(newVersion, newHash) {
  // 1. package.json
  updateJsonField(join(repoRoot, 'package.json'), (pkg) => {
    pkg.version = newVersion;
  });

  // 2. package-lock.json
  const lockPath = join(repoRoot, 'package-lock.json');
  if (existsSync(lockPath)) {
    updateJsonField(lockPath, (lock) => {
      lock.version = newVersion;
      if (lock.packages && lock.packages['']) {
        lock.packages[''].version = newVersion;
      }
    });
  }

  // 3. manifest.json
  updateJsonField(join(repoRoot, 'manifest.json'), (m) => {
    m.version = newVersion;
    if (m.prompt_in_a_box) {
      delete m.prompt_in_a_box;
    }
  });

  // 4. config.json
  const rootConfigPath = join(repoRoot, 'config.json');
  if (existsSync(rootConfigPath)) {
    updateJsonField(rootConfigPath, (cfg) => {
      cfg.version = newVersion;
      if (newHash) {
        cfg.pack_hash = newHash;
      }
      if (!cfg.prompt) {
        cfg.prompt = 'prompt.md';
      }
    });
  }

  // 5. scripts/templates
  const tplManifest = join(repoRoot, 'scripts/templates/manifest.json');
  if (existsSync(tplManifest)) {
    updateJsonField(tplManifest, (m) => {
      m.version = newVersion;
      if (m.prompt_in_a_box) {
        delete m.prompt_in_a_box;
      }
    });
  }
  const tplConfig = join(repoRoot, 'scripts/templates/config.json');
  if (existsSync(tplConfig)) {
    updateJsonField(tplConfig, (cfg) => {
      cfg.version = newVersion;
    });
  }
  const tplStudioConfig = join(repoRoot, 'scripts/templates/studio-config.json');
  if (existsSync(tplStudioConfig)) {
    updateJsonField(tplStudioConfig, (cfg) => {
      cfg.version = newVersion;
    });
  }
}

export function updateExampleVersion(exampleName, newVersion, newHash) {
  const exampleDir = resolveValidatedExampleDir(exampleName);
  if (!existsSync(exampleDir)) return;

  const manifestPath = join(exampleDir, 'manifest.json');
  updateJsonField(manifestPath, (m) => {
    m.version = newVersion;
    if (m.prompt_in_a_box) {
      delete m.prompt_in_a_box;
    }
  });

  const configPath = join(exampleDir, 'config.json');
  if (existsSync(configPath)) {
    updateJsonField(configPath, (cfg) => {
      cfg.version = newVersion;
      if (newHash) {
        cfg.pack_hash = newHash;
      }
      if (!cfg.prompt) {
        cfg.prompt = 'prompt.md';
      }
    });
  }
}

// ─── Sync on Pack Handler ──────────────────────────────────────────────

export function syncVersionOnPack(exampleName, options = {}) {
  const targetDir = exampleName ? resolveValidatedExampleDir(exampleName) : repoRoot;
  const manifestPath = join(targetDir, 'manifest.json');
  const configPath = join(targetDir, 'config.json');

  if (!existsSync(manifestPath)) {
    throw new Error(`manifest.json not found in ${targetDir}`);
  }

  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  let config = {};
  if (existsSync(configPath)) {
    try {
      config = JSON.parse(readFileSync(configPath, 'utf8'));
    } catch {}
  }

  const currentVersion = manifest.version || config.version || '0.0.1';
  const previousHash = config.pack_hash || manifest.prompt_in_a_box?.pack_hash;
  const currentHash = computeExtensionContentHash(targetDir);

  if (options.noBump) {
    return {
      bumped: false,
      version: currentVersion,
      hash: currentHash,
      previousHash,
    };
  }

  const hasChanged = previousHash !== currentHash;

  if (options.forceBump || (previousHash && hasChanged)) {
    const releaseType = options.releaseType || 'patch';
    const newVersion = bumpSemver(currentVersion, releaseType);

    if (exampleName) {
      updateExampleVersion(exampleName, newVersion, currentHash);
    } else {
      updateMainProductVersion(newVersion, currentHash);
    }

    const prevShort = previousHash ? previousHash.slice(0, 8) : 'none';
    const currShort = currentHash.slice(0, 8);
    console.log(
      `🔼 Extension contents changed (${prevShort} → ${currShort}) — auto-bumped version: v${currentVersion} → v${newVersion}`,
    );

    return {
      bumped: true,
      version: newVersion,
      previousVersion: currentVersion,
      hash: currentHash,
      previousHash,
    };
  }

  if (!previousHash) {
    // Stamp the hash without bumping if this is the first hashed pack
    if (exampleName) {
      updateExampleVersion(exampleName, currentVersion, currentHash);
    } else {
      updateMainProductVersion(currentVersion, currentHash);
    }
    console.log(`📌 Stamped initial content hash (${currentHash.slice(0, 8)}) for v${currentVersion}`);
    return {
      bumped: false,
      version: currentVersion,
      hash: currentHash,
    };
  }

  console.log(`✅ Extension contents unchanged (${currentHash.slice(0, 8)}) — version remains v${currentVersion}`);
  return {
    bumped: false,
    version: currentVersion,
    hash: currentHash,
    previousHash,
  };
}

// ─── CLI Entrypoint ────────────────────────────────────────────────────

function printStatus() {
  console.log('\n📊 Extension Version & Content Hash Status:');
  console.log('═'.repeat(60));

  // Root
  try {
    const rootManifest = JSON.parse(readFileSync(join(repoRoot, 'manifest.json'), 'utf8'));
    let rootConfig = {};
    const rootConfigPath = join(repoRoot, 'config.json');
    if (existsSync(rootConfigPath)) {
      try {
        rootConfig = JSON.parse(readFileSync(rootConfigPath, 'utf8'));
      } catch {}
    }
    const rootHash = computeExtensionContentHash(repoRoot);
    const savedHash = rootConfig.pack_hash || rootManifest.prompt_in_a_box?.pack_hash || 'not set';
    const match = savedHash === rootHash ? '✅ current' : '⚠️ modified';
    const rootVersion = rootManifest.version || rootConfig.version;
    console.log(`Main Product (prompt-in-a-box):`);
    console.log(`  Version:      ${rootVersion ? `v${rootVersion}` : '(unversioned)'}`);
    console.log(`  Content Hash: ${rootHash.slice(0, 10)}... (${match})`);
  } catch (err) {
    console.log(`Main Product error: ${err.message}`);
  }

  console.log('─'.repeat(60));

  // Examples
  if (existsSync(examplesRoot)) {
    const examples = readdirSync(examplesRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
      .map((d) => d.name)
      .sort();

    for (const ex of examples) {
      const exDir = join(examplesRoot, ex);
      const mPath = join(exDir, 'manifest.json');
      const cPath = join(exDir, 'config.json');
      if (existsSync(mPath)) {
        try {
          const exM = JSON.parse(readFileSync(mPath, 'utf8'));
          let exC = {};
          if (existsSync(cPath)) {
            try {
              exC = JSON.parse(readFileSync(cPath, 'utf8'));
            } catch {}
          }
          const exHash = computeExtensionContentHash(exDir);
          const saved = exC.pack_hash || exM.prompt_in_a_box?.pack_hash || 'not set';
          const match = saved === exHash ? '✅ current' : '⚠️ modified';
          const exVersion = exM.version || exC.version;
          console.log(`Example: ${ex}`);
          console.log(`  Version:      ${exVersion ? `v${exVersion}` : '(inherits template version)'}`);
          console.log(`  Content Hash: ${exHash.slice(0, 10)}... (${match})`);
        } catch {
          // ignore
        }
      }
    }
  }
  console.log('═'.repeat(60) + '\n');
}

// If invoked as a CLI script
const isMainModule =
  Boolean(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  const args = process.argv.slice(2);

  if (args.includes('--status') || args.includes('-s')) {
    printStatus();
    process.exit(0);
  }

  let targetExample = null;
  let releaseType = 'patch';

  for (const arg of args) {
    if (arg.startsWith('--example=')) {
      targetExample = arg.slice(arg.indexOf('=') + 1);
    } else if (['patch', 'minor', 'major'].includes(arg.toLowerCase()) || /^\d+\.\d+\.\d+$/.test(arg)) {
      releaseType = arg.toLowerCase();
    } else if (!arg.startsWith('-')) {
      targetExample = arg;
    }
  }

  if (targetExample) {
    let exampleDir;
    try {
      exampleDir = resolveValidatedExampleDir(targetExample);
    } catch (err) {
      console.error(`❌ ${err.message}`);
      process.exit(1);
    }
    if (!existsSync(exampleDir)) {
      console.error(`❌ Example "${targetExample}" not found.`);
      process.exit(1);
    }
    const manifestPath = join(exampleDir, 'manifest.json');
    if (!existsSync(manifestPath)) {
      console.error(`❌ Example "${targetExample}" does not have a manifest.json to bump.`);
      process.exit(1);
    }
    const m = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const oldV = m.version || '0.0.1';
    const newV = bumpSemver(oldV, releaseType);
    const currentHash = computeExtensionContentHash(exampleDir);
    updateExampleVersion(targetExample, newV, currentHash);
    console.log(`✨ Bumped ${targetExample} version: v${oldV} → v${newV}`);
  } else {
    const rootManifest = JSON.parse(readFileSync(join(repoRoot, 'manifest.json'), 'utf8'));
    const oldV = rootManifest.version || '0.0.1';
    const newV = bumpSemver(oldV, releaseType);
    const currentHash = computeExtensionContentHash(repoRoot);
    updateMainProductVersion(newV, currentHash);
    console.log(`✨ Bumped Main Product version across workspace: v${oldV} → v${newV}`);
  }
}
