import { bool, obj, opt, str } from '@earendil-works/pi-schema';
import { defineTool } from './define';

interface ReadingListEntry {
  url: string;
  title: string;
  hasBeenRead: boolean;
  creationTime?: number;
  lastUpdateTime?: number;
}
interface ReadingListApi {
  query(filter: { hasBeenRead?: boolean; url?: string }): Promise<ReadingListEntry[]>;
}
function api(): ReadingListApi {
  return (chrome as unknown as { readingList: ReadingListApi }).readingList;
}

export const readingListQuery = defineTool({
  description:
    "Query the user's reading list. All filters are optional; omit them all to list everything.",
  parameters: obj({
    hasBeenRead: opt(bool()),
    url: opt(str({ format: 'uri' })),
  }),
  execute: async ({ hasBeenRead, url }) => {
    const entries = await api().query({ hasBeenRead, url });
    return entries.map((e: ReadingListEntry) => ({
      url: e.url,
      title: e.title,
      hasBeenRead: e.hasBeenRead,
      creationTime: e.creationTime,
      lastUpdateTime: e.lastUpdateTime,
    }));
  },
});
