import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  crc32,
  buildZipArchive,
  resolveRuntimeDistFiles,
  buildCompiledManifest,
} from '../src/compiler';
import { handleCodeModeToolCall, handleCodeModeChromeCall } from '../src/code-mode';
import { detectPromptTriggerSources, detectPromptSubscribedEvents, shouldEnqueueEvent } from '../src/events/dispatcher';

const origChrome = (globalThis as { chrome?: unknown }).chrome;
const origFetch = globalThis.fetch;

describe('Compiler, ZIP archive, and runtime manifest (src/compiler.ts)', () => {
  afterEach(() => {
    (globalThis as { chrome?: unknown }).chrome = origChrome;
    globalThis.fetch = origFetch;
  });

  it('computes standard CRC32 and produces a valid PKZIP archive', async () => {
    const data = new TextEncoder().encode('123456789');
    assert.equal(crc32(data) >>> 0, 0xcbf43926);

    const blob = await buildZipArchive([
      { name: 'manifest.json', data: new TextEncoder().encode('{"manifest_version":3}') },
      { name: 'dist/chunks/shared.js', data: new TextEncoder().encode('export const x = 1;') },
    ]);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    // Local file header signature PK\x03\x04
    assert.equal(bytes[0], 0x50);
    assert.equal(bytes[1], 0x4b);
    assert.equal(bytes[2], 0x03);
    assert.equal(bytes[3], 0x04);
    assert.ok(bytes.length > 60);
  });

  it('resolveRuntimeDistFiles excludes studio & examples-catalog.json when includeStudio is false', async () => {
    (globalThis as { chrome?: unknown }).chrome = {
      runtime: { getURL: (p: string) => `chrome-extension://test/${p}` },
    };
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          version: 1,
          files: ['dist/background.js', 'dist/popup.js', 'dist/examples-catalog.json'],
          chunks: ['dist/chunks/chunk-ABC.js'],
          studioFiles: ['dist/studio.html', 'dist/studio.js', 'dist/examples-catalog.json'],
        }),
        { status: 200 },
      )) as typeof fetch;

    const standalone = await resolveRuntimeDistFiles(false);
    assert.ok(standalone.includes('dist/background.js'));
    assert.ok(standalone.includes('dist/chunks/chunk-ABC.js'));
    assert.equal(standalone.includes('dist/studio.html'), false);
    assert.equal(standalone.includes('dist/studio.js'), false);
    assert.equal(standalone.includes('dist/examples-catalog.json'), false);

    const withStudio = await resolveRuntimeDistFiles(true);
    assert.ok(withStudio.includes('dist/studio.html'));
    assert.ok(withStudio.includes('dist/examples-catalog.json'));
  });

  it('buildCompiledManifest preserves MV3 blocks and strips non-optional permissions from optional_permissions', () => {
    const manifest = buildCompiledManifest(
      {
        id: 'dnr-test',
        name: 'Focus Blocker',
        slug: 'focus-blocker',
        version: '1.0.0',
        description: 'Blocks sites',
        prompt: '# Block',
        alarmMinutes: 0,
        permissions: ['declarativeNetRequest'],
        optional_permissions: ['debugger', 'proxy', 'notifications'],
        host_permissions: ['<all_urls>'],
        declarative_net_request: {
          rule_resources: [{ id: 'ruleset_1', enabled: true, path: 'rules.json' }],
        },
      },
      '1.0.0',
    );
    assert.ok((manifest.permissions as string[]).includes('declarativeNetRequest'));
    assert.equal((manifest.optional_permissions as string[]).includes('debugger'), false);
    assert.equal((manifest.optional_permissions as string[]).includes('proxy'), false);
    assert.ok((manifest.optional_permissions as string[]).includes('notifications'));
    assert.ok(manifest.declarative_net_request);
  });
});

describe('code_mode RPC guards & event dispatcher trigger detection', () => {
  it('rejects unauthorized/expired code_mode sessions for tool and chrome calls', async () => {
    const toolRes = await handleCodeModeToolCall({
      execId: 'missing-exec',
      nonce: 'bad-nonce',
      toolName: 'tab_list',
      args: {},
    });
    assert.equal(toolRes.ok, false);
    assert.match(toolRes.error || '', /Unauthorized or expired/i);

    const chromeRes = await handleCodeModeChromeCall({
      execId: 'missing-exec',
      nonce: 'bad-nonce',
      api: 'tabs.query',
      args: [{}],
    });
    assert.equal(chromeRes.ok, false);
    assert.match(chromeRes.error || '', /Unauthorized or expired/i);
  });

  it('detects newly wakeable queued events including multi-dot storage.sync.onChanged and gates webRequest', () => {
    const triggers = detectPromptTriggerSources(`
      ## On cookies.onChanged
      Alert if auth cookies vanish.
      ## On storage.sync.onChanged
      Refresh dashboard preferences.
      ## On management.onInstalled
      Welcome new extensions.
      ## On contentScript.message
      Process page selection events.
    `);
    assert.ok(triggers.has('cookies.onChanged'));
    assert.ok(triggers.has('storage.sync.onChanged'));
    assert.ok(triggers.has('management.onInstalled'));
    assert.ok(triggers.has('contentScript.message'));

    // webRequest is NOT auto-enabled under subscribeAll unless explicitly mentioned
    const genericSub = detectPromptSubscribedEvents('Monitor all browser events.');
    assert.equal(shouldEnqueueEvent('webRequest.onCompleted', false, genericSub, new Set()), false);
    const explicitSub = detectPromptSubscribedEvents('Watch webRequest.onErrorOccurred for failed API calls.');
    assert.equal(shouldEnqueueEvent('webRequest.onErrorOccurred', false, explicitSub, new Set()), true);
  });
});
