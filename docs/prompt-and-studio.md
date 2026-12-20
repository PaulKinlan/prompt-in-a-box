# Prompt Authoring, Declarative UI & Extension Studio

A Prompt in a Box extension's entire behavior lives in [`prompt.md`](../prompt.md). Swap `prompt.md` (plus any permissions/settings needed in [`manifest.json`](../manifest.json) and [`config.json`](../config.json)), rebuild, and the same runtime becomes a completely different extension.

---

## Prompt Authoring Conventions (`prompt.md`)

1. **Title & Intro**: Start with a `# Title` heading and a short 1–2 sentence description (used by `build.js` and `scripts/gen-icons.js` when no explicit `manifest.json` overrides them).
2. **Optional Declarative UI Block**: Place a fenced ```` ```ui ```` JSON block directly after the intro paragraph so the popup and side panel render an immediate interface before the first LLM run.
3. **Lifecycle & Bootstrap Sections (`src/lifecycle.ts`)**:
   - Mention `context_menu_create`, `alarm_set`, `bootstrapAt`, `on first install`, or add a `## On install` / `## Bootstrap` / `## Setup` heading if the extension needs a one-time idempotent install/update bootstrap run (if no API key is configured at install time, bootstrap defers automatically until onboarding completes).
   - Add a `## On startup` heading (or mention `when the browser starts`) if the prompt should run on `chrome.runtime.onStartup`.
   - Use idempotent checks (`context_menu_list` before `context_menu_create`, `storage_get` before seeding defaults). Context menus, keyboard shortcuts, and omnibox keywords survive service worker restarts; `chrome.storage.local` remains your source of truth.
4. **Event Subscriptions (`src/events/dispatcher.ts`)**:
   - Name queued Chrome events explicitly (e.g., `## On tabs.onUpdated` or `## On bookmarks.onCreated`) to opt into immediate wake-ups on matching events (`tabs.onUpdated` and `webNavigation.onCompleted` wake only on `http://`/`https://` URLs).
   - Write `"Get queued ..."` if you only want passive collection until the next scheduled `alarm` run.
5. **High-Speed Batching (`code_mode`)**:
   - Instruct the agent to batch multi-item inspection or multi-step updates inside a single `code_mode` async script instead of taking serial LLM tool turns.
   - Check `tab.canScript` from `tab_list` before calling `tab_read` (skip discarded, `chrome://`, and blocked pages, and skip obvious domains such as YouTube, GitHub, Mail, or Figma unless page content is needed).
   - Isolate tab operations per `windowId`, leave `pinned` and `active` tabs undisturbed, and preserve existing `collapsed` tab-group state.
6. **Reversible Mutations & Undo (`action_toast`)**:
   - Call `action_toast({ message, undoLabel })` after batch tab/bookmark mutations so the popup displays a non-intrusive Undo banner backed by `src/action-history.ts`.
   - Include an `action-history` component in declarative UI blocks and preserve it across `ui_update` calls.

---

## Declarative Dynamic UI (` ```ui ` & `ui_update`)

The declarative UI engine (`src/ui-renderer.ts` + `src/ui-renderer.css`) compiles JSON schemas either statically from `prompt.md` (` ```ui `, ` ```json ui `, or ` ```json:ui `) or dynamically at runtime via the `ui_update` tool (`__pib_dynamic_ui`).

### Themes & Layout Modes

- **Themes (`theme`)**: `"default"` (also `"light"`, `"glassmorphic"`), `"compact"`, `"warm-paper"` (also `"warm-editorial"`), `"dark"` (also `"neon-dark"`).
- **Layout Modes (`layoutMode`)**: `"stack"`, `"bento-grid"` (supports `span: 1 | 2`), `"two-column"`, `"tabbed"`, `"chat-first"`, `"compact-feed"`.
- **Theme Tokens (`themeConfig`)**: `accentColor`, `backgroundGradient`, `cardOpacity`, `blurPx`, `borderRadiusPx`, `textColor`, and `customCss` (note: model-supplied `customCss` from `ui_update` is stripped for security; author `prompt.md` / `config.json` `customCss` is sanitized and scoped under `.ui-container`).

### Supported UI Components

| Category | Component `type` values |
| --- | --- |
| Typography & Layout | `header`, `text`, `divider`, `icon`, `image` |
| Telemetry & Status | `metrics`, `alert`, `toast`, `progress`, `summary`, `table`, `list`, `key-value`, `run-progress`, `console` |
| Interactive Controls | `button`, `input`, `textarea`, `password` (`secret`), `select`, `radio`, `checkbox`, `switch` (`toggle`), `slider` (`range`), `date-time`, `file` |
| Rich Workflows | `card` / `cards`, `carousel`, `dialog`, `menu`, `chat`, `task-list`, `action-list`, `action-history` |

### Data Binding & Interaction Actions

- **Storage Binding (`storageKey` / `dataKey`)**: Automatically hydrates component values from `chrome.storage.local` (`state:<shortKey>`) and updates live on `chrome.storage.onChanged` (reserved `__pib_*` / system keys are blocked). Set `triggerOnChange: true` on inputs to dispatch `ui-interaction` events on edit.
- **Supported `action` Values**:
  - `"trigger-run"`: Sends `{ type: 'ui-interaction', componentId, action, payload: { ...payload, formValues } }` to the background worker.
  - `"chrome-api"`: Executes allowlisted client-side Chrome APIs (`tabs.create`, `tabs.update`, `tabs.highlight`, `windows.update`, `runtime.openOptionsPage`, `sidePanel.open`) validated by `src/security/ui-sanitizer.ts`.
  - `"undo-last"` / `"undo-action"`: Reverts the last run snapshot/action or a specific `actionId`.
  - `"open-studio"`: Opens `dist/studio.html`.
  - `"chat-message"`: Dispatches chat input messages to the agent loop.
  - `"none"`: Display-only button/item.

---

## Sandboxed `code_mode` & Zero-Token Event Scripts (`src/code-mode.ts`)

`code_mode` executes agent-generated async JavaScript inside Chrome's isolated MV3 sandbox (`dist/sandbox.html`) with access to:

- `tools.<snake_case>(args)` or `tools.<camelCase>(args)` (plus `callTool(name, args)` and single-primitive shorthands such as `tools.tab_read(tabId)` or `tools.storage_get("key")`).
- `chrome.<namespace>.<method>(...args)` — proxied Universal `chrome.*` Bridge covering 54 Chrome MV3 namespaces with policy checks, URL/storage safety guards, dry-run simulation, and universal undo snapshot capture.
- `input` (arbitrary JSON input object; for event fast-path routines, `{ event, now }`).
- `log(...args)` / `console.log(...)` (streamed to live run logs).

### Saved Reusable Routines & `onEvents` Fast Path

Agents can save scripts to `chrome.storage.local` (`__pib_saved_scripts`) via `code_mode({ saveAs: "routine_name", description: "...", onEvents: ["tabs.onUpdated"], code: "..." })` and manage them with `code_scripts` (`list`, `get`, `delete`):

- Future runs can invoke saved scripts by `scriptName` without regenerating code.
- Routines bound with `onEvents` run automatically inside the sandbox when matching Chrome events fire (~30ms, **0 LLM tokens**). Returning `{ handled: true }` (or truthy) consumes the event; returning `{ handled: false }` falls back to the regular OPFS queue / LLM run.

---

## Prompt in a Box Extension Studio (`dist/studio.html`)

The root workspace ships as the **Master Studio & Playground Hub** (`config.json` sets `ui.showStudio: true` and `schedule.defaultAlarmMinutes: 0`). Standalone example builds omit `studio.html` / `studio.js` unless built with `--with-studio` or exported with `includeStudio: true`.

Studio (`src/studio.ts`, `src/studio-ai.ts`, `src/compiler.ts`) runs entirely inside the browser with a **Hybrid Canvas** workspace (rail + optional drawer + 2-pane split canvas) and includes:

- **Starter & Example Templates**: Loads built-in starters (`Sorting Hat`, `Bookmark Gardener`) and all examples from `dist/examples-catalog.json` (generated alongside `src/generated-examples.json`).
- **Multimodal AI Extension Architect**: Generates a complete blueprint (`name`, `slug`, `permissions`, `optional_permissions`, `host_permissions`, `agentSettings`, `iconBrief`, `promptMarkdown`), refines themes/UI skeletons, and supports iterative conversational refinement (`chatRefineProjectWithAI`) from text or attached mockups/images/documents.
- **Deterministic Permission Inference (`inferPermissionsFromPrompt`)**: Scans `prompt.md`, description, `agentSettings`, tool names, and Chrome event references in `src/capabilities.ts` to suggest missing Chrome permissions and host patterns with rationale (filtering `NON_OPTIONAL_PERMISSIONS` like `debugger`, `declarativeNetRequest`, and `proxy` out of `optional_permissions`).
- **Live Workspace Override & Dry-Run Toggle (`studioLiveOverride`)**: Click **Activate in Extension** to hot-swap the active `prompt.md` and `config` in `chrome.storage.local` without rebuilding on disk, test runs directly (`studio-test-run`), and flip the **Dry-Run toggle** (`#runnerDryRunToggle`) to simulate mutating `chrome_call` / `chrome.*` calls safely without modifying browser state.
- **In-Browser Icon Composer & Compiler (`src/compiler.ts`)**:
  - Generates AI icons or vector squircle + glyph icons at `512×512` on Canvas and progressively downsamples to `128`, `48`, `32`, and `16 px`.
  - Computes SHA-256 content hashes and auto-bumps patch versions on content change.
  - Builds a valid MV3 `manifest.json` (stripping non-standard `prompt_in_a_box` keys), bundles the extension runtime assets (including `dist/chunks/*` listed in `dist/runtime-manifest.json`) via `chrome.runtime.getURL`, and exports either a zero-dependency deflated `.zip` archive or an unpacked directory directly to disk via `showDirectoryPicker()`.
