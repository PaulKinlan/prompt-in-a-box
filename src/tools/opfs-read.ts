import { obj, str } from '@earendil-works/pi-schema';
import { opfs } from '../storage/opfs';
import { defineTool } from './define';
import { assertSafeAgentOpfsPath } from './url-safety';

export const opfsRead = defineTool({
  description:
    'Read a text file from the extension\'s sandboxed file system (OPFS). Paths are POSIX-style relative to the OPFS root.',
  parameters: obj({ path: str({ minLength: 1 }) }),
  execute: async ({ path }) => {
    try {
      const safePath = assertSafeAgentOpfsPath(path);
      return { ok: true as const, content: await opfs.readText(safePath) };
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) };
    }
  },
});
