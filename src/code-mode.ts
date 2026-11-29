/**
 * Sandboxed Code Execution Gateway (code_mode)
 *
 * Enables the agent to execute async JavaScript scripts that batch and chain
 * extension tools inside an isolated MV3 sandbox (dist/sandbox.html).
 *
 * Security & Isolation:
 * - The script runs in an opaque origin sandbox (connect-src 'none', no chrome.* access).
 * - The script can ONLY interact with the extension by calling granted tools through
 *   controlled postMessage RPCs.
 * - Enforces execution timeouts and per-session maxToolCalls limits.
 * - Logs each inner tool call in real time and records it in the run audit trail.
 * - Supports saving reusable routines in storage for zero-burn repeated execution.
 */

import { sendToOffscreen } from './offscreen-client';
import { emitAgentLog } from './logger';
import { recordToolMutationFromCall } from './events/mutation-guard';
import type { ToolSet } from 'ai';
import type { AuditToolCall } from './audit';

export interface CodeSession {
  execId: string;
  nonce: string;
  runId: string;
  maxToolCalls: number;
  toolCallsCount: number;
  tools: ToolSet;
  recordToolCall?: (call: AuditToolCall) => void;
  readCache?: Map<number, Promise<unknown>>;
}

const activeSessions = new Map<string, CodeSession>();

let activeRunContext: {
  runId: string;
  tools: ToolSet;
  recordToolCall?: (call: AuditToolCall) => void;
} | null = null;

export function setActiveRunToolContext(ctx: {
  runId: string;
  tools: ToolSet;
  recordToolCall?: (call: AuditToolCall) => void;
}): void {
  activeRunContext = ctx;
}

export function clearActiveRunToolContext(): void {
  activeRunContext = null;
}

// ─── Tool Name Aliasing & Resolution ───────────────────────────────────

function camelToSnake(str: string): string {
  return str.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
}

const TOOL_NAME_ALIASES: Record<string, string> = {
  readpage: 'tab_read',
  read_page: 'tab_read',
  tabread: 'tab_read',
  tab_read: 'tab_read',
  capturepage: 'capture_page',
  capture_page: 'capture_page',
  tablist: 'tab_list',
  tab_list: 'tab_list',
  tabgroup: 'tab_group',
  tab_group: 'tab_group',
  tabgrouplist: 'tab_group_list',
  tab_group_list: 'tab_group_list',
  tabungroup: 'tab_ungroup',
  tab_ungroup: 'tab_ungroup',
  tabclose: 'tab_close',
  tab_close: 'tab_close',
  tabopen: 'tab_open',
  tab_open: 'tab_open',
  tabfocus: 'tab_focus',
  tab_focus: 'tab_focus',
  tabmove: 'tab_move',
  tab_move: 'tab_move',
  tabmute: 'tab_mute',
  tab_mute: 'tab_mute',
  tabpin: 'tab_pin',
  tab_pin: 'tab_pin',
  actiontoast: 'action_toast',
  action_toast: 'action_toast',
  actionhistory: 'action_history',
  action_history: 'action_history',
  actionundo: 'action_undo',
  action_undo: 'action_undo',
  undoaction: 'action_undo',
  storageget: 'storage_get',
  storage_get: 'storage_get',
  getstate: 'storage_get',
  get_state: 'storage_get',
  storageset: 'storage_set',
  storage_set: 'storage_set',
  setstate: 'storage_set',
  set_state: 'storage_set',
  opfsread: 'opfs_read',
  opfs_read: 'opfs_read',
  opfswrite: 'opfs_write',
  opfs_write: 'opfs_write',
  opfslist: 'opfs_list',
  opfs_list: 'opfs_list',
  uiupdate: 'ui_update',
  ui_update: 'ui_update',
  idleyquery: 'idle_query',
  idle_query: 'idle_query',
  findelements: 'find_elements',
  find_elements: 'find_elements',
  clickelement: 'click_element',
  click_element: 'click_element',
  typetext: 'type_text',
  type_text: 'type_text',
};

export function resolveToolName(rawName: string, availableTools: ToolSet): string | null {
  if (availableTools[rawName]) return rawName;

  const snake = camelToSnake(rawName);
  if (availableTools[snake]) return snake;

  const normalized = rawName.toLowerCase().replace(/[^a-z0-9_]/g, '');
  if (TOOL_NAME_ALIASES[normalized] && availableTools[TOOL_NAME_ALIASES[normalized]]) {
    return TOOL_NAME_ALIASES[normalized];
  }

  const snakeNorm = snake.toLowerCase().replace(/[^a-z0-9_]/g, '');
  if (TOOL_NAME_ALIASES[snakeNorm] && availableTools[TOOL_NAME_ALIASES[snakeNorm]]) {
    return TOOL_NAME_ALIASES[snakeNorm];
  }

  return null;
}

// ─── Session RPC Handlers ──────────────────────────────────────────────

export async function handleCodeModeToolCall(msg: any): Promise<{
  ok: boolean;
  result?: unknown;
  error?: string;
}> {
  const session = activeSessions.get(msg?.execId);
  if (!session || session.nonce !== msg?.nonce) {
    return { ok: false, error: 'Unauthorized or expired code_mode session' };
  }

  if (session.toolCallsCount >= session.maxToolCalls) {
    return {
      ok: false,
      error: `code_mode: tool call limit (${session.maxToolCalls}) exceeded — batching stopped to prevent unbounded execution`,
    };
  }

  const rawToolName = String(msg?.toolName ?? '');
  if (rawToolName === 'code_mode' || rawToolName === 'run_code') {
    return { ok: false, error: 'Recursive code_mode calls are disallowed' };
  }

  const resolvedName = resolveToolName(rawToolName, session.tools);
  if (!resolvedName) {
    const valid = Object.keys(session.tools)
      .filter((k) => k !== 'code_mode' && k !== 'run_code')
      .join(', ');
    return {
      ok: false,
      error: `Unknown or unavailable tool '${rawToolName}'. Available tools: ${valid}`,
    };
  }

  const toolObj = session.tools[resolvedName];
  if (!toolObj || typeof toolObj.execute !== 'function') {
    return { ok: false, error: `Tool '${resolvedName}' cannot be executed` };
  }

  const args = msg?.args ?? {};

  // Normalize parameters and guard tab_read
  if (resolvedName === 'tab_read') {
    if (args && typeof args === 'object' && !Array.isArray(args)) {
      if (args.id !== undefined && args.tabId === undefined) {
        args.tabId = args.id;
      }
      if (args.tabId !== undefined && args.id === undefined) {
        args.id = args.tabId;
      }
      if (args.maxLength !== undefined && args.maxChars === undefined) {
        args.maxChars = args.maxLength;
      }
      // If tabId was explicitly passed as undefined or null, fail fast with a clear error
      // instead of silently falling back to the active tab!
      if (
        ('tabId' in args && (args.tabId === undefined || args.tabId === null)) ||
        ('id' in args && (args.id === undefined || args.id === null))
      ) {
        if (args.tabId === undefined || args.tabId === null) {
          return {
            ok: false,
            error:
              'tab_read: tabId is undefined or null. Provide a valid tab ID (e.g. from tab_list) or omit tabId completely to read the active tab.',
          };
        }
      }
    }

    // Deduplicate / cache tab_read calls within the same code_mode session
    const targetTabId = typeof args?.tabId === 'number' && Number.isFinite(args.tabId) ? args.tabId : undefined;
    if (targetTabId !== undefined) {
      if (!session.readCache) {
        session.readCache = new Map();
      }
      const existing = session.readCache.get(targetTabId);
      if (existing) {
        try {
          const cachedResult = await existing;
          void emitAgentLog(
            {
              runId: session.runId,
              channel: 'tool-result',
              title: `[code_mode] Using cached tab_read for tabId ${targetTabId}`,
              data: { tabId: targetTabId, cached: true },
            },
            `[code_mode] Cached tab_read (${targetTabId})`,
          );
          return { ok: true, result: cachedResult };
        } catch (err: any) {
          return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
      }
    }
  }

  session.toolCallsCount++;
  const callStarted = Date.now();

  recordToolMutationFromCall(resolvedName, args);

  void emitAgentLog(
    {
      runId: session.runId,
      channel: 'tool-call',
      title: `[code_mode] Calling tool: ${resolvedName} (#${session.toolCallsCount})`,
      data: args,
    },
    `[code_mode] ${resolvedName}...`,
  );

  const execPromise = (async () => {
    return (toolObj.execute as any)(args, {
      toolCallId: msg?.callId || `code_call_${Date.now()}`,
      messages: [],
    });
  })();

  if (resolvedName === 'tab_read' && typeof (args as any)?.tabId === 'number') {
    if (!session.readCache) session.readCache = new Map();
    session.readCache.set((args as any).tabId, execPromise);
  }

  try {
    const result = await execPromise;
    recordToolMutationFromCall(resolvedName, args, result);
    const durationMs = Date.now() - callStarted;

    void emitAgentLog(
      {
        runId: session.runId,
        channel: 'tool-result',
        title: `[code_mode] Tool completed: ${resolvedName} (${durationMs}ms)`,
        data: result,
        durationMs,
      },
      `[code_mode] Finished ${resolvedName}`,
    );

    if (session.recordToolCall) {
      session.recordToolCall({
        at: callStarted,
        name: `code_mode:${resolvedName}`,
        args,
        durationMs,
        result,
      });
    }

    return { ok: true, result };
  } catch (err: any) {
    const durationMs = Date.now() - callStarted;
    const errMsg = err instanceof Error ? err.message : String(err);

    void emitAgentLog({
      runId: session.runId,
      channel: 'error',
      title: `[code_mode] Tool failed: ${resolvedName} (${errMsg})`,
      durationMs,
    });

    return { ok: false, error: errMsg };
  }
}

export async function handleCodeModeLog(msg: any): Promise<{ ok: boolean }> {
  const session = activeSessions.get(msg?.execId);
  if (!session || session.nonce !== msg?.nonce) {
    return { ok: false };
  }

  void emitAgentLog({
    runId: session.runId,
    channel: 'assistant',
    title: `[code_mode log] ${msg?.text}`,
    body: String(msg?.text ?? ''),
  });

  return { ok: true };
}

// ─── Saved Scripts Storage ─────────────────────────────────────────────

const SAVED_SCRIPTS_KEY = '__pib_saved_scripts';

export interface SavedScriptEntry {
  name: string;
  description?: string;
  code: string;
  onEvents?: string[];
  updatedAt: number;
}

export async function saveScript(
  name: string,
  code: string,
  description?: string,
  onEvents?: string[],
): Promise<{ ok: boolean; error?: string }> {
  const cleanName = name.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_');
  if (!cleanName) return { ok: false, error: 'Invalid script name' };

  const normalizedEvents =
    onEvents !== undefined
      ? Array.from(new Set(onEvents.map((ev) => String(ev).trim()).filter(Boolean)))
      : undefined;

  try {
    const stored = await chrome.storage.local.get(SAVED_SCRIPTS_KEY);
    const scripts = (stored[SAVED_SCRIPTS_KEY] || {}) as Record<string, SavedScriptEntry>;
    const existing = scripts[cleanName];
    const resolvedEvents =
      normalizedEvents !== undefined
        ? normalizedEvents.length > 0
          ? normalizedEvents
          : undefined
        : existing?.onEvents;

    scripts[cleanName] = {
      name: cleanName,
      description: description !== undefined ? description.trim() || undefined : existing?.description,
      code,
      ...(resolvedEvents ? { onEvents: resolvedEvents } : {}),
      updatedAt: Date.now(),
    };
    await chrome.storage.local.set({ [SAVED_SCRIPTS_KEY]: scripts });
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err.message };
  }
}

export async function loadScript(name: string): Promise<SavedScriptEntry | null> {
  const cleanName = name.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_');
  try {
    const stored = await chrome.storage.local.get(SAVED_SCRIPTS_KEY);
    const scripts = (stored[SAVED_SCRIPTS_KEY] || {}) as Record<string, SavedScriptEntry>;
    return scripts[cleanName] || null;
  } catch {
    return null;
  }
}

export async function listSavedScripts(): Promise<SavedScriptEntry[]> {
  try {
    const stored = await chrome.storage.local.get(SAVED_SCRIPTS_KEY);
    const scripts = (stored[SAVED_SCRIPTS_KEY] || {}) as Record<string, SavedScriptEntry>;
    return Object.values(scripts).sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return [];
  }
}

export async function deleteScript(name: string): Promise<{ ok: boolean }> {
  const cleanName = name.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_');
  try {
    const stored = await chrome.storage.local.get(SAVED_SCRIPTS_KEY);
    const scripts = (stored[SAVED_SCRIPTS_KEY] || {}) as Record<string, SavedScriptEntry>;
    delete scripts[cleanName];
    await chrome.storage.local.set({ [SAVED_SCRIPTS_KEY]: scripts });
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

// ─── Main Executor ─────────────────────────────────────────────────────

export interface ExecuteCodeModeOptions {
  code?: string;
  input?: unknown;
  saveAs?: string;
  scriptName?: string;
  description?: string;
  onEvents?: string[];
  timeoutMs?: number;
  maxToolCalls?: number;
}

export async function executeCodeMode(options: ExecuteCodeModeOptions): Promise<{
  ok: boolean;
  result?: unknown;
  error?: string;
  logs: string[];
  toolCallsExecuted: number;
  durationMs: number;
}> {
  let scriptCode = options.code;

  // 1. Resolve code from saved scripts if scriptName is provided
  if (!scriptCode && options.scriptName) {
    const saved = await loadScript(options.scriptName);
    if (!saved) {
      return {
        ok: false,
        error: `Saved script '${options.scriptName}' was not found. Use code_scripts to list available scripts.`,
        logs: [],
        toolCallsExecuted: 0,
        durationMs: 0,
      };
    }
    scriptCode = saved.code;
  }

  if (!scriptCode || typeof scriptCode !== 'string' || !scriptCode.trim()) {
    return {
      ok: false,
      error: 'code_mode requires either non-empty `code` or an existing `scriptName`',
      logs: [],
      toolCallsExecuted: 0,
      durationMs: 0,
    };
  }

  // 2. Save script if requested
  if (options.saveAs) {
    await saveScript(options.saveAs, scriptCode, options.description, options.onEvents);
  } else if (
    options.scriptName &&
    (options.onEvents !== undefined || options.description !== undefined)
  ) {
    await saveScript(options.scriptName, scriptCode, options.description, options.onEvents);
  }

  const runId = activeRunContext?.runId || `run_${Date.now()}`;
  const tools = activeRunContext?.tools || {};
  const maxToolCalls = Math.min(Math.max(options.maxToolCalls || 100, 1), 250);
  const timeoutMs = Math.min(Math.max(options.timeoutMs || 60_000, 1000), 180_000);

  const execId = `exec_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const nonce = `nonce_${Math.random().toString(36).slice(2, 10)}`;

  const session: CodeSession = {
    execId,
    nonce,
    runId,
    maxToolCalls,
    toolCallsCount: 0,
    tools,
    recordToolCall: activeRunContext?.recordToolCall,
  };

  activeSessions.set(execId, session);

  // List tools permitted inside sandbox (omit recursive code_mode tools)
  const allowedToolNames = Object.keys(tools).filter(
    (name) => name !== 'code_mode' && name !== 'run_code',
  );

  void emitAgentLog(
    {
      runId,
      channel: 'tool-call',
      title: `[code_mode] Starting sandboxed execution (${scriptCode.length} chars, max ${maxToolCalls} tool calls)`,
      body: scriptCode,
    },
    'Executing sandboxed code...',
  );

  try {
    const outcome = await sendToOffscreen<{
      ok: boolean;
      result?: unknown;
      error?: string;
      stack?: string;
      logs: string[];
      durationMs: number;
    }>({
      target: 'offscreen',
      kind: 'execute-sandbox-code',
      execId,
      nonce,
      code: scriptCode,
      input: options.input ?? {},
      toolNames: allowedToolNames,
      timeoutMs,
    });

    void emitAgentLog(
      {
        runId,
        channel: outcome.ok ? 'tool-result' : 'error',
        title: outcome.ok
          ? `[code_mode] Finished successfully in ${outcome.durationMs}ms with ${session.toolCallsCount} tool calls`
          : `[code_mode] Execution failed: ${outcome.error}`,
        data: outcome.ok ? outcome.result : outcome.error,
        durationMs: outcome.durationMs,
      },
      outcome.ok ? 'code_mode completed' : 'code_mode failed',
    );

    return {
      ok: outcome.ok,
      result: outcome.result,
      error: outcome.error,
      logs: outcome.logs || [],
      toolCallsExecuted: session.toolCallsCount,
      durationMs: outcome.durationMs,
    };
  } catch (err: any) {
    const errMsg = err instanceof Error ? err.message : String(err);
    void emitAgentLog({
      runId,
      channel: 'error',
      title: `[code_mode] Execution crash: ${errMsg}`,
    });

    return {
      ok: false,
      error: errMsg,
      logs: [],
      toolCallsExecuted: session.toolCallsCount,
      durationMs: 0,
    };
  } finally {
    activeSessions.delete(execId);
  }
}

/**
 * Zero-Token Fast-Path Event Handler Runner.
 *
 * Checks whether any saved routines in `__pib_saved_scripts` subscribe to `event.source`
 * (or `'*'`) via `onEvents`. If a matching routine runs and returns a truthy value
 * without `{ handled: false }`, the event is considered handled without waking the LLM.
 */
export async function tryRunSavedEventScripts(
  event: { at: number; source: string; payload: unknown },
  getToolsForFastPath: () => Promise<ToolSet>,
): Promise<{ handled: boolean; scriptName?: string; result?: unknown }> {
  if (activeRunContext !== null) {
    return { handled: false };
  }

  const savedScripts = await listSavedScripts();
  const matching = savedScripts.filter(
    (entry) =>
      Array.isArray(entry.onEvents) &&
      (entry.onEvents.includes(event.source) || entry.onEvents.includes('*')),
  );

  if (matching.length === 0) {
    return { handled: false };
  }

  if (activeRunContext !== null) {
    return { handled: false };
  }

  let tools: ToolSet;
  try {
    tools = await getToolsForFastPath();
  } catch {
    return { handled: false };
  }

  // Re-verify no active LLM run started while tools were building
  if (activeRunContext !== null) {
    return { handled: false };
  }

  const fastPathContext = {
    runId: `fastpath_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    tools,
  };
  activeRunContext = fastPathContext;

  try {
    for (const entry of matching) {
      const outcome = await executeCodeMode({
        scriptName: entry.name,
        input: { event, now: Date.now() },
        timeoutMs: 8000,
        maxToolCalls: 30,
      });

      if (outcome.ok) {
        const res = outcome.result;
        const explicitlyUnhandled =
          typeof res === 'object' &&
          res !== null &&
          (res as Record<string, unknown>).handled === false;

        if (Boolean(res) && !explicitlyUnhandled) {
          return {
            handled: true,
            scriptName: entry.name,
            result: res,
          };
        }
      }
    }

    return { handled: false };
  } finally {
    if (activeRunContext === fastPathContext) {
      activeRunContext = null;
    }
  }
}

// ─── Dynamic Runtime Code Mode Prompt Generator ───────────────────────

/**
 * Dynamically synthesizes runtime code_mode guidance and API signatures based on
 * the active tools granted to this run, ensuring the model knows how to batch
 * operations dynamically without requiring hardcoded code in prompt.md.
 */
export async function buildRuntimeCodeModePrompt(availableTools: ToolSet): Promise<string> {
  const toolNames = Object.keys(availableTools).filter(
    (name) => name !== 'code_mode' && name !== 'run_code' && name !== 'code_scripts',
  );

  if (toolNames.length === 0) {
    return '';
  }

  // Common signatures and return shapes for known extension tools
  const KNOWN_DOCS: Record<string, string> = {
    tab_list:
      'await tools.tab_list({ query?: string, windowId?: number, currentWindow?: boolean, ungroupedOnly?: boolean, includePinned?: boolean }) → returns Array<{ id: number, tabId: number, title: string, url: string, domain: string, protocol: string, canScript: boolean, active: boolean, pinned: boolean, discarded: boolean, audible: boolean, groupId: number, index: number, windowId: number }>',
    tab_read:
      'await tools.tab_read({ tabId: number, maxLength?: number, maxChars?: number, format?: "markdown"|"text"|"both" }) → returns { id: number, tabId: number, title: string, url: string, description: string, metaDescription: string|null, meta: { description: string }, headings: Array<{ level: string, text: string }>, headingTexts: string[], excerpt: string, markdown: string, content: string, blocked?: boolean, discarded?: boolean, timedOut?: boolean, error?: string }',
    tab_group_list:
      'await tools.tab_group_list({ windowId?: number }) → returns Array<{ id: number, groupId: number, title: string, color: string, collapsed: boolean, windowId: number }>',
    tab_group:
      'await tools.tab_group({ tabIds: number[], title?: string, color?: "grey"|"blue"|"red"|"yellow"|"green"|"pink"|"purple"|"cyan"|"orange", groupId?: number, windowId?: number, collapsed?: boolean, includePinned?: boolean }) → groups tabs safely per-window, auto-reuses matching group titles, and preserves collapsed state. Returns { id: number, groupId: number, windowId: number, title?: string, color?: string, collapsed: boolean, tabCount: number }',
    tab_ungroup:
      'await tools.tab_ungroup({ tabIds: number[] }) → ungroups specified tabs',
    tab_close:
      'await tools.tab_close({ tabIds: number[], allowPinned?: boolean, expectedHost?: string }) → closes specified tabs safely (skips pinned tabs unless allowPinned=true and skips tabs that navigated away from expectedHost)',
    tab_open:
      'await tools.tab_open({ url: string, active?: boolean }) → creates new tab',
    tab_focus:
      'await tools.tab_focus({ tabId: number }) → focuses the specified tab',
    storage_get:
      'await tools.storage_get({ key?: string }) → returns stored JSON value or null (shorthand: tools.storage_get("key"))',
    storage_set:
      'await tools.storage_set({ key: string, value: any }) → saves JSON-serializable state',
    action_toast:
      'await tools.action_toast({ message: string, undoLabel?: string }) → records undo snapshot for the extension popup without interrupting the user',
    action_history:
      'await tools.action_history({ limit?: number }) → returns recent tool actions journal',
    action_undo:
      'await tools.action_undo({ actionId?: string }) → reverses a recent action',
    ui_update:
      'await tools.ui_update({ title: string, theme?: string, layoutMode?: string, components: Array<object> }) → updates the dynamic UI components (pass specification fields at top level)',
    bookmark_search:
      'await tools.bookmark_search({ query: string }) → searches bookmarks',
    history_search:
      'await tools.history_search({ query?: string, maxResults?: number }) → searches browsing history',
    idle_query:
      'await tools.idle_query({ thresholdSeconds?: number }) → returns { state: "active"|"idle"|"locked" }',
  };

  const toolLines: string[] = [];
  const documented = new Set<string>();

  for (const name of toolNames) {
    if (KNOWN_DOCS[name]) {
      toolLines.push(`  - \`${name}\`: ${KNOWN_DOCS[name]}`);
      documented.add(name);
    }
  }

  // Include any other active tools not in the known docs table
  for (const name of toolNames) {
    if (!documented.has(name)) {
      const desc = (availableTools[name] as any)?.description || 'Granted extension tool';
      toolLines.push(`  - \`tools.${name}(args)\`: ${desc}`);
    }
  }

  // Check for saved scripts in storage
  let savedScriptsSection = '';
  try {
    const saved = await listSavedScripts();
    if (saved.length > 0) {
      savedScriptsSection =
        '\n\n### Available Saved Routines\nYou previously saved the following reusable scripts in extension storage. You can run them directly via `code_mode({ scriptName: "<name>", input: { ... } })`:\n' +
        saved
          .map(
            (s) =>
              `- \`${s.name}\`${s.onEvents?.length ? ` [onEvents: ${s.onEvents.join(', ')}]` : ''}${s.description ? `: ${s.description}` : ''}`,
          )
          .join('\n');
    }
  } catch {
    // Ignore storage errors
  }

  return `
## Dynamic Sandboxed Code Execution (\`code_mode\`)

When your task requires inspecting multiple items (e.g. reading 10–30 tabs, filtering bookmarks, checking history), joining data across multiple tools, or performing a batch of updates (e.g. tab grouping, saving state, displaying an undo toast, and updating UI), **do not make dozens of separate LLM round-trips**.

Instead, **generate and execute an async JavaScript routine dynamically at runtime using the \`code_mode\` tool**.

### Sandboxed Environment & Best Practices:
1. **Parallel Execution**: Use \`Promise.all(items.map(async item => { ... }))\` to inspect dozens of tabs or data points concurrently in a single turn.
2. **Selective Page Inspection**: Do NOT call \`tab_read\` on every tab blindly. Check \`tab.canScript\` from \`tab_list\` first:
   - If \`tab.canScript === false\` (discarded, chrome://, or internal pages), skip \`tab_read\` and classify by \`tab.domain\` and \`tab.title\`.
   - If \`tab.domain\` is unambiguous (e.g. YouTube, GitHub, Google Drive/Mail, Figma), classify directly from domain/title without calling \`tab_read\`.
   - Only call \`tab_read\` (with \`maxLength: 500\`) on ambiguous or generic web pages where content inspection adds value.
3. **Multi-Window & Group Etiquette**:
   - Organize tabs within their respective window (\`tab.windowId\`).
   - \`tools.tab_group\` automatically groups tabs in their window, safely ignores pinned tabs, and reuses existing groups with matching titles in the same window.
   - Never collapse a group containing the window's active tab.
4. **Data Distillation**: Return a clean, compact JavaScript summary object or array at the end of your script containing only the distilled information you need for subsequent steps.
5. **Conveniences**:
   - Both \`tools.<snake_case>(args)\` and \`tools.<camelCase>(args)\` are supported (e.g. \`tools.tab_list()\` or \`tools.tabList()\`).
   - Single-primitive shorthand is normalized automatically (e.g. \`tools.tab_read(tab.id)\` and \`tools.storage_get("key")\`).
   - Both \`.id\` and \`.tabId\` are populated on tab and group objects.
6. **Reusable Routines**: You can optionally pass \`saveAs: "routine_name"\` to save your generated script in storage so future runs can execute it with zero code generation via \`scriptName: "routine_name"\`. You may also pass \`onEvents?: string[]\` (e.g. \`["tabs.onUpdated"]\`) when saving deterministic event-handling rules so they run automatically on matching Chrome events with zero LLM tokens (receiving \`input.event\` and returning \`{ handled: true }\` when handled or \`{ handled: false }\` to defer to the LLM).

### Currently Granted Runtime Tools inside \`code_mode\`:
${toolLines.join('\n')}${savedScriptsSection}
`.trim();
}
