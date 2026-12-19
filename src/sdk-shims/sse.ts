/**
 * Shared browser-native SSE stream parser and HTTP error helper for the
 * lightweight fetch-based SDK shims (`src/sdk-shims/*`).
 *
 * Replaces ~1 MB (minified) of bundled Node/JS SDKs (`@google/genai`, `openai`,
 * `@anthropic-ai/sdk`, `standardwebhooks`) with native Chrome `fetch` +
 * `ReadableStream` while preserving 100% of `@earendil-works/pi-ai`'s
 * request formatting, retry logic, error normalization, and stream parsing.
 */

export interface SseEvent {
  event?: string;
  data: string;
}

export interface ApiHttpError extends Error {
  status: number;
  headers: Headers;
  error?: unknown;
  body?: unknown;
}

export function createApiHttpError(
  status: number,
  rawBody: string,
  headers: Headers,
  fallbackMessage?: string,
): ApiHttpError {
  let parsed: unknown;
  try {
    parsed = rawBody ? JSON.parse(rawBody) : undefined;
  } catch {
    parsed = undefined;
  }

  let message = fallbackMessage || `HTTP ${status}`;
  if (parsed && typeof parsed === 'object') {
    const rec = parsed as Record<string, unknown>;
    const errObj =
      rec.error && typeof rec.error === 'object'
        ? (rec.error as Record<string, unknown>)
        : undefined;
    if (errObj && typeof errObj.message === 'string' && errObj.message) {
      message = errObj.message;
    } else if (typeof rec.message === 'string' && rec.message) {
      message = rec.message;
    } else if (rawBody) {
      message = rawBody;
    }
  } else if (rawBody) {
    message = rawBody;
  }

  const err = new Error(message) as ApiHttpError;
  err.name = 'APIError';
  err.status = status;
  err.headers = headers;
  if (parsed !== undefined) {
    err.error =
      typeof parsed === 'object' && parsed !== null && 'error' in parsed
        ? (parsed as Record<string, unknown>).error
        : parsed;
    err.body = parsed;
  }
  return err;
}

export function composeAbortSignal(
  signal?: AbortSignal,
  timeoutMs?: number,
): { signal?: AbortSignal; cleanup: () => void } {
  if (!timeoutMs || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return { signal, cleanup: () => {} };
  }
  const controller = new AbortController();
  const onParentAbort = () => controller.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) {
      controller.abort(signal.reason);
      return { signal: controller.signal, cleanup: () => {} };
    }
    signal.addEventListener('abort', onParentAbort, { once: true });
  }
  const timer = setTimeout(() => {
    controller.abort(new Error(`Request timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      if (signal) {
        signal.removeEventListener('abort', onParentAbort);
      }
    },
  };
}

export function mergeHeaderRecords(
  ...sources: Array<Record<string, string | null | undefined> | Headers | undefined>
): Record<string, string> {
  const result: Record<string, string> = {};
  const lowerToKey = new Map<string, string>();

  const setHeader = (rawKey: string, rawVal: string | null | undefined) => {
    const lower = rawKey.toLowerCase();
    if (rawVal === null || rawVal === undefined) {
      const existing = lowerToKey.get(lower);
      if (existing) {
        delete result[existing];
        lowerToKey.delete(lower);
      }
      return;
    }
    const existing = lowerToKey.get(lower);
    if (existing && existing !== rawKey) {
      delete result[existing];
    }
    result[rawKey] = String(rawVal);
    lowerToKey.set(lower, rawKey);
  };

  for (const src of sources) {
    if (!src) continue;
    if (src instanceof Headers) {
      src.forEach((val, key) => setHeader(key, val));
    } else {
      for (const [k, v] of Object.entries(src)) {
        setHeader(k, v);
      }
    }
  }
  return result;
}

export async function* parseSseStream(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<SseEvent, void, void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let eventName: string | undefined;
  let dataLines: string[] = [];

  const flushEvent = (): SseEvent | null => {
    if (dataLines.length === 0) {
      eventName = undefined;
      return null;
    }
    const ev: SseEvent = {
      ...(eventName ? { event: eventName } : {}),
      data: dataLines.join('\n'),
    };
    eventName = undefined;
    dataLines = [];
    return ev;
  };

  const processLine = (rawLine: string): SseEvent | null => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line === '') {
      return flushEvent();
    }
    if (line.startsWith(':')) {
      return null;
    }
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) {
      value = value.slice(1);
    }
    if (field === 'event') {
      eventName = value;
    } else if (field === 'data') {
      dataLines.push(value);
    }
    return null;
  };

  try {
    while (true) {
      if (signal?.aborted) {
        throw new Error('Request was aborted');
      }
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nlIdx = buffer.indexOf('\n');
      while (nlIdx !== -1) {
        const line = buffer.slice(0, nlIdx);
        buffer = buffer.slice(nlIdx + 1);
        const ev = processLine(line);
        if (ev) yield ev;
        nlIdx = buffer.indexOf('\n');
      }
    }

    buffer += decoder.decode();
    if (buffer.length > 0) {
      for (const line of buffer.split('\n')) {
        const ev = processLine(line);
        if (ev) yield ev;
      }
    }
    const tail = flushEvent();
    if (tail) yield tail;
  } finally {
    reader.releaseLock();
  }
}
