import { num, obj, str } from '@earendil-works/pi-schema';
import { defineTool } from './define';
import { recordAction } from '../action-history';
import { isMissingResourceError, markAgentTabMutation } from '../events/mutation-guard';
import { assertSafeHttpUrl } from './url-safety';

export const tabNavigate = defineTool({
  description: 'Navigate an existing tab to a new URL, keeping the tab id stable.',
  parameters: obj({
    tabId: num(),
    url: str({ format: 'uri' }),
  }),
  execute: async ({ tabId, url }) => {
    let safeUrl: string;
    try {
      safeUrl = assertSafeHttpUrl(url);
    } catch (err) {
      return {
        ok: false,
        tabId,
        error: err instanceof Error ? err.message : String(err),
      };
    }

    let before: chrome.tabs.Tab;
    try {
      before = await chrome.tabs.get(tabId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (isMissingResourceError(err)) {
        return { ok: false, missing: true, tabId, error: msg };
      }
      return { ok: false, tabId, error: msg };
    }

    const previousUrl = before.url || '';
    markAgentTabMutation(tabId, { urls: [safeUrl] });

    try {
      const tab = await chrome.tabs.update(tabId, { url: safeUrl });
      if (!tab) {
        return { ok: false, missing: true, tabId, error: `No tab with id: ${tabId}` };
      }
      const urlsToMark = [safeUrl, tab.url, tab.pendingUrl].filter((u): u is string => Boolean(u));
      markAgentTabMutation(tab.id ?? tabId, { urls: urlsToMark });

      if (previousUrl) {
        await recordAction({
          toolName: 'tab_navigate',
          label: `Navigated tab to ${safeUrl}`,
          detail: `Tab ID: ${tabId}, Previous: ${previousUrl}`,
          undo: {
            kind: 'tab_navigate',
            tabId,
            previousUrl,
          },
        });
      }

      return { ok: true, tabId: tab.id ?? tabId, url: tab.url ?? safeUrl };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (isMissingResourceError(err)) {
        return { ok: false, missing: true, tabId, error: msg };
      }
      return { ok: false, tabId, error: msg };
    }
  },
});
