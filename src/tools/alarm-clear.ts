import { tool } from 'ai';
import { z } from 'zod';
import { canClearAlarm, SYSTEM_ALARM_NAME } from '../scheduling';

export const alarmClear = tool({
  description:
    `Clear a named alarm. The system schedule alarm '${SYSTEM_ALARM_NAME}' is protected and cannot be cleared.`,
  inputSchema: z.object({ name: z.string().min(1) }),
  execute: async ({ name }) => {
    const check = canClearAlarm(name);
    if (!check.allowed) {
      return { ok: false, cleared: false, error: check.error };
    }
    const wasCleared = await chrome.alarms.clear(name);
    return { ok: true, cleared: wasCleared };
  },
});
