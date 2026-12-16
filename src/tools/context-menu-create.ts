import { arr, bool, obj, oneOf, opt, str } from '@earendil-works/pi-schema';
import { upsertContextMenuIndex } from './context-menu-list';
import { defineTool } from './define';

/**
 * Context menu items the prompt creates are event sources for the
 * agent: clicks fire `chrome.contextMenus.onClicked`, which the events
 * dispatcher (src/events/dispatcher.ts) turns into immediate agent
 * runs with the click payload as context.
 *
 * So: creating a menu item IS registering a handler. The prompt
 * doesn't need to write an event listener; it just needs to know the
 * item id and decide what to do when the click event arrives.
 */
export const contextMenuCreate = defineTool({
  description:
    "Add an item to the right-click context menu. Clicks on this item will wake the agent and trigger a new run with the click event as context, so the prompt can handle it. Set `contexts` to control where the item appears (e.g. 'selection' only when text is selected).",
  parameters: obj({
    id: str({
      minLength: 1,
      description: 'Stable identifier; used on clicks so the prompt can tell which item was picked.',
    }),
    title: str({ minLength: 1 }),
    contexts: opt(
      arr(
        oneOf([
          'all',
          'page',
          'frame',
          'selection',
          'link',
          'editable',
          'image',
          'video',
          'audio',
          'page_action',
          'action',
          'launcher',
        ] as const),
        { description: 'Where the item appears. Default ["page"].' },
      ),
    ),
    parentId: opt(str()),
    type: opt(oneOf(['normal', 'checkbox', 'radio', 'separator'] as const)),
    enabled: opt(bool()),
    documentUrlPatterns: opt(arr(str())),
    targetUrlPatterns: opt(arr(str())),
  }),
  execute: async (opts) => {
    await new Promise<void>((resolve, reject) => {
      chrome.contextMenus.create(
        {
          id: opts.id,
          title: opts.title,
          contexts: (opts.contexts ?? ['page']) as [
            `${chrome.contextMenus.ContextType}`,
            ...`${chrome.contextMenus.ContextType}`[],
          ],
          parentId: opts.parentId,
          type: opts.type,
          enabled: opts.enabled,
          documentUrlPatterns: opts.documentUrlPatterns,
          targetUrlPatterns: opts.targetUrlPatterns,
        },
        () => {
          const err = chrome.runtime.lastError;
          if (err) reject(new Error(err.message));
          else resolve();
        },
      );
    });
    await upsertContextMenuIndex({
      id: opts.id,
      title: opts.title,
      contexts: opts.contexts ?? ['page'],
      parentId: opts.parentId,
      type: opts.type,
      enabled: opts.enabled ?? true,
      documentUrlPatterns: opts.documentUrlPatterns,
      targetUrlPatterns: opts.targetUrlPatterns,
    }).catch(() => {});
    return { id: opts.id, ok: true };
  },
});
