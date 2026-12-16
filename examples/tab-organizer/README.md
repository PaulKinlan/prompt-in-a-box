# tab-organizer

Schedule-driven autonomous browser tab organizer that deduplicates exact duplicate URLs and groups 3 or more ungrouped tabs sharing the same domain.

- **Trigger:** Periodic Chrome alarm (`alarm`) or manual run
- **Required permissions:** `tabs`, `tabGroups`, `storage`, `alarms`
- **Side effects:** Closes older exact-duplicate tabs (never closing active, pinned, or audible tabs) and creates labeled, color-coded tab groups for domains with 3+ ungrouped tabs.

## How to run

```sh
npm run build tab-organizer
```

Then load `dist/examples/tab-organizer/` in `chrome://extensions` (**Developer mode → Load unpacked**).
