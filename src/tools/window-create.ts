import { arr, bool, num, obj, oneOf, opt, str } from '@earendil-works/pi-schema';
import { defineTool } from './define';
import { recordAction } from '../action-history';
import { markAgentTabMutation, markAgentWindowMutation } from '../events/mutation-guard';
import { assertSafeHttpUrl } from './url-safety';

export const windowCreate = defineTool({
  description:
    'Open a new browser window. Optionally with one or more starting URLs, a specific type (normal/popup), position/size, focus state, and incognito mode.',
  parameters: obj({
    urls: opt(arr(str({ format: 'uri' }))),
    type: opt(oneOf(['normal', 'popup', 'panel'] as const)),
    focused: opt(bool()),
    incognito: opt(bool()),
    top: opt(num()),
    left: opt(num()),
    width: opt(num()),
    height: opt(num()),
    state: opt(oneOf(['normal', 'minimized', 'maximized', 'fullscreen'] as const)),
  }),
  execute: async ({ urls, type, focused, incognito, top, left, width, height, state }) => {
    try {
      const safeUrls = urls ? urls.map((u) => assertSafeHttpUrl(u)) : undefined;
      if (safeUrls && safeUrls.length > 0) {
        markAgentTabMutation([], { urls: safeUrls });
      }

      const created = await chrome.windows.create({
        url: safeUrls,
        type,
        focused,
        incognito,
        top,
        left,
        width,
        height,
        state,
      });

      if (created?.id !== undefined) {
        markAgentWindowMutation(created.id);
      }

      const createdTabIds = (created?.tabs ?? [])
        .map((t) => t.id)
        .filter((id): id is number => id !== undefined);
      const createdTabUrls = [
        ...(safeUrls ?? []),
        ...(created?.tabs ?? []).flatMap((t) => [t.url, t.pendingUrl]),
      ].filter((u): u is string => Boolean(u));

      if (createdTabIds.length > 0 || createdTabUrls.length > 0) {
        markAgentTabMutation(
          createdTabIds,
          createdTabUrls.length > 0 ? { urls: createdTabUrls } : undefined,
        );
      }

      if (created?.id !== undefined) {
        await recordAction({
          toolName: 'window_create',
          label: `Opened new window (${created.id})`,
          detail: safeUrls ? `${safeUrls.length} tabs: ${safeUrls.slice(0, 2).join(', ')}` : 'New empty window',
          undo: {
            kind: 'window_create',
            createdWindowId: created.id,
          },
        });
      }

      return {
        ok: true,
        windowId: created?.id,
        tabIds: (created?.tabs ?? []).map((t) => t.id),
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  },
});
