#!/usr/bin/env node
/**
 * esbuild driver for the extension.
 *
 * Supports building a specific example as a standalone unpacked extension:
 *   npm run build <example-name>
 *   npm run build -- --example=<example-name>
 *
 * Default built files go to dist/.
 * Standalone example builds go to dist/examples/<example-name>/ (source files
 * under examples/<example-name>/ are never overwritten in place).
 */
import { build, context } from 'esbuild';
import { cpSync, mkdirSync, rmSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { syncVersionOnPack } from './scripts/version.js';
import { mergeExampleManifest } from './scripts/lib/manifest-merge.js';

/**
 * Scans all examples/ subdirectories and generates a catalog of starter templates
 * saved to src/generated-examples.json for Studio consumption.
 */
export function generateExamplesCatalog() {
  const examplesDir = resolve('examples');
  if (!existsSync(examplesDir)) {
    return [];
  }
  const dirents = readdirSync(examplesDir, { withFileTypes: true })
    .filter((dirent) => dirent.isDirectory() && !dirent.name.startsWith('.'))
    .sort((a, b) => a.name.localeCompare(b.name));

  const catalog = [];

  for (const dirent of dirents) {
    const slug = dirent.name;
    const exampleDir = join(examplesDir, slug);

    const manifestPath = join(exampleDir, 'manifest.json');
    const configPath = join(exampleDir, 'config.json');
    const promptPath = join(exampleDir, 'prompt.md');

    let manifest = {};
    if (existsSync(manifestPath)) {
      try {
        manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      } catch (err) {
        console.warn(`Warning: Could not parse manifest for example ${slug}:`, err.message);
      }
    }

    let config = {};
    if (existsSync(configPath)) {
      try {
        config = JSON.parse(readFileSync(configPath, 'utf8'));
      } catch (err) {
        console.warn(`Warning: Could not parse config for example ${slug}:`, err.message);
      }
    }

    let prompt = '';
    if (existsSync(promptPath)) {
      try {
        prompt = readFileSync(promptPath, 'utf8');
      } catch (err) {
        console.warn(`Warning: Could not read prompt for example ${slug}:`, err.message);
      }
    }

    // Determine clean name
    let name = manifest.name;
    if (!name && prompt) {
      const match = prompt.match(/^#\s+(.+)$/m);
      if (match) {
        name = match[1].trim();
      }
    }
    if (!name) {
      name = slug
        .split('-')
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' ');
    }

    // Determine clean description
    let description = manifest.description;
    if (!description && prompt) {
      const lines = prompt.split('\n');
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed && !trimmed.startsWith('#') && !trimmed.startsWith('```')) {
          description = trimmed;
          break;
        }
      }
    }
    if (!description) {
      description = `Standalone ${name} Chrome Extension built with prompt-in-a-box.`;
    }

    // Determine permissions
    let permissions = manifest.permissions;
    if (!Array.isArray(permissions) || permissions.length === 0) {
      permissions = ['storage', 'alarms'];
    }

    const optional_permissions = Array.isArray(manifest.optional_permissions)
      ? manifest.optional_permissions
      : [];

    // If prompt mentions permissions and manifest wasn't explicit, check prompt
    if (!existsSync(manifestPath) && prompt) {
      const permMatch = prompt.match(/##\s+Required permissions\s*\n+([^#\n]+)/i);
      if (permMatch) {
        const rawPerms = permMatch[1].match(/`([^`]+)`/g);
        if (rawPerms) {
          for (const raw of rawPerms) {
            const p = raw.replace(/`/g, '').trim();
            if (p && !permissions.includes(p)) {
              permissions.push(p);
            }
          }
        }
      }
    }

    const host_permissions = Array.isArray(manifest.host_permissions)
      ? manifest.host_permissions
      : ['<all_urls>'];

    let alarmMinutes = 30;
    if (config.schedule?.defaultAlarmMinutes !== undefined) {
      alarmMinutes = config.schedule.defaultAlarmMinutes;
    } else if (manifest.prompt_in_a_box?.alarm_minutes !== undefined) {
      alarmMinutes = manifest.prompt_in_a_box.alarm_minutes;
    }

    // Support both config.json's `{ fields: [...] }` object and legacy array form (#26)
    const agentSettings = Array.isArray(config.agentSettings)
      ? config.agentSettings
      : Array.isArray(config.agentSettings?.fields)
        ? config.agentSettings.fields
        : undefined;
    const uiConfig = config.ui || undefined;
    const commands = manifest.commands || undefined;
    const omnibox = manifest.omnibox || undefined;

    catalog.push({
      id: `example-${slug}`,
      slug,
      name,
      description,
      prompt,
      permissions,
      optional_permissions,
      host_permissions,
      alarmMinutes,
      agentSettings,
      uiConfig,
      ...(commands ? { commands } : {}),
      ...(omnibox ? { omnibox } : {}),
    });
  }

  const outputPath = resolve('src/generated-examples.json');
  writeFileSync(outputPath, JSON.stringify(catalog, null, 2) + '\n', 'utf8');
  console.log(`📦 Generated examples catalog (${catalog.length} templates) → src/generated-examples.json`);
  return catalog;
}

/**
 * Prepares a built example directory by writing any pack_hash into config.json
 * and ensuring prompt_in_a_box is stripped from manifest.json.
 */
export function packExample(exampleName, targetDir = join('dist', 'examples', exampleName)) {
  const exampleManifest = join(targetDir, 'manifest.json');
  const exampleConfig = join(targetDir, 'config.json');

  let packHash = null;

  if (existsSync(exampleManifest)) {
    try {
      const manifest = JSON.parse(readFileSync(exampleManifest, 'utf8'));
      if (manifest.prompt_in_a_box) {
        if (manifest.prompt_in_a_box.pack_hash) {
          packHash = manifest.prompt_in_a_box.pack_hash;
        }
        delete manifest.prompt_in_a_box;
        writeFileSync(exampleManifest, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
        console.log(`🧹 Stripped prompt_in_a_box from ${exampleManifest}`);
      }
    } catch (err) {
      console.warn(`Warning: Could not process manifest in packExample:`, err.message);
    }
  }

  if (existsSync(exampleConfig) && packHash) {
    try {
      const config = JSON.parse(readFileSync(exampleConfig, 'utf8'));
      config.pack_hash = packHash;
      writeFileSync(exampleConfig, JSON.stringify(config, null, 2) + '\n', 'utf8');
      console.log(`📝 Updated pack_hash in ${exampleConfig}`);
    } catch (err) {
      console.warn(`Warning: Could not update config in packExample:`, err.message);
    }
  }
}

export { mergeExampleManifest };

const MCP_STUB = resolve('src/stubs/mcp-sdk.ts');
const NODE_MODULE_STUB = resolve('src/stubs/node-module.ts');
const NODE_BUILTIN_STUB = resolve('src/stubs/node-only.ts');

/**
 * esbuild plugin: redirect agent-do's node-only imports to SW-safe
 * stubs.
 */
const stubNodeOnlyImports = {
  name: 'stub-node-only-imports',
  setup(buildApi) {
    buildApi.onResolve({ filter: /^@modelcontextprotocol\/sdk\// }, () => ({
      path: MCP_STUB,
    }));
    buildApi.onResolve({ filter: /^node:module$/ }, () => ({
      path: NODE_MODULE_STUB,
    }));
    buildApi.onResolve({ filter: /^node:/ }, () => ({
      path: NODE_BUILTIN_STUB,
    }));
    buildApi.onResolve({ filter: /^just-bash$/ }, () => ({
      path: NODE_BUILTIN_STUB,
    }));
  },
};

async function runCli() {
  const args = process.argv.slice(2);
  const watch = args.includes('--watch');
  const prod = args.includes('--prod');
  const noBump = args.includes('--no-bump') || Boolean(process.env.PIB_NO_BUMP);

  let exampleName = null;
  for (const arg of args) {
    if (arg.startsWith('--example=')) {
      exampleName = arg.split('=')[1];
    } else if (!arg.startsWith('-') && arg !== 'default') {
      exampleName = arg;
    }
  }

  let outDir = 'dist';
  let exampleBuildRoot = null;

  if (exampleName) {
    const examplesDir = resolve('examples');
    const examples = readdirSync(examplesDir, { withFileTypes: true })
      .filter((dirent) => dirent.isDirectory() && !dirent.name.startsWith('.'))
      .map((dirent) => dirent.name);

    if (!examples.includes(exampleName)) {
      console.error(`\n❌ Error: Example "${exampleName}" not found.\n`);
      console.error('Available examples:');
      for (const ex of examples) {
        console.error(`  - ${ex}`);
      }
      process.exit(1);
    }

    const exampleDir = join('examples', exampleName);
    exampleBuildRoot = join('dist', 'examples', exampleName);
    outDir = join(exampleBuildRoot, 'dist');
    console.log(`🔨 Building standalone example "${exampleName}" → ${exampleBuildRoot}/...`);

    const sourcePromptPath = join(exampleDir, 'prompt.md');
    if (!existsSync(sourcePromptPath)) {
      console.error(`❌ Error: Example "${exampleName}" is missing "prompt.md".`);
      process.exit(1);
    }

    mkdirSync(exampleBuildRoot, { recursive: true });
    cpSync(sourcePromptPath, join(exampleBuildRoot, 'prompt.md'));

    // Merge manifest into build output WITHOUT overwriting source examples/<name>/manifest.json (#25)
    const defaultManifestPath = resolve('scripts/templates/manifest.json');
    if (existsSync(defaultManifestPath)) {
      try {
        const templateManifest = JSON.parse(readFileSync(defaultManifestPath, 'utf8'));
        const sourceManifestPath = join(exampleDir, 'manifest.json');
        const sourceManifest = existsSync(sourceManifestPath)
          ? JSON.parse(readFileSync(sourceManifestPath, 'utf8'))
          : null;

        const mergedManifest = mergeExampleManifest(templateManifest, sourceManifest, exampleName);
        const builtManifestPath = join(exampleBuildRoot, 'manifest.json');
        writeFileSync(builtManifestPath, JSON.stringify(mergedManifest, null, 2) + '\n', 'utf8');
        console.log(`✨ Merged manifest written to ${builtManifestPath} (source untouched)`);
      } catch (err) {
        console.error(`❌ Error building manifest for example:`, err.message);
        process.exit(1);
      }
    }

    // Copy config.json (or template fallback) into build output
    const sourceConfigPath = join(exampleDir, 'config.json');
    const builtConfigPath = join(exampleBuildRoot, 'config.json');
    if (existsSync(sourceConfigPath)) {
      cpSync(sourceConfigPath, builtConfigPath);
    } else {
      const templateConfig = resolve('scripts/templates/config.json');
      if (existsSync(templateConfig)) {
        cpSync(templateConfig, builtConfigPath);
      } else if (existsSync('config.json')) {
        cpSync('config.json', builtConfigPath);
      }
    }

    // Copy icons (example icons if present, fallback to root icons) into build output
    const iconFiles = ['icon.png', 'icon-16.png', 'icon-32.png', 'icon-48.png', 'icon-128.png'];
    for (const iconFile of iconFiles) {
      const sourceIcon = join(exampleDir, iconFile);
      const destIcon = join(exampleBuildRoot, iconFile);
      if (existsSync(sourceIcon)) {
        cpSync(sourceIcon, destIcon);
      } else if (existsSync(iconFile)) {
        cpSync(iconFile, destIcon);
      }
    }

    packExample(exampleName, exampleBuildRoot);
  } else {
    console.log('🔨 Building default workspace extension → dist/...');
  }

  const common = {
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: ['chrome120'],
    sourcemap: prod ? false : 'linked',
    minify: prod,
    logLevel: 'info',
    plugins: [stubNodeOnlyImports],
    banner: {
      js: 'globalThis.__zod_globalConfig = Object.assign(globalThis.__zod_globalConfig || {}, { jitless: true });',
    },
    define: {
      'import.meta.vitest': 'undefined',
    },
  };

  const includeStudio = !exampleName || args.includes('--with-studio');

  const entries = [
    { in: 'src/background.ts', out: join(outDir, 'background.js') },
    { in: 'src/popup.ts', out: join(outDir, 'popup.js') },
    { in: 'src/sidepanel.ts', out: join(outDir, 'sidepanel.js') },
    { in: 'src/options.ts', out: join(outDir, 'options.js') },
    { in: 'src/offscreen.ts', out: join(outDir, 'offscreen.js') },
    { in: 'src/artifacts-browser.ts', out: join(outDir, 'artifacts-browser.js') },
    { in: 'src/sandbox.ts', out: join(outDir, 'sandbox.js') },
  ];

  if (includeStudio) {
    entries.push({ in: 'src/studio.ts', out: join(outDir, 'studio.js') });
  }

  generateExamplesCatalog();
  mkdirSync(outDir, { recursive: true });
  // Copy static assets that aren't TS sources.
  cpSync('src/popup.html', join(outDir, 'popup.html'));
  cpSync('src/sidepanel.html', join(outDir, 'sidepanel.html'));
  cpSync('src/ui-renderer.css', join(outDir, 'ui-renderer.css'));
  cpSync('src/options.html', join(outDir, 'options.html'));
  cpSync('src/offscreen.html', join(outDir, 'offscreen.html'));
  cpSync('src/artifacts.html', join(outDir, 'artifacts.html'));
  cpSync('src/sandbox.html', join(outDir, 'sandbox.html'));

  if (includeStudio) {
    cpSync('src/studio.html', join(outDir, 'studio.html'));
  } else {
    rmSync(join(outDir, 'studio.html'), { force: true });
    rmSync(join(outDir, 'studio.js'), { force: true });
    rmSync(join(outDir, 'studio.js.map'), { force: true });
  }

  if (watch) {
    for (const e of entries) {
      const ctx = await context({
        ...common,
        entryPoints: [e.in],
        outfile: e.out,
      });
      await ctx.watch();
      console.log(`watching ${e.in} → ${e.out}`);
    }
    return;
  }

  for (const e of entries) {
    await build({ ...common, entryPoints: [e.in], outfile: e.out });
  }
  console.log('build complete');

  if (exampleBuildRoot) {
    console.log(`📂 Standalone unpacked extension ready at: ${resolve(exampleBuildRoot)}`);
  }

  if (!watch && !process.env.PIB_PACK_RUNNING && !noBump && !exampleName) {
    syncVersionOnPack(null);
  }
}

const isMainModule =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  runCli().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
