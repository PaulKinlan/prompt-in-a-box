import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  takeEventBatchFromJsonl,
  MAX_EVENTS_PER_BATCH,
  type QueuedEvent,
} from '../src/events/queue';
import {
  detectPromptSubscribedEvents,
  shouldEnqueueEvent,
} from '../src/events/dispatcher';

describe('event queue preservation & subscription scoping (#23)', () => {
  it('preserves events beyond the 50-event batch cap for subsequent runs', () => {
    const lines: string[] = [];
    for (let i = 0; i < 75; i++) {
      const ev: QueuedEvent = {
        at: 1_700_000_000_000 + i * 1000,
        source: 'tabs.onUpdated',
        triggersRun: false,
        payload: { tabId: i },
      };
      lines.push(JSON.stringify(ev));
    }
    const raw = lines.join('\n') + '\n';

    const batch1 = takeEventBatchFromJsonl(raw, MAX_EVENTS_PER_BATCH);
    assert.equal(batch1.events.length, 50);
    assert.equal(batch1.remainingCount, 25);
    assert.deepEqual(batch1.events[0].payload, { tabId: 0 });
    assert.deepEqual(batch1.events[49].payload, { tabId: 49 });

    const batch2 = takeEventBatchFromJsonl(batch1.remainingText, MAX_EVENTS_PER_BATCH);
    assert.equal(batch2.events.length, 25);
    assert.equal(batch2.remainingCount, 0);
    assert.equal(batch2.remainingText, '');
    assert.deepEqual(batch2.events[0].payload, { tabId: 50 });
    assert.deepEqual(batch2.events[24].payload, { tabId: 74 });
  });

  it('skips malformed JSONL lines without discarding valid remaining events', () => {
    const raw = [
      JSON.stringify({ at: 1, source: 'tabs.onUpdated', triggersRun: false, payload: { n: 1 } }),
      '{not valid json',
      JSON.stringify({ at: 2, source: 'tabs.onUpdated', triggersRun: false, payload: { n: 2 } }),
      JSON.stringify({ at: 3, source: 'tabs.onUpdated', triggersRun: false, payload: { n: 3 } }),
    ].join('\n') + '\n';

    const batch1 = takeEventBatchFromJsonl(raw, 2);
    assert.equal(batch1.events.length, 2);
    assert.deepEqual(batch1.events.map((e) => (e.payload as { n: number }).n), [1, 2]);
    assert.equal(batch1.remainingCount, 1);

    const batch2 = takeEventBatchFromJsonl(batch1.remainingText, 2);
    assert.equal(batch2.events.length, 1);
    assert.deepEqual(batch2.events[0].payload, { n: 3 });
  });

  it('scopes queued events to sources referenced by prompt.md or saved scripts', () => {
    const prompt = `
# Bookmark Cleaner
Run every 30 minutes and check bookmarks.
When \`bookmarks.onCreated\` fires, inspect the new bookmark.
`;
    const sub = detectPromptSubscribedEvents(prompt);

    assert.equal(shouldEnqueueEvent('bookmarks.onCreated', false, sub), true);
    // Immediate user-triggered events remain enabled
    assert.equal(shouldEnqueueEvent('contextMenus.onClicked', true, sub), true);
    assert.equal(shouldEnqueueEvent('commands.onCommand', true, sub), true);
    // Noisy unsubscribed background events are dropped
    assert.equal(shouldEnqueueEvent('tabs.onActivated', false, sub), false);
    assert.equal(shouldEnqueueEvent('windows.onFocusChanged', false, sub), false);
    assert.equal(shouldEnqueueEvent('tabs.onUpdated', false, sub), false);

    // Saved code_mode script event bindings opt in their specific sources
    const scriptEvents = new Set(['tabs.onUpdated']);
    assert.equal(shouldEnqueueEvent('tabs.onUpdated', false, sub, scriptEvents), true);
    assert.equal(shouldEnqueueEvent('tabs.onActivated', false, sub, scriptEvents), false);
  });
});
