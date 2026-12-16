#!/usr/bin/env node
/**
 * Runs the automated `node --test` suite.
 *
 * Uses esbuild to transpile TypeScript test entrypoints into an isolated temp
 * directory so tests can import extensionless `src/*.ts` modules directly and
 * execute cleanly under `node --test` on any Node >= 22 runtime.
 */
import { build } from 'esbuild';
import { existsSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const testsDir = join(repoRoot, 'tests');
const tempDir = mkdtempSync(join(tmpdir(), 'pib-tests-'));

const nodeModulesSrc = join(repoRoot, 'node_modules');
if (existsSync(nodeModulesSrc)) {
  symlinkSync(nodeModulesSrc, join(tempDir, 'node_modules'), 'junction');
}

try {
  const entries = readdirSync(testsDir)
    .filter((f) => f.endsWith('.test.ts') || f.endsWith('.test.js') || f.endsWith('.test.mjs'))
    .sort();

  const runnableFiles = [];

  for (const file of entries) {
    const fullPath = join(testsDir, file);
    if (file.endsWith('.test.ts')) {
      const outFile = join(tempDir, file.replace(/\.ts$/, '.mjs'));
      await build({
        entryPoints: [fullPath],
        outfile: outFile,
        bundle: true,
        format: 'esm',
        platform: 'node',
        target: ['node22'],
        packages: 'external',
        logLevel: 'silent',
      });
      runnableFiles.push(outFile);
    } else {
      runnableFiles.push(fullPath);
    }
  }

  const result = spawnSync(process.execPath, ['--test', ...runnableFiles], {
    cwd: repoRoot,
    stdio: 'inherit',
  });

  process.exitCode = result.status ?? 1;
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}
