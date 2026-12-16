import { obj, str } from '@earendil-works/pi-schema';
import { sendToOffscreen } from '../offscreen-client';
import { defineTool } from './define';

export const clipboardWrite = defineTool({
  description:
    "Write text to the user's clipboard. Cap this at short snippets; anything over ~10KB is unusual and probably wrong.",
  parameters: obj({
    text: str({ maxLength: 100_000 }),
  }),
  execute: async ({ text }) => {
    await sendToOffscreen({
      target: 'offscreen',
      kind: 'clipboard-write-text',
      text,
    });
    return { ok: true, length: text.length };
  },
});
