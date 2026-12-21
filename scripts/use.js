#!/usr/bin/env node
/**
 * Activates an example by copying its prompt.md and merging its manifest.json
 * (if present) onto the baseline MV3 template at the repository root.
 *
 * Backs up the previous root files to `.pib-backup/` before overwriting.
 *
 * Usage:
 *   npm run use <example-name>
 *   npm run use default
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractPermissionsFromPrompt, mergeExampleManifest } from './lib/manifest-merge.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

const examplesDir = path.join(repoRoot, 'examples');
const templatesDir = path.join(repoRoot, 'scripts', 'templates');
const backupDir = path.join(repoRoot, '.pib-backup');

const getExamples = () => {
  try {
    return fs.readdirSync(examplesDir, { withFileTypes: true })
      .filter((dirent) => dirent.isDirectory() && !dirent.name.startsWith('.'))
      .map((dirent) => dirent.name)
      .sort();
  } catch (err) {
    console.error('Error reading examples directory:', err.message);
    return [];
  }
};

function backupRootFiles() {
  fs.mkdirSync(backupDir, { recursive: true });
  for (const filename of ['prompt.md', 'manifest.json', 'config.json']) {
    const src = path.join(repoRoot, filename);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(backupDir, filename));
    }
  }
}

const examples = getExamples();
const target = process.argv[2];

if (!target) {
  console.log('\n🔍 Prompt in a Box - Example Switcher');
  console.log('Usage: npm run use <example-name> | default | reset\n');
  console.log('Available examples:');
  for (const ex of examples) {
    console.log(`  - ${ex}`);
  }
  console.log('\nSpecial options:');
  console.log('  - default / reset : Restore the default Studio Hub workspace\n');
  process.exit(0);
}

if (target === 'default' || target === 'reset') {
  const studioPrompt = path.join(templatesDir, 'studio-prompt.md');
  const fallbackPrompt = path.join(templatesDir, 'prompt.md');
  const defaultPrompt = fs.existsSync(studioPrompt) ? studioPrompt : fallbackPrompt;
  const defaultManifest = path.join(templatesDir, 'manifest.json');

  if (!fs.existsSync(defaultPrompt) || !fs.existsSync(defaultManifest)) {
    console.error('Error: Baseline templates not found in scripts/templates/');
    process.exit(1);
  }

  backupRootFiles();

  fs.copyFileSync(defaultPrompt, path.join(repoRoot, 'prompt.md'));
  fs.copyFileSync(defaultManifest, path.join(repoRoot, 'manifest.json'));

  const studioConfig = path.join(templatesDir, 'studio-config.json');
  const fallbackConfig = path.join(templatesDir, 'config.json');
  const defaultConfig = fs.existsSync(studioConfig) ? studioConfig : fallbackConfig;
  if (fs.existsSync(defaultConfig)) {
    fs.copyFileSync(defaultConfig, path.join(repoRoot, 'config.json'));
  }

  console.log('\n✨ Restored default Studio Hub prompt.md, manifest.json, and config.json!');
  console.log('   (Previous root files backed up to .pib-backup/)');
  process.exit(0);
}

if (!examples.includes(target)) {
  console.error(`\n❌ Error: Example "${target}" not found.\n`);
  console.error('Available examples:');
  for (const ex of examples) {
    console.error(`  - ${ex}`);
  }
  process.exit(1);
}

const exampleDir = path.join(examplesDir, target);
const examplePrompt = path.join(exampleDir, 'prompt.md');
const exampleManifestPath = path.join(exampleDir, 'manifest.json');
const defaultManifestPath = path.join(templatesDir, 'manifest.json');

if (!fs.existsSync(examplePrompt)) {
  console.error(`\n❌ Error: Example "${target}" is missing "prompt.md".`);
  process.exit(1);
}

backupRootFiles();

// Copy prompt.md
fs.copyFileSync(examplePrompt, path.join(repoRoot, 'prompt.md'));
console.log(`📝 Copied examples/${target}/prompt.md -> prompt.md`);

// Merge manifest.json onto baseline template so partial example manifests stay valid MV3 (#25)
if (fs.existsSync(defaultManifestPath)) {
  const templateManifest = JSON.parse(fs.readFileSync(defaultManifestPath, 'utf8'));
  let sourceManifest = fs.existsSync(exampleManifestPath)
    ? JSON.parse(fs.readFileSync(exampleManifestPath, 'utf8'))
    : null;

  if (!sourceManifest) {
    const promptContent = fs.readFileSync(examplePrompt, 'utf8');
    const extractedPermissions = extractPermissionsFromPrompt(promptContent);
    const titleCaseName = target
      .split('-')
      .filter(Boolean)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(' ');
    const needsAllUrls = extractedPermissions.some(
      (p) => p === 'scripting' || p === 'webNavigation' || p === 'cookies',
    );
    sourceManifest = {
      name: titleCaseName,
      description: `Standalone ${titleCaseName} Chrome Extension built with prompt-in-a-box.`,
      ...(extractedPermissions.length > 0 ? { permissions: extractedPermissions } : {}),
      host_permissions: needsAllUrls ? ['<all_urls>'] : [],
    };
  }

  const merged = mergeExampleManifest(templateManifest, sourceManifest, target);
  fs.writeFileSync(
    path.join(repoRoot, 'manifest.json'),
    JSON.stringify(merged, null, 2) + '\n',
    'utf8',
  );
  console.log(
    fs.existsSync(exampleManifestPath)
      ? `📋 Merged examples/${target}/manifest.json onto baseline -> manifest.json`
      : `📋 Generated merged baseline manifest for "${target}" -> manifest.json`,
  );
}

// Copy config.json or restore default template
const exampleConfig = path.join(exampleDir, 'config.json');
if (fs.existsSync(exampleConfig)) {
  fs.copyFileSync(exampleConfig, path.join(repoRoot, 'config.json'));
  console.log(`⚙️ Copied examples/${target}/config.json -> config.json (custom config)`);
} else {
  const defaultConfig = path.join(templatesDir, 'config.json');
  if (fs.existsSync(defaultConfig)) {
    fs.copyFileSync(defaultConfig, path.join(repoRoot, 'config.json'));
    console.log(`⚙️ No custom config.json found. Restored baseline to config.json`);
  }
}

console.log(`\n✨ Activated example "${target}"! (Previous root files backed up to .pib-backup/)`);
console.log('👉 Next steps:');
console.log('   1. Run `npm run build` to update the extension logic.');
console.log('   2. Reload the extension in chrome://extensions to apply changes.\n');
