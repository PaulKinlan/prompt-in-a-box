import { num, obj, opt, str } from '@earendil-works/pi-schema';
import { getConfig } from '../config';
import { SYSTEM_ALARM_NAME } from '../scheduling';
import { defineTool } from './define';

export const alarmSet = defineTool({
  description:
    'Create or replace a named Chrome alarm. When the alarm fires, the extension wakes and invokes the agent with the alarm name in context. Note: Alarms cannot run more frequently than the user-configured schedule interval.',
  parameters: obj({
    name: str({ minLength: 1 }),
    delayMinutes: opt(num({ exclusiveMinimum: 0 })),
    periodMinutes: opt(num({ exclusiveMinimum: 0 })),
  }),
  execute: async ({ name, delayMinutes, periodMinutes }) => {
    if (name === SYSTEM_ALARM_NAME) {
      return { ok: false, error: `Cannot modify or overwrite system schedule alarm '${SYSTEM_ALARM_NAME}'.` };
    }
    const cfg = await getConfig();
    if (cfg.alarmMinutes <= 0) {
      return { ok: false, error: 'Background alarms are disabled because the extension schedule is set to Never.' };
    }

    const minFloor = Math.max(1, cfg.alarmMinutes);
    const effectivePeriod = periodMinutes !== undefined ? Math.max(minFloor, periodMinutes) : undefined;
    const effectiveDelay = delayMinutes !== undefined ? Math.max(minFloor, delayMinutes) : (effectivePeriod ?? minFloor);

    const alarmInfo =
      effectiveDelay !== undefined && effectivePeriod !== undefined
        ? { delayInMinutes: effectiveDelay, periodInMinutes: effectivePeriod }
        : effectiveDelay !== undefined
          ? { delayInMinutes: effectiveDelay }
          : { periodInMinutes: effectivePeriod ?? minFloor };

    await chrome.alarms.create(name, alarmInfo);
    return { ok: true, delayMinutes: effectiveDelay, periodMinutes: effectivePeriod };
  },
});
