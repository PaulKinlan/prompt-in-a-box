import { tool } from 'ai';
import { z } from 'zod';
import { opfs } from '../storage/opfs';
import { assertSafeAgentOpfsPath } from './url-safety';

export const opfsRead = tool({
  description:
    'Read a text file from the extension\'s sandboxed file system (OPFS). Paths are POSIX-style relative to the OPFS root.',
  inputSchema: z.object({ path: z.string().min(1) }),
  execute: async ({ path }) => {
    try {
      const safePath = assertSafeAgentOpfsPath(path);
      return { ok: true as const, content: await opfs.readText(safePath) };
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) };
    }
  },
});
