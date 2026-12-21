# Prompt in a Box

A Chrome MV3 extension whose entire behavior lives in a single markdown file ([`prompt.md`](prompt.md)). Built on [`@earendil-works/pi-agent-core`](https://www.npmjs.com/package/@earendil-works/pi-agent-core), [`@earendil-works/pi-ai`](https://www.npmjs.com/package/@earendil-works/pi-ai), and [`@earendil-works/pi-schema`](https://www.npmjs.com/package/@earendil-works/pi-schema), it turns [`manifest.json`](manifest.json) into a capability boundary, runs an event- and alarm-driven agent loop in a service worker, persists state in OPFS and `chrome.storage.local`, and ships with an in-browser Extension Studio and 31 ready-to-run examples (introduced in [where prompts run](https://aifoc.us/where-prompts-run)).

> [!IMPORTANT]
> **Security & Sandbox Boundaries**
> - **No-`eval` MV3 CSP**: Extension pages enforce `script-src 'self'` with zero-`eval` JSON Schema validation (`@earendil-works/pi-schema`) and `connect-src` restricted strictly to Anthropic, Google Gemini, and OpenAI endpoints.
> - **Capability & Permission Gating**: Chrome permissions in [`manifest.json`](manifest.json) and policies in [`config.json`](config.json) gate all 79 curated tools, the Universal `chrome.*` Bridge (54 MV3 namespaces), and 44 events (43 Chrome event sources + synthetic `contentScript.message`); `pageAccessGate` verifies `http:`/`https:`, `scripting`, and host permissions before DOM injection.
> - **Message Guard & UI Sanitizer**: `src/security/message-guard.ts` verifies sender extension origin and enforces `ui.allow*` policies in the service worker; `src/security/ui-sanitizer.ts` allowlists `chrome-api` actions, validates URLs/icons/images, and strips model-supplied `customCss`.
> - **Sandboxed `code_mode` & Prompt Fencing**: Dynamic scripts run in an opaque-origin MV3 sandbox (`dist/sandbox.html`, `connect-src 'none'`, no `chrome.*`) with nonce-verified RPCs; untrusted tab/event metadata is stripped of control/bidi chars and fenced in `<tool_output>`. See [Security Model](docs/security-model.md).

## 30-Second Quick Start

```sh
npm install
npm run use tab-hygiene   # optional: swap root prompt/manifest with any example
npm run build             # bundles runtime to dist/ (or `npm run build <slug>` for standalone)
```

1. Open `chrome://extensions`, enable **Developer mode**, and click **Load unpacked** on the repo root (or `dist/examples/<slug>/` for a standalone example build).
2. On first install, the **Options** page opens automatically — pick **Anthropic (Claude)**, **Google (Gemini)**, or **OpenAI (GPT)**, paste your API key, click **Test**, and click **Save**.
3. Click the toolbar icon and press **Run now** (or click **Open Extension Studio** in the default root workspace). For example, with `tab-hygiene` active and 20+ open tabs, you will receive a desktop notification within a few seconds and periodic sweeps every 30 minutes (`0` disables scheduled ticks in the root Studio config).

To build a distributable archive (`prompt-in-a-box.zip`, excluding `examples/` and `src/`):

```sh
npm run release           # build + pack root extension
npm run pack <slug>       # build + pack standalone example into examples/<slug>/<slug>.zip
```

## Architecture

```mermaid
flowchart LR
  Triggers["Triggers and Events (alarms, commands, omnibox, menus, UI)"] --> SW["Service Worker (background.ts + Pi SDK)"]
  Prompt["prompt.md and config.json (plus Studio override)"] --> SW
  Manifest["manifest.json (Permissions and CSP Boundary)"] --> Gate["Permission and Policy Gate (tools + events)"]
  Gate --> SW
  SW --> Providers["LLM Providers (Anthropic, Google, OpenAI)"]
  SW --> Tools["79 Curated Tools + Universal chrome.* Bridge (54 NS)"]
  SW --> Offscreen["Offscreen Host (offscreen.ts: clipboard, DOMParser)"]
  Offscreen --> Sandbox["MV3 Sandbox (sandbox.html: code_mode, HTML preview)"]
  Sandbox -->|Nonce RPC| SW
  SW --> State["Storage (OPFS artifacts and audits + chrome.storage.local)"]
  State --> UI["Extension Surfaces (popup, sidepanel, options, artifacts, studio)"]
```

On every wake (`install`, `update`, `startup`, `alarm`, `event`, `manual`, or `onboarding-test`), `src/background.ts`:

1. Loads the active prompt ([`prompt.md`](prompt.md) or Studio Live Override) via `chrome.runtime.getURL`.
2. Builds the granted, policy-allowed Chrome tool registry (`src/tools/define.ts`) and attaches enabled provider-native tools (`src/provider-tools.ts`, including a custom Google stream wrapper for grounding and code execution).
3. Drains up to 50 queued Chrome events from OPFS, injects local time, `agentSettings`, and fenced tab/group context, and runs the Pi SDK agent loop (`runPiAgentLoop` in `src/pi-runtime.ts`, `maxIterations: 12`, 4.5-minute keepalive guard).
4. Streams live telemetry, records reversible action history (`action_toast` / `action_undo`), writes full audit traces to OPFS (`audit/<runId>.json`), and lets Chrome suspend the idle service worker.

## What It Does

| Capability | Summary |
| --- | --- |
| **Prompt-Defined Runtime** | Swap [`prompt.md`](prompt.md) (or toggle **Live Override** in Studio) to turn the same runtime into a tab organizer, summarizer, bookmark cleaner, or omnibox assistant. |
| **Declarative & Dynamic UI** | Render fenced ```` ```ui ```` JSON dashboards in the popup and side panel across 4 themes (`default`, `compact`, `warm-paper`, `dark`), 6 layouts, live storage bindings, and runtime `ui_update` calls. |
| **Sandboxed `code_mode`** | Batch parallel tab/data operations inside an isolated MV3 sandbox with a proxied `chrome.*` bridge, or save `onEvents` routines that handle matching Chrome events in ~30ms with zero LLM tokens. |
| **Chrome APIs & Events** | Access 79 curated tools across 27 permission buckets, the Universal `chrome.*` Bridge (`chrome_discover`, `chrome_call`, `permission_request` with one-click Grant & Retry banner) covering 54 MV3 namespaces, provider-native tools, and 44 events (43 Chrome event sources + synthetic `contentScript.message`). |
| **Audit, Artifacts & Undo** | Inspect per-run tool traces, token counts, and USD cost in Options (**Export JSON**), browse OPFS artifacts in `dist/artifacts.html`, and revert mutations via `action_toast` / `action_undo`. |
| **In-Browser Studio & CLI** | Scaffold multimodal extensions (`npm run create`), generate AI/procedural icons (`npm run icons`), design and dry-run extensions in the Hybrid Canvas Studio (`src/studio.html`, exporting `.zip` / unpacked folders from Chrome), and enforce [`config.json`](config.json) policy locks. |

### Supported Providers & Native Tools

API keys are stored *per provider* in `chrome.storage.local`; only the active provider's key and endpoint (`connect-src`) are contacted at runtime. Server-executed provider tools are enabled by default and can be disabled consistently by tool name across providers:

| Provider | Endpoint (`connect-src`) | Server-Executed Tools |
| --- | --- | --- |
| **Anthropic (Claude)** | `https://api.anthropic.com` | `web_search`, `web_fetch`, `code_execution` |
| **Google (Gemini)** | `https://generativelanguage.googleapis.com` | `google_search`, `url_context`, `code_execution` |
| **OpenAI (GPT)** | `https://api.openai.com` | `web_search` |

## Documentation

| Document | Covers |
| --- | --- |
| [Configuration & Manifest](docs/configuration.md) | Complete [`config.json`](config.json) schema, precedence, provider/model/schedule/permission policy locks, `agentSettings`, all `ui.*` / `features.*` flags, [`manifest.json`](manifest.json), and manifest merging rules. |
| [Prompt & Studio Guide](docs/prompt-and-studio.md) | Authoring [`prompt.md`](prompt.md), lifecycle/bootstrap hooks, declarative ```` ```ui ```` schemas & `ui_update`, `code_mode` + zero-token `onEvents` scripts, action undo, and Extension Studio (`dist/studio.html`). |
| [Tools, Events & Storage](docs/tools-events-and-storage.md) | MV3 service worker execution loop, 7 run triggers, scheduling & jitter guard, all 79 curated tools, Universal `chrome.*` Bridge (54 namespaces), provider-native tools, offscreen document, 44 events, OPFS, artifacts, and audit log. |
| [CLI & Packaging](docs/cli-and-packaging.md) | `build`, `build:prod`, `build:examples`, `watch`, `use`, `create`, `icons`, `pack`, `release`, `bump`, `version:status`, `typecheck`, and `test` workflows, `src/sdk-shims/*`, shared chunks, and content-hash semver bumping. |
| [Security Model](docs/security-model.md) | No-`eval` MV3 CSP, zero-`eval` `@earendil-works/pi-schema`, `sandbox.html` isolation, `message-guard`, `ui-sanitizer`, `<tool_output>` untrusted fencing, `mutation-guard` loop suppression, and secret/config custody. |
| [Examples Catalogue](docs/examples.md) | Directory of all 31 demo prompts in `examples/`, manifest extras (`commands`, `omnibox`, `agentSettings`), and proof-of-concept caveats. |
| [Examples Guide](examples/README.md) | Per-example build (`npm run build <slug>`), package (`npm run pack <slug>`), and root activation (`npm run use <slug>`) rules. |

## Swapping Prompts & Extending

- **Swap behavior**: Replace [`prompt.md`](prompt.md) (or run `npm run use <example-slug>`). Nothing in `background.ts`, `config.ts`, `popup.ts`, or `src/tools/` is tied to a single prompt.
- **Reach any Chrome MV3 API**: The Universal `chrome.*` Bridge (`chrome_discover`, `chrome_call`, `permission_request`, and `chrome.<ns>.<method>()` inside `code_mode`) covers 54 Chrome MV3 namespaces with dry-run simulation and universal undo snapshots. For heavily used APIs, you can also add a curated tool module in `src/tools/`, register it in `src/tools/index.ts`, and rebuild (`npm run build`).
- **Lightweight browser-native bundle**: `@earendil-works/pi-agent-core`, `@earendil-works/pi-ai`, and `@earendil-works/pi-schema` bundle cleanly for Chrome MV3 service workers using browser-native `fetch` SDK shims (`src/sdk-shims/*`, opt out with `--full-sdks`), shared ESM chunks (`dist/chunks/*`), zero Node.js stubs, and zero `eval` / `new Function` usage.

## Layout

```text
manifest.json           – MV3 permissions, optional_permissions, CSP, sandbox pages
config.json             – static provider/model/schedule policies, agentSettings, UI flags
prompt.md               – active extension behavior & optional declarative ```ui block
icon*.png               – extension icons (16/32/48/128 + icon.png); regenerate with `npm run icons`
build.js                – esbuild bundler → dist/ (or dist/examples/<slug>/)
src/
  background.ts         – MV3 service worker: triggers, alarms, Pi SDK agent loop, RPC router
  pi-runtime.ts         – Pi SDK runtime wrapper (Agent loop, model registry, Google stream hooks)
  config.ts             – configuration precedence, policy locks, Studio live override
  capabilities.ts       – Chrome capability catalog & prompt permission inference
  chrome-bridge.ts        – Universal Chrome MV3 API bridge (54 namespaces, dry-run, undo snapshots)
  code-mode.ts            – sandboxed JS runner, chrome.* proxy, saved routines, onEvents fast path
  compiler.ts             – in-browser extension compiler, Canvas icons, PKZIP & directory export
  ui-renderer.ts          – declarative UI engine (themes, layouts, storage bindings, live logs)
  audit.ts                – per-run OPFS audit log & chrome.storage.local summary index
  artifacts.ts            – user-facing OPFS artifact store & index
  action-history.ts       – reversible mutation journal & inverse operations
  scheduling.ts           – system alarm protection & jitter guard
  lifecycle.ts            – bootstrap detection, startup cooldown, circuit breaker, keepalive
  page-reader.ts          – DOM reader-mode extraction & pageAccessGate
  offscreen.ts            – offscreen DOM worker (clipboard, DOMParser, sandbox iframe host)
  sandbox.ts              – isolated opaque-origin sandbox runtime & teach guards
  provider-tools.ts       – Anthropic / Google / OpenAI native provider tools & Google grounding/code-execution wrapper
  popup.ts / sidepanel.ts / options.ts / artifacts-browser.ts / studio.ts
  sdk-shims/              – browser-native fetch shims for @google/genai, openai, @anthropic-ai/sdk
  tools/                  – 79 curated Chrome API tools (`defineTool` + `@earendil-works/pi-schema`)
  events/                 – 44 events (43 Chrome event sources + synthetic contentScript.message), OPFS JSONL queue, self-mutation guard
  security/               – message-guard.ts, ui-sanitizer.ts, untrusted.ts
  storage/                – OPFS wrapper & state key namespace protection
scripts/
  create.js               – `npm run create`: multimodal AI scaffolder into examples/<slug>/
  use.js                  – `npm run use`: activate an example in root (backs up to .pib-backup/)
  pack.js                 – `npm run pack`: zip root or standalone example extensions (`--prod` default)
  gen-icons.js            – `npm run icons`: AI or procedural 16/32/48/128/icon.png generator
  version.js              – SHA-256 content-hash tracking & semver auto-bumping
  run-tests.js            – esbuild (`os.tmpdir()`) + `node --test` runner for pure-Node unit tests
  lib/manifest-merge.js   – shared MV3 permission/host/CSP merging for build & use
examples/                 – 31 standalone prompt-driven Chrome extension examples
tests/                    – pure-Node unit tests (13 current suites covering bridge, compiler, code_mode, shims, events, runtime, security, tooling, UI, voice input)
docs/                   – architecture, configuration, tooling, security, and example docs
```

## Development

```sh
npm run typecheck       # TypeScript verification (`tsc --noEmit`)
npm test                # Pure-Node unit tests (`node scripts/run-tests.js`)
npm run watch           # Incremental esbuild watch mode
npm run icons           # Generate/refresh root and example icons
npm run create "Idea"   # Scaffold a new multimodal AI example under examples/<slug>/
npm run version:status  # Inspect version & content-hash status across root and examples
```

## Testing Scope

- `npm test` runs pure-Node unit tests (`tests/*.test.ts`); automated Chrome browser / live LLM E2E tests are not included.

## License

[Apache-2.0](LICENSE)
