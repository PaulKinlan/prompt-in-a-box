/**
 * Service worker: schedule, wake, run the prompt, record the outcome.
 *
 * Everything the extension actually *does* is decided by prompt.md.
 * This file's responsibilities are:
 *   1. Keep an alarm alive so the SW is revived on schedule.
 *   2. When revived (or asked), load prompt.md, build the ToolRegistry
 *      from manifest permissions, pick the right provider, drain any
 *      queued Chrome events, and run the Pi agent loop.
 *   3. Capture a full audit trail (tool calls, token usage, cost) to
 *      OPFS + a summary index in chrome.storage.
 *   4. On first install, open the options page so the user can pick
 *      a provider and paste a key.
 *   5. Subscribe to Chrome events via the events dispatcher so the
 *      agent can respond to things that happen in the browser
 *      (context-menu clicks, bookmark changes, downloads, etc.).
 */

import { buildToolSet, buildCodeModeToolSet, wrapToolsForDryRun } from './tools';
import { toPiAgentTools } from './tools/define';
import { getEnabledProviderToolNames } from './provider-tools';
import {
  createExtensionModels,
  resolveExtensionModel,
  runPiAgentLoop,
  estimateFallbackCost,
  type PiAgentHooks,
} from './pi-runtime';
import {
  getConfig,
  getStaticConfig,
  resolvePromptPath,
  readAgentSettingsValues,
  activeKey,
  type Config,
  type Provider,
  type StaticConfig,
  type StudioLiveOverride,
} from './config';
import {
  writeAudit,
  getAuditIndex,
  getAuditEntry,
  clearAudit,
  newRunId,
  type AuditEntry,
  type AuditToolCall,
} from './audit';
import {
  getArtifact,
  deleteArtifact,
  clearArtifacts,
  listArtifacts,
} from './artifacts';
import { startEvents } from './events/dispatcher';
import { drainEventsBatch, enqueueEvent, MAX_EVENTS_PER_BATCH, peekEventCount } from './events/queue';
import { recordToolMutationFromCall } from './events/mutation-guard';
import {
  SYSTEM_ALARM_NAME,
  LAST_SCHEDULED_RUN_KEY,
  shouldRecordScheduledRun,
  shouldSkipScheduledAlarm,
} from './scheduling';
import {
  isAuthorizedExtensionSender,
  isAllowedContentScriptMessage,
  checkMessagePolicy,
} from './security/message-guard';
import {
  promptNeedsBootstrap,
  promptNeedsStartupRun,
  setPendingBootstrap,
  getPendingBootstrap,
  clearPendingBootstrap,
  activateStartupCooldown,
  isInStartupCooldown,
  checkEventRunCircuitBreaker,
  startServiceWorkerKeepalive,
} from './lifecycle';
import { sanitizeUntrustedText, wrapUntrustedBrowserData } from './security/untrusted';
import {
  setCurrentRunId,
  undoActionById,
  undoLastRun,
  listActionHistory,
} from './action-history';
import {
  emitAgentLog,
  createRunStreamLogger,
  getLiveLogs,
  clearLiveLogs,
  registerActiveRun,
  unregisterActiveRun,
  updateActiveRunContext,
  getActiveRunMeta,
  abortActiveRun,
  reconcileStaleRunStatus,
  type RunContextSummary,
} from './logger';
import {
  setActiveRunToolContext,
  clearActiveRunToolContext,
  handleCodeModeToolCall,
  handleCodeModeChromeCall,
  handleCodeModeLog,
  buildRuntimeCodeModePrompt,
  tryRunSavedEventScripts,
} from './code-mode';
import { setChromeBridgeDryRun } from './chrome-bridge';
import { removeContextMenuIndex } from './tools/context-menu-list';
import { NON_OPTIONAL_PERMISSIONS } from './capabilities';

const ALARM_NAME = SYSTEM_ALARM_NAME;
const CONTENT_SCRIPT_MAX_PAYLOAD_BYTES = 16 * 1024;
const CONTENT_SCRIPT_RATE_WINDOW_MS = 60_000;
const CONTENT_SCRIPT_MAX_PER_TAB_WINDOW = 10;
const contentScriptTabTimestamps = new Map<number, number[]>();

interface QueuedRunRequest {
  trigger: AuditEntry['trigger'];
  customUserMessage?: string;
  alarmName?: string;
  dryRun?: boolean;
  resolve: (entry: AuditEntry) => void;
  reject: (err: unknown) => void;
}

const runQueue: QueuedRunRequest[] = [];
let isProcessingRunQueue = false;
let activeRunEntryPromise: Promise<AuditEntry> | null = null;
let pendingEventRetrigger = false;
let eventDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let eventDebounceFirstAt: number | null = null;
let eventDebouncePromise: Promise<void> | null = null;
let eventDebounceResolve: (() => void) | null = null;
const EVENT_DEBOUNCE_MS = 350;
const EVENT_DEBOUNCE_MAX_WAIT_MS = 2000;

async function ensureScheduled(alarmMinutes?: number, forceReset = false): Promise<void> {
  const cfg = await getConfig();
  const minutes = alarmMinutes !== undefined ? alarmMinutes : cfg.alarmMinutes;
  if (!chrome.alarms) return;
  if (minutes <= 0) {
    // Only clear the system schedule alarm; preserve prompt-created named alarms (#24)
    await chrome.alarms.clear(ALARM_NAME);
    log('alarm disabled (never)');
    return;
  }

  const existing = await chrome.alarms.get(ALARM_NAME);
  if (!forceReset && existing && existing.periodInMinutes === minutes) {
    log('alarm already active every', minutes, 'min');
    return;
  }

  // Recreate only the system tick alarm without wiping prompt-created named alarms (#24)
  await chrome.alarms.clear(ALARM_NAME);
  await chrome.alarms.create(ALARM_NAME, {
    delayInMinutes: minutes,
    periodInMinutes: minutes,
  });
  log('alarm scheduled every', minutes, 'min');
}

// ─── Lifecycle ─────────────────────────────────────────────────────

chrome.runtime.onInstalled.addListener(async (details) => {
  const cfg = await getConfig();
  await ensureScheduled(cfg.alarmMinutes, true);

  // Clear stale cached UI schema so updated prompt.md UI blocks render immediately
  try {
    await chrome.storage.local.remove('__pib_dynamic_ui');
  } catch {
    // ignore
  }

  if (details.reason === 'install' && !cfg.onboarded) {
    chrome.runtime.openOptionsPage();
  }

  // Clean up any stale context menus if prompt no longer uses them
  try {
    const promptText = await loadPrompt();
    if (!promptText.includes('context_menu_create') && !promptText.includes('contextMenus')) {
      try {
        if (typeof chrome.contextMenus?.removeAll === 'function') {
          chrome.contextMenus.removeAll();
        }
        await removeContextMenuIndex({ all: true });
      } catch {
        // ignore
      }
    }

    if (promptNeedsBootstrap(promptText)) {
      const trigger: 'install' | 'update' =
        details.reason === 'update' ? 'update' : 'install';
      if (activeKey(cfg)) {
        await clearPendingBootstrap();
        await run(trigger).catch((err) =>
          console.warn('[prompt-in-a-box] bootstrap run failed:', err),
        );
      } else {
        // Defer bootstrap until the user configures an API key on the Options page
        await setPendingBootstrap(trigger);
        log(`Deferred '${trigger}' bootstrap until an API key is configured.`);
      }
    } else {
      await clearPendingBootstrap();
    }
  } catch {
    // ignore
  }
});

chrome.runtime.onStartup.addListener(async () => {
  // Suppress per-tab event wakes during Chrome's initial session-restore burst
  const cooldownMs = 10_000;
  await activateStartupCooldown(cooldownMs);
  const cfg = await getConfig();
  await ensureScheduled(cfg.alarmMinutes);

  // After session restore settles, run startup logic if the prompt subscribes to startup
  // or if events accumulated in OPFS before/during startup.
  setTimeout(() => {
    void (async () => {
      try {
        const freshCfg = await getConfig();
        if (!activeKey(freshCfg)) return;
        const promptText = await loadPrompt();
        const queuedCount = await peekEventCount();
        if (promptNeedsStartupRun(promptText) || queuedCount > 0) {
          await run('startup');
        }
      } catch (err) {
        console.warn('[prompt-in-a-box] startup run failed:', err);
      }
    })();
  }, cooldownMs + 500);
});

chrome.alarms?.onAlarm?.addListener(async (alarm) => {
  const cfg = await getConfig();
  if (alarm.name === ALARM_NAME && cfg.alarmMinutes <= 0) {
    await chrome.alarms.clear(ALARM_NAME);
    return;
  }

  // Guard against premature or duplicate system tick alarm triggers (#24)
  if (alarm.name === ALARM_NAME) {
    const stored = await chrome.storage.local.get(LAST_SCHEDULED_RUN_KEY);
    const lastRun = typeof stored[LAST_SCHEDULED_RUN_KEY] === 'number' ? stored[LAST_SCHEDULED_RUN_KEY] : 0;
    const guard = shouldSkipScheduledAlarm({
      alarmName: alarm.name,
      lastScheduledRunAt: lastRun,
      alarmMinutes: cfg.alarmMinutes,
    });
    if (guard.skip) {
      log(
        `Skipping premature alarm '${alarm.name}' (${guard.elapsedSec ?? 0}s since last scheduled run, configured interval: ${cfg.alarmMinutes}m)`,
      );
      return;
    }
    await run('alarm', undefined, ALARM_NAME);
  } else {
    await run(
      'alarm',
      `Named Chrome alarm '${alarm.name}' fired at ${new Date().toISOString()}. Execute any scheduled tasks associated with this alarm.`,
      alarm.name,
    );
  }
});

// React immediately to schedule changes in local storage
chrome.storage?.onChanged?.addListener((changes, areaName) => {
  if (areaName === 'local') {
    if (changes.alarmMinutes || changes.studioLiveOverride) {
      void ensureScheduled(undefined, true);
    }
  }
});

// Initial schedule check and stale run reconciliation on service worker start
void ensureScheduled();
void reconcileStaleRunStatus();

chrome.notifications?.onClicked?.addListener((notificationId) => {
  console.log('[prompt-in-a-box] Notification clicked:', notificationId);
  if (notificationId.startsWith('artifact-')) {
    const artifactId = notificationId.replace('artifact-', '');
    chrome.tabs.create({
      url: chrome.runtime.getURL(`dist/artifacts.html?id=${artifactId}`)
    });
  }
});

// Subscribe to all Chrome events the manifest grants permission for.
// Event firings append to an OPFS queue; immediate-trigger events
// (context menu clicks, or prompt-subscribed events like tabs.onUpdated)
// coalesce briefly and call `run('event')`.
const triggerRun = async (): Promise<void> => {
  const now = Date.now();
  if (eventDebounceFirstAt === null) {
    eventDebounceFirstAt = now;
  }
  if (eventDebounceTimer) {
    clearTimeout(eventDebounceTimer);
    eventDebounceTimer = null;
  }
  if (!eventDebouncePromise) {
    eventDebouncePromise = new Promise<void>((resolve) => {
      eventDebounceResolve = resolve;
    });
  }
  const waitPromise = eventDebouncePromise;
  const elapsed = now - eventDebounceFirstAt;
  const delay = Math.max(0, Math.min(EVENT_DEBOUNCE_MS, EVENT_DEBOUNCE_MAX_WAIT_MS - elapsed));
  eventDebounceTimer = setTimeout(() => {
    eventDebounceTimer = null;
    eventDebounceFirstAt = null;
    const resolve = eventDebounceResolve;
    eventDebouncePromise = null;
    eventDebounceResolve = null;
    void run('event')
      .catch((err) => console.warn('[prompt-in-a-box] event run failed:', err))
      .finally(() => resolve?.());
  }, delay);
  await waitPromise;
};
const fastPathEventRunner = async (ev: {
  at: number;
  source: string;
  payload: unknown;
}) => {
  return await tryRunSavedEventScripts(ev, async () => {
    const basePrompt = await loadPrompt();
    return await buildCodeModeToolSet(basePrompt);
  });
};

startEvents(triggerRun, fastPathEventRunner).catch((err) => {
  console.warn('[prompt-in-a-box] events bootstrap failed:', err);
});

// Service-worker continuation for `permission_request` grants:
// Calling chrome.permissions.request() from an extension popup closes the popup
// immediately when Chrome shows the native prompt, cancelling post-await code in
// the popup document. Handling onAdded here ensures activePermissionRequest is
// cleared, the "?" badge is reset, listeners restart, and the agent retries.
try {
  chrome.permissions?.onAdded?.addListener((added) => {
    void (async () => {
      try {
        const stored = await chrome.storage.local.get('activePermissionRequest');
        const req = stored.activePermissionRequest as
          | { permissions?: string[]; origins?: string[]; reason?: string }
          | undefined;
        if (!req) {
          // Even without a pending banner, refresh event subscriptions for newly granted perms
          if ((added.permissions?.length || 0) > 0 || (added.origins?.length || 0) > 0) {
            void startEvents(triggerRun, fastPathEventRunner).catch(() => {});
          }
          return;
        }

        const requestablePerms = (Array.isArray(req.permissions) ? req.permissions : []).filter(
          (p): p is string => typeof p === 'string' && !NON_OPTIONAL_PERMISSIONS.has(p),
        );
        const origins = Array.isArray(req.origins)
          ? req.origins.filter((o): o is string => typeof o === 'string' && o.length > 0)
          : [];

        if (requestablePerms.length === 0 && origins.length === 0) {
          return;
        }

        const checkQuery: chrome.permissions.Permissions = {};
        if (requestablePerms.length > 0) {
          checkQuery.permissions = requestablePerms as chrome.runtime.ManifestPermission[];
        }
        if (origins.length > 0) {
          checkQuery.origins = origins;
        }

        const allGranted = await new Promise<boolean>((resolve) => {
          chrome.permissions.contains(checkQuery, (result) => {
            void chrome.runtime.lastError;
            resolve(Boolean(result));
          });
        });

        if (!allGranted) return;

        await chrome.storage.local.remove('activePermissionRequest');
        try {
          if (chrome.action?.setBadgeText) {
            const badge =
              typeof chrome.action.getBadgeText === 'function'
                ? await chrome.action.getBadgeText({})
                : '?';
            if (!badge || badge === '?') {
              await chrome.action.setBadgeText({ text: '' });
            }
          }
        } catch {
          // ignore
        }
        void chrome.runtime.sendMessage({ type: 'permission-request-updated' }).catch(() => {});
        await startEvents(triggerRun, fastPathEventRunner).catch(() => {});
        void run('manual').catch((err) =>
          console.warn('[prompt-in-a-box] permission grant retry failed:', err),
        );
      } catch (err) {
        console.warn('[prompt-in-a-box] permissions.onAdded handler failed:', err);
      }
    })();
  });
} catch {
  // ignore in environments without chrome.permissions.onAdded
}

// ─── Popup / options RPC ───────────────────────────────────────────

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // Ignore messages targeted at the offscreen document.
  if (msg?.target === 'offscreen') return false;

  // Allow prompt-registered content scripts to emit sandboxed untrusted events
  // through the strict 'content-script-event' allowlist while keeping all
  // privileged extension RPCs locked to extension pages (#26).
  if (isAllowedContentScriptMessage(sender, chrome.runtime.id, msg)) {
    const rawMsg = msg as { channel: string; payload?: unknown; wakeNow?: boolean };
    const tabId = sender.tab?.id ?? -1;
    const now = Date.now();

    // Per-tab rolling rate limit (max 10 events per 60s)
    const prevHits = (contentScriptTabTimestamps.get(tabId) || []).filter(
      (ts) => now - ts < CONTENT_SCRIPT_RATE_WINDOW_MS,
    );
    if (prevHits.length >= CONTENT_SCRIPT_MAX_PER_TAB_WINDOW) {
      contentScriptTabTimestamps.set(tabId, prevHits);
      sendResponse({ ok: false, error: 'Rate limit exceeded for content-script-event (max 10/min per tab)' });
      return false;
    }

    // Cap serialized payload to 16 KB
    let safeData: unknown = rawMsg.payload ?? null;
    try {
      const serialized = JSON.stringify(safeData);
      if (serialized && serialized.length > CONTENT_SCRIPT_MAX_PAYLOAD_BYTES) {
        sendResponse({
          ok: false,
          error: `content-script-event payload exceeds 16 KB limit (${serialized.length} bytes)`,
        });
        return false;
      }
    } catch {
      sendResponse({ ok: false, error: 'content-script-event payload must be JSON-serializable' });
      return false;
    }

    prevHits.push(now);
    contentScriptTabTimestamps.set(tabId, prevHits);

    const sanitizeContentPayload = (val: unknown, depth = 0): unknown => {
      if (typeof val === 'string') return sanitizeUntrustedText(val, 2000);
      if (val === null || val === undefined || typeof val === 'number' || typeof val === 'boolean') return val;
      if (depth >= 4) return '[max depth]';
      if (Array.isArray(val)) return val.slice(0, 50).map((item) => sanitizeContentPayload(item, depth + 1));
      if (typeof val === 'object') {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
          if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
          out[sanitizeUntrustedText(k, 128)] = sanitizeContentPayload(v, depth + 1);
        }
        return out;
      }
      return undefined;
    };

    const safeChannel = sanitizeUntrustedText(rawMsg.channel, 64);
    const safePayload = {
      channel: safeChannel,
      tabId: sender.tab?.id ?? null,
      url: sanitizeUntrustedText(sender.tab?.url || sender.url || '', 300),
      data: sanitizeContentPayload(safeData),
    };
    (async () => {
      try {
        const shouldWake = rawMsg.wakeNow === true && !(await isInStartupCooldown());
        await enqueueEvent({
          at: now,
          source: 'contentScript.message',
          triggersRun: shouldWake,
          payload: safePayload,
        });
        if (shouldWake) {
          void triggerRun();
        }
        sendResponse({ ok: true, queued: true });
      } catch (err) {
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    })();
    return true;
  }

  // Verify sender originates from this extension's own trusted pages (#26)
  if (
    !isAuthorizedExtensionSender(
      sender,
      chrome.runtime.id,
      chrome.runtime.getURL(''),
    )
  ) {
    sendResponse({ error: 'Unauthorized message sender' });
    return false;
  }

  (async () => {
    try {
      const msgType = typeof msg?.type === 'string' ? msg.type : '';
      const cfg = await getConfig();
      const policy = checkMessagePolicy(msgType, cfg.ui);
      if (!policy.allowed) {
        sendResponse({ error: policy.error });
        return;
      }

      if (msgType === 'run-now') {
        sendResponse(await run('manual'));
      } else if (msgType === 'test-provider') {
        sendResponse(await testProvider(msg.config as Partial<Config>));
      } else if (msgType === 'get-audit-index') {
        sendResponse(await getAuditIndex());
      } else if (msgType === 'get-audit-entry') {
        sendResponse(await getAuditEntry(msg.runId as string));
      } else if (msgType === 'clear-audit') {
        await clearAudit();
        sendResponse({ ok: true });
      } else if (msgType === 'list-artifacts') {
        sendResponse(await listArtifacts());
      } else if (msgType === 'get-artifact') {
        sendResponse(await getArtifact(msg.artifactId as string));
      } else if (msgType === 'delete-artifact') {
        await deleteArtifact(msg.artifactId as string);
        sendResponse({ ok: true });
      } else if (msgType === 'clear-artifacts') {
        await clearArtifacts();
        sendResponse({ ok: true });
      } else if (msgType === 'ui-opened') {
        // Side panel auto-run is opt-in unless explicitly triggered by the user (#20)
        const isExplicit = msg.explicit === true;
        if (!isExplicit && cfg.ui.autoRunOnSidePanelOpen !== true) {
          sendResponse({ ok: true, skipped: true, reason: 'autoRunOnSidePanelOpen is disabled' });
          return;
        }
        if (cfg.ui.allowManualRun === false) {
          sendResponse({ error: 'Manual agent runs are disabled by extension configuration.' });
          return;
        }
        const safeView = sanitizeUntrustedText(String(msg.view ?? ''), 120);
        const fencedView = wrapUntrustedBrowserData(
          'ui_opened',
          sanitizeUntrustedText(JSON.stringify({ view: safeView }), 500),
        );
        const userMsg = `The user has opened the dynamic UI view. Inspect the current state of the browser, bookmarks, tabs, or whatever is relevant, and define the layout, styling, and action triggers by calling the ui_update tool.\n\n${fencedView}`;
        sendResponse(await run('manual', userMsg));
      } else if (msgType === 'ui-interaction') {
        const safeInteraction = {
          ...(msg.view !== undefined ? { view: sanitizeUntrustedText(String(msg.view), 120) } : {}),
          componentId: sanitizeUntrustedText(String(msg.componentId ?? ''), 120),
          action: sanitizeUntrustedText(String(msg.action ?? ''), 120),
          payload: msg.payload ?? {},
        };
        const fencedInteraction = wrapUntrustedBrowserData(
          'ui_interaction',
          sanitizeUntrustedText(JSON.stringify(safeInteraction), 4000),
        );
        const userMsg = `The user interacted with a dynamic UI component. Execute the requested action immediately in a single step if possible. Do NOT call ui_update unless the prompt explicitly requires replacing the UI layout.\n\n${fencedInteraction}`;
        sendResponse(await run('manual', userMsg));
      } else if (msgType === 'reschedule-alarm') {
        await ensureScheduled(cfg.alarmMinutes, true);
        // Permissions may have changed since last boot; re-scan.
        startEvents(triggerRun, fastPathEventRunner).catch(() => {});
        sendResponse({ ok: true });
      } else if (msgType === 'complete-onboarding') {
        let bootstrapTriggered = false;
        if (activeKey(cfg)) {
          const pending = await getPendingBootstrap();
          if (pending) {
            await clearPendingBootstrap();
            bootstrapTriggered = true;
            void run(pending).catch((err) =>
              console.warn('[prompt-in-a-box] deferred bootstrap failed:', err),
            );
          } else {
            try {
              const promptText = await loadPrompt();
              const auditIdx = await getAuditIndex();
              if (auditIdx.length === 0 && promptNeedsBootstrap(promptText)) {
                bootstrapTriggered = true;
                void run('install').catch((err) =>
                  console.warn('[prompt-in-a-box] initial onboarding bootstrap failed:', err),
                );
              }
            } catch {
              // ignore
            }
          }
        }
        sendResponse({ ok: true, bootstrapTriggered });
      } else if (msgType === 'get-action-history') {
        const history = await listActionHistory(msg.limit || 30);
        sendResponse({ ok: true, history });
      } else if (msgType === 'undo-action') {
        sendResponse(await undoActionById(msg.actionId));
      } else if (msgType === 'action-toast-undo') {
        const snapRes = await restoreTabSnapshot();
        const journalRes = await undoLastRun();
        sendResponse({ ok: snapRes.ok || journalRes.ok, snapRes, journalRes });
      } else if (msgType === 'action-toast-dismiss') {
        await chrome.storage.local.remove(['activeUndoToast', 'lastSortSnapshot']);
        try {
          await chrome.action.setBadgeText({ text: '' });
          await chrome.action.setTitle({ title: chrome.runtime.getManifest().name });
        } catch {
          // ignore
        }
        sendResponse({ ok: true });
      } else if (msgType === 'get-live-logs') {
        sendResponse(await getLiveLogs());
      } else if (msgType === 'get-run-status') {
        const meta = getActiveRunMeta();
        const { status } = await getLiveLogs();
        sendResponse({
          active: Boolean(meta),
          runId: meta?.runId || '',
          startedAt: meta?.startedAt || 0,
          contextSummary: meta?.contextSummary || status?.contextSummary,
          status,
        });
      } else if (msgType === 'stop-run') {
        const stopped = await abortActiveRun();
        sendResponse({ ok: true, stopped });
      } else if (msgType === 'clear-live-logs') {
        await clearLiveLogs();
        sendResponse({ ok: true });
      } else if (msgType === 'code-mode-tool-call') {
        sendResponse(await handleCodeModeToolCall(msg));
      } else if (msgType === 'code-mode-chrome-call') {
        sendResponse(await handleCodeModeChromeCall(msg));
      } else if (msgType === 'code-mode-log') {
        sendResponse(await handleCodeModeLog(msg));
      } else if (msgType === 'studio-test-run') {
        const trigger = (msg.trigger as AuditEntry['trigger']) || 'manual';
        const userMsg = msg.customUserMessage as string | undefined;
        const dryRun = Boolean(msg.dryRun);
        sendResponse(await run(trigger, userMsg, undefined, { dryRun }));
      } else {
        sendResponse({ error: `unknown message type: ${msg?.type}` });
      }
    } catch (err) {
      sendResponse({ error: err instanceof Error ? err.message : String(err) });
    }
  })();
  return true;
});

// ─── Main loop ─────────────────────────────────────────────────────

async function processRunQueue(): Promise<void> {
  if (isProcessingRunQueue) return;
  isProcessingRunQueue = true;

  try {
    while (runQueue.length > 0) {
      const next = runQueue.shift()!;
      const execPromise = executeRun(next.trigger, next.customUserMessage, next.alarmName, {
        dryRun: next.dryRun,
      });
      activeRunEntryPromise = execPromise;

      let lastRunStatus: AuditEntry['status'] | undefined;
      try {
        const entry = await execPromise;
        lastRunStatus = entry.status;
        next.resolve(entry);
      } catch (err) {
        next.reject(err);
      } finally {
        activeRunEntryPromise = null;
      }

      if (runQueue.length === 0 && pendingEventRetrigger) {
        pendingEventRetrigger = false;
        if (lastRunStatus !== 'stopped') {
          try {
            const count = await peekEventCount();
            if (count > 0) {
              runQueue.push({
                trigger: 'event',
                resolve: () => {},
                reject: () => {},
              });
            }
          } catch {
            // ignore
          }
        }
      }
    }
  } finally {
    isProcessingRunQueue = false;
    activeRunEntryPromise = null;
  }
}

async function run(
  trigger: AuditEntry['trigger'],
  customUserMessage?: string,
  alarmName?: string,
  options?: { dryRun?: boolean },
): Promise<AuditEntry> {
  const isNamedAlarm =
    trigger === 'alarm' && Boolean(alarmName) && alarmName !== SYSTEM_ALARM_NAME;

  if (isProcessingRunQueue && activeRunEntryPromise) {
    if (trigger === 'event') {
      pendingEventRetrigger = true;
      log(`Coalescing automatic trigger 'event' while another run is in progress.`);
      return await activeRunEntryPromise;
    }
    if (trigger === 'alarm' && !isNamedAlarm) {
      log(`Skipping system alarm trigger because another run is already in progress.`);
      return await activeRunEntryPromise;
    }
    // Preserve named alarms, manual triggers, onboarding tests, and lifecycle runs in FIFO order
    log(`Queuing '${trigger}'${isNamedAlarm ? ` (${alarmName})` : ''} behind active run.`);
  }

  return await new Promise<AuditEntry>((resolve, reject) => {
    runQueue.push({
      trigger,
      customUserMessage,
      alarmName,
      dryRun: options?.dryRun,
      resolve,
      reject,
    });
    void processRunQueue();
  });
}

async function executeRun(
  trigger: AuditEntry['trigger'],
  customUserMessage?: string,
  alarmName?: string,
  options?: { dryRun?: boolean },
): Promise<AuditEntry> {
  const isDryRun = Boolean(options?.dryRun);
  if (isDryRun) {
    setChromeBridgeDryRun(true);
  }
  const runId = newRunId();
  setCurrentRunId(runId);
  const startedAt = Date.now();
  const runToken = {};
  const abortController = new AbortController();
  registerActiveRun(runToken, { runId, startedAt, trigger, abortController });

  let keepalive: ReturnType<typeof startServiceWorkerKeepalive> | null = null;
  let streamLogger: ReturnType<typeof createRunStreamLogger> | null = null;
  let cfgProvider: Provider = 'google';
  let cfgModel = '';
  const toolCalls: AuditToolCall[] = [];
  let tokens = { input: 0, output: 0, estimatedCost: 0 };

  try {
    const cfg = await getConfig();
    cfgProvider = cfg.provider;
    cfgModel = cfg.model;
    const apiKey = activeKey(cfg);

    if (!apiKey) {
      const entry: AuditEntry = {
        runId,
        startedAt,
        finishedAt: Date.now(),
        trigger,
        status: 'skipped',
        provider: cfg.provider,
        model: cfg.model,
        summary: `skipped: no ${cfg.provider} API key configured (open the options page to set one)`,
        toolCalls: [],
        tokens: { input: 0, output: 0, estimatedCost: 0 },
      };
      await writeAudit(entry);
      void emitAgentLog(
        {
          runId,
          channel: 'error',
          title: `Run skipped: No ${cfg.provider} API key configured`,
          body: 'Please open extension settings to configure an API key.',
        },
        'Missing API key',
      );
      return entry;
    }

    if (trigger === 'event') {
      const cb = await checkEventRunCircuitBreaker({ maxRuns: 12, windowMs: 5 * 60_000 });
      if (!cb.allowed) {
        const retrySec = Math.ceil(cb.retryAfterMs / 1000);
        const msg = `Event run rate-limited (${cb.recentCount} event runs in 5m; retry in ~${retrySec}s). Queued events preserved.`;
        log(msg);
        void emitAgentLog(
          {
            runId,
            channel: 'error',
            title: 'Event storm circuit breaker active',
            body: msg,
          },
          'Rate-limited',
        );
        const skippedEntry: AuditEntry = {
          runId,
          startedAt,
          finishedAt: Date.now(),
          trigger,
          status: 'skipped',
          provider: cfg.provider,
          model: cfg.model,
          summary: msg,
          toolCalls: [],
          tokens: { input: 0, output: 0, estimatedCost: 0 },
        };
        await writeAudit(skippedEntry);
        return skippedEntry;
      }
    }

    if (shouldRecordScheduledRun(trigger, alarmName)) {
      void chrome.storage.local.set({ [LAST_SCHEDULED_RUN_KEY]: startedAt }).catch(() => {});
    }

    keepalive = startServiceWorkerKeepalive(abortController);
    const basePrompt = await loadPrompt();
    const scopingText = customUserMessage ? `${basePrompt}\n${customUserMessage}` : basePrompt;
    const [rawCustomTools, rawCodeModeTools] = await Promise.all([
      buildToolSet(scopingText),
      buildCodeModeToolSet(scopingText),
    ]);
    const customTools = isDryRun ? wrapToolsForDryRun(rawCustomTools) : rawCustomTools;
    const codeModeTools = isDryRun ? wrapToolsForDryRun(rawCodeModeTools) : rawCodeModeTools;
    const agentTools = toPiAgentTools(customTools);
    // Pass scoped tools (not all 70+) into the system prompt to avoid token bloat
    const codeModePrompt = await buildRuntimeCodeModePrompt(customTools);
    const prompt = codeModePrompt ? `${basePrompt}\n\n${codeModePrompt}` : basePrompt;
    const pendingByCallId = new Map<string, { at: number; args: unknown }>();

    setActiveRunToolContext({
      runId,
      tools: codeModeTools,
      recordToolCall: (call) => toolCalls.push(call),
      signal: abortController.signal,
    });

    streamLogger = createRunStreamLogger(runId);
    const { userMessage, contextSummary } = await composeUserMessage(
      trigger,
      customUserMessage,
      basePrompt,
      { dryRun: isDryRun, cfg },
    );
    updateActiveRunContext(runToken, contextSummary);

    const hooks: PiAgentHooks = {
      onStepStart: async (event) => {
        if (abortController.signal.aborted) {
          throw new Error('Run stopped by user');
        }
        streamLogger?.setStep(event.step);
        const stepTitle = `Step ${event.step + 1} (${event.tokensSoFar} tokens)`;
        const stepBody = undefined;

        void emitAgentLog(
          {
            runId,
            channel: 'step-start',
            step: event.step,
            title: stepTitle,
            body: stepBody,
            data: { ...event, contextSummary },
          },
          stepTitle,
        );
      },
      onPreToolUse: async (event) => {
        if (abortController.signal.aborted) {
          throw new Error('Run stopped by user');
        }
        recordToolMutationFromCall(event.toolName, event.args);
        streamLogger?.flush();
        pendingByCallId.set(event.toolCallId, { at: Date.now(), args: event.args });
        void emitAgentLog(
          {
            runId,
            channel: 'tool-call',
            step: event.step,
            title: `Calling tool: ${event.toolName}`,
            data: event.args,
          },
          `Executing ${event.toolName}...`,
        );
        return { decision: 'allow' };
      },
      onPostToolUse: async (event) => {
        streamLogger?.flush();
        const pending = pendingByCallId.get(event.toolCallId);
        pendingByCallId.delete(event.toolCallId);
        const callArgs = event.args !== undefined ? event.args : pending?.args;
        recordToolMutationFromCall(event.toolName, callArgs, event.result);
        toolCalls.push({
          at: pending?.at ?? Date.now(),
          name: event.toolName,
          args: callArgs,
          durationMs: event.durationMs,
          result: event.result,
        });
        void emitAgentLog(
          {
            runId,
            channel: 'tool-result',
            step: event.step,
            title: `Tool completed: ${event.toolName} (${event.durationMs}ms)`,
            data: event.result,
            durationMs: event.durationMs,
          },
          `Completed ${event.toolName}`,
        );
      },
      onUsage: async (record) => {
        tokens.input += record.inputTokens;
        tokens.output += record.outputTokens;
        tokens.estimatedCost += record.estimatedCost;
        void emitAgentLog({
          runId,
          channel: 'usage',
          title: `Usage: +${record.inputTokens} in / +${record.outputTokens} out ($${record.estimatedCost.toFixed(4)})`,
          data: record,
        });
      },
      onComplete: async (event) => {
        streamLogger?.flush();
        const totalTokens = (event.usage?.totalInputTokens ?? 0) + (event.usage?.totalOutputTokens ?? 0);
        void emitAgentLog(
          {
            runId,
            channel: 'run-complete',
            title: `Run complete in ${event.totalSteps} steps (${totalTokens} tokens)`,
            body: event.result,
            data: event.usage,
          },
          'Complete',
        );
      },
    };

    const startTitle = `${isDryRun ? '[DRY-RUN] ' : ''}Agent run started (${trigger})`;
    const startBody = `Model: ${cfg.model} (${cfg.provider})${isDryRun ? ' — Dry-Run mode active (mutating chrome.* calls simulated)' : ''}`;

    void emitAgentLog(
      {
        runId,
        channel: 'run-start',
        title: startTitle,
        body: startBody,
        data: { trigger, provider: cfg.provider, model: cfg.model, dryRun: isDryRun, contextSummary },
      },
      startTitle,
    );

    const models = createExtensionModels({
      getEnabledProviderTools: (provider) =>
        getEnabledProviderToolNames(provider, cfg.disabledProviderTools),
      onGoogleNativeData: streamLogger.onGoogleNativeData,
    });
    const model = resolveExtensionModel(models, cfg.provider, cfg.model);
    void emitAgentLog({
      runId,
      channel: 'user-prompt',
      title: `User prompt (${userMessage.length} chars)`,
      body: userMessage,
    });

    const result = await runPiAgentLoop({
      models,
      model,
      apiKey,
      systemPrompt: prompt,
      userMessage,
      tools: agentTools,
      maxIterations: 12,
      signal: abortController.signal,
      onPayload: streamLogger.onPayload,
      hooks,
      onAgentEvent: streamLogger.onAgentEvent,
    });

    if (tokens.estimatedCost === 0 && result.usage) {
      tokens = {
        input: result.usage.totalInputTokens,
        output: result.usage.totalOutputTokens,
        estimatedCost:
          result.usage.totalCost ||
          estimateFallbackCost(
            cfg.model,
            result.usage.totalInputTokens,
            result.usage.totalOutputTokens,
          ) ||
          0,
      };
    }

    const entry: AuditEntry = {
      runId,
      startedAt,
      finishedAt: Date.now(),
      trigger,
      status: 'ok',
      provider: cfg.provider,
      model: cfg.model,
      summary:
        (result.text || '').slice(0, 200) ||
        (result.hitMaxIterations ? `(reached max iterations: ${result.steps} steps)` : '(no output)'),
      finalText: result.text,
      steps: result.steps,
      toolCalls,
      tokens,
    };
    await writeAudit(entry);
    log('run complete:', { runId, steps: entry.steps, toolCalls: entry.toolCalls.length, cost: entry.tokens.estimatedCost });
    return entry;
  } catch (err) {
    streamLogger?.flush();
    const didTimeout = keepalive?.timedOut() ?? false;
    const isAborted =
      !didTimeout &&
      (abortController.signal.aborted ||
        (err instanceof Error && (err.name === 'AbortError' || err.message.includes('stopped by user'))));
    const errorMsg = didTimeout
      ? 'Run exceeded 4.5-minute MV3 service worker time limit'
      : isAborted
        ? 'Run stopped by user'
        : err instanceof Error
          ? err.message
          : String(err);
    void emitAgentLog(
      {
        runId,
        channel: 'error',
        title: isAborted ? 'Run stopped by user' : `Run error: ${errorMsg}`,
        body: err instanceof Error ? err.stack : undefined,
      },
      isAborted ? 'Stopped' : 'Failed',
    );
    const entry: AuditEntry = {
      runId,
      startedAt,
      finishedAt: Date.now(),
      trigger,
      status: isAborted ? 'stopped' : 'error',
      provider: cfgProvider,
      model: cfgModel,
      summary: errorMsg,
      error: err instanceof Error ? err.stack ?? err.message : String(err),
      toolCalls,
      tokens,
    };
    await writeAudit(entry);
    log('run failed:', err);
    return entry;
  } finally {
    if (isDryRun) {
      setChromeBridgeDryRun(false);
    }
    keepalive?.stop();
    unregisterActiveRun(runToken);
    void reconcileStaleRunStatus();
    clearActiveRunToolContext();
  }
}

async function restoreTabSnapshot(): Promise<{ ok: boolean; restoredTabs: number; error?: string }> {
  try {
    const stored = await chrome.storage.local.get(['activeUndoToast', 'lastSortSnapshot']);
    type TabGroupColor = chrome.tabGroups.Color;
    interface StoredSnapshot {
      tabs?: Array<{ id: number; groupId: number; index: number; windowId: number }>;
      groups?: Array<{ id: number; title?: string; color?: TabGroupColor; collapsed?: boolean }>;
    }
    const toast = stored.activeUndoToast as { snapshot?: StoredSnapshot } | undefined;
    const snapshot = (toast?.snapshot || stored.lastSortSnapshot) as StoredSnapshot | undefined;

    if (!snapshot || !Array.isArray(snapshot.tabs)) {
      return { ok: false, restoredTabs: 0, error: 'No sort snapshot found to restore' };
    }

    const tabs = snapshot.tabs;
    const ungroupTabIds: number[] = [];
    const groupMap = new Map<number, { tabIds: number[]; windowId?: number }>();

    for (const t of tabs) {
      if (t.groupId === -1 || t.groupId === undefined) {
        ungroupTabIds.push(t.id);
      } else {
        const entry = groupMap.get(t.groupId) || { tabIds: [], windowId: t.windowId };
        entry.tabIds.push(t.id);
        groupMap.set(t.groupId, entry);
      }
    }

    if (ungroupTabIds.length > 0) {
      try {
        await chrome.tabs.ungroup(ungroupTabIds as [number, ...number[]]);
      } catch {
        // some tabs might have closed
      }
    }

    const groupMeta = snapshot.groups || [];
    const metaById = new Map<number, { title?: string; color?: TabGroupColor; collapsed?: boolean }>();
    for (const g of groupMeta) {
      metaById.set(g.id, g);
    }

    const restoredMeta: Array<{ groupId: number; meta: { title?: string; color?: TabGroupColor; collapsed?: boolean } }> = [];

    for (const [oldGroupId, groupInfo] of groupMap.entries()) {
      if (groupInfo.tabIds.length === 0) continue;
      try {
        const createProps = groupInfo.windowId !== undefined ? { windowId: groupInfo.windowId } : undefined;
        const newGroupId = await chrome.tabs.group({
          tabIds: groupInfo.tabIds as [number, ...number[]],
          createProperties: createProps,
        } as any);
        const meta = metaById.get(oldGroupId);
        if (meta) {
          restoredMeta.push({ groupId: newGroupId, meta });
        }
      } catch {
        // ignore
      }
    }

    // Restore exact tab index positions per window BEFORE applying collapsed states,
    // because chrome.tabs.move expands collapsed groups
    const sortedTabs = [...tabs].sort((a, b) => a.index - b.index);
    for (const t of sortedTabs) {
      try {
        await chrome.tabs.move(t.id, { index: t.index });
      } catch {
        // ignore
      }
    }

    // Apply metadata & collapsed state last so groups remain strictly collapsed
    for (const item of restoredMeta) {
      try {
        await chrome.tabGroups.update(item.groupId, {
          title: item.meta.title,
          color: item.meta.color,
          collapsed: item.meta.collapsed,
        });
      } catch {
        // ignore
      }
    }

    // Clear active toast & snapshot & reset badge
    await chrome.storage.local.remove(['activeUndoToast', 'lastSortSnapshot']);
    try {
      await chrome.action.setBadgeText({ text: '' });
      await chrome.action.setTitle({ title: chrome.runtime.getManifest().name });
    } catch {
      // ignore
    }

    // Broadcast instant update to open views
    try {
      chrome.runtime.sendMessage({ type: 'action-history-updated' }).catch(() => {});
    } catch {
      // ignore
    }

    return { ok: true, restoredTabs: tabs.length };
  } catch (err) {
    return { ok: false, restoredTabs: 0, error: (err as Error).message };
  }
}

function shouldPreInjectTabContext(
  trigger: AuditEntry['trigger'],
  basePrompt?: string,
  customUserMessage?: string,
): boolean {
  // Never dump 50-100 tabs during lifecycle install/update bootstrap runs
  if (trigger === 'install' || trigger === 'update') {
    return false;
  }
  const combined = `${basePrompt || ''}\n${customUserMessage || ''}`;
  if (!combined.trim()) return true;
  // Strip ```ui ... ``` blocks so UI labels alone don't force tab dumps
  const stripped = combined.replace(/```ui[\s\S]*?```/gi, '');
  if (customUserMessage && /omnibox/i.test(customUserMessage) && !/\b(tabs?|groups?|windows?)\b/i.test(customUserMessage)) {
    return false;
  }
  return /\b(tab_list|tab_group|tab_close|tab_move|tab_pin|tab_mute|chrome\.tabs|chrome\.tabGroups|chrome\.windows|open tabs|browser tabs|all tabs|tab group|workspace_diagnostic)\b/i.test(
    stripped,
  );
}

async function composeUserMessage(
  trigger: AuditEntry['trigger'],
  customUserMessage?: string,
  basePrompt?: string,
  options?: { dryRun?: boolean; cfg?: Config },
): Promise<{ userMessage: string; contextSummary: RunContextSummary }> {
  const cfg = options?.cfg ?? (await getConfig());

  const bootstrapHint =
    trigger === 'install'
      ? 'The extension was just installed. Perform any one-time bootstrap steps (create context menus, seed default state in storage, etc.) — idempotent by design.'
      : trigger === 'update'
        ? 'The extension was just updated. Re-assert any state that new prompt logic requires (context menus, default storage keys, etc.) — skip anything already present.'
        : trigger === 'startup'
          ? 'The browser just started. Re-check any state you rely on (context menus will have survived, but storage is your source of truth); drain queued events below.'
          : null;

  const shouldDrainEvents =
    !options?.dryRun &&
    (trigger === 'event' ||
      trigger === 'alarm' ||
      trigger === 'startup' ||
      (trigger === 'manual' && !customUserMessage));
  const { events, remainingCount } = shouldDrainEvents
    ? await drainEventsBatch(MAX_EVENTS_PER_BATCH)
    : { events: [], remainingCount: 0 };

  const parts: string[] = [];
  if (customUserMessage) {
    parts.push(customUserMessage);
  } else if (bootstrapHint) {
    parts.push(bootstrapHint);
  }

  const contextSummary: RunContextSummary = {
    actionLabel: customUserMessage,
  };

  // Inject local time context so schedule/focus-hours prompts never confuse UTC and local time
  const nowDate = new Date();
  const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const localHHMM = `${String(nowDate.getHours()).padStart(2, '0')}:${String(nowDate.getMinutes()).padStart(2, '0')}`;
  const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'local';
  parts.push(
    `Current local time: ${dayNames[nowDate.getDay()]} ${nowDate.getFullYear()}-${String(nowDate.getMonth() + 1).padStart(2, '0')}-${String(nowDate.getDate()).padStart(2, '0')} ${localHHMM} (dayOfWeek=${nowDate.getDay()}, timezone=${localTz}, epochMs=${nowDate.getTime()})`,
  );

  // Inject user-configured agent settings if declared (honoring agentSettings.storageKey #26)
  if (cfg.agentSettings?.fields && cfg.agentSettings.fields.length > 0) {
    const userValues = await readAgentSettingsValues(cfg.agentSettings);
    const effective: Record<string, unknown> = {};
    for (const field of cfg.agentSettings.fields) {
      effective[field.id] = userValues[field.id] !== undefined ? userValues[field.id] : field.default;
    }
    parts.push(`Current user-configured agent settings:\n\`\`\`json\n${JSON.stringify(effective, null, 2)}\n\`\`\``);
  }

  // Pre-inject live open tabs and groups (checking both manifest and runtime-granted optional permissions)
  const activePerms = new Set<string>(chrome.runtime.getManifest().permissions ?? []);
  try {
    const runtimePerms = await new Promise<string[]>((resolve) => {
      if (!chrome.permissions?.getAll) return resolve([]);
      chrome.permissions.getAll((p) => resolve(p?.permissions ?? []));
    });
    for (const rp of runtimePerms) activePerms.add(rp);
  } catch {
    // ignore
  }

  const injectTabs = shouldPreInjectTabContext(trigger, basePrompt, customUserMessage);
  if (injectTabs && activePerms.has('tabs') && chrome.tabs?.query) {
    try {
      const allTabs = await chrome.tabs.query({});
      const trimQueryStrings = allTabs.length > 20;
      const compactTabs = allTabs.map((t) => {
        const urlStr = t.url || t.pendingUrl || '';
        let domain = '';
        let canScript = false;
        let compactUrl = urlStr;
        try {
          const u = new URL(urlStr);
          domain = u.hostname.toLowerCase().replace(/^www\./i, '');
          canScript = (u.protocol === 'http:' || u.protocol === 'https:') && !domain.includes('chromewebstore') && !t.discarded;
          if (trimQueryStrings && !t.active && (u.search || u.hash)) {
            compactUrl = `${u.origin}${u.pathname}`;
          }
        } catch {}
        return {
          id: t.id,
          windowId: t.windowId,
          index: t.index,
          groupId: t.groupId ?? -1,
          pinned: t.pinned ?? false,
          active: t.active ?? false,
          audible: t.audible ?? false,
          ...(t.incognito ? { incognito: true } : {}),
          ...(t.openerTabId !== undefined ? { openerTabId: t.openerTabId } : {}),
          ...(typeof t.lastAccessed === 'number' ? { lastAccessed: Math.round(t.lastAccessed) } : {}),
          domain,
          title: sanitizeUntrustedText(t.title ?? '', 120),
          url: sanitizeUntrustedText(compactUrl, trimQueryStrings ? 140 : 200),
          canScript,
        };
      });
      const urlTrimNote = trimQueryStrings
        ? ' (query/hash stripped on inactive tabs to save tokens; use tab_list or chrome.tabs.get for full URLs)'
        : '';
      const browserStateChunks: string[] = [
        `Current open browser tabs (${compactTabs.length})${urlTrimNote}:\n\`\`\`json\n${JSON.stringify(compactTabs)}\n\`\`\``,
      ];

      contextSummary.tabCount = compactTabs.length;
      contextSummary.ungroupedCount = compactTabs.filter((t) => !t.pinned && (t.groupId === -1 || t.groupId === undefined)).length;
      contextSummary.sampleDomains = Array.from(new Set(compactTabs.map((t) => t.domain).filter(Boolean))).slice(0, 4);

      if (activePerms.has('tabGroups') && chrome.tabGroups?.query) {
        const groupCounts = new Map<number, number>();
        for (const t of compactTabs) {
          if (t.groupId !== undefined && t.groupId !== -1) {
            groupCounts.set(t.groupId, (groupCounts.get(t.groupId) ?? 0) + 1);
          }
        }
        const allGroups = await chrome.tabGroups.query({});
        const compactGroups = allGroups.map((g) => ({
          id: g.id,
          windowId: g.windowId,
          title: sanitizeUntrustedText(g.title || '', 80),
          color: g.color,
          collapsed: g.collapsed,
          tabCount: groupCounts.get(g.id) ?? 0,
        }));
        browserStateChunks.push(
          `Current tab groups (${compactGroups.length}):\n\`\`\`json\n${JSON.stringify(compactGroups)}\n\`\`\``,
        );
        contextSummary.groupCount = compactGroups.length;
      }

      parts.push(wrapUntrustedBrowserData('open_tabs_and_groups', browserStateChunks.join('\n\n')));
    } catch {
      // ignore
    }
  }

  if (events.length > 0) {
    const lines = events
      .map(
        (e) =>
          `  - ${new Date(e.at).toISOString()} [${e.source}] ${sanitizeUntrustedText(JSON.stringify(e.payload), 500)}`,
      )
      .join('\n');
    const remainingNote =
      remainingCount > 0
        ? `\n  (+${remainingCount} more queued events preserved for the next run)`
        : '';
    if (remainingCount > 0 && !options?.dryRun) {
      pendingEventRetrigger = true;
    }
    parts.push(
      `Chrome events have fired since your last run. Decide what, if anything, to act on.\n\n${wrapUntrustedBrowserData('chrome_events', `${lines}${remainingNote}`)}`,
    );
  } else if (bootstrapHint) {
    parts.push('No queued events.');
  }

  const userMessage = parts.length === 0 ? 'Begin your scheduled run now.' : parts.join('\n\n');
  return { userMessage, contextSummary };
}

/**
 * Safely validates provider credentials and model reachability (#17):
 * - Does NOT mutate chrome.storage.local
 * - Does NOT run prompt.md or expose any browser tools
 * - Does NOT touch active runs or drain the event queue
 */
async function testProvider(patch: Partial<Config>): Promise<AuditEntry> {
  const runId = newRunId();
  const startedAt = Date.now();
  const base = await getConfig();
  const baseStaticCfg = await getStaticConfig();
  let staticCfg: StaticConfig = baseStaticCfg;
  if (baseStaticCfg.ui?.showStudio === true) {
    try {
      const overrideRes = await chrome.storage.local.get('studioLiveOverride');
      const liveOverride = overrideRes.studioLiveOverride as StudioLiveOverride | undefined;
      if (liveOverride?.enabled && liveOverride.config) {
        staticCfg = {
          ...baseStaticCfg,
          ...liveOverride.config,
          ui: { ...(baseStaticCfg.ui || {}), ...(liveOverride.config.ui || {}) },
          features: { ...(baseStaticCfg.features || {}), ...(liveOverride.config.features || {}) },
        };
      }
    } catch {
      // ignore
    }
  }

  const allowedProviders =
    staticCfg.providers?.allowed && staticCfg.providers.allowed.length > 0
      ? staticCfg.providers.allowed
      : (['anthropic', 'google', 'openai'] as Provider[]);

  const requestedProvider = patch?.provider;
  let effectiveProvider: Provider = base.provider;
  if (requestedProvider !== undefined) {
    if (staticCfg.providers?.lockProvider && requestedProvider !== base.provider) {
      return {
        runId,
        startedAt,
        finishedAt: Date.now(),
        trigger: 'onboarding-test',
        status: 'error',
        provider: base.provider,
        model: base.model,
        summary: `Provider '${requestedProvider}' is disallowed because provider selection is locked by extension policy.`,
        toolCalls: [],
        tokens: { input: 0, output: 0, estimatedCost: 0 },
      };
    }
    if (!allowedProviders.includes(requestedProvider)) {
      return {
        runId,
        startedAt,
        finishedAt: Date.now(),
        trigger: 'onboarding-test',
        status: 'error',
        provider: base.provider,
        model: base.model,
        summary: `Provider '${requestedProvider}' is not in the allowed providers list.`,
        toolCalls: [],
        tokens: { input: 0, output: 0, estimatedCost: 0 },
      };
    }
    effectiveProvider = requestedProvider;
  }

  const allowedModels = staticCfg.models?.allowed?.[effectiveProvider];
  const requestedModel =
    typeof patch?.model === 'string' && patch.model.trim() ? patch.model.trim() : undefined;
  let effectiveModel = base.model;
  if (requestedModel !== undefined) {
    if (staticCfg.models?.lockModel && requestedModel !== base.model) {
      return {
        runId,
        startedAt,
        finishedAt: Date.now(),
        trigger: 'onboarding-test',
        status: 'error',
        provider: effectiveProvider,
        model: base.model,
        summary: `Model '${requestedModel}' is disallowed because model selection is locked by extension policy.`,
        toolCalls: [],
        tokens: { input: 0, output: 0, estimatedCost: 0 },
      };
    }
    if (
      staticCfg.models?.allowCustomModelInput === false &&
      Array.isArray(allowedModels) &&
      allowedModels.length > 0 &&
      !allowedModels.includes(requestedModel)
    ) {
      return {
        runId,
        startedAt,
        finishedAt: Date.now(),
        trigger: 'onboarding-test',
        status: 'error',
        provider: effectiveProvider,
        model: base.model,
        summary: `Model '${requestedModel}' is not in the allowed models list for '${effectiveProvider}'.`,
        toolCalls: [],
        tokens: { input: 0, output: 0, estimatedCost: 0 },
      };
    }
    effectiveModel = requestedModel;
  }

  const cfg: Config = {
    ...base,
    provider: effectiveProvider,
    model: effectiveModel,
    keys: { ...base.keys, ...(patch?.keys ?? {}) },
  };
  const apiKey = activeKey(cfg);
  if (!apiKey) {
    return {
      runId,
      startedAt,
      finishedAt: Date.now(),
      trigger: 'onboarding-test',
      status: 'skipped',
      provider: cfg.provider,
      model: cfg.model,
      summary: `no ${cfg.provider} key to test`,
      toolCalls: [],
      tokens: { input: 0, output: 0, estimatedCost: 0 },
    };
  }

  const abortController = new AbortController();
  const timeout = setTimeout(() => abortController.abort(new Error('Connection test timed out after 20s')), 20_000);

  try {
    const models = createExtensionModels({
      getEnabledProviderTools: () => new Set(),
    });
    const model = resolveExtensionModel(models, cfg.provider, cfg.model);
    const res = await models.completeSimple(
      model,
      {
        messages: [
          {
            role: 'user',
            content: 'Reply with OK.',
            timestamp: Date.now(),
          },
        ],
      },
      {
        apiKey,
        maxTokens: 16,
        signal: abortController.signal,
      },
    );

    if (res.stopReason === 'error' || res.stopReason === 'aborted') {
      throw new Error(
        res.errorMessage ||
          (res.stopReason === 'aborted' ? 'Connection test aborted' : 'Provider error'),
      );
    }

    const responseText = res.content
      .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
      .map((b) => b.text)
      .join('')
      .trim();

    const inputTokens =
      (res.usage?.input ?? 0) +
      (res.usage?.cacheRead ?? 0) +
      (res.usage?.cacheWrite ?? 0);
    const outputTokens = res.usage?.output ?? 0;
    const estimatedCost =
      (res.usage?.cost?.total && res.usage.cost.total > 0
        ? res.usage.cost.total
        : estimateFallbackCost(cfg.model, inputTokens, outputTokens)) || 0;

    const entry: AuditEntry = {
      runId,
      startedAt,
      finishedAt: Date.now(),
      trigger: 'onboarding-test',
      status: 'ok',
      provider: cfg.provider,
      model: cfg.model,
      summary: `Connection verified (${(responseText || 'OK').slice(0, 60)})`,
      finalText: responseText,
      steps: 1,
      toolCalls: [],
      tokens: {
        input: inputTokens,
        output: outputTokens,
        estimatedCost,
      },
    };
    await writeAudit(entry);
    return entry;
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    const entry: AuditEntry = {
      runId,
      startedAt,
      finishedAt: Date.now(),
      trigger: 'onboarding-test',
      status: 'error',
      provider: cfg.provider,
      model: cfg.model,
      summary: errorMsg,
      error: err instanceof Error ? err.stack ?? err.message : String(err),
      toolCalls: [],
      tokens: { input: 0, output: 0, estimatedCost: 0 },
    };
    await writeAudit(entry);
    return entry;
  } finally {
    clearTimeout(timeout);
  }
}

const cachedBundledPrompts = new Map<string, string>();

async function loadPrompt(): Promise<string> {
  const baseStaticCfg = await getStaticConfig().catch(() => null);
  if (baseStaticCfg?.ui?.showStudio === true) {
    try {
      const stored = await chrome.storage.local.get('studioLiveOverride');
      const override = stored.studioLiveOverride as { enabled?: boolean; prompt?: string } | undefined;
      if (override?.enabled && typeof override.prompt === 'string' && override.prompt.trim().length > 0) {
        return override.prompt;
      }
    } catch {
      // fallback to configured bundled prompt
    }
  }
  const promptPath = resolvePromptPath(baseStaticCfg);
  const cached = cachedBundledPrompts.get(promptPath);
  if (cached !== undefined) {
    return cached;
  }
  const url = chrome.runtime.getURL(promptPath);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to load ${promptPath}: ${res.status}`);
  const text = await res.text();
  cachedBundledPrompts.set(promptPath, text);
  return text;
}

function log(...args: unknown[]): void {
  console.log(`[${chrome.runtime.getManifest().name}]`, ...args);
}
