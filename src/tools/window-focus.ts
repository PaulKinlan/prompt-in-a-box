import { num, obj } from '@earendil-works/pi-schema';
import { defineTool } from './define';

export const windowFocus = defineTool({
  description: 'Bring a window to the foreground and focus it.',
  parameters: obj({ windowId: num() }),
  execute: async ({ windowId }) => {
    await chrome.windows.update(windowId, { focused: true });
    return { ok: true };
  },
});
