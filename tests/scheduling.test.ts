import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SYSTEM_ALARM_NAME,
  canClearAlarm,
  shouldRecordScheduledRun,
  shouldSkipScheduledAlarm,
} from '../src/scheduling';

describe('scheduling rules (#24)', () => {
  it('prevents alarm_clear from clearing the system tick alarm', () => {
    const systemCheck = canClearAlarm(SYSTEM_ALARM_NAME);
    assert.equal(systemCheck.allowed, false);
    assert.match(systemCheck.error || '', /prompt-in-a-box-tick/);

    const namedCheck = canClearAlarm('daily-digest');
    assert.equal(namedCheck.allowed, true);
  });

  it('only records __pib_last_scheduled_run_at on system scheduled alarm runs', () => {
    assert.equal(shouldRecordScheduledRun('alarm', SYSTEM_ALARM_NAME), true);
    assert.equal(shouldRecordScheduledRun('alarm'), true);

    assert.equal(shouldRecordScheduledRun('manual'), false);
    assert.equal(shouldRecordScheduledRun('event'), false);
    assert.equal(shouldRecordScheduledRun('startup'), false);
    assert.equal(shouldRecordScheduledRun('install'), false);
    assert.equal(shouldRecordScheduledRun('update'), false);
    assert.equal(shouldRecordScheduledRun('onboarding-test'), false);
    assert.equal(shouldRecordScheduledRun('alarm', 'custom-named-alarm'), false);
  });

  it('skips premature system alarm jitter without suppressing named alarms', () => {
    const now = 1_700_000_000_000;
    // 10 minutes elapsed out of 30m interval (< 85% = 25.5m) -> skip system alarm
    const tooEarly = shouldSkipScheduledAlarm({
      alarmName: SYSTEM_ALARM_NAME,
      lastScheduledRunAt: now - 10 * 60_000,
      alarmMinutes: 30,
      now,
    });
    assert.equal(tooEarly.skip, true);

    // 26 minutes elapsed out of 30m interval (>= 85%) -> allow system alarm
    const ready = shouldSkipScheduledAlarm({
      alarmName: SYSTEM_ALARM_NAME,
      lastScheduledRunAt: now - 26 * 60_000,
      alarmMinutes: 30,
      now,
    });
    assert.equal(ready.skip, false);

    // Named alarm must NEVER be skipped even right after a system tick run
    const namedAlarm = shouldSkipScheduledAlarm({
      alarmName: 'nightly-report',
      lastScheduledRunAt: now - 60_000,
      alarmMinutes: 30,
      now,
    });
    assert.equal(namedAlarm.skip, false);
  });
});
