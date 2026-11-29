# Examples

Each folder under `examples/` is a complete prompt-driven Chrome extension built on the same Prompt in a Box runtime. Every example has a `prompt.md`, a `README.md`, icons, and optionally a partial or custom `manifest.json` and `config.json`.

## How to build and run an example

### Option A: Build a standalone unpacked extension (recommended)

```sh
npm run build <example-name>
```

For example:

```sh
npm run build bookmark-history-explorer
```

This merges the example's `manifest.json` (if present) onto the baseline MV3 template without modifying the example's source files, bundles the runtime, and writes a ready-to-load unpacked extension to:

```text
dist/examples/<example-name>/
```

Load `dist/examples/<example-name>/` directly in `chrome://extensions` (**Developer mode → Load unpacked**).

### Option B: Build and package a distributable ZIP

```sh
npm run pack <example-name>
```

Produces `examples/<example-name>/<example-name>-<version>.zip` and `examples/<example-name>/<example-name>.zip`.

### Option C: Activate an example in the repository root

```sh
npm run use <example-name>
npm run build
```

`npm run use` backs up the existing root `prompt.md`, `manifest.json`, and `config.json` to `.pib-backup/` and merges the example manifest onto the baseline MV3 template at the repo root. Restore the default Studio Hub workspace at any time with:

```sh
npm run use default
npm run build
```

## Manifest merging rules

When building or activating an example with a custom `manifest.json`:

- **Runtime permissions**: `storage`, `alarms`, `offscreen`, and `sidePanel` are always included alongside any permissions the example declares.
- **Host permissions**: If an example explicitly declares `host_permissions` (including `[]`), `<all_urls>` is not forced back in — only the example's hosts plus the mandatory LLM provider API endpoints are included.
- **Manifest features**: Top-level `commands` and `omnibox` blocks declared in an example manifest are preserved in the merged output (for example `clipboard-phrase-via-command` and `omnibox-ask`).
- **Security**: `prompt.md` and `config.json` are never exposed in `web_accessible_resources`.

## What each example demonstrates

- **Schedule-driven** — runs on a periodic Chrome alarm (housekeeping, summaries, digests).
- **Event-driven** — wakes on specific Chrome events (`contextMenus.onClicked`, `commands.onCommand`, `omnibox.onInputEntered`, `tabs.onUpdated`, `downloads.onCreated`, etc.).
- **Mixed** — combines periodic checks with reactive event handling and optional declarative popup/side panel UIs.

## Artifacts vs internal state

- **Artifacts** (`artifact_create`) — user-facing outputs (summaries, digests, quotes, screenshots, reports) visible in the popup and the artifacts browser.
- **Internal state** (`storage_set` / `opfs_write`) — cursors, deduplication keys, snapshots, and counters.

## Creating a new example

Scaffold a new example under `examples/<slug>/` with:

```sh
npm run create "Describe what your extension should do"
```

## Not shipped in the root zip

The `examples/` directory is excluded from root `npm run pack` builds. The root zip ships only with the active root `prompt.md`, `config.json`, `manifest.json`, icons, and `dist/`.
