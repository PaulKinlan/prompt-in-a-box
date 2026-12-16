import { obj, str } from '@earendil-works/pi-schema';
import { opfs } from '../storage/opfs';
import { defineTool } from './define';
import { assertSafeAgentOpfsPath } from './url-safety';

export const opfsWrite = defineTool({
  description:
    'Write a text file in the extension\'s sandboxed file system (OPFS). Creates intermediate directories as needed. Overwrites if the file exists.',
  parameters: obj({
    path: str({ minLength: 1 }),
    content: str(),
  }),
  execute: async ({ path, content }) => {
    try {
      const safePath = assertSafeAgentOpfsPath(path);
      await opfs.writeText(safePath, content);
      return { ok: true as const };
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) };
    }
  },
});
