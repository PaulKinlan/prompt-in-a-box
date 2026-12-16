# Tools and events reference

Every tool the agent can call, grouped by the Chrome permission that unlocks it, followed by the Chrome events the runtime listens for. The source of truth is `src/tools/index.ts` for tools and `src/events/registry.ts` for events. Each tool's exact input schema is in its file under `src/tools/`.

- [How availability works](#how-availability-works)
- [Tools that are always available](#tools-that-are-always-available)
- [Tools by permission](#tools-by-permission)
- [Provider tools](#provider-tools)
- [Chrome events](#chrome-events)
- [Baseline permissions](#baseline-permissions)

## How availability works

A tool is given to the model when its permission is granted in Chrome, is not blocked by `config.json`, and the API exists in the browser. If a tool is unavailable but the prompt mentions it or its permission, the model gets a stub that returns an error explaining what is missing. A tool that throws returns `{ ok: false, error }` instead of ending the run.

Tools marked **↶** record an entry in the undo journal.

## Tools that are always available

| Tool | What it does |
| --- | --- |
| `code_mode` | Run an async JavaScript routine in the sandbox that calls other tools. Can save the routine (`saveAs`) and bind it to events (`onEvents`). |
| `code_scripts` | List, inspect or delete saved `code_mode` routines. |
| `storage_get` | Read a JSON value saved by `storage_set`. Key defaults to `default`. Returns `null` when missing. |
| `storage_set` ↶ | Save a JSON value under `state:<key>`. |
| `opfs_read`, `opfs_write`, `opfs_list` | Read, write and list text files in the extension's private file system. |
| `artifact_create` | Save a user-facing output (`markdown`, `html`, `json`, `text`, `image-png`, `image-jpeg`). |
| `ui_update` | Replace the popup and side panel UI with a new specification. |
| `action_history` | List recent reversible actions. |
| `action_undo` | Revert one action by id, or every action from the most recent run. |
| `window_list` | List windows with type, focus, incognito flag, bounds and tab count. |
| `window_create` ↶ | Open a window, optionally with URLs, type, bounds, state or incognito. |
| `window_close` ↶ | Close a window and all its tabs. |
| `window_focus` | Bring a window to the front. |
| `window_resize` ↶ | Move, resize or change the state of a window. |

Note that the `window_*` tools need no permission, so every extension built with this runtime can open and close windows.

## Tools by permission

### `tabs`

| Tool | What it does |
| --- | --- |
| `tab_list` | List open tabs with domain, protocol, `canScript`, discarded and group metadata. Filters: `query`, `windowId`, `currentWindow`, `ungroupedOnly`, `includePinned`. |
| `tab_open` ↶ | Open a URL in a new tab (inactive by default). |
| `tab_close` ↶ | Close tabs. Skips pinned tabs unless `allowPinned` is true. `expectedHost` skips a tab that has navigated elsewhere. Returns a per-tab outcome. |
| `tab_focus` | Activate a tab and raise its window. |
| `tab_navigate` ↶ | Navigate an existing tab to a URL. |
| `tab_duplicate` ↶ | Duplicate a tab. |
| `tab_move` ↶ | Move tabs within or between windows. |
| `tab_mute` ↶ | Mute or unmute a tab. |
| `tab_pin` ↶ | Pin or unpin a tab. |
| `action_toast` | Record an undo banner and set the toolbar tooltip and badge without interrupting the user. |

### `tabGroups`

| Tool | What it does |
| --- | --- |
| `tab_group` ↶ | Group tabs. Supports a batch of groups in one call, reuses an existing group with the same title in the same window, ignores pinned tabs and preserves collapsed state. |
| `tab_group_list` | List tab groups. |
| `tab_ungroup` ↶ | Remove tabs from their groups. |

### `scripting`

These tools inject a script into the page. They only work on `http://` and `https://` pages for which the extension holds host permission. Browser-internal pages (`chrome://`, extension pages) are refused, and Chrome itself blocks injection on a few sites such as the Chrome Web Store.

| Tool | What it does |
| --- | --- |
| `tab_read` | Extract title, description, headings and readable markdown or text from a tab (the active tab if `tabId` is omitted). Default cap 30,000 characters, maximum 200,000. Times out after 4 seconds. Discarded tabs return metadata only. |
| `capture_page` | A reader-mode markdown snapshot with metadata front matter and top links. Default cap 50,000 characters. |
| `find_elements` | Snapshot interactive elements with reference numbers. |
| `click_element` | Click an element by reference number or CSS selector. |
| `type_text` | Type into an input or textarea. |
| `select_option` | Choose an option in a dropdown. |
| `scroll_page` | Scroll the page or an element into view. |
| `wait_for` | Wait for a selector or text to appear. |
| `extract_tables` | Extract tabular data from the page. |
| `tab_screenshot` | Capture the visible area of the active tab in a window to `screenshots/<timestamp>.png` (or `.jpg` when `quality` is set) in OPFS. |

### Other permissions

| Permission | Tools | Notes |
| --- | --- | --- |
| `notifications` | `notification_show` | Title up to 80 characters, body up to 400. Pass `artifactId` to open that artifact on click. |
| `idle` | `idle_query` | Returns `active`, `idle` or `locked`. |
| `alarms` | `alarm_set`, `alarm_list`, `alarm_clear` | See the scheduling rules in [Writing prompts](writing-prompts.md#running-on-a-schedule). The system alarm `prompt-in-a-box-tick` cannot be overwritten by `alarm_set`. |
| `bookmarks` | `bookmark_search`, `bookmark_list`, `bookmark_add` ↶, `bookmark_remove` ↶ | Search returns up to 50 results. `bookmark_remove` with `recursive: true` deletes a folder and its contents. |
| `history` | `history_search` | Up to 100 results, optional date bounds. |
| `downloads` | `download_file`, `download_list` | `download_file` starts a real download of any URL. |
| `contextMenus` | `context_menu_create`, `context_menu_update`, `context_menu_remove`, `context_menu_list` | Clicks wake the agent. The list comes from the agent's own registry in OPFS. |
| `readingList` | `reading_list_add` ↶, `reading_list_query` | |
| `clipboardWrite` | `clipboard_write` | Up to 100,000 characters, written through the offscreen document. |
| `sessions` | `sessions_recent`, `sessions_restore` | Recently closed tabs and windows. |
| `topSites` | `top_sites` | |
| `cookies` | `cookies_get`, `cookies_set`, `cookies_remove` | Sensitive. Gives the model access to session cookies for any host the extension can reach. |
| `browsingData` | `browsing_data_remove` | Destructive and not undoable. `sinceMs` defaults to 0, which means everything. |
| `pageCapture` | `page_capture_mhtml` | |
| `search` | `browser_search` | Uses the default search engine. |
| `tts` | `tts_speak`, `tts_stop` | |
| `power` | `power_keep_awake` | |
| `management` | `extensions_list` | Lists installed extensions and their permissions. |
| `webNavigation` | `web_navigation_frames` | |
| `system.cpu`, `system.memory`, `system.storage`, `system.display` | `system_cpu_info`, `system_memory_info`, `system_storage_info`, `system_display_info` | |

The baseline manifest also lists `fontSettings`, `proxy`, `declarativeNetRequest`, `contentSettings`, `privacy`, `webRequest`, `userScripts` and `nativeMessaging` as optional permissions. No tools are implemented for them.

## Provider tools

These run on the model provider's servers and are billed as part of the request.

| Provider | Tools |
| --- | --- |
| Anthropic | `web_search`, `web_fetch`, `code_execution` |
| Google | `google_search`, `url_context`, `code_execution` |
| OpenAI | `web_search` |

They are on by default. Users can turn them off by name on the options page, and `config.json` can set `providerTools.disabledByDefault` and lock the choice. The list is shared across providers, so disabling `code_execution` disables it for both Anthropic and Google.

Provider tools cannot be called from inside `code_mode`.

## Chrome events

Events appear to the agent as lines in the user message:

```
- 2026-11-18T14:03:11.000Z [tabs.onUpdated] {"tabId":101,"url":"https://…","status":"complete"}
```

### Immediate sources

These always start a run.

| Event | Permission | Payload |
| --- | --- | --- |
| `contextMenus.onClicked` | `contextMenus` | `info` (Chrome's click data, including `menuItemId` and `selectionText`) and `tab` (`id`, `url`, `title`). |
| `notifications.onClicked` | `notifications` | `notificationId` |
| `notifications.onButtonClicked` | `notifications` | `notificationId`, `buttonIndex` |
| `commands.onCommand` | none, but needs a `commands` block in the manifest | `command` |
| `omnibox.onInputEntered` | none, but needs an `omnibox` block in the manifest | `text`, `disposition` |

The baseline manifest has no `commands` or `omnibox` block, and neither the example build nor the Studio packager adds one. See [Limitations](limitations.md#keyboard-commands-and-the-omnibox).

### Queued sources

These are queued for the next run. Those marked **wakeable** start a run immediately if the prompt names them.

| Event | Permission | Wakeable | Payload |
| --- | --- | --- | --- |
| `tabs.onCreated` | `tabs` | yes | `tabId`, `url`, `title`, `windowId` |
| `tabs.onUpdated` | `tabs` | yes | `tabId`, `url`, `title`, `pinned`, `windowId`, `status`. Only emitted at `status: "complete"`. |
| `tabs.onRemoved` | `tabs` | yes | `tabId`, `windowId`, `isWindowClosing` |
| `tabs.onActivated` | `tabs` | no | `tabId`, `windowId` |
| `tabGroups.onCreated` | `tabGroups` | yes | `groupId`, `title`, `color`, `windowId` |
| `tabGroups.onUpdated` | `tabGroups` | yes | `groupId`, `title`, `color`, `collapsed` |
| `tabGroups.onRemoved` | `tabGroups` | yes | `groupId` |
| `bookmarks.onCreated` | `bookmarks` | yes | `id`, `title`, `url`, `parentId` |
| `bookmarks.onChanged` | `bookmarks` | yes | `id`, `title`, `url` |
| `bookmarks.onRemoved` | `bookmarks` | yes | `id`, `parentId`, `index` |
| `history.onVisited` | `history` | yes | `url`, `title`, `lastVisitTime` |
| `history.onVisitRemoved` | `history` | no | `allHistory`, `urls` |
| `downloads.onCreated` | `downloads` | yes | `downloadId`, `url`, `filename`, `mime` |
| `downloads.onChanged` | `downloads` | yes | `downloadId` and Chrome's delta fields |
| `downloads.onErased` | `downloads` | no | `downloadId` |
| `webNavigation.onCompleted` | `webNavigation` | yes | `tabId`, `url`. Top frame only. |
| `idle.onStateChanged` | `idle` | yes | `state: "idle"`, `isIdleWake: true`. Only emitted on becoming idle, with a 60 second detection interval. |
| `readingList.onEntryAdded`, `onEntryUpdated`, `onEntryRemoved` | `readingList` | yes | `url`, `title`, `hasBeenRead` |
| `windows.onCreated` | none | no | `windowId`, `type`, `incognito` |
| `windows.onRemoved` | none | no | `windowId` |
| `windows.onFocusChanged` | none | no | `windowId` |

With the baseline permissions (`tabs`, `tabGroups`, `idle`, `notifications`), tab, tab group, idle and window events are queued for **every** extension, whether or not the prompt uses them. They are then included in the next run's message.

## Baseline permissions

From `scripts/templates/manifest.json`:

- **Required:** `storage`, `alarms`, `notifications`, `tabs`, `tabGroups`, `scripting`, `activeTab`, `idle`, `offscreen`, `sidePanel`.
- **Host:** `<all_urls>` and the three provider API origins.
- **Optional** (the user grants them on the options page): `bookmarks`, `contextMenus`, `downloads`, `history`, `sessions`, `webNavigation`, `cookies`, `browsingData`, `topSites`, `readingList`, `pageCapture`, `management`, `power`, `search`, `tts`, `clipboardWrite`, the `system.*` family, and the unimplemented ones listed above.

`storage`, `alarms`, `offscreen` and `sidePanel` are used by the runtime itself. Keep them in any manifest you write.
