import { int, obj, opt } from '@earendil-works/pi-schema';
import { defineTool } from './define';

export const idleQuery = defineTool({
  description:
    'Query whether the user/system is currently "active", "idle", or "locked". Use this when Wait for Idle is enabled before performing background tab organization.',
  parameters: obj({
    detectionIntervalInSeconds: opt(
      int({
        minimum: 15,
        maximum: 3600,
        description: 'Idle threshold in seconds (minimum 15, default 60).',
      }),
    ),
  }),
  execute: async ({ detectionIntervalInSeconds }) => {
    const interval = Math.max(15, detectionIntervalInSeconds ?? 60);
    const state = await new Promise<chrome.idle.IdleState>((resolve) => {
      chrome.idle.queryState(interval, (s) => resolve(s as chrome.idle.IdleState));
    });
    return { state, detectionIntervalInSeconds: interval };
  },
});
