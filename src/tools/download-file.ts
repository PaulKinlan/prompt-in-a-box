import { bool, obj, oneOf, opt, str } from '@earendil-works/pi-schema';
import { markAgentDownloadMutation } from '../events/mutation-guard';
import { defineTool } from './define';
import { assertSafeDownloadFilename, assertSafeDownloadUrl } from './url-safety';

export const downloadFile = defineTool({
  description:
    "Start a download of a URL. Optionally pin a filename (relative to the user's download directory) and a conflict strategy. Returns the new downloadId once Chrome accepts the request.",
  parameters: obj({
    url: str(),
    filename: opt(
      str({
        description: 'Suggested filename, relative to the downloads root. Cannot contain ".." segments.',
      }),
    ),
    conflictAction: opt(oneOf(['uniquify', 'overwrite', 'prompt'] as const)),
    saveAs: opt(bool({ description: 'If true, prompt the user for a save location.' })),
  }),
  execute: async ({ url, filename, conflictAction, saveAs }) => {
    try {
      const safeUrl = assertSafeDownloadUrl(url);
      const safeFilename = filename !== undefined ? assertSafeDownloadFilename(filename) : undefined;
      markAgentDownloadMutation([], { urls: [safeUrl] });

      const id = await chrome.downloads.download({
        url: safeUrl,
        filename: safeFilename,
        conflictAction,
        saveAs,
      });
      markAgentDownloadMutation([id], { urls: [safeUrl] });
      return { ok: true, downloadId: id };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  },
});
