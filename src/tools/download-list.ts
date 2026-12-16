import { arr, int, obj, oneOf, opt, str } from '@earendil-works/pi-schema';
import { sanitizeUntrustedText } from '../security/untrusted';
import { defineTool } from './define';

export const downloadList = defineTool({
  description:
    "Search the user's downloads. Returns up to 100 matching items ordered most-recent first. All filters are optional.",
  parameters: obj({
    query: opt(arr(str(), { description: 'Keywords matched against filename and URL' })),
    state: opt(oneOf(['in_progress', 'interrupted', 'complete'] as const)),
    startedAfter: opt(str({ description: 'ISO date string' })),
    startedBefore: opt(str({ description: 'ISO date string' })),
    limit: opt(int({ minimum: 1, maximum: 100 })),
  }),
  execute: async ({ query, state, startedAfter, startedBefore, limit }) => {
    const results = await chrome.downloads.search({
      query,
      state,
      startedAfter,
      startedBefore,
      limit: limit ?? 50,
      orderBy: ['-startTime'],
    });
    return results.map((d) => ({
      downloadId: d.id,
      filename: sanitizeUntrustedText(d.filename ?? ''),
      url: sanitizeUntrustedText(d.url ?? ''),
      finalUrl: d.finalUrl ? sanitizeUntrustedText(d.finalUrl) : d.finalUrl,
      state: d.state,
      bytesReceived: d.bytesReceived,
      totalBytes: d.totalBytes,
      mime: d.mime,
      startTime: d.startTime,
      endTime: d.endTime,
      paused: d.paused,
      error: d.error ?? null,
    }));
  },
});
