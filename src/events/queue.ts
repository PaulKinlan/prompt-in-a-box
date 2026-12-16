/**
 * Event queue, persisted to OPFS.
 *
 * Events captured by the dispatcher (src/events/dispatcher.ts) land
 * here as JSONL. The background loop drains a bounded batch at the
 * start of eligible runs and preserves any remaining events in OPFS
 * for subsequent runs rather than silently discarding events beyond 50.
 */

export const EVENT_QUEUE_PATH = 'events/queue.jsonl';
export const MAX_EVENTS_PER_BATCH = 50;
const MAX_QUEUE_BYTES = 1024 * 1024; // 1 MB cap; oldest lines get dropped beyond this.

export interface QueuedEvent {
  at: number;
  source: string;
  triggersRun: boolean;
  payload: unknown;
}

export interface DrainBatchResult {
  events: QueuedEvent[];
  remainingCount: number;
}

/**
 * Pure helper: extracts up to `maxCount` valid events from JSONL text and
 * returns the remaining JSONL lines intact for future runs.
 */
export function takeEventBatchFromJsonl(
  text: string,
  maxCount = MAX_EVENTS_PER_BATCH,
): { events: QueuedEvent[]; remainingText: string; remainingCount: number } {
  if (!text) {
    return { events: [], remainingText: '', remainingCount: 0 };
  }
  const limit = Math.max(0, Math.floor(maxCount));
  const rawLines = text.split('\n').filter((line) => line.length > 0);
  const events: QueuedEvent[] = [];
  const remainingLines: string[] = [];

  for (const line of rawLines) {
    if (events.length < limit) {
      try {
        events.push(JSON.parse(line) as QueuedEvent);
      } catch {
        // Skip malformed lines rather than fail the whole drain.
      }
    } else {
      remainingLines.push(line);
    }
  }

  const remainingText = remainingLines.length > 0 ? remainingLines.join('\n') + '\n' : '';
  return {
    events,
    remainingText,
    remainingCount: remainingLines.length,
  };
}

async function getQueueFile(): Promise<FileSystemFileHandle> {
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle('events', { create: true });
  return await dir.getFileHandle('queue.jsonl', { create: true });
}

let queueLock: Promise<unknown> = Promise.resolve();

function withQueueLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = queueLock.then(fn, fn);
  queueLock = next.catch(() => {});
  return next;
}

export async function enqueueEvent(event: QueuedEvent): Promise<void> {
  return withQueueLock(async () => {
    const line = JSON.stringify(event) + '\n';
    const fh = await getQueueFile();
    const file = await fh.getFile();
    const existing = await file.text();
    let next = existing + line;
    // Trim from the front if we blow the cap. Dropping the oldest events
    // is the least-bad option when the agent hasn't been running.
    if (next.length > MAX_QUEUE_BYTES) {
      const overflow = next.length - MAX_QUEUE_BYTES;
      const cutAt = next.indexOf('\n', overflow) + 1;
      next = next.slice(cutAt);
    }
    const w = await fh.createWritable();
    await w.write(next);
    await w.close();
  });
}

/**
 * Drains up to `maxCount` events from the front of the queue and persists
 * any remaining events back to OPFS so nothing is silently discarded.
 */
export async function drainEventsBatch(
  maxCount = MAX_EVENTS_PER_BATCH,
): Promise<DrainBatchResult> {
  return withQueueLock(async () => {
    const fh = await getQueueFile();
    const file = await fh.getFile();
    const text = await file.text();
    if (!text) return { events: [], remainingCount: 0 };

    const { events, remainingText, remainingCount } = takeEventBatchFromJsonl(text, maxCount);
    const w = await fh.createWritable();
    await w.write(remainingText);
    await w.close();
    return { events, remainingCount };
  });
}

/**
 * Drains all queued events (or up to `maxCount` if specified).
 */
export async function drainEvents(maxCount?: number): Promise<QueuedEvent[]> {
  const res = await drainEventsBatch(maxCount ?? Number.MAX_SAFE_INTEGER);
  return res.events;
}

export async function peekEventCount(): Promise<number> {
  return withQueueLock(async () => {
    try {
      const fh = await getQueueFile();
      const file = await fh.getFile();
      const text = await file.text();
      if (!text) return 0;
      return text.split('\n').filter(Boolean).length;
    } catch {
      return 0;
    }
  });
}
