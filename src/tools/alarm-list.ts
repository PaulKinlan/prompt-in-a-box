import { obj } from '@earendil-works/pi-schema';
import { defineTool } from './define';

export const alarmList = defineTool({
  description: "List all Chrome alarms currently registered for this extension, including the agent's own scheduling alarm.",
  parameters: obj({}),
  execute: async () => {
    const alarms = await chrome.alarms.getAll();
    return alarms.map((a) => ({
      name: a.name,
      scheduledTime: a.scheduledTime,
      periodInMinutes: a.periodInMinutes ?? null,
    }));
  },
});
