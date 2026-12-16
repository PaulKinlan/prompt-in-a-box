import { num, obj } from '@earendil-works/pi-schema';
import { defineTool } from './define';
import {
  isMissingResourceError,
  markAgentTabMutation,
  markAgentWindowMutation,
} from '../events/mutation-guard';

export const tabFocus = defineTool({
  description: 'Bring the given tab to focus (active in its window, and its window raised).',
  parameters: obj({ tabId: num() }),
  execute: async ({ tabId }) => {
    markAgentTabMutation(tabId);
    try {
      const tab = await chrome.tabs.update(tabId, { active: true });
      if (!tab) {
        return { ok: false, missing: true, tabId, error: `No tab with id: ${tabId}` };
      }
      markAgentTabMutation(tab.id ?? tabId);
      if (tab.windowId !== undefined) {
        markAgentWindowMutation(tab.windowId);
        await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
      }
      return { ok: true, tabId: tab.id ?? tabId, windowId: tab.windowId };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (isMissingResourceError(err)) {
        return { ok: false, missing: true, tabId, error: msg };
      }
      return { ok: false, tabId, error: msg };
    }
  },
});
