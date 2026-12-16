import { obj, opt, str } from '@earendil-works/pi-schema';
import { opfs } from '../storage/opfs';
import { defineTool } from './define';
import { assertSafeAgentOpfsPath, isInternalOpfsDir } from './url-safety';

export const opfsList = defineTool({
  description:
    'List entries in a directory in the extension\'s sandboxed file system (OPFS). Use an empty path to list the root.',
  parameters: obj({ path: opt(str()) }),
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
