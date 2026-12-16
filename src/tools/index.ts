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

/**
 * Map Chrome permission → tools it unlocks.
 */
const TOOLS_BY_PERMISSION: Record<string, ToolRegistry> = {
  __always__: {
    code_mode: codeMode,
    code_scripts: codeScripts,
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

export { toPiAgentTools, type ToolDefinition, type ToolRegistry };

export async function buildToolSet(promptText?: string): Promise<ToolRegistry> {
  const granted = new Set(await listGrantedPermissions());
  const staticCfg = await getStaticConfig().catch(() => null);
  const blockedPerms = new Set(staticCfg?.permissions?.blocked || []);
  const allowedPerms = staticCfg?.permissions?.allowed ? new Set(staticCfg.permissions.allowed) : null;
  const promptLower = (promptText || '').toLowerCase();

  const tools: ToolRegistry = {};

  for (const [perm, bucket] of Object.entries(TOOLS_BY_PERMISSION)) {
    const isPolicyBlocked = blockedPerms.has(perm) || (allowedPerms !== null && perm !== '__always__' && !allowedPerms.has(perm));
    const isGranted = !isPolicyBlocked && (perm === '__always__' || granted.has(perm));
    const isAvailable = isApiAvailable(perm);

    for (const [toolName, toolObj] of Object.entries(bucket)) {
      if (isGranted && isAvailable) {
        tools[toolName] = {
          ...toolObj,
          execute: async (args, options) => {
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
      } else if (promptLower && (promptLower.includes(toolName.toLowerCase()) || promptLower.includes(perm.toLowerCase()))) {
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

async function listGrantedPermissions(): Promise<string[]> {
  return await new Promise((resolve) => {
    chrome.permissions.getAll((p) => resolve(p.permissions ?? []));
  });
}
