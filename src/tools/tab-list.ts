import { bool, num, obj, opt, str } from '@earendil-works/pi-schema';
import { defineTool } from './define';
import { sanitizeUntrustedText } from '../security/untrusted';

export const tabList = defineTool({
  description:
    'List the user\'s open browser tabs across windows. Enriched with domain, protocol, canScript, discarded, and group metadata. Optionally filter by query, windowId, currentWindow, or ungroupedOnly.',
  parameters: obj({
    query: opt(str({ description: 'Substring to filter tabs by title or URL (case-insensitive).' })),
    windowId: opt(num({ description: 'Filter tabs to a specific window ID.' })),
    currentWindow: opt(bool({ description: 'If true, only list tabs in the currently focused window.' })),
    ungroupedOnly: opt(bool({ description: 'If true, only return tabs that do not belong to any tab group.' })),
    includePinned: opt(bool({ description: 'Whether to include pinned tabs (default true).' })),
  }),
  execute: async ({ query, windowId, currentWindow, ungroupedOnly, includePinned }) => {
    const queryInfo: chrome.tabs.QueryInfo = {};
    if (windowId !== undefined) queryInfo.windowId = windowId;
    if (currentWindow) queryInfo.currentWindow = true;

    const tabs = await chrome.tabs.query(queryInfo);
    let rows = tabs.map((t) => {
      const urlStr = t.url || t.pendingUrl || '';
      let domain = '';
      let protocol = '';
      let canScript = false;

      if (urlStr) {
        try {
          const parsed = new URL(urlStr);
          protocol = parsed.protocol;
          domain = parsed.hostname.toLowerCase().replace(/^www\./i, '');
          const isWeb = protocol === 'http:' || protocol === 'https:';
          const isWebStore = domain.includes('chromewebstore') || urlStr.includes('chrome.google.com/webstore');
          canScript = isWeb && !isWebStore && !t.discarded;
        } catch {
          // ignore invalid url
        }
      }

      return {
        id: t.id,
        tabId: t.id,
        title: sanitizeUntrustedText(t.title ?? ''),
        url: sanitizeUntrustedText(urlStr),
        domain: sanitizeUntrustedText(domain),
        protocol,
        canScript,
        active: t.active ?? false,
        pinned: t.pinned ?? false,
        discarded: t.discarded ?? false,
        audible: t.audible ?? false,
        status: t.status ?? 'complete',
        groupId: t.groupId ?? -1,
        index: t.index,
        windowId: t.windowId,
        incognito: t.incognito,
        lastAccessed: t.lastAccessed ?? null,
      };
    });

    if (includePinned === false) {
      rows = rows.filter((r) => !r.pinned);
    }

    if (ungroupedOnly) {
      rows = rows.filter((r) => r.groupId === -1 || r.groupId === undefined);
    }

    if (query) {
      const q = query.toLowerCase();
      rows = rows.filter(
        (r) =>
          r.title.toLowerCase().includes(q) ||
          r.url.toLowerCase().includes(q) ||
          r.domain.toLowerCase().includes(q),
      );
    }

    return rows;
  },
});
