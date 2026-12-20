/**
 * Structured pi-agent Console Logger & Real-Time Telemetry Broadcaster
 *
 * Provides real-time console logging and live visual telemetry for everything
 * the Pi agent runtime is doing during a run — system prompt, user prompt,
 * reasoning/thinking, step start, tool arguments, tool outputs, token usage,
 * native provider tool telemetry, and completion.
 *
 * Broadcasts events so open Popup, Side Panel, and Options views mirror the exact
 * same logs in their DevTools console and display a live visual activity drawer.
 */

import type { AgentEvent } from '@earendil-works/pi-agent-core';
import type { Api, AssistantMessage, Model } from '@earendil-works/pi-ai';
import type { GoogleNativeTurnData } from './provider-tools';
import { withKeyLock } from './storage/mutex';

export type AgentLogChannel =
  | 'run-start'
  | 'system-prompt'
  | 'user-prompt'
  | 'step-start'
  | 'request'
  | 'messages'
  | 'reasoning'
  | 'assistant'
  | 'tool-call'
  | 'tool-result'
  | 'usage'
  | 'run-complete'
  | 'error';

export interface AgentLogEvent {
  id: string;
  runId: string;
  timestamp: number;
  channel: AgentLogChannel;
  step?: number;
  title: string;
  body?: string;
  data?: unknown;
  durationMs?: number;
}

export interface RunContextSummary {
  tabCount?: number;
  ungroupedCount?: number;
  groupCount?: number;
  sampleDomains?: string[];
  actionLabel?: string;
}

export interface ActiveRunMeta {
  runId: string;
  startedAt: number;
  trigger: string;
  abortController: AbortController;
  contextSummary?: RunContextSummary;
}

export interface RunLiveStatus {
  active: boolean;
  runId: string;
  trigger?: string;
  step?: number;
  statusText: string;
  updatedAt: number;
  contextSummary?: RunContextSummary;
}

const LIVE_LOGS_KEY = '__pib_live_logs';
const RUN_STATUS_KEY = '__pib_run_status';
const MAX_LOGS = 120;
const MAX_LOG_BODY_CHARS = 3000;
const MAX_LOG_DATA_JSON_CHARS = 3000;
const LOGGER_STORAGE_LOCK = 'logger_storage';

function clipLogText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const suffix = `… [truncated ${text.length - maxChars} chars]`;
  const keep = Math.max(0, maxChars - suffix.length);
  return text.slice(0, keep) + suffix;
}

function summarizeLogData(channel: AgentLogChannel, data: unknown): unknown {
  if (data === undefined || data === null) return data;

  if (channel === 'messages') {
    if (Array.isArray(data)) {
      const roles = data
        .slice(0, 20)
        .map((m) => (m && typeof m === 'object' && 'role' in m ? String((m as { role?: unknown }).role) : 'unknown'));
      return {
        omitted: true,
        messageCount: data.length,
        roles,
      };
    }
    if (typeof data === 'object' && 'messages' in data && Array.isArray((data as { messages?: unknown }).messages)) {
      const msgs = (data as { messages: unknown[] }).messages;
      return {
        ...(data as Record<string, unknown>),
        messages: `[omitted ${msgs.length} messages]`,
      };
    }
  }

  let candidate: unknown = data;
  if (
    typeof data === 'object' &&
    !Array.isArray(data) &&
    'messages' in data &&
    Array.isArray((data as { messages?: unknown }).messages)
  ) {
    const msgs = (data as { messages: unknown[] }).messages;
    candidate = {
      ...(data as Record<string, unknown>),
      messages: `[omitted ${msgs.length} messages]`,
    };
  }

  try {
    const serialized = JSON.stringify(candidate);
    if (serialized === undefined) return undefined;
    if (serialized.length <= MAX_LOG_DATA_JSON_CHARS) {
      return candidate;
    }
    const previewBudget = Math.max(200, MAX_LOG_DATA_JSON_CHARS - 120);
    return {
      _truncated: true,
      originalLength: serialized.length,
      preview: `${serialized.slice(0, previewBudget)}…`,
    };
  } catch {
    return clipLogText(String(candidate), MAX_LOG_DATA_JSON_CHARS);
  }
}

/** Authoritative in-memory run tracking across the Service Worker lifetime */
const activeRunWeakMap = new WeakMap<object, ActiveRunMeta>();
let activeRunTokenRef: object | null = null;

export function registerActiveRun(token: object, meta: ActiveRunMeta): void {
  activeRunWeakMap.set(token, meta);
  activeRunTokenRef = token;
}

export function updateActiveRunContext(token: object, contextSummary: RunContextSummary): void {
  const existing = activeRunWeakMap.get(token);
  if (existing) {
    existing.contextSummary = contextSummary;
  }
  if (currentLiveStatus.active) {
    currentLiveStatus.contextSummary = contextSummary;
  }
}

export function unregisterActiveRun(token: object): void {
  activeRunWeakMap.delete(token);
  if (activeRunTokenRef === token) {
    activeRunTokenRef = null;
  }
}

export function getActiveRunMeta(): ActiveRunMeta | null {
  if (activeRunTokenRef && activeRunWeakMap.has(activeRunTokenRef)) {
    return activeRunWeakMap.get(activeRunTokenRef) || null;
  }
  return null;
}

let logPersistTimer: ReturnType<typeof setTimeout> | null = null;
const LOG_PERSIST_DEBOUNCE_MS = 350;

async function persistLiveLogsNow(): Promise<void> {
  if (logPersistTimer !== null) {
    clearTimeout(logPersistTimer);
    logPersistTimer = null;
  }
  try {
    await withKeyLock(LOGGER_STORAGE_LOCK, async () => {
      await chrome.storage.local.set({
        [LIVE_LOGS_KEY]: inMemoryLogs.slice(-60),
        [RUN_STATUS_KEY]: { ...currentLiveStatus },
      });
    });
  } catch {
    // Ignore storage issues
  }
}

function scheduleLiveLogsPersist(): void {
  if (logPersistTimer !== null) return;
  logPersistTimer = setTimeout(() => {
    logPersistTimer = null;
    void persistLiveLogsNow();
  }, LOG_PERSIST_DEBOUNCE_MS);
}

/**
 * Aborts any currently executing agent run immediately via its AbortController.
 */
export async function abortActiveRun(): Promise<boolean> {
  const meta = getActiveRunMeta();
  if (!meta) return false;

  try {
    meta.abortController.abort();
  } catch (err) {
    console.warn('[logger] Failed to abort active run controller:', err);
  }

  if (activeRunTokenRef) {
    activeRunWeakMap.delete(activeRunTokenRef);
    activeRunTokenRef = null;
  }

  currentLiveStatus = {
    active: false,
    runId: meta.runId,
    statusText: 'Stopped by user',
    updatedAt: Date.now(),
  };

  await persistLiveLogsNow();
  return true;
}

/**
 * Reconciles any stale storage run status with in-memory execution reality.
 * If the Service Worker restarted or terminated without clearing active: true,
 * this resets it to active: false so the UI never displays an orphaned running state.
 */
export async function reconcileStaleRunStatus(): Promise<RunLiveStatus> {
  const meta = getActiveRunMeta();
  if (meta) {
    return currentLiveStatus;
  }

  if (currentLiveStatus.active) {
    currentLiveStatus = {
      active: false,
      runId: '',
      statusText: 'Idle',
      updatedAt: Date.now(),
    };
  }

  try {
    return await withKeyLock(LOGGER_STORAGE_LOCK, async () => {
      if (getActiveRunMeta()) {
        return currentLiveStatus;
      }
      const data = await chrome.storage.local.get(RUN_STATUS_KEY);
      const storedStatus = data[RUN_STATUS_KEY] as RunLiveStatus | undefined;
      if (storedStatus?.active) {
        const resetStatus: RunLiveStatus = {
          active: false,
          runId: '',
          statusText: 'Idle',
          updatedAt: Date.now(),
        };
        currentLiveStatus = resetStatus;
        await chrome.storage.local.set({ [RUN_STATUS_KEY]: resetStatus });
        return resetStatus;
      }
      return currentLiveStatus;
    });
  } catch {
    // Ignore
  }

  return currentLiveStatus;
}

const inMemoryLogs: AgentLogEvent[] = [];
let currentLiveStatus: RunLiveStatus = {
  active: false,
  runId: '',
  statusText: 'Idle',
  updatedAt: Date.now(),
};

const printedLogIds = new Set<string>();

const CHANNEL_ICONS: Record<AgentLogChannel, string> = {
  'run-start': '🚀',
  'system-prompt': '📋',
  'user-prompt': '💬',
  'step-start': '🔄',
  'request': '📡',
  'messages': '📨',
  'reasoning': '🧠',
  'assistant': '✍️',
  'tool-call': '🔧',
  'tool-result': '✅',
  'usage': '📊',
  'run-complete': '🏁',
  'error': '❌',
};

const CHANNEL_COLORS: Record<AgentLogChannel, { badgeBg: string; badgeColor: string; titleColor: string }> = {
  'run-start': { badgeBg: '#4f46e5', badgeColor: '#ffffff', titleColor: '#6366f1' },
  'system-prompt': { badgeBg: '#0891b2', badgeColor: '#ffffff', titleColor: '#06b6d4' },
  'user-prompt': { badgeBg: '#2563eb', badgeColor: '#ffffff', titleColor: '#3b82f6' },
  'step-start': { badgeBg: '#059669', badgeColor: '#ffffff', titleColor: '#10b981' },
  'request': { badgeBg: '#0d9488', badgeColor: '#ffffff', titleColor: '#14b8a6' },
  'messages': { badgeBg: '#475569', badgeColor: '#ffffff', titleColor: '#94a3b8' },
  'reasoning': { badgeBg: '#9333ea', badgeColor: '#ffffff', titleColor: '#a855f7' },
  'assistant': { badgeBg: '#2563eb', badgeColor: '#ffffff', titleColor: '#60a5fa' },
  'tool-call': { badgeBg: '#d97706', badgeColor: '#000000', titleColor: '#f59e0b' },
  'tool-result': { badgeBg: '#16a34a', badgeColor: '#ffffff', titleColor: '#22c55e' },
  'usage': { badgeBg: '#64748b', badgeColor: '#ffffff', titleColor: '#94a3b8' },
  'run-complete': { badgeBg: '#10b981', badgeColor: '#000000', titleColor: '#34d399' },
  'error': { badgeBg: '#dc2626', badgeColor: '#ffffff', titleColor: '#ef4444' },
};

/**
 * Format and print a structured log entry into the active DevTools console.
 * Deduplicates so multiple listeners in the same window only print once.
 */
export function printAgentLogToConsole(event: AgentLogEvent, sourcePrefix = '[pi-agent]'): void {
  if (printedLogIds.has(event.id)) return;
  printedLogIds.add(event.id);
  if (printedLogIds.size > 2000) {
    const arr = Array.from(printedLogIds);
    printedLogIds.clear();
    for (const id of arr.slice(1000)) printedLogIds.add(id);
  }

  const icon = CHANNEL_ICONS[event.channel] || 'ℹ️';
  const colors = CHANNEL_COLORS[event.channel] || { badgeBg: '#475569', badgeColor: '#fff', titleColor: '#94a3b8' };
  const stepLabel = event.step !== undefined ? ` [step ${event.step + 1}]` : '';

  const badgeStyle = `background: ${colors.badgeBg}; color: ${colors.badgeColor}; font-weight: bold; border-radius: 3px; padding: 1px 5px; font-size: 11px;`;
  const titleStyle = `color: ${colors.titleColor}; font-weight: 600; font-size: 12px;`;
  const timeStyle = 'color: #94a3b8; font-size: 10px; font-weight: normal;';

  const timeStr = new Date(event.timestamp).toLocaleTimeString();
  const header = `%c${icon} ${sourcePrefix}:${event.channel}${stepLabel}%c ${event.title} %c(${timeStr})`;

  const hasExpandableContent = Boolean(event.body || event.data !== undefined);

  if (hasExpandableContent) {
    console.groupCollapsed(header, badgeStyle, titleStyle, timeStyle);
    if (event.body) {
      console.log(event.body);
    }
    if (event.data !== undefined) {
      console.log('Payload / Data:', event.data);
    }
    console.groupEnd();
  } else {
    console.log(header, badgeStyle, titleStyle, timeStyle);
  }
}

/**
 * Emits a structured log event from background: logs to service worker console,
 * saves to ring buffer, and broadcasts via chrome.runtime.sendMessage.
 */
export async function emitAgentLog(
  rawEvent: Omit<AgentLogEvent, 'id' | 'timestamp'>,
  statusText?: string,
): Promise<AgentLogEvent> {
  const id = `log-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const timestamp = Date.now();
  const consoleEvent: AgentLogEvent = {
    ...rawEvent,
    id,
    timestamp,
  };

  // 1. Print directly to this service worker's DevTools console
  printAgentLogToConsole(consoleEvent);

  // 2. Clip body and summarize/clip data before storing in memory or chrome.storage.local
  const storedEvent: AgentLogEvent = {
    ...consoleEvent,
    body: typeof consoleEvent.body === 'string'
      ? clipLogText(consoleEvent.body, MAX_LOG_BODY_CHARS)
      : consoleEvent.body,
    data: summarizeLogData(consoleEvent.channel, consoleEvent.data),
  };

  // Append to in-memory log buffer
  inMemoryLogs.push(storedEvent);
  if (inMemoryLogs.length > MAX_LOGS) {
    inMemoryLogs.shift();
  }

  // 3. Update live status (preserving contextSummary and trigger from registerActiveRun/updateActiveRunContext)
  if (statusText || storedEvent.channel === 'run-start' || storedEvent.channel === 'run-complete' || storedEvent.channel === 'error') {
    const isActive = storedEvent.channel !== 'run-complete' && storedEvent.channel !== 'error';
    const preserveMeta = currentLiveStatus.runId === storedEvent.runId;
    currentLiveStatus = {
      ...(preserveMeta && currentLiveStatus.trigger ? { trigger: currentLiveStatus.trigger } : {}),
      ...(preserveMeta && currentLiveStatus.contextSummary
        ? { contextSummary: currentLiveStatus.contextSummary }
        : {}),
      active: isActive,
      runId: storedEvent.runId,
      step: storedEvent.step,
      statusText: statusText || (isActive ? storedEvent.title : 'Idle'),
      updatedAt: Date.now(),
    };
  }

  // 4. Broadcast in real time to all open windows (popup, sidepanel, options)
  try {
    chrome.runtime
      .sendMessage({
        type: 'agent-log',
        event: storedEvent,
        status: currentLiveStatus,
      })
      .catch(() => {});
  } catch {
    // Ignore if no listeners open
  }

  // 5. Persist to storage: immediately on terminal/start events, debounced otherwise
  const isImmediatePersist =
    storedEvent.channel === 'run-start' ||
    storedEvent.channel === 'run-complete' ||
    storedEvent.channel === 'error';
  if (isImmediatePersist) {
    await persistLiveLogsNow();
  } else {
    scheduleLiveLogsPersist();
  }

  return storedEvent;
}

/**
 * Retrieve recent live logs and current run status.
 * Reconciles status with in-memory execution state so orphaned 'active: true' states
 * caused by extension restarts or killed service workers are cleanly reset.
 */
export async function getLiveLogs(): Promise<{ logs: AgentLogEvent[]; status: RunLiveStatus }> {
  if (logPersistTimer !== null) {
    await persistLiveLogsNow();
  }
  try {
    const data = await chrome.storage.local.get([LIVE_LOGS_KEY, RUN_STATUS_KEY]);
    const logs = (data[LIVE_LOGS_KEY] || inMemoryLogs) as AgentLogEvent[];
    let status = (data[RUN_STATUS_KEY] || currentLiveStatus) as RunLiveStatus;

    const meta = getActiveRunMeta();
    if (!meta && status?.active) {
      status = await reconcileStaleRunStatus();
    } else if (meta && !status?.active) {
      status = currentLiveStatus;
    }

    return { logs, status };
  } catch {
    return { logs: inMemoryLogs, status: currentLiveStatus };
  }
}

/**
 * Clear the live log history.
 */
export async function clearLiveLogs(): Promise<void> {
  inMemoryLogs.length = 0;
  currentLiveStatus = {
    active: false,
    runId: '',
    statusText: 'Idle',
    updatedAt: Date.now(),
  };
  await persistLiveLogsNow();
}

function extractPayloadSystemPrompt(payload: unknown): string | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const rec = payload as Record<string, unknown>;

  // Google: payload.config.systemInstruction
  const config = rec.config as Record<string, unknown> | undefined;
  if (config && typeof config === 'object') {
    const si = config.systemInstruction;
    if (typeof si === 'string' && si.trim()) return si;
    if (si && typeof si === 'object' && Array.isArray((si as { parts?: unknown }).parts)) {
      const text = ((si as { parts: Array<{ text?: unknown }> }).parts)
        .map((p) => (typeof p?.text === 'string' ? p.text : ''))
        .join('\n')
        .trim();
      if (text) return text;
    }
  }

  // Anthropic: payload.system
  if (typeof rec.system === 'string' && rec.system.trim()) {
    return rec.system;
  }
  if (Array.isArray(rec.system)) {
    const text = rec.system
      .map((block) =>
        block && typeof block === 'object' && typeof (block as { text?: unknown }).text === 'string'
          ? (block as { text: string }).text
          : '',
      )
      .filter(Boolean)
      .join('\n\n')
      .trim();
    if (text) return text;
  }

  // OpenAI Responses: payload.instructions or leading system/developer item in payload.input
  if (typeof rec.instructions === 'string' && rec.instructions.trim()) {
    return rec.instructions;
  }
  if (Array.isArray(rec.input)) {
    for (const item of rec.input) {
      if (!item || typeof item !== 'object') continue;
      const msg = item as Record<string, unknown>;
      if (msg.role !== 'system' && msg.role !== 'developer') continue;
      if (typeof msg.content === 'string' && msg.content.trim()) return msg.content;
      if (Array.isArray(msg.content)) {
        const text = msg.content
          .map((part) =>
            part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string'
              ? (part as { text: string }).text
              : '',
          )
          .filter(Boolean)
          .join('\n')
          .trim();
        if (text) return text;
      }
    }
  }

  return undefined;
}

function extractPayloadToolNames(payload: unknown): string[] {
  if (!payload || typeof payload !== 'object') return [];
  const rec = payload as Record<string, unknown>;
  const names: string[] = [];

  // Anthropic / OpenAI: payload.tools
  if (Array.isArray(rec.tools)) {
    for (const entry of rec.tools) {
      if (!entry || typeof entry !== 'object') continue;
      const t = entry as Record<string, unknown>;
      if (typeof t.name === 'string' && t.name) {
        names.push(t.name);
      } else if (typeof t.type === 'string' && t.type) {
        names.push(t.type);
      }
    }
  }

  // Google: payload.config.tools
  const config = rec.config as Record<string, unknown> | undefined;
  if (config && typeof config === 'object' && Array.isArray(config.tools)) {
    for (const entry of config.tools) {
      if (!entry || typeof entry !== 'object') continue;
      const t = entry as Record<string, unknown>;
      if (Array.isArray(t.functionDeclarations)) {
        for (const decl of t.functionDeclarations) {
          if (decl && typeof decl === 'object' && typeof (decl as { name?: unknown }).name === 'string') {
            names.push((decl as { name: string }).name);
          }
        }
      }
      if ('googleSearch' in t) names.push('google_search');
      if ('urlContext' in t) names.push('url_context');
      if ('codeExecution' in t) names.push('code_execution');
    }
  }

  return names;
}

/**
 * Creates a stream logger that hooks into Pi SDK's AgentEvent stream,
 * `onPayload` request observer, and Google native tool telemetry to capture
 * streaming reasoning deltas, text deltas, system prompt, and request payloads.
 */
export function createRunStreamLogger(runId: string) {
  let currentStep = 0;
  let turnCount = 0;
  let loggedSystemPrompt = false;
  let reasoningBuffer = '';
  let textBuffer = '';
  let lastStreamBroadcast = 0;

  function broadcastStreamDelta(kind: 'reasoning' | 'text' | 'plan', delta: string, fullText: string) {
    const cappedFull =
      fullText.length > 4000 ? `…${fullText.slice(-4000)}` : fullText;
    try {
      chrome.runtime
        .sendMessage({
          type: 'agent-stream-delta',
          runId,
          step: currentStep,
          kind,
          delta,
          fullText: cappedFull,
        })
        .catch(() => {});
    } catch {
      // Ignore
    }
  }

  function flushReasoning() {
    if (reasoningBuffer.trim()) {
      const text = reasoningBuffer.trim();
      reasoningBuffer = '';
      void emitAgentLog(
        {
          runId,
          channel: 'reasoning',
          step: currentStep,
          title: `Reasoning (${text.length} chars)`,
          body: text,
        },
        'Reasoning complete',
      );
    }
  }

  function flushText() {
    if (textBuffer.trim()) {
      const text = textBuffer.trim();
      textBuffer = '';
      void emitAgentLog(
        {
          runId,
          channel: 'assistant',
          step: currentStep,
          title: `Assistant response (${text.length} chars)`,
          body: text,
        },
        'Assistant answered',
      );
    }
  }

  function flushAll() {
    flushReasoning();
    flushText();
  }

  return {
    onAgentEvent: (event: AgentEvent) => {
      if (!event || typeof event !== 'object') return;

      switch (event.type) {
        case 'turn_start': {
          const nextStep = turnCount++;
          if (nextStep !== currentStep) {
            flushAll();
            currentStep = nextStep;
          }
          break;
        }

        case 'message_update': {
          const ame = event.assistantMessageEvent;
          if (!ame) break;

          if (ame.type === 'thinking_delta') {
            const delta = ame.delta || '';
            if (delta) {
              reasoningBuffer += delta;
              const now = Date.now();
              if (now - lastStreamBroadcast > 250) {
                lastStreamBroadcast = now;
                broadcastStreamDelta('reasoning', delta, reasoningBuffer);
              }
            }
          } else if (ame.type === 'text_delta') {
            const delta = ame.delta || '';
            if (delta) {
              textBuffer += delta;
              const now = Date.now();
              if (now - lastStreamBroadcast > 250) {
                lastStreamBroadcast = now;
                broadcastStreamDelta('text', delta, textBuffer);
              }
            }
          } else if (ame.type === 'toolcall_delta') {
            const delta = ame.delta || '';
            if (delta) {
              const now = Date.now();
              if (now - lastStreamBroadcast > 300) {
                lastStreamBroadcast = now;
                broadcastStreamDelta('plan', delta, 'Preparing tool action...');
              }
            }
          } else if (ame.type === 'thinking_end') {
            flushReasoning();
          } else if (ame.type === 'text_end') {
            flushText();
          } else if (ame.type === 'toolcall_end') {
            flushAll();
          }
          break;
        }

        case 'message_end': {
          if (event.message.role === 'assistant') {
            flushAll();
            const msg = event.message as AssistantMessage;
            const u = msg.usage;
            if (u && (u.input > 0 || u.cacheRead > 0 || u.cacheWrite > 0 || u.output > 0)) {
              void emitAgentLog({
                runId,
                channel: 'usage',
                step: currentStep,
                title: `Step ${currentStep + 1} tokens: ${u.input} uncached, ${u.cacheRead} cache-read, ${u.output} output`,
                data: {
                  input: u.input,
                  output: u.output,
                  cacheRead: u.cacheRead,
                  cacheWrite: u.cacheWrite,
                  ...(u.reasoning !== undefined ? { reasoning: u.reasoning } : {}),
                  totalTokens: u.totalTokens,
                  cost: u.cost,
                },
              });
            }
          }
          break;
        }

        case 'turn_end':
        case 'agent_end': {
          flushAll();
          break;
        }
      }
    },

    onPayload: (payload: unknown, model: Model<Api>): undefined => {
      if (!loggedSystemPrompt) {
        const systemPrompt = extractPayloadSystemPrompt(payload);
        if (systemPrompt) {
          loggedSystemPrompt = true;
          void emitAgentLog({
            runId,
            channel: 'system-prompt',
            step: 0,
            title: `Resolved system prompt (${systemPrompt.length} chars)`,
            body: clipLogText(systemPrompt, MAX_LOG_BODY_CHARS),
          });
        }
      }

      const toolNames = extractPayloadToolNames(payload);
      const namesStr = toolNames.length > 0 ? toolNames.join(', ') : 'none';
      void emitAgentLog(
        {
          runId,
          channel: 'request',
          step: currentStep,
          title: `Model request: ${model.id} with ${toolNames.length} tools`,
          body: `Available tools:\n${clipLogText(namesStr, MAX_LOG_BODY_CHARS)}`,
          data: {
            provider: model.provider,
            api: model.api,
            model: model.id,
            toolCount: toolNames.length,
            toolNames,
          },
        },
        `Invoking ${model.id}...`,
      );
      return undefined;
    },

    onGoogleNativeData: (data: GoogleNativeTurnData) => {
      const summaryParts: string[] = [];
      if (data.executableCodes.length > 0 || data.codeExecutionResults.length > 0) {
        summaryParts.push(
          `code_execution (${data.executableCodes.length} code, ${data.codeExecutionResults.length} result)`,
        );
      }
      if (data.webSearchQueries.length > 0 || data.groundingSources.length > 0) {
        summaryParts.push(
          `google_search (${data.webSearchQueries.length} queries, ${data.groundingSources.length} sources)`,
        );
      }
      if (summaryParts.length === 0) return;

      const bodyLines: string[] = [];
      if (data.webSearchQueries.length > 0) {
        bodyLines.push(`Queries: ${data.webSearchQueries.join(' | ')}`);
      }
      if (data.groundingSources.length > 0) {
        bodyLines.push(
          'Sources:\n' +
            data.groundingSources
              .slice(0, 10)
              .map((s) => (s.title ? `- ${s.title} (${s.uri})` : `- ${s.uri}`))
              .join('\n'),
        );
      }
      if (data.codeExecutionResults.length > 0) {
        bodyLines.push(
          data.codeExecutionResults
            .map((r) => `[${r.outcome}] ${r.output.trim()}`)
            .join('\n'),
        );
      }

      void emitAgentLog({
        runId,
        channel: 'tool-result',
        step: currentStep,
        title: `Google native tools: ${summaryParts.join(', ')}`,
        body: bodyLines.join('\n\n') || undefined,
        data,
      });
    },

    flush: () => {
      flushAll();
    },

    setStep: (step: number) => {
      if (step !== currentStep) {
        flushAll();
        currentStep = step;
      }
    },
  };
}
