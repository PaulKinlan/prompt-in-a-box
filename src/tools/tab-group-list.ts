import { num, obj, opt } from '@earendil-works/pi-schema';
import { defineTool } from './define';

export const tabGroupList = defineTool({
  description:
    'List all current browser tab groups across windows, including their groupId, title, color, collapsed state, and windowId.',
  parameters: obj({
    windowId: opt(num({ description: 'Optional windowId filter.' })),
  }),
  execute: async ({ windowId }) => {
    const query: chrome.tabGroups.QueryInfo = {};
    if (windowId !== undefined) query.windowId = windowId;
    const groups = await chrome.tabGroups.query(query);
    return groups.map((g) => ({
      id: g.id,
      groupId: g.id,
      title: g.title ?? '',
      color: g.color,
      collapsed: g.collapsed,
      windowId: g.windowId,
    }));
  },
});
