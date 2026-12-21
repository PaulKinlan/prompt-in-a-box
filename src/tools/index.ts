/**
 * Tool registry keyed by Chrome permission.
 *
 * Each permission the manifest declares (or the user grants optionally at
 * runtime) unlocks a set of tools. The agent loop is given only those the
 * manifest actually grants — a permission declaration is a capability
 * declaration, full stop. That's the contract the browser already enforces;
 * we just pass it through to the prompt.
 */

import { obj } from '@earendil-works/pi-schema';
import {
  defineTool,
  toPiAgentTools,
  type ToolDefinition,
  type ToolRegistry,
} from './define';
import { getStaticConfig } from '../config';
import {
  getChromeBridgeDryRun,
  MUTATING_CURATED_TOOLS,
  isDryRunSimulatedTool,
} from '../chrome-bridge';
import { tabList } from './tab-list';
import { tabClose } from './tab-close';
import { tabOpen } from './tab-open';
import { tabFocus } from './tab-focus';
import { tabNavigate } from './tab-navigate';
import { tabDuplicate } from './tab-duplicate';
import { tabMove } from './tab-move';
import { tabMute } from './tab-mute';
import { tabPin } from './tab-pin';
import { tabGroup } from './tab-group';
import { tabGroupList } from './tab-group-list';
import { tabUngroup } from './tab-ungroup';
import { tabRead, capturePage } from './tab-read';
import {
  findElements,
  clickElement,
  typeText,
  selectOption,
  scrollPage,
  waitForPage,
  extractTables,
} from './page-action';
import { tabScreenshot } from './tab-screenshot';
import { actionToast, actionHistory, actionUndo } from './action-toast';
import { idleQuery } from './idle-query';
import { notificationShow } from './notification-show';
import { bookmarkSearch } from './bookmark-search';
import { bookmarkAdd } from './bookmark-add';
import { bookmarkList } from './bookmark-list';
import { bookmarkRemove } from './bookmark-remove';
import { historySearch } from './history-search';
import { storageGet } from './storage-get';
import { storageSet } from './storage-set';
import { opfsRead } from './opfs-read';
import { opfsWrite } from './opfs-write';
import { opfsList } from './opfs-list';
import { alarmSet } from './alarm-set';
import { alarmList } from './alarm-list';
import { alarmClear } from './alarm-clear';
import { windowList } from './window-list';
import { windowCreate } from './window-create';
import { windowClose } from './window-close';
import { windowFocus } from './window-focus';
import { windowResize } from './window-resize';
import { downloadFile } from './download-file';
import { downloadList } from './download-list';
import { contextMenuCreate } from './context-menu-create';
import { contextMenuUpdate } from './context-menu-update';
import { contextMenuRemove } from './context-menu-remove';
import { contextMenuList } from './context-menu-list';
import { readingListAdd } from './reading-list-add';
import { readingListQuery } from './reading-list-query';
import { clipboardWrite } from './clipboard-write';
import { artifactCreate } from './artifact-create';
import { uiUpdate } from './ui-update';
import {
  sessionsRecent,
  sessionsRestore,
  topSitesGet,
  cookiesGet,
  cookiesSet,
  cookiesRemove,
  browsingDataRemove,
  pageCaptureMhtml,
  browserSearch,
  ttsSpeak,
  ttsStop,
  powerKeepAwake,
  extensionsList,
  webNavigationFrames,
  systemCpuInfo,
  systemMemoryInfo,
  systemStorageInfo,
  systemDisplayInfo,
} from './browser-extra';
import { codeMode, codeScripts } from './code-mode';
import { chromeDiscover, chromeCall, permissionRequestPrompt } from './chrome-api';

/**
 * Map Chrome permission → tools it unlocks.
 */
const TOOLS_BY_PERMISSION: Record<string, ToolRegistry> = {
  __always__: {
    code_mode: codeMode,
    code_scripts: codeScripts,
    chrome_discover: chromeDiscover,
    chrome_call: chromeCall,
    permission_request: permissionRequestPrompt,
    storage_get: storageGet,
    storage_set: storageSet,
    opfs_read: opfsRead,
    opfs_write: opfsWrite,
    opfs_list: opfsList,
    artifact_create: artifactCreate,
    ui_update: uiUpdate,
    action_history: actionHistory,
    action_undo: actionUndo,
    window_list: windowList,
    window_create: windowCreate,
    window_close: windowClose,
    window_focus: windowFocus,
    window_resize: windowResize,
  },
  tabs: {
    tab_list: tabList,
    tab_close: tabClose,
    tab_open: tabOpen,
    tab_focus: tabFocus,
    tab_navigate: tabNavigate,
    tab_duplicate: tabDuplicate,
    tab_move: tabMove,
    tab_mute: tabMute,
    tab_pin: tabPin,
    action_toast: actionToast,
  },
  tabGroups: {
    tab_group: tabGroup,
    tab_group_list: tabGroupList,
    tab_ungroup: tabUngroup,
  },
  scripting: {
    tab_read: tabRead,
    capture_page: capturePage,
    find_elements: findElements,
    click_element: clickElement,
    type_text: typeText,
    select_option: selectOption,
    scroll_page: scrollPage,
    wait_for: waitForPage,
    extract_tables: extractTables,
    tab_screenshot: tabScreenshot,
  },
  idle: {
    idle_query: idleQuery,
  },
  notifications: {
    notification_show: notificationShow,
  },
  bookmarks: {
    bookmark_search: bookmarkSearch,
    bookmark_add: bookmarkAdd,
    bookmark_list: bookmarkList,
    bookmark_remove: bookmarkRemove,
  },
  history: {
    history_search: historySearch,
  },
  alarms: {
    alarm_set: alarmSet,
    alarm_list: alarmList,
    alarm_clear: alarmClear,
  },
  downloads: {
    download_file: downloadFile,
    download_list: downloadList,
  },
  contextMenus: {
    context_menu_create: contextMenuCreate,
    context_menu_update: contextMenuUpdate,
    context_menu_remove: contextMenuRemove,
    context_menu_list: contextMenuList,
  },
  readingList: {
    reading_list_add: readingListAdd,
    reading_list_query: readingListQuery,
  },
  clipboardWrite: {
    clipboard_write: clipboardWrite,
  },
  sessions: {
    sessions_recent: sessionsRecent,
    sessions_restore: sessionsRestore,
  },
  topSites: {
    top_sites: topSitesGet,
  },
  cookies: {
    cookies_get: cookiesGet,
    cookies_set: cookiesSet,
    cookies_remove: cookiesRemove,
  },
  browsingData: {
    browsing_data_remove: browsingDataRemove,
  },
  pageCapture: {
    page_capture_mhtml: pageCaptureMhtml,
  },
  search: {
    browser_search: browserSearch,
  },
  tts: {
    tts_speak: ttsSpeak,
    tts_stop: ttsStop,
  },
  power: {
    power_keep_awake: powerKeepAwake,
  },
  management: {
    extensions_list: extensionsList,
  },
  webNavigation: {
    web_navigation_frames: webNavigationFrames,
  },
  'system.cpu': {
    system_cpu_info: systemCpuInfo,
  },
  'system.memory': {
    system_memory_info: systemMemoryInfo,
  },
  'system.storage': {
    system_storage_info: systemStorageInfo,
  },
  'system.display': {
    system_display_info: systemDisplayInfo,
  },
};

function isApiAvailable(perm: string): boolean {
  if (perm === '__always__') return true;
  if (perm === 'clipboardWrite') {
    return typeof chrome?.offscreen?.createDocument === 'function';
  }
  const parts = perm.split('.');
  let obj: any = chrome;
  for (const part of parts) {
    if (!obj || typeof obj !== 'object' || !(part in obj) || obj[part] === undefined) {
      return false;
    }
    obj = obj[part];
  }
  return true;
}

/**
 * Compact core tools always exposed in smart-scoped LLM runs.
 * All other granted Chrome APIs remain accessible via `chrome_discover`,
 * `chrome_call`, and `code_mode` (which always gets the full tool registry).
 */
const CORE_ALWAYS_TOOLS = new Set<string>([
  'code_mode',
  'code_scripts',
  'chrome_discover',
  'chrome_call',
  'permission_request',
  'storage_get',
  'storage_set',
  'opfs_read',
  'opfs_write',
  'opfs_list',
  'artifact_create',
  'ui_update',
  'action_history',
  'action_undo',
]);

const TAB_LIST_SCOPE_RE =
  /\b(?:tabs?|pages?|urls?|windows?|tab\s*groups?|browsers?|domains?|articles?|browsing)\b|tab_/i;

const TAB_READ_SCOPE_RE =
  /\b(?:tabs?|pages?|urls?|articles?|scrape|summariz\w*|summaris\w*|extract|sentiment|reading\s+time|page\s+content|selected\s+text|selection|browsing)\b|tab_read|read_page/i;

const TAB_MANAGEMENT_GENERAL_RE =
  /\b(?:tab\s*(?:manager|organizer|hygiene|cleanup|triage|sorter|sorting)|manage\s*tabs?|organize\s*tabs?|sorting\s*hat|workspace\s*tabs?)\b/i;

const TAB_TOOL_KEYWORDS: Record<string, RegExp> = {
  tab_close:
    /\b(?:close\s+(?:the\s+|all\s+|non-pinned\s+|stale\s+|duplicate\s+|distract\w*\s+|idle\s+)?(?:tabs?|them|pages?)|closing\s+tabs?|dedupe\s+tabs?|stale\s+tabs?|distraction\s+domain|prune\s+tabs?|dismiss\s+(?:inactive|stale|old)\s+pages?|shut\s+down\s+duplicate)\b|tab_close/i,
  tab_open:
    /\b(?:open\s+(?:a\s+|the\s+|each\s+)?(?:new\s+)?(?:tabs?|urls?|links?)|new\s+tab|create\s+(?:a\s+)?tab|reopen\s+tab|launch\s+(?:tab|https?:\/\/))\b|tab_open/i,
  tab_focus:
    /\b(?:focus\s+(?:a\s+|the\s+)?tab|switch\s+(?:to\s+)?(?:a\s+|the\s+)?tab|activate\s+(?:a\s+|the\s+)?tab|bring\s+tab\s+to\s+front)\b|tab_focus/i,
  tab_navigate:
    /\b(?:navigate\s+(?:a\s+|the\s+)?tab|redirect\s+(?:a\s+|the\s+|distract\w*\s+)?(?:tabs?|sites?)|load\s+url\s+in\s+tab|reload\s+(?:the\s+)?page)\b|tab_navigate/i,
  tab_duplicate: /\b(?:duplicate\s+(?:a\s+|the\s+)?tab|clone\s+tab)\b|tab_duplicate/i,
  tab_move:
    /\b(?:move\s+(?:a\s+|the\s+)?tabs?|reorder\s+tabs?|rearrange\s+tabs?|sort\s+tabs?)\b|tab_move/i,
  tab_mute: /\b(?:(?:mute|unmute)\s+(?:a\s+|the\s+|audible\s+)?(?:tabs?|sites?|pages?)|silence\s+(?:noisy|audible))\b|tab_mute/i,
  tab_pin:
    /\b(?:auto[- ]?pin|pin(?:ned|ning)?\s+(?:a\s+|the\s+|favorite\s+|favourite\s+)?tabs?|unpin\s+tabs?|automatically\s+pinned|manage\s+pins)\b|tab_pin/i,
};

const CAPTURE_PAGE_RE =
  /\b(?:full\s+page\s+html|raw\s+html|page\s+html\s+snapshot|chrome\.scripting)\b|capture_page/i;

const TAB_SCREENSHOT_RE =
  /\b(?:screenshots?|screen\s*shots?|photo\s+album|captureVisibleTab)\b|tab_screenshot/i;

const PAGE_ACTION_DOM_TOOLS = new Set<string>([
  'find_elements',
  'click_element',
  'type_text',
  'select_option',
  'scroll_page',
  'wait_for',
  'extract_tables',
]);

const PAGE_ACTION_DOM_RE =
  /\b(?:click\s+(?:the|a|on)|fill\s+(?:in|out)|type\s+(?:text|into)|select\s+option|scroll\s+(?:the\s+)?page|css\s+selector|queryselector|dom\s+elements?|extract\s+tables?|web\s+form|submit\s+(?:the\s+)?form|page\s+elements?|interact\s+with\s+(?:the\s+)?page)\b|find_elements|click_element|type_text|select_option|scroll_page|wait_for|extract_tables/i;

const WINDOW_TOOLS_RE =
  /\b(?:browser\s+windows?|multi-window|new\s+window|resize\s+window|popup\s+window|windowid|all\s+windows|across\s+windows|tile\s+windows?|snap\s+(?:current\s+)?window)\b|window_(?:list|create|close|focus|resize)/i;

const BUCKET_SCOPE_PATTERNS: Record<string, RegExp> = {
  tabGroups:
    /\b(?:tab\s*groups?|tabgroups?|ungroup|group\s+(?:open\s+|related\s+)?tabs?|group\s+tabs?\s+by|tab\s+clusters?|sorting\s*hat)\b|tab_group/i,
  idle: /\b(?:user\s+is\s+idle|idle\s+for|idle\s+state|idle\.onStateChanged|chrome\.idle|inactivity|afk)\b|idle_query|`idle`/i,
  notifications:
    /\b(?:notif\w*|desktop\s+alert|show\s+an?\s+alert|remind\s+the\s+user)\b|notification_show|`notifications`/i,
  bookmarks: /\b(?:bookmarks?|bookmarked|bookmarking|bookmarks\s+bar)\b|bookmark_|`bookmarks`/i,
  history:
    /\b(?:browsing\s+history|browser\s+history|visit(?:ed)?\s+history|recently\s+visited|daily\s+summary|chrome\.history)\b|history_search|`history`/i,
  alarms:
    /\b(?:set\s+an?\s+alarm|create\s+an?\s+alarm|clear\s+(?:an?\s+)?alarm|one-shot\s+alarm|scheduled\s+alarms?|schedule\s+a\s+reminder|wake\s+up\s+in|chrome\.alarms|snooze|timers?)\b|alarm_(?:set|list|clear)/i,
  downloads: /\b(?:downloads?|downloaded|downloading|downloads\.onCreated)\b|download_|`downloads`/i,
  contextMenus:
    /\b(?:context\s*menus?|contextmenus?|right[- ]click|menu\s*item|contextMenus\.onClicked)\b|context_menu_|`contextMenus`/i,
  readingList:
    /\b(?:reading\s*list|readinglist|read\s*(?:it\s*)?later)\b|reading_list_|`readingList`/i,
  clipboardWrite: /\b(?:clipboard|copy\s+(?:to|the|it)|copied\s+to\s+clipboard|paste)\b|clipboard_write|`clipboardWrite`/i,
  sessions:
    /\b(?:recently\s+closed|restore\s+(?:tab|session|from)|reopen\s+(?:closed|tab)|chrome\.sessions)\b|sessions_|`sessions`/i,
  topSites: /\b(?:top\s*sites?|topsites|most\s*visited|frequently\s*visited)\b|top_sites|`topSites`/i,
  cookies: /\b(?:cookies?|auth\s*cookie|session\s*cookie|chrome\.cookies)\b|cookies_|`cookies`/i,
  browsingData:
    /\b(?:browsing\s*data|browsingdata|clear\s*cache|clear\s*history|clear\s*cookies|wipe\s+browsing)\b|browsing_data_|`browsingData`/i,
  pageCapture:
    /\b(?:mhtml|page\s*capture|pagecapture|archive\s*page|save\s*page\s*as)\b|page_capture_|`pageCapture`/i,
  search: /\b(?:browser\s*search|default\s*search|search\s*engine|chrome\.search)\b|browser_search|`search`/i,
  tts: /\b(?:tts|text[- ]to[- ]speech|speak\s+aloud|read\s*aloud|chrome\.tts)\b|tts_|`tts`/i,
  power: /\b(?:keep\s*awake|prevent\s*sleep|display\s*awake|chrome\.power)\b|power_keep_awake|`power`/i,
  management:
    /\b(?:extensions?\s*list|installed\s*extensions?|chrome\.management)\b|extensions_list|`management`/i,
  webNavigation:
    /\b(?:webnavigation|web\s*navigation|subframes?|iframes?|chrome\.webNavigation)\b|web_navigation_|`webNavigation`/i,
  'system.cpu': /\b(?:system\.cpu|cpu\s+usage|cpu\s+info|processor\s+info)\b|system_cpu_info|`system\.cpu`/i,
  'system.memory': /\b(?:system\.memory|ram\s+usage|available\s+memory|system\s+memory)\b|system_memory_info|`system\.memory`/i,
  'system.storage':
    /\b(?:system\.storage|storage\s+devices?|attached\s+drives?|disk\s+space)\b|system_storage_info|`system\.storage`/i,
  'system.display':
    /\b(?:system\.display|monitor\s+layout|display\s+info|screen\s+resolution)\b|system_display_info|`system\.display`/i,
};

function shouldIncludeToolInScopedSet(
  perm: string,
  toolName: string,
  promptLower: string,
): boolean {
  if (CORE_ALWAYS_TOOLS.has(toolName)) return true;
  if (toolName === 'action_toast') return true;
  if (promptLower.includes(toolName.toLowerCase())) return true;
  if (perm !== '__always__' && promptLower.includes(`chrome.${perm.toLowerCase()}`)) return true;

  if (perm === '__always__') {
    // Remaining __always__ tools are window_* tools
    return WINDOW_TOOLS_RE.test(promptLower);
  }

  if (perm === 'tabs') {
    if (toolName === 'tab_list') {
      return TAB_LIST_SCOPE_RE.test(promptLower);
    }
    if (TAB_MANAGEMENT_GENERAL_RE.test(promptLower)) {
      return true;
    }
    const kwRe = TAB_TOOL_KEYWORDS[toolName];
    return Boolean(kwRe && kwRe.test(promptLower));
  }

  if (perm === 'scripting') {
    if (toolName === 'tab_read') {
      return TAB_READ_SCOPE_RE.test(promptLower);
    }
    if (toolName === 'capture_page') {
      return CAPTURE_PAGE_RE.test(promptLower);
    }
    if (toolName === 'tab_screenshot') {
      return TAB_SCREENSHOT_RE.test(promptLower);
    }
    if (PAGE_ACTION_DOM_TOOLS.has(toolName)) {
      return PAGE_ACTION_DOM_RE.test(promptLower);
    }
  }

  const bucketRe = BUCKET_SCOPE_PATTERNS[perm];
  return Boolean(bucketRe && bucketRe.test(promptLower));
}

export interface BuildToolSetOptions {
  scope?: 'auto' | 'full';
}

export {
  toPiAgentTools,
  MUTATING_CURATED_TOOLS,
  isDryRunSimulatedTool,
  type ToolDefinition,
  type ToolRegistry,
};

export function wrapToolsForDryRun(tools: ToolRegistry): ToolRegistry {
  const wrapped: ToolRegistry = {};
  for (const [toolName, toolObj] of Object.entries(tools)) {
    wrapped[toolName] = {
      ...toolObj,
      execute: async (args, options) => {
        if (isDryRunSimulatedTool(toolName, args)) {
          return {
            ok: true,
            dryRun: true,
            simulated: true,
            tool: toolName,
            args,
          };
        }
        return await toolObj.execute(args, options);
      },
    };
  }
  return wrapped;
}

export async function buildToolSet(
  promptText?: string,
  options?: BuildToolSetOptions,
): Promise<ToolRegistry> {
  const granted = new Set(await listGrantedPermissions());
  const staticCfg = await getStaticConfig().catch(() => null);
  const blockedPerms = new Set(staticCfg?.permissions?.blocked || []);
  const allowedPerms = staticCfg?.permissions?.allowed ? new Set(staticCfg.permissions.allowed) : null;
  const promptLower = (promptText || '').trim().toLowerCase();
  const useScopedTools = options?.scope !== 'full' && promptLower.length > 0;

  const tools: ToolRegistry = {};

  for (const [perm, bucket] of Object.entries(TOOLS_BY_PERMISSION)) {
    const isPolicyBlocked = blockedPerms.has(perm) || (allowedPerms !== null && perm !== '__always__' && !allowedPerms.has(perm));
    const isGranted = !isPolicyBlocked && (perm === '__always__' || granted.has(perm));
    const isAvailable = isApiAvailable(perm);

    for (const [toolName, toolObj] of Object.entries(bucket)) {
      if (isGranted && isAvailable) {
        if (useScopedTools && !shouldIncludeToolInScopedSet(perm, toolName, promptLower)) {
          continue;
        }
        tools[toolName] = {
          ...toolObj,
          execute: async (args, options) => {
            if (getChromeBridgeDryRun() && isDryRunSimulatedTool(toolName, args)) {
              return {
                ok: true,
                dryRun: true,
                simulated: true,
                tool: toolName,
                args,
                note: 'Dry-run mode: mutating tool simulated without modifying browser state.',
              };
            }
            try {
              return await toolObj.execute(args, options);
            } catch (err: unknown) {
              return {
                ok: false,
                error: err instanceof Error ? err.message : String(err),
              };
            }
          },
        };
      } else if (
        promptLower &&
        perm !== '__always__' &&
        (promptLower.includes(toolName.toLowerCase()) ||
          promptLower.includes(`chrome.${perm.toLowerCase()}`) ||
          new RegExp(`\`${perm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\``, 'i').test(promptLower))
      ) {
        // Only include helpful ungranted fallback stubs if the prompt actually mentions this tool or permission
        const errorReason = isPolicyBlocked
          ? `The tool '${toolName}' is blocked by extension configuration policy (${perm}).`
          : !isAvailable
          ? `The tool '${toolName}' is not currently available because the Chrome API for '${perm}' is not present or supported in this browser environment.`
          : `The tool '${toolName}' requires the optional Chrome permission '${perm}' which is not currently granted. Please explain to the user why you need this permission and ask them to enable it in the extension settings (Options page).`;

        tools[toolName] = defineTool({
          description: toolObj.description,
          parameters: obj({}, { open: true }),
          execute: async () => ({
            ok: false,
            error: errorReason,
          }),
        });
      }
    }
  }
  return tools;
}

/**
 * Builds the full, unscoped set of granted tools for `code_mode` scripts and
 * saved `code_scripts` routines so `tools.<name>` always works regardless of
 * LLM-level tool schema scoping.
 */
export async function buildCodeModeToolSet(promptText?: string): Promise<ToolRegistry> {
  return await buildToolSet(promptText, { scope: 'full' });
}

async function listGrantedPermissions(): Promise<string[]> {
  return await new Promise((resolve) => {
    chrome.permissions.getAll((p) => resolve(p.permissions ?? []));
  });
}
