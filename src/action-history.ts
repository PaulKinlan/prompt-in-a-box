/**
 * Universal Action History & Reversible Undo Journal
 *
 * Tracks every mutating action performed across browser tools (tab grouping,
 * moving, pinning, closing, opening, bookmarks, windows, storage, etc.)
 * with deterministic inverse operations for both single-action and batch undo.
 */

import { withKeyLock } from './storage/mutex';
import {
  markAgentTabMutation,
  markAgentGroupMutation,
} from './events/mutation-guard';

export type TabGroupColor = 'grey' | 'blue' | 'red' | 'yellow' | 'green' | 'pink' | 'purple' | 'cyan' | 'orange';

export type UndoPayload =
  | {
      kind: 'tab_group';
      createdNewGroup: boolean;
      groupId?: number;
      previousGroupMeta?: { title?: string; color?: TabGroupColor; collapsed?: boolean };
      previousTabs: Array<{ tabId: number; groupId: number }>;
    }
  | {
      kind: 'tab_ungroup';
      previousGroups: Array<{
        groupId: number;
        title?: string;
        color?: TabGroupColor;
        collapsed?: boolean;
        tabIds: number[];
      }>;
    }
  | {
      kind: 'tab_move';
      previousPositions: Array<{ tabId: number; windowId: number; index: number }>;
    }
  | {
      kind: 'tab_pin';
      tabId: number;
      wasPinned: boolean;
    }
  | {
      kind: 'tab_mute';
      tabId: number;
      wasMuted: boolean;
    }
  | {
      kind: 'tab_close';
      closedTabs: Array<{
        url: string;
        title?: string;
        windowId: number;
        index: number;
        pinned?: boolean;
      }>;
    }
  | {
      kind: 'tab_open';
      createdTabId: number;
    }
  | {
      kind: 'tab_navigate';
      tabId: number;
      previousUrl: string;
    }
  | {
      kind: 'tab_duplicate';
      duplicatedTabId: number;
    }
  | {
      kind: 'window_create';
      createdWindowId: number;
    }
  | {
      kind: 'window_close';
      urls: string[];
      bounds?: { top?: number; left?: number; width?: number; height?: number };
    }
  | {
      kind: 'window_resize';
      windowId: number;
      previousBounds: {
        top?: number;
        left?: number;
        width?: number;
        height?: number;
        state?: chrome.windows.Window['state'];
      };
    }
  | {
      kind: 'bookmark_add';
      createdBookmarkId: string;
    }
  | {
      kind: 'bookmark_remove';
      removedNodes: Array<{ parentId?: string; index?: number; title: string; url?: string }>;
    }
  | {
      kind: 'reading_list_add';
      url: string;
    }
  | {
      kind: 'storage_set';
      fullKey: string;
      hadPrevious: boolean;
      previousValue?: unknown;
    }
  | {
      kind: 'dnr_update_rules';
      previousRules: chrome.declarativeNetRequest.Rule[];
      addedRuleIds: number[];
      scope?: 'dynamic' | 'session';
    }
  | {
      kind: 'content_scripts_register';
      registeredIds: string[];
    }
  | {
      kind: 'cookie_change';
      url: string;
      name: string;
      previousCookie?: chrome.cookies.Cookie | null;
    }
  | {
      kind: 'storage_sync_set';
      area: 'sync' | 'session';
      previousValues: Record<string, unknown>;
      removedKeys: string[];
    };

export type ActionType = UndoPayload['kind'];

export type ChromeBridgeUndoPayload = Extract<
  UndoPayload,
  {
    kind:
      | 'dnr_update_rules'
      | 'content_scripts_register'
      | 'cookie_change'
      | 'storage_sync_set';
  }
>;

export interface ActionHistoryEntry {
  id: string;
  runId: string;
  timestamp: number;
  toolName: string;
  label: string;
  detail?: string;
  undone: boolean;
  undoneAt?: number;
  undo: UndoPayload;
}

const ACTION_HISTORY_KEY = '__pib_action_history';
const ACTION_HISTORY_LOCK = 'action_history';
const MAX_HISTORY_ENTRIES = 100;

let currentRunId = 'manual';

export function setCurrentRunId(runId: string): void {
  currentRunId = runId;
}

export function getCurrentRunId(): string {
  return currentRunId;
}

/**
 * Prepend a newly executed mutation action to the journal.
 */
export async function recordAction(params: {
  toolName: string;
  label: string;
  detail?: string;
  runId?: string;
  undo: UndoPayload;
}): Promise<ActionHistoryEntry> {
  const entry: ActionHistoryEntry = {
    id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    runId: params.runId || currentRunId,
    timestamp: Date.now(),
    toolName: params.toolName,
    label: params.label,
    detail: params.detail,
    undone: false,
    undo: params.undo,
  };

  try {
    await withKeyLock(ACTION_HISTORY_LOCK, async () => {
      const data = await chrome.storage.local.get(ACTION_HISTORY_KEY);
      const history = (data[ACTION_HISTORY_KEY] || []) as ActionHistoryEntry[];
      history.unshift(entry);
      if (history.length > MAX_HISTORY_ENTRIES) {
        history.length = MAX_HISTORY_ENTRIES;
      }
      await chrome.storage.local.set({ [ACTION_HISTORY_KEY]: history });
    });

    // Notify any open views
    try {
      chrome.runtime.sendMessage({ type: 'action-history-updated', entry }).catch(() => {});
    } catch {
      // Ignored
    }
  } catch (err) {
    console.warn('Failed to record action history:', err);
  }

  return entry;
}

/**
 * Convenience helper for recording reversible mutations triggered through the
 * Universal chrome.* API bridge or background Chrome API handlers.
 */
export async function recordChromeBridgeUndo(params: {
  toolName?: string;
  apiPath?: string;
  runId?: string;
  label: string;
  detail?: string;
  undo: UndoPayload;
}): Promise<ActionHistoryEntry> {
  const toolName =
    params.toolName ||
    (params.apiPath ? `chrome.${params.apiPath.replace(/^chrome\./, '')}` : 'chrome_call');
  return recordAction({
    toolName,
    label: params.label,
    detail: params.detail,
    runId: params.runId,
    undo: params.undo,
  });
}

/**
 * List the most recent actions.
 */
export async function listActionHistory(limit = 30): Promise<ActionHistoryEntry[]> {
  try {
    const data = await chrome.storage.local.get(ACTION_HISTORY_KEY);
    const history = (data[ACTION_HISTORY_KEY] || []) as ActionHistoryEntry[];
    return history.slice(0, limit);
  } catch {
    return [];
  }
}

/**
 * Execute the inverse operation for a single action entry by ID.
 */
export async function undoActionById(
  actionId: string,
): Promise<{ ok: boolean; entry?: ActionHistoryEntry; message: string; error?: string }> {
  return await withKeyLock(ACTION_HISTORY_LOCK, async () => {
    try {
      const data = await chrome.storage.local.get(ACTION_HISTORY_KEY);
      const history = (data[ACTION_HISTORY_KEY] || []) as ActionHistoryEntry[];
      const entry = history.find((e) => e.id === actionId);

      if (!entry) {
        return { ok: false, message: 'Action not found', error: `No action entry with id "${actionId}"` };
      }

      if (entry.undone) {
        return { ok: true, entry, message: 'Action was already undone' };
      }

      await executeInverse(entry.undo);

      entry.undone = true;
      entry.undoneAt = Date.now();
      await chrome.storage.local.set({ [ACTION_HISTORY_KEY]: history });

      try {
        chrome.runtime.sendMessage({ type: 'action-history-updated', undoneActionId: actionId }).catch(() => {});
      } catch {
        // Ignored
      }

      return { ok: true, entry, message: `Successfully reverted: ${entry.label}` };
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      return { ok: false, message: 'Failed to undo action', error: errorMsg };
    }
  });
}

/**
 * Revert all non-undone actions from the most recent run (or the last non-undone action batch).
 */
export async function undoLastRun(): Promise<{ ok: boolean; undoneCount: number; message: string; error?: string }> {
  return await withKeyLock(ACTION_HISTORY_LOCK, async () => {
    try {
      const data = await chrome.storage.local.get(ACTION_HISTORY_KEY);
      const history = (data[ACTION_HISTORY_KEY] || []) as ActionHistoryEntry[];

      // Find the latest non-undone action
      const latestNonUndone = history.find((e) => !e.undone);
      if (!latestNonUndone) {
        return { ok: true, undoneCount: 0, message: 'No actions to undo' };
      }

      const targetRunId = latestNonUndone.runId;
      // Find all non-undone actions with this runId
      const actionsToUndo = history.filter((e) => e.runId === targetRunId && !e.undone);

      let undoneCount = 0;
      // Execute inverse operations in reverse chronological order
      for (const act of actionsToUndo) {
        try {
          await executeInverse(act.undo);
          act.undone = true;
          act.undoneAt = Date.now();
          undoneCount++;
        } catch (err) {
          console.warn(`Failed to invert action ${act.id}:`, err);
        }
      }

      await chrome.storage.local.set({ [ACTION_HISTORY_KEY]: history });

      try {
        chrome.runtime.sendMessage({ type: 'action-history-updated', undoneRunId: targetRunId }).catch(() => {});
      } catch {
        // Ignored
      }

      return {
        ok: true,
        undoneCount,
        message: `Reverted ${undoneCount} action${undoneCount === 1 ? '' : 's'} from run ${targetRunId}`,
      };
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      return { ok: false, undoneCount: 0, message: 'Failed to undo last run', error: errorMsg };
    }
  });
}

/**
 * Executes the inverse Chrome API operations for a given undo payload.
 */
async function executeInverse(undo: UndoPayload): Promise<void> {
  switch (undo.kind) {
    case 'tab_group': {
      let attempted = 0;
      let failed = 0;
      let lastError: unknown;
      const trackFail = (err: unknown) => {
        failed++;
        lastError = err;
      };

      // Restore previous group assignments
      const ungroupTabIds: number[] = [];
      interface RegroupEntry {
        tabIds: number[];
        windowId?: number;
        title?: string;
        color?: TabGroupColor;
        collapsed?: boolean;
      }
      const regroupMap = new Map<number, RegroupEntry>();

      for (const t of undo.previousTabs as any[]) {
        if (t.groupId === -1 || t.groupId === undefined) {
          ungroupTabIds.push(t.tabId);
        } else {
          let entry = regroupMap.get(t.groupId);
          if (!entry) {
            entry = {
              tabIds: [],
              windowId: t.windowId,
              title: t.groupTitle,
              color: t.groupColor,
              collapsed: t.groupCollapsed,
            };
            regroupMap.set(t.groupId, entry);
          }
          entry.tabIds.push(t.tabId);
        }
      }

      if (ungroupTabIds.length > 0) {
        attempted++;
        try {
          await chrome.tabs.ungroup(ungroupTabIds as [number, ...number[]]);
        } catch (err) {
          trackFail(err);
        }
      }

      // Move any tabs that were pulled across windows back to their original window first
      for (const t of undo.previousTabs as any[]) {
        if (typeof t.windowId !== 'number') continue;
        try {
          const cur = await chrome.tabs.get(t.tabId);
          if (cur.windowId !== t.windowId) {
            attempted++;
            await chrome.tabs.move(t.tabId, {
              windowId: t.windowId,
              index: typeof t.index === 'number' ? t.index : -1,
            });
          }
        } catch {
          // tab or original window might be gone
        }
      }

      const restoredGroups: Array<{ groupId: number; title?: string; color?: TabGroupColor; collapsed?: boolean }> = [];

      for (const [prevGroupId, groupInfo] of regroupMap.entries()) {
        attempted++;
        try {
          // Try adding back to original group ID
          await chrome.tabs.group({
            tabIds: groupInfo.tabIds as [number, ...number[]],
            groupId: prevGroupId > 0 ? prevGroupId : undefined,
          });
          restoredGroups.push({
            groupId: prevGroupId,
            title: groupInfo.title,
            color: groupInfo.color,
            collapsed: groupInfo.collapsed,
          });
        } catch {
          // Original group ID was destroyed; recreate group
          try {
            const createProps = groupInfo.windowId !== undefined ? { windowId: groupInfo.windowId } : undefined;
            const newGid = await chrome.tabs.group({
              tabIds: groupInfo.tabIds as [number, ...number[]],
              createProperties: createProps,
            } as any);
            restoredGroups.push({
              groupId: newGid,
              title: groupInfo.title,
              color: groupInfo.color,
              collapsed: groupInfo.collapsed,
            });
          } catch (err) {
            trackFail(err);
          }
        }
      }

      // Restore original tab indices (and windows) if available
      const orderedTabs = [...undo.previousTabs].filter((t: any) => typeof t.index === 'number').sort((a: any, b: any) => a.index - b.index);
      for (const t of orderedTabs as any[]) {
        attempted++;
        try {
          await chrome.tabs.move(t.tabId, {
            index: t.index,
            ...(typeof t.windowId === 'number' ? { windowId: t.windowId } : {}),
          });
        } catch (err) {
          trackFail(err);
        }
      }

      // Apply metadata & collapsed state AFTER moving tabs, because chrome.tabs.move can expand collapsed groups
      for (const rg of restoredGroups) {
        if (rg.title || rg.color || rg.collapsed !== undefined) {
          try {
            await chrome.tabGroups.update(rg.groupId, {
              title: rg.title,
              color: rg.color,
              collapsed: rg.collapsed,
            });
          } catch {
            // Ignore
          }
        }
      }

      // If we updated metadata of an existing group, restore previous metadata
      if (undo.groupId && undo.previousGroupMeta) {
        attempted++;
        try {
          await chrome.tabGroups.update(undo.groupId, {
            title: undo.previousGroupMeta.title,
            color: undo.previousGroupMeta.color,
            collapsed: undo.previousGroupMeta.collapsed,
          });
        } catch (err) {
          trackFail(err);
        }
      }
      if (attempted > 0 && failed === attempted) {
        throw lastError instanceof Error
          ? lastError
          : new Error(String(lastError ?? 'Failed to revert tab group action'));
      }
      break;
    }

    case 'tab_ungroup': {
      let attempted = 0;
      let failed = 0;
      let lastError: unknown;
      // Re-group tabs into their previous groups
      for (const prevGroup of undo.previousGroups) {
        if (prevGroup.tabIds.length === 0) continue;
        attempted++;
        try {
          const newGroupId = await chrome.tabs.group({
            tabIds: prevGroup.tabIds as [number, ...number[]],
          });
          markAgentGroupMutation(newGroupId);
          markAgentTabMutation(prevGroup.tabIds);
          if (prevGroup.title || prevGroup.color || prevGroup.collapsed !== undefined) {
            await chrome.tabGroups.update(newGroupId, {
              title: prevGroup.title,
              color: prevGroup.color,
              collapsed: prevGroup.collapsed,
            });
          }
        } catch (err) {
          failed++;
          lastError = err;
        }
      }
      if (attempted > 0 && failed === attempted) {
        throw lastError instanceof Error
          ? lastError
          : new Error(String(lastError ?? 'Failed to revert tab ungroup action'));
      }
      break;
    }

    case 'tab_move': {
      let attempted = 0;
      let failed = 0;
      let lastError: unknown;
      // Move tabs back in ascending index order per window to prevent index shifts
      const sorted = [...undo.previousPositions].sort((a, b) =>
        a.windowId !== b.windowId ? a.windowId - b.windowId : a.index - b.index,
      );
      for (const pos of sorted) {
        attempted++;
        try {
          markAgentTabMutation(pos.tabId);
          await chrome.tabs.move(pos.tabId, {
            index: pos.index,
            windowId: pos.windowId,
          });
        } catch (err) {
          failed++;
          lastError = err;
        }
      }
      if (attempted > 0 && failed === attempted) {
        throw lastError instanceof Error
          ? lastError
          : new Error(String(lastError ?? 'Failed to revert tab move action'));
      }
      break;
    }

    case 'tab_pin': {
      markAgentTabMutation(undo.tabId);
      await chrome.tabs.update(undo.tabId, { pinned: undo.wasPinned });
      break;
    }

    case 'tab_mute': {
      markAgentTabMutation(undo.tabId);
      await chrome.tabs.update(undo.tabId, { muted: undo.wasMuted });
      break;
    }

    case 'tab_close': {
      // Re-open closed tabs
      for (const closed of undo.closedTabs) {
        try {
          await chrome.tabs.create({
            url: closed.url,
            windowId: closed.windowId,
            index: closed.index,
            pinned: closed.pinned ?? false,
            active: false,
          });
        } catch {
          // Ignore
        }
      }
      break;
    }

    case 'tab_open': {
      try {
        await chrome.tabs.remove(undo.createdTabId);
      } catch {
        // Ignore
      }
      break;
    }

    case 'tab_navigate': {
      try {
        await chrome.tabs.update(undo.tabId, { url: undo.previousUrl });
      } catch {
        // Ignore
      }
      break;
    }

    case 'tab_duplicate': {
      try {
        await chrome.tabs.remove(undo.duplicatedTabId);
      } catch {
        // Ignore
      }
      break;
    }

    case 'window_create': {
      try {
        await chrome.windows.remove(undo.createdWindowId);
      } catch {
        // Ignore
      }
      break;
    }

    case 'window_close': {
      try {
        if (undo.urls.length > 0) {
          await chrome.windows.create({
            url: undo.urls,
            top: undo.bounds?.top,
            left: undo.bounds?.left,
            width: undo.bounds?.width,
            height: undo.bounds?.height,
          });
        }
      } catch {
        // Ignore
      }
      break;
    }

    case 'window_resize': {
      try {
        await chrome.windows.update(undo.windowId, {
          top: undo.previousBounds.top,
          left: undo.previousBounds.left,
          width: undo.previousBounds.width,
          height: undo.previousBounds.height,
          state: undo.previousBounds.state,
        });
      } catch {
        // Ignore
      }
      break;
    }

    case 'bookmark_add': {
      try {
        await chrome.bookmarks.remove(undo.createdBookmarkId);
      } catch {
        // Ignore
      }
      break;
    }

    case 'bookmark_remove': {
      for (const node of undo.removedNodes) {
        try {
          await chrome.bookmarks.create({
            parentId: node.parentId,
            index: node.index,
            title: node.title,
            url: node.url,
          });
        } catch {
          // Ignore
        }
      }
      break;
    }

    case 'reading_list_add': {
      // chrome.readingList does not offer a direct removeEntry in standard typings,
      // but if present duck-typed:
      try {
        const rl = (chrome as unknown as { readingList?: { removeEntry?: (opts: { url: string }) => Promise<void> } }).readingList;
        if (typeof rl?.removeEntry === 'function') {
          await rl.removeEntry({ url: undo.url });
        }
      } catch {
        // Ignore
      }
      break;
    }

    case 'storage_set': {
      try {
        if (undo.hadPrevious) {
          await chrome.storage.local.set({ [undo.fullKey]: undo.previousValue });
        } else {
          await chrome.storage.local.remove(undo.fullKey);
        }
      } catch {
        // Ignore
      }
      break;
    }

    case 'dnr_update_rules': {
      const dnr = chrome.declarativeNetRequest;
      if (!dnr) {
        throw new Error('declarativeNetRequest API is unavailable (permission not granted)');
      }
      const prevRules = Array.isArray(undo.previousRules) ? undo.previousRules : [];
      const removeIdsSet = new Set<number>();
      for (const id of undo.addedRuleIds || []) {
        if (typeof id === 'number') removeIdsSet.add(id);
      }
      for (const r of prevRules) {
        if (typeof r?.id === 'number') removeIdsSet.add(r.id);
      }
      const updateOptions: chrome.declarativeNetRequest.UpdateRuleOptions = {
        removeRuleIds: Array.from(removeIdsSet),
        addRules: prevRules,
      };
      if (undo.scope === 'session') {
        await dnr.updateSessionRules(updateOptions);
      } else {
        await dnr.updateDynamicRules(updateOptions);
      }
      break;
    }

    case 'content_scripts_register': {
      const scripting = chrome.scripting;
      if (!scripting?.unregisterContentScripts) {
        throw new Error('scripting API is unavailable (permission not granted)');
      }
      const ids = Array.isArray(undo.registeredIds)
        ? undo.registeredIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
        : [];
      if (ids.length > 0) {
        await scripting.unregisterContentScripts({ ids });
      }
      break;
    }

    case 'cookie_change': {
      const cookiesApi = chrome.cookies;
      if (!cookiesApi) {
        throw new Error('cookies API is unavailable (permission not granted)');
      }
      if (undo.previousCookie) {
        const prev = undo.previousCookie;
        const details: chrome.cookies.SetDetails = {
          url: undo.url,
          name: prev.name || undo.name,
          value: prev.value,
          path: prev.path,
          secure: prev.secure,
          httpOnly: prev.httpOnly,
          sameSite: prev.sameSite,
          storeId: prev.storeId,
        };
        if (!prev.hostOnly && prev.domain) {
          details.domain = prev.domain;
        }
        if (!prev.session && typeof prev.expirationDate === 'number') {
          details.expirationDate = prev.expirationDate;
        }
        await cookiesApi.set(details);
      } else {
        await cookiesApi.remove({
          url: undo.url,
          name: undo.name,
        });
      }
      break;
    }

    case 'storage_sync_set': {
      const area = chrome.storage?.[undo.area];
      if (!area) {
        throw new Error(`chrome.storage.${undo.area} is unavailable`);
      }
      const removedKeys = Array.isArray(undo.removedKeys)
        ? undo.removedKeys.filter((k): k is string => typeof k === 'string' && k.length > 0)
        : [];
      if (removedKeys.length > 0) {
        await area.remove(removedKeys);
      }
      if (undo.previousValues && Object.keys(undo.previousValues).length > 0) {
        await area.set(undo.previousValues);
      }
      break;
    }
  }
}
