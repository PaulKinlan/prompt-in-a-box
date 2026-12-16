# Limitations, edge cases and known issues

This page collects the behaviour that is easy to miss when reading the rest of the documentation: hard limits, surprising defaults, places where the code and its own comments disagree, and things that do not work yet. Everything here was checked against the source at version 0.7.27. Where the intent of the code is unclear, that is said plainly.

- [Hard limits](#hard-limits)
- [Runs and triggers](#runs-and-triggers)
- [Scheduling](#scheduling)
- [Events](#events)
- [Text heuristics](#text-heuristics)
- [Onboarding and Test Connection](#onboarding-and-test-connection)
- [Cost and token use](#cost-and-token-use)
- [Storage growth](#storage-growth)
- [Tools](#tools)
- [Declarative UI](#declarative-ui)
- [Keyboard commands and the omnibox](#keyboard-commands-and-the-omnibox)
- [Building, examples and the CLI](#building-examples-and-the-cli)
- [Configuration fields that have no effect](#configuration-fields-that-have-no-effect)
- [Example-specific behaviour in the shared runtime](#example-specific-behaviour-in-the-shared-runtime)
- [Project state](#project-state)

## Hard limits

These values are constants in the source. None of them can be changed from `config.json`.

| Limit | Value | Where |
| --- | --- | --- |
| Model steps per run | 12 | `src/background.ts` |
| Run duration before the run is aborted | 4.5 minutes (270 s) | `src/lifecycle.ts` |
| Concurrent runs | 1 | `src/background.ts` |
| Event debounce | 350 ms | `src/events/dispatcher.ts` |
| Event-triggered runs | 12 per 5 minutes, then events only queue | `src/events/dispatcher.ts` |
| Startup cooldown before events can start runs | 10 s | `src/events/dispatcher.ts` |
| Window in which the agent's own changes are ignored | 5 s | `src/events/mutation-guard.ts` |
| Event queue size | 1 MB, oldest entries dropped | `src/events/queue.ts` |
| Events included in one run's message | 50, each cut to 500 characters | `src/background.ts` |
| Tab title and URL in the tab list | 120 and 200 characters | `src/background.ts` |
| `tab_read` output | 30,000 characters by default, 200,000 maximum, 4 s timeout | `src/tools/tab-read.ts` |
| `code_mode` execution | 60 s and 100 tool calls by default, 180 s and 250 calls maximum | `src/code-mode.ts` |
| Fast-path routine bound to an event | 8 s and 30 tool calls | `src/code-mode.ts` |
| Audit log | 500 runs in the index | `src/audit.ts` |
| Artifacts | 2,000 in the index | `src/artifacts.ts` |
| Undo journal | 100 actions | `src/action-history.ts` |
| Persisted live log | 60 events | `src/logger.ts` |
| Undo toast lifetime | 10 minutes | `src/action-history.ts` |

A task that needs more than 12 model steps does not finish. The run ends at the step limit with whatever was done so far. For long jobs, have the prompt do the work inside one `code_mode` call, or save progress with `storage_set` and continue on the next run.

## Runs and triggers

- **One run at a time.** If a trigger arrives while a run is active, no second run starts. Automatic triggers receive the active run's result. Events that arrive during a run are queued for the next one.
- **A run ends at 4.5 minutes.** The keepalive aborts the model request. Tool calls already made are not rolled back.
- **The service worker can be stopped by Chrome.** A heartbeat every 20 seconds keeps it alive during a run, but nothing can guarantee it. A run that is cut off this way leaves a partial audit entry.
- **The first run after install or update is automatic only if the prompt asks for it**, by text match. See [Text heuristics](#text-heuristics).
- **Opening the side panel starts a run.** The side panel sends a `ui-opened` message each time it opens, and the service worker treats it as a manual run. With a paid key this costs tokens every time the panel is opened. A comment in `src/sidepanel.ts` shows this is deliberate, so that the agent can build the UI, but it applies to every prompt, including ones with a static UI.

## Scheduling

- **Any run pushes back the next scheduled run.** The timestamp used to decide whether a scheduled run is due is updated by every run except Test Connection, including manual and event runs. An alarm that fires within 85% of the interval after any run is skipped. A busy event-driven extension may therefore rarely run "on schedule". The variable is named for scheduled runs only, so this may not be intended.
- **Named alarms cannot fire more often than the schedule.** `alarm_set` raises a shorter delay or period to the schedule interval.
- **Named alarms are refused when the schedule is Never.**
- **Named alarms do not survive rescheduling.** Changing the schedule, installing or updating clears every alarm except the system one. A prompt that relies on its own alarms should recreate them on each run.
- **`alarm_clear` can remove the system alarm.** `alarm_set` refuses to overwrite `prompt-in-a-box-tick`, but `alarm_clear` only warns against it in its description. If the model clears it, scheduled runs stop until the extension reloads or the schedule is changed.
- **Chrome's own limits apply.** Alarms do not fire while the browser is closed, and Chrome may delay them.

## Events

- **Baseline events are always collected.** With the baseline permissions, tab, tab group, idle and window events are queued for every extension, whether or not the prompt mentions them. They are sent to the model on the next run of any kind.
- **Only 50 events reach the model, and the rest are lost.** Each run drains the whole queue but includes at most 50 events in the message. In a busy browser with a long schedule interval, most queued events are discarded unseen.
- **Any run drains the queue.** That includes manual runs, UI button runs and Test Connection. An event-driven prompt can miss events that were consumed by an unrelated run.
- **The self-mutation guard is time-based.** A change the agent made is ignored for 5 seconds. A slow page load can produce a `tabs.onUpdated` event after that window, and the agent may then react to its own action. Conversely, a user change to the same tab within 5 seconds of the agent's change is ignored.
- **The circuit breaker is silent.** After 12 event runs in 5 minutes, further events queue without starting a run. Nothing tells the user.
- **`tabs.onUpdated` is emitted only on `status: "complete"`.** Title changes and URL changes in single-page apps that do not trigger a load are not seen.
- **`idle.onStateChanged` is emitted only on becoming idle**, not on becoming active or locked.
- **Fast-path routines bypass the model.** A saved `code_mode` routine bound with `onEvents` runs directly when the event fires. It is model-written code running without review on each event. List and delete routines with `code_scripts`.

## Text heuristics

The runtime decides three things by searching the text of `prompt.md`. See [Writing prompts](writing-prompts.md) for the exact patterns.

- **Mentioning an event subscribes to it.** Writing "do not react to `tabs.onUpdated`" still names the event, and a run will start on it.
- **Mentioning a tool or permission that is not granted adds a stub.** The stub is harmless but takes tokens.
- **Setup wording triggers a bootstrap run.** A prompt with a setup or first-run section gets an automatic run on install and on every update, including each version bump while developing.

There is no explicit configuration for any of these. If a heuristic picks up something by accident, the only fix is to reword the prompt.

## Onboarding and Test Connection

**Test Connection** on the options page is not a lightweight key check. It:

1. Writes the provider, key and model being tested to storage, and restores the previous values afterwards.
2. Runs the real `prompt.md` with the real tool set.
3. Drains the event queue like any other run.

A prompt that closes tabs or removes bookmarks will do so during the test. The restore happens in the service worker when the run ends, so if Chrome stops the service worker in the middle of a test, the tested values stay in storage. To check a key safely, test with a prompt that only reports, or revoke destructive permissions first.

## Cost and token use

- **Every run sends the full tab list.** Up to 320 characters per tab, for every open tab, on every run. With hundreds of tabs this dominates the input.
- **Every run sends the whole prompt and the tool guide.** Each granted permission adds tool definitions.
- **Cost figures are estimates.** They are computed from a price table compiled into the bundle. A model that is not in the table shows a cost of zero. Prices in the table go stale.
- **The model lists are hardcoded.** The picker's curated lists are compiled in and will lag behind provider releases. Users can type any model id unless custom input is disabled.
- **Provider tools add cost on the provider's side** that the estimate does not include.
- **There is no spending cap.** The limits are 12 steps per run, one run at a time and 12 event runs per 5 minutes. Set a limit on the API key itself.

## Storage growth

- **Audit detail files are not pruned.** The audit index keeps the last 500 runs, but the per-run files in OPFS (`audit/<runId>.json`) are not deleted when an entry leaves the index. Only **Clear** on the options page removes them.
- **Artifact files behave the same way.** The index is capped at 2,000. Files of entries that fall off the index stay in OPFS.
- **Screenshots are never pruned.** Each `tab_screenshot` adds a file under `screenshots/`.
- **`chrome.storage.local` has a quota** (10 MB unless `unlimitedStorage` is requested, which the baseline does not). Agent state, the audit index, the artifact index, Studio projects and saved routines all share it. A `storage_set` that exceeds the quota fails.
- **Nothing is encrypted or synced.** See [Security and privacy](security-and-privacy.md#what-is-stored-locally).

## Tools

- **Page tools work only on `http` and `https` pages** the extension has host access to. Browser pages, other extensions' pages, local files (unless file access is enabled) and some protected sites cannot be read or automated.
- **`tab_read` on a discarded tab returns metadata only.** It does not wake the tab.
- **`tab_read` times out after 4 seconds.** Heavy pages may return nothing.
- **`tab_screenshot` captures only the active tab of a window**, and only the visible area.
- **Element references from `find_elements` go stale** when the page changes. Call it again after navigation.
- **Undo is best effort.** Closed tabs are reopened by URL, so form contents, scroll position and session-only state are lost. `browsing_data_remove`, downloads, page clicks and typing, cookies and notifications are not undoable. The journal holds 100 actions.
- **`browsing_data_remove` defaults to everything.** `sinceMs` defaults to 0.
- **Provider tools cannot be called from `code_mode`.** Only the extension's own tools are exposed to the sandbox.
- **The `code_mode` tool description shows `ui_update({ schema })`**, but the tool takes the specification fields at the top level. A model following the description literally gets a validation error and usually corrects itself.
- **Optional permissions with no tools.** `fontSettings`, `proxy`, `declarativeNetRequest`, `contentSettings`, `privacy`, `webRequest`, `userScripts` and `nativeMessaging` are listed in the baseline manifest and shown in the permission manager, but granting them unlocks nothing.
- **MCP is not available.** The MCP client that agent-do can use is replaced with a stub at build time.

## Declarative UI

- **Three component types are accepted but not drawn.** The `ui_update` schema allows `table`, `key-value` and `progress`. The renderer has no case for them.
- **The UI is cached in storage.** A changed ```` ```ui ```` block in `prompt.md` shows up only after the extension is reloaded.
- **`ui_update` replaces the whole specification.** There is no partial update.
- **The side panel's artifacts link is probably broken.** `src/sidepanel.ts` opens `artifacts.html` without the `dist/` prefix that the other pages use (lines 166 and 384). This was read from the source, not tested in a browser.
- **UI flags only hide controls.** See [Security and privacy](security-and-privacy.md#ui-flags-are-not-access-control).
- **`chrome-api` buttons are not restricted.** See [Security and privacy](security-and-privacy.md#the-chrome-api-button-action).

## Keyboard commands and the omnibox

The runtime listens for `commands.onCommand` and `omnibox.onInputEntered`, and both wake the agent immediately. Chrome only delivers them if the manifest declares a `commands` or `omnibox` block, and:

- the baseline manifest has neither,
- `npm run build <example>` drops both blocks from an example's manifest during the merge,
- the Studio packager does not write them.

To use either feature, add the block to the built `manifest.json` by hand (and again after each rebuild), or add it to `scripts/templates/manifest.json`. As shipped, the `clipboard-phrase-via-command` and `omnibox-ask` examples do not work until this is done.

```json
{
  "commands": {
    "run-agent": {
      "suggested_key": { "default": "Ctrl+Shift+Y" },
      "description": "Run the agent"
    }
  },
  "omnibox": { "keyword": "ask" }
}
```

## Building, examples and the CLI

- **An example's `permissions` list replaces the baseline.** An example whose manifest lists only `["storage"]` (for instance `bookmark-history-explorer`) builds into an extension without `alarms`, `offscreen`, `sidePanel` or `tabs`. Scheduling, `code_mode`, clipboard and the side panel will not work. List everything the extension needs.
- **`<all_urls>` cannot be removed through an example manifest.** Host permissions are merged with the template.
- **The build rewrites the example's `manifest.json`** with the merged result, and may bump its version.
- **Every build can change tracked files.** Version numbers and `pack_hash` are updated in `package.json`, `manifest.json`, `config.json` and the templates when content changes.
- **`npm run use` overwrites the root files without a backup**, and copies an example's manifest without merging. With a partial manifest the root extension stops loading. `npm run use default` restores the tab-hygiene template, not the Studio hub prompt. See [Building and packaging](building-and-packaging.md#npm-run-use).
- **`npm run pack` does not minify.** The zips are several megabytes.
- **`npm run create` output is model-written** and should be reviewed, especially its permissions.
- **Example agent settings do not reach the Studio catalogue.** The catalogue generator expects `agentSettings` to be an array, while `config.json` uses an object with a `fields` array. Starting a Studio project from an example therefore loses its settings.
- **Older example READMEs describe output as `OPFS://…` paths.** Those files have no viewer in the extension. See [examples/README.md](../examples/README.md#where-output-goes).
- **Some examples have no README** (for instance `examples/tab-organizer`).

## Configuration fields that have no effect

| Field | What happens |
| --- | --- |
| `config.prompt` | Ignored. `prompt.md` is always loaded by name. |
| `agentSettings.storageKey` | Ignored at runtime. Values are stored under `agentSettingsValues`. |
| `themeConfig` in `config.json` | Written by the Studio packager, not read by the popup or side panel. |
| `ui.allowManualRun`, `ui.allowArtifacts` and similar | Hide controls only. The service worker and tools do not check them. |

See [Configuration](configuration.md#fields-that-exist-but-are-not-read).

## Example-specific behaviour in the shared runtime

The runtime began as a tab-sorting extension, and some of that example's behaviour is still in the shared code. It affects every extension built from it.

- **Progress text.** Runs report titles such as "Sorting N open tabs" and "Refining tab groups". Every `trigger-run` button shows "Sorting tabs..." while its run is active, whatever the prompt does.
- **Sort snapshot.** `restoreSortSnapshot` reads and writes the agent state key `state:sorting_hat_state`, and a snapshot is reused for 45 seconds. A prompt that uses the state key `sorting_hat_state` for its own purposes will collide with it.
- **Context summary.** The run summary looks for agent settings named `sortMode` and `usePageContent`.

A prompt author cannot turn these off. They need changes in `src/background.ts` and `src/ui-renderer.ts`.

## Project state

- **No automated tests.** `npm run typecheck` is the only check.
- **No pinned Node version.** There is no `engines` field. The project is developed on Node 22.
- **Chrome only.** The build targets Chrome 120. Other Chromium browsers may work where they support the side panel, offscreen documents and OPFS. Firefox and Safari are not supported.
- **Direct browser access to provider APIs.** Each provider must allow calls from an extension origin. Anthropic requires an explicit opt-in header, which the runtime sends. A provider can change this policy at any time.
