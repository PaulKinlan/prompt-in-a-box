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
const MAX_SINGLE_EVENT_BYTES = 64 * 1024; // Prevent one huge event from wiping the queue.
const encoder = new TextEncoder();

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

let cachedQueueHandle: FileSystemFileHandle | null = null;

async function getQueueFile(forceRefresh = false): Promise<FileSystemFileHandle> {
  if (cachedQueueHandle && !forceRefresh) {
    return cachedQueueHandle;
  }
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle('events', { create: true });
  cachedQueueHandle = await dir.getFileHandle('queue.jsonl', { create: true });
  return cachedQueueHandle;
}

async function writeSafe(
  fh: FileSystemFileHandle,
  data: string | Uint8Array,
  options?: { keepExistingData?: boolean; seekOffset?: number },
): Promise<void> {
  const w = await fh.createWritable(
    options?.keepExistingData ? { keepExistingData: true } : undefined,
  );
  try {
    if (options?.seekOffset !== undefined && options.seekOffset > 0) {
      await w.seek(options.seekOffset);
    }
    await w.write(data as unknown as FileSystemWriteChunkType);
    await w.close();
  } catch (err) {
    await w.abort().catch(() => {});
    throw err;
  }
}

let queueLock: Promise<unknown> = Promise.resolve();

function withQueueLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = queueLock.then(fn, fn);
  queueLock = next.catch(() => {});
  return next;
}

function serializeBoundedEventLine(event: QueuedEvent): Uint8Array {
  let line = JSON.stringify(event) + '\n';
  let bytes = encoder.encode(line);
  if (bytes.byteLength > MAX_SINGLE_EVENT_BYTES) {
    const truncated: QueuedEvent = {
      at: event.at,
      source: event.source,
      triggersRun: event.triggersRun,
      payload: { _truncated: true, _note: `Event payload exceeded ${MAX_SINGLE_EVENT_BYTES} bytes.` },
    };
    line = JSON.stringify(truncated) + '\n';
    bytes = encoder.encode(line);
  }
  return bytes;
}

export async function enqueueEvent(event: QueuedEvent): Promise<void> {
  return withQueueLock(async () => {
    const lineBytes = serializeBoundedEventLine(event);
    let fh = await getQueueFile();
    let file: File;
    try {
      file = await fh.getFile();
    } catch {
      fh = await getQueueFile(true);
      file = await fh.getFile();
    }

    // Fast path: append without reading/rewriting the entire queue file
    if (file.size + lineBytes.byteLength <= MAX_QUEUE_BYTES) {
      try {
        await writeSafe(fh, lineBytes, { keepExistingData: true, seekOffset: file.size });
        return;
      } catch {
        // Retry once with refreshed handle / full rewrite below
        fh = await getQueueFile(true);
        file = await fh.getFile();
      }
    }

    const existing = await file.text();
    const lineText = new TextDecoder().decode(lineBytes);
    let next = existing + lineText;
    // Trim from the front if we blow the cap.
    if (encoder.encode(next).byteLength > MAX_QUEUE_BYTES) {
      const overflow = Math.max(0, next.length - MAX_QUEUE_BYTES);
      const nlIdx = next.indexOf('\n', overflow);
      if (nlIdx !== -1 && nlIdx + 1 < next.length) {
        next = next.slice(nlIdx + 1);
      } else {
        next = lineText;
      }
    }
    await writeSafe(fh, next);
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
    let fh = await getQueueFile();
    let file: File;
    try {
      file = await fh.getFile();
    } catch {
      fh = await getQueueFile(true);
      file = await fh.getFile();
    }
    const text = await file.text();
    if (!text) return { events: [], remainingCount: 0 };

    const { events, remainingText, remainingCount } = takeEventBatchFromJsonl(text, maxCount);
    await writeSafe(fh, remainingText);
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
