import { bool, obj, opt, str } from '@earendil-works/pi-schema';
import { removeContextMenuIndex } from './context-menu-list';
import { defineTool } from './define';

export const contextMenuRemove = defineTool({
  description: 'Remove a single context menu item by id, or all items the extension owns when `all` is true.',
  parameters: obj({
    id: opt(str()),
    all: opt(bool()),
  }),
  execute: async ({ id, all }) => {
    if (all) {
      await new Promise<void>((resolve, reject) => {
        chrome.contextMenus.removeAll(() => {
          const err = chrome.runtime.lastError;
          if (err) reject(new Error(err.message));
          else resolve();
        });
      });
      await removeContextMenuIndex({ all: true }).catch(() => {});
      return { ok: true, removed: 'all' };
    }
    if (!id) return { error: 'either `id` or `all: true` is required' };
    await new Promise<void>((resolve, reject) => {
      chrome.contextMenus.remove(id, () => {
        const err = chrome.runtime.lastError;
        if (err) reject(new Error(err.message));
        else resolve();
      });
    });
    await removeContextMenuIndex({ id }).catch(() => {});
    return { ok: true, id };
  },
});
