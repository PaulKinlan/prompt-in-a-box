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
 * Extracts backtick-quoted Chrome permissions declared under a
 * `## Required permissions` section in a prompt.md file.
 */
export function extractPermissionsFromPrompt(prompt) {
  if (!prompt) return [];
  const permMatch = prompt.match(/##\s+Required permissions\s*\n+([^#\n]+)/i);
  if (!permMatch) return [];
  const rawPerms = permMatch[1].match(/`([^`]+)`/g);
  if (!rawPerms) return [];
  const perms = [];
  for (const raw of rawPerms) {
    const p = raw.replace(/`/g, '').trim();
    if (p && !perms.includes(p)) {
      perms.push(p);
    }
  }
  return perms;
}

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
      for (const p of extractPermissionsFromPrompt(prompt)) {
        if (!permissions.includes(p)) {
          permissions.push(p);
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

export { mergeExampleManifest };

function assembleExampleDirectory(exampleName, exampleBuildRoot) {
  const exampleDir = join('examples', exampleName);
  const sourcePromptPath = join(exampleDir, 'prompt.md');
  if (!existsSync(sourcePromptPath)) {
    throw new Error(`Example "${exampleName}" is missing "prompt.md".`);
  }

  mkdirSync(exampleBuildRoot, { recursive: true });
  cpSync(sourcePromptPath, join(exampleBuildRoot, 'prompt.md'));

  // Merge manifest into build output WITHOUT overwriting source examples/<name>/manifest.json (#25)
  const defaultManifestPath = resolve('scripts/templates/manifest.json');
  if (existsSync(defaultManifestPath)) {
    const templateManifest = JSON.parse(readFileSync(defaultManifestPath, 'utf8'));
    const sourceManifestPath = join(exampleDir, 'manifest.json');
    let sourceManifest = existsSync(sourceManifestPath)
      ? JSON.parse(readFileSync(sourceManifestPath, 'utf8'))
      : null;

    if (!sourceManifest) {
      const promptContent = readFileSync(sourcePromptPath, 'utf8');
      const extractedPermissions = extractPermissionsFromPrompt(promptContent);
      if (extractedPermissions.length > 0) {
        const titleCaseName = exampleName
          .split('-')
          .filter(Boolean)
          .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
          .join(' ');
        sourceManifest = {
          name: titleCaseName,
          description: `Standalone ${titleCaseName} Chrome Extension built with prompt-in-a-box.`,
          permissions: extractedPermissions,
        };
      }
    }

    const mergedManifest = mergeExampleManifest(templateManifest, sourceManifest, exampleName);
    const builtManifestPath = join(exampleBuildRoot, 'manifest.json');
    writeFileSync(builtManifestPath, JSON.stringify(mergedManifest, null, 2) + '\n', 'utf8');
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
}

async function runCli() {
  const args = process.argv.slice(2);
  const watch = args.includes('--watch');
  const prod = args.includes('--prod');
  const allExamples = args.includes('--all-examples') || args.includes('--all');
  const noBump = args.includes('--no-bump') || Boolean(process.env.PIB_NO_BUMP);
  const bump = args.includes('--bump') && !noBump;

  let exampleName = null;
  for (const arg of args) {
    if (arg.startsWith('--example=')) {
      exampleName = arg.split('=')[1];
    } else if (!arg.startsWith('-') && arg !== 'default') {
      exampleName = arg;
    }
  }

  const examplesDir = resolve('examples');
  const availableExamples = existsSync(examplesDir)
    ? readdirSync(examplesDir, { withFileTypes: true })
        .filter((dirent) => dirent.isDirectory() && !dirent.name.startsWith('.'))
        .map((dirent) => dirent.name)
        .sort()
    : [];

  let outDir = 'dist';
  let exampleBuildRoot = null;

  if (exampleName && !allExamples) {
    if (!availableExamples.includes(exampleName)) {
      console.error(`\n❌ Error: Example "${exampleName}" not found.\n`);
      console.error('Available examples:');
      for (const ex of availableExamples) {
        console.error(`  - ${ex}`);
      }
      process.exit(1);
    }

    exampleBuildRoot = join('dist', 'examples', exampleName);
    outDir = join(exampleBuildRoot, 'dist');
    console.log(`🔨 Building standalone example "${exampleName}" → ${exampleBuildRoot}/...`);

    try {
      assembleExampleDirectory(exampleName, exampleBuildRoot);
      console.log(`✨ Merged manifest written to ${join(exampleBuildRoot, 'manifest.json')} (source untouched)`);
    } catch (err) {
      console.error(`❌ Error building example "${exampleName}":`, err.message);
      process.exit(1);
    }
  } else if (allExamples) {
    console.log(`🔨 Building workspace + all ${availableExamples.length} standalone examples → dist/examples/<slug>/...`);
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
    define: {
      'import.meta.vitest': 'undefined',
    },
  };

  const includeStudioInExamples = args.includes('--with-studio');
  const includeStudio = !exampleName || includeStudioInExamples;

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

  if (allExamples) {
    const runtimeFiles = [
      'background.js',
      'popup.js',
      'sidepanel.js',
      'options.js',
      'offscreen.js',
      'artifacts-browser.js',
      'sandbox.js',
      'popup.html',
      'sidepanel.html',
      'ui-renderer.css',
      'options.html',
      'offscreen.html',
      'artifacts.html',
      'sandbox.html',
      ...(prod
        ? []
        : [
            'background.js.map',
            'popup.js.map',
            'sidepanel.js.map',
            'options.js.map',
            'offscreen.js.map',
            'artifacts-browser.js.map',
            'sandbox.js.map',
          ]),
      ...(includeStudioInExamples
        ? ['studio.html', 'studio.js', ...(prod ? [] : ['studio.js.map'])]
        : []),
    ];

    for (const slug of availableExamples) {
      const targetRoot = join('dist', 'examples', slug);
      const targetDist = join(targetRoot, 'dist');
      assembleExampleDirectory(slug, targetRoot);
      mkdirSync(targetDist, { recursive: true });
      for (const f of runtimeFiles) {
        const srcFile = join(outDir, f);
        if (existsSync(srcFile)) {
          cpSync(srcFile, join(targetDist, f));
        }
      }
      if (!includeStudioInExamples) {
        rmSync(join(targetDist, 'studio.html'), { force: true });
        rmSync(join(targetDist, 'studio.js'), { force: true });
        rmSync(join(targetDist, 'studio.js.map'), { force: true });
      }
    }
    console.log(`📂 Built all ${availableExamples.length} standalone unpacked extensions → ${resolve('dist/examples')}/`);
  }

  console.log('build complete');

  if (exampleBuildRoot) {
    console.log(`📂 Standalone unpacked extension ready at: ${resolve(exampleBuildRoot)}`);
  }

  if (!watch && !process.env.PIB_PACK_RUNNING && bump && !exampleName) {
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
