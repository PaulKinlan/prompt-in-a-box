/**
 * Event dispatcher.
 *
 * At service-worker startup, this module subscribes synchronously (tick 0) to every
 * Chrome event source whose underlying API is available on `chrome.*` so Chrome MV3
 * can replay cold-wake events even for runtime-granted `optional_permissions`.
 *
 * When an event fires:
 *   1. Self-originated events caused by the agent's own tool mutations are dropped
 *      immediately (`isSelfOriginatedEvent`) to prevent feedback loops.
 *   2. Async permission/policy/prompt initialization (`initReady`) is awaited.
 *   3. During browser startup (`isInStartupCooldown`), session-restore tab storms
 *      are queued rather than firing individual immediate runs.
 *   4. If a saved `code_mode` deterministic event handler (`onEvents`) handles the
 *      event, it completes in ~30ms with 0 LLM tokens.
 *   5. Otherwise the event is written to the OPFS event queue, and if `wakeNow` is
 *      true, an agent run is triggered.
 */

import { ALL_SOURCES, IMMEDIATE_SOURCES, type EventSource } from './registry';
import { enqueueEvent } from './queue';
import { isSelfOriginatedEvent } from './mutation-guard';
import { getStaticConfig, resolvePromptPath } from '../config';
import {
  isInStartupCooldown,
  readCachedOptionalPermissions,
  syncCachedOptionalPermissions,
} from '../lifecycle';

export type FastPathEventHandler = (event: {
  at: number;
  source: string;
  payload: unknown;
}) => Promise<{ handled: boolean; scriptName?: string; result?: unknown }>;

export interface PromptEventSubscription {
  sources: Set<string>;
  subscribeAll: boolean;
}

const IMMEDIATE_SOURCE_IDS = new Set<string>(IMMEDIATE_SOURCES.map((s) => s.id));
const SAVED_SCRIPTS_KEY = '__pib_saved_scripts';

const grantedPerms = new Set<string>();
const blockedPerms = new Set<string>();
let allowedPermsList: Set<string> | null = null;
let promptTriggerSources = new Set<string>();
let promptSubscription: PromptEventSubscription = {
  sources: new Set(IMMEDIATE_SOURCE_IDS),
  subscribeAll: false,
};
let savedScriptEvents = new Set<string>();
let initReady: Promise<unknown> | null = null;
let initCompleted = false;
let lastTriggerCallback: (() => Promise<void>) | null = null;
let lastFastPathCallback: FastPathEventHandler | null = null;

const WAKEABLE_QUEUED_EVENTS = [
  'tabs.onUpdated',
  'tabs.onCreated',
  'tabs.onRemoved',
  'tabs.onAttached',
  'tabs.onDetached',
  'tabs.onMoved',
  'bookmarks.onCreated',
  'bookmarks.onChanged',
  'bookmarks.onRemoved',
  'history.onVisited',
  'downloads.onCreated',
  'downloads.onChanged',
  'webNavigation.onCompleted',
  'idle.onStateChanged',
  'readingList.onEntryAdded',
  'readingList.onEntryUpdated',
  'readingList.onEntryRemoved',
  'tabGroups.onCreated',
  'tabGroups.onUpdated',
  'tabGroups.onRemoved',
  'cookies.onChanged',
  'storage.sync.onChanged',
  'declarativeNetRequest.onRuleMatchedDebug',
  'management.onEnabled',
  'management.onDisabled',
  'management.onInstalled',
  'notifications.onClosed',
  'contentScript.message',
  'webRequest.onCompleted',
  'webRequest.onErrorOccurred',
] as const;

const HIGH_VOLUME_OPT_IN_EVENTS = new Set<string>([
  'webRequest.onCompleted',
  'webRequest.onErrorOccurred',
]);

/**
 * Inspects prompt.md text to determine which queued Chrome events should
 * immediately wake an agent run instead of waiting for the periodic alarm.
 */
export function detectPromptTriggerSources(promptText: string): Set<string> {
  const triggers = new Set<string>();
  if (!promptText) return triggers;

  // Strip declarative ```ui ... ``` JSON blocks before scanning
  const body = promptText.replace(/```ui[\s\S]*?```/gi, '');

  for (const ev of WAKEABLE_QUEUED_EVENTS) {
    const escaped = ev.replace(/\./g, '\\.');
    const headingRegex = new RegExp(`##\\s+On\\b[^\\n]*\\b${escaped}\\b`, 'i');
    if (headingRegex.test(body)) {
      triggers.add(ev);
      continue;
    }

    const mentionRegex = new RegExp(`\\b${escaped}\\b`, 'i');
    if (mentionRegex.test(body)) {
      // Do not auto-wake if the prompt only mentions reading passive queued events on periodic sweeps
      const passiveOnlyRegex = new RegExp(`get\\s+queued[^\\n]*\\b${escaped}\\b`, 'i');
      if (!passiveOnlyRegex.test(body)) {
        triggers.add(ev);
      }
    }
  }

  // Natural-language navigation trigger fallback
  if (
    !triggers.has('tabs.onUpdated') &&
    !triggers.has('webNavigation.onCompleted') &&
    /\bwhen (?:the )?user navigates to\b/i.test(body)
  ) {
    triggers.add('tabs.onUpdated');
  }

  return triggers;
}

/**
 * Inspects prompt.md text to determine which Chrome event sources should be
 * enqueued at all, preventing noisy unsubscribed browser events (e.g. tab/window
 * focus churn) from flooding unrelated prompts.
 */
export function detectPromptSubscribedEvents(promptText: string): PromptEventSubscription {
  const sources = new Set<string>(IMMEDIATE_SOURCE_IDS);
  if (!promptText) {
    return { sources, subscribeAll: false };
  }

  // Strip declarative ```ui ... ``` JSON blocks before scanning
  const body = promptText.replace(/```ui[\s\S]*?```/gi, '');

  for (const trigger of detectPromptTriggerSources(body)) {
    sources.add(trigger);
  }

  for (const src of ALL_SOURCES) {
    const escaped = src.id.replace(/\./g, '\\.');
    if (new RegExp(`\\b${escaped}\\b`, 'i').test(body)) {
      sources.add(src.id);
    }
  }

  // Explicit catch-all opt-in (only if prompt asks for all/any Chrome events)
  const subscribeAll = /\b(?:all|any)\s+(?:chrome|browser)\s+events?\b/i.test(body);

  // High-volume webRequest events are only opted in under subscribeAll when
  // `webRequest` is explicitly mentioned in prompt.md (without naming a single sub-event).
  if (subscribeAll && /\bwebRequest\b/i.test(body) && !/\bwebRequest\.on\w+/i.test(body)) {
    for (const ev of HIGH_VOLUME_OPT_IN_EVENTS) {
      sources.add(ev);
    }
  }

  return { sources, subscribeAll };
}

/**
 * Determines whether a Chrome event should be enqueued for the current prompt
 * and saved fast-path scripts.
 */
export function shouldEnqueueEvent(
  source: string,
  triggersRun: boolean,
  subscription: PromptEventSubscription,
  scriptEvents?: Set<string>,
): boolean {
  if (triggersRun || IMMEDIATE_SOURCE_IDS.has(source)) return true;
  if (subscription.sources.has(source)) return true;
  if (scriptEvents && (scriptEvents.has('*') || scriptEvents.has(source))) return true;
  if (subscription.subscribeAll && !HIGH_VOLUME_OPT_IN_EVENTS.has(source)) return true;
  return false;
}

function shouldWakeForPromptEvent(source: string, payload: unknown): boolean {
  if (!promptTriggerSources.has(source)) return false;

  const p = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;

  if (source === 'tabs.onUpdated' || source === 'webNavigation.onCompleted') {
    const url = typeof p.url === 'string' ? p.url : '';
    // Only wake on real web navigations, never on chrome://newtab/, chrome-extension://, or about:blank
    return /^https?:\/\//i.test(url);
  }

  if (source === 'tabs.onCreated' && promptTriggerSources.has('tabs.onUpdated')) {
    const url = typeof p.url === 'string' ? p.url : '';
    return /^https?:\/\//i.test(url);
  }

  return true;
}

async function refreshSavedScriptEvents(): Promise<void> {
  const next = new Set<string>();
  try {
    const stored = await chrome.storage.local.get(SAVED_SCRIPTS_KEY);
    const scripts = (stored[SAVED_SCRIPTS_KEY] || {}) as Record<string, { onEvents?: string[] }>;
    for (const entry of Object.values(scripts)) {
      if (Array.isArray(entry?.onEvents)) {
        for (const ev of entry.onEvents) {
          if (typeof ev === 'string' && ev.trim()) next.add(ev.trim());
        }
      }
    }
  } catch {
    // ignore
  }
  savedScriptEvents = next;
}

async function refreshPromptTriggers(): Promise<void> {
  try {
    let promptText = '';
    const staticCfg = await getStaticConfig().catch(() => null);
    if (staticCfg?.ui?.showStudio === true) {
      try {
        const stored = await chrome.storage.local.get('studioLiveOverride');
        const override = stored.studioLiveOverride as { enabled?: boolean; prompt?: string } | undefined;
        if (override?.enabled && typeof override.prompt === 'string' && override.prompt.trim().length > 0) {
          promptText = override.prompt;
        }
      } catch {
        // ignore
      }
    }

    if (!promptText) {
      const promptPath = resolvePromptPath(staticCfg);
      const url = chrome.runtime.getURL(promptPath);
      const res = await fetch(url);
      if (res.ok) {
        promptText = await res.text();
      }
    }

    promptTriggerSources = detectPromptTriggerSources(promptText);
    promptSubscription = detectPromptSubscribedEvents(promptText);
    await refreshSavedScriptEvents();
  } catch {
    // ignore
  }
}

function refreshSyncPerms(): void {
  grantedPerms.clear();
  for (const p of chrome.runtime.getManifest().permissions ?? []) {
    if (typeof p === 'string') grantedPerms.add(p);
  }
}

async function refreshAllPerms(): Promise<void> {
  const manifestPerms = (chrome.runtime.getManifest().permissions ?? [])
    .filter((p) => typeof p === 'string')
    .map(String);

  const authoritative = await new Promise<string[] | null>((resolve) => {
    try {
      if (!chrome.permissions?.getAll) {
        resolve(null);
        return;
      }
      chrome.permissions.getAll((p) => {
        resolve((p?.permissions ?? []).filter((perm) => typeof perm === 'string').map(String));
      });
    } catch {
      resolve(null);
    }
  });

  if (authoritative !== null) {
    grantedPerms.clear();
    for (const perm of manifestPerms) grantedPerms.add(perm);
    for (const perm of authoritative) grantedPerms.add(perm);
  } else {
    const cachedOpt = await readCachedOptionalPermissions().catch(() => []);
    for (const perm of cachedOpt) {
      grantedPerms.add(perm);
    }
  }

  void syncCachedOptionalPermissions().catch(() => {});
}

async function refreshConfigPolicy(): Promise<void> {
  try {
    const cfg = await getStaticConfig();
    blockedPerms.clear();
    if (cfg.permissions?.blocked) {
      for (const p of cfg.permissions.blocked) blockedPerms.add(p);
    }
    if (cfg.permissions?.allowed && Array.isArray(cfg.permissions.allowed)) {
      allowedPermsList = new Set(cfg.permissions.allowed);
    } else {
      allowedPermsList = null;
    }
  } catch {
    // Ignore
  }
}

// Hook into runtime permission grant/revoke events and Studio live prompt changes
try {
  chrome.permissions?.onAdded?.addListener((p) => {
    for (const perm of p.permissions ?? []) {
      if (typeof perm === 'string') grantedPerms.add(perm);
    }
    void syncCachedOptionalPermissions().catch(() => {});
    syncListeners(false);
  });
  chrome.permissions?.onRemoved?.addListener((p) => {
    for (const perm of p.permissions ?? []) {
      if (typeof perm === 'string') grantedPerms.delete(perm);
    }
    // Re-assert manifest-required permissions without clearing other granted optional permissions
    for (const reqPerm of chrome.runtime.getManifest().permissions ?? []) {
      if (typeof reqPerm === 'string') grantedPerms.add(reqPerm);
    }
    syncListeners(false);
    void (async () => {
      await refreshAllPerms();
      syncListeners(false);
    })().catch(() => {});
  });
  chrome.storage?.onChanged?.addListener((changes, areaName) => {
    if (areaName === 'local' && (changes.studioLiveOverride || changes[SAVED_SCRIPTS_KEY])) {
      const seq = ++initSeq;
      initCompleted = false;
      initReady = refreshPromptTriggers().finally(() => {
        if (seq === initSeq) {
          initCompleted = true;
          syncListeners(false);
        }
      });
    }
  });
} catch {
  // Not all runtimes support onAdded/onRemoved
}

let initSeq = 0;
const activeMap = new Map<string, { source: EventSource; unsubscribe: () => void }>();

function isPermPermitted(perm: string | null): boolean {
  if (perm === null) return true;
  if (blockedPerms.has(perm)) return false;
  if (allowedPermsList !== null && !allowedPermsList.has(perm)) return false;
  return grantedPerms.has(perm);
}

/**
 * Attaches or detaches Chrome event listeners.
 * When `optimisticTickZero` is true (synchronous SW boot before `chrome.permissions.getAll` resolves),
 * any source whose Chrome API object exists (`src.isAvailable()`) is attached synchronously so
 * Chrome MV3 can deliver cold-wake events for granted optional permissions; the callback still
 * awaits `initReady` and enforces `isPermPermitted()` before queuing or acting.
 */
function syncListeners(optimisticTickZero = false): void {
  if (!lastTriggerCallback) return;
  const trigger = lastTriggerCallback;

  for (const src of ALL_SOURCES) {
    const permitted = optimisticTickZero
      ? !src.permission || !blockedPerms.has(src.permission)
      : isPermPermitted(src.permission);
    const subscribed =
      optimisticTickZero ||
      shouldEnqueueEvent(src.id, src.triggersRun, promptSubscription, savedScriptEvents);
    const shouldSubscribe = permitted && subscribed && src.isAvailable();
    const currentlyActive = activeMap.has(src.id);

    if (shouldSubscribe && !currentlyActive) {
      try {
        const unsubscribe = src.subscribe(({ source, triggersRun, payload }) => {
          // 1. Synchronous self-mutation check so agent tool calls never feed back into events
          if (isSelfOriginatedEvent(source, payload)) {
            return;
          }

          const eventAt = Date.now();
          (async () => {
            if (!initCompleted && initReady) {
              await initReady;
            }
            if (!isPermPermitted(src.permission)) return;
            if (isSelfOriginatedEvent(source, payload)) return;

            // 2. Skip noisy unsubscribed browser events so they do not flood unrelated prompts (#23)
            if (!shouldEnqueueEvent(source, triggersRun, promptSubscription, savedScriptEvents)) {
              return;
            }

            let wakeNow = triggersRun || shouldWakeForPromptEvent(source, payload);

            // 3. Suppress individual wakes during browser session-restore startup storms
            if (wakeNow && !triggersRun && (await isInStartupCooldown())) {
              wakeNow = false;
            }

            // 4. Zero-token deterministic fast-path via saved `code_mode` event routines (`onEvents`)
            if ((wakeNow || savedScriptEvents.has(source) || savedScriptEvents.has('*')) && lastFastPathCallback) {
              try {
                const fast = await lastFastPathCallback({ at: eventAt, source, payload });
                if (fast.handled) {
                  return;
                }
              } catch {
                // Fall back to standard queue + LLM run
              }
            }

            const queued = { at: eventAt, source, triggersRun: wakeNow, payload };
            await enqueueEvent(queued);
            if (wakeNow) {
              await trigger();
            }
          })().catch((err) => {
            console.warn('[events] dispatch failed:', err);
          });
        });
        activeMap.set(src.id, { source: src, unsubscribe });
      } catch {
        // Safe no-op, no warning spam
      }
    } else if (!shouldSubscribe && currentlyActive) {
      const item = activeMap.get(src.id);
      if (item) {
        try {
          item.unsubscribe();
        } catch {
          // Ignore
        }
        activeMap.delete(src.id);
      }
    }
  }
}

export async function startEvents(
  onEventTrigger: () => Promise<void>,
  onFastPathEvent?: FastPathEventHandler,
): Promise<void> {
  lastTriggerCallback = onEventTrigger;
  if (onFastPathEvent) {
    lastFastPathCallback = onFastPathEvent;
  }
  const seq = ++initSeq;
  initCompleted = false;
  refreshSyncPerms();

  // Synchronous tick-0 registration including available optional-permission namespaces
  syncListeners(true);

  initReady = Promise.all([
    refreshAllPerms(),
    refreshConfigPolicy(),
    refreshPromptTriggers(),
  ]).catch(() => {});

  await initReady;
  if (seq !== initSeq) {
    return;
  }
  initCompleted = true;

  // Prune any listeners that weren't actually granted, policy-blocked, or unsubscribed
  syncListeners(false);
  console.log(
    '[events] active event sources:',
    activeMap.size,
    '| immediate prompt triggers:',
    Array.from(promptTriggerSources),
  );
}

export function stopEvents(): void {
  for (const [, { unsubscribe }] of activeMap) {
    try {
      unsubscribe();
    } catch {
      // Ignore
    }
  }
  activeMap.clear();
}
