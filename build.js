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
import { build, context, transform } from 'esbuild';
import { cpSync, mkdirSync, rmSync, existsSync, readdirSync, readFileSync, writeFileSync, statSync, watch as fsWatch } from 'node:fs';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { syncVersionOnPack } from './scripts/version.js';
import { mergeExampleManifest, extractPermissionsFromPrompt } from './scripts/lib/manifest-merge.js';

/**
 * Browser-native fetch shims that replace the heavy Node/JS provider SDKs
 * (`@google/genai`, `openai`, `@anthropic-ai/sdk` + `standardwebhooks`)
 * at bundle time — saving ~1 MB minified (~2.65 MB unminified) with zero
 * runtime dependency on those SDKs inside the Chrome extension.
 */
export const SDK_SHIM_ALIASES = {
  '@google/genai': resolve('src/sdk-shims/google-genai.ts'),
  openai: resolve('src/sdk-shims/openai.ts'),
  '@anthropic-ai/sdk': resolve('src/sdk-shims/anthropic.ts'),
};

const PI_AI_STATIC_LAZY_WRAPPERS = new Map([
  [
    'google-generative-ai.lazy.js',
    `import { lazyApi } from "./lazy.js";
import * as mod from "./google-generative-ai.js";
export const googleGenerativeAIApi = () => lazyApi(async () => mod);
`,
  ],
  [
    'anthropic-messages.lazy.js',
    `import { lazyApi } from "./lazy.js";
import * as mod from "./anthropic-messages.js";
export const anthropicMessagesApi = (settings) => {
  if (settings === undefined) return lazyApi(async () => mod);
  let streams;
  return lazyApi(async () => {
    streams ??= mod.anthropicMessagesStreams(settings);
    return streams;
  });
};
`,
  ],
  [
    'openai-responses.lazy.js',
    `import { lazyApi } from "./lazy.js";
import * as mod from "./openai-responses.js";
export const openAIResponsesApi = () => lazyApi(async () => mod);
`,
  ],
  [
    'openai-decisions.lazy.js',
    `import { classify } from "./openai-decisions.js";
export const openAIDecisionsApi = () => ({ classify });
`,
  ],
]);

const DISABLED_PROVIDER_EXPORTS = {
  google: 'googleProvider',
  anthropic: 'anthropicProvider',
  openai: 'openaiProvider',
};

/**
 * esbuild plugin that makes `@earendil-works/pi-ai` safe for Chrome MV3
 * Service Workers (zero dynamic `import("./...")` calls inside SW bundles)
 * and completely stubs disabled providers when pruning is enabled.
 */
export function createPiAiMv3Plugin(providerDefines = {}) {
  const disabledProviders = new Set();
  for (const p of VALID_PROVIDERS) {
    const key = `__PIB_ENABLE_${p.toUpperCase()}__`;
    if (providerDefines[key] === 'false') {
      disabledProviders.add(p);
    }
  }

  return {
    name: 'pib-pi-ai-mv3',
    setup(pluginBuild) {
      if (disabledProviders.size > 0) {
        pluginBuild.onResolve(
          { filter: /^@earendil-works\/pi-ai\/providers\/(google|anthropic|openai)$/ },
          (args) => {
            const match = args.path.match(/\/(google|anthropic|openai)$/);
            const provider = match?.[1];
            if (provider && disabledProviders.has(provider)) {
              return { path: provider, namespace: 'pib-disabled-provider' };
            }
            return null;
          },
        );
        pluginBuild.onLoad({ filter: /.*/, namespace: 'pib-disabled-provider' }, (args) => {
          const exportName = DISABLED_PROVIDER_EXPORTS[args.path];
          return {
            contents: `export function ${exportName}() { throw new Error("Provider '${args.path}' is disabled in this build."); }\n`,
            loader: 'js',
          };
        });
      }

      pluginBuild.onLoad(
        {
          filter:
            /@earendil-works[\\/]pi-ai[\\/]dist[\\/]api[\\/](google-generative-ai|anthropic-messages|openai-responses|openai-decisions)\.lazy\.js$/,
        },
        (args) => {
          const normalized = args.path.replace(/\\/g, '/');
          const fileName = normalized.slice(normalized.lastIndexOf('/') + 1);
          const contents = PI_AI_STATIC_LAZY_WRAPPERS.get(fileName);
          if (!contents) return null;
          return {
            contents,
            loader: 'js',
            resolveDir: normalized.slice(0, normalized.lastIndexOf('/')),
          };
        },
      );
    },
  };
}

/**
 * Verifies that `background.js` and all `chunks/*.js` contain no relative
 * dynamic `import("./...")` expressions (disallowed on MV3 ServiceWorkerGlobalScope).
 */
export function assertNoSwDynamicChunkImports(outDir) {
  const toCheck = [];
  const bgPath = join(outDir, 'background.js');
  if (existsSync(bgPath)) toCheck.push(bgPath);
  const chunksDir = join(outDir, 'chunks');
  if (existsSync(chunksDir)) {
    for (const name of readdirSync(chunksDir)) {
      if (name.endsWith('.js')) toCheck.push(join(chunksDir, name));
    }
  }
  const dynamicImportRe = /\bimport\(\s*['"]\.\//g;
  const offenders = [];
  for (const filePath of toCheck) {
    const src = readFileSync(filePath, 'utf8');
    const matches = src.match(dynamicImportRe);
    if (matches && matches.length > 0) {
      offenders.push(`${filePath} (${matches.length} dynamic import(s))`);
    }
  }
  if (offenders.length > 0) {
    throw new Error(
      `MV3 ServiceWorker incompatibility: relative dynamic import() found in:\n  - ${offenders.join('\n  - ')}`,
    );
  }
}

export { mergeExampleManifest, extractPermissionsFromPrompt };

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

const VALID_PROVIDERS = ['google', 'anthropic', 'openai'];

/**
 * Resolves esbuild compile-time provider pruning flags (`__PIB_ENABLE_*__`)
 * from an example's `config.json`. When `providers.lockProvider === true`
 * with a valid `providers.default`, or when `providers.allowed` is a
 * non-empty subset, unused provider SDKs are disabled so esbuild
 * dead-code eliminates them completely.
 */
export function resolveProviderDefines(config) {
  const providersCfg = config?.providers;
  let enabled = [...VALID_PROVIDERS];

  if (providersCfg && typeof providersCfg === 'object') {
    if (
      providersCfg.lockProvider === true &&
      typeof providersCfg.default === 'string' &&
      VALID_PROVIDERS.includes(providersCfg.default)
    ) {
      enabled = [providersCfg.default];
    } else if (Array.isArray(providersCfg.allowed) && providersCfg.allowed.length > 0) {
      const filtered = providersCfg.allowed.filter(
        (p) => typeof p === 'string' && VALID_PROVIDERS.includes(p),
      );
      if (filtered.length > 0) {
        enabled = filtered;
      }
    }
  }

  return {
    __PIB_ENABLE_GOOGLE__: enabled.includes('google') ? 'true' : 'false',
    __PIB_ENABLE_ANTHROPIC__: enabled.includes('anthropic') ? 'true' : 'false',
    __PIB_ENABLE_OPENAI__: enabled.includes('openai') ? 'true' : 'false',
  };
}

/**
 * Recursively collects all runtime files inside `outDir` (excluding source maps
 * and `runtime-manifest.json`) and writes `outDir/runtime-manifest.json` so
 * Studio's in-browser compiler (`src/compiler.ts`) packages every shared ESM
 * chunk from `dist/chunks/*` when exporting standalone extensions.
 */
export function writeRuntimeManifest(outDir, { includeStudio = true, metafile = null } = {}) {
  const studioSet = new Set(['studio.html', 'studio.js', 'examples-catalog.json']);
  const files = [];
  const chunks = [];
  const studioFiles = [];

  // Identify chunks reachable ONLY from studio.js so Studio exports with
  // includeStudio: false omit Studio-only chunks.
  const studioOnlyChunks = new Set();
  if (metafile?.outputs) {
    const normOutDir = resolve(outDir).replace(/\\/g, '/');
    const toRel = (outKey) => {
      const abs = resolve(outKey).replace(/\\/g, '/');
      if (abs.startsWith(normOutDir + '/')) {
        return abs.slice(normOutDir.length + 1);
      }
      return outKey.replace(/\\/g, '/');
    };
    const relOutputs = new Map();
    for (const [k, v] of Object.entries(metafile.outputs)) {
      relOutputs.set(toRel(k), v);
    }
    const collectReachable = (entryRel, visited) => {
      const queue = [entryRel];
      while (queue.length > 0) {
        const cur = queue.pop();
        if (visited.has(cur)) continue;
        visited.add(cur);
        const info = relOutputs.get(cur);
        if (!info || !Array.isArray(info.imports)) continue;
        for (const imp of info.imports) {
          if (imp.kind === 'import-statement' || imp.kind === 'dynamic-import') {
            const impRel = toRel(imp.path);
            if (!visited.has(impRel)) queue.push(impRel);
          }
        }
      }
    };
    const nonStudioReachable = new Set();
    const studioReachable = new Set();
    for (const [rel, info] of relOutputs.entries()) {
      if (!info.entryPoint) continue;
      if (rel === 'studio.js') {
        collectReachable(rel, studioReachable);
      } else {
        collectReachable(rel, nonStudioReachable);
      }
    }
    for (const rel of studioReachable) {
      if (rel.startsWith('chunks/') && !nonStudioReachable.has(rel)) {
        studioOnlyChunks.add(rel);
      }
    }
  }

  function walk(dir, prefix = '') {
    if (!existsSync(dir)) return;
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        // Avoid walking nested dist/examples/* when outDir === 'dist'
        if (!prefix && entry.name === 'examples') continue;
        walk(fullPath, rel);
      } else if (entry.isFile()) {
        if (entry.name.endsWith('.map') || rel === 'runtime-manifest.json') continue;
        const distPath = `dist/${rel}`;
        if (studioSet.has(rel) || studioOnlyChunks.has(rel)) {
          if (includeStudio) {
            studioFiles.push(distPath);
          }
          continue;
        }
        files.push(distPath);
        if (rel.startsWith('chunks/') && entry.name.endsWith('.js')) {
          chunks.push(distPath);
        }
      }
    }
  }

  walk(outDir);
  if (includeStudio) {
    studioFiles.push('dist/runtime-manifest.json');
    if (!studioFiles.includes('dist/examples-catalog.json')) {
      studioFiles.push('dist/examples-catalog.json');
    }
  }

  const manifest = {
    version: 1,
    files: files.sort(),
    chunks: chunks.sort(),
    studioFiles: studioFiles.sort(),
  };

  writeFileSync(join(outDir, 'runtime-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return manifest;
}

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
      const titleCaseName = exampleName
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

async function copyAndOptimizeStaticAssets(outDir, { includeStudio, prod }) {
  const htmlAssets = [
    'popup.html',
    'sidepanel.html',
    'options.html',
    'offscreen.html',
    'artifacts.html',
    'sandbox.html',
    ...(includeStudio ? ['studio.html'] : []),
  ];

  // CSS
  const cssSrc = readFileSync('src/ui-renderer.css', 'utf8');
  if (prod) {
    const minCss = await transform(cssSrc, { loader: 'css', minify: true, legalComments: 'none' });
    writeFileSync(join(outDir, 'ui-renderer.css'), minCss.code, 'utf8');
  } else {
    cpSync('src/ui-renderer.css', join(outDir, 'ui-renderer.css'));
  }

  // HTML (minify inline <style> blocks and strip HTML comments in --prod)
  for (const name of htmlAssets) {
    const srcPath = join('src', name);
    const destPath = join(outDir, name);
    if (!prod) {
      cpSync(srcPath, destPath);
      continue;
    }
    let html = readFileSync(srcPath, 'utf8');
    // Minify inline <style> blocks with esbuild CSS minifier
    const styleMatches = [...html.matchAll(/<style(\b[^>]*)>([\s\S]*?)<\/style>/gi)];
    for (const m of styleMatches) {
      const attrs = m[1] || '';
      const rawCss = m[2] || '';
      const min = await transform(rawCss, { loader: 'css', minify: true, legalComments: 'none' });
      html = html.replace(m[0], () => `<style${attrs}>${min.code.trim()}</style>`);
    }
    // Strip HTML comments safely
    html = html.replace(/<!--[\s\S]*?-->/g, '');
    writeFileSync(destPath, html, 'utf8');
  }

  if (includeStudio) {
    const catalogSrc = resolve('src/generated-examples.json');
    if (existsSync(catalogSrc)) {
      const catalogDest = join(outDir, 'examples-catalog.json');
      if (prod) {
        const parsed = JSON.parse(readFileSync(catalogSrc, 'utf8'));
        writeFileSync(catalogDest, JSON.stringify(parsed), 'utf8');
      } else {
        cpSync(catalogSrc, catalogDest);
      }
    }
  } else {
    rmSync(join(outDir, 'studio.html'), { force: true });
    rmSync(join(outDir, 'studio.js'), { force: true });
    rmSync(join(outDir, 'studio.js.map'), { force: true });
    rmSync(join(outDir, 'examples-catalog.json'), { force: true });
  }
}

function summarizeDistSize(dir) {
  let jsBytes = 0;
  let cssBytes = 0;
  let htmlBytes = 0;
  let mapBytes = 0;
  let otherBytes = 0;
  let fileCount = 0;
  let chunkCount = 0;

  function walk(cur) {
    if (!existsSync(cur)) return;
    for (const entry of readdirSync(cur, { withFileTypes: true })) {
      const full = join(cur, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'examples') continue;
        walk(full);
      } else {
        fileCount++;
        const sz = statSync(full).size;
        if (entry.name.endsWith('.map')) mapBytes += sz;
        else if (entry.name.endsWith('.js')) {
          jsBytes += sz;
          if (full.includes(`${join('chunks', '')}`)) chunkCount++;
        } else if (entry.name.endsWith('.css')) cssBytes += sz;
        else if (entry.name.endsWith('.html')) htmlBytes += sz;
        else otherBytes += sz;
      }
    }
  }
  walk(dir);
  return { jsBytes, cssBytes, htmlBytes, mapBytes, otherBytes, fileCount, chunkCount };
}

function formatKb(bytes) {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

async function runCli() {
  const args = process.argv.slice(2);
  const watch = args.includes('--watch');
  const devFlag = args.includes('--dev');
  const prod = args.includes('--prod');
  const fullSdks = args.includes('--full-sdks');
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

  let providerDefines = {
    __PIB_ENABLE_GOOGLE__: 'true',
    __PIB_ENABLE_ANTHROPIC__: 'true',
    __PIB_ENABLE_OPENAI__: 'true',
  };

  if (exampleName && !allExamples) {
    const sourceConfigPath = join('examples', exampleName, 'config.json');
    if (existsSync(sourceConfigPath)) {
      try {
        const exampleConfig = JSON.parse(readFileSync(sourceConfigPath, 'utf8'));
        providerDefines = resolveProviderDefines(exampleConfig);
        const enabledNames = VALID_PROVIDERS.filter(
          (p) => providerDefines[`__PIB_ENABLE_${p.toUpperCase()}__`] === 'true',
        );
        if (enabledNames.length < VALID_PROVIDERS.length) {
          console.log(
            `🌳 Provider pruning active for "${exampleName}": bundling only [${enabledNames.join(', ')}]`,
          );
        }
      } catch (err) {
        console.warn(`Warning: Could not parse config.json for "${exampleName}":`, err.message);
      }
    }
  }

  const sdkAliases = fullSdks ? {} : SDK_SHIM_ALIASES;

  const makeCommonOptions = (isProd, defines) => ({
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: ['chrome120'],
    sourcemap: isProd ? false : 'linked',
    minify: isProd,
    treeShaking: true,
    legalComments: isProd ? 'none' : 'eof',
    drop: isProd ? ['debugger'] : [],
    logLevel: 'info',
    alias: sdkAliases,
    define: {
      'import.meta.vitest': 'undefined',
      ...defines,
    },
  });

  const common = makeCommonOptions(prod, providerDefines);

  const includeStudioInExamples = args.includes('--with-studio');
  const includeStudio = !exampleName || includeStudioInExamples;

  // All ES module entrypoints share chunks via esbuild splitting (eliminating duplicate runtime
  // between background.js and studio.js). sandbox.ts is built separately without splitting because
  // src/sandbox.html loads <script src="sandbox.js"></script> as a classic script.
  const baseModuleEntryPoints = [
    'src/background.ts',
    'src/popup.ts',
    'src/sidepanel.ts',
    'src/options.ts',
    'src/offscreen.ts',
    'src/artifacts-browser.ts',
  ];
  const moduleEntryPoints = includeStudio
    ? [...baseModuleEntryPoints, 'src/studio.ts']
    : [...baseModuleEntryPoints];

  const sandboxEntry = 'src/sandbox.ts';

  generateExamplesCatalog();
  mkdirSync(outDir, { recursive: true });
  // Remove stale hashed chunks from previous builds (and stale source maps on --prod)
  rmSync(join(outDir, 'chunks'), { recursive: true, force: true });
  if (prod) {
    for (const f of readdirSync(outDir)) {
      if (f.endsWith('.map')) {
        rmSync(join(outDir, f), { force: true });
      }
    }
  }

  await copyAndOptimizeStaticAssets(outDir, { includeStudio, prod });

  if (watch) {
    const manifestPlugin = {
      name: 'pib-runtime-manifest',
      setup(pluginBuild) {
        pluginBuild.onEnd((result) => {
          if (result.errors.length === 0) {
            const chunksDir = join(outDir, 'chunks');
            if (existsSync(chunksDir)) {
              const activeChunkFiles = new Set();
              for (const outputPath of Object.keys(result.metafile?.outputs || {})) {
                const normalized = outputPath.replace(/\\/g, '/');
                const marker = '/chunks/';
                const idx = normalized.lastIndexOf(marker);
                if (idx !== -1) {
                  activeChunkFiles.add(normalized.slice(idx + marker.length));
                } else if (normalized.startsWith('chunks/')) {
                  activeChunkFiles.add(normalized.slice('chunks/'.length));
                }
              }
              for (const file of readdirSync(chunksDir)) {
                if (file.endsWith('.js.map')) {
                  const baseJs = file.slice(0, -4);
                  if (!activeChunkFiles.has(baseJs)) {
                    rmSync(join(chunksDir, file), { force: true });
                  }
                } else if (file.endsWith('.js') && !activeChunkFiles.has(file)) {
                  rmSync(join(chunksDir, file), { force: true });
                }
              }
            }
            assertNoSwDynamicChunkImports(outDir);
            writeRuntimeManifest(outDir, { includeStudio, metafile: result.metafile });
          }
        });
      },
    };
    const moduleCtx = await context({
      ...common,
      entryPoints: moduleEntryPoints,
      outdir: outDir,
      splitting: true,
      chunkNames: 'chunks/[name]-[hash]',
      metafile: true,
      plugins: [createPiAiMv3Plugin(providerDefines), manifestPlugin],
    });
    const sandboxCtx = await context({
      ...common,
      entryPoints: [sandboxEntry],
      outfile: join(outDir, 'sandbox.js'),
    });
    await moduleCtx.watch();
    await sandboxCtx.watch();

    let staticTimer = null;
    fsWatch('src', (_eventType, filename) => {
      if (!filename) return;
      const name = String(filename).replace(/\\/g, '/');
      if (!name.endsWith('.html') && name !== 'ui-renderer.css') return;
      if (staticTimer) clearTimeout(staticTimer);
      staticTimer = setTimeout(() => {
        copyAndOptimizeStaticAssets(outDir, { includeStudio, prod })
          .then(() => {
            writeRuntimeManifest(outDir, { includeStudio });
            console.log(`🔄 Updated static assets (${name})`);
          })
          .catch((err) => {
            console.error(`⚠️ Failed to update static assets (${name}):`, err.message);
          });
      }, 100);
    });

    console.log(`watching ${moduleEntryPoints.length} ESM entries (+ sandbox.ts) → ${outDir}/`);
    return;
  }

  const mainResult = await build({
    ...common,
    entryPoints: moduleEntryPoints,
    outdir: outDir,
    splitting: true,
    metafile: true,
    chunkNames: 'chunks/[name]-[hash]',
    plugins: [createPiAiMv3Plugin(providerDefines)],
  });
  await build({
    ...common,
    entryPoints: [sandboxEntry],
    outfile: join(outDir, 'sandbox.js'),
  });

  assertNoSwDynamicChunkImports(outDir);
  writeRuntimeManifest(outDir, { includeStudio, metafile: mainResult.metafile });

  const rootStats = summarizeDistSize(outDir);
  console.log(
    `📊 Dist summary (${outDir}/): JS ${formatKb(rootStats.jsBytes)} (${rootStats.chunkCount} shared chunks), CSS ${formatKb(rootStats.cssBytes)}, HTML ${formatKb(rootStats.htmlBytes)}${rootStats.mapBytes > 0 ? `, Maps ${formatKb(rootStats.mapBytes)}` : ' (no maps)'}`,
  );

  if (allExamples) {
    // Standalone examples default to optimized production bundles (no Studio, no .map bloat)
    // unless `--dev` is explicitly passed. Group by provider-pruning signature so locked
    // single-provider examples automatically tree-shake unused providers too.
    const examplesProd = !devFlag;
    const standaloneEntries = includeStudioInExamples
      ? [...baseModuleEntryPoints, 'src/studio.ts']
      : [...baseModuleEntryPoints];

    const groups = new Map();
    for (const slug of availableExamples) {
      const cfgPath = join('examples', slug, 'config.json');
      let defines = {
        __PIB_ENABLE_GOOGLE__: 'true',
        __PIB_ENABLE_ANTHROPIC__: 'true',
        __PIB_ENABLE_OPENAI__: 'true',
      };
      if (existsSync(cfgPath)) {
        try {
          defines = resolveProviderDefines(JSON.parse(readFileSync(cfgPath, 'utf8')));
        } catch {
          // fallback to all providers
        }
      }
      const key = `${defines.__PIB_ENABLE_GOOGLE__}:${defines.__PIB_ENABLE_ANTHROPIC__}:${defines.__PIB_ENABLE_OPENAI__}`;
      if (!groups.has(key)) groups.set(key, { defines, slugs: [] });
      groups.get(key).slugs.push(slug);
    }

    const stageRoot = join(tmpdir(), `pib-examples-stage-${Date.now()}`);
    try {
      let groupIdx = 0;
      for (const [, group] of groups) {
        const stageDir = join(stageRoot, `g${groupIdx++}`);
        mkdirSync(stageDir, { recursive: true });
        const exCommon = makeCommonOptions(examplesProd, group.defines);
        const exResult = await build({
          ...exCommon,
          logLevel: 'warning',
          entryPoints: standaloneEntries,
          outdir: stageDir,
          splitting: true,
          metafile: true,
          chunkNames: 'chunks/[name]-[hash]',
          plugins: [createPiAiMv3Plugin(group.defines)],
        });
        await build({
          ...exCommon,
          logLevel: 'warning',
          entryPoints: [sandboxEntry],
          outfile: join(stageDir, 'sandbox.js'),
        });
        await copyAndOptimizeStaticAssets(stageDir, {
          includeStudio: includeStudioInExamples,
          prod: examplesProd,
        });
        assertNoSwDynamicChunkImports(stageDir);
        writeRuntimeManifest(stageDir, {
          includeStudio: includeStudioInExamples,
          metafile: exResult.metafile,
        });

        for (const slug of group.slugs) {
          const targetRoot = join('dist', 'examples', slug);
          const targetDist = join(targetRoot, 'dist');
          assembleExampleDirectory(slug, targetRoot);
          rmSync(targetDist, { recursive: true, force: true });
          cpSync(stageDir, targetDist, { recursive: true });
        }
      }
    } finally {
      rmSync(stageRoot, { recursive: true, force: true });
    }

    const sampleEx = availableExamples[0];
    if (sampleEx) {
      const exStats = summarizeDistSize(join('dist', 'examples', sampleEx, 'dist'));
      console.log(
        `📂 Built all ${availableExamples.length} standalone ${examplesProd ? 'production ' : ''}unpacked extensions → ${resolve('dist/examples')}/ (sample ${sampleEx}: JS ${formatKb(exStats.jsBytes)}, CSS ${formatKb(exStats.cssBytes)}, HTML ${formatKb(exStats.htmlBytes)})`,
      );
    }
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
