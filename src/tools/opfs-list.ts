import { tool } from 'ai';
import { z } from 'zod';
import { opfs } from '../storage/opfs';
import { assertSafeAgentOpfsPath, isInternalOpfsDir } from './url-safety';

export const opfsList = tool({
  description:
    'List entries in a directory in the extension\'s sandboxed file system (OPFS). Use an empty path to list the root.',
  inputSchema: z.object({ path: z.string().optional() }),
  execute: async ({ path }) => {
    try {
      const safePath = assertSafeAgentOpfsPath(path ?? '', true);
      let entries = await opfs.list(safePath);
      if (safePath === '') {
        entries = entries.filter((entry) => !isInternalOpfsDir(entry.name));
      }
      return { ok: true as const, entries };
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) };
    }
  },
});
