# Examples Catalogue & Project Notes

[`examples/`](../examples/README.md) contains **31 standalone demo prompts**, each in its own folder with a `prompt.md`, a per-example `README.md`, icons, and optional `manifest.json` / `config.json` overrides.

## Running Any Example

- **Build standalone unpacked extension** (writes to `dist/examples/<slug>/`, leaving source files untouched):
  ```sh
  npm run build <example-slug>
  ```
- **Package standalone ZIP** (writes `examples/<slug>/<slug>-<version>.zip` and `<slug>.zip`):
  ```sh
  npm run pack <example-slug>
  ```
- **Activate in root workspace** (backs up root files to `.pib-backup/`):
  ```sh
  npm run use <example-slug> && npm run build
  ```
  Restore the default Studio Hub at any time with `npm run use default && npm run build`.

See [`examples/README.md`](../examples/README.md) for manifest merging rules and creation tips.

---

## All 31 Examples

### Tabs & Window Hygiene

| Slug | Summary | Permissions (Required / Optional) | Notes |
| --- | --- | --- | --- |
| `auto-group-by-domain` | Group open tabs into color-coded, collapsed tab groups by registered domain. | `storage`, `alarms`, `tabs` | Schedule-driven (30m) |
| `auto-pin-favorites` | Automatically pin tabs whose URL is opened 5+ times in a week when they reappear. | `storage`, `alarms`, `tabs` | Schedule-driven (30m) |
| `dedupe-tabs` | Close duplicate tabs with identical URLs, keeping the oldest or active tab. | `storage`, `alarms`, `tabs`, `notifications` | Schedule-driven (30m) |
| `dynamic-tab-manager` | Interactive dynamic tab manager extension with custom UI configuration. | `storage`, `alarms`, `notifications`, `tabs`, `tabGroups`, `scripting`, `activeTab`, `idle`, `offscreen`, `sidePanel` + 20 optional | Custom `uiConfig`, `manifest.json`, `config.json` |
| `focus-mode` | Distraction-free focus mode tab manager with declarative controls. | `storage`, `alarms`, `notifications`, `tabs`, `offscreen`, `sidePanel` + 24 optional | Custom `uiConfig`, `config.json` |
| `idle-close-tabs` | Snapshot session and close non-pinned tabs after 30+ minutes idle; restore on return. | `storage`, `alarms`, `tabs`, `idle`, `notifications` | Idle-aware |
| `sorting-hat-browser` | Dynamically sort open tabs into topic tab groups with user preferences and undo. | `storage`, `alarms`, `notifications`, `tabs`, `tabGroups`, `scripting`, `activeTab`, `idle`, `offscreen`, `sidePanel`, `history` + 19 optional | Custom `agentSettings`, `uiConfig`, 15m alarm |
| `stale-tab-closer` | Close tabs untouched for 24+ hours while protecting pinned, audible, and active tabs. | `storage`, `alarms`, `tabs` | Schedule-driven (30m) |
| `tab-hygiene` | Detect excessive open tabs, notify the user politely, and offer to group or close stale tabs. | `storage`, `alarms`, `tabs`, `notifications` | Classic starter demo |
| `tab-organizer` | Autonomous background tab organizer that groups related tabs and clears clutter. | `storage`, `alarms` | Custom `manifest.json` / `README.md` |

### Bookmarks, History & Reading List

| Slug | Summary | Permissions (Required / Optional) | Notes |
| --- | --- | --- | --- |
| `auto-reading-list` | Automatically save closed unfinished article tabs to Chrome's Reading List. | `storage`, `alarms`, `tabs`, `readingList` | Event + schedule |
| `bookmark-auto-categorize` | Sort uncategorized root/bar bookmarks into topic folders. | `storage`, `alarms`, `bookmarks`, `notifications` | Schedule-driven (30m) |
| `bookmark-dedupe` | Detect duplicate normalized bookmark URLs and generate a review report without deleting. | `storage`, `alarms`, `bookmarks`, `notifications` | Produces artifact/report |
| `bookmark-history-explorer` | Unified search interface across saved bookmarks and browsing history. | `storage` / optional: `bookmarks`, `history` | Opt-in optional permissions |
| `dead-bookmark-cleaner` | Periodically inspect batches of bookmarks to verify resolution and flag dead links. | `storage`, `alarms`, `bookmarks`, `tabs`, `scripting`, `notifications` | Read/flag only |

### Context Menus, Commands, Omnibox & Page Reading

| Slug | Summary | Permissions (Required / Optional) | Notes |
| --- | --- | --- | --- |
| `clipboard-phrase-via-command` | Keyboard-shortcut-driven phrase library that copies canned phrases to the clipboard. | `storage`, `alarms`, `offscreen`, `sidePanel`, `notifications`, `clipboardWrite` | Declares manifest `commands` |
| `context-menu-save-quote` | Right-click selected text to save quotes with source attribution to OPFS. | `storage`, `alarms`, `contextMenus`, `notifications` | Immediate `contextMenus.onClicked` |
| `omnibox-ask` | Type `ask <question>` in the Chrome address bar for a quick desktop notification answer. | `storage`, `alarms`, `offscreen`, `sidePanel`, `notifications`, `tabs`, `bookmarks`, `downloads`, `readingList` | Declares manifest `omnibox` |
| `reading-time-estimator` | Estimate article reading time on navigation and notify when over 5 minutes. | `storage`, `alarms`, `tabs`, `scripting`, `notifications` | Navigation-reactive |
| `right-click-extract-topics` | Right-click menu to extract key topics from selected text or page into notifications and OPFS. | `storage`, `alarms`, `tabs`, `scripting`, `contextMenus`, `notifications` | Immediate context menu |
| `right-click-summarize` | Right-click menu `"Summarise page with Prompt in a Box"` summarizing the active tab. | `storage`, `alarms`, `tabs`, `scripting`, `contextMenus`, `notifications` | Immediate context menu |
| `right-click-translate-selection` | Right-click selected text, translate to target language, notify, and copy to clipboard. | `storage`, `alarms`, `contextMenus`, `notifications`, `clipboardWrite`, `offscreen` | Uses offscreen clipboard |
| `summarize-on-navigate` | Summarize navigated pages matching user-configured URL patterns and accumulate in OPFS. | `storage`, `alarms`, `tabs`, `scripting`, `webNavigation` | Event-driven |

### Journals, Digests, Downloads & Workflows

| Slug | Summary | Permissions (Required / Optional) | Notes |
| --- | --- | --- | --- |
| `daily-summary` | Evening digest summarizing daily browsing into an OPFS journal entry. | `storage`, `alarms`, `history`, `readingList`, `notifications` | Daily digest |
| `download-nightly-summary` | Summarize files downloaded during the day into a nightly notification. | `storage`, `alarms`, `downloads`, `notifications` | Nightly summary |
| `download-organizer` | Log each downloaded file with inferred category, source context, and timestamp. | `storage`, `alarms`, `downloads` | Download history tracker |
| `meeting-prep` | Scrape Google Calendar event attendees, title, and description to write a meeting-notes template in OPFS. | `storage`, `alarms`, `tabs`, `scripting`, `notifications` | Page-aware workflow |
| `page-sentiment-log` | Accumulate single-word sentiment classifications and one-line summaries of visited pages in OPFS. | `storage`, `alarms`, `tabs`, `scripting` | Ambient browsing journal |
| `tab-screenshot-diary` | Hourly active-tab screenshots saved to OPFS as a visual browsing diary. | `storage`, `alarms`, `tabs`, `scripting` | Uses `tab_screenshot` |
| `weekly-digest` | Sunday evening digest of bookmarks and Reading List items added over the past 7 days. | `storage`, `alarms`, `bookmarks`, `readingList`, `notifications` | Weekly digest |
| `weekly-review-prompt` | Friday 17:00 automated tab opening a pre-filled weekly review template. | `storage`, `alarms`, `tabs`, `history`, `notifications` | Scheduled habit trigger |

---

## Proof-of-Concept Scope & Known Gaps

Prompt in a Box is a proof-of-concept runtime rather than a hardened consumer product:

- **Manual tool-per-permission mapping**: Tools are not auto-generated from the manifest's `permissions` array — adding support for a new Chrome API still requires adding its tool implementation under `src/tools/` and registering it in `src/tools/index.ts`.
- **Unit tests vs. browser E2E**: Pure-Node unit tests live under `tests/` (`npm test`), covering event queues, manifest merging, OPFS pruning, scheduling, and UI/message security guards. Automated Chrome browser / live LLM E2E tests are not included.
- **Unwired low-value Chrome event sources**: A few Chrome event sources (such as `cookies.onChanged` or `management.*` events) are not registered as queue sources in `src/events/registry.ts` (note that `permissions.onAdded` / `onRemoved` are wired internally in `src/events/dispatcher.ts` to re-sync active tool/event listeners).
