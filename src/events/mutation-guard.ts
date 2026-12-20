/**
 * Self-Mutation Event Guard
 *
 * Tracks recent browser state mutations initiated by the agent (tabs, tab groups,
 * bookmarks, downloads, windows, and target URLs) with short TTLs so Chrome events
 * caused by the agent's own tool calls can be recognized and suppressed before
 * triggering feedback loops.
 */

export const DEFAULT_MUTATION_TTL_MS = 5000;

const mutatedTabs = new Map<number, number>();
const mutatedTabUrls = new Map<string, number>();
const mutatedGroups = new Map<number, number>();
const mutatedBookmarks = new Map<string, number>();
const mutatedBookmarkUrls = new Map<string, number>();
const mutatedDownloads = new Map<number, number>();
const mutatedDownloadUrls = new Map<string, number>();
const mutatedWindows = new Map<number, number>();
const mutatedReadingListUrls = new Map<string, number>();
const mutatedCookies = new Map<string, number>();
const mutatedSyncStorageKeys = new Map<string, number>();
let mutatedSyncStorageClearUntil = 0;
const mutatedExtensions = new Map<string, number>();

function pruneExpired<K>(map: Map<K, number>, now: number): void {
  for (const [key, expiresAt] of map) {
    if (expiresAt <= now) {
      map.delete(key);
    }
  }
}

function recordEntries<K>(map: Map<K, number>, keys: Iterable<K>, ttlMs: number): void {
  const now = Date.now();
  if (map.size > 64) {
    pruneExpired(map, now);
  }
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) return;
  const expiresAt = now + ttlMs;
  for (const key of keys) {
    const prev = map.get(key);
    if (prev === undefined || expiresAt > prev) {
      map.set(key, expiresAt);
    }
  }
}

function hasActiveEntry<K>(map: Map<K, number>, key: K): boolean {
  const now = Date.now();
  const expiresAt = map.get(key);
  if (expiresAt === undefined) return false;
  if (expiresAt <= now) {
    map.delete(key);
    return false;
  }
  return true;
}

function normalizeUrlForGuard(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    return new URL(trimmed).href;
  } catch {
    return trimmed;
  }
}

function toFiniteIds(input: number | number[]): number[] {
  const arr = Array.isArray(input) ? input : [input];
  return arr.filter((id): id is number => typeof id === 'number' && Number.isFinite(id) && id >= 0);
}

function toStringIds(input: string | string[]): string[] {
  const arr = Array.isArray(input) ? input : [input];
  return arr
    .filter((id): id is string => typeof id === 'string')
    .map((id) => id.trim())
    .filter(Boolean);
}

function toNormalizedUrls(urls?: string[]): string[] {
  if (!Array.isArray(urls)) return [];
  const out: string[] = [];
  for (const u of urls) {
    if (typeof u !== 'string') continue;
    const norm = normalizeUrlForGuard(u);
    if (norm) out.push(norm);
  }
  return out;
}

export function markAgentTabMutation(
  tabIds: number | number[],
  opts?: { urls?: string[]; ttlMs?: number },
): void {
  const ttl = opts?.ttlMs ?? DEFAULT_MUTATION_TTL_MS;
  const ids = toFiniteIds(tabIds);
  const urls = toNormalizedUrls(opts?.urls);
  recordEntries(mutatedTabs, ids, ttl);
  if (urls.length > 0) {
    recordEntries(mutatedTabUrls, urls, ttl);
  }
}

export function markAgentGroupMutation(
  groupIds: number | number[],
  ttlMs: number = DEFAULT_MUTATION_TTL_MS,
): void {
  const ids = toFiniteIds(groupIds);
  recordEntries(mutatedGroups, ids, ttlMs);
}

export function markAgentBookmarkMutation(
  ids: string | string[],
  opts?: { urls?: string[]; ttlMs?: number },
): void {
  const ttl = opts?.ttlMs ?? DEFAULT_MUTATION_TTL_MS;
  const cleanIds = toStringIds(ids);
  const urls = toNormalizedUrls(opts?.urls);
  recordEntries(mutatedBookmarks, cleanIds, ttl);
  if (urls.length > 0) {
    recordEntries(mutatedBookmarkUrls, urls, ttl);
  }
}

export function markAgentDownloadMutation(
  ids: number | number[],
  opts?: { urls?: string[]; ttlMs?: number },
): void {
  const ttl = opts?.ttlMs ?? DEFAULT_MUTATION_TTL_MS;
  const cleanIds = toFiniteIds(ids);
  const urls = toNormalizedUrls(opts?.urls);
  recordEntries(mutatedDownloads, cleanIds, ttl);
  if (urls.length > 0) {
    recordEntries(mutatedDownloadUrls, urls, ttl);
  }
}

export function markAgentWindowMutation(
  windowIds: number | number[],
  ttlMs: number = DEFAULT_MUTATION_TTL_MS,
): void {
  const ids = toFiniteIds(windowIds);
  recordEntries(mutatedWindows, ids, ttlMs);
}

export function markAgentReadingListMutation(
  urls: string | string[],
  ttlMs: number = DEFAULT_MUTATION_TTL_MS,
): void {
  const list = Array.isArray(urls) ? urls : [urls];
  const norm = toNormalizedUrls(list);
  recordEntries(mutatedReadingListUrls, norm, ttlMs);
}

function normalizeCookieDomain(domainOrUrl?: string): string {
  if (typeof domainOrUrl !== 'string') return '';
  const trimmed = domainOrUrl.trim();
  if (!trimmed) return '';
  if (trimmed.includes('://')) {
    try {
      return new URL(trimmed).hostname.replace(/^\./, '').toLowerCase();
    } catch {
      return '';
    }
  }
  return trimmed.replace(/^\./, '').toLowerCase();
}

function makeCookieGuardKey(domain: string, name: string): string {
  return `${domain}::${name}`;
}

export function markAgentCookieMutation(
  keys: string | string[],
  ttlMs: number = DEFAULT_MUTATION_TTL_MS,
): void {
  const clean = toStringIds(keys);
  recordEntries(mutatedCookies, clean, ttlMs);
}

export function markAgentSyncStorageMutation(
  keys: string | string[] | '*',
  ttlMs: number = DEFAULT_MUTATION_TTL_MS,
): void {
  const now = Date.now();
  if (keys === '*') {
    if (Number.isFinite(ttlMs) && ttlMs > 0) {
      mutatedSyncStorageClearUntil = Math.max(mutatedSyncStorageClearUntil, now + ttlMs);
    }
    return;
  }
  const clean = toStringIds(keys);
  recordEntries(mutatedSyncStorageKeys, clean, ttlMs);
}

export function markAgentManagementMutation(
  ids: string | string[],
  ttlMs: number = DEFAULT_MUTATION_TTL_MS,
): void {
  const clean = toStringIds(ids);
  recordEntries(mutatedExtensions, clean, ttlMs);
}

export function clearMutationGuards(): void {
  mutatedTabs.clear();
  mutatedTabUrls.clear();
  mutatedGroups.clear();
  mutatedBookmarks.clear();
  mutatedBookmarkUrls.clear();
  mutatedDownloads.clear();
  mutatedDownloadUrls.clear();
  mutatedWindows.clear();
  mutatedReadingListUrls.clear();
  mutatedCookies.clear();
  mutatedSyncStorageKeys.clear();
  mutatedSyncStorageClearUntil = 0;
  mutatedExtensions.clear();
}

const READ_ONLY_BROWSER_TOOLS = new Set([
  'tab_list',
  'tab_read',
  'tab_screenshot',
  'tab_group_list',
  'window_list',
  'bookmark_list',
  'bookmark_search',
  'download_list',
]);

const URL_MUTATING_TAB_TOOLS = new Set([
  'tab_open',
  'tab_navigate',
  'tab_duplicate',
  'window_create',
]);

function normalizeToolNameForGuard(toolName: string): string {
  const stripped = toolName.replace(/^code_mode:/, '').trim();
  return stripped.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`).toLowerCase();
}

function collectNumber(val: unknown, target: Set<number>): void {
  if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
    target.add(val);
  }
}

function collectNumbersFromArray(val: unknown, target: Set<number>): void {
  if (!Array.isArray(val)) return;
  for (const item of val) {
    if (typeof item === 'number' && Number.isFinite(item) && item >= 0) {
      target.add(item);
    } else if (item && typeof item === 'object') {
      const obj = item as Record<string, unknown>;
      collectNumber(obj.tabId, target);
      collectNumber(obj.id, target);
    }
  }
}

function collectUrls(val: unknown, target: Set<string>): void {
  if (typeof val === 'string' && val.trim().length > 0) {
    target.add(val.trim());
  } else if (Array.isArray(val)) {
    for (const item of val) {
      if (typeof item === 'string' && item.trim().length > 0) {
        target.add(item.trim());
      }
    }
  }
}

const CHROME_TABS_MUTATING = new Set([
  'create',
  'update',
  'remove',
  'move',
  'duplicate',
  'reload',
  'discard',
  'group',
  'ungroup',
  'highlight',
  'goBack',
  'goForward',
]);

const CHROME_TABS_URL_MUTATING = new Set(['create', 'update', 'duplicate']);
const CHROME_TAB_GROUPS_MUTATING = new Set(['update', 'move']);
const CHROME_BOOKMARKS_MUTATING = new Set(['create', 'update', 'remove', 'removeTree', 'move']);
const CHROME_BOOKMARKS_URL_MUTATING = new Set(['create', 'update']);
const CHROME_DOWNLOADS_MUTATING = new Set(['download', 'pause', 'resume', 'cancel', 'erase', 'removeFile']);
const CHROME_WINDOWS_MUTATING = new Set(['create', 'update', 'remove']);
const CHROME_READING_LIST_MUTATING = new Set(['addEntry', 'updateEntry', 'removeEntry']);
const CHROME_COOKIES_MUTATING = new Set(['set', 'remove']);
const CHROME_SYNC_STORAGE_MUTATING = new Set(['set', 'remove', 'clear']);
const CHROME_MANAGEMENT_MUTATING = new Set(['setEnabled', 'uninstall', 'uninstallSelf']);

function recordChromeApiMutation(apiPath: string, callArgs: unknown, result?: unknown): void {
  let ns = '';
  let method = '';
  if (apiPath.startsWith('storage.sync.')) {
    ns = 'storage.sync';
    method = apiPath.slice('storage.sync.'.length);
  } else {
    const dot = apiPath.indexOf('.');
    if (dot <= 0) return;
    ns = apiPath.slice(0, dot);
    method = apiPath.slice(dot + 1);
  }
  if (!ns || !method) return;

  const positional = Array.isArray(callArgs)
    ? callArgs
    : callArgs && typeof callArgs === 'object' && Array.isArray((callArgs as Record<string, unknown>).args)
      ? ((callArgs as Record<string, unknown>).args as unknown[])
      : callArgs !== undefined
        ? [callArgs]
        : [];

  const firstArg = positional[0];
  const secondArg = positional[1];

  if (ns === 'tabs') {
    if (!CHROME_TABS_MUTATING.has(method)) return;
    const tabIds = new Set<number>();
    const groupIds = new Set<number>();
    const urls = new Set<string>();

    if (method === 'group') {
      if (firstArg && typeof firstArg === 'object' && !Array.isArray(firstArg)) {
        const obj = firstArg as Record<string, unknown>;
        collectNumber(obj.tabIds, tabIds);
        collectNumbersFromArray(obj.tabIds, tabIds);
        collectNumber(obj.groupId, groupIds);
      }
      if (typeof result === 'number') {
        collectNumber(result, groupIds);
      } else if (result && typeof result === 'object') {
        const r = result as Record<string, unknown>;
        collectNumber(r.groupId, groupIds);
        collectNumber(r.id, groupIds);
      }
    } else {
      if (typeof firstArg === 'number') {
        collectNumber(firstArg, tabIds);
      } else if (Array.isArray(firstArg)) {
        collectNumbersFromArray(firstArg, tabIds);
      } else if (firstArg && typeof firstArg === 'object') {
        const obj = firstArg as Record<string, unknown>;
        collectNumber(obj.tabId, tabIds);
        collectNumber(obj.id, tabIds);
        collectNumbersFromArray(obj.tabIds, tabIds);
        collectUrls(obj.url, urls);
        collectUrls(obj.urls, urls);
      }
      if (secondArg && typeof secondArg === 'object' && !Array.isArray(secondArg)) {
        const obj = secondArg as Record<string, unknown>;
        collectUrls(obj.url, urls);
        collectUrls(obj.urls, urls);
      }
      if (typeof result === 'number') {
        collectNumber(result, tabIds);
      } else if (Array.isArray(result)) {
        collectNumbersFromArray(result, tabIds);
      } else if (result && typeof result === 'object') {
        const r = result as Record<string, unknown>;
        collectNumber(r.id, tabIds);
        collectNumber(r.tabId, tabIds);
        collectNumber(r.groupId, groupIds);
        collectUrls(r.url, urls);
      }
    }

    const urlMutating = CHROME_TABS_URL_MUTATING.has(method);
    if (tabIds.size > 0 || (urlMutating && urls.size > 0)) {
      markAgentTabMutation(
        Array.from(tabIds),
        urlMutating && urls.size > 0 ? { urls: Array.from(urls) } : undefined,
      );
    }
    if (groupIds.size > 0) {
      markAgentGroupMutation(Array.from(groupIds));
    }
    return;
  }

  if (ns === 'tabGroups') {
    if (!CHROME_TAB_GROUPS_MUTATING.has(method)) return;
    const groupIds = new Set<number>();
    if (typeof firstArg === 'number') {
      collectNumber(firstArg, groupIds);
    } else if (firstArg && typeof firstArg === 'object') {
      const obj = firstArg as Record<string, unknown>;
      collectNumber(obj.groupId, groupIds);
      collectNumber(obj.id, groupIds);
    }
    if (typeof result === 'number') {
      collectNumber(result, groupIds);
    } else if (result && typeof result === 'object') {
      const r = result as Record<string, unknown>;
      collectNumber(r.id, groupIds);
      collectNumber(r.groupId, groupIds);
    }
    if (groupIds.size > 0) {
      markAgentGroupMutation(Array.from(groupIds));
    }
    return;
  }

  if (ns === 'bookmarks') {
    if (!CHROME_BOOKMARKS_MUTATING.has(method)) return;
    const bookmarkIds = new Set<string>();
    const urls = new Set<string>();
    if (typeof firstArg === 'string' && firstArg.trim()) {
      bookmarkIds.add(firstArg.trim());
    } else if (firstArg && typeof firstArg === 'object') {
      const obj = firstArg as Record<string, unknown>;
      if (typeof obj.id === 'string' && obj.id.trim()) bookmarkIds.add(obj.id.trim());
      if (typeof obj.bookmarkId === 'string' && obj.bookmarkId.trim()) bookmarkIds.add(obj.bookmarkId.trim());
      collectUrls(obj.url, urls);
    }
    if (secondArg && typeof secondArg === 'object') {
      collectUrls((secondArg as Record<string, unknown>).url, urls);
    }
    if (typeof result === 'string' && result.trim()) {
      bookmarkIds.add(result.trim());
    } else if (result && typeof result === 'object') {
      const r = result as Record<string, unknown>;
      if (typeof r.id === 'string' && r.id.trim()) bookmarkIds.add(r.id.trim());
      if (typeof r.bookmarkId === 'string' && r.bookmarkId.trim()) bookmarkIds.add(r.bookmarkId.trim());
      collectUrls(r.url, urls);
    }
    const urlMutating = CHROME_BOOKMARKS_URL_MUTATING.has(method);
    if (bookmarkIds.size > 0 || (urlMutating && urls.size > 0)) {
      markAgentBookmarkMutation(
        Array.from(bookmarkIds),
        urlMutating && urls.size > 0 ? { urls: Array.from(urls) } : undefined,
      );
    }
    return;
  }

  if (ns === 'downloads') {
    if (!CHROME_DOWNLOADS_MUTATING.has(method)) return;
    const downloadIds = new Set<number>();
    const urls = new Set<string>();
    if (typeof firstArg === 'number') {
      collectNumber(firstArg, downloadIds);
    } else if (firstArg && typeof firstArg === 'object') {
      const obj = firstArg as Record<string, unknown>;
      collectNumber(obj.downloadId, downloadIds);
      collectNumber(obj.id, downloadIds);
      collectUrls(obj.url, urls);
    }
    if (typeof result === 'number') {
      collectNumber(result, downloadIds);
    } else if (Array.isArray(result)) {
      collectNumbersFromArray(result, downloadIds);
    } else if (result && typeof result === 'object') {
      const r = result as Record<string, unknown>;
      collectNumber(r.downloadId, downloadIds);
      collectNumber(r.id, downloadIds);
      collectUrls(r.url, urls);
    }
    if (downloadIds.size > 0 || urls.size > 0) {
      markAgentDownloadMutation(
        Array.from(downloadIds),
        urls.size > 0 ? { urls: Array.from(urls) } : undefined,
      );
    }
    return;
  }

  if (ns === 'windows') {
    if (!CHROME_WINDOWS_MUTATING.has(method)) return;
    const windowIds = new Set<number>();
    const tabIds = new Set<number>();
    const urls = new Set<string>();
    if (typeof firstArg === 'number') {
      collectNumber(firstArg, windowIds);
    } else if (firstArg && typeof firstArg === 'object') {
      const obj = firstArg as Record<string, unknown>;
      collectNumber(obj.windowId, windowIds);
      collectNumber(obj.id, windowIds);
      if (method === 'create') {
        collectUrls(obj.url, urls);
        collectUrls(obj.urls, urls);
      }
    }
    if (typeof result === 'number') {
      collectNumber(result, windowIds);
    } else if (result && typeof result === 'object') {
      const r = result as Record<string, unknown>;
      collectNumber(r.id, windowIds);
      collectNumber(r.windowId, windowIds);
      collectNumbersFromArray(r.tabs, tabIds);
    }
    if (windowIds.size > 0) {
      markAgentWindowMutation(Array.from(windowIds));
    }
    if (tabIds.size > 0 || (method === 'create' && urls.size > 0)) {
      markAgentTabMutation(
        Array.from(tabIds),
        method === 'create' && urls.size > 0 ? { urls: Array.from(urls) } : undefined,
      );
    }
    return;
  }

  if (ns === 'readingList') {
    if (!CHROME_READING_LIST_MUTATING.has(method)) return;
    const urls = new Set<string>();
    if (firstArg && typeof firstArg === 'object') {
      collectUrls((firstArg as Record<string, unknown>).url, urls);
    }
    if (result && typeof result === 'object') {
      collectUrls((result as Record<string, unknown>).url, urls);
    }
    if (urls.size > 0) {
      markAgentReadingListMutation(Array.from(urls));
    }
    return;
  }

  if (ns === 'cookies') {
    if (!CHROME_COOKIES_MUTATING.has(method)) return;
    const cookieKeys = new Set<string>();
    const extractCookieKeys = (val: unknown) => {
      if (!val || typeof val !== 'object') return;
      const obj = val as Record<string, unknown>;
      const name = typeof obj.name === 'string' ? obj.name.trim() : '';
      if (!name) return;
      const domain =
        normalizeCookieDomain(typeof obj.domain === 'string' ? obj.domain : undefined) ||
        normalizeCookieDomain(typeof obj.url === 'string' ? obj.url : undefined);
      cookieKeys.add(makeCookieGuardKey(domain, name));
    };
    extractCookieKeys(firstArg);
    extractCookieKeys(result);
    if (result && typeof result === 'object' && 'cookie' in result) {
      extractCookieKeys((result as Record<string, unknown>).cookie);
    }
    if (cookieKeys.size > 0) {
      markAgentCookieMutation(Array.from(cookieKeys));
    }
    return;
  }

  if (ns === 'storage.sync') {
    if (!CHROME_SYNC_STORAGE_MUTATING.has(method)) return;
    if (method === 'clear') {
      markAgentSyncStorageMutation('*');
      return;
    }
    if (method === 'set' && firstArg && typeof firstArg === 'object' && !Array.isArray(firstArg)) {
      const keys = Object.keys(firstArg as Record<string, unknown>);
      if (keys.length > 0) {
        markAgentSyncStorageMutation(keys);
      }
      return;
    }
    if (method === 'remove') {
      if (typeof firstArg === 'string' && firstArg.trim()) {
        markAgentSyncStorageMutation(firstArg.trim());
      } else if (Array.isArray(firstArg)) {
        const keys = firstArg.filter((k): k is string => typeof k === 'string' && k.trim().length > 0);
        if (keys.length > 0) {
          markAgentSyncStorageMutation(keys);
        }
      }
    }
    return;
  }

  if (ns === 'management') {
    if (!CHROME_MANAGEMENT_MUTATING.has(method)) return;
    const ids = new Set<string>();
    if (typeof firstArg === 'string' && firstArg.trim()) {
      ids.add(firstArg.trim());
    } else if (firstArg && typeof firstArg === 'object') {
      const id = (firstArg as Record<string, unknown>).id;
      if (typeof id === 'string' && id.trim()) ids.add(id.trim());
    }
    if (result && typeof result === 'object') {
      const id = (result as Record<string, unknown>).id;
      if (typeof id === 'string' && id.trim()) ids.add(id.trim());
    }
    if (ids.size > 0) {
      markAgentManagementMutation(Array.from(ids));
    }
  }
}

/**
 * Inspects mutating tool calls (`tab_*`, `window_*`, `bookmark_*`, `download_*`,
 * `chrome_call`, `chrome.*`, `code_mode:chrome.*`) and extracts IDs, keys, and URLs
 * from `args` and `result` (including arrays of results) to automatically mark
 * agent-originated browser mutations.
 */
export function recordToolMutationFromCall(
  toolName: string,
  args: unknown,
  result?: unknown,
): void {
  const rawStripped = toolName.replace(/^code_mode:/, '').trim();
  if (rawStripped === 'chrome_call') {
    if (args && typeof args === 'object' && !Array.isArray(args)) {
      const obj = args as Record<string, unknown>;
      const api = typeof obj.api === 'string' ? obj.api.trim().replace(/^chrome\./, '') : '';
      if (api) {
        recordChromeApiMutation(api, 'args' in obj ? obj.args : obj, result);
      }
    }
    return;
  }
  if (rawStripped.startsWith('chrome.')) {
    const api = rawStripped.slice('chrome.'.length).trim();
    if (api) {
      recordChromeApiMutation(api, args, result);
    }
    return;
  }

  const name = normalizeToolNameForGuard(toolName);
  if (!name || READ_ONLY_BROWSER_TOOLS.has(name)) return;

  const isTabTool = name.startsWith('tab_');
  const isWindowTool = name.startsWith('window_');
  const isBookmarkTool = name.startsWith('bookmark_');
  const isDownloadTool = name.startsWith('download_');

  if (!isTabTool && !isWindowTool && !isBookmarkTool && !isDownloadTool) {
    return;
  }

  const tabIds = new Set<number>();
  const groupIds = new Set<number>();
  const windowIds = new Set<number>();
  const downloadIds = new Set<number>();
  const bookmarkIds = new Set<string>();
  const urls = new Set<string>();

  const isTabGroupTool = name === 'tab_group';

  const inspectValue = (val: unknown): void => {
    if (val === null || val === undefined) return;

    if (typeof val === 'number') {
      if (isTabTool && !isTabGroupTool) collectNumber(val, tabIds);
      else if (isWindowTool) collectNumber(val, windowIds);
      else if (isDownloadTool) collectNumber(val, downloadIds);
      return;
    }

    if (typeof val === 'string') {
      if (isBookmarkTool && val.trim()) bookmarkIds.add(val.trim());
      return;
    }

    if (Array.isArray(val)) {
      for (const item of val) {
        inspectValue(item);
      }
      return;
    }

    if (typeof val !== 'object') return;
    const obj = val as Record<string, unknown>;

    // Explicit typed keys across all tools
    collectNumber(obj.tabId, tabIds);
    collectNumber(obj.createdTabId, tabIds);
    collectNumber(obj.duplicatedTabId, tabIds);
    collectNumbersFromArray(obj.tabIds, tabIds);
    collectNumbersFromArray(obj.ungroupedTabIds, tabIds);
    collectNumbersFromArray(obj.tabs, tabIds);

    collectNumber(obj.groupId, groupIds);
    collectNumbersFromArray(obj.groupIds, groupIds);

    collectNumber(obj.windowId, windowIds);
    collectNumber(obj.createdWindowId, windowIds);
    collectNumbersFromArray(obj.windowIds, windowIds);

    collectNumber(obj.downloadId, downloadIds);
    collectNumbersFromArray(obj.downloadIds, downloadIds);

    if (typeof obj.bookmarkId === 'string' && obj.bookmarkId.trim()) {
      bookmarkIds.add(obj.bookmarkId.trim());
    }
    if (typeof obj.createdBookmarkId === 'string' && obj.createdBookmarkId.trim()) {
      bookmarkIds.add(obj.createdBookmarkId.trim());
    }

    // Disambiguate generic `id` / `ids` by tool domain
    if (isTabGroupTool) {
      collectNumber(obj.id, groupIds);
      collectNumbersFromArray(obj.ids, tabIds);
      if (Array.isArray(obj.groups)) {
        for (const g of obj.groups) {
          inspectValue(g);
        }
      }
    } else if (isTabTool) {
      collectNumber(obj.id, tabIds);
      collectNumbersFromArray(obj.ids, tabIds);
    } else if (isWindowTool) {
      collectNumber(obj.id, windowIds);
      collectNumbersFromArray(obj.ids, windowIds);
    } else if (isBookmarkTool) {
      if (typeof obj.id === 'string' && obj.id.trim()) {
        bookmarkIds.add(obj.id.trim());
      } else if (typeof obj.id === 'number' && Number.isFinite(obj.id)) {
        bookmarkIds.add(String(obj.id));
      }
      if (Array.isArray(obj.ids)) {
        for (const item of obj.ids) {
          if (typeof item === 'string' && item.trim()) bookmarkIds.add(item.trim());
        }
      }
    } else if (isDownloadTool) {
      collectNumber(obj.id, downloadIds);
      collectNumbersFromArray(obj.ids, downloadIds);
    }

    collectUrls(obj.url, urls);
    collectUrls(obj.urls, urls);
  };

  inspectValue(args);
  inspectValue(result);

  const urlList = Array.from(urls);

  if (tabIds.size > 0 || (URL_MUTATING_TAB_TOOLS.has(name) && urlList.length > 0)) {
    markAgentTabMutation(
      Array.from(tabIds),
      URL_MUTATING_TAB_TOOLS.has(name) && urlList.length > 0 ? { urls: urlList } : undefined,
    );
  }

  if (groupIds.size > 0) {
    markAgentGroupMutation(Array.from(groupIds));
  }

  if (windowIds.size > 0) {
    markAgentWindowMutation(Array.from(windowIds));
  }

  if (isBookmarkTool && (bookmarkIds.size > 0 || (name === 'bookmark_add' && urlList.length > 0))) {
    markAgentBookmarkMutation(
      Array.from(bookmarkIds),
      name === 'bookmark_add' && urlList.length > 0 ? { urls: urlList } : undefined,
    );
  }

  if (isDownloadTool && (downloadIds.size > 0 || urlList.length > 0)) {
    markAgentDownloadMutation(
      Array.from(downloadIds),
      urlList.length > 0 ? { urls: urlList } : undefined,
    );
  }
}

function extractPayloadUrl(p: Record<string, unknown>): string {
  if (typeof p.url === 'string') {
    return normalizeUrlForGuard(p.url);
  }
  if (p.url && typeof p.url === 'object') {
    const curr = (p.url as Record<string, unknown>).current;
    if (typeof curr === 'string') {
      return normalizeUrlForGuard(curr);
    }
  }
  return '';
}

/**
 * Determines whether a Chrome event payload originated from a recent agent tool mutation.
 */
export function isSelfOriginatedEvent(source: string, payload: unknown): boolean {
  if (!payload || typeof payload !== 'object') return false;
  const p = payload as Record<string, unknown>;

  switch (source) {
    case 'tabs.onCreated':
    case 'tabs.onUpdated':
    case 'webNavigation.onCompleted': {
      const tabId = typeof p.tabId === 'number' ? p.tabId : typeof p.id === 'number' ? p.id : undefined;
      if (tabId !== undefined && hasActiveEntry(mutatedTabs, tabId)) {
        return true;
      }
      const normUrl = extractPayloadUrl(p);
      if (normUrl && hasActiveEntry(mutatedTabUrls, normUrl)) {
        return true;
      }
      return false;
    }

    case 'tabs.onRemoved':
    case 'tabs.onActivated':
    case 'tabs.onMoved':
    case 'tabs.onAttached':
    case 'tabs.onDetached': {
      const tabId = typeof p.tabId === 'number' ? p.tabId : typeof p.id === 'number' ? p.id : undefined;
      return tabId !== undefined && hasActiveEntry(mutatedTabs, tabId);
    }

    case 'tabGroups.onCreated':
    case 'tabGroups.onUpdated':
    case 'tabGroups.onRemoved': {
      const groupId =
        typeof p.groupId === 'number' ? p.groupId : typeof p.id === 'number' ? p.id : undefined;
      return groupId !== undefined && hasActiveEntry(mutatedGroups, groupId);
    }

    case 'bookmarks.onCreated':
    case 'bookmarks.onChanged':
    case 'bookmarks.onRemoved':
    case 'bookmarks.onMoved': {
      const id =
        typeof p.id === 'string'
          ? p.id.trim()
          : typeof p.id === 'number'
            ? String(p.id)
            : '';
      if (id && hasActiveEntry(mutatedBookmarks, id)) {
        return true;
      }
      const normUrl = extractPayloadUrl(p);
      if (normUrl && hasActiveEntry(mutatedBookmarkUrls, normUrl)) {
        return true;
      }
      return false;
    }

    case 'downloads.onCreated':
    case 'downloads.onChanged':
    case 'downloads.onErased': {
      const downloadId =
        typeof p.downloadId === 'number'
          ? p.downloadId
          : typeof p.id === 'number'
            ? p.id
            : undefined;
      if (downloadId !== undefined && hasActiveEntry(mutatedDownloads, downloadId)) {
        return true;
      }
      const normUrl = extractPayloadUrl(p);
      if (normUrl && hasActiveEntry(mutatedDownloadUrls, normUrl)) {
        return true;
      }
      return false;
    }

    case 'windows.onCreated':
    case 'windows.onRemoved':
    case 'windows.onFocusChanged':
    case 'windows.onBoundsChanged': {
      const windowId =
        typeof p.windowId === 'number'
          ? p.windowId
          : typeof p.id === 'number'
            ? p.id
            : undefined;
      return windowId !== undefined && hasActiveEntry(mutatedWindows, windowId);
    }

    case 'readingList.onEntryAdded':
    case 'readingList.onEntryUpdated':
    case 'readingList.onEntryRemoved': {
      const normUrl = extractPayloadUrl(p);
      return Boolean(normUrl && hasActiveEntry(mutatedReadingListUrls, normUrl));
    }

    case 'cookies.onChanged': {
      const cookieObj =
        p.cookie && typeof p.cookie === 'object' ? (p.cookie as Record<string, unknown>) : p;
      const name = typeof cookieObj.name === 'string' ? cookieObj.name.trim() : '';
      if (!name) return false;
      const domain = normalizeCookieDomain(
        typeof cookieObj.domain === 'string' ? cookieObj.domain : undefined,
      );
      if (hasActiveEntry(mutatedCookies, makeCookieGuardKey(domain, name))) {
        return true;
      }
      const now = Date.now();
      pruneExpired(mutatedCookies, now);
      for (const [key, expiresAt] of mutatedCookies) {
        if (expiresAt <= now) continue;
        const sep = key.indexOf('::');
        if (sep < 0) continue;
        const recDomain = key.slice(0, sep);
        const recName = key.slice(sep + 2);
        if (recName !== name) continue;
        if (
          !recDomain ||
          !domain ||
          recDomain === domain ||
          recDomain.endsWith(`.${domain}`) ||
          domain.endsWith(`.${recDomain}`)
        ) {
          return true;
        }
      }
      return false;
    }

    case 'storage.sync.onChanged': {
      const now = Date.now();
      if (mutatedSyncStorageClearUntil > now) {
        return true;
      }
      const changedKeys: string[] = Array.isArray(p.keys)
        ? p.keys.filter((k): k is string => typeof k === 'string' && k.trim().length > 0)
        : p.changes && typeof p.changes === 'object'
          ? Object.keys(p.changes as Record<string, unknown>)
          : [];
      if (changedKeys.length === 0) return false;
      return changedKeys.every((k) => hasActiveEntry(mutatedSyncStorageKeys, k));
    }

    case 'management.onEnabled':
    case 'management.onDisabled':
    case 'management.onInstalled':
    case 'management.onUninstalled': {
      const id = typeof p.id === 'string' ? p.id.trim() : '';
      return Boolean(id && hasActiveEntry(mutatedExtensions, id));
    }

    case 'history.onVisited': {
      const normUrl = extractPayloadUrl(p);
      return Boolean(normUrl && hasActiveEntry(mutatedTabUrls, normUrl));
    }

    default:
      return false;
  }
}

/**
 * Recognizes Chrome runtime errors indicating that a target tab, group, window,
 * or bookmark was already closed/removed prior to or during tool execution.
 */
export function isMissingResourceError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /no tab with id|no group with id|no tab group with id|no window with id|can't find bookmark|cannot find bookmark|can't find parent bookmark|not found/i.test(
    msg,
  );
}
