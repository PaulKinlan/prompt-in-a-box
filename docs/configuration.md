# Configuration

An extension built with Prompt in a Box is configured in three places:

| Where | Who sets it | What it controls |
| --- | --- | --- |
| `manifest.json` | The extension author | What Chrome allows: permissions, host access, CSP. |
| `config.json` | The extension author | Product defaults, policy locks, UI visibility and user-facing agent settings. |
| Options page, popup, side panel | The end user | Provider, API key, model, schedule, provider tools, optional permissions, agent setting values. |

- [How settings are resolved](#how-settings-are-resolved)
- [config.json reference](#configjson-reference)
- [Locking down an extension](#locking-down-an-extension)
- [manifest.json](#manifestjson)
- [Fields that exist but are not read](#fields-that-exist-but-are-not-read)

## How settings are resolved

`getConfig()` in `src/config.ts` computes the effective configuration on every use:

1. **A lock in `config.json` wins.** If `lockProvider`, `lockModel`, `lockSchedule` or `lockProviderTools` is true, the configured default is used and the user's stored choice is ignored.
2. **Otherwise the user's stored value** in `chrome.storage.local`.
3. **Otherwise the default in `config.json`.**
4. **Otherwise a legacy `prompt_in_a_box` block in `manifest.json`** (`default_provider`, `default_model`, `alarm_minutes`). The build strips this block from examples, so treat it as deprecated.
5. **Otherwise hardcoded fallbacks:** Google, `gemini-3.8-flash`, 30 minutes.

Additional rules:

- If the chosen provider is not in `providers.allowed`, the first allowed provider is used.
- If `models.allowCustomModelInput` is false and the stored model is not in the allowed list for the provider, the first allowed model is used.
- `config.json` is merged over built-in defaults section by section, so you only need to include the keys you change.
- `config.json` is cached in memory per page and per service worker lifetime. Reload the extension after editing it.
- When a Studio live override is active, its config is merged over `config.json`.

## config.json reference

A minimal file:

```json
{
  "providers": { "default": "anthropic" },
  "models": { "default": "claude-sonnet-5-5" },
  "schedule": { "defaultAlarmMinutes": 60 }
}
```

### Top level

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `version` | string | manifest version | Written by the build. Do not edit by hand. |
| `pack_hash` | string | `""` | SHA-256 of the extension contents, written by the build and used to decide whether to bump the version. |
| `prompt` | string | `"prompt.md"` | Present for completeness. The runtime always loads `prompt.md`. See [below](#fields-that-exist-but-are-not-read). |
| `showAgentUI` | boolean | `true` | Shorthand for `ui.showAgentUI`. `showAuditUI` is accepted as an alias. |

### `providers`

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `allowed` | string[] | `["anthropic", "google", "openai"]` | Providers the user may choose. |
| `default` | string | `"google"` | Provider selected on install. |
| `lockProvider` | boolean | `false` | Force `default` and disable switching. |

### `models`

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `default` | string | `"gemini-3.8-flash"` | Model used until the user picks another. Make sure it belongs to the default provider. |
| `lockModel` | boolean | `false` | Force `default` and disable the picker. |
| `allowCustomModelInput` | boolean | `true` | When false, the user can only pick from `allowed`. |
| `allowed` | object | curated lists in `src/config.ts` | Map of provider to model ids shown in the picker. Each provider you specify replaces that provider's built-in list. |

The built-in model lists and the price table used for cost estimates are compiled into the bundle (`src/config.ts`, `src/background.ts`). They go stale as providers release models. Users can type any model id unless you disable custom input, and an unknown model simply shows an estimated cost of zero.

### `schedule`

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `defaultAlarmMinutes` | number | `30` | Minutes between scheduled runs. `0` means never: only manual and event runs happen, and `alarm_set` is refused. |
| `lockSchedule` | boolean | `false` | Force the default and disable the schedule controls. |

The popup offers Never, 5, 15, 30, 60 and 240 minutes.

### `providerTools`

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `disabledByDefault` | string[] | `[]` | Provider tool names turned off initially: `web_search`, `web_fetch`, `google_search`, `url_context`, `code_execution`. |
| `lockProviderTools` | boolean | `false` | Force that list and disable the toggles. |

### `permissions`

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `allowed` | string[] | unset | If set, only tools and events for these permissions are used, even when Chrome has granted more. Permission-free tools are unaffected. |
| `blocked` | string[] | `[]` | Tools and events for these permissions are never used. |

This is a runtime filter applied by `src/tools/index.ts` and `src/events/dispatcher.ts`. It does not change what Chrome grants, and it does not hide entries in the options page permission manager.

### `agentSettings`

Declares user-facing preferences that are injected into every run. See [Writing prompts](writing-prompts.md#user-settings).

| Key | Type | Description |
| --- | --- | --- |
| `title` | string | Heading above the settings card. |
| `fields` | array | Each field: `id`, `label`, optional `hint` and `description`, `type` (`"boolean"` or `"select"`), `default`, and `options` (`[{ "label", "value" }]`) for selects. |
| `storageKey` | string | Not read by the runtime. Values are always stored under `agentSettingsValues`. |

### `ui`

Visibility flags. All default to `true` except `showStudio`.

**Cross-surface**

| Flag | Controls |
| --- | --- |
| `showCosts` | Estimated cost in run summaries and stats. |
| `showTokenUsage` | Token counts. |
| `showToolCallDetails` | Tool call counts and timings. |
| `showHistory` | Recent action and run history rows. |
| `showVersionBadge` | The version badge. |
| `showPolicyBadge` | The "Policy Managed" badge shown when something is locked. |
| `showStudio` | Studio buttons and links. Default `false`. Only meaningful when the Studio is bundled. |

**Popup**

| Flag | Controls |
| --- | --- |
| `showAgentUI` | The Agent UI tab and the Dashboard / Agent UI switcher. |
| `showPopupHeader` | The header bar. |
| `showViewSwitcher` | The Dashboard / Agent UI switcher. |
| `showStatusCard` | The provider, key, model and schedule card. |
| `showKeyStatusBadge` | The key status indicator. |
| `showScheduleSummary` | The schedule dropdown. |
| `showRecentArtifacts` | The recent artifacts list. |
| `showPopupFooter` | The footer navigation. |
| `allowSettingsAccess` | Links to the options page. |
| `allowSidePanel` | The side panel button. |

**Side panel**

| Flag | Controls |
| --- | --- |
| `showSidePanelHeader` | The header. |
| `showSidePanelStatusBar` | The provider, model and key status bar. |
| `showActivityDrawer` | The activity drawer. |
| `showRecentRuns` | Recent runs in the drawer. |

**Options page**

| Flag | Controls |
| --- | --- |
| `showOnboardingBanner` | The first-run welcome card. |
| `showProviderSelector` | Provider cards. |
| `showApiKeyInput` | The API key field. |
| `showModelSelector` | The model picker. |
| `showProviderTools` | Provider tool toggles. |
| `showPermissionsManager` | The optional permission manager. |
| `showSchedule` | The schedule selector. |
| `allowTestConnection` | The Test Connection button. |
| `allowManualRun` | Run buttons in the popup, side panel and options page. |
| `showAuditLog`, `showAuditStats`, `showAuditFilters` | The audit log, its stats banner and its filters. |
| `allowExportAudit`, `allowClearAudit` | Export and clear buttons. |

**Artifacts browser**

| Flag | Controls |
| --- | --- |
| `allowArtifacts` | The artifacts browser and its entry points. |
| `showArtifactStats`, `showArtifactFilters` | Stats banner and filters. |
| `allowCopyArtifact`, `allowDownloadArtifact`, `allowDeleteArtifacts` | Per-artifact actions. |

These flags hide interface elements. They are not a security boundary: for example `allowManualRun: false` hides the run buttons, but the service worker still accepts a `run-now` message, and the agent can still call `artifact_create` when `allowArtifacts` is false.

### `features`

A second place to set a subset of the same flags: `showAgentUI`, `showProviderSelector`, `showModelSelector`, `showProviderTools`, `showPermissionsManager`, `showSchedule`, `showAuditLog`, `allowExportAudit`, `allowClearAudit`, `allowSidePanel`, `allowArtifacts`, `allowManualRun`.

For these keys, `false` in either `ui` or `features` wins. Prefer `ui` and leave `features` out.

## Locking down an extension

To ship an extension that uses one provider and model, on a fixed schedule, with a minimal interface:

```json
{
  "providers": { "allowed": ["anthropic"], "default": "anthropic", "lockProvider": true },
  "models": { "default": "claude-haiku-5-5", "lockModel": true, "allowCustomModelInput": false },
  "schedule": { "defaultAlarmMinutes": 60, "lockSchedule": true },
  "providerTools": { "disabledByDefault": ["code_execution", "web_fetch"], "lockProviderTools": true },
  "permissions": { "blocked": ["cookies", "browsingData"] },
  "ui": { "showPermissionsManager": false, "showStudio": false, "allowClearAudit": false }
}
```

Locks are enforced when the configuration is resolved, so a value written directly to storage does not bypass them. The user still supplies their own API key: there is no mechanism for shipping a key.

## manifest.json

The baseline is `scripts/templates/manifest.json`. The parts that matter:

| Field | Baseline | Why |
| --- | --- | --- |
| `permissions` | `storage`, `alarms`, `notifications`, `tabs`, `tabGroups`, `scripting`, `activeTab`, `idle`, `offscreen`, `sidePanel` | Granted at install. `storage`, `alarms`, `offscreen` and `sidePanel` are needed by the runtime itself. |
| `optional_permissions` | A long list | Each can be granted later from the options page, which unlocks the matching tools and events without a reinstall. |
| `host_permissions` | `<all_urls>` plus the three provider API origins | `<all_urls>` lets page tools read any site. The provider origins are needed for model calls. |
| `content_security_policy.extension_pages` | `script-src 'self'`, and `connect-src` limited to the three provider origins | No `eval`, and extension pages and the service worker cannot fetch other origins. |
| `sandbox.pages` and `content_security_policy.sandbox` | `dist/sandbox.html`, with `'unsafe-eval'` allowed and `connect-src 'none'` | Lets `code_mode` evaluate model-written code with no network. |
| `web_accessible_resources` | `prompt.md`, `config.json` and icons, matched against `<all_urls>` | So the runtime can fetch them. See the note in [Security](security-and-privacy.md#web-accessible-resources). |
| `side_panel`, `options_ui`, `action` | Point at pages in `dist/` | |

To add a provider endpoint or any other network destination you must change both `host_permissions` and `connect-src`. To use keyboard commands or the omnibox you must add a `commands` or `omnibox` block by hand, and the example build will not carry it across; see [Limitations](limitations.md#keyboard-commands-and-the-omnibox).

Tightening `host_permissions` is the single most effective way to reduce what a prompt can read. The example build always merges `<all_urls>` back in from the template, so narrowing currently means editing the template or the built manifest.

## Fields that exist but are not read

These appear in `config.json` files and in types, but no runtime code uses them. They are listed here so nobody relies on them.

| Field | Status |
| --- | --- |
| `prompt` | The service worker, event dispatcher and UI all fetch `prompt.md` by name. Changing this value has no effect. |
| `agentSettings.storageKey` | Only the Studio reads it. Runtime values live under `agentSettingsValues`. |
| `themeConfig` (written by the Studio packager) | Not read from `config.json` by the popup or side panel. Theme settings come from the UI specification itself. |
