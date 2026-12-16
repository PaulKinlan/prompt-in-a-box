# Sorting Hat Browser

Automatically organizes your browser tabs around what you are actually seeing and doing — informed by user research on auto tab sorting:

- **Task & behavior-aware grouping**: Combines tab titles/URLs, opener lineage (`openerTabId`), tab adjacency, recency, and optional `tab_read` / `history_search` context to group multi-tab workflows with specific task labels (avoiding generic buckets like `"Documents"`) while leaving temporary/transient tabs ungrouped.
- **Learns from your manual edits**: Tracks previously grouped tabs in `sorting_hat_memory`; if you pull a tab out of a group, rename a group, or move tabs manually, Sorting Hat remembers and never re-groups excluded tabs.
- **Predictable loose-tab placement**: Consolidates ungrouped tabs to one consistent side of the tab strip (right by default, or left after pinned tabs) instead of leaving them wedged between groups.
- **Idle-aware timing & clear exclusions**: Waits for browser idle (`waitForIdle: true` by default) on scheduled runs so active work isn't interrupted, and makes excluding key tabs effortless (pin a tab, pull it out of a group, or click **Keep Active Tab Loose**).
- **Multi-window grouping & duplicate cleanup**: Optionally consolidates related tabs scattered across normal Chrome windows (`allowCrossWindow: true`) and safely closes older inactive cross-window duplicate URLs — all backed by one-click Action History undo.

## Trigger
- **Scheduled**: Runs automatically every 15 minutes via a Chrome alarm (deferred when active if `waitForIdle` is enabled).
- **Manual**: Trigger immediately via the popup (**Run now** / **Sort Tabs Now**) or exclude the current tab via **Keep Active Tab Loose**.

## Writes
- Uses `tab_group` (with optional `allowCrossWindow`) to group tabs into task-oriented groups with harmonious colors and preserved collapsed state.
- Uses `tab_move` to keep loose/ungrouped tabs on one predictable side of the tab strip.
- Uses `tab_close` (when `dedupeAcrossWindows` is enabled) to close inactive exact duplicate URLs across windows.
- Uses `tab_ungroup` when explicitly excluding the active tab.
- Uses `storage_set` (`sorting_hat_memory`) to learn from manual ungrouping, renames, and exclusions.

## Reads
- Uses the injected live tab/group snapshot (`index`, `openerTabId`, `lastAccessed`, `audible`, `pinned`, `active`).
- Uses `idle_query` before automatic scheduled runs when `waitForIdle` is enabled.
- Uses `storage_get` (`sorting_hat_memory`) to load learned user exclusions and group preferences.
- Uses `tab_read` (when `usePageContent` is enabled) and `history_search` sparingly to disambiguate unclear multi-tab tasks.

## Required Permissions
- `tabs`
- `tabGroups`
- `storage`
- `scripting`
- `activeTab`
- `idle`
- `history`
- `alarms`
- `<all_urls>` (Host permission)
