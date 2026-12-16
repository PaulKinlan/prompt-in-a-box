/**
 * Service worker: schedule, wake, run the prompt, record the outcome.
 *
 * Everything the extension actually *does* is decided by prompt.md.
 * This file's responsibilities are:
 *   1. Keep an alarm alive so the SW is revived on schedule.
 *   2. When revived (or asked), load prompt.md, build the ToolSet
 *      from manifest permissions, pick the right provider, drain any
 *      queued Chrome events, and run agent-do's loop.
 *   3. Capture a full audit trail (tool calls, token usage, cost) to
 *      OPFS + a summary index in chrome.storage.
 *   4. On first install, open the options page so the user can pick
 *      a provider and paste a key.
 *   5. Subscribe to Chrome events via the events dispatcher so the
 *      agent can respond to things that happen in the browser
 *      (context-menu clicks, bookmark changes, downloads, etc.).
 */

import './zod-jitless';
import { generateText } from 'ai';
import { runAgentLoop, DEFAULT_PRICING, estimateCost } from 'agent-do';
import type { AgentHooks } from 'agent-do';

/** Extended pricing table incorporating latest verified model rates. */
const RUNTIME_PRICING: Record<string, { input: number; output: number }> = {
  ...DEFAULT_PRICING,
  'claude-fable-5-1': { input: 10.0, output: 50.0 },
  'claude-opus-5-5': { input: 4.0, output: 20.0 },
  'claude-sonnet-5-5': { input: 2.0, output: 10.0 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
  'gemini-4-argon': { input: 2.0, output: 10.0 },
  'gemini-3.8-flash': { input: 0.75, output: 3.75 },
  'gemini-3.7-flash': { input: 0.75, output: 3.75 },
  'gemini-3.6-flash': { input: 0.75, output: 3.75 },
  'gemini-3.5-flash': { input: 0.5, output: 2.5 },
  'gemini-3.5-flash-lite': { input: 0.1, output: 0.5 },
  'gemini-3.1-pro-preview': { input: 2.0, output: 10.0 },
  'gemini-3.1-flash-lite': { input: 0.25, output: 1.5 },
  'gpt-6-astra': { input: 10.0, output: 50.0 },
  'gpt-6.1-sol': { input: 2.0, output: 10.0 },
  'gpt-6-sol': { input: 2.0, output: 10.0 },
  'gpt-6-luna': { input: 0.1, output: 0.5 },
  'gpt-5.6-sol': { input: 4.0, output: 20.0 },
  'gpt-5.6': { input: 4.0, output: 20.0 },
  'gpt-5.5': { input: 5.0, output: 30.0 },
  'gpt-5.5-pro': { input: 30.0, output: 180.0 },
  'gpt-5.4-pro': { input: 30.0, output: 180.0 },
  'gpt-5.4-mini': { input: 0.75, output: 4.5 },
  'gpt-5.4-nano': { input: 0.2, output: 1.25 },
};
import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { buildToolSet } from './tools';
import { getProviderTools, filterProviderTools } from './provider-tools';
import {
  getConfig,
  getStaticConfig,
  resolvePromptPath,
  readAgentSettingsValues,
  activeKey,
  type Config,
  type Provider,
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
import { drainEventsBatch, MAX_EVENTS_PER_BATCH, peekEventCount } from './events/queue';
import { recordToolMutationFromCall } from './events/mutation-guard';
import {
  SYSTEM_ALARM_NAME,
  LAST_SCHEDULED_RUN_KEY,
  shouldRecordScheduledRun,
  shouldSkipScheduledAlarm,
} from './scheduling';
import { isAuthorizedExtensionSender, checkMessagePolicy } from './security/message-guard';
import {
  promptNeedsBootstrap,
  promptNeedsStartupRun,
  setPendingBootstrap,
  getPendingBootstrap,
  clearPendingBootstrap,
  activateStartupCooldown,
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
  handleCodeModeLog,
  buildRuntimeCodeModePrompt,
  tryRunSavedEventScripts,
} from './code-mode';
import { removeContextMenuIndex } from './tools/context-menu-list';

const ALARM_NAME = SYSTEM_ALARM_NAME;

let activeRunPromise: Promise<AuditEntry> | null = null;
let pendingEventRetrigger = false;
let eventDebounceTimer: ReturnType<typeof setTimeout> | null = null;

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
  if (eventDebounceTimer) {
    clearTimeout(eventDebounceTimer);
  }
  await new Promise<void>((resolve) => {
    eventDebounceTimer = setTimeout(() => {
      eventDebounceTimer = null;
      resolve();
    }, 350);
  });
  await run('event');
};
const fastPathEventRunner = async (ev: {
  at: number;
  source: string;
  payload: unknown;
}) => {
  return await tryRunSavedEventScripts(ev, async () => {
    const basePrompt = await loadPrompt();
    return await buildToolSet(basePrompt);
  });
};

startEvents(triggerRun, fastPathEventRunner).catch((err) => {
  console.warn('[prompt-in-a-box] events bootstrap failed:', err);
});

// ─── Popup / options RPC ───────────────────────────────────────────

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // Ignore messages targeted at the offscreen document.
  if (msg?.target === 'offscreen') return false;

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
        const userMsg = `The user has opened the dynamic UI view: '${msg.view}'. Inspect the current state of the browser, bookmarks, tabs, or whatever is relevant, and define the layout, styling, and action triggers by calling the ui_update tool.`;
        sendResponse(await run('manual', userMsg));
      } else if (msgType === 'ui-interaction') {
        const userMsg = `The user clicked UI component '${msg.componentId}' (action: '${msg.action}', payload: ${JSON.stringify(msg.payload ?? {})}). Execute the requested action immediately in a single step if possible. Do NOT call ui_update unless the prompt explicitly requires replacing the UI layout.`;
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
      } else if (msgType === 'code-mode-log') {
        sendResponse(await handleCodeModeLog(msg));
      } else if (msgType === 'studio-test-run') {
        const trigger = (msg.trigger as AuditEntry['trigger']) || 'manual';
        const userMsg = msg.customUserMessage as string | undefined;
        sendResponse(await run(trigger, userMsg));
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

async function run(
  trigger: AuditEntry['trigger'],
  customUserMessage?: string,
  alarmName?: string,
): Promise<AuditEntry> {
  if (activeRunPromise) {
    if (trigger === 'event') {
      pendingEventRetrigger = true;
    }
    if (trigger !== 'manual' && trigger !== 'onboarding-test') {
      log(`Skipping automatic trigger '${trigger}' because another run is already in progress.`);
      return await activeRunPromise;
    }
    try {
      await activeRunPromise;
    } catch {
      // ignore
    }
  }

  const exec = (async (): Promise<AuditEntry> => {
    const runId = newRunId();
    setCurrentRunId(runId);
    const startedAt = Date.now();
    const cfg = await getConfig();
    const apiKey = activeKey(cfg);

    const runToken = {};
    const abortController = new AbortController();
    registerActiveRun(runToken, { runId, startedAt, trigger, abortController });

    if (trigger === 'event') {
      const cb = await checkEventRunCircuitBreaker({ maxRuns: 12, windowMs: 5 * 60_000 });
      if (!cb.allowed) {
        unregisterActiveRun(runToken);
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

  if (!apiKey) {
    unregisterActiveRun(runToken);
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

  const keepalive = startServiceWorkerKeepalive(abortController);
  const basePrompt = await loadPrompt();
  const customTools = await buildToolSet(basePrompt);
  const providerTools = filterProviderTools(
    getProviderTools(cfg.provider, apiKey),
    cfg.disabledProviderTools,
  );
  // Merge: custom tools win on name conflict (never expected, but let's
  // be deterministic if anthropic ever ships a tool named the same as
  // one of ours).
  const tools = { ...providerTools, ...customTools };
  const codeModePrompt = await buildRuntimeCodeModePrompt(tools);
  const prompt = codeModePrompt ? `${basePrompt}\n\n${codeModePrompt}` : basePrompt;
  const toolCalls: AuditToolCall[] = [];
  const pendingByName = new Map<string, { at: number; args: unknown }>();
  let tokens = { input: 0, output: 0, estimatedCost: 0 };

  setActiveRunToolContext({
    runId,
    tools,
    recordToolCall: (call) => toolCalls.push(call),
  });

  const streamLogger = createRunStreamLogger(runId);
  const { userMessage, contextSummary } = await composeUserMessage(trigger, customUserMessage);
  updateActiveRunContext(runToken, contextSummary);

  const hooks: AgentHooks = {
    onStepStart: async (event) => {
      if (abortController.signal.aborted) {
        throw new Error('Run stopped by user');
      }
      streamLogger.setStep(event.step);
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
      streamLogger.flush();
      pendingByName.set(`${event.step}:${event.toolName}`, {
        at: Date.now(),
        args: event.args,
      });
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
      streamLogger.flush();
      const key = `${event.step}:${event.toolName}`;
      const pending = pendingByName.get(key);
      pendingByName.delete(key);
      recordToolMutationFromCall(event.toolName, pending?.args ?? event.args, event.result);
      toolCalls.push({
        at: pending?.at ?? Date.now(),
        name: event.toolName,
        args: pending?.args ?? event.args,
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
      streamLogger.flush();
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

  try {
    const startTitle = `Agent run started (${trigger})`;
    const startBody = `Model: ${cfg.model} (${cfg.provider})`;

    void emitAgentLog(
      {
        runId,
        channel: 'run-start',
        title: startTitle,
        body: startBody,
        data: { trigger, provider: cfg.provider, model: cfg.model, contextSummary },
      },
      startTitle,
    );

    const model = pickModel(cfg.provider, cfg.model, apiKey, abortController.signal);
    void emitAgentLog({
      runId,
      channel: 'user-prompt',
      title: `User prompt (${userMessage.length} chars)`,
      body: userMessage,
    });

    const manifest = chrome.runtime.getManifest();
    const result = await runAgentLoop(
      {
        id: manifest.name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
        name: manifest.name,
        model,
        systemPrompt: prompt,
        tools,
        maxIterations: 12,
        hooks,
        usage: { enabled: true, pricing: RUNTIME_PRICING },
        debug: {
          all: true,
          traceResponseParts: true,
          maxBodyBytes: 64 * 1024,
          sink: streamLogger.onDebugEvent,
        },
      },
      userMessage,
    );

    if (tokens.estimatedCost === 0 && result.usage) {
      tokens = {
        input: result.usage.totalInputTokens,
        output: result.usage.totalOutputTokens,
        estimatedCost:
          result.usage.totalCost ||
          estimateCost(
            cfg.model,
            result.usage.totalInputTokens,
            result.usage.totalOutputTokens,
            RUNTIME_PRICING,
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
      summary: (result.text || '').slice(0, 200) || '(no output)',
      finalText: result.text,
      steps: result.steps,
      toolCalls,
      tokens,
    };
    await writeAudit(entry);
    log('run complete:', { runId, steps: entry.steps, toolCalls: entry.toolCalls.length, cost: entry.tokens.estimatedCost });
    return entry;
  } catch (err) {
    streamLogger.flush();
    const didTimeout = keepalive.timedOut();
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
      provider: cfg.provider,
      model: cfg.model,
      summary: errorMsg,
      error: err instanceof Error ? err.stack ?? err.message : String(err),
      toolCalls,
      tokens,
    };
    await writeAudit(entry);
    log('run failed:', err);
    return entry;
  } finally {
    keepalive.stop();
    unregisterActiveRun(runToken);
    void reconcileStaleRunStatus();
    clearActiveRunToolContext();
  }
  })();

  activeRunPromise = exec;
  try {
    return await exec;
  } finally {
    activeRunPromise = null;
    if (pendingEventRetrigger) {
      pendingEventRetrigger = false;
      void peekEventCount().then((count) => {
        if (count > 0) {
          void run('event');
        }
      });
    }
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

async function composeUserMessage(
  trigger: AuditEntry['trigger'],
  customUserMessage?: string,
): Promise<{ userMessage: string; contextSummary: RunContextSummary }> {
  const cfg = await getConfig();

  const bootstrapHint =
    trigger === 'install'
      ? 'The extension was just installed. Perform any one-time bootstrap steps (create context menus, seed default state in storage, etc.) — idempotent by design.'
      : trigger === 'update'
        ? 'The extension was just updated. Re-assert any state that new prompt logic requires (context menus, default storage keys, etc.) — skip anything already present.'
        : trigger === 'startup'
          ? 'The browser just started. Re-check any state you rely on (context menus will have survived, but storage is your source of truth); drain queued events below.'
          : null;

  const shouldDrainEvents =
    trigger === 'event' ||
    trigger === 'alarm' ||
    trigger === 'startup' ||
    (trigger === 'manual' && !customUserMessage);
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

  if (activePerms.has('tabs') && chrome.tabs?.query) {
    try {
      const allTabs = await chrome.tabs.query({});
      const compactTabs = allTabs.map((t) => {
        const urlStr = t.url || t.pendingUrl || '';
        let domain = '';
        let canScript = false;
        try {
          const u = new URL(urlStr);
          domain = u.hostname.toLowerCase().replace(/^www\./i, '');
          canScript = (u.protocol === 'http:' || u.protocol === 'https:') && !domain.includes('chromewebstore') && !t.discarded;
        } catch {}
        return {
          id: t.id,
          windowId: t.windowId,
          groupId: t.groupId ?? -1,
          pinned: t.pinned ?? false,
          active: t.active ?? false,
          domain,
          title: sanitizeUntrustedText(t.title ?? '', 120),
          url: sanitizeUntrustedText(urlStr, 200),
          canScript,
        };
      });
      const browserStateChunks: string[] = [
        `Current open browser tabs (${compactTabs.length}):\n\`\`\`json\n${JSON.stringify(compactTabs)}\n\`\`\``,
      ];

      contextSummary.tabCount = compactTabs.length;
      contextSummary.ungroupedCount = compactTabs.filter((t) => !t.pinned && (t.groupId === -1 || t.groupId === undefined)).length;
      contextSummary.sampleDomains = Array.from(new Set(compactTabs.map((t) => t.domain).filter(Boolean))).slice(0, 4);

      if (activePerms.has('tabGroups') && chrome.tabGroups?.query) {
        const allGroups = await chrome.tabGroups.query({});
        const compactGroups = allGroups.map((g) => ({
          id: g.id,
          windowId: g.windowId,
          title: sanitizeUntrustedText(g.title || '', 80),
          color: g.color,
          collapsed: g.collapsed,
          tabCount: compactTabs.filter((t) => t.groupId === g.id).length,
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
  const cfg: Config = {
    ...base,
    ...patch,
    keys: { ...base.keys, ...(patch.keys ?? {}) },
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
    const model = pickModel(cfg.provider, cfg.model, apiKey, abortController.signal);
    const result = await generateText({
      model: model as unknown as Parameters<typeof generateText>[0]['model'],
      prompt: 'Reply with OK.',
      maxOutputTokens: 16,
      abortSignal: abortController.signal,
    });

    const inputTokens = result.usage?.inputTokens ?? 0;
    const outputTokens = result.usage?.outputTokens ?? 0;
    const estimatedCost =
      estimateCost(cfg.model, inputTokens, outputTokens, RUNTIME_PRICING) || 0;

    const entry: AuditEntry = {
      runId,
      startedAt,
      finishedAt: Date.now(),
      trigger: 'onboarding-test',
      status: 'ok',
      provider: cfg.provider,
      model: cfg.model,
      summary: `Connection verified (${(result.text || 'OK').trim().slice(0, 60)})`,
      finalText: result.text,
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

// ─── Provider wiring ───────────────────────────────────────────────

function pickModel(provider: Provider, modelId: string, apiKey: string, abortSignal?: AbortSignal) {
  const customFetch = abortSignal
    ? (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.signal) {
          const combined = (AbortSignal as any).any
            ? (AbortSignal as any).any([init.signal, abortSignal])
            : init.signal;
          return fetch(input, { ...init, signal: combined });
        }
        return fetch(input, { ...init, signal: abortSignal });
      }
    : undefined;

  switch (provider) {
    case 'anthropic': {
      const p = createAnthropic({
        apiKey,
        headers: { 'anthropic-dangerous-direct-browser-access': 'true' },
        fetch: customFetch,
      });
      return p(modelId) as unknown as Parameters<typeof runAgentLoop>[0]['model'];
    }
    case 'google': {
      const p = createGoogleGenerativeAI({ apiKey, fetch: customFetch });
      return p(modelId) as unknown as Parameters<typeof runAgentLoop>[0]['model'];
    }
    case 'openai': {
      const p = createOpenAI({ apiKey, fetch: customFetch });
      return p(modelId) as unknown as Parameters<typeof runAgentLoop>[0]['model'];
    }
  }
}

async function loadPrompt(): Promise<string> {
  try {
    const stored = await chrome.storage.local.get('studioLiveOverride');
    const override = stored.studioLiveOverride as { enabled?: boolean; prompt?: string } | undefined;
    if (override?.enabled && typeof override.prompt === 'string' && override.prompt.trim().length > 0) {
      return override.prompt;
    }
  } catch {
    // fallback to configured bundled prompt
  }
  const staticCfg = await getStaticConfig().catch(() => null);
  const promptPath = resolvePromptPath(staticCfg);
  const url = chrome.runtime.getURL(promptPath);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to load ${promptPath}: ${res.status}`);
  return await res.text();
}

function log(...args: unknown[]): void {
  console.log(`[${chrome.runtime.getManifest().name}]`, ...args);
}
