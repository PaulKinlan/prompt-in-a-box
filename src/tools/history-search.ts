import { int, num, obj, opt, str } from '@earendil-works/pi-schema';
import { sanitizeUntrustedText } from '../security/untrusted';
import { defineTool } from './define';

export const historySearch = defineTool({
  description:
    'Search the user\'s browsing history. Optional date bounds in ms-since-epoch. Returns up to 100 results.',
  parameters: obj({
    text: str({ description: 'Free-text query (matches URL and title)' }),
    startTime: opt(num()),
    endTime: opt(num()),
    maxResults: opt(int({ minimum: 1, maximum: 100, description: 'Default 50' })),
  }),
  execute: async ({ text, startTime, endTime, maxResults }) => {
    const items = await chrome.history.search({
      text,
      startTime,
      endTime,
      maxResults: maxResults ?? 50,
    });
    return items.map((h) => ({
      url: h.url !== undefined ? sanitizeUntrustedText(h.url) : undefined,
      title: sanitizeUntrustedText(h.title ?? ''),
      lastVisitTime: h.lastVisitTime ?? null,
      visitCount: h.visitCount ?? 0,
    }));
  },
});
