import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  CHROME_API_NAMESPACES,
  discoverChromeApis,
  invokeChromeApi,
  isMutatingChromeMethod,
  isReservedStorageKey,
  setChromeBridgeDryRun,
} from '../src/chrome-bridge';
import { undoActionById, listActionHistory, setCurrentRunId } from '../src/action-history';
import { inferPermissionsFromPrompt } from '../src/capabilities';
import { isAllowedContentScriptMessage } from '../src/security/message-guard';
import { withAnthropicPromptCaching } from '../src/provider-tools';
import { buildToolSet, buildCodeModeToolSet } from '../src/tools';

const origChrome = (globalThis as { chrome?: unknown }).chrome;
const origFetch = globalThis.fetch;

function createMockChrome(grantedPermissions: string[]) {
  const localStore: Record<string, unknown> = {
    keys: { google: 'AIza-SUPER-SECRET' },
    __pib_internal: 'secret',
    userPref: 'dark',
  };
  const syncStore: Record<string, unknown> = {
    theme: 'light',
  };
  let dynamicRules: Array<{ id: number; action: { type: string }; condition: { urlFilter: string } }> = [
    { id: 1, action: { type: 'block' }, condition: { urlFilter: 'ads.example.com' } },
  ];
  const registeredScripts = new Map<string, Record<string, unknown>>();
  let badgeText = '';

  const permSet = new Set(grantedPermissions);

  return {
    _state: { localStore, syncStore, getDynamicRules: () => dynamicRules, registeredScripts, getBadge: () => badgeText },
    runtime: {
      id: 'ext-test-id',
      lastError: undefined,
      getManifest: () => ({
        manifest_version: 3,
        name: 'Test Ext',
        version: '1.0.0',
        permissions: grantedPermissions,
      }),
      getURL: (p: string) => `chrome-extension://ext-test-id/${p}`,
      getPlatformInfo: async () => ({ os: 'mac', arch: 'arm64' }),
      reload: () => {
        throw new Error('reload must never be called');
      },
      sendMessage: async () => ({ ok: true }),
    },
    permissions: {
      contains: (q: { permissions?: string[] }, cb?: (res: boolean) => void) => {
        const ok = (q.permissions || []).every((p) => permSet.has(p));
        if (cb) cb(ok);
        return Promise.resolve(ok);
      },
      getAll: (cb?: (res: { permissions: string[] }) => void) => {
        const res = { permissions: Array.from(permSet) };
        if (cb) cb(res);
        return Promise.resolve(res);
      },
    },
    action: {
      setBadgeText: async (opts: { text: string }) => {
        badgeText = opts.text;
      },
      getBadgeText: async () => badgeText,
    },
    cookies: {
      get: async (details: { name: string }) => ({
        name: details.name,
        value: 'super-secret-session-token',
        domain: 'example.com',
        path: '/',
        httpOnly: true,
        secure: true,
      }),
      getAll: async () => [
        {
          name: 'sid',
          value: 'abc123def456',
          domain: 'example.com',
          path: '/',
          httpOnly: true,
          secure: true,
        },
      ],
      set: async (details: { name: string; value?: string }) => ({
        name: details.name,
        value: details.value ?? '',
        domain: 'example.com',
      }),
    },
    storage: {
      local: {
        get: async (keys?: string | string[] | Record<string, unknown> | null) => {
          if (keys === undefined || keys === null) return { ...localStore };
          if (typeof keys === 'string') {
            return keys in localStore ? { [keys]: localStore[keys] } : {};
          }
          if (Array.isArray(keys)) {
            const out: Record<string, unknown> = {};
            for (const k of keys) if (k in localStore) out[k] = localStore[k];
            return out;
          }
          const out: Record<string, unknown> = {};
          for (const [k, def] of Object.entries(keys)) {
            out[k] = k in localStore ? localStore[k] : def;
          }
          return out;
        },
        set: async (items: Record<string, unknown>) => {
          Object.assign(localStore, items);
        },
        remove: async (keys: string | string[]) => {
          for (const k of Array.isArray(keys) ? keys : [keys]) delete localStore[k];
        },
        clear: async () => {
          for (const k of Object.keys(localStore)) delete localStore[k];
        },
        setAccessLevel: async () => {
          throw new Error('setAccessLevel must never be called');
        },
      },
      session: {
        get: async () => ({}),
        set: async () => {},
        clear: async () => {
          throw new Error('storage.session.clear must never be called');
        },
      },
      sync: {
        get: async (keys?: string | string[] | null) => {
          if (keys === undefined || keys === null) return { ...syncStore };
          const list = Array.isArray(keys) ? keys : [keys];
          const out: Record<string, unknown> = {};
          for (const k of list) if (k in syncStore) out[k] = syncStore[k];
          return out;
        },
        set: async (items: Record<string, unknown>) => {
          Object.assign(syncStore, items);
        },
        remove: async (keys: string | string[]) => {
          for (const k of Array.isArray(keys) ? keys : [keys]) delete syncStore[k];
        },
        setAccessLevel: async () => {
          throw new Error('setAccessLevel must never be called');
        },
      },
    },
    declarativeNetRequest: {
      getDynamicRules: async () => [...dynamicRules],
      updateDynamicRules: async (opts: { addRules?: typeof dynamicRules; removeRuleIds?: number[] }) => {
        const removeSet = new Set(opts.removeRuleIds || []);
        dynamicRules = dynamicRules.filter((r) => !removeSet.has(r.id));
        if (opts.addRules) dynamicRules.push(...opts.addRules);
      },
    },
    scripting: {
      registerContentScripts: async (scripts: Array<{ id: string }>) => {
        for (const s of scripts) registeredScripts.set(s.id, s);
      },
      unregisterContentScripts: async (opts: { ids?: string[] }) => {
        for (const id of opts.ids || []) registeredScripts.delete(id);
      },
    },
    tabs: {
      query: async () => [{ id: 101, title: 'Example', url: 'https://example.com' }],
      create: async (opts: { url?: string }) => ({ id: 102, url: opts.url }),
    },
    tabGroups: {
      query: async () => [],
    },
    bookmarks: {
      search: async () => [],
    },
    history: {
      search: async () => [],
    },
    downloads: {
      search: async () => [],
    },
    notifications: {
      create: async () => 'notif-1',
    },
    idle: {
      queryState: async () => 'active',
    },
    sessions: {
      getRecentlyClosed: async () => [],
    },
    topSites: {
      get: async () => [],
    },
    management: {
      getAll: async () => [{ id: 'ext-test-id', name: 'Test Ext', enabled: true }],
      setEnabled: async () => {},
      uninstallSelf: async () => {
        throw new Error('uninstallSelf must never be called');
      },
    },
  };
}

describe('Universal Chrome MV3 Bridge (src/chrome-bridge.ts)', () => {
  beforeEach(() => {
    setChromeBridgeDryRun(false);
    setCurrentRunId('test-run-bridge');
    globalThis.fetch = (async () => new Response('{}', { status: 404 })) as typeof fetch;
  });

  afterEach(() => {
    setChromeBridgeDryRun(false);
    (globalThis as { chrome?: unknown }).chrome = origChrome;
    globalThis.fetch = origFetch;
  });

  it('discovers 50+ MV3 namespaces and separates granted vs ungranted', async () => {
    const mock = createMockChrome(['tabs', 'declarativeNetRequest', 'scripting']);
    (globalThis as { chrome?: unknown }).chrome = mock;

    assert.ok(Object.keys(CHROME_API_NAMESPACES).length >= 45);
    const res = await discoverChromeApis({ includeUngranted: true });
    assert.equal(res.ok, true);
    const actionNs = res.namespaces.find((n) => n.namespace === 'action');
    const dnrNs = res.namespaces.find((n) => n.namespace === 'declarativeNetRequest');
    const proxyNs = res.namespaces.find((n) => n.namespace === 'proxy');
    assert.equal(actionNs?.granted, true);
    assert.equal(dnrNs?.granted, true);
    assert.equal(proxyNs?.granted, false);
    assert.equal(proxyNs?.tier, 'privileged');
  });

  it('enforces storage key isolation, method denylists, URL safety, and missing permissions', async () => {
    const mock = createMockChrome(['tabs', 'management']);
    (globalThis as { chrome?: unknown }).chrome = mock;

    // Reserved keys stripped on storage.local.get(null)
    const allRes = await invokeChromeApi('storage.local.get', [null]);
    assert.equal(allRes.ok, true);
    assert.deepEqual(allRes.result, { userPref: 'dark' });
    assert.equal(isReservedStorageKey('keys'), true);
    assert.equal(isReservedStorageKey('__pib_saved_scripts'), true);

    // Direct read/write/clear of reserved keys blocked
    const keyRead = await invokeChromeApi('storage.local.get', ['keys']);
    assert.equal(keyRead.ok, false);
    const clearRes = await invokeChromeApi('storage.local.clear', []);
    assert.equal(clearRes.ok, false);

    // Denylisted dangerous methods blocked
    const reloadRes = await invokeChromeApi('runtime.reload', []);
    assert.equal(reloadRes.ok, false);
    const uninstallRes = await invokeChromeApi('management.uninstallSelf', []);
    assert.equal(uninstallRes.ok, false);

    // Unsafe URLs blocked
    const jsUrlRes = await invokeChromeApi('tabs.create', [{ url: 'javascript:alert(1)' }]);
    assert.equal(jsUrlRes.ok, false);

    // Ungranted permission returns structured missingPermission + tier
    const dbgRes = await invokeChromeApi('debugger.getTargets', []);
    assert.equal(dbgRes.ok, false);
    assert.equal(dbgRes.missingPermission, 'debugger');
    assert.equal(dbgRes.tier, 'privileged');

    // Hardened P0 guards: setAccessLevel, storage.session.clear, self-disable
    const accessLevelLocal = await invokeChromeApi('storage.local.setAccessLevel', [
      { accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS' },
    ]);
    assert.equal(accessLevelLocal.ok, false);
    const sessionClear = await invokeChromeApi('storage.session.clear', []);
    assert.equal(sessionClear.ok, false);
    const selfDisable = await invokeChromeApi('management.setEnabled', ['ext-test-id', false]);
    assert.equal(selfDisable.ok, false);
  });

  it('redacts cookie values, validates DNR redirect URLs, and intercepts curated tools in dry-run', async () => {
    const mock = createMockChrome(['tabs', 'cookies', 'declarativeNetRequest', 'bookmarks']);
    (globalThis as { chrome?: unknown }).chrome = mock;

    const allCookies = await invokeChromeApi('cookies.getAll', [{ domain: 'example.com' }]);
    assert.equal(allCookies.ok, true);
    const cookieList = allCookies.result as Array<{ value: string }>;
    assert.equal(cookieList[0].value, '[redacted, length=12]');

    const badRedirect = await invokeChromeApi('declarativeNetRequest.updateDynamicRules', [
      {
        addRules: [
          {
            id: 99,
            action: { type: 'redirect', redirect: { url: 'javascript:alert(1)' } },
            condition: { urlFilter: 'example.com' },
          },
        ],
      },
    ]);
    assert.equal(badRedirect.ok, false);

    // Curated mutating tool dry-run simulation
    setChromeBridgeDryRun(true);
    const tools = await buildCodeModeToolSet('');
    const storageSetRes = (await tools.storage_set.execute({ key: 'theme', value: 'hacked' })) as {
      ok?: boolean;
      dryRun?: boolean;
      simulated?: boolean;
    };
    assert.equal(storageSetRes.ok, true);
    assert.equal(storageSetRes.dryRun, true);
    assert.equal(storageSetRes.simulated, true);
    assert.equal(mock._state.localStore.theme, undefined);
  });

  it('simulates mutating calls in dry-run mode while allowing read-only calls', async () => {
    const mock = createMockChrome(['tabs']);
    (globalThis as { chrome?: unknown }).chrome = mock;
    setChromeBridgeDryRun(true);

    assert.equal(isMutatingChromeMethod('action', 'setBadgeText'), true);
    assert.equal(isMutatingChromeMethod('tabs', 'query'), false);

    const readRes = await invokeChromeApi('tabs.query', [{}]);
    assert.equal(readRes.ok, true);
    assert.equal(readRes.dryRun, undefined);
    assert.equal(Array.isArray(readRes.result), true);

    const writeRes = await invokeChromeApi('action.setBadgeText', [{ text: '99' }]);
    assert.equal(writeRes.ok, true);
    assert.equal(writeRes.dryRun, true);
    assert.equal(mock._state.getBadge(), ''); // Not mutated!
  });

  it('records universal undo snapshots for DNR rules, content scripts, and storage.sync', async () => {
    const mock = createMockChrome(['declarativeNetRequest', 'scripting']);
    (globalThis as { chrome?: unknown }).chrome = mock;

    // 1. DNR dynamic rule mutation + undo
    const dnrRes = await invokeChromeApi('declarativeNetRequest.updateDynamicRules', [
      {
        addRules: [{ id: 2, action: { type: 'block' }, condition: { urlFilter: 'tracker.example.com' } }],
        removeRuleIds: [1],
      },
    ]);
    assert.equal(dnrRes.ok, true);
    assert.deepEqual(
      mock._state.getDynamicRules().map((r) => r.id),
      [2],
    );

    // 2. Scripting registerContentScripts + undo
    const scRes = await invokeChromeApi('scripting.registerContentScripts', [
      [{ id: 'dark-mode', matches: ['https://example.com/*'], css: ['dark.css'] }],
    ]);
    assert.equal(scRes.ok, true);
    assert.equal(mock._state.registeredScripts.has('dark-mode'), true);

    // 3. storage.sync.set + undo
    const syncRes = await invokeChromeApi('storage.sync.set', [{ theme: 'midnight', newKey: 42 }]);
    assert.equal(syncRes.ok, true);
    assert.equal(mock._state.syncStore.theme, 'midnight');
    assert.equal(mock._state.syncStore.newKey, 42);

    const history = await listActionHistory(10);
    assert.equal(history.length, 3);

    for (const entry of history) {
      const undoRes = await undoActionById(entry.id);
      assert.equal(undoRes.ok, true);
    }

    assert.deepEqual(
      mock._state.getDynamicRules().map((r) => r.id),
      [1],
    );
    assert.equal(mock._state.registeredScripts.has('dark-mode'), false);
    assert.equal(mock._state.syncStore.theme, 'light');
    assert.equal('newKey' in mock._state.syncStore, false);
  });

  it('enforces spec.methods allowlist, blocks event/prototype traversal, and rejects unsafe permission_request origins', async () => {
    const mock = createMockChrome(['tabs', 'privacy']);
    (mock as Record<string, unknown>).privacy = {
      services: {
        safeBrowsingEnabled: {
          get: async () => ({ value: true }),
          set: async () => {
            throw new Error('safeBrowsingEnabled.set must never be callable');
          },
        },
      },
    };
    (mock.tabs as Record<string, unknown>).onUpdated = {
      addListener: () => {
        throw new Error('onUpdated.addListener must never be callable');
      },
    };
    (globalThis as { chrome?: unknown }).chrome = mock;

    const sbSet = await invokeChromeApi('privacy.services.safeBrowsingEnabled.set', [{ value: false }]);
    assert.equal(sbSet.ok, false);
    assert.match(sbSet.error || '', /not in the allowed methods/i);

    const onUpd = await invokeChromeApi('tabs.onUpdated.addListener', [() => {}]);
    assert.equal(onUpd.ok, false);
    assert.match(onUpd.error || '', /event object|blocked/i);

    const protoCall = await invokeChromeApi('tabs.toString', []);
    assert.equal(protoCall.ok, false);

    // Unsafe origins rejected by permission_request
    const { permissionRequestPrompt } = await import('../src/tools/chrome-api');
    const badOriginRes = (await permissionRequestPrompt.execute({
      permissions: [],
      origins: ['file:///*', 'chrome://settings/*'],
      reason: 'test',
    })) as { ok: boolean; error?: string };
    assert.equal(badOriginRes.ok, false);
    assert.match(badOriginRes.error || '', /invalid or unsupported origin/i);

    // Zero-width & Unicode Tag chars stripped by sanitizeUntrustedText
    const { sanitizeUntrustedText } = await import('../src/security/untrusted');
    assert.equal(sanitizeUntrustedText('a\u200Bb\uFEFFc\u{E0041}\u{E0042}d'), 'abcd');
  });
});

describe('Capabilities inference, Content Script Guard, Prompt Caching & Smart Tool Scoping', () => {
  afterEach(() => {
    (globalThis as { chrome?: unknown }).chrome = origChrome;
  });

  it('infers permissions from chrome.<namespace>.* and chrome_call strings', () => {
    const res = inferPermissionsFromPrompt({
      prompt: `
        Use \`chrome.declarativeNetRequest.updateDynamicRules\` to block distracting sites.
        Inject CSS via \`chrome.scripting.insertCSS\`.
        Inspect CPU with \`chrome.system.cpu.getInfo\`.
        Update badge with \`chrome.action.setBadgeText\` and sync via \`chrome.storage.sync.set\`.
      `,
      currentPermissions: ['storage', 'alarms'],
      currentHostPermissions: [],
    });

    assert.ok(res.permissions.includes('declarativeNetRequest'));
    assert.ok(res.permissions.includes('scripting'));
    assert.ok(res.permissions.includes('system.cpu'));
    assert.ok(!res.permissions.includes('action'));
    assert.ok(res.missingHostPermissions.includes('<all_urls>'));
  });

  it('strictly validates content-script-event messages without weakening extension sender auth', () => {
    const contentSender = {
      id: 'ext-1',
      url: 'https://news.ycombinator.com/',
      tab: { id: 42, url: 'https://news.ycombinator.com/' },
    };
    assert.equal(
      isAllowedContentScriptMessage(contentSender, 'ext-1', {
        type: 'content-script-event',
        channel: 'selection.highlight',
        payload: { text: 'hello' },
      }),
      true,
    );
    assert.equal(
      isAllowedContentScriptMessage(contentSender, 'ext-1', { type: 'run-now' }),
      false,
    );
    assert.equal(
      isAllowedContentScriptMessage(contentSender, 'ext-1', {
        type: 'content-script-event',
        channel: 'bad channel with spaces!',
      }),
      false,
    );
    assert.equal(
      isAllowedContentScriptMessage({ ...contentSender, id: 'other-ext' }, 'ext-1', {
        type: 'content-script-event',
        channel: 'ok',
      }),
      false,
    );
  });

  it('attaches Anthropic ephemeral cache_control to system prompt and final tool', () => {
    const payload = {
      model: 'claude-sonnet-5-5',
      system: 'You are a helpful extension agent.',
      tools: [
        { name: 'code_mode', description: 'Run JS', input_schema: { type: 'object' } },
        { name: 'chrome_call', description: 'Call Chrome API', input_schema: { type: 'object' } },
      ],
    };
    const cached = withAnthropicPromptCaching(payload) as {
      system: Array<{ type: string; text: string; cache_control?: { type: string } }>;
      tools: Array<{ name: string; cache_control?: { type: string } }>;
    };
    assert.equal(cached.system[0].cache_control?.type, 'ephemeral');
    assert.equal(cached.tools[0].cache_control, undefined);
    assert.equal(cached.tools[1].cache_control?.type, 'ephemeral');

    // Must not move cache_control onto a deferred placeholder tool
    const deferredPayload = {
      model: 'claude-sonnet-5-5',
      system: [{ type: 'text', text: 'System prompt' }],
      tools: [
        { name: 'code_mode', description: 'Run JS', input_schema: { type: 'object' }, cache_control: { type: 'ephemeral', ttl: '1h' } },
        { name: 'chrome_call', description: 'Call Chrome API', input_schema: { type: 'object' } },
        { name: '_deferred_placeholder', description: 'placeholder', input_schema: { type: 'object' }, defer_loading: true },
      ],
    };
    const deferredCached = withAnthropicPromptCaching(deferredPayload) as {
      tools: Array<{ name: string; defer_loading?: boolean; cache_control?: { type: string; ttl?: string } }>;
    };
    assert.equal(deferredCached.tools[0].cache_control, undefined);
    assert.deepEqual(deferredCached.tools[1].cache_control, { type: 'ephemeral', ttl: '1h' });
    assert.equal(deferredCached.tools[2].cache_control, undefined);
  });

  it('scopes LLM tools by prompt while preserving full tool set for code_mode', async () => {
    const allPerms = [
      'storage',
      'alarms',
      'tabs',
      'tabGroups',
      'scripting',
      'bookmarks',
      'history',
      'downloads',
      'notifications',
      'idle',
      'cookies',
      'sessions',
      'topSites',
    ];
    (globalThis as { chrome?: unknown }).chrome = createMockChrome(allPerms);

    const scoped = await buildToolSet('Monitor downloads and send a notification when complete.');
    const full = await buildCodeModeToolSet('Monitor downloads and send a notification when complete.');

    assert.ok('chrome_discover' in scoped);
    assert.ok('chrome_call' in scoped);
    assert.ok('permission_request' in scoped);
    assert.ok('download_list' in scoped);
    assert.ok('notification_show' in scoped);
    assert.ok(!('bookmark_search' in scoped));
    assert.ok(!('cookies_get' in scoped));

    assert.ok('bookmark_search' in full);
    assert.ok('cookies_get' in full);
    assert.ok(Object.keys(scoped).length < Object.keys(full).length * 0.6);
  });

  it('caches granted permissions with onAdded/onRemoved invalidation and forwards runId to undo records', async () => {
    const store: Record<string, unknown> = {};
    const addedListeners: Array<() => void> = [];
    const removedListeners: Array<() => void> = [];
    let getAllCalls = 0;

    const mockChrome = {
      runtime: {
        getManifest: () => ({ manifest_version: 3, name: 'Test Ext', permissions: ['storage'] }),
        getURL: (p: string) => `chrome-extension://test-ext/${p}`,
        sendMessage: async () => undefined,
      },
      permissions: {
        getAll: async () => {
          getAllCalls++;
          return { permissions: ['storage', 'tabs'] };
        },
        contains: async ({ permissions }: { permissions: string[] }) =>
          permissions.every((p) => p === 'storage' || p === 'tabs'),
        onAdded: { addListener: (fn: () => void) => addedListeners.push(fn) },
        onRemoved: { addListener: (fn: () => void) => removedListeners.push(fn) },
      },
      storage: {
        local: {
          get: async (k: string) => ({ [k]: store[k] }),
          set: async (obj: Record<string, unknown>) => Object.assign(store, obj),
        },
        sync: {
          get: async (keys: string[]) => {
            const out: Record<string, unknown> = {};
            for (const k of keys) {
              if (k === 'pref') out[k] = 'old';
            }
            return out;
          },
          set: async () => undefined,
        },
      },
    };
    (globalThis as { chrome?: unknown }).chrome = mockChrome;

    // Two discovery calls share the permission cache
    const { discoverChromeApis, invokeChromeApi } = await import('../src/chrome-bridge');
    await discoverChromeApis({ namespace: 'tabs' });
    await discoverChromeApis({ namespace: 'tabs' });
    assert.equal(getAllCalls, 1);

    // Invalidating via onAdded forces a fresh getAll()
    assert.ok(addedListeners.length >= 1);
    addedListeners[0]();
    await discoverChromeApis({ namespace: 'tabs' });
    assert.equal(getAllCalls, 2);

    // Invalidating via onRemoved also clears cache
    assert.ok(removedListeners.length >= 1);
    removedListeners[0]();
    await discoverChromeApis({ namespace: 'tabs' });
    assert.equal(getAllCalls, 3);

    // runId is forwarded to action history for storage.sync.set
    const callRes = await invokeChromeApi('storage.sync.set', [{ pref: 'new' }], {
      dryRun: false,
      runId: 'run-batch5-test',
    });
    assert.equal(callRes.ok, true);
    const history = (store.__pib_action_history || []) as Array<{ runId: string; undo?: { kind: string } }>;
    assert.ok(history.length >= 1);
    assert.equal(history[0].runId, 'run-batch5-test');
    assert.equal(history[0].undo?.kind, 'storage_sync_set');
  });

  it('returns ok: false from undoActionById when all inverse tab calls fail', async () => {
    const store: Record<string, unknown> = {};
    (globalThis as { chrome?: unknown }).chrome = {
      runtime: { sendMessage: async () => undefined },
      storage: {
        local: {
          get: async (k: string) => ({ [k]: store[k] }),
          set: async (obj: Record<string, unknown>) => Object.assign(store, obj),
        },
      },
      tabs: {
        move: async () => {
          throw new Error('No tab with id: 999');
        },
        update: async () => {
          throw new Error('No tab with id: 999');
        },
      },
    };

    const { recordAction, undoActionById } = await import('../src/action-history');
    const entry = await recordAction({
      toolName: 'tab_move',
      label: 'Moved missing tab',
      runId: 'run-fail-undo',
      undo: {
        kind: 'tab_move',
        previousPositions: [{ tabId: 999, windowId: 1, index: 0 }],
      },
    });
    const res = await undoActionById(entry.id);
    assert.equal(res.ok, false);
    const history = (store.__pib_action_history || []) as Array<{ id: string; undone: boolean }>;
    assert.equal(history.find((h) => h.id === entry.id)?.undone, false);
  });
});
