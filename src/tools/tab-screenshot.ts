import { int, num, obj, opt } from '@earendil-works/pi-schema';
import { defineTool } from './define';
import { opfs } from '../storage/opfs';

export const SCREENSHOT_DIR = 'screenshots';
export const MAX_SCREENSHOTS = 50;

export interface ScreenshotFsAdapter {
  list: (path: string) => Promise<Array<{ name: string; kind: 'file' | 'directory' }>>;
  remove: (path: string, recursive?: boolean) => Promise<void>;
}

/**
 * Enforces retention on `screenshots/` in OPFS by keeping the newest `maxFiles`
 * timestamp-named files and removing older ones so storage does not grow unbounded.
 */
export async function pruneScreenshots(
  fsAdapter: ScreenshotFsAdapter = opfs,
  maxFiles = MAX_SCREENSHOTS,
): Promise<string[]> {
  try {
    const entries = await fsAdapter.list(SCREENSHOT_DIR);
    const files = entries
      .filter((e) => e.kind === 'file')
      .map((e) => e.name)
      .sort((a, b) => b.localeCompare(a)); // ISO timestamps sort newest-first descending

    if (files.length <= maxFiles) return [];

    const toDelete = files.slice(maxFiles);
    const removed: string[] = [];
    for (const name of toDelete) {
      const fullPath = `${SCREENSHOT_DIR}/${name}`;
      try {
        await fsAdapter.remove(fullPath);
        removed.push(fullPath);
      } catch {
        // Ignore already-deleted files
      }
    }
    return removed;
  } catch {
    return [];
  }
}

/**
 * Capture the visible area of a tab and save it to OPFS.
 *
 * Returns the OPFS path so the prompt can hand the image to another
 * tool (e.g. email/upload) without having to marshal a multi-MB base64
 * string through the agent loop. The path is stable — the model can
 * read it back later with opfs_read if it needs to.
 *
 * Only the active tab of the given window can be captured. Chrome
 * enforces this to avoid background-tab snooping.
 */
export const tabScreenshot = defineTool({
  description:
    `Capture the visible area of the active tab in a window and save it as PNG/JPEG to OPFS under \`${SCREENSHOT_DIR}/<timestamp>.png\`. Retains the newest ${MAX_SCREENSHOTS} screenshots automatically. Returns the OPFS path.`,
  parameters: obj({
    windowId: opt(num({ description: 'Target window. Default: the currently-focused window.' })),
    quality: opt(
      int({
        minimum: 1,
        maximum: 100,
        description: 'JPEG quality 1-100. Omit for lossless PNG.',
      }),
    ),
  }),
  execute: async ({ windowId, quality }) => {
    const format: 'png' | 'jpeg' = quality === undefined ? 'png' : 'jpeg';
    const options: chrome.extensionTypes.ImageDetails = { format };
    if (quality !== undefined) options.quality = quality;
    const dataUrl =
      windowId === undefined
        ? await chrome.tabs.captureVisibleTab(options)
        : await chrome.tabs.captureVisibleTab(windowId, options);
    // Strip the "data:image/...;base64," prefix and decode.
    const base64 = dataUrl.split(',')[1] ?? '';
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);

    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const ext = format === 'png' ? 'png' : 'jpg';
    const path = `${SCREENSHOT_DIR}/${ts}.${ext}`;

    await opfs.writeBytes(path, bytes);
    await pruneScreenshots(opfs, MAX_SCREENSHOTS);

    return { path, bytes: bytes.length, format };
  },
});
