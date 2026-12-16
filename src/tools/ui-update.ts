import { arr, bool, map, num, obj, oneOf, opt, str, union, unknown } from '@earendil-works/pi-schema';
import { defineTool } from './define';

const DYNAMIC_UI_KEY = '__pib_dynamic_ui';

export const uiUpdate = defineTool({
  description:
    'Update the dynamic, declarative UI specification displayed in the popup or side panel. This enables the agent to completely redesign the runtime UI view dynamically with rich interactive components, themes, and layout modes.',
  parameters: obj({
    title: str({ description: 'The title of the UI view displayed at the top of the popup or sidepanel.' }),
    theme: opt(
      oneOf(['default', 'glassmorphic', 'compact', 'neon-dark', 'warm-editorial'] as const, {
        default: 'default',
        description: 'Visual theme styling to apply.',
      }),
    ),
    layoutMode: opt(
      oneOf(['stack', 'bento-grid', 'two-column', 'tabbed', 'chat-first', 'compact-feed'] as const, {
        default: 'stack',
        description:
          'Layout presentation mode (e.g. stack, 2-column bento-grid, tabbed sections, or chat-first).',
      }),
    ),
    themeConfig: opt(
      obj(
        {
          accentColor: opt(str({ description: 'CSS accent color (e.g. #6366f1).' })),
          backgroundGradient: opt(str({ description: 'Custom CSS background gradient.' })),
          cardOpacity: opt(num({ description: 'Card opacity 0.0 - 1.0.' })),
          blurPx: opt(num({ description: 'Backdrop blur in px for glassmorphic theme.' })),
          borderRadiusPx: opt(num({ description: 'Border radius in px.' })),
          textColor: opt(str({ description: 'Main text color.' })),
          customCss: opt(str({ description: 'Scoped custom CSS rules to inject.' })),
        },
        { description: 'Optional custom theme styling tokens.' },
      ),
    ),
    components: arr(
      obj(
        {
          type: oneOf(
            [
              'header',
              'text',
              'button',
              'alert',
              'toast',
              'list',
              'input',
              'textarea',
              'password',
              'select',
              'radio',
              'checkbox',
              'switch',
              'toggle',
              'date-time',
              'file',
              'slider',
              'metrics',
              'table',
              'key-value',
              'progress',
              'task-list',
              'chat',
              'summary',
              'card',
              'cards',
              'carousel',
              'dialog',
              'menu',
              'icon',
              'image',
              'action-list',
              'action-history',
              'divider',
            ] as const,
            { description: 'Component type to render.' },
          ),
          id: opt(
            str({
              description:
                'Unique identifier for interactive elements. Crucial for catching interaction event click/change callbacks.',
            }),
          ),
          storageKey: opt(
            str({
              description:
                'Optional key in chrome.storage.local to automatically bind and hydrate dynamic data from.',
            }),
          ),
          dataKey: opt(str({ description: 'Alias for storageKey for dynamic data binding.' })),
          text: opt(
            str({
              description: 'Text content of the element (headers, text, button labels, or alert texts).',
            }),
          ),
          subtitle: opt(str({ description: 'Secondary subtitle or explanatory text.' })),
          intent: opt(
            oneOf(['info', 'success', 'warning', 'danger'] as const, {
              description: 'Styling intent for alerts or buttons.',
            }),
          ),
          span: opt(num({ description: 'Grid column span in bento-grid layout (1 or 2).' })),
          action: opt(
            oneOf(
              [
                'trigger-run',
                'chrome-api',
                'undo-last',
                'undo-action',
                'open-studio',
                'chat-message',
                'none',
              ] as const,
              {
                description:
                  'Behavior on click: "trigger-run" alerts the agent loop, "chrome-api" runs a client-side Chrome API, "undo-last" reverts recent action, "open-studio" opens Studio, "chat-message" sends a message to the agent.',
              },
            ),
          ),
          actionId: opt(str({ description: 'The action ID to revert when action is "undo-action".' })),
          apiMethod: opt(
            str({
              description:
                'Allowlisted chrome API method when action is chrome-api (tabs.create, tabs.update, tabs.highlight, windows.update, runtime.openOptionsPage, sidePanel.open).',
            }),
          ),
          apiArgs: opt(
            arr(str(), { description: 'The arguments to pass to the chrome API method.' }),
          ),
          placeholder: opt(
            str({ description: 'Placeholder text for inputs, textareas, selects, or chat box.' }),
          ),
          value: opt(unknown({ description: 'Default or current value of the input/control.' })),
          checked: opt(bool({ description: 'Checked state for checkbox, switch, or toggle.' })),
          options: opt(
            arr(
              union([
                str(),
                obj(
                  {
                    label: str(),
                    value: str(),
                    badge: opt(str()),
                    description: opt(str()),
                  },
                  { open: true },
                ),
              ]),
              { description: 'Options array for select, radio, or multi-checkbox components.' },
            ),
          ),
          variant: opt(str({ description: 'Visual variant (e.g. "segmented" for radio).' })),
          rows: opt(
            union([num(), arr(union([map(unknown()), arr(unknown())]))], {
              description: 'Visible rows count for textarea, or row data array for table.',
            }),
          ),
          min: opt(union([num(), str()], { description: 'Minimum value for slider or date-time.' })),
          max: opt(union([num(), str()], { description: 'Maximum value for slider or date-time.' })),
          step: opt(num({ description: 'Step value for slider.' })),
          unit: opt(str({ description: 'Display unit for slider (e.g. "%" or "tabs").' })),
          mode: opt(
            oneOf(['date', 'time', 'datetime-local'] as const, {
              description: 'Mode for date-time input.',
            }),
          ),
          accept: opt(str({ description: 'MIME types accepted for file input.' })),
          multiple: opt(bool({ description: 'Allow multiple selection for select or file inputs.' })),
          triggerOnChange: opt(
            bool({
              description:
                'Automatically dispatch ui-interaction event to agent when user modifies value.',
            }),
          ),
          persistToStorage: opt(
            bool({
              description:
                'Whether to persist input state to chrome.storage.local across popup sessions.',
            }),
          ),
          items: opt(
            arr(
              union([
                str(),
                obj(
                  {
                    key: opt(str()),
                    label: opt(str()),
                    title: opt(str()),
                    subtitle: opt(str()),
                    value: opt(unknown()),
                  },
                  { open: true },
                ),
              ]),
              { description: 'Items array for "list" or "key-value" components.' },
            ),
          ),
          columns: opt(
            arr(
              union([
                str(),
                obj(
                  {
                    key: str(),
                    label: opt(str()),
                  },
                  { open: true },
                ),
              ]),
              { description: 'Column definitions for "table" component.' },
            ),
          ),
          pairs: opt(
            arr(obj({ key: str(), value: unknown() }), {
              description: 'Key-value pairs for "key-value" component.',
            }),
          ),
          entries: opt(map(unknown(), { description: 'Object entries for "key-value" component.' })),
          label: opt(str({ description: 'Label for "progress" or input components.' })),
          indeterminate: opt(bool({ description: 'Whether "progress" bar is indeterminate.' })),
          tasks: opt(
            arr(
              obj(
                {
                  id: opt(str()),
                  text: str(),
                  done: opt(bool()),
                  badge: opt(str()),
                  detail: opt(str()),
                },
                { open: true },
              ),
              { description: 'Array of tasks for interactive task-list component.' },
            ),
          ),
          allowAdd: opt(bool({ description: 'Allow user to add tasks in task-list component.' })),
          messages: opt(
            arr(
              obj(
                {
                  role: oneOf(['user', 'assistant'] as const),
                  text: str(),
                  timestamp: opt(str()),
                },
                { open: true },
              ),
              { description: 'Messages for embedded agent chat component.' },
            ),
          ),
          suggestions: opt(
            arr(str(), { description: 'Quick-reply suggestion chips for chat component.' }),
          ),
          cards: opt(
            arr(
              obj(
                {
                  title: str(),
                  subtitle: opt(str()),
                  text: opt(str()),
                  badge: opt(str()),
                  image: opt(str()),
                  icon: opt(str()),
                  action: opt(str()),
                  payload: opt(unknown()),
                },
                { open: true },
              ),
              { description: 'Cards array for card / cards grid component.' },
            ),
          ),
          slides: opt(
            arr(
              obj(
                {
                  title: str(),
                  subtitle: opt(str()),
                  text: opt(str()),
                  badge: opt(str()),
                  image: opt(str()),
                  actionLabel: opt(str()),
                  action: opt(str()),
                  payload: opt(unknown()),
                },
                { open: true },
              ),
              { description: 'Slides array for carousel component.' },
            ),
          ),
          menuItems: opt(
            arr(
              obj(
                {
                  id: opt(str()),
                  label: str(),
                  icon: opt(str()),
                  shortcut: opt(str()),
                  action: opt(str()),
                  payload: opt(unknown()),
                },
                { open: true },
              ),
              { description: 'Menu items for dropdown menu / command bar component.' },
            ),
          ),
          triggerLabel: opt(str({ description: 'Button label to trigger modal dialog overlay.' })),
          iconName: opt(
            str({
              description:
                'Icon name for icon component (e.g. spark, tabs, shield, search, chat, check).',
            }),
          ),
          src: opt(str({ description: 'Image source URL or data URI for image component.' })),
          alt: opt(str({ description: 'Image alt text.' })),
          caption: opt(str({ description: 'Image caption.' })),
          dismissible: opt(
            bool({ description: 'Whether alert or toast can be dismissed by user.' }),
          ),
          durationMs: opt(num({ description: 'Auto-dismiss timeout in ms for toast.' })),
          payload: opt(
            unknown({
              description:
                'Custom state or data payload to pass back to the agent on interaction click events.',
            }),
          ),
          limit: opt(
            num({ description: 'Max entries to show when type is "action-history". Default 15.' }),
          ),
          showUndoAll: opt(
            bool({
              description:
                'Whether to show a prominent Undo All / Undo Last button in action-history. Default true.',
            }),
          ),
          undoAllLabel: opt(
            str({ description: 'Label for the Undo All button. Default "Undo Last Action".' }),
          ),
          emptyText: opt(
            str({ description: 'Text to display when list or action history is empty.' }),
          ),
          metrics: opt(
            arr(
              obj(
                {
                  label: str(),
                  value: str(),
                  subvalue: opt(str()),
                },
                { open: true },
              ),
              { description: 'List of stat cards to display in a grid when type is "metrics".' },
            ),
          ),
          actions: opt(
            arr(
              obj(
                {
                  id: opt(str()),
                  label: str(),
                  detail: opt(str()),
                  timestamp: opt(str()),
                  undoable: opt(bool()),
                  undone: opt(bool()),
                },
                { open: true },
              ),
              { description: 'List of custom action rows when type is "action-list".' },
            ),
          ),
        },
        { open: true },
      ),
      { description: 'List of interface components to lay out sequentially or in a bento-grid.' },
    ),
  }),
  execute: async (schema) => {
    // Strip customCss from model-supplied UI specifications and tag source as 'model' (#19)
    const sanitizedThemeConfig = schema.themeConfig
      ? { ...schema.themeConfig, customCss: undefined }
      : undefined;
    const storedSchema = {
      ...schema,
      theme: schema.theme ?? 'default',
      layoutMode: schema.layoutMode ?? 'stack',
      ...(sanitizedThemeConfig ? { themeConfig: sanitizedThemeConfig } : {}),
      __source: 'model' as const,
    };
    await chrome.storage.local.set({ [DYNAMIC_UI_KEY]: storedSchema });
    // Attempt to broadcast to open popup or sidepanel views in real-time
    try {
      chrome.runtime.sendMessage({ type: 'ui-state-updated', ui: storedSchema }).catch(() => {});
    } catch (_) {
      // Ignored if no views are actively listening
    }
    return { ok: true, message: 'UI updated successfully.' };
  },
});
