/**
 * Pure scheduling rules shared by background.ts and alarm tools.
 *
 * Keeps system alarm protection, scheduled-run timestamp recording,
 * and jitter-guard checks deterministic and unit-testable.
 */

export const SYSTEM_ALARM_NAME = 'prompt-in-a-box-tick';
export const LAST_SCHEDULED_RUN_KEY = '__pib_last_scheduled_run_at';

/**
 * Returns whether an agent tool (`alarm_clear`) is permitted to clear the named alarm.
 * The system tick alarm is protected so a prompt cannot silently halt scheduled runs.
 */
export function canClearAlarm(name: string): { allowed: boolean; error?: string } {
  if (name === SYSTEM_ALARM_NAME) {
    return {
      allowed: false,
      error: `Cannot clear system schedule alarm '${SYSTEM_ALARM_NAME}'.`,
    };
  }
  return { allowed: true };
}

/**
 * Only scheduled system-alarm runs update `__pib_last_scheduled_run_at`.
 * Manual, event, install, update, startup, and onboarding-test runs must NOT
 * push back the next periodic scheduled run.
 */
export function shouldRecordScheduledRun(
  trigger: string,
  alarmName?: string,
): boolean {
  if (trigger !== 'alarm') return false;
  if (alarmName !== undefined && alarmName !== SYSTEM_ALARM_NAME) return false;
  return true;
}

/**
 * Guards against premature duplicate firings of the system periodic tick alarm
 * (e.g. Chrome wake catch-up jitter). Named user/prompt alarms are never suppressed
 * by the periodic tick timestamp.
 */
export function shouldSkipScheduledAlarm(opts: {
  alarmName: string;
  lastScheduledRunAt: number;
  alarmMinutes: number;
  now?: number;
}): { skip: boolean; elapsedSec?: number } {
  const { alarmName, lastScheduledRunAt, alarmMinutes } = opts;
  const now = opts.now ?? Date.now();

  if (alarmName !== SYSTEM_ALARM_NAME) {
    return { skip: false };
  }
  if (alarmMinutes <= 0) {
    return { skip: true };
  }
  if (lastScheduledRunAt <= 0) {
    return { skip: false };
  }

  const minElapsedMs = alarmMinutes * 60_000 * 0.85;
  const elapsedMs = now - lastScheduledRunAt;
  if (elapsedMs < minElapsedMs) {
    return {
      skip: true,
      elapsedSec: Math.max(0, Math.round(elapsedMs / 1000)),
    };
  }
  return { skip: false };
}
