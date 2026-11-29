import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  mergeExampleManifest,
  sanitizeWebAccessibleResources,
  REQUIRED_RUNTIME_PERMISSIONS,
  PROVIDER_HOST_PERMISSIONS,
  UNUSED_OPTIONAL_PERMISSIONS,
} from '../scripts/lib/manifest-merge.js';
import { buildCompiledManifest } from '../src/compiler';

const templateManifest = JSON.parse(
  readFileSync(resolve('scripts/templates/manifest.json'), 'utf8'),
);

describe('manifest merging and security (#15, #16, #25, #26)', () => {
  it('root and template manifests do not expose prompt.md or config.json in web_accessible_resources', () => {
    const rootManifest = JSON.parse(readFileSync(resolve('manifest.json'), 'utf8'));
    assert.equal(rootManifest.web_accessible_resources, undefined);
    assert.equal(templateManifest.web_accessible_resources, undefined);
  });

  it('root and template manifests do not list unused tool-less optional permissions', () => {
    const rootManifest = JSON.parse(readFileSync(resolve('manifest.json'), 'utf8'));
    for (const unused of UNUSED_OPTIONAL_PERMISSIONS) {
      assert.equal(rootManifest.optional_permissions.includes(unused), false, `root should not include ${unused}`);
      assert.equal(templateManifest.optional_permissions.includes(unused), false, `template should not include ${unused}`);
    }
  });

  it('preserves baseline runtime permissions when an example declares narrow permissions', () => {
    const bookmarkExample = JSON.parse(
      readFileSync(resolve('examples/bookmark-history-explorer/manifest.json'), 'utf8'),
    );
    const merged = mergeExampleManifest(templateManifest, bookmarkExample, 'bookmark-history-explorer');

    for (const perm of REQUIRED_RUNTIME_PERMISSIONS) {
      assert.ok(merged.permissions.includes(perm), `missing required runtime permission: ${perm}`);
    }
    assert.ok(merged.optional_permissions.includes('bookmarks'));
    assert.ok(merged.optional_permissions.includes('history'));
    assert.equal(merged.prompt_in_a_box, undefined);
    assert.equal(merged.action.default_title, 'Bookmark & History Explorer');

    // Required permissions must never also appear in optional_permissions
    for (const perm of merged.permissions) {
      assert.equal(merged.optional_permissions.includes(perm), false);
    }
  });

  it('allows an example to intentionally narrow host_permissions while keeping mandatory provider origins', () => {
    const narrowedEmpty = mergeExampleManifest(
      templateManifest,
      { name: 'Narrow', host_permissions: [] },
      'narrow',
    );
    assert.equal(narrowedEmpty.host_permissions.includes('<all_urls>'), false);
    for (const origin of PROVIDER_HOST_PERMISSIONS) {
      assert.ok(narrowedEmpty.host_permissions.includes(origin));
    }

    const narrowedSpecific = mergeExampleManifest(
      templateManifest,
      { name: 'GitHub Only', host_permissions: ['https://github.com/*'] },
      'github-only',
    );
    assert.equal(narrowedSpecific.host_permissions.includes('<all_urls>'), false);
    assert.ok(narrowedSpecific.host_permissions.includes('https://github.com/*'));
    for (const origin of PROVIDER_HOST_PERMISSIONS) {
      assert.ok(narrowedSpecific.host_permissions.includes(origin));
    }
  });

  it('preserves commands and omnibox blocks in build.js merge and Studio compiler', () => {
    const cmdManifest = JSON.parse(
      readFileSync(resolve('examples/clipboard-phrase-via-command/manifest.json'), 'utf8'),
    );
    const mergedCmd = mergeExampleManifest(
      templateManifest,
      cmdManifest,
      'clipboard-phrase-via-command',
    );
    assert.ok(mergedCmd.commands['insert-signature']);
    assert.equal(
      mergedCmd.commands['insert-signature'].suggested_key.default,
      'Ctrl+Shift+Period',
    );
    assert.equal(mergedCmd.host_permissions.includes('<all_urls>'), false);

    const omniManifest = JSON.parse(
      readFileSync(resolve('examples/omnibox-ask/manifest.json'), 'utf8'),
    );
    const mergedOmni = mergeExampleManifest(templateManifest, omniManifest, 'omnibox-ask');
    assert.deepEqual(mergedOmni.omnibox, { keyword: 'ask' });

    const compiled = buildCompiledManifest(
      {
        id: 'test-proj',
        name: 'Omnibox & Commands',
        slug: 'omnibox-commands',
        version: '1.0.0',
        description: 'Test',
        prompt: '# Test',
        alarmMinutes: 0,
        permissions: ['notifications'],
        optional_permissions: [],
        host_permissions: [],
        commands: cmdManifest.commands,
        omnibox: { keyword: 'ask' },
      },
      '1.0.0',
    );
    assert.deepEqual(compiled.omnibox, { keyword: 'ask' });
    assert.ok((compiled.commands as Record<string, unknown>)['insert-signature']);
    assert.equal(compiled.web_accessible_resources, undefined);
    assert.equal((compiled.host_permissions as string[]).includes('<all_urls>'), false);
    for (const perm of REQUIRED_RUNTIME_PERMISSIONS) {
      assert.ok((compiled.permissions as string[]).includes(perm));
    }
  });

  it('sanitizes prompt.md and config.json out of any custom web_accessible_resources', () => {
    const cleaned = sanitizeWebAccessibleResources([
      {
        resources: ['prompt.md', 'config.json', 'assets/widget.png'],
        matches: ['<all_urls>'],
      },
      {
        resources: ['prompt.md', 'config.json'],
        matches: ['<all_urls>'],
      },
    ]);
    assert.deepEqual(cleaned, [
      {
        resources: ['assets/widget.png'],
        matches: ['<all_urls>'],
      },
    ]);
  });
});
