# Architecture

This document describes how Prompt in a Box works from the moment something wakes the extension to the moment a run is recorded. File references point at the code that implements each behaviour.

- [The three inputs](#the-three-inputs)
- [Execution contexts](#execution-contexts)
- [What triggers a run](#what-triggers-a-run)
- [The run lifecycle](#the-run-lifecycle)
- [The event pipeline](#the-event-pipeline)
- [Tools and permissions](#tools-and-permissions)
- [code_mode and the sandbox](#code_mode-and-the-sandbox)
- [The declarative UI](#the-declarative-ui)
- [Where data lives](#where-data-lives)
- [The Studio](#the-studio)
- [Build pipeline](#build-pipeline)

## The three inputs

Every extension built with this project is the same bundled runtime (`dist/`) plus three files:

| File | Role | Read by |
| --- | --- | --- |
| `prompt.md` | The system prompt. Optionally contains one ` ```ui ` block that declares the popup and side panel UI. | `loadPrompt()` in `src/background.ts`, fetched from the extension bundle on every run. |
| `manifest.json` | Chrome's permission boundary: `permissions`, `optional_permissions`, `host_permissions`, CSP and the sandbox page. | Chrome, and the runtime through `chrome.runtime.getManifest()` and `chrome.permissions.getAll()`. |
| `config.json` | Product policy: default provider, model and schedule, locks, UI visibility flags and user-facing agent settings. | `getExtensionConfig()` in `src/config.ts`, fetched once per context and cached in memory. |

Nothing in the runtime is specific to a prompt in principle. In practice a few pieces of the tab-sorting example leak into the shared runtime; see [Limitations](limitations.md#example-specific-behaviour-in-the-shared-runtime).

## Execution contexts

| Context | Entry point | Purpose |
| --- | --- | --- |
| Service worker | `src/background.ts` | Owns scheduling, event subscriptions, the agent loop, auditing and the message RPC every UI page calls. |
| Popup | `src/popup.ts` | Dashboard (status, schedule, run button, recent artifacts) and the "Agent UI" tab rendered from the declarative UI. |
| Side panel | `src/sidepanel.ts` | A persistent view of the same declarative UI plus an activity drawer. |
| Options page | `src/options.ts` | Onboarding, provider, key and model, provider tools, permission manager, schedule and the audit log. |
| Artifacts browser | `src/artifacts-browser.ts` | Lists, previews, downloads and deletes artifacts. |
| Offscreen document | `src/offscreen.ts` | DOM-only work the service worker cannot do: clipboard writes, and hosting the sandbox iframe for `code_mode`. |
| Sandbox page | `src/sandbox.ts` | An opaque-origin page with no `chrome.*` access and `connect-src 'none'`. Runs model-written JavaScript and renders HTML artifacts. |
| Studio | `src/studio.ts` | The in-extension IDE and packager. Bundled only in the root extension, or in examples built with `--with-studio`. |

UI pages never call the model themselves (the Studio's AI helpers are the exception). They send `chrome.runtime` messages such as `run-now`, `ui-interaction`, `get-audit-index` or `stop-run` and the service worker answers. The full list is in the `onMessage` handler in `src/background.ts`.

## What triggers a run

`run(trigger, customUserMessage?)` in `src/background.ts` is the single entry point. The trigger is recorded in the audit log.

| Trigger | Fires when | Notes |
| --- | --- | --- |
| `install` / `update` | `chrome.runtime.onInstalled` | Only if the prompt looks like it needs a bootstrap run (see below). If no API key is set yet, the bootstrap is deferred until onboarding completes. |
| `startup` | `chrome.runtime.onStartup`, about 10.5 seconds after launch | Only if the prompt asks for a startup run, or events were queued. Needs an API key. |
| `alarm` | The periodic alarm `prompt-in-a-box-tick`, or a named alarm created with `alarm_set` | Skipped if any run started within 85% of the configured interval. |
| `event` | An immediate Chrome event, or a queued event the prompt subscribes to | Debounced by 350 ms and rate limited to 12 runs per 5 minutes. |
| `manual` | The run button, a UI button with `action: "trigger-run"`, a chat message, the side panel opening, or a Studio test run | Always runs, waiting for any active run to finish first. |
| `onboarding-test` | **Test Connection** on the options page | A real run with a temporary config. |

### Bootstrap and startup detection

The runtime decides whether to spend a run on install, update or startup by scanning the prompt text (outside any ` ```ui ` block). These are string heuristics in `src/lifecycle.ts`:

- **Bootstrap run** (`promptNeedsBootstrap`) if the prompt mentions `context_menu_create`, `contextMenus`, `alarm_set` or `bootstrapAt`; has a heading such as `## On install`, `## Bootstrap`, `## Setup`, `## Initialization` or `## One-time bookkeeping`; or contains "on install" or "on first install". It also triggers when the prompt mentions `ui_update` and install or bootstrap, and its ` ```ui ` block has a `metrics`, `table` or `summary` widget.
- **Startup run** (`promptNeedsStartupRun`) if the prompt has a `## On startup` heading, mentions `chrome.runtime.onStartup`, or says "when the browser starts".

On install or update the runtime also clears the cached dynamic UI, and removes every context menu if the prompt no longer mentions `context_menu_create` or `contextMenus`.

## The run lifecycle

```
trigger
  │
  ├─ another run active?  automatic trigger → return the active run's result
  │                       manual trigger    → wait, then continue
  ├─ event trigger?       circuit breaker (12 runs / 5 min) → audit "skipped"
  ├─ no API key?          audit "skipped"
  │
  ├─ start keepalive (20 s heartbeat, hard abort at 4.5 min)
  ├─ load prompt.md  (or the Studio live override)
  ├─ build tools     (granted permissions + provider tools)
  ├─ append the generated code_mode guide to the system prompt
  ├─ compose the user message (drains the event queue)
  │
  ├─ agent-do runAgentLoop, maxIterations = 12
  │     hooks: log each step, record each tool call, mark self-mutations,
  │            accumulate token usage, honour Stop
  │
  └─ write audit entry  → status ok | error | stopped | skipped
```

### Concurrency

Only one run is active at a time (`activeRunPromise`).

- An automatic trigger (`alarm`, `event`, `install`, `update`, `startup`) that arrives during a run does not start a second one. It resolves with the active run's audit entry.
- An `event` trigger that arrives during a run sets a flag. When the run finishes, a follow-up `event` run starts if the queue is not empty.
- A `manual` or `onboarding-test` trigger waits for the active run, then starts its own.

### The user message

`composeUserMessage()` builds the message the model sees alongside the system prompt. In order:

1. The custom message (for UI interactions and named alarms) or, for `install`, `update` and `startup`, a bootstrap hint.
2. The current local time, day of week, time zone and epoch milliseconds.
3. The user's agent settings as JSON, if `config.json` declares `agentSettings`.
4. If the `tabs` permission is held: every open tab (id, window, group, pinned, active, domain, title cut to 120 characters, URL cut to 200, and whether it can be scripted), and every tab group if `tabGroups` is held. This block is wrapped as untrusted data.
5. Queued Chrome events, up to 50, each payload cut to 500 characters, wrapped as untrusted data. The queue is emptied whether or not all events fit.

Because the time line is always present, the fallback text "Begin your scheduled run now." is never actually sent.

### Stopping and timeouts

- The **Stop** control sends `stop-run`, which aborts the run's `AbortController`. The abort signal is wired into the provider `fetch`, so an in-flight model request is cancelled. The audit status is `stopped`.
- Chrome terminates a service worker after about 5 minutes of a single event. The keepalive aborts the run itself at 4.5 minutes and records an `error` with the message "Run exceeded 4.5-minute MV3 service worker time limit".
- If the worker dies anyway, `reconcileStaleRunStatus()` clears the stale "running" indicator the next time it starts.

### What gets recorded

- **Audit entry** (`src/audit.ts`): trigger, timestamps, status, provider, model, summary (first 200 characters of the final text), full final text, step count, every tool call with arguments, result and duration, token counts and estimated cost. Calls made inside `code_mode` are recorded as `code_mode:<tool>`.
- **Live log** (`src/logger.ts`): a stream of events (system prompt, user prompt, messages, reasoning, tool calls and results, usage) broadcast to open UI pages and printed to their DevTools consoles.
- **Action history** (`src/action-history.ts`): one entry per reversible mutation, each with an undo payload.

Cost is an estimate computed from a price table compiled into `src/background.ts` (merged over agent-do's defaults). A model that is not in the table reports a cost of zero or whatever agent-do can estimate.

## The event pipeline

`src/events/` turns Chrome events into either an immediate run or context for the next run.

```
Chrome event
   │
   ├─ caused by the agent's own tool call in the last 5 s?  → drop
   ├─ permission not granted, or blocked by config?         → drop
   ├─ decide wakeNow:
   │     immediate source (context menu, notification, command, omnibox)   → yes
   │     queued source the prompt subscribes to (and URL is http/https)    → yes
   │     otherwise                                                         → no
   ├─ in the 10 s startup cooldown and not an immediate source → wakeNow = no
   ├─ wakeNow and a saved routine is bound to this event?
   │     run it in the sandbox; if it returns handled → done, no LLM call
   ├─ append to the OPFS queue (events/queue.jsonl, capped at 1 MB)
   └─ wakeNow → debounce 350 ms → run('event')
```

Key points:

- **Listeners are registered synchronously** when the service worker starts, for every event source whose Chrome API exists. Chrome only replays the event that woke a worker to listeners registered in the first tick. Permission and policy checks happen inside the callback.
- **Which queued events wake the agent** is decided by `detectPromptTriggerSources()` in `src/events/dispatcher.ts`, which looks for event names such as `tabs.onUpdated` in the prompt text. The rules are in [Writing prompts](writing-prompts.md#reacting-to-events).
- **Self-mutation guard** (`src/events/mutation-guard.ts`): when a tool touches a tab, group, window, bookmark or download, its ids and URLs are remembered for 5 seconds. Matching events in that window are dropped, so the agent does not react to its own actions.
- **Circuit breaker**: at most 12 `event` runs in any 5 minute window, tracked in `chrome.storage.session`. Further runs are recorded as `skipped` and the queued events are kept.

The list of event sources is in the [Tools and events reference](tools-and-events.md#chrome-events).

## Tools and permissions

`buildToolSet()` in `src/tools/index.ts` maps each Chrome permission to a bucket of tools. A tool is exposed only when all of these hold:

1. Chrome reports the permission as granted (`chrome.permissions.getAll()`), whether it is a required permission or an optional one the user granted on the options page.
2. `config.json` does not list it under `permissions.blocked`, and, if `permissions.allowed` is set, lists it there.
3. The API namespace actually exists on `chrome` in this browser.

A small set of tools needs no permission at all: `code_mode`, `code_scripts`, `storage_get`, `storage_set`, the OPFS tools, `artifact_create`, `ui_update`, `action_history`, `action_undo` and the `window_*` tools.

If a tool is **not** available but the prompt mentions the tool name or its permission, the model is still given the tool, wired to a stub that returns an explanatory error. This lets the model tell the user which permission to enable instead of hallucinating a call.

Every tool is wrapped so that a thrown error becomes `{ ok: false, error }` rather than failing the run.

**Provider tools** (`src/provider-tools.ts`) are executed by the model provider, not the extension: `web_search`, `web_fetch` and `code_execution` on Anthropic; `google_search`, `url_context` and `code_execution` on Google; `web_search` on OpenAI. They are on by default and can be disabled by name. On a name clash the extension's own tool wins.

## code_mode and the sandbox

`code_mode` lets the model write one async JavaScript routine that calls many tools, instead of spending a model round trip per tool call.

```
service worker ──message──▶ offscreen document ──postMessage──▶ sandbox iframe
   executes the tool  ◀──────── relays the call ◀──────────────  tools.tab_list()
```

- The script runs in `dist/sandbox.html`, a manifest-declared sandbox page: opaque origin, no `chrome.*`, `connect-src 'none'`. `fetch`, `XMLHttpRequest`, `WebSocket` and browser storage are replaced with functions that throw a message pointing at the right tool.
- Inside the script only `tools.<name>(args)`, `callTool(name, args)`, `input`, `log()` and `console` are provided. Tool names resolve in snake_case or camelCase.
- Each execution gets a random id and nonce. The service worker rejects tool calls that do not carry them.
- Limits: 60 seconds by default (maximum 180), 100 inner tool calls by default (maximum 250). `code_mode` cannot call itself.
- Repeated `tab_read` calls for the same tab are served from a per-execution cache.
- A script can be saved with `saveAs` and re-run by name. Saved with `onEvents`, it becomes a **fast path**: matching events run the script (8 second timeout, 30 tool calls) without calling the model at all, as long as it returns a truthy value that is not `{ handled: false }`.

The runtime appends a generated guide to the system prompt on every run, listing the tools available inside `code_mode` and any saved routines. Prompt authors do not need to document `code_mode` themselves.

## The declarative UI

The popup's "Agent UI" tab and the side panel render a JSON specification through `UIRenderer` (`src/ui-renderer.ts`). The specification comes from one of two places:

1. The last call the agent made to `ui_update`, stored under `__pib_dynamic_ui`.
2. Otherwise, the ` ```ui ` block in `prompt.md`.

The stored copy is cleared on install and update so a changed prompt takes effect.

Components include text, buttons, alerts, inputs, selects, switches, sliders, metrics, tables, task lists, cards, a chat box and an action history list. A button's `action` decides what a click does:

| Action | Effect |
| --- | --- |
| `trigger-run` | Sends `ui-interaction` to the service worker, which starts a `manual` run. The component id, the payload and current form values are included in the user message. |
| `chat-message` | Starts a `manual` run with the typed message. |
| `undo-last` / `undo-action` | Reverts the last run's actions, or one action. |
| `open-studio` | Opens the Studio. |
| `chrome-api` | Calls the named `chrome.*` method directly from the page, with the given arguments. No model call. See [Security](security-and-privacy.md#the-chrome-api-button-action). |

Components can bind to stored state with `storageKey` (or `dataKey`), which resolves to the same `state:<key>` namespace `storage_set` writes to, and update live when the value changes.

## Where data lives

Everything is local to the browser profile. Nothing is synced.

### `chrome.storage.local`

| Key | Contents |
| --- | --- |
| `provider`, `model`, `alarmMinutes`, `keys`, `onboarded`, `disabledProviderTools` | User settings. `keys` holds one API key per provider, in plain text. |
| `agentSettingsValues` | The user's choices for the fields declared in `agentSettings`. |
| `state:<key>` | Agent state written by `storage_set`. |
| `__pib_audit_index` | Summaries of the last 500 runs. |
| `__pib_artifact_index` | Metadata for the last 2,000 artifacts. |
| `__pib_action_history` | The last 100 reversible actions. |
| `__pib_live_logs`, `__pib_run_status` | The last 60 live log events and the current run status. |
| `__pib_dynamic_ui` | The last UI specification from `ui_update`. |
| `__pib_saved_scripts` | Saved `code_mode` routines. |
| `__pib_last_scheduled_run_at`, `__pib_pending_bootstrap`, `__pib_granted_opt_perms` | Scheduler and lifecycle bookkeeping. |
| `activeUndoToast`, `lastSortSnapshot` | The undo banner and the tab layout snapshot behind it. |
| `studioProjects`, `activeStudioProjectId`, `studioLiveOverride` | Studio projects and the active live override. |

`storage_get` and `storage_set` cannot reach the unprefixed system keys. They always read and write `state:<key>` (`src/storage/state-keys.ts`).

### `chrome.storage.session`

The startup cooldown deadline, the event run history used by the circuit breaker, and the keepalive heartbeat. Cleared when the browser closes.

### OPFS (origin private file system)

| Path | Contents |
| --- | --- |
| `audit/<runId>.json` | The full audit entry for each run. |
| `artifacts/YYYY-MM-DD/<slug>-<id>.<ext>` | Artifact content. |
| `events/queue.jsonl` | The pending event queue. |
| `screenshots/<timestamp>.png` | Output of `tab_screenshot`. |
| `state/context-menu-index.json` | The agent's own registry of context menu items (Chrome has no API to list them). |
| anything else | Files the agent writes with `opfs_write`. |

## The Studio

The Studio (`dist/studio.html`) is an IDE that runs inside the root extension.

- **Projects** are stored in `chrome.storage.local` under `studioProjects`. Starter templates come from `src/generated-examples.json`, which `build.js` regenerates from `examples/` on every build.
- **Activate** writes `studioLiveOverride`. While it is enabled, the running extension uses the project's prompt instead of the bundled `prompt.md`, and merges the project's config over `config.json`. The scheduler and event subscriptions re-read it immediately. This changes the prompt and config only: the override cannot add Chrome permissions the host extension does not already have.
- **AI helpers** (`src/studio-ai.ts`) generate a project from a description or attachments, refine a prompt, generate a UI skeleton, a theme and an icon. They call the provider directly from the Studio page with the key from the options page.
- **Packaging** (`src/compiler.ts`) builds a standalone extension in the browser: it fetches the runtime bundles from the running extension, writes a manifest and config, renders icons on a canvas, and produces a zip or writes an unpacked folder through the File System Access API.

## Build pipeline

`build.js` drives esbuild.

- Each entry point (`background`, `popup`, `sidepanel`, `options`, `offscreen`, `artifacts-browser`, `sandbox`, and `studio` for the root) is bundled separately as an ES module targeting Chrome 120. HTML and CSS are copied as is.
- agent-do imports Node-only modules (`node:*`, the MCP SDK, `just-bash`). An esbuild plugin redirects them to stubs in `src/stubs/`. MCP server mounting therefore does not work in this build.
- Zod is forced into "jitless" mode by a banner and by `src/zod-jitless.ts`, because the extension CSP forbids `eval` and Zod would otherwise probe for it.
- For an example build, `build.js` merges the example's partial manifest over `scripts/templates/manifest.json`. See [Building and packaging](building-and-packaging.md#how-an-example-manifest-is-merged).
- After a non-watch build, the version is bumped if the content hash changed.
