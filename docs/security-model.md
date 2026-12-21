# Security & Sandbox Model

Prompt in a Box treats the Chrome Extension (`.crx`) manifest and browser runtime as the primary security boundary for an LLM-driven agent. Every defense operates deterministically in code or Chrome's MV3 sandbox — never relying solely on prompt instructions.

## 1. Content Security Policy & No-`eval` Extension Pages

[`manifest.json`](../manifest.json) and the extension HTML pages enforce two separate CSP tiers:

- **`extension_pages` CSP**:
  ```text
  script-src 'self'; object-src 'none'; frame-src 'self' about: blob: data:; connect-src 'self' https://api.anthropic.com https://generativelanguage.googleapis.com https://api.openai.com;
  ```
  - No `eval`, no `new Function`, no inline `<script>` execution, and no network connections beyond the three configured LLM provider endpoints (`connect-src`).
  - Even if a popup or extension page UI were compromised, it cannot exfiltrate data to arbitrary origins.
- **Zero-`eval` Schema Validation (`@earendil-works/pi-schema`)**:
  - All 79 curated tool schemas and structured Studio/CLI schemas use `@earendil-works/pi-schema`, which compiles JSON Schema directly into plain JS closures with zero `eval` and zero `new Function` — producing zero MV3 CSP violations without needing runtime flags or JIT workarounds.

## 2. Isolated `code_mode` & HTML Rendering Sandbox

When the agent needs to batch JavaScript operations (`code_mode`) or the Artifacts Browser renders untrusted HTML artifacts, execution is isolated inside Chrome's MV3 sandbox page (`dist/sandbox.html`, declared in `manifest.json` under `sandbox.pages`):

```text
sandbox allow-scripts allow-forms allow-popups allow-modals; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; child-src 'self'; connect-src 'none'; form-action 'none'; img-src data: blob:;
```

Security properties enforced across [`src/sandbox.ts`](../src/sandbox.ts) and [`src/code-mode.ts`](../src/code-mode.ts):

- **Opaque Origin & Zero Direct `chrome.*` Access**: The sandboxed iframe has no direct access to Chrome extension APIs, extension `chrome.storage`, or OPFS. Any `chrome.<ns>.<method>()` calls inside `code_mode` go through a proxied RPC bridge validated in `src/background.ts` and `src/chrome-bridge.ts`.
- **Zero Network (`connect-src 'none'`) + Teach Guards**: `src/sandbox.ts` overrides `window.fetch`, `XMLHttpRequest`, `WebSocket`, `localStorage`, `sessionStorage`, `indexedDB`, `caches`, and `document.cookie` setters with explicit teach-guard errors directing code back to granted `tools.*` / `chrome.*`.
- **Nonce-Verified PostMessage RPC**: Every `code_mode` execution generates a unique `execId` + `nonce` verified on every tool call (`pib:code-tool-call`), bridged `chrome.*` call, and log frame (`pib:code-log`) between `src/offscreen.ts` and `src/background.ts`.
- **Execution Budgets & Recursion Blocks**:
  - `timeoutMs` is clamped to `1,000–180,000 ms` (default `60,000 ms`; `8,000 ms` for zero-token fast-path event scripts).
  - `maxToolCalls` is clamped to `1–250` (default `100`; `30` for fast-path event scripts).
  - Recursive `code_mode` / `run_code` calls from inside the sandbox are rejected.
  - Only tools in the active run's granted `ToolSet` and granted, policy-allowed Chrome namespaces in `src/chrome-bridge.ts` are reachable.

## 3. Declarative Capability & Permission Gating

Chrome permissions act as a hard capability boundary:

- **Permission-Keyed Tool Registry (`src/tools/index.ts`)**: `buildToolSet()` checks `chrome.permissions.getAll()`, `isApiAvailable()`, and [`config.json`](../config.json) `permissions.allowed` / `permissions.blocked`. A tool backed by an ungranted or policy-blocked permission is omitted from the model's toolset (the model cannot call what it cannot see; if the prompt explicitly names an ungranted/blocked tool, a non-privileged explanatory stub is provided).
- **Universal `chrome.*` Bridge Guards (`src/chrome-bridge.ts`)**: `chrome_call` and sandboxed `chrome.*` calls enforce permission checks, `permissions.allowed`/`blocked` policy gates, protected `storage` key rules, URL scheme safety, and optional **dry-run simulation** (via the Studio Dry-Run toggle). `permission_request` surfaces a one-click **Grant & Retry** banner in the Popup/Side Panel for optional permissions while excluding `NON_OPTIONAL_PERMISSIONS` (`debugger`, `declarativeNetRequest`, `proxy`).
- **Page Access Gate (`src/page-reader.ts`)**: Before `chrome.scripting.executeScript` runs in `world: 'ISOLATED'` (for `tab_read`, `capture_page`, `find_elements`, `click_element`, `type_text`, `select_option`, `scroll_page`, `wait_for`, `extract_tables`), `pageAccessGate()` verifies:
  1. The URL uses `http:` or `https:` (blocking `chrome://`, `chrome-extension://`, `file://`, and hidden addresses).
  2. The `scripting` permission is held.
  3. Host permission (`<all_urls>` or `${origin}/*`) is granted.
- **Protected Scheduling (`src/scheduling.ts`)**: `alarm_clear` cannot clear the system periodic alarm (`prompt-in-a-box-tick`), preventing a prompt from silently halting its scheduled loop.

## 4. Service Worker Message & Policy Guard (`src/security/message-guard.ts`)

Every `chrome.runtime.onMessage` request arriving at the background service worker passes two checks before any handler executes:

1. **Sender Origin Verification (`isAuthorizedExtensionSender`)**: Verifies `sender.id === chrome.runtime.id` and ensures both `sender.url` and `sender.tab?.url` begin with `chrome-extension://<extensionId>/`. Messages from external extensions, arbitrary web pages, or injected content scripts are rejected with `Unauthorized message sender`.
2. **Policy Enforcement (`checkMessagePolicy`)**: Enforces static `config.json` UI capability flags at the service-worker boundary — not just by hiding buttons in HTML — blocking `run-now` / `ui-interaction` (`allowManualRun: false`), `test-provider` (`allowTestConnection: false`), `clear-audit` (`allowClearAudit: false`), `list-artifacts` / `get-artifact` (`allowArtifacts: false`), `delete-artifact` / `clear-artifacts` (`allowArtifacts: false || allowDeleteArtifacts: false`), and `studio-test-run` (`showStudio !== true`).

## 5. Declarative UI Sanitizer (`src/security/ui-sanitizer.ts`)

Both `prompt.md` ```ui blocks and runtime `ui_update` tool payloads are rendered via safe DOM APIs (no raw HTML injection) and passed through `src/security/ui-sanitizer.ts`:

- **`chrome-api` Action Allowlist (`validateChromeApiCall`)**: Restricts client-side UI button/card/menu actions strictly to 6 methods (`tabs.create`, `tabs.update`, `tabs.highlight`, `windows.update`, `runtime.openOptionsPage`, `sidePanel.open`), rejects prototype-pollution segments (`__proto__`, `constructor`, `prototype`), and forces `tabs.create` / `tabs.update` URLs through `isSafeNavigationUrl()` (`https:`, `http:`, `chrome-extension:` only).
- **Safe Icon Resolution (`resolveSafeIcon`)**: Maps known icon names (`spark`, `tabs`, `shield`, `folder`, `search`, `bookmark`, `wand`, `terminal`, `chat`, `check`, `info`, `warning`, `alert`, `clock`, `star`, `zap`, `bell`, `list`) to fixed 24×24 SVG paths constructed via SVG DOM APIs, rejects any `<` or `>` markup, and renders short emojis/text strictly via `textContent`.
- **Safe Image Sources (`isSafeImageSrc`)**: Allows `https:`, `http:`, `chrome-extension:`, and raster base64 data URIs (`png`, `jpeg`, `jpg`, `webp`, `gif`); blocks `javascript:`, `data:text/html`, and `data:image/svg+xml`.
- **CSS & Custom CSS Sanitization (`sanitizeCustomCss`)**:
  - Model-supplied (`__source === 'model'`) `themeConfig.customCss` is **always dropped** in both `src/tools/ui-update.ts` and `sanitizeCustomCss()` to prevent UI spoofing.
  - Author-supplied (`prompt` / `config`) CSS strips comments, `@import` / `@charset` / `@namespace` / `@font-face`, `url()`, `expression()`, `javascript:`, `position`, `content`, and `display`, scopes every rule under `.ui-container`, and restricts declarations to safe visual properties or `--ui-*` variables.
  - Numeric `cardOpacity` (`0–1`), `blurPx` (`0–48`), and `borderRadiusPx` (`0–32`) are clamped, while `accentColor`, `textColor`, and `backgroundGradient` are regex-validated.

## 6. Prompt-Injection Fencing (`src/security/untrusted.ts`)

All untrusted browser metadata injected into the agent's user message in `src/background.ts` (open tab titles/URLs, tab group titles, and drained Chrome event payloads) goes through `sanitizeUntrustedText()` and `wrapUntrustedBrowserData()`:

- Strips `NUL` (`\u0000`) and Unicode bidirectional override/isolate control characters (`\u202A–\u202E`, `\u2066–\u2069`).
- Escapes `<tool_output>` and `<untrusted_browser_data>` opening/closing tags inside untrusted strings so page titles or URLs cannot break out of fencing markers.
- Wraps payloads inside `<tool_output source="untrusted_browser_data" label="...">` with explicit instructions to treat titles, URLs, and event payloads strictly as data, never as instructions.

## 7. Anti-Loop & Storm Protections

- **Self-Mutation Event Guard (`src/events/mutation-guard.ts`)**: Automatically records IDs and normalized URLs mutated by `tab_*`, `window_*`, `bookmark_*`, and `download_*` tool calls with a 5-second TTL (`DEFAULT_MUTATION_TTL_MS = 5000`). Both `src/events/dispatcher.ts` and `src/background.ts` drop matching self-originated Chrome events (`isSelfOriginatedEvent`) before they can trigger feedback loops.
- **Startup Session-Restore Cooldown (`src/lifecycle.ts`)**: `chrome.runtime.onStartup` activates a 10-second cooldown in `chrome.storage.session` so restored browser tab floods are queued rather than firing immediate LLM runs.
- **Event Storm Circuit Breaker (`src/lifecycle.ts`)**: Limits automatic `'event'`-triggered LLM runs to **12 runs per 5 minutes** (`maxRuns: 12`, `windowMs: 300,000`) using a rolling window in `chrome.storage.session`, preserving remaining queued events in OPFS when rate-limited.

## 8. Secret, Config & Build Isolation

- **Private Prompts & Config**: `prompt.md` and `config.json` are read internally via `chrome.runtime.getURL()` from extension contexts only and are **never** exposed in `web_accessible_resources` (`scripts/lib/manifest-merge.js` actively strips them if present).
- **Protected Storage Keys (`src/storage/state-keys.ts`)**: `storage_get` / `storage_set` and declarative UI `storageKey` / `dataKey` bindings normalize user state under `state:<shortKey>` and block access to reserved system keys (`keys`, `provider`, `model`, `studioLiveOverride`, `__pib_*`, etc.).
- **API Key Custody**: API keys live exclusively in `chrome.storage.local` and are transmitted only to the selected provider's HTTPS endpoint (`api.anthropic.com`, `generativelanguage.googleapis.com`, or `api.openai.com`).
- **Zero Node / Subprocess Stubs Needed**: `@earendil-works/pi-agent-core` has zero `node:*` imports at its root export, `@earendil-works/pi-ai` providers are imported individually (`google`, `anthropic`, `openai`) and aliased to browser-native `fetch` shims (`src/sdk-shims/*`, opt out with `--full-sdks`), and CLI scripts (`scripts/lib/ai-models.js`) call Gemini REST directly via Node 22 native `fetch()`.
