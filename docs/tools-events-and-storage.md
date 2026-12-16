# Runtime Loop, Chrome API Tools, Events & Storage

## Why MV3 Service Workers Fit Agent Runtimes

The post that introduces this project — [where prompts run](https://aifoc.us/where-prompts-run) — argues that the host environment is the decisive part of an agent system. A `.crx` extension already provides:

- **Event-driven wake/sleep**: `chrome.alarms` and browser event listeners wake the service worker on demand; Chrome terminates it when idle (no daemon, no idle memory burn).
- **Hard capability boundaries**: `manifest.json` declares which APIs and origins the extension (and therefore the prompt) can reach.
- **Zero-server persistence**: `chrome.storage.local` + Origin Private File System (OPFS) provide structured key-value state and a real nested filesystem scoped to the extension's origin.
- **No-`eval` sandboxing**: Extension pages enforce `script-src 'self'`, while dynamic `code_mode` scripts run in an isolated opaque-origin sandbox (`dist/sandbox.html`).

---

## How the Agent Loop Works (`src/background.ts`)

The service worker invokes `runPiAgentLoop` (`src/pi-runtime.ts`, built on `@earendil-works/pi-agent-core` and `@earendil-works/pi-ai`, `maxIterations: 12`) in response to seven trigger types, each recorded in the audit log:

| Trigger | Fires when | User message sent to the prompt |
| --- | --- | --- |
| `install` | Extension freshly installed (or deferred until first API key is saved) | `"The extension was just installed. Perform any one-time bootstrap steps..."` + queued events (if any) |
| `update` | Extension updated to a new version | `"The extension was just updated. Re-assert any state that new prompt logic requires..."` + queued events |
| `startup` | Browser starts (after 10s session-restore cooldown if prompt uses `startup` or events are queued) | `"The browser just started. Re-check any state you rely on..."` + drained queued events |
| `alarm` | Scheduled periodic tick (`prompt-in-a-box-tick` every `alarmMinutes`) or named prompt alarm | `"Begin your scheduled run now."`, named alarm notice, or drained queued events |
| `event` | Immediate-trigger event or prompt-subscribed wake event (coalesced with a 350ms debounce) | `"Chrome events have fired since your last run..."` + fenced `<tool_output>` event batch |
| `manual` | User clicks **Run now**, triggers a `ui-interaction` button, or opens an opted-in dynamic view (`ui-opened`) | Custom action payload or `"Begin your scheduled run now."` (+ drained events when no custom message) |
| `onboarding-test` | User clicks **Test** in Options during setup (`testProvider`) | Direct Pi SDK `completeSimple("Reply with OK.")` probe with 20s timeout; **never** runs `prompt.md`, exposes tools, or drains events |

### Step-by-Step Execution Lifecycle

1. **Prompt Resolution**: Reads `studioLiveOverride.prompt` from `chrome.storage.local` if Studio Live Override is active; otherwise fetches the bundled `config.prompt` (default [`prompt.md`](../prompt.md)) via `chrome.runtime.getURL`.
2. **Tool Assembly (`buildToolRegistry` / `toPiAgentTools`)**: Converts granted local Chrome API tools (`src/tools/index.ts`, defined via `defineTool` with zero-`eval` `@earendil-works/pi-schema`) into Pi `AgentTool` instances, attaches enabled provider-native tools via `withNativeProviderTools` (`src/provider-tools.ts`), and injects dynamic `code_mode` guidance + saved script summaries (`buildRuntimeCodeModePrompt` in `src/code-mode.ts`).
3. **Context Composition (`composeUserMessage`)**:
   - Drains up to `MAX_EVENTS_PER_BATCH` (`50`) events from OPFS on `event`, `alarm`, `startup`, or plain `manual` runs (leaving excess events in OPFS).
   - Injects current local date, `HH:MM`, `dayOfWeek`, timezone, and `epochMs`.
   - Injects resolved `agentSettings` values (`Current user-configured agent settings`).
   - Pre-injects live open tabs and tab groups (when `tabs` / `tabGroups` permissions are held), sanitized and wrapped inside `<tool_output source="untrusted_browser_data">`.
4. **Keepalive & Safety Timeout (`src/lifecycle.ts`)**: Heartbeats every `20s` via `chrome.runtime.getPlatformInfo` / `chrome.storage.session` and aborts cleanly at `4.5 minutes` (`270,000 ms`) before Chrome's hard 5-minute service worker kill limit.
5. **Hooks & Telemetry (`src/logger.ts` + `src/audit.ts`)**: Streams live logs (`__pib_live_logs`), records tool calls (`recordToolMutationFromCall` anti-loop guard), aggregates token usage + cost (`RUNTIME_PRICING`), writes the full audit record to OPFS (`audit/<runId>.json`), and updates the summary index in `chrome.storage.local`.

### Scheduling & Jitter Protection (`src/scheduling.ts`)

- The system periodic alarm is named `prompt-in-a-box-tick`. Setting `alarmMinutes <= 0` disables the periodic alarm while preserving prompt-created named alarms (`alarm_set`).
- `alarm_clear` blocks clearing `prompt-in-a-box-tick` (`canClearAlarm`) so prompts cannot accidentally halt scheduled ticks.
- Only system periodic alarm runs update `__pib_last_scheduled_run_at`; `shouldSkipScheduledAlarm` skips premature catch-up jitter ticks within `85%` of `alarmMinutes`.

---

## Complete Tool Registry (76 Tools Across 27 Buckets)

`src/tools/index.ts` maps Chrome permissions to tools. A tool backed by an ungranted or policy-blocked permission is withheld from the model's tool registry (if `prompt.md` explicitly mentions an ungranted/blocked tool, a stub explains why it is unavailable).

| Permission Bucket | Count | Tools |
| --- | --- | --- |
| Always available (`__always__`) | 16 | `code_mode`, `code_scripts`, `storage_get`, `storage_set`, `opfs_read`, `opfs_write`, `opfs_list`, `artifact_create`, `ui_update`, `action_history`, `action_undo`, `window_list`, `window_create`, `window_close`, `window_focus`, `window_resize` |
| `tabs` | 10 | `tab_list`, `tab_close`, `tab_open`, `tab_focus`, `tab_navigate`, `tab_duplicate`, `tab_move`, `tab_mute`, `tab_pin`, `action_toast` |
| `tabGroups` | 3 | `tab_group`, `tab_group_list`, `tab_ungroup` |
| `scripting` | 10 | `tab_read`, `capture_page`, `find_elements`, `click_element`, `type_text`, `select_option`, `scroll_page`, `wait_for`, `extract_tables`, `tab_screenshot` |
| `bookmarks` | 4 | `bookmark_search`, `bookmark_add`, `bookmark_list`, `bookmark_remove` |
| `contextMenus` | 4 | `context_menu_create`, `context_menu_update`, `context_menu_remove`, `context_menu_list` |
| `alarms` | 3 | `alarm_set`, `alarm_list`, `alarm_clear` |
| `cookies` | 3 | `cookies_get`, `cookies_set`, `cookies_remove` |
| `downloads` | 2 | `download_file`, `download_list` |
| `readingList` | 2 | `reading_list_add`, `reading_list_query` |
| `sessions` | 2 | `sessions_recent`, `sessions_restore` |
| `tts` | 2 | `tts_speak`, `tts_stop` |
| `history` | 1 | `history_search` |
| `idle` | 1 | `idle_query` |
| `notifications` | 1 | `notification_show` |
| `clipboardWrite` | 1 | `clipboard_write` |
| `topSites` | 1 | `top_sites` |
| `browsingData` | 1 | `browsing_data_remove` |
| `pageCapture` | 1 | `page_capture_mhtml` |
| `search` | 1 | `browser_search` |
| `power` | 1 | `power_keep_awake` |
| `management` | 1 | `extensions_list` |
| `webNavigation` | 1 | `web_navigation_frames` |
| `system.cpu` | 1 | `system_cpu_info` |
| `system.memory` | 1 | `system_memory_info` |
| `system.storage` | 1 | `system_storage_info` |
| `system.display` | 1 | `system_display_info` |

### Provider-Native Tools (`src/provider-tools.ts`)

Every provider also exposes server-executed tools injected into the provider request payload via `withNativeProviderTools` (`src/provider-tools.ts`). For Google Gemini, a custom stream wrapper attaches `googleSearch`, `urlContext`, and `codeExecution` tools and extracts native `executableCode`, `codeExecutionResult`, and `groundingMetadata` chunks:

| Provider | Tools |
| --- | --- |
| Anthropic | `web_search`, `web_fetch`, `code_execution` |
| Google (Gemini) | `google_search`, `url_context`, `code_execution` |
| OpenAI | `web_search` |

Provider tools are **on by default**. Users or `config.json` (`providerTools.disabledByDefault`) disable them by tool name consistently across providers (for example, disabling `code_execution` disables it for both Anthropic and Google).

### Offscreen Document (`src/offscreen.ts` & `src/offscreen-client.ts`)

MV3 service workers have no DOM. `ensureOffscreen()` creates `dist/offscreen.html` on demand (`chrome.runtime.sendMessage` with `target: 'offscreen'`) for:

- **Clipboard writes** (`clipboard-write-text` via `navigator.clipboard.writeText` for `clipboard_write`)
- **HTML parsing** (`parse-html` via `DOMParser`)
- **Sandboxed `code_mode` execution** (`execute-sandbox-code` hosting `dist/sandbox.html` in a hidden iframe)

---

## Chrome Event Sources (`src/events/`)

At service-worker tick 0, `startEvents()` synchronously attaches listeners (`src/events/dispatcher.ts`) for every available Chrome event source so cold-wake events are never missed, then prunes ungranted or policy-blocked sources once `chrome.permissions.getAll()` and `config.json` resolve. Runtime `chrome.permissions.onAdded` / `onRemoved` events re-sync listeners dynamically.

`src/events/registry.ts` wires **28 Chrome event sources** (**5 immediate** + **23 queued**):

| Category | Event IDs | Permission Gate | Behavior |
| --- | --- | --- | --- |
| Immediate (5) | `contextMenus.onClicked` | `contextMenus` | Enqueues & wakes immediately (350ms debounce) |
| Immediate | `notifications.onClicked`, `notifications.onButtonClicked` | `notifications` | Enqueues & wakes immediately (clicking `artifact-*` notifications opens `dist/artifacts.html?id=...`) |
| Immediate | `commands.onCommand`, `omnibox.onInputEntered` | None (manifest `commands` / `omnibox`) | Enqueues & wakes immediately |
| Queued (23) | `tabs.onCreated`, `tabs.onUpdated` (`status === 'complete'`), `tabs.onRemoved`, `tabs.onActivated` | `tabs` | Queued to OPFS; wakes immediately only if `prompt.md` subscribes (for `tabs.onUpdated`, only on `http://`/`https://` URLs) |
| Queued | `tabGroups.onCreated`, `tabGroups.onUpdated`, `tabGroups.onRemoved` | `tabGroups` | Queued; wakeable if referenced in `prompt.md` |
| Queued | `bookmarks.onCreated`, `bookmarks.onChanged`, `bookmarks.onRemoved` | `bookmarks` | Queued; wakeable if referenced in `prompt.md` |
| Queued | `history.onVisited`, `history.onVisitRemoved` | `history` | Queued (`history.onVisited` wakeable if referenced) |
| Queued | `downloads.onCreated`, `downloads.onChanged`, `downloads.onErased` | `downloads` | Queued (`onCreated`/`onChanged` wakeable if referenced) |
| Queued | `webNavigation.onCompleted` (`frameId === 0`) | `webNavigation` | Queued; wakeable on `http://`/`https://` if referenced |
| Queued | `idle.onStateChanged` (`state === 'idle'`, 60s interval) | `idle` | Queued; wakeable if referenced |
| Queued | `readingList.onEntryAdded`, `readingList.onEntryUpdated`, `readingList.onEntryRemoved` | `readingList` | Queued; wakeable if referenced |
| Queued | `windows.onCreated`, `windows.onRemoved`, `windows.onFocusChanged` | None (`windows` API) | Queued only if `prompt.md` mentions them or asks for all/any Chrome events |

### Smart Queue Scoping & Zero-Token Fast Path

- **Prompt-Scoped Enqueueing (`detectPromptSubscribedEvents`)**: Noisy unsubscribed browser events (such as window focus or tab activation churn) are dropped before touching OPFS unless `prompt.md` mentions the event source, asks for `all/any Chrome/browser events`, or a saved `code_mode` script subscribes via `onEvents`.
- **Zero-Token Fast Path (`tryRunSavedEventScripts`)**: Saved `code_mode` routines with `onEvents: [...]` execute inside the sandbox in ~30ms with **0 LLM tokens** when a matching event fires. Returning `{ handled: true }` (or truthy) marks the event handled; returning `{ handled: false }` falls back to queuing and waking the LLM.
- **OPFS Event Queue (`events/queue.jsonl`)**: Bounded at `1 MB` (dropping oldest lines if exceeded); drained in batches of `50` (`MAX_EVENTS_PER_BATCH`) without discarding overflow events.

---

## Persistence, Artifacts, Audit Log & Action Undo

| Tier | Backing Store | Location / Key | Pruning / Retention |
| --- | --- | --- | --- |
| **Internal Key-Value State** | `chrome.storage.local` | `state:<shortKey>` via `storage_get` / `storage_set` | Reserved system keys blocked (`src/storage/state-keys.ts`) |
| **Internal Filesystem State** | OPFS (`src/storage/opfs.ts`) | Arbitrary nested paths via `opfs_read`, `opfs_write`, `opfs_list` | Managed by prompt; `events/queue.jsonl` capped at 1 MB |
| **Screenshots** | OPFS (`src/tools/tab-screenshot.ts`) | `screenshots/<timestamp>.png\|jpg` | Auto-pruned to newest **50** files (`MAX_SCREENSHOTS`) |
| **User-Facing Artifacts** | OPFS + `chrome.storage.local` index (`src/artifacts.ts`) | `artifacts/YYYY-MM-DD/<slug>-<id>.<ext>` + `__pib_artifact_index` | Auto-pruned to newest **2,000** entries (`MAX_ARTIFACT_INDEX`) + empty date folder cleanup |
| **Audit Log** | OPFS + `chrome.storage.local` index (`src/audit.ts`) | `audit/<runId>.json` + `__pib_audit_index` | Auto-pruned to newest **500** entries (`MAX_AUDIT_ENTRIES`) + OPFS file cleanup |
| **Action History & Undo** | `chrome.storage.local` (`src/action-history.ts`) | `__pib_action_history` + `lastSortSnapshot` / `activeUndoToast` | Keeps newest **100** actions with deterministic inverses (`action_undo` / `action_toast`) |
| **Live Run Telemetry** | `chrome.storage.local` (`src/logger.ts`) | `__pib_live_logs`, `__pib_run_status` | Keeps newest **120** live log events (`MAX_LOGS`) |

### Artifacts vs. Internal State

A prompt produces two distinct classes of output:

- **Internal state** (`storage_set` / `opfs_write`) — cursors, dedup keys, snapshots, raw JSONL logs.
- **Artifacts** (`artifact_create`) — user-facing outputs meant for humans (`markdown`, `html`, `json`, `text`, `image-png`, `image-jpeg`; images passed as base64 without `data:` prefix). Artifacts surface automatically in the popup's **Recent artifacts** list (latest 5) and in the full Artifacts Browser (`dist/artifacts.html`) with date grouping, kind/tag/search filtering, inline Markdown/sandboxed HTML preview, copy, download, and delete.

### Audit Log & Export (`dist/options.html`)

Every run captures trigger, timestamps, duration, provider, model, full tool-call trace (name, args, result, duration, blocked flag), token counts, estimated USD cost, and final text. Options displays aggregated stats (total runs, successful runs, tool calls, total spend), filterable expandable rows loaded lazily from OPFS, and **Export JSON** to download every detailed record as a single file.
