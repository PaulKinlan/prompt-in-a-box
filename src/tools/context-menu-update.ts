import { arr, bool, obj, oneOf, opt, str } from '@earendil-works/pi-schema';
import { upsertContextMenuIndex } from './context-menu-list';
import { defineTool } from './define';

export const contextMenuUpdate = defineTool({
  description: 'Update a context menu item (title, enabled, contexts, etc.) by its id. Only fields you provide are changed.',
  parameters: obj({
    id: str({ minLength: 1 }),
    title: opt(str()),
    enabled: opt(bool()),
    checked: opt(bool()),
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
        ] as const),
      ),
    ),
  }),
  execute: async (opts) => {
    await new Promise<void>((resolve, reject) => {
      chrome.contextMenus.update(
        opts.id,
        {
          title: opts.title,
          enabled: opts.enabled,
          checked: opts.checked,
          contexts: opts.contexts as [
            `${chrome.contextMenus.ContextType}`,
            ...`${chrome.contextMenus.ContextType}`[],
          ] | undefined,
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
      enabled: opts.enabled,
      checked: opts.checked,
      contexts: opts.contexts,
    }).catch(() => {});
    return { id: opts.id, ok: true };
  },
});
