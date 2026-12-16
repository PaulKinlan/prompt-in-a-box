import { obj, str } from '@earendil-works/pi-schema';
import { canClearAlarm, SYSTEM_ALARM_NAME } from '../scheduling';
import { defineTool } from './define';

export const alarmClear = defineTool({
  description:
    `Clear a named alarm. The system schedule alarm '${SYSTEM_ALARM_NAME}' is protected and cannot be cleared.`,
  parameters: obj({ name: str({ minLength: 1 }) }),
  execute: async ({ name }) => {
    const check = canClearAlarm(name);
    if (!check.allowed) {
      return { ok: false, cleared: false, error: check.error };
    }
    const wasCleared = await chrome.alarms.clear(name);
    return { ok: true, cleared: wasCleared };
  },
});
