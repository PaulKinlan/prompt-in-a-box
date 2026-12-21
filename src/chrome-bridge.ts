/**
 * Universal Chrome Extension MV3 API Bridge
 *
 * Provides a permission-gated, policy-enforced, security-hardened bridge to
 * Chrome Extension MV3 APIs for both direct tool invocation (`chrome_call`,
 * `chrome_discover`) and live `chrome.*` proxy calls inside sandboxed
 * `code_mode` scripts.
 *
 * Security invariants enforced on every call:
 * 1. Reserved storage key isolation (`__pib_*` and sensitive config/key entries)
 * 2. URL & download filename validation (`assertSafeHttpUrl`, `assertSafeDownloadUrl`, `assertSafeDownloadFilename`)
 * 3. Static config policy (`permissions.blocked` / `permissions.allowed`) + `chrome.permissions.contains`
 * 4. Per-namespace method allowlists & denylists (e.g. `runtime.reload`, `management.uninstallSelf`, `storage.local.clear`)
 * 5. Untrusted output sanitization & response size capping (~120KB)
 * 6. Dry-run simulation support for mutating methods
 */

import { getStaticConfig } from './config';
import { ensureOffscreen, sendToOffscreen, type OffscreenMessage } from './offscreen-client';
import { sanitizeUntrustedText } from './security/untrusted';
import { isReservedKey } from './storage/state-keys';
import { recordChromeBridgeUndo } from './action-history';
import {
  assertSafeDownloadFilename,
  assertSafeDownloadUrl,
  assertSafeHttpUrl,
} from './tools/url-safety';

export type ChromeApiRiskTier = 'standard' | 'elevated' | 'privileged';

export interface ChromeNamespaceSpec {
  permission: string | null;
  tier: ChromeApiRiskTier;
  description: string;
  methods: string[];
  allowMethods?: string[];
  denyMethods?: string[];
  virtual?: boolean;
}

export interface ChromeDiscoverNamespaceInfo {
  namespace: string;
  permission: string | null;
  tier: ChromeApiRiskTier;
  description: string;
  granted: boolean;
  available: boolean;
  blockedByPolicy: boolean;
  virtual?: boolean;
  methods: string[];
  runtimeMethods: string[];
  allowMethods?: string[];
  denyMethods?: string[];
}

export interface ChromeDiscoverResult {
  ok: true;
  dryRun: boolean;
  namespaces: ChromeDiscoverNamespaceInfo[];
  grantedCount: number;
  totalCount: number;
}

export interface ChromeCallOptions {
  dryRun?: boolean;
  runId?: string;
}

export interface ChromeCallResult {
  ok: boolean;
  api: string;
  result?: unknown;
  error?: string;
  dryRun?: boolean;
  args?: unknown[];
  missingPermission?: string;
  tier?: ChromeApiRiskTier;
}

export const CHROME_API_NAMESPACES: Record<string, ChromeNamespaceSpec> = {
  // ─── Always-available (permission: null, standard) ────────────────────
  action: {
    permission: null,
    tier: 'standard',
    description: 'Control the extension toolbar icon, badge text/color, title, and popup.',
    methods: [
      'setBadgeText',
      'getBadgeText',
      'setBadgeBackgroundColor',
      'getBadgeBackgroundColor',
      'setBadgeTextColor',
      'getBadgeTextColor',
      'setTitle',
      'getTitle',
      'setPopup',
      'getPopup',
      'setIcon',
      'enable',
      'disable',
      'isEnabled',
      'openPopup',
      'getUserSettings',
    ],
  },
  runtime: {
    permission: null,
    tier: 'standard',
    description: 'Read extension manifest, platform info, extension URLs, and open options.',
    methods: ['getPlatformInfo', 'getManifest', 'getURL', 'openOptionsPage'],
    allowMethods: ['getPlatformInfo', 'getManifest', 'getURL', 'openOptionsPage'],
    denyMethods: ['reload', 'restart', 'restartAfterDelay', 'sendNativeMessage', 'connectNative'],
  },
  i18n: {
    permission: null,
    tier: 'standard',
    description: 'Internationalization helpers and language detection.',
    methods: ['getAcceptLanguages', 'getMessage', 'getUILanguage', 'detectLanguage'],
  },
  windows: {
    permission: null,
    tier: 'standard',
    description: 'Inspect, create, resize, focus, and remove browser windows.',
    methods: ['get', 'getCurrent', 'getLastFocused', 'getAll', 'create', 'update', 'remove'],
  },
  commands: {
    permission: null,
    tier: 'standard',
    description: 'Inspect registered keyboard shortcut commands.',
    methods: ['getAll'],
  },
  omnibox: {
    permission: null,
    tier: 'standard',
    description: 'Configure default omnibox suggestion text.',
    methods: ['setDefaultSuggestion'],
  },
  permissions: {
    permission: null,
    tier: 'standard',
    description: 'Inspect granted Chrome extension permissions (read-only).',
    methods: ['contains', 'getAll'],
    allowMethods: ['contains', 'getAll'],
    denyMethods: ['request', 'remove'],
  },
  sidePanel: {
    permission: null,
    tier: 'standard',
    description: 'Configure and open the extension side panel.',
    methods: ['getOptions', 'setOptions', 'getPanelBehavior', 'setPanelBehavior', 'open'],
  },
  'storage.local': {
    permission: null,
    tier: 'standard',
    description: 'Persistent extension-local storage (reserved internal/config keys isolated).',
    methods: ['get', 'set', 'remove', 'getBytesInUse', 'getKeys'],
    denyMethods: ['setAccessLevel', 'clear'],
  },
  'storage.sync': {
    permission: null,
    tier: 'standard',
    description: 'Cross-device synced extension storage (reserved keys isolated).',
    methods: ['get', 'set', 'remove', 'clear', 'getBytesInUse', 'getKeys'],
    denyMethods: ['setAccessLevel'],
  },
  'storage.session': {
    permission: null,
    tier: 'standard',
    description: 'In-memory per-browser-session extension storage (reserved keys isolated).',
    methods: ['get', 'set', 'remove', 'getBytesInUse', 'getKeys'],
    denyMethods: ['setAccessLevel', 'clear'],
  },
  ai: {
    permission: null,
    tier: 'standard',
    description: 'Chrome Built-in AI APIs (LanguageModel, Summarizer, Translator, LanguageDetector, Writer, Rewriter).',
    methods: ['languageModel', 'summarizer', 'translator', 'languageDetector', 'writer', 'rewriter'],
    virtual: true,
  },

  // ─── Standard permission-gated ────────────────────────────────────────
  tabs: {
    permission: 'tabs',
    tier: 'standard',
    description: 'Query, create, update, move, discard, reload, mute, pin, and close browser tabs.',
    methods: [
      'query',
      'get',
      'create',
      'update',
      'remove',
      'move',
      'reload',
      'duplicate',
      'discard',
      'group',
      'ungroup',
      'highlight',
      'captureVisibleTab',
      'detectLanguage',
      'getZoom',
      'setZoom',
      'getZoomSettings',
      'setZoomSettings',
      'goForward',
      'goBack',
      'sendMessage',
    ],
  },
  tabGroups: {
    permission: 'tabGroups',
    tier: 'standard',
    description: 'Query, update, color, collapse, and move Chrome tab groups.',
    methods: ['get', 'query', 'update', 'move'],
  },
  bookmarks: {
    permission: 'bookmarks',
    tier: 'standard',
    description: 'Search, list, create, update, move, and remove browser bookmarks.',
    methods: [
      'get',
      'getChildren',
      'getRecent',
      'getTree',
      'getSubTree',
      'search',
      'create',
      'move',
      'update',
      'remove',
      'removeTree',
    ],
  },
  history: {
    permission: 'history',
    tier: 'standard',
    description: 'Search, inspect visits, add, or delete browsing history entries.',
    methods: ['search', 'getVisits', 'addUrl', 'deleteUrl', 'deleteRange', 'deleteAll'],
  },
  sessions: {
    permission: 'sessions',
    tier: 'standard',
    description: 'List recently closed tabs/windows, synced devices, and restore sessions.',
    methods: ['getRecentlyClosed', 'getDevices', 'restore'],
  },
  topSites: {
    permission: 'topSites',
    tier: 'standard',
    description: 'Retrieve the user’s most visited top sites.',
    methods: ['get'],
  },
  readingList: {
    permission: 'readingList',
    tier: 'standard',
    description: 'Query, add, update, and remove Chrome Reading List entries.',
    methods: ['query', 'addEntry', 'updateEntry', 'removeEntry'],
  },
  contextMenus: {
    permission: 'contextMenus',
    tier: 'standard',
    description: 'Create, update, and remove Chrome right-click context menu items.',
    methods: ['create', 'update', 'remove', 'removeAll'],
  },
  idle: {
    permission: 'idle',
    tier: 'standard',
    description: 'Detect user active/idle/locked machine state.',
    methods: ['queryState', 'setDetectionInterval', 'getAutoLockDelay'],
  },
  notifications: {
    permission: 'notifications',
    tier: 'standard',
    description: 'Create, update, clear, and list Chrome rich notifications.',
    methods: ['create', 'update', 'clear', 'getAll', 'getPermissionLevel'],
  },
  alarms: {
    permission: 'alarms',
    tier: 'standard',
    description: 'Schedule, inspect, and clear MV3 background alarms.',
    methods: ['create', 'get', 'getAll', 'clear', 'clearAll'],
  },
  downloads: {
    permission: 'downloads',
    tier: 'standard',
    description: 'Initiate validated downloads, search download history, pause/resume/cancel.',
    methods: [
      'download',
      'search',
      'pause',
      'resume',
      'cancel',
      'getFileIcon',
      'open',
      'show',
      'showDefaultFolder',
      'erase',
      'removeFile',
      'setUiOptions',
    ],
  },
  tts: {
    permission: 'tts',
    tier: 'standard',
    description: 'Text-to-speech playback and voice enumeration.',
    methods: ['speak', 'stop', 'pause', 'resume', 'isSpeaking', 'getVoices'],
  },
  power: {
    permission: 'power',
    tier: 'standard',
    description: 'Request or release display/system keep-awake locks.',
    methods: ['requestKeepAwake', 'releaseKeepAwake', 'reportActivity'],
  },
  search: {
    permission: 'search',
    tier: 'standard',
    description: 'Run a query using the user’s default search engine.',
    methods: ['query'],
  },
  fontSettings: {
    permission: 'fontSettings',
    tier: 'standard',
    description: 'Read and configure Chrome font families and sizes.',
    methods: [
      'getFont',
      'setFont',
      'clearFont',
      'getFontList',
      'getDefaultFontSize',
      'setDefaultFontSize',
      'clearDefaultFontSize',
      'getDefaultFixedFontSize',
      'setDefaultFixedFontSize',
      'clearDefaultFixedFontSize',
      'getMinimumFontSize',
      'setMinimumFontSize',
      'clearMinimumFontSize',
    ],
  },
  declarativeContent: {
    permission: 'declarativeContent',
    tier: 'standard',
    description: 'Declaratively show/style extension actions based on page conditions.',
    methods: ['onPageChanged.getRules', 'onPageChanged.addRules', 'onPageChanged.removeRules'],
  },
  'system.cpu': {
    permission: 'system.cpu',
    tier: 'standard',
    description: 'Query CPU architecture, processors, and load metadata.',
    methods: ['getInfo'],
  },
  'system.memory': {
    permission: 'system.memory',
    tier: 'standard',
    description: 'Query system physical memory capacity and available RAM.',
    methods: ['getInfo'],
  },
  'system.storage': {
    permission: 'system.storage',
    tier: 'standard',
    description: 'Query attached storage devices and capacities.',
    methods: ['getInfo', 'ejectDevice', 'getAvailableCapacity'],
  },
  'system.display': {
    permission: 'system.display',
    tier: 'standard',
    description: 'Query connected display geometry, DPI, and layout.',
    methods: ['getInfo', 'getDisplayLayout'],
  },
  accessibilityFeatures: {
    permission: 'accessibilityFeatures',
    tier: 'standard',
    description: 'Read or manage Chrome accessibility feature settings.',
    methods: [
      'spokenFeedback.get',
      'largeCursor.get',
      'stickyKeys.get',
      'highContrast.get',
      'screenMagnifier.get',
      'autoclick.get',
      'virtualKeyboard.get',
      'caretHighlight.get',
      'cursorHighlight.get',
      'focusHighlight.get',
      'selectToSpeak.get',
      'switchAccess.get',
      'animationPolicy.get',
    ],
  },
  clipboardWrite: {
    permission: 'clipboardWrite',
    tier: 'standard',
    description: 'Write text to the system clipboard via the offscreen document.',
    methods: ['writeText'],
    virtual: true,
  },

  // ─── Elevated permission-gated ────────────────────────────────────────
  scripting: {
    permission: 'scripting',
    tier: 'elevated',
    description: 'Inject CSS/scripts and manage dynamic content script registrations.',
    methods: [
      'executeScript',
      'insertCSS',
      'removeCSS',
      'registerContentScripts',
      'getRegisteredContentScripts',
      'updateContentScripts',
      'unregisterContentScripts',
    ],
  },
  declarativeNetRequest: {
    permission: 'declarativeNetRequest',
    tier: 'elevated',
    description: 'Manage declarative network request blocking, redirect, and header rules.',
    methods: [
      'updateDynamicRules',
      'getDynamicRules',
      'updateSessionRules',
      'getSessionRules',
      'updateEnabledRulesets',
      'getEnabledRulesets',
      'getAvailableStaticRuleCount',
      'getMatchedRules',
      'isRegexSupported',
      'setExtensionActionOptions',
      'testMatchOutcome',
    ],
  },
  webNavigation: {
    permission: 'webNavigation',
    tier: 'elevated',
    description: 'Inspect frames and navigation hierarchy in browser tabs.',
    methods: ['getFrame', 'getAllFrames'],
  },
  webRequest: {
    permission: 'webRequest',
    tier: 'elevated',
    description: 'Flush cached web request handler behavior.',
    methods: ['handlerBehaviorChanged'],
  },
  contentSettings: {
    permission: 'contentSettings',
    tier: 'elevated',
    description: 'Inspect or configure per-site content settings (cookies, JS, popups, etc.).',
    methods: [
      'cookies.get',
      'cookies.set',
      'cookies.clear',
      'images.get',
      'images.set',
      'javascript.get',
      'javascript.set',
      'location.get',
      'popups.get',
      'popups.set',
      'notifications.get',
      'microphone.get',
      'camera.get',
      'automaticDownloads.get',
    ],
  },
  cookies: {
    permission: 'cookies',
    tier: 'elevated',
    description: 'Inspect, set, and remove browser cookies across cookie stores.',
    methods: ['get', 'getAll', 'set', 'remove', 'getAllCookieStores'],
  },
  pageCapture: {
    permission: 'pageCapture',
    tier: 'elevated',
    description: 'Capture a tab as an MHTML archive.',
    methods: ['saveAsMHTML'],
  },
  identity: {
    permission: 'identity',
    tier: 'elevated',
    description: 'OAuth2 identity tokens and Chrome profile user info.',
    methods: [
      'getAuthToken',
      'removeCachedAuthToken',
      'clearAllCachedAuthTokens',
      'getProfileUserInfo',
      'getRedirectURL',
      'launchWebAuthFlow',
    ],
  },
  userScripts: {
    permission: 'userScripts',
    tier: 'elevated',
    description: 'Register, update, configure, and unregister MV3 user scripts.',
    methods: [
      'register',
      'getScripts',
      'update',
      'unregister',
      'configureWorld',
      'getWorldConfigurations',
      'resetWorldConfiguration',
    ],
  },
  clipboardRead: {
    permission: 'clipboardRead',
    tier: 'elevated',
    description: 'Read text from the system clipboard via the offscreen document.',
    methods: ['readText'],
    virtual: true,
  },
  offscreen: {
    permission: 'offscreen',
    tier: 'elevated',
    description: 'Offscreen DOM/Audio helpers (playTone, parseHtml, hasDocument).',
    methods: ['playTone', 'parseHtml', 'hasDocument'],
    virtual: true,
  },

  // ─── Privileged permission-gated ──────────────────────────────────────
  debugger: {
    permission: 'debugger',
    tier: 'privileged',
    description: 'Attach Chrome DevTools Protocol debugger and send CDP commands.',
    methods: ['attach', 'detach', 'sendCommand', 'getTargets'],
  },
  proxy: {
    permission: 'proxy',
    tier: 'privileged',
    description: 'Read or configure Chrome proxy settings.',
    methods: ['settings.get', 'settings.set', 'settings.clear'],
  },
  privacy: {
    permission: 'privacy',
    tier: 'privileged',
    description: 'Inspect or configure Chrome privacy network, services, and website controls.',
    methods: [
      'network.networkPredictionEnabled.get',
      'network.webRTCIPHandlingPolicy.get',
      'services.autofillEnabled.get',
      'services.passwordSavingEnabled.get',
      'services.safeBrowsingEnabled.get',
      'websites.doNotTrackEnabled.get',
      'websites.hyperlinkAuditingEnabled.get',
      'websites.referrersEnabled.get',
      'websites.thirdPartyCookiesAllowed.get',
    ],
  },
  browsingData: {
    permission: 'browsingData',
    tier: 'privileged',
    description: 'Inspect settings and selectively clear browser caches, cookies, or history.',
    methods: [
      'settings',
      'remove',
      'removeAppcache',
      'removeCache',
      'removeCacheStorage',
      'removeCookies',
      'removeDownloads',
      'removeFileSystems',
      'removeFormData',
      'removeHistory',
      'removeIndexedDB',
      'removeLocalStorage',
      'removePasswords',
      'removeServiceWorkers',
      'removeWebSQL',
    ],
  },
  management: {
    permission: 'management',
    tier: 'privileged',
    description: 'Inspect installed extensions and toggle enabled state (uninstall blocked).',
    methods: [
      'getAll',
      'get',
      'getSelf',
      'getPermissionWarningsById',
      'getPermissionWarningsByManifest',
      'setEnabled',
      'launchApp',
      'createAppShortcut',
    ],
    denyMethods: ['uninstall', 'uninstallSelf'],
  },
  tabCapture: {
    permission: 'tabCapture',
    tier: 'privileged',
    description: 'Inspect captured tabs and obtain media stream IDs for tab capture.',
    methods: ['getCapturedTabs', 'getMediaStreamId'],
  },
  desktopCapture: {
    permission: 'desktopCapture',
    tier: 'privileged',
    description: 'Prompt user to choose a screen, window, or tab media source.',
    methods: ['chooseDesktopMedia', 'cancelChooseDesktopMedia'],
  },
  nativeMessaging: {
    permission: 'nativeMessaging',
    tier: 'privileged',
    description: 'Send one-shot messages to a registered native messaging host.',
    methods: ['sendNativeMessage'],
    allowMethods: ['sendNativeMessage'],
  },
};

// ─── Dry-Run State ────────────────────────────────────────────────────────

let chromeBridgeDryRun = false;

export function setChromeBridgeDryRun(enabled: boolean): void {
  chromeBridgeDryRun = Boolean(enabled);
}

export function getChromeBridgeDryRun(): boolean {
  return chromeBridgeDryRun;
}

export const MUTATING_CURATED_TOOLS: ReadonlySet<string> = new Set<string>([
  'tab_close',
  'tab_open',
  'tab_focus',
  'tab_navigate',
  'tab_duplicate',
  'tab_move',
  'tab_mute',
  'tab_pin',
  'tab_group',
  'tab_ungroup',
  'window_create',
  'window_close',
  'window_focus',
  'window_resize',
  'click_element',
  'type_text',
  'select_option',
  'scroll_page',
  'bookmark_add',
  'bookmark_remove',
  'reading_list_add',
  'context_menu_create',
  'context_menu_update',
  'context_menu_remove',
  'download_file',
  'cookies_set',
  'cookies_remove',
  'browsing_data_remove',
  'storage_set',
  'opfs_write',
  'alarm_set',
  'alarm_clear',
  'notification_show',
  'clipboard_write',
  'tts_speak',
  'tts_stop',
  'power_keep_awake',
  'action_toast',
  'action_undo',
  'ui_update',
  'artifact_create',
  'sessions_restore',
  'browser_search',
  'page_capture_mhtml',
  'permission_request',
]);

export function isDryRunSimulatedTool(toolName: string, args: unknown): boolean {
  if (MUTATING_CURATED_TOOLS.has(toolName)) return true;
  if (toolName === 'code_scripts') {
    const action = (args as Record<string, unknown> | null)?.action;
    return action !== 'list' && action !== 'get';
  }
  return false;
}

// ─── Reserved Storage Key Protection ──────────────────────────────────────

const BRIDGE_RESERVED_STORAGE_KEYS = new Set<string>([
  'keys',
  'provider',
  'model',
  'apiKey',
  'apiKeys',
  'config',
  'alarmMinutes',
  'onboarded',
  'disabledProviderTools',
  'studioProjects',
  'activeStudioProjectId',
  'studioLiveOverride',
  'agentSettingsValues',
  'activeUndoToast',
  'lastSortSnapshot',
  'activePermissionRequest',
]);

export function isReservedStorageKey(rawKey: string): boolean {
  if (typeof rawKey !== 'string') return false;
  const trimmed = rawKey.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('__pib_')) return true;
  if (BRIDGE_RESERVED_STORAGE_KEYS.has(trimmed)) return true;
  return isReservedKey(trimmed);
}

function findReservedKeyInStorageArg(arg: unknown): string | null {
  if (typeof arg === 'string') {
    return isReservedStorageKey(arg) ? arg : null;
  }
  if (Array.isArray(arg)) {
    for (const item of arg) {
      if (typeof item === 'string' && isReservedStorageKey(item)) {
        return item;
      }
    }
    return null;
  }
  if (arg && typeof arg === 'object') {
    for (const key of Object.keys(arg as Record<string, unknown>)) {
      if (isReservedStorageKey(key)) {
        return key;
      }
    }
  }
  return null;
}

function stripReservedKeysFromObject(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (!isReservedStorageKey(key)) {
      out[key] = val;
    }
  }
  return out;
}

function enforceStorageGuards(namespace: string, method: string, args: unknown[]): string | null {
  if (namespace !== 'storage.local' && namespace !== 'storage.sync' && namespace !== 'storage.session') {
    return null;
  }

  if (method === 'setAccessLevel') {
    return `chrome.${namespace}.setAccessLevel() is blocked to preserve extension storage isolation.`;
  }

  if (method === 'clear' && (namespace === 'storage.local' || namespace === 'storage.session')) {
    return `chrome.${namespace}.clear() is blocked to protect internal extension configuration and keys.`;
  }

  if (method === 'get' || method === 'getBytesInUse') {
    const first = args[0];
    if (first === undefined || first === null) {
      return null; // Allowed; reserved keys will be stripped from the returned object
    }
    const reserved = findReservedKeyInStorageArg(first);
    if (reserved) {
      return `Access to reserved storage key "${reserved}" via ${namespace}.${method} is blocked.`;
    }
    return null;
  }

  if (method === 'set') {
    const items = args[0];
    if (!items || typeof items !== 'object' || Array.isArray(items)) {
      return `${namespace}.set requires a plain object of key-value pairs.`;
    }
    const reserved = findReservedKeyInStorageArg(items);
    if (reserved) {
      return `Writing reserved storage key "${reserved}" via ${namespace}.set is blocked.`;
    }
    return null;
  }

  if (method === 'remove') {
    const keys = args[0];
    const reserved = findReservedKeyInStorageArg(keys);
    if (reserved) {
      return `Removing reserved storage key "${reserved}" via ${namespace}.remove is blocked.`;
    }
    return null;
  }

  return null;
}

// ─── URL & Download Safety Validation ─────────────────────────────────────

function validateUrlField(value: unknown, fieldName: string): void {
  if (value === undefined) return;
  if (typeof value === 'string') {
    assertSafeHttpUrl(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item !== 'string') {
        throw new Error(`Expected string URL in "${fieldName}" array.`);
      }
      assertSafeHttpUrl(item);
    }
    return;
  }
  throw new Error(`Invalid "${fieldName}" value: expected string or string[].`);
}

function enforceUrlSafety(namespace: string, method: string, args: unknown[]): string | null {
  const full = `${namespace}.${method}`;
  try {
    switch (full) {
      case 'tabs.create':
      case 'bookmarks.create':
      case 'readingList.addEntry':
      case 'readingList.updateEntry':
      case 'readingList.removeEntry':
      case 'identity.launchWebAuthFlow':
      case 'history.addUrl': {
        const opts = args[0];
        if (opts && typeof opts === 'object' && !Array.isArray(opts)) {
          const rec = opts as Record<string, unknown>;
          validateUrlField(rec.url, 'url');
          validateUrlField(rec.urls, 'urls');
        }
        return null;
      }

      case 'notifications.create':
      case 'notifications.update': {
        const opts =
          args[0] && typeof args[0] === 'object' && !Array.isArray(args[0])
            ? (args[0] as Record<string, unknown>)
            : args[1] && typeof args[1] === 'object' && !Array.isArray(args[1])
              ? (args[1] as Record<string, unknown>)
              : null;
        if (opts) {
          for (const key of ['iconUrl', 'imageUrl'] as const) {
            const val = opts[key];
            if (typeof val === 'string' && val.length > 0) {
              if (/^[a-z][a-z0-9+.-]*:/i.test(val)) {
                if (!val.startsWith('data:image/') && !val.startsWith('chrome-extension:')) {
                  assertSafeHttpUrl(val);
                }
              }
            }
          }
        }
        return null;
      }

      case 'declarativeNetRequest.updateDynamicRules':
      case 'declarativeNetRequest.updateSessionRules': {
        const opts = args[0];
        if (opts && typeof opts === 'object' && !Array.isArray(opts)) {
          const addRules = (opts as Record<string, unknown>).addRules;
          if (Array.isArray(addRules)) {
            for (const rule of addRules) {
              if (rule && typeof rule === 'object' && !Array.isArray(rule)) {
                const action = (rule as Record<string, unknown>).action;
                if (action && typeof action === 'object' && !Array.isArray(action)) {
                  const redirect = (action as Record<string, unknown>).redirect;
                  if (redirect && typeof redirect === 'object' && !Array.isArray(redirect)) {
                    const redirectUrl = (redirect as Record<string, unknown>).url;
                    if (typeof redirectUrl === 'string') {
                      assertSafeHttpUrl(redirectUrl);
                    }
                  }
                }
              }
            }
          }
        }
        return null;
      }

      case 'tabs.update': {
        // Signature: tabs.update(tabId?, updateProperties)
        for (const candidate of [args[0], args[1]]) {
          if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
            const rec = candidate as Record<string, unknown>;
            validateUrlField(rec.url, 'url');
            validateUrlField(rec.urls, 'urls');
          }
        }
        return null;
      }

      case 'windows.create': {
        const opts = args[0];
        if (opts && typeof opts === 'object' && !Array.isArray(opts)) {
          const rec = opts as Record<string, unknown>;
          validateUrlField(rec.url, 'url');
          validateUrlField(rec.urls, 'urls');
        }
        return null;
      }

      case 'bookmarks.update': {
        // Signature: bookmarks.update(id, changes)
        for (const candidate of [args[0], args[1]]) {
          if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
            const rec = candidate as Record<string, unknown>;
            validateUrlField(rec.url, 'url');
          }
        }
        return null;
      }

      case 'downloads.download': {
        const opts = args[0];
        if (!opts || typeof opts !== 'object' || Array.isArray(opts)) {
          return 'downloads.download requires an options object with a valid http(s) url.';
        }
        const rec = opts as Record<string, unknown>;
        if (typeof rec.url !== 'string') {
          return 'downloads.download requires a string "url".';
        }
        assertSafeDownloadUrl(rec.url);
        if (rec.filename !== undefined) {
          if (typeof rec.filename !== 'string') {
            return 'downloads.download "filename" must be a string.';
          }
          assertSafeDownloadFilename(rec.filename);
        }
        return null;
      }

      default:
        return null;
    }
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

// ─── Read-Only vs Mutating Method Detection ───────────────────────────────

const READ_ONLY_EXACT_METHODS = new Set<string>([
  'get',
  'query',
  'list',
  'search',
  'contains',
  'exists',
  'has',
  'check',
  'settings',
  'getall',
  'getinfo',
  'querystate',
  'detectlanguage',
  'capturevisibletab',
  'saveasmhtml',
  'readtext',
  'parsehtml',
  'hasdocument',
  'testmatchoutcome',
  'availability',
  'capabilities',
]);

const READ_ONLY_PREFIXES = [
  'get',
  'query',
  'list',
  'search',
  'is',
  'detect',
  'has',
  'can',
  'read',
  'find',
  'check',
  'test',
  'parse',
];

const MUTATING_EXACT_METHODS = new Set<string>([
  'create',
  'update',
  'remove',
  'removetree',
  'removeall',
  'removefile',
  'removeentry',
  'delete',
  'deleteurl',
  'deleterange',
  'deleteall',
  'clear',
  'clearall',
  'move',
  'close',
  'attach',
  'detach',
  'sendcommand',
  'sendmessage',
  'sendnativemessage',
  'speak',
  'stop',
  'download',
  'restore',
  'discard',
  'reload',
  'open',
  'openpopup',
  'openoptionspage',
  'pause',
  'resume',
  'cancel',
  'erase',
  'enable',
  'disable',
  'executescript',
  'duplicate',
  'group',
  'ungroup',
  'highlight',
  'goforward',
  'goback',
  'show',
  'showdefaultfolder',
  'ejectdevice',
  'launchapp',
  'launchwebauthflow',
  'choosedesktopmedia',
  'cancelchoosedesktopmedia',
  'playtone',
  'writetext',
  'handlerbehaviorchanged',
]);

const MUTATING_PREFIXES = [
  'set',
  'create',
  'update',
  'remove',
  'delete',
  'clear',
  'register',
  'unregister',
  'insert',
  'add',
  'request',
  'release',
  'report',
  'configure',
  'reset',
  'write',
  'play',
];

export function isMutatingChromeMethod(namespace: string, method: string): boolean {
  const ns = namespace.trim();
  const rawMethod = method.trim();
  if (!rawMethod) return true;

  // Built-in AI inference does not mutate browser state
  if (ns === 'ai') return false;

  // Specific methods whose names look read-only but trigger UI/navigation/state changes
  if (
    (ns === 'search' && rawMethod === 'query') ||
    (ns === 'identity' && rawMethod === 'getAuthToken') ||
    (ns === 'tabCapture' && rawMethod === 'getMediaStreamId')
  ) {
    return true;
  }

  // Use leaf method name for nested APIs (e.g. proxy.settings.get -> get, contentSettings.cookies.set -> set)
  const leaf = (rawMethod.split('.').pop() || rawMethod).trim();
  const lower = leaf.toLowerCase();

  if (READ_ONLY_EXACT_METHODS.has(lower)) return false;
  if (MUTATING_EXACT_METHODS.has(lower)) return true;

  for (const prefix of READ_ONLY_PREFIXES) {
    if (lower.startsWith(prefix)) {
      // Ensure word boundary when leaf is longer than prefix (e.g. get* / is* / has* / can*)
      if (leaf.length === prefix.length) return false;
      const nextChar = leaf[prefix.length];
      if (nextChar && nextChar === nextChar.toUpperCase() && /[A-Z]/.test(nextChar)) {
        return false;
      }
      if (prefix === 'get' || prefix === 'query' || prefix === 'list' || prefix === 'search' || prefix === 'detect') {
        return false;
      }
    }
  }

  for (const prefix of MUTATING_PREFIXES) {
    if (lower.startsWith(prefix)) {
      return true;
    }
  }

  // Default to treating unknown methods as mutating (fail safe in dry-run)
  return true;
}

// ─── Output Sanitization & Truncation ─────────────────────────────────────

const MAX_RESPONSE_SERIALIZED_CHARS = 120_000;
const MAX_SINGLE_STRING_CHARS = 40_000;
const MAX_DEPTH = 12;

function sanitizeValue(
  value: unknown,
  depth = 0,
  seen: WeakSet<object> = new WeakSet(),
): unknown {
  if (value === null || value === undefined) return value;

  const t = typeof value;
  if (t === 'string') {
    const cleaned = sanitizeUntrustedText(value as string, MAX_SINGLE_STRING_CHARS);
    if ((value as string).length > MAX_SINGLE_STRING_CHARS) {
      return `${cleaned}… [truncated]`;
    }
    return cleaned;
  }
  if (t === 'number' || t === 'boolean') return value;
  if (t === 'bigint') return String(value);
  if (t === 'function' || t === 'symbol') return undefined;

  if (typeof Blob !== 'undefined' && value instanceof Blob) {
    return {
      _type: 'Blob',
      size: value.size,
      type: value.type,
    };
  }
  if (value instanceof ArrayBuffer) {
    return {
      _type: 'ArrayBuffer',
      byteLength: value.byteLength,
    };
  }
  if (ArrayBuffer.isView(value)) {
    return {
      _type: value.constructor?.name || 'TypedArray',
      byteLength: value.byteLength,
    };
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: sanitizeUntrustedText(value.message, 4000),
    };
  }

  if (depth >= MAX_DEPTH) {
    return '[Max depth reached]';
  }

  const obj = value as object;
  if (seen.has(obj)) {
    return '[Circular]';
  }
  seen.add(obj);

  try {
    if (Array.isArray(value)) {
      return value.map((item) => sanitizeValue(item, depth + 1, seen));
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_PATH_SEGMENTS.has(k)) continue;
      const safeKey = sanitizeUntrustedText(k, 256);
      const sanitized = sanitizeValue(v, depth + 1, seen);
      if (sanitized !== undefined && !FORBIDDEN_PATH_SEGMENTS.has(safeKey)) {
        out[safeKey] = sanitized;
      }
    }
    return out;
  } finally {
    seen.delete(obj);
  }
}

function redactCookieValues(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => redactCookieValues(item));
  }
  if (value && typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    if (typeof rec.value === 'string') {
      return { ...rec, value: `[redacted, length=${rec.value.length}]`, redacted: true };
    }
    return rec;
  }
  return value;
}

function capResponseSize(value: unknown, maxChars = MAX_RESPONSE_SERIALIZED_CHARS): unknown {
  const sanitized = sanitizeValue(value);
  let json: string | undefined;
  try {
    json = JSON.stringify(sanitized);
  } catch {
    return sanitizeUntrustedText(String(sanitized), maxChars);
  }

  if (json === undefined || json.length <= maxChars) {
    return sanitized;
  }

  // If it's an array, binary-search or slice down to preserve structured items
  if (Array.isArray(sanitized)) {
    const kept: unknown[] = [];
    let runningLen = 64;
    for (const item of sanitized) {
      let itemLen = 0;
      try {
        itemLen = (JSON.stringify(item) ?? '').length + 1;
      } catch {
        continue;
      }
      if (runningLen + itemLen > maxChars - 128) {
        break;
      }
      kept.push(item);
      runningLen += itemLen;
    }
    return {
      items: kept,
      totalItems: sanitized.length,
      _truncated: true,
      _note: `Output truncated from ${sanitized.length} items to fit ${maxChars} char limit.`,
    };
  }

  if (sanitized && typeof sanitized === 'object') {
    const kept: Record<string, unknown> = {};
    let runningLen = 64;
    const entries = Object.entries(sanitized as Record<string, unknown>);
    for (const [k, v] of entries) {
      let entryLen = 0;
      try {
        entryLen = k.length + (JSON.stringify(v) ?? '').length + 6;
      } catch {
        continue;
      }
      if (runningLen + entryLen > maxChars - 128) {
        kept._truncated = true;
        kept._note = `Output truncated to fit ${maxChars} char limit.`;
        break;
      }
      kept[k] = v;
      runningLen += entryLen;
    }
    return kept;
  }

  if (typeof sanitized === 'string') {
    return `${sanitized.slice(0, maxChars - 20)}… [truncated]`;
  }

  return `${json.slice(0, maxChars - 20)}… [truncated]`;
}

// ─── Path Parsing, Policy, and Permission Checks ──────────────────────────

const FORBIDDEN_PATH_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

// Sort namespace keys longest-first so dotted namespaces like `storage.local`
// and `system.cpu` match before shorter prefixes.
const SORTED_NAMESPACE_KEYS = Object.keys(CHROME_API_NAMESPACES).sort(
  (a, b) => b.length - a.length,
);

function parseApiPath(rawPath: string): {
  normalizedApi: string;
  namespace: string;
  method: string;
  spec: ChromeNamespaceSpec;
} | { error: string; normalizedApi: string } {
  let cleaned = typeof rawPath === 'string' ? rawPath.trim() : '';
  if (cleaned.startsWith('chrome.')) {
    cleaned = cleaned.slice('chrome.'.length);
  }
  if (!cleaned) {
    return { error: 'Chrome API path must be a non-empty string.', normalizedApi: cleaned };
  }

  const segments = cleaned.split('.');
  if (segments.some((s) => !s || FORBIDDEN_PATH_SEGMENTS.has(s))) {
    return {
      error: `Invalid or forbidden segment in Chrome API path "${cleaned}".`,
      normalizedApi: cleaned,
    };
  }

  const twoSeg = segments.length >= 2 ? `${segments[0]}.${segments[1]}` : '';
  const matchedNs =
    twoSeg && Object.prototype.hasOwnProperty.call(CHROME_API_NAMESPACES, twoSeg)
      ? twoSeg
      : Object.prototype.hasOwnProperty.call(CHROME_API_NAMESPACES, segments[0])
        ? segments[0]
        : null;

  if (matchedNs) {
    if (cleaned === matchedNs) {
      return {
        error: `Chrome API path "${cleaned}" refers to a namespace, not a method. Specify "<namespace>.<method>".`,
        normalizedApi: cleaned,
      };
    }
    return {
      normalizedApi: cleaned,
      namespace: matchedNs,
      method: cleaned.slice(matchedNs.length + 1),
      spec: CHROME_API_NAMESPACES[matchedNs],
    };
  }

  for (const ns of SORTED_NAMESPACE_KEYS) {
    if (cleaned === ns) {
      return {
        error: `Chrome API path "${cleaned}" refers to a namespace, not a method. Specify "<namespace>.<method>".`,
        normalizedApi: cleaned,
      };
    }
    if (cleaned.startsWith(`${ns}.`)) {
      const method = cleaned.slice(ns.length + 1);
      return {
        normalizedApi: cleaned,
        namespace: ns,
        method,
        spec: CHROME_API_NAMESPACES[ns],
      };
    }
  }

  return {
    error: `Unknown or unsupported Chrome API namespace in "${cleaned}". Call chrome_discover to inspect supported namespaces.`,
    normalizedApi: cleaned,
  };
}

interface PolicySnapshot {
  blocked: Set<string>;
  allowed: Set<string> | null;
}

async function getPolicySnapshot(): Promise<PolicySnapshot> {
  try {
    const cfg = await getStaticConfig();
    const blocked = new Set<string>(cfg?.permissions?.blocked ?? []);
    const allowed = Array.isArray(cfg?.permissions?.allowed)
      ? new Set<string>(cfg.permissions.allowed)
      : null;
    return { blocked, allowed };
  } catch {
    return { blocked: new Set<string>(), allowed: null };
  }
}

function isBlockedByPolicy(
  namespace: string,
  spec: ChromeNamespaceSpec,
  policy: PolicySnapshot,
): boolean {
  if (policy.blocked.has(namespace)) return true;
  if (spec.permission && policy.blocked.has(spec.permission)) return true;
  if (policy.allowed !== null && spec.permission !== null && !policy.allowed.has(spec.permission)) {
    return true;
  }
  return false;
}

async function hasChromePermission(permission: string | null): Promise<boolean> {
  if (permission === null) return true;
  if (typeof chrome === 'undefined') return false;

  const permsApi = chrome.permissions as unknown as
    | {
        contains?: (
          details: { permissions: string[] },
          cb?: (result: boolean) => void,
        ) => Promise<boolean> | void;
        getAll?: (
          cb?: (result: chrome.permissions.Permissions) => void,
        ) => Promise<chrome.permissions.Permissions> | void;
      }
    | undefined;

  if (typeof permsApi?.contains === 'function') {
    try {
      return await new Promise<boolean>((resolve) => {
        let settled = false;
        const done = (val: boolean) => {
          if (!settled) {
            settled = true;
            resolve(Boolean(val));
          }
        };
        try {
          const maybePromise = permsApi.contains!({ permissions: [permission] }, (res) => {
            done(res);
          });
          if (maybePromise && typeof (maybePromise as Promise<boolean>).then === 'function') {
            (maybePromise as Promise<boolean>).then(done, () => done(false));
          }
        } catch {
          // Some mocks accept only 1 arg and return a Promise
          try {
            const p = (permsApi.contains as (d: { permissions: string[] }) => Promise<boolean>)({
              permissions: [permission],
            });
            if (p && typeof p.then === 'function') {
              p.then(done, () => done(false));
            } else {
              done(Boolean(p));
            }
          } catch {
            done(false);
          }
        }
      });
    } catch {
      return false;
    }
  }

  if (typeof permsApi?.getAll === 'function') {
    try {
      const all = await listAllGrantedPermissions();
      return all !== null && all.has(permission);
    } catch {
      return false;
    }
  }

  // Fail closed when chrome.permissions is absent: only allow permissions
  // explicitly declared in the extension manifest.
  try {
    const manifestPerms = chrome.runtime?.getManifest?.()?.permissions;
    if (Array.isArray(manifestPerms)) {
      return (manifestPerms as readonly string[]).includes(permission);
    }
  } catch {
    // ignore
  }
  return false;
}

const PERMISSION_CACHE_TTL_MS = 30_000;
const grantedPermissionsCache = new WeakMap<
  object,
  { perms: Set<string>; expiresAt: number }
>();
const permissionListenersBound = new WeakSet<object>();

function bindPermissionCacheInvalidation(chromeObj: object): boolean {
  if (permissionListenersBound.has(chromeObj)) return true;
  const permsApi = (chromeObj as typeof chrome).permissions;
  if (!permsApi || typeof permsApi.onAdded?.addListener !== 'function') {
    return false;
  }
  try {
    const invalidate = () => {
      grantedPermissionsCache.delete(chromeObj);
    };
    permsApi.onAdded.addListener(invalidate);
    if (typeof permsApi.onRemoved?.addListener === 'function') {
      permsApi.onRemoved.addListener(invalidate);
    }
    permissionListenersBound.add(chromeObj);
    return true;
  } catch {
    return false;
  }
}

async function listAllGrantedPermissions(): Promise<Set<string> | null> {
  if (typeof chrome === 'undefined') return null;
  const permsApi = chrome.permissions as
    | {
        getAll?: (
          cb?: (result: chrome.permissions.Permissions) => void,
        ) => Promise<chrome.permissions.Permissions> | void;
      }
    | undefined;

  if (typeof permsApi?.getAll !== 'function') {
    return null;
  }

  const canCache = bindPermissionCacheInvalidation(chrome);
  if (canCache) {
    const cached = grantedPermissionsCache.get(chrome);
    if (cached && Date.now() < cached.expiresAt) {
      return cached.perms;
    }
  }

  try {
    const result = await new Promise<chrome.permissions.Permissions | null>((resolve) => {
      let settled = false;
      const done = (val: chrome.permissions.Permissions | null) => {
        if (!settled) {
          settled = true;
          resolve(val);
        }
      };
      try {
        const maybePromise = permsApi.getAll!((p) => done(p));
        if (maybePromise && typeof (maybePromise as Promise<chrome.permissions.Permissions>).then === 'function') {
          (maybePromise as Promise<chrome.permissions.Permissions>).then(done, () => done(null));
        }
      } catch {
        try {
          const p = (permsApi.getAll as () => Promise<chrome.permissions.Permissions>)();
          if (p && typeof p.then === 'function') {
            p.then(done, () => done(null));
          } else {
            done((p as unknown as chrome.permissions.Permissions) ?? null);
          }
        } catch {
          done(null);
        }
      }
    });
    const perms = new Set(result?.permissions ?? []);
    if (canCache && result !== null) {
      grantedPermissionsCache.set(chrome, {
        perms,
        expiresAt: Date.now() + PERMISSION_CACHE_TTL_MS,
      });
    }
    return perms;
  } catch {
    return null;
  }
}

function resolveNamespaceObject(namespace: string): unknown {
  if (typeof chrome === 'undefined') return undefined;
  const parts = namespace.split('.');
  let current: unknown = chrome;
  for (const part of parts) {
    if (!current || typeof current !== 'object' || !(part in current)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function inspectRuntimeMethods(namespace: string, spec: ChromeNamespaceSpec): string[] {
  if (spec.virtual) {
    return [...spec.methods];
  }

  const target = resolveNamespaceObject(namespace);
  if (!target || typeof target !== 'object') return [];

  const found = new Set<string>();
  const denied = new Set(spec.denyMethods ?? []);
  const allowed = spec.allowMethods ? new Set(spec.allowMethods) : null;

  const collectKeys = (obj: object): string[] => {
    const keys = new Set<string>(Object.keys(obj));
    try {
      const proto = Object.getPrototypeOf(obj);
      if (proto && proto !== Object.prototype) {
        for (const k of Object.getOwnPropertyNames(proto)) {
          if (k !== 'constructor') keys.add(k);
        }
      }
    } catch {
      // ignore
    }
    return Array.from(keys);
  };

  for (const key of collectKeys(target)) {
    if (FORBIDDEN_PATH_SEGMENTS.has(key)) continue;
    if (denied.has(key)) continue;
    if (allowed && !allowed.has(key)) continue;

    let val: unknown;
    try {
      val = (target as Record<string, unknown>)[key];
    } catch {
      continue;
    }

    if (typeof val === 'function') {
      found.add(key);
    } else if (val && typeof val === 'object') {
      if (namespace === 'declarativeContent' && key === 'onPageChanged') {
        for (const subKey of ['getRules', 'addRules', 'removeRules']) {
          if (typeof (val as Record<string, unknown>)[subKey] === 'function') {
            const full = `${key}.${subKey}`;
            if (!denied.has(full) && (!allowed || allowed.has(full))) {
              found.add(full);
            }
          }
        }
      } else if (!key.startsWith('on')) {
        // Support 1- and 2-level nested ChromeSetting objects (e.g. proxy.settings.get, privacy.services.safeBrowsingEnabled.get)
        for (const subKey of ['get', 'set', 'clear']) {
          if (typeof (val as Record<string, unknown>)[subKey] === 'function') {
            const full = `${key}.${subKey}`;
            if (!denied.has(full) && (!allowed || allowed.has(full))) {
              found.add(full);
            }
          }
        }
        for (const subKey of Object.keys(val as Record<string, unknown>)) {
          if (FORBIDDEN_PATH_SEGMENTS.has(subKey) || subKey.startsWith('on')) continue;
          const nested = (val as Record<string, unknown>)[subKey];
          if (nested && typeof nested === 'object') {
            for (const leafKey of ['get', 'set', 'clear']) {
              if (typeof (nested as Record<string, unknown>)[leafKey] === 'function') {
                const full = `${key}.${subKey}.${leafKey}`;
                if (!denied.has(full) && (!allowed || allowed.has(full))) {
                  found.add(full);
                }
              }
            }
          }
        }
      }
    }
  }

  return Array.from(found).sort();
}

function isMethodAllowedBySpec(namespace: string, method: string, spec: ChromeNamespaceSpec): string | null {
  const parts = method.split('.');
  const firstSeg = parts[0];

  if (parts.some((p) => FORBIDDEN_PATH_SEGMENTS.has(p))) {
    return `Method "${method}" contains a forbidden path segment.`;
  }

  // Block event listener objects (e.g. tabs.onUpdated.addListener) except declarativeContent.onPageChanged rules
  if (parts.some((p) => p.startsWith('on') && p.length > 2 && p[2] === p[2].toUpperCase())) {
    if (!(namespace === 'declarativeContent' && firstSeg === 'onPageChanged')) {
      return `Event object access via "${method}" is blocked.`;
    }
  }

  if (spec.allowMethods && !spec.allowMethods.includes(method) && !spec.allowMethods.includes(firstSeg)) {
    return `Method "${method}" is not in the allowlist (${spec.allowMethods.join(', ')}).`;
  }
  if (spec.denyMethods && (spec.denyMethods.includes(method) || spec.denyMethods.includes(firstSeg))) {
    return `Method "${method}" is blocked for security reasons.`;
  }
  if (!spec.allowMethods && Array.isArray(spec.methods) && spec.methods.length > 0) {
    if (!spec.methods.includes(method)) {
      return `Method "${method}" is not in the allowed methods for "${namespace}" (${spec.methods.join(', ')}).`;
    }
  }
  return null;
}

function resolveRequiredPermissionForCall(
  namespace: string,
  method: string,
  spec: ChromeNamespaceSpec,
): string | null {
  if (namespace === 'accessibilityFeatures') {
    const leaf = method.split('.').pop() || '';
    if (leaf === 'set' || leaf === 'clear') return 'accessibilityFeatures.modify';
    return 'accessibilityFeatures.read';
  }
  return spec.permission;
}

// ─── Virtual / Offscreen Dispatchers ──────────────────────────────────────

type BuiltinAiFeature =
  | 'languageModel'
  | 'summarizer'
  | 'translator'
  | 'languageDetector'
  | 'writer'
  | 'rewriter';

const BUILTIN_AI_GLOBAL_MAP: Record<BuiltinAiFeature, { globalName: string; defaultAction: string }> = {
  languageModel: { globalName: 'LanguageModel', defaultAction: 'prompt' },
  summarizer: { globalName: 'Summarizer', defaultAction: 'summarize' },
  translator: { globalName: 'Translator', defaultAction: 'translate' },
  languageDetector: { globalName: 'LanguageDetector', defaultAction: 'detect' },
  writer: { globalName: 'Writer', defaultAction: 'write' },
  rewriter: { globalName: 'Rewriter', defaultAction: 'rewrite' },
};

async function invokeGlobalBuiltinAi(
  feature: BuiltinAiFeature,
  action: string | undefined,
  args: unknown[],
): Promise<{ handled: boolean; result?: unknown }> {
  const info = BUILTIN_AI_GLOBAL_MAP[feature];
  const g = globalThis as Record<string, unknown>;
  const aiNamespace = g.ai as Record<string, unknown> | undefined;
  const api = (g[info.globalName] ?? aiNamespace?.[feature]) as Record<string, unknown> | undefined;

  if (!api || (typeof api !== 'object' && typeof api !== 'function')) {
    return { handled: false };
  }

  const resolvedAction = action || info.defaultAction;

  // Handle availability / capabilities directly
  if (resolvedAction === 'availability' || resolvedAction === 'capabilities') {
    const fn = api[resolvedAction];
    if (typeof fn === 'function') {
      const res = await (fn as (...a: unknown[]) => unknown).apply(api, args);
      return { handled: true, result: res };
    }
    return { handled: true, result: 'unavailable' };
  }

  // Handle direct call on API if method exists directly (e.g. create + action)
  if (typeof api.create !== 'function') {
    const directFn = api[resolvedAction];
    if (typeof directFn === 'function') {
      const res = await (directFn as (...a: unknown[]) => unknown).apply(api, args);
      return { handled: true, result: res };
    }
    return { handled: false };
  }

  // Allow calling as:
  //   ai.languageModel("prompt text", createOptions?)
  //   ai.languageModel({ input/prompt/text, options?, action? })
  //   ai.languageModel.prompt("prompt text", createOptions?)
  let input: unknown = args[0];
  let createOptions: Record<string, unknown> | undefined;
  let invokeOptions: Record<string, unknown> | undefined;
  let effectiveAction = resolvedAction;

  if (args.length === 1 && input && typeof input === 'object' && !Array.isArray(input)) {
    const obj = input as Record<string, unknown>;
    if (typeof obj.action === 'string') effectiveAction = obj.action;
    if (obj.options && typeof obj.options === 'object') {
      createOptions = obj.options as Record<string, unknown>;
    }
    if (obj.invokeOptions && typeof obj.invokeOptions === 'object') {
      invokeOptions = obj.invokeOptions as Record<string, unknown>;
    }
    input = obj.prompt ?? obj.text ?? obj.input ?? '';
  } else if (args[1] && typeof args[1] === 'object' && !Array.isArray(args[1])) {
    createOptions = args[1] as Record<string, unknown>;
  }

  if (effectiveAction === 'availability' || effectiveAction === 'capabilities') {
    const fn = api[effectiveAction];
    if (typeof fn === 'function') {
      const res = await (fn as (...a: unknown[]) => unknown).apply(api, createOptions ? [createOptions] : []);
      return { handled: true, result: res };
    }
    return { handled: true, result: 'unavailable' };
  }

  const session = (await (api.create as (opts?: unknown) => Promise<Record<string, unknown>>)(
    createOptions,
  )) as Record<string, unknown>;

  try {
    const actionFn = session?.[effectiveAction];
    if (typeof actionFn !== 'function') {
      throw new Error(`Built-in AI session for "${feature}" has no method "${effectiveAction}".`);
    }
    const callArgs = invokeOptions ? [input, invokeOptions] : [input];
    const output = await (actionFn as (...a: unknown[]) => unknown).apply(session, callArgs);
    return { handled: true, result: output };
  } finally {
    if (session && typeof session.destroy === 'function') {
      try {
        (session.destroy as () => void)();
      } catch {
        // ignore cleanup errors
      }
    }
  }
}

async function invokeVirtualApi(
  namespace: string,
  method: string,
  args: unknown[],
): Promise<unknown> {
  if (namespace === 'clipboardRead' && method === 'readText') {
    const res = await sendToOffscreen<{ ok: boolean; text?: string }>({
      target: 'offscreen',
      kind: 'clipboard-read-text',
    } as unknown as OffscreenMessage);
    return res?.text ?? '';
  }

  if (namespace === 'clipboardWrite' && method === 'writeText') {
    const first = args[0];
    const text =
      typeof first === 'string'
        ? first
        : first && typeof first === 'object' && 'text' in first
          ? String((first as Record<string, unknown>).text ?? '')
          : String(first ?? '');
    await sendToOffscreen<{ ok: boolean }>({
      target: 'offscreen',
      kind: 'clipboard-write-text',
      text,
    });
    return { ok: true };
  }

  if (namespace === 'offscreen') {
    if (method === 'playTone') {
      const opts =
        args[0] && typeof args[0] === 'object' && !Array.isArray(args[0])
          ? (args[0] as Record<string, unknown>)
          : {
              frequency: typeof args[0] === 'number' ? args[0] : undefined,
              durationMs: typeof args[1] === 'number' ? args[1] : undefined,
              volume: typeof args[2] === 'number' ? args[2] : undefined,
            };
      const audioReason =
        typeof chrome !== 'undefined'
          ? (chrome.offscreen as unknown as { Reason?: { AUDIO_PLAYBACK?: chrome.offscreen.Reason } })
              ?.Reason?.AUDIO_PLAYBACK
          : undefined;
      if (audioReason) {
        try {
          await ensureOffscreen(audioReason);
        } catch {
          // sendToOffscreen will ensure or report any error
        }
      }
      return await sendToOffscreen({
        target: 'offscreen',
        kind: 'play-audio-tone',
        ...opts,
      } as unknown as OffscreenMessage);
    }

    if (method === 'parseHtml') {
      const first = args[0];
      const html =
        typeof first === 'string'
          ? first
          : first && typeof first === 'object' && 'html' in first
            ? String((first as Record<string, unknown>).html ?? '')
            : '';
      return await sendToOffscreen({
        target: 'offscreen',
        kind: 'parse-html',
        html,
      });
    }

    if (method === 'hasDocument') {
      const getContexts = (chrome?.runtime as unknown as { getContexts?: (opts: unknown) => Promise<unknown[]> })
        ?.getContexts;
      if (typeof getContexts === 'function') {
        const contexts = await getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
        return Array.isArray(contexts) && contexts.length > 0;
      }
      return false;
    }

    throw new Error(`Unsupported offscreen helper method "${method}".`);
  }

  if (namespace === 'ai') {
    const [rawFeature, action] = method.split('.');
    if (!(rawFeature in BUILTIN_AI_GLOBAL_MAP)) {
      throw new Error(
        `Unsupported Chrome Built-in AI feature "${rawFeature}". Supported: ${Object.keys(BUILTIN_AI_GLOBAL_MAP).join(', ')}.`,
      );
    }
    const feature = rawFeature as BuiltinAiFeature;

    // 1. Try directly on globalThis first (works in windows, tests, or SW if exposed)
    const direct = await invokeGlobalBuiltinAi(feature, action, args);
    if (direct.handled) {
      return direct.result;
    }

    // 2. Fall back to offscreen window context
    const offscreenRes = await sendToOffscreen<{ ok: boolean; result?: unknown; error?: string }>({
      target: 'offscreen',
      kind: 'builtin-ai-invoke',
      feature,
      action,
      args,
    } as unknown as OffscreenMessage);

    if (offscreenRes && typeof offscreenRes === 'object' && 'ok' in offscreenRes) {
      if (!offscreenRes.ok) {
        throw new Error(offscreenRes.error || 'Chrome Built-in AI API not available in this browser');
      }
      return offscreenRes.result;
    }
    return offscreenRes;
  }

  throw new Error(`Unsupported virtual Chrome API "${namespace}.${method}".`);
}

// ─── Native Chrome Method Invocation (Promise + Callback Interop) ─────────

const CALLBACK_ONLY_METHODS = new Set<string>([
  'desktopCapture.chooseDesktopMedia',
  'contextMenus.create',
  'contextMenus.update',
  'contextMenus.remove',
  'contextMenus.removeAll',
]);

async function callChromeMethod(
  namespace: string,
  method: string,
  parent: unknown,
  fn: (...a: unknown[]) => unknown,
  args: unknown[],
): Promise<unknown> {
  const full = `${namespace}.${method}`;
  if (CALLBACK_ONLY_METHODS.has(full)) {
    return await new Promise<unknown>((resolve, reject) => {
      try {
        const ret = fn.apply(parent, [
          ...args,
          (...cbArgs: unknown[]) => {
            const lastErr = typeof chrome !== 'undefined' ? chrome.runtime?.lastError : undefined;
            if (lastErr) {
              reject(new Error(lastErr.message || String(lastErr)));
              return;
            }
            resolve(cbArgs.length <= 1 ? cbArgs[0] : cbArgs);
          },
        ]);
        if (ret && typeof (ret as Promise<unknown>).then === 'function') {
          (ret as Promise<unknown>).then(resolve, reject);
        }
      } catch (err) {
        reject(err);
      }
    });
  }

  try {
    const ret = fn.apply(parent, args);
    if (ret && typeof (ret as Promise<unknown>).then === 'function') {
      return await (ret as Promise<unknown>);
    }
    return ret;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // Retry with callback only on Chrome's exact signature-mismatch error
    if (/Invocation of form .* doesn't match definition/i.test(msg)) {
      return await new Promise<unknown>((resolve, reject) => {
        try {
          fn.apply(parent, [
            ...args,
            (...cbArgs: unknown[]) => {
              const lastErr = typeof chrome !== 'undefined' ? chrome.runtime?.lastError : undefined;
              if (lastErr) {
                reject(new Error(lastErr.message || String(lastErr)));
                return;
              }
              resolve(cbArgs.length <= 1 ? cbArgs[0] : cbArgs);
            },
          ]);
        } catch (cbErr) {
          reject(cbErr);
        }
      });
    }
    throw err;
  }
}

// ─── Public API: discoverChromeApis & invokeChromeApi ─────────────────────

export async function discoverChromeApis(options?: {
  namespace?: string;
  includeUngranted?: boolean;
}): Promise<ChromeDiscoverResult> {
  const filterNs = options?.namespace?.trim() || '';
  const includeUngranted = Boolean(options?.includeUngranted);

  const policy = await getPolicySnapshot();
  const allGranted = await listAllGrantedPermissions();

  const entries = Object.entries(CHROME_API_NAMESPACES).filter(([ns]) => {
    if (!filterNs) return true;
    const normalizedFilter = filterNs.startsWith('chrome.')
      ? filterNs.slice('chrome.'.length)
      : filterNs;
    return ns === normalizedFilter || ns.startsWith(`${normalizedFilter}.`);
  });

  const namespaces: ChromeDiscoverNamespaceInfo[] = [];
  let grantedCount = 0;

  for (const [namespace, spec] of entries) {
    const blocked = isBlockedByPolicy(namespace, spec, policy);
    let granted = false;

    if (!blocked) {
      if (spec.permission === null) {
        granted = true;
      } else if (allGranted !== null) {
        granted = allGranted.has(spec.permission);
      } else {
        granted = await hasChromePermission(spec.permission);
      }
    }

    const runtimeMethods = inspectRuntimeMethods(namespace, spec);
    const available = spec.virtual
      ? true
      : resolveNamespaceObject(namespace) !== undefined;

    if (granted) {
      grantedCount++;
    }

    if (!includeUngranted && !filterNs && (!granted || blocked)) {
      continue;
    }

    const mergedMethods = Array.from(
      new Set<string>([
        ...spec.methods.filter((m) => isMethodAllowedBySpec(namespace, m, spec) === null),
        ...runtimeMethods.filter((m) => isMethodAllowedBySpec(namespace, m, spec) === null),
      ]),
    );

    namespaces.push({
      namespace,
      permission: spec.permission,
      tier: spec.tier,
      description: spec.description,
      granted,
      available,
      blockedByPolicy: blocked,
      ...(spec.virtual ? { virtual: true } : {}),
      methods: mergedMethods,
      runtimeMethods,
      ...(spec.allowMethods ? { allowMethods: [...spec.allowMethods] } : {}),
      ...(spec.denyMethods ? { denyMethods: [...spec.denyMethods] } : {}),
    });
  }

  return {
    ok: true,
    dryRun: chromeBridgeDryRun,
    namespaces,
    grantedCount,
    totalCount: entries.length,
  };
}

// ─── Universal Undo Snapshot Capture ──────────────────────────────────────

type UndoFinalizer = () => Promise<void>;

async function prepareBridgeUndoFinalizer(
  namespace: string,
  method: string,
  callArgs: unknown[],
  runId?: string,
): Promise<UndoFinalizer | null> {
  try {
    const full = `${namespace}.${method}`;

    if (
      full === 'declarativeNetRequest.updateDynamicRules' ||
      full === 'declarativeNetRequest.updateSessionRules'
    ) {
      const scope = method === 'updateSessionRules' ? 'session' : 'dynamic';
      const opts = (callArgs[0] && typeof callArgs[0] === 'object' ? callArgs[0] : {}) as {
        addRules?: chrome.declarativeNetRequest.Rule[];
        removeRuleIds?: number[];
      };
      const dnr = (globalThis as { chrome?: typeof chrome }).chrome?.declarativeNetRequest as
        | {
            getDynamicRules?: () => Promise<chrome.declarativeNetRequest.Rule[]>;
            getSessionRules?: () => Promise<chrome.declarativeNetRequest.Rule[]>;
          }
        | undefined;
      const getFn = scope === 'session' ? dnr?.getSessionRules : dnr?.getDynamicRules;
      const existing: chrome.declarativeNetRequest.Rule[] =
        typeof getFn === 'function' ? await getFn.call(dnr) : [];
      const removeIds = new Set<number>(Array.isArray(opts.removeRuleIds) ? opts.removeRuleIds : []);
      const addRules = Array.isArray(opts.addRules) ? opts.addRules : [];
      const addedRuleIds = addRules
        .map((r) => r?.id)
        .filter((id): id is number => typeof id === 'number');
      for (const id of addedRuleIds) removeIds.add(id);
      const previousRules = existing.filter((r) => removeIds.has(r.id));
      if (previousRules.length === 0 && addedRuleIds.length === 0) return null;

      return async () => {
        await recordChromeBridgeUndo({
          toolName: 'chrome_call',
          apiPath: full,
          runId,
          label: `Updated ${scope} network rules (+${addedRuleIds.length} / -${previousRules.length})`,
          undo: {
            kind: 'dnr_update_rules',
            scope,
            previousRules,
            addedRuleIds,
          },
        });
      };
    }

    if (full === 'scripting.registerContentScripts') {
      const scripts = Array.isArray(callArgs[0]) ? callArgs[0] : [];
      const registeredIds = scripts
        .map((s) => (s && typeof s === 'object' ? (s as { id?: unknown }).id : undefined))
        .filter((id): id is string => typeof id === 'string' && id.length > 0);
      if (registeredIds.length === 0) return null;

      return async () => {
        await recordChromeBridgeUndo({
          toolName: 'chrome_call',
          apiPath: full,
          runId,
          label: `Registered ${registeredIds.length} content script(s)`,
          detail: registeredIds.join(', '),
          undo: {
            kind: 'content_scripts_register',
            registeredIds,
          },
        });
      };
    }

    if (full === 'cookies.set' || full === 'cookies.remove') {
      // Do not persist plaintext cookie values into __pib_action_history in chrome.storage.local.
      return null;
    }

    if (
      (namespace === 'storage.sync' || namespace === 'storage.session') &&
      (method === 'set' || method === 'remove')
    ) {
      const area = namespace === 'storage.sync' ? 'sync' : 'session';
      const storageArea = (globalThis as { chrome?: typeof chrome }).chrome?.storage?.[area];
      if (!storageArea || typeof storageArea.get !== 'function') return null;

      const targetKeys =
        method === 'set'
          ? Object.keys((callArgs[0] as Record<string, unknown>) || {})
          : Array.isArray(callArgs[0])
            ? (callArgs[0] as unknown[]).filter((k): k is string => typeof k === 'string')
            : typeof callArgs[0] === 'string'
              ? [callArgs[0]]
              : [];
      if (targetKeys.length === 0) return null;

      const before = (await storageArea.get(targetKeys)) as Record<string, unknown>;
      const previousValues: Record<string, unknown> = {};
      const removedKeys: string[] = [];
      for (const k of targetKeys) {
        if (Object.prototype.hasOwnProperty.call(before, k)) {
          previousValues[k] = before[k];
        } else if (method === 'set') {
          removedKeys.push(k);
        }
      }

      // Enforce 32 KB cap on undo snapshots to protect chrome.storage.local quota
      try {
        const serialized = JSON.stringify(previousValues);
        if (serialized && serialized.length > 32 * 1024) {
          return null;
        }
      } catch {
        return null;
      }

      return async () => {
        await recordChromeBridgeUndo({
          toolName: 'chrome_call',
          apiPath: full,
          runId,
          label: `${method === 'set' ? 'Updated' : 'Removed'} ${targetKeys.length} key(s) in storage.${area}`,
          detail: targetKeys.slice(0, 5).join(', '),
          undo: {
            kind: 'storage_sync_set',
            area,
            previousValues,
            removedKeys,
          },
        });
      };
    }
  } catch {
    // Best-effort undo snapshot capture must never break a valid Chrome API call
  }
  return null;
}

export async function invokeChromeApi(
  apiPath: string,
  args: unknown[] = [],
  options?: ChromeCallOptions,
): Promise<ChromeCallResult> {
  const parsed = parseApiPath(apiPath);
  if ('error' in parsed) {
    return {
      ok: false,
      api: parsed.normalizedApi || String(apiPath ?? ''),
      error: parsed.error,
    };
  }

  const { normalizedApi, namespace, method, spec } = parsed;
  const callArgs = Array.isArray(args) ? args : args === undefined ? [] : [args];

  // 1. Method allowlist / denylist check
  const methodErr = isMethodAllowedBySpec(namespace, method, spec);
  if (methodErr) {
    return {
      ok: false,
      api: normalizedApi,
      error: `${namespace}.${method}: ${methodErr}`,
      tier: spec.tier,
    };
  }

  // 1b. Prevent self-disabling via management.setEnabled
  if (
    namespace === 'management' &&
    method === 'setEnabled' &&
    typeof chrome !== 'undefined' &&
    chrome?.runtime?.id &&
    callArgs[0] === chrome.runtime.id
  ) {
    return {
      ok: false,
      api: normalizedApi,
      error: 'Disabling or modifying this extension via management.setEnabled is blocked.',
      tier: spec.tier,
    };
  }

  // 2. Policy check (static config blocked / allowed)
  const requiredPerm = resolveRequiredPermissionForCall(namespace, method, spec);
  const policy = await getPolicySnapshot();
  if (
    isBlockedByPolicy(namespace, spec, policy) ||
    (requiredPerm && policy.blocked.has(requiredPerm))
  ) {
    return {
      ok: false,
      api: normalizedApi,
      error: `Chrome API "${namespace}" is blocked by extension policy${requiredPerm ? ` (${requiredPerm})` : ''}.`,
      tier: spec.tier,
    };
  }

  // 3. Permission check
  if (requiredPerm !== null) {
    let granted = await hasChromePermission(requiredPerm);
    if (!granted && requiredPerm === 'accessibilityFeatures.read') {
      granted = await hasChromePermission('accessibilityFeatures.modify');
    }
    if (!granted) {
      return {
        ok: false,
        api: normalizedApi,
        error: `Chrome permission "${requiredPerm}" is required for "${normalizedApi}" but is not currently granted.`,
        missingPermission: requiredPerm,
        tier: spec.tier,
      };
    }
  }

  // 4. Storage reserved-key isolation check
  const storageErr = enforceStorageGuards(namespace, method, callArgs);
  if (storageErr) {
    return {
      ok: false,
      api: normalizedApi,
      error: storageErr,
      tier: spec.tier,
    };
  }

  // 5. URL & download filename safety check
  const urlErr = enforceUrlSafety(namespace, method, callArgs);
  if (urlErr) {
    return {
      ok: false,
      api: normalizedApi,
      error: urlErr,
      tier: spec.tier,
    };
  }

  // 6. Dry-run interception for mutating methods
  const isDryRun = options?.dryRun !== undefined ? Boolean(options.dryRun) : chromeBridgeDryRun;
  if (isDryRun && isMutatingChromeMethod(namespace, method)) {
    return {
      ok: true,
      dryRun: true,
      api: normalizedApi,
      args: capResponseSize(callArgs) as unknown[],
      result: {
        simulated: true,
        note: 'Dry-run mode: mutating Chrome API call simulated without modifying browser state.',
      },
    };
  }

  // 7. Execute virtual/offscreen or live Chrome MV3 API
  const undoFinalizer = await prepareBridgeUndoFinalizer(
    namespace,
    method,
    callArgs,
    options?.runId,
  );
  try {
    let rawResult: unknown;

    if (spec.virtual) {
      rawResult = await invokeVirtualApi(namespace, method, callArgs);
    } else if (namespace === 'nativeMessaging' && method === 'sendNativeMessage') {
      const runtimeObj = resolveNamespaceObject('runtime') as Record<string, unknown> | undefined;
      const sendNative = runtimeObj?.sendNativeMessage;
      if (typeof sendNative !== 'function') {
        return {
          ok: false,
          api: normalizedApi,
          error: 'chrome.runtime.sendNativeMessage is unavailable in this browser context.',
          tier: spec.tier,
        };
      }
      rawResult = await callChromeMethod(
        namespace,
        method,
        runtimeObj,
        sendNative as (...a: unknown[]) => unknown,
        callArgs,
      );
    } else {
      const nsObj = resolveNamespaceObject(namespace);
      if (!nsObj || typeof nsObj !== 'object') {
        return {
          ok: false,
          api: normalizedApi,
          error: `Chrome API namespace "${namespace}" is unavailable in this browser context.`,
          tier: spec.tier,
        };
      }

      const methodParts = method.split('.');
      let parent: unknown = nsObj;
      let target: unknown = nsObj;

      for (const part of methodParts) {
        if (
          !target ||
          typeof target !== 'object' ||
          FORBIDDEN_PATH_SEGMENTS.has(part) ||
          part in Object.prototype ||
          !(part in target)
        ) {
          return {
            ok: false,
            api: normalizedApi,
            error: `Chrome API method "${normalizedApi}" does not exist in this browser.`,
            tier: spec.tier,
          };
        }
        parent = target;
        target = (target as Record<string, unknown>)[part];
      }

      if (typeof target !== 'function') {
        return {
          ok: false,
          api: normalizedApi,
          error: `"${normalizedApi}" is not a callable function.`,
          tier: spec.tier,
        };
      }

      rawResult = await callChromeMethod(
        namespace,
        method,
        parent,
        target as (...a: unknown[]) => unknown,
        callArgs,
      );
    }

    // Strip reserved keys on storage.get(null / undefined) and storage.getKeys()
    if (
      (namespace === 'storage.local' || namespace === 'storage.sync' || namespace === 'storage.session') &&
      method === 'get' &&
      (callArgs.length === 0 || callArgs[0] === null || callArgs[0] === undefined)
    ) {
      rawResult = stripReservedKeysFromObject(rawResult);
    } else if (
      (namespace === 'storage.local' || namespace === 'storage.sync' || namespace === 'storage.session') &&
      method === 'getKeys' &&
      Array.isArray(rawResult)
    ) {
      rawResult = rawResult.filter((k) => typeof k !== 'string' || !isReservedStorageKey(k));
    }

    // Redact sensitive cookie values before returning
    if (
      namespace === 'cookies' &&
      (method === 'get' || method === 'getAll' || method === 'set')
    ) {
      rawResult = redactCookieValues(rawResult);
    }

    if (undoFinalizer) {
      await undoFinalizer().catch(() => {});
    }

    // Handle binary Blob responses cleanly (e.g. pageCapture.saveAsMHTML)
    if (typeof Blob !== 'undefined' && rawResult instanceof Blob) {
      return {
        ok: true,
        api: normalizedApi,
        result: {
          blob: true,
          size: rawResult.size,
          type: rawResult.type,
          note: 'Binary Blob cannot be JSON-serialized directly; use page_capture_mhtml to persist MHTML.',
        },
      };
    }

    return {
      ok: true,
      api: normalizedApi,
      result: capResponseSize(rawResult),
    };
  } catch (err) {
    const errMsg = sanitizeUntrustedText(
      err instanceof Error ? err.message : String(err),
      2000,
    );
    return {
      ok: false,
      api: normalizedApi,
      error: errMsg || `Chrome API call failed: ${normalizedApi}`,
      tier: spec.tier,
    };
  }
}
