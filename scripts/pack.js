#!/usr/bin/env node
/**
 * Packs the extension into a Chrome-loadable .zip.
 *
 * Supports zipping specific examples:
 *   npm run pack <example-name>
 *   npm run pack -- --example=<example-name>
 *
 * This builds the example into dist/examples/<example-name>/
 * and zips the built output into examples/<example-name>/<example-name>-<version>.zip
 * (and examples/<example-name>/<example-name>.zip).
 *
 * Default workspace is built under dist/ and zipped into prompt-in-a-box.zip.
 * Passes `--prod` to build.js by default (use `--dev` to opt out).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, rmSync, statSync, mkdirSync, cpSync, readdirSync, readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { syncVersionOnPack, computeExtensionContentHash } from './version.js';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
process.chdir(repoRoot);

// Helper to get available examples
const getExamples = () => {
  try {
    return readdirSync('examples', { withFileTypes: true })
      .filter(dirent => dirent.isDirectory() && !dirent.name.startsWith('.'))
      .map(dirent => dirent.name)
      .sort();
  } catch (err) {
    return [];
  }
};

const examples = getExamples();

// Parse command line arguments
const args = process.argv.slice(2);
const isDev = args.includes('--dev');
const withStudio = args.includes('--with-studio');
let exampleName = null;
for (const arg of args) {
  if (arg.startsWith('--example=')) {
    exampleName = arg.slice(arg.indexOf('=') + 1);
  } else if (!arg.startsWith('-') && arg !== 'default') {
    exampleName = arg;
  }
}

if (exampleName) {
  if (!examples.includes(exampleName)) {
    console.error(`\n❌ Error: Example "${exampleName}" not found.\n`);
    console.error('Available examples:');
    for (const ex of examples) {
      console.error(`  - ${ex}`);
    }
    process.exit(1);
  }

  if (!process.env.PIB_SKIP_BUILD) {
    console.log(`📦 Building standalone example "${exampleName}"...`);
    try {
      // 1. Run build for this specific example
      const buildArgs = ['build.js', exampleName];
      if (!isDev) buildArgs.push('--prod');
      if (withStudio) buildArgs.push('--with-studio');
      execFileSync(process.execPath, buildArgs, {
        stdio: 'inherit',
        env: { ...process.env, PIB_PACK_RUNNING: '1' },
      });
    } catch (err) {
      console.error(`\n❌ Error building example "${exampleName}":`, err.message);
      process.exit(1);
    }
  }

  const exampleDir = join('examples', exampleName);
  const builtExampleDir = join('dist', 'examples', exampleName);
  const absoluteExampleDir = resolve(exampleDir);
  const absoluteBuiltDir = resolve(builtExampleDir);

  // 1b. Read version and content hash from the built standalone output (never mutating source partial manifests)
  const builtManifestPath = join(absoluteBuiltDir, 'manifest.json');
  const builtManifest = existsSync(builtManifestPath)
    ? JSON.parse(readFileSync(builtManifestPath, 'utf8'))
    : {};
  const versionInfo = {
    version: builtManifest.version || '0.1.0',
    hash: computeExtensionContentHash(absoluteBuiltDir),
  };

  const versionedZipName = `${exampleName}-${versionInfo.version}.zip`;
  const canonicalZipName = `${exampleName}.zip`;
  const absoluteVersionedZipPath = join(absoluteExampleDir, versionedZipName);
  const absoluteCanonicalZipPath = join(absoluteExampleDir, canonicalZipName);

  // 2. Remove old zip files inside example folder so stale versions do not linger
  for (const entry of readdirSync(absoluteExampleDir)) {
    if (entry.endsWith('.zip')) {
      try {
        rmSync(join(absoluteExampleDir, entry));
      } catch {}
    }
  }

  // Ensure all required files exist in the built standalone directory
  const REQUIRED = [
    'manifest.json',
    'prompt.md',
    'icon.png',
    'icon-16.png',
    'icon-32.png',
    'icon-48.png',
    'icon-128.png',
    'dist/background.js',
    'dist/popup.js',
    'dist/popup.html',
    'dist/sidepanel.js',
    'dist/sidepanel.html',
    'dist/ui-renderer.css',
    'dist/options.js',
    'dist/options.html',
    'dist/offscreen.js',
    'dist/offscreen.html',
    'dist/artifacts.html',
    'dist/artifacts-browser.js',
    'dist/sandbox.html',
    'dist/sandbox.js',
  ];

  const missing = REQUIRED.filter((f) => !existsSync(join(builtExampleDir, f)));
  if (missing.length) {
    console.error('\n❌ Error: Missing required built files in standalone example output.');
    for (const f of missing) console.error('  -', join(builtExampleDir, f));
    process.exit(1);
  }

  console.log(`\n📦 Zipping example extension from "${builtExampleDir}"...`);

  try {
    // 3. Zip inside the built standalone directory so all files are at the root level of the zip
    const zipArgs = ['-r', absoluteVersionedZipPath, '.', '-x', '*.map', '*.zip'];
    if (!withStudio) {
      zipArgs.push(
        'dist/studio.html',
        'dist/studio.js',
        'dist/examples-catalog.json',
        'dist/runtime-manifest.json',
      );
    }
    execFileSync('zip', zipArgs, {
      cwd: absoluteBuiltDir,
      stdio: 'inherit',
    });

    // Also copy to unversioned canonical zip file
    cpSync(absoluteVersionedZipPath, absoluteCanonicalZipPath);

    const size = (statSync(absoluteVersionedZipPath).size / 1024).toFixed(1);
    console.log(`\n✨ Successfully built and packaged standalone example v${versionInfo.version}!`);
    console.log(`📂 Unpacked extension folder:  file://${absoluteBuiltDir}`);
    console.log(`📦 Versioned zip file:        file://${absoluteVersionedZipPath} (${size} kB)`);
    console.log(`📦 Standalone zip file:        file://${absoluteCanonicalZipPath}`);
    console.log(`🔖 Version:                   v${versionInfo.version}`);
    console.log(`🔑 Content Hash:             ${versionInfo.hash.slice(0, 16)}...`);
    console.log('\nLoad either unpacked folder directly in chrome://extensions or upload the ZIP to the Chrome Web Store.');
  } catch (err) {
    console.error('\n❌ Error during zipping:', err.message);
    process.exit(1);
  }
} else {
  // --- Default Root Extension Pack ---
  if (!process.env.PIB_SKIP_BUILD) {
    console.log('📦 Building default workspace extension...');
    try {
      const buildArgs = ['build.js'];
      if (!isDev) buildArgs.push('--prod');
      execFileSync(process.execPath, buildArgs, {
        stdio: 'inherit',
        env: { ...process.env, PIB_PACK_RUNNING: '1' },
      });
    } catch (err) {
      console.error('\n❌ Error building default workspace:', err.message);
      process.exit(1);
    }
  }

  // Check content hash and sync/bump version if contents changed
  const versionInfo = syncVersionOnPack(null, {
    forceBump: args.includes('--force-bump'),
    noBump: args.includes('--no-bump'),
    releaseType: args.includes('--minor') ? 'minor' : args.includes('--major') ? 'major' : 'patch',
  });

  const versionedZipName = `prompt-in-a-box-${versionInfo.version}.zip`;
  const canonicalZipName = 'prompt-in-a-box.zip';

  // Clean up any old prompt-in-a-box-*.zip and prompt-in-a-box.zip in repo root
  for (const entry of readdirSync('.')) {
    if (entry.startsWith('prompt-in-a-box') && entry.endsWith('.zip')) {
      try {
        rmSync(entry);
      } catch {}
    }
  }

  const REQUIRED_DIST = [
    'dist/background.js',
    'dist/popup.js',
    'dist/popup.html',
    'dist/sidepanel.js',
    'dist/sidepanel.html',
    'dist/ui-renderer.css',
    'dist/options.js',
    'dist/options.html',
    'dist/offscreen.js',
    'dist/offscreen.html',
    'dist/artifacts.html',
    'dist/artifacts-browser.js',
    'dist/sandbox.html',
    'dist/sandbox.js',
    'dist/studio.html',
    'dist/studio.js',
    'dist/runtime-manifest.json',
  ];

  const ICON_FILES = ['icon.png', 'icon-16.png', 'icon-32.png', 'icon-48.png', 'icon-128.png'];
  const missing = [...REQUIRED_DIST, 'dist/chunks', ...ICON_FILES, 'prompt.md', 'manifest.json'].filter(
    (f) => !existsSync(f),
  );
  if (missing.length) {
    console.error('\n❌ Error: Missing required files for default pack.');
    for (const f of missing) console.error('  -', f);
    process.exit(1);
  }

  // Setup staging directory for root pack to ensure clean files
  const STAGING_DIR = '.temp-pack';
  if (existsSync(STAGING_DIR)) {
    rmSync(STAGING_DIR, { recursive: true, force: true });
  }

  mkdirSync(STAGING_DIR);
  mkdirSync(join(STAGING_DIR, 'dist'));

  // Copy files to staging
  cpSync('prompt.md', join(STAGING_DIR, 'prompt.md'));
  cpSync('manifest.json', join(STAGING_DIR, 'manifest.json'));
  if (existsSync('config.json')) {
    cpSync('config.json', join(STAGING_DIR, 'config.json'));
  }
  for (const f of ICON_FILES) {
    cpSync(f, join(STAGING_DIR, f));
  }

  // Copy dist files (including shared ESM chunks & runtime-manifest.json)
  for (const f of REQUIRED_DIST) {
    cpSync(f, join(STAGING_DIR, f));
  }
  if (existsSync('dist/chunks')) {
    cpSync('dist/chunks', join(STAGING_DIR, 'dist/chunks'), { recursive: true });
  }
  if (existsSync('dist/runtime-manifest.json')) {
    cpSync('dist/runtime-manifest.json', join(STAGING_DIR, 'dist/runtime-manifest.json'));
  }

  console.log('\n📦 Zipping default extension into root ZIP...');
  try {
    execFileSync('zip', ['-r', resolve(versionedZipName), '.', '-x', '*.map'], {
      cwd: resolve(STAGING_DIR),
      stdio: 'inherit',
    });

    // Also copy to canonical prompt-in-a-box.zip
    cpSync(resolve(versionedZipName), resolve(canonicalZipName));

    const size = (statSync(versionedZipName).size / 1024).toFixed(1);
    console.log(`\n✨ Packed ${versionedZipName} v${versionInfo.version} (${size} kB) successfully at repository root!`);
    console.log(`📦 Latest alias:  ${canonicalZipName}`);
    console.log(`🔖 Version:       v${versionInfo.version}`);
    console.log(`🔑 Content Hash: ${versionInfo.hash.slice(0, 16)}...`);
  } catch (err) {
    console.error('\n❌ Error during zipping default extension:', err.message);
    process.exit(1);
  } finally {
    if (existsSync(STAGING_DIR)) {
      rmSync(STAGING_DIR, { recursive: true, force: true });
    }
  }
}
