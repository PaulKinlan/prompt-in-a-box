import { obj, str } from '@earendil-works/pi-schema';
import { sanitizeUntrustedText } from '../security/untrusted';
import { defineTool } from './define';

export const bookmarkSearch = defineTool({
  description:
    'Search the user\'s bookmarks by keyword (matches title and URL). Returns up to 50 results.',
  parameters: obj({
    query: str({ minLength: 1 }),
  }),
  execute: async ({ query }) => {
    const results = await chrome.bookmarks.search(query);
    return results.slice(0, 50).map((b) => ({
      id: b.id,
      title: sanitizeUntrustedText(b.title ?? ''),
      url: b.url ? sanitizeUntrustedText(b.url) : null,
    }));
  },
});
