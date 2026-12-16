import { tool } from 'ai';
import { z } from 'zod';
import { recordAction } from '../action-history';
import { markAgentTabMutation } from '../events/mutation-guard';
import { assertSafeHttpUrl } from './url-safety';

export const tabOpen = tool({
  description: 'Open a URL in a new tab. Returns the new tab\'s id and title after it has loaded.',
  inputSchema: z.object({
    url: z.string().url(),
    active: z.boolean().optional().describe('Whether the new tab should be active (focused). Default false.'),
  }),
  execute: async ({ url, active }) => {
    try {
      const safeUrl = assertSafeHttpUrl(url);
      markAgentTabMutation([], { urls: [safeUrl] });

      const tab = await chrome.tabs.create({ url: safeUrl, active: active ?? false });
      const urlsToMark = [safeUrl, tab.url, tab.pendingUrl].filter((u): u is string => Boolean(u));
      markAgentTabMutation(tab.id !== undefined ? [tab.id] : [], { urls: urlsToMark });

      if (tab.id !== undefined) {
        await recordAction({
          toolName: 'tab_open',
          label: `Opened tab: ${tab.title || safeUrl}`,
          detail: `Tab ID: ${tab.id}, URL: ${safeUrl}`,
          undo: {
            kind: 'tab_open',
            createdTabId: tab.id,
          },
        });
      }

      return { ok: true, tabId: tab.id, title: tab.title ?? '', url: tab.url ?? safeUrl };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  },
});
