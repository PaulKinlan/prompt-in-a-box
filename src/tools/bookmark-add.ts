import { int, obj, opt, str } from '@earendil-works/pi-schema';
import { recordAction } from '../action-history';
import { isMissingResourceError, markAgentBookmarkMutation } from '../events/mutation-guard';
import { defineTool } from './define';
import { assertSafeHttpUrl } from './url-safety';

export const bookmarkAdd = defineTool({
  description:
    'Create a new bookmark. Omit `parentId` to add to the default location ("Other Bookmarks"). Returns the new bookmark node.',
  parameters: obj({
    title: str({ minLength: 1 }),
    url: str(),
    parentId: opt(str()),
    index: opt(int({ minimum: 0 })),
  }),
  execute: async ({ title, url, parentId, index }) => {
    try {
      const safeUrl = assertSafeHttpUrl(url);
      markAgentBookmarkMutation(parentId ? [parentId] : [], { urls: [safeUrl] });

      const node = await chrome.bookmarks.create({ title, url: safeUrl, parentId, index });
      const urlsToMark = [safeUrl, node.url].filter((u): u is string => Boolean(u));
      markAgentBookmarkMutation([node.id], { urls: urlsToMark });

      await recordAction({
        toolName: 'bookmark_add',
        label: `Created bookmark: "${title}"`,
        detail: `URL: ${safeUrl}, ID: ${node.id}`,
        undo: {
          kind: 'bookmark_add',
          createdBookmarkId: node.id,
        },
      });

      return {
        ok: true,
        id: node.id,
        title: node.title,
        url: node.url ?? null,
        parentId: node.parentId ?? null,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (isMissingResourceError(err)) {
        return { ok: false, missing: true, parentId, error: msg };
      }
      return { ok: false, error: msg };
    }
  },
});
