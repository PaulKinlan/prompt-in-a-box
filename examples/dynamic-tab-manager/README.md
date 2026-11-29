# dynamic-tab-manager

Interactive dynamic UI tab assistant that renders a live workspace control center in the popup and side panel using `ui_update`, allowing one-click duplicate cleanup, domain grouping, and tab filtering.

- **Trigger:** Manual run, UI button interactions (`ui-interaction`), and opt-in side panel open (`autoRunOnSidePanelOpen: true` in `config.json`)
- **Required permissions:** `tabs`, `tabGroups`, `storage`, `alarms`, `offscreen`, `sidePanel`
- **Side effects:** Read-only inspection on view open; closes duplicate tabs or groups tabs only when explicitly clicked by the user.

## How to run

```sh
npm run build dynamic-tab-manager
```

Then load `dist/examples/dynamic-tab-manager/` in `chrome://extensions` (**Developer mode → Load unpacked**).
