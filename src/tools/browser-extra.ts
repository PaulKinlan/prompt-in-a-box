import { bool, int, num, obj, oneOf, opt, str } from '@earendil-works/pi-schema';
import { createArtifact } from '../artifacts';
import { sanitizeUntrustedText } from '../security/untrusted';
import { defineTool } from './define';

/**
 * sessions: get recently closed tabs and windows.
 */
export const sessionsRecent = defineTool({
  description: 'Get recently closed tabs and windows.',
  parameters: obj({
    maxResults: opt(int({ minimum: 1, maximum: 25, description: 'Max sessions to return (default 10).' })),
  }),
  execute: async ({ maxResults }) => {
    try {
      const sessions = await chrome.sessions.getRecentlyClosed({ maxResults: maxResults ?? 10 });
      return {
        count: sessions.length,
        sessions: sessions.map((s) => ({
          lastModified: s.lastModified,
          tab: s.tab
            ? {
                id: s.tab.sessionId,
                title: s.tab.title !== undefined ? sanitizeUntrustedText(s.tab.title) : undefined,
                url: s.tab.url !== undefined ? sanitizeUntrustedText(s.tab.url) : undefined,
              }
            : null,
          window: s.window ? { id: s.window.sessionId, tabCount: s.window.tabs?.length } : null,
        })),
      };
    } catch (e) {
      return { error: `Failed to query sessions: ${(e as Error).message}` };
    }
  },
});

/**
 * sessions: restore a recently closed tab or window.
 */
export const sessionsRestore = defineTool({
  description: 'Restore a recently closed tab or window by its sessionId.',
  parameters: obj({
    sessionId: opt(str({ description: 'Session ID to restore. If omitted, restores the most recently closed.' })),
  }),
  execute: async ({ sessionId }) => {
    try {
      const restored = await chrome.sessions.restore(sessionId);
      return {
        ok: true,
        restored: {
          tabId: restored.tab?.id,
          title: restored.tab?.title !== undefined ? sanitizeUntrustedText(restored.tab.title) : undefined,
          url: restored.tab?.url !== undefined ? sanitizeUntrustedText(restored.tab.url) : undefined,
          ...(restored.window
            ? {
                windowId: restored.window.id,
                tabCount: restored.window.tabs?.length ?? 0,
              }
            : {}),
        },
      };
    } catch (e) {
      return { error: `Failed to restore session: ${(e as Error).message}` };
    }
  },
});

/**
 * topSites: get user's most visited sites.
 */
export const topSitesGet = defineTool({
  description: 'Get the top sites most frequently visited by the user.',
  parameters: obj({}),
  execute: async () => {
    try {
      const sites = await chrome.topSites.get();
      return {
        sites: sites.slice(0, 20).map((s) => ({
          ...s,
          title: sanitizeUntrustedText(s.title ?? ''),
          url: sanitizeUntrustedText(s.url ?? ''),
        })),
      };
    } catch (e) {
      return { error: `Failed to get top sites: ${(e as Error).message}` };
    }
  },
});

/**
 * cookies: get cookies for a domain or url.
 */
export const cookiesGet = defineTool({
  description: 'Get cookies matching a domain or URL.',
  parameters: obj({
    url: opt(str({ description: 'URL to match cookies for.' })),
    domain: opt(str({ description: 'Domain to match cookies for.' })),
    name: opt(str({ description: 'Cookie name to match.' })),
  }),
  execute: async ({ url, domain, name }) => {
    try {
      const details: chrome.cookies.GetAllDetails = {};
      if (url) details.url = url;
      if (domain) details.domain = domain;
      if (name) details.name = name;

      const all = await chrome.cookies.getAll(details);
      return {
        count: all.length,
        cookies: all.slice(0, 50).map((c) => ({
          name: c.name,
          domain: c.domain,
          path: c.path,
          secure: c.secure,
          httpOnly: c.httpOnly,
          valueLength: c.value?.length ?? 0,
          valuePreview: c.value ? `${c.value.slice(0, 8)}...` : '',
        })),
      };
    } catch (e) {
      return { error: `Failed to get cookies: ${(e as Error).message}` };
    }
  },
});

/**
 * cookies: set a cookie.
 */
export const cookiesSet = defineTool({
  description: 'Set a cookie for a URL.',
  parameters: obj({
    url: str({ description: 'URL to associate with the cookie.' }),
    name: str({ description: 'Cookie name.' }),
    value: str({ description: 'Cookie value.' }),
    domain: opt(str()),
    path: opt(str()),
    secure: opt(bool()),
    httpOnly: opt(bool()),
    expirationDate: opt(num()),
  }),
  execute: async ({ url, name, value, domain, path, secure, httpOnly, expirationDate }) => {
    try {
      const res = await chrome.cookies.set({
        url,
        name,
        value,
        domain,
        path,
        secure,
        httpOnly,
        expirationDate,
      });
      return { ok: !!res, name: res?.name, domain: res?.domain };
    } catch (e) {
      return { error: `Failed to set cookie: ${(e as Error).message}` };
    }
  },
});

/**
 * cookies: remove a cookie.
 */
export const cookiesRemove = defineTool({
  description: 'Remove a cookie by URL and name.',
  parameters: obj({
    url: str({ description: 'URL associated with the cookie.' }),
    name: str({ description: 'Cookie name to remove.' }),
  }),
  execute: async ({ url, name }) => {
    try {
      const details = await chrome.cookies.remove({ url, name });
      return { ok: !!details, url: details?.url, name: details?.name };
    } catch (e) {
      return { error: `Failed to remove cookie: ${(e as Error).message}` };
    }
  },
});

/**
 * browsingData: remove browsing data.
 */
export const browsingDataRemove = defineTool({
  description: 'Remove browsing data (cache, cookies, downloads, history) since a timestamp.',
  parameters: obj({
    sinceMs: opt(num({ description: 'Clear data since timestamp in ms (default 0 = everything).' })),
    cache: opt(bool()),
    cookies: opt(bool()),
    downloads: opt(bool()),
    history: opt(bool()),
  }),
  execute: async ({ sinceMs, cache, cookies, downloads, history }) => {
    try {
      const options: chrome.browsingData.RemovalOptions = {
        since: sinceMs ?? 0,
      };
      const dataToRemove: chrome.browsingData.DataTypeSet = {
        cache: cache ?? false,
        cookies: cookies ?? false,
        downloads: downloads ?? false,
        history: history ?? false,
      };
      await chrome.browsingData.remove(options, dataToRemove);
      return { ok: true, removed: dataToRemove };
    } catch (e) {
      return { error: `Failed to remove browsing data: ${(e as Error).message}` };
    }
  },
});

/**
 * pageCapture: save tab as MHTML archive.
 */
export const pageCaptureMhtml = defineTool({
  description: 'Capture a page as an MHTML archive and store it as an artifact.',
  parameters: obj({
    tabId: opt(num({ description: 'Tab ID to capture (defaults to active tab).' })),
  }),
  execute: async ({ tabId }) => {
    try {
      let targetTab: chrome.tabs.Tab | undefined;
      if (tabId !== undefined) {
        targetTab = await chrome.tabs.get(tabId).catch(() => undefined);
      } else {
        const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
        targetTab = active;
      }
      const targetId = tabId ?? targetTab?.id;
      if (!targetId) return { error: 'No active tab found' };

      const blob = await chrome.pageCapture.saveAsMHTML({ tabId: targetId });
      if (!blob) return { error: 'MHTML capture returned empty blob' };

      const mhtmlText = await blob.text();
      const safeTitle = sanitizeUntrustedText(targetTab?.title || `MHTML capture (tab ${targetId})`, 160);
      const safeSourceUrl = targetTab?.url ? sanitizeUntrustedText(targetTab.url, 500) : undefined;
      const artifact = await createArtifact({
        kind: 'text',
        title: `MHTML: ${safeTitle}`.slice(0, 200),
        content: mhtmlText,
        tags: ['mhtml', 'page-capture'],
        sourceUrl: safeSourceUrl,
      });

      return {
        ok: true,
        tabId: targetId,
        sizeBytes: blob.size,
        type: blob.type || 'multipart/related',
        artifactId: artifact.artifactId,
        path: artifact.path,
      };
    } catch (e) {
      return { error: `Failed to capture MHTML: ${(e as Error).message}` };
    }
  },
});

/**
 * search: query the default browser search provider.
 */
export const browserSearch = defineTool({
  description: 'Perform a search using the user default search engine in a new or current tab.',
  parameters: obj({
    text: str({ description: 'Search query string.' }),
    disposition: opt(oneOf(['CURRENT_TAB', 'NEW_TAB', 'NEW_WINDOW'] as const, { description: 'Where to open results (default NEW_TAB).' })),
  }),
  execute: async ({ text, disposition }) => {
    try {
      await chrome.search.query({
        text,
        disposition: (disposition as chrome.search.Disposition) || 'NEW_TAB',
      });
      return { ok: true, query: text };
    } catch (e) {
      return { error: `Failed to execute search: ${(e as Error).message}` };
    }
  },
});

/**
 * tts: text-to-speech speak.
 */
export const ttsSpeak = defineTool({
  description: 'Speak text aloud using Chrome text-to-speech engine.',
  parameters: obj({
    text: str({ description: 'Text to speak.' }),
    rate: opt(num({ minimum: 0.1, maximum: 10, description: 'Speaking rate (default 1.0).' })),
    pitch: opt(num({ minimum: 0, maximum: 2, description: 'Speaking pitch (default 1.0).' })),
  }),
  execute: async ({ text, rate, pitch }) => {
    try {
      chrome.tts.speak(text, {
        rate: rate ?? 1.0,
        pitch: pitch ?? 1.0,
      });
      return { ok: true, spokenChars: text.length };
    } catch (e) {
      return { error: `Failed to speak: ${(e as Error).message}` };
    }
  },
});

/**
 * tts: stop text-to-speech.
 */
export const ttsStop = defineTool({
  description: 'Stop any currently playing text-to-speech audio.',
  parameters: obj({}),
  execute: async () => {
    try {
      chrome.tts.stop();
      return { ok: true };
    } catch (e) {
      return { error: `Failed to stop tts: ${(e as Error).message}` };
    }
  },
});

/**
 * power: manage keep awake state.
 */
export const powerKeepAwake = defineTool({
  description: 'Request Chrome keep the display or system awake, or release keep awake.',
  parameters: obj({
    level: oneOf(['display', 'system', 'release'] as const, { description: "Keep awake level: 'display', 'system', or 'release' to release." }),
  }),
  execute: async ({ level }) => {
    try {
      if (level === 'release') {
        chrome.power.releaseKeepAwake();
        return { ok: true, state: 'released' };
      }
      chrome.power.requestKeepAwake(level);
      return { ok: true, state: level };
    } catch (e) {
      return { error: `Failed to set power state: ${(e as Error).message}` };
    }
  },
});

/**
 * management: list installed extensions and apps.
 */
export const extensionsList = defineTool({
  description: 'List installed extensions and apps with their ID, name, enabled status, and permissions.',
  parameters: obj({}),
  execute: async () => {
    try {
      const items = await chrome.management.getAll();
      return {
        count: items.length,
        extensions: items.map((ext) => ({
          id: ext.id,
          name: ext.name,
          enabled: ext.enabled,
          type: ext.type,
          version: ext.version,
          permissions: ext.permissions?.slice(0, 10),
        })),
      };
    } catch (e) {
      return { error: `Failed to list extensions: ${(e as Error).message}` };
    }
  },
});

/**
 * webNavigation: get frames for a tab.
 */
export const webNavigationFrames = defineTool({
  description: 'Get all frames for a tab using chrome.webNavigation.',
  parameters: obj({
    tabId: num({ description: 'Tab ID to get frames for.' }),
  }),
  execute: async ({ tabId }) => {
    try {
      const frames = await chrome.webNavigation.getAllFrames({ tabId });
      return {
        tabId,
        frames: (frames || []).map((f) => ({
          frameId: f.frameId,
          parentFrameId: f.parentFrameId,
          url: f.url,
          errorOccurred: f.errorOccurred,
        })),
      };
    } catch (e) {
      return { error: `Failed to get frames: ${(e as Error).message}` };
    }
  },
});

/**
 * system.cpu: get CPU info.
 */
export const systemCpuInfo = defineTool({
  description: 'Get CPU architecture, model name, and processor usage.',
  parameters: obj({}),
  execute: async () => {
    try {
      const info = await chrome.system.cpu.getInfo();
      return {
        modelName: info.modelName,
        archName: info.archName,
        numOfProcessors: info.numOfProcessors,
        processors: info.processors.map((p) => ({ usage: p.usage })),
      };
    } catch (e) {
      return { error: `Failed to get CPU info: ${(e as Error).message}` };
    }
  },
});

/**
 * system.memory: get memory info.
 */
export const systemMemoryInfo = defineTool({
  description: 'Get physical memory capacity and available capacity in bytes.',
  parameters: obj({}),
  execute: async () => {
    try {
      const info = await chrome.system.memory.getInfo();
      return {
        capacityBytes: info.capacity,
        availableCapacityBytes: info.availableCapacity,
      };
    } catch (e) {
      return { error: `Failed to get memory info: ${(e as Error).message}` };
    }
  },
});

/**
 * system.storage: get storage devices info.
 */
export const systemStorageInfo = defineTool({
  description: 'Get information about attached storage devices.',
  parameters: obj({}),
  execute: async () => {
    try {
      const devices = await chrome.system.storage.getInfo();
      return {
        devices: devices.map((d) => ({
          id: d.id,
          name: d.name,
          type: d.type,
          capacity: d.capacity,
        })),
      };
    } catch (e) {
      return { error: `Failed to get storage info: ${(e as Error).message}` };
    }
  },
});

/**
 * system.display: get display monitors info.
 */
export const systemDisplayInfo = defineTool({
  description: 'Get information about connected displays and monitors.',
  parameters: obj({}),
  execute: async () => {
    try {
      const displays = await chrome.system.display.getInfo({});
      return {
        displays: displays.map((d) => ({
          id: d.id,
          name: d.name,
          isPrimary: d.isPrimary,
          bounds: d.bounds,
          workArea: d.workArea,
        })),
      };
    } catch (e) {
      return { error: `Failed to get display info: ${(e as Error).message}` };
    }
  },
});
