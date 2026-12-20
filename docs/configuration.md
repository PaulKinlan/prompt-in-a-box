# Configuration & Manifest Reference (`config.json` / `manifest.json`)

Prompt in a Box separates **runtime behavior** ([`prompt.md`](../prompt.md)), **capabilities** ([`manifest.json`](../manifest.json)), and **static policy / UI governance** ([`config.json`](../config.json)). Extensions can declare static policies in `config.json` (or per-example `examples/<slug>/config.json`) to enforce locked enterprise, deployment, or evaluation configurations.

## Configuration Precedence

At runtime (`src/config.ts`), configuration values resolve in this order:

1. **Studio Live Override** (`chrome.storage.local.studioLiveOverride`, when enabled in Studio) — overlays `prompt` and `config` for live workspace testing.
2. **User Preferences** (`chrome.storage.local`) — provider choice, model, alarm minutes, per-provider API keys, and disabled provider tools set via Options / Popup (unless locked by policy).
3. **Static Extension Config** ([`config.json`](../config.json)) — bundled defaults, policy locks, UI visibility flags, `themeConfig`, and `agentSettings`.
4. **Legacy Manifest Fallback** (`manifest.prompt_in_a_box`) — checked only if `config.json` is absent or fails to load (stripped during modern `build` / `pack` runs).
5. **Hardcoded Fallbacks** (`DEFAULT_STATIC_CONFIG` / `FALLBACKS` in `src/config.ts`).

> [!NOTE]
> API keys are stored *per provider* (`anthropic`, `google`, `openai`) in `chrome.storage.local` so switching providers never erases other keys. Only the currently selected provider's key is used at run time.

---

## Complete `config.json` Schema

```json
{
  "version": "1.0.0",
  "prompt": "prompt.md",
  "pack_hash": "...",
  "showAgentUI": true,
  "providers": {
    "allowed": ["google", "anthropic", "openai"],
    "default": "google",
    "lockProvider": false
  },
  "models": {
    "default": "gemini-4-hydrogen",
    "lockModel": false,
    "allowCustomModelInput": true,
    "allowed": {
      "google": ["gemini-4-hydrogen", "gemini-4-neon", "gemini-4-carbon", "gemini-4-argon"],
      "anthropic": ["claude-sonnet-5-5", "claude-opus-5-5", "claude-fable-5-2", "claude-haiku-5-5"],
      "openai": ["gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.1-terra"]
    }
  },
  "schedule": {
    "defaultAlarmMinutes": 30,
    "lockSchedule": false
  },
  "providerTools": {
    "disabledByDefault": [],
    "lockProviderTools": false
  },
  "permissions": {
    "allowed": ["tabs", "storage", "alarms"],
    "blocked": []
  },
  "themeConfig": {
    "accentColor": "#2563eb",
    "borderRadiusPx": 10
  },
  "agentSettings": {
    "storageKey": "my_extension_settings",
    "title": "Extension Preferences",
    "fields": [
      {
        "id": "enableFeatureX",
        "label": "Enable Feature X",
        "hint": "Turns on auxiliary scanning.",
        "type": "boolean",
        "default": false
      },
      {
        "id": "scanMode",
        "label": "Scan Mode",
        "hint": "Choose between quick and deep scanning.",
        "type": "select",
        "default": "quick",
        "options": [
          { "label": "Quick Scan", "value": "quick" },
          { "label": "Deep Scan", "value": "deep" }
        ]
      }
    ]
  },
  "ui": {
    "showAgentUI": true,
    "showCosts": true,
    "showTokenUsage": true,
    "showToolCallDetails": true,
    "showHistory": true,
    "showVersionBadge": true,
    "showPolicyBadge": true,
    "showStudio": false,
    "showPopupHeader": true,
    "showViewSwitcher": true,
    "showStatusCard": true,
    "showKeyStatusBadge": true,
    "showScheduleSummary": true,
    "showRecentArtifacts": true,
    "showPopupFooter": true,
    "allowSettingsAccess": true,
    "allowSidePanel": true,
    "showSidePanelHeader": true,
    "showSidePanelStatusBar": true,
    "showActivityDrawer": true,
    "showRecentRuns": true,
    "autoRunOnSidePanelOpen": false,
    "showOnboardingBanner": true,
    "showProviderSelector": true,
    "showApiKeyInput": true,
    "showModelSelector": true,
    "showProviderTools": true,
    "showPermissionsManager": true,
    "showSchedule": true,
    "allowTestConnection": true,
    "allowManualRun": true,
    "showAuditLog": true,
    "showAuditStats": true,
    "showAuditFilters": true,
    "allowExportAudit": true,
    "allowClearAudit": true,
    "allowArtifacts": true,
    "showArtifactStats": true,
    "showArtifactFilters": true,
    "allowCopyArtifact": true,
    "allowDownloadArtifact": true,
    "allowDeleteArtifacts": true
  },
  "features": {
    "showAgentUI": true,
    "showProviderSelector": true,
    "showModelSelector": true,
    "showProviderTools": true,
    "showPermissionsManager": true,
    "showSchedule": true,
    "showAuditLog": true,
    "allowExportAudit": true,
    "allowClearAudit": true,
    "allowSidePanel": true,
    "allowArtifacts": true,
    "allowManualRun": true
  }
}
```

---

## Configuration Reference

### 1. Top-Level Options

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `version` | `string` | `"1.0.0"` (root repo: `"0.7.28"`) | Extension package version. Auto-bumped on build/pack when content hash changes. |
| `prompt` | `string` | `"prompt.md"` | Relative path to the markdown file defining the agent's prompt and logic. Path traversal (`..`) and URLs are rejected by `resolvePromptPath()`. |
| `pack_hash` | `string` | `""` | SHA-256 fingerprint of extension contents used for change detection (`scripts/version.js`). |
| `showAgentUI` | `boolean` | `true` | When `false`, hides the **Agent UI** tab (`#dynamicPopup` and the `Dashboard \| Agent UI` view switcher) from the popup, locking the view to the standard **Dashboard** (`#standardPopup`). Can also be set under `ui` or `features` (alias: `showAuditUI`). |
| `themeConfig` | `object` | `undefined` | Optional static theme token defaults (`accentColor`, `backgroundGradient`, `cardOpacity`, `blurPx`, `borderRadiusPx`, `textColor`, `customCss`) merged underneath runtime `ui_update` specs. |

### 2. Provider Settings (`providers`)

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `allowed` | `string[]` | `["anthropic", "google", "openai"]` | Whitelist of AI providers available to this extension. |
| `default` | `string` | `"google"` | Initial provider selected on install. |
| `lockProvider` | `boolean` | `false` | When `true`, locks the active provider to `default` and disables switching in UI. |

Supported endpoints (`PROVIDER_ENDPOINTS` in `src/config.ts`):

- **Anthropic (Claude)**: `https://api.anthropic.com` (default model `claude-sonnet-5-5`)
- **Google (Gemini)**: `https://generativelanguage.googleapis.com` (default model `gemini-4-hydrogen`)
- **OpenAI (GPT)**: `https://api.openai.com` (default model `gpt-6.2-sol`)

### 3. Model Settings (`models`)

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `default` | `string` | `"gemini-4-hydrogen"` | Default model identifier used by the agent loop. |
| `lockModel` | `boolean` | `false` | When `true`, locks the active model and disables model selection in the UI. |
| `allowCustomModelInput` | `boolean` | `true` | When `false`, restricts users strictly to model choices enumerated in `allowed`. |
| `allowed` | `object` | Curated provider lists | Maps each provider (`google`, `anthropic`, `openai`) to an array of allowable model ID strings. |

Curated default model IDs in `src/config.ts` / [`config.json`](../config.json):

- `anthropic`: `claude-sonnet-5-5`, `claude-opus-5-5`, `claude-fable-5-2`, `claude-haiku-5-5`, `claude-fable-5-1`, `claude-fable-5`, `claude-opus-5`, `claude-sonnet-5`, `claude-opus-4-8`, `claude-opus-4-7`, `claude-sonnet-4-6`, `claude-haiku-4-5`
- `google`: `gemini-4-hydrogen`, `gemini-4-neon`, `gemini-4-carbon`, `gemini-4-argon`, `gemini-3.8-flash`, `gemini-3.7-flash`, `gemini-3.6-flash`, `gemini-3.5-flash`, `gemini-3.5-flash-lite`, `gemini-3.1-pro-preview`, `gemini-3.1-flash-lite`
- `openai`: `gpt-6.2-sol`, `gpt-6.2-astra`, `gpt-6.1-sol`, `gpt-6.1-terra`, `gpt-6-astra`, `gpt-6-sol`, `gpt-6-luna`, `gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-5.6-luna`, `gpt-5.6`, `gpt-5.5`, `gpt-5.5-pro`, `gpt-5.4`, `gpt-5.4-pro`, `gpt-5.4-mini`, `gpt-5.4-nano`, `gpt-5.3-codex`, `o3`, `o4-mini`

### 4. Schedule Settings (`schedule`)

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `defaultAlarmMinutes` | `number` | `30` (root Studio config: `0`) | Default periodic execution interval in minutes. Set to `0` for "Never" (manual run / event-triggered only). |
| `lockSchedule` | `boolean` | `false` | When `true`, locks the background alarm schedule and prevents user edits. |

### 5. Provider Tools (`providerTools`)

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `disabledByDefault` | `string[]` | `[]` | Names of provider-native tools (`web_search`, `web_fetch`, `google_search`, `code_execution`, `url_context`) turned off by default. |
| `lockProviderTools` | `boolean` | `false` | When `true`, prevents users from toggling provider tools in settings. |

### 6. Permissions (`permissions`)

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `allowed` | `string[] \| undefined` | `undefined` | Optional whitelist of Chrome API permissions exposed to the agent (`__always__` tools remain active unless blocked). |
| `blocked` | `string[]` | `[]` | Blacklist of Chrome API permissions explicitly forbidden from tool generation and event dispatch. |

### 7. User Agent Settings (`agentSettings`)

Declarative schema for runtime agent preferences. Settings render automatically as toggles or dropdowns in both the popup and side panel, and their resolved values are injected into the prompt on every run as `Current user-configured agent settings`:

| Key | Type | Description |
| --- | --- | --- |
| `storageKey` | `string` | Key in `chrome.storage.local` where user-selected values are saved (names starting with `__pib_` are rejected and fall back to `agentSettingsValues`). |
| `title` | `string` | Header text displayed above the preferences card in the UI. |
| `fields` | `AgentSettingField[]` | Array of `{ id, label, hint?, description?, type: "boolean" \| "select", default, options?: [{ label, value }] }`. |

### 8. Granular UI Visibility Flags (`ui`)

Fine-grained controls to display or hide individual surfaces and capabilities. Note that `ui.showStudio` defaults to `false` in `DEFAULT_UI_CONFIG` (and `scripts/templates/config.json`) for standalone extensions, while the root Studio workspace sets it to `true`.

#### A. Popup Surface

| Flag | Type | Default | Description |
| --- | --- | --- | --- |
| `showAgentUI` | `boolean` | `true` | Shows or hides the **Agent UI** tab (`#dynamicPopup` and view switcher). Alias: `showAuditUI`. |
| `showPopupHeader` | `boolean` | `true` | Top header bar showing extension icon, name, and action buttons. |
| `showViewSwitcher` | `boolean` | `true` | Segmented tab switcher (`Dashboard` vs `Agent UI`) when a declarative ` ```ui ` block exists. |
| `showStatusCard` | `boolean` | `true` | Status card displaying provider chip, API key status, model name, and alarm interval dropdown. |
| `showKeyStatusBadge` | `boolean` | `true` | "Key Ready" / "Setup Key" status indicator. |
| `showScheduleSummary` | `boolean` | `true` | Schedule interval dropdown inside the popup status card. |
| `showRecentArtifacts` | `boolean` | `true` | "Recent artifacts" section inside the popup (latest 5). |
| `showPopupFooter` | `boolean` | `true` | Footer navigation bar (Studio, Artifacts, Side Panel, Logs, Settings). |
| `allowSettingsAccess` | `boolean` | `true` | Gear icon and Settings links that open the options page. |
| `allowSidePanel` | `boolean` | `true` | Side Panel button and links. |

#### B. Global / Cross-Surface

| Flag | Type | Default | Description |
| --- | --- | --- | --- |
| `showCosts` | `boolean` | `true` | Estimated USD cost calculations in run completion summaries and stats. |
| `showTokenUsage` | `boolean` | `true` | Input and output token counts in run summaries. |
| `showToolCallDetails` | `boolean` | `true` | Tool execution counts and duration timings. |
| `showHistory` | `boolean` | `true` | Recent action and run history rows. |
| `showVersionBadge` | `boolean` | `true` | Version badge (`vX.Y.Z`) in headers. |
| `showPolicyBadge` | `boolean` | `true` | "Policy Managed" indicator badge when `isPolicyLocked()` returns `true` (`lockProvider`, `< 3` allowed providers, `lockModel`, `allowCustomModelInput: false`, `lockSchedule`, or `lockProviderTools`). |
| `showStudio` | `boolean` | `false` | Visual Extension Studio buttons, footer links, and `studio-test-run` service worker RPC. |

#### C. Side Panel Surface

| Flag | Type | Default | Description |
| --- | --- | --- | --- |
| `showSidePanelHeader` | `boolean` | `true` | Top header bar in the side panel. |
| `showSidePanelStatusBar` | `boolean` | `true` | Status pill bar in the side panel showing provider, model, and key readiness. |
| `showActivityDrawer` | `boolean` | `true` | Collapsible activity drawer at the bottom of the side panel. |
| `showRecentRuns` | `boolean` | `true` | Recent run execution entries inside the activity drawer. |
| `autoRunOnSidePanelOpen` | `boolean` | `false` | When `true`, automatically fires a `ui-opened` run when opening the side panel; otherwise side panel runs only on explicit user clicks. |

#### D. Options Page — Settings Tab

| Flag | Type | Default | Description |
| --- | --- | --- | --- |
| `showOnboardingBanner` | `boolean` | `true` | Welcome onboarding card for first-time configuration. |
| `showProviderSelector` | `boolean` | `true` | Provider selection cards (Anthropic, Google, OpenAI). |
| `showApiKeyInput` | `boolean` | `true` | API key input field. |
| `showModelSelector` | `boolean` | `true` | Curated model dropdown. |
| `showProviderTools` | `boolean` | `true` | Provider-native tool toggles. |
| `showPermissionsManager` | `boolean` | `true` | Grouped Chrome capabilities / permissions manager. |
| `showSchedule` | `boolean` | `true` | Background schedule frequency selector. |
| `allowTestConnection` | `boolean` | `true` | "Test Key" verification button (enforced in `message-guard.ts`). |
| `allowManualRun` | `boolean` | `true` | "Run Now" / `ui-interaction` triggers across popup, side panel, and options (enforced in `message-guard.ts`). |

#### E. Options Page — Audit & History Tab

| Flag | Type | Default | Description |
| --- | --- | --- | --- |
| `showAuditLog` | `boolean` | `true` | Detailed audit log section in the options page. |
| `showAuditStats` | `boolean` | `true` | Aggregated telemetry banner (total runs, success rate, spend). |
| `showAuditFilters` | `boolean` | `true` | Search and trigger filter bar for audit entries. |
| `allowExportAudit` | `boolean` | `true` | "Export JSON" audit download button. |
| `allowClearAudit` | `boolean` | `true` | "Clear Audit Log" button (enforced in `message-guard.ts`). |

#### F. Artifacts Browser (`dist/artifacts.html`)

| Flag | Type | Default | Description |
| --- | --- | --- | --- |
| `allowArtifacts` | `boolean` | `true` | Master switch for the artifacts browser and artifact listing/viewing RPCs (enforced in `message-guard.ts`). |
| `showArtifactStats` | `boolean` | `true` | Summary metrics banner (total artifacts count, disk usage). |
| `showArtifactFilters` | `boolean` | `true` | Kind, date, and keyword search filters. |
| `allowCopyArtifact` | `boolean` | `true` | One-click copy artifact contents button. |
| `allowDownloadArtifact` | `boolean` | `true` | File download button for artifacts. |
| `allowDeleteArtifacts` | `boolean` | `true` | Delete artifact buttons (enforced in `message-guard.ts`). |

### 9. Feature Flags (`features`)

Mirrors core capability switches for policy governance (`showAgentUI`, `showAuditUI`, `showProviderSelector`, `showModelSelector`, `showProviderTools`, `showPermissionsManager`, `showSchedule`, `showAuditLog`, `allowExportAudit`, `allowClearAudit`, `allowSidePanel`, `allowArtifacts`, `allowManualRun`). Setting any key to `false` in either `ui` or `features` disables it (`ui` and `features` resolve strictly with deny-wins precedence).

---

## Manifest Architecture & Merging (`manifest.json`)

The root [`manifest.json`](../manifest.json) (and [`scripts/templates/manifest.json`](../scripts/templates/manifest.json)) defines an MV3 extension with:

- **Service Worker**: `dist/background.js` (`type: "module"`)
- **Action & Surfaces**: `dist/popup.html`, `dist/sidepanel.html`, `dist/options.html` (`open_in_tab: true`), and `sandbox.pages: ["dist/sandbox.html"]`
- **Baseline Permissions**: `storage`, `alarms`, `notifications`, `tabs`, `tabGroups`, `scripting`, `activeTab`, `idle`, `offscreen`, `sidePanel`
- **Optional Permissions (33)**: `tts`, `bookmarks`, `contextMenus`, `downloads`, `history`, `sessions`, `webNavigation`, `cookies`, `browsingData`, `system.cpu`, `system.memory`, `system.storage`, `system.display`, `topSites`, `readingList`, `pageCapture`, `management`, `power`, `search`, `clipboardWrite`, `clipboardRead`, `declarativeContent`, `webRequest`, `contentSettings`, `fontSettings`, `privacy`, `identity`, `accessibilityFeatures.read`, `accessibilityFeatures.modify`, `tabCapture`, `desktopCapture`, `userScripts`, `nativeMessaging`
- **Static-Only Permissions (`NON_OPTIONAL_PERMISSIONS`)**: `debugger`, `declarativeNetRequest`, and `proxy` cannot be placed in `optional_permissions` under Chrome MV3 and must be declared statically in `permissions` when needed.
- **Host Permissions**: `<all_urls>` plus mandatory provider endpoints (`https://api.anthropic.com/*`, `https://generativelanguage.googleapis.com/*`, `https://api.openai.com/*`)
- **Content Security Policy**: strict no-`eval` `extension_pages` CSP and isolated `sandbox` CSP (detailed in [Security Model](security-model.md))

### Example Manifest Merging Rules (`scripts/lib/manifest-merge.js`)

When running `npm run build <example>`, `npm run pack <example>`, or `npm run use <example>`:

1. **Required Runtime Permissions**: `storage`, `alarms`, `offscreen`, and `sidePanel` are always merged into `permissions`.
2. **Scoped Host Permissions**: If an example explicitly declares `host_permissions` (including `[]`), `<all_urls>` is not forced back in — only the example's hosts plus the three mandatory LLM provider API endpoints are included.
3. **Manifest Capabilities**: Top-level `commands`, `omnibox`, `declarative_net_request`, `user_scripts`, `oauth2`, `content_scripts`, `chrome_url_overrides`, and `externally_connectable` blocks declared by an example are preserved in the merged output.
4. **Deduplication & Hygiene**: `optional_permissions` never duplicates `permissions`. `UNUSED_OPTIONAL_PERMISSIONS` is now an empty `Set()` because previously tool-less optional permissions are accessible via the Universal `chrome_call` / `chrome.*` Bridge. Chrome MV3-forbidden `NON_OPTIONAL_PERMISSIONS` (`debugger`, `declarativeNetRequest`, `proxy`) are filtered out of `optional_permissions`, legacy `prompt_in_a_box` manifest blocks are removed, and `prompt.md` / `config.json` are stripped from any `web_accessible_resources`.
