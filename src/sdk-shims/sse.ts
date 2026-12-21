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
  requestID?: string | null;
  type?: string;
}

export class APIError extends Error implements ApiHttpError {
  status: number;
  headers: Headers;
  error?: unknown;
  body?: unknown;
  requestID?: string | null;
  type?: string;

  constructor(
    message: string,
    status = 0,
    headers: Headers = new Headers(),
    error?: unknown,
    body?: unknown,
    requestID?: string | null,
    type?: string,
  ) {
    super(message);
    this.name = 'APIError';
    this.status = status;
    this.headers = headers;
    this.error = error;
    this.body = body;
    this.requestID = requestID ?? null;
    this.type = type;
  }
}

export function wrapFetch(customFetch?: typeof globalThis.fetch): typeof globalThis.fetch {
  return (...args: Parameters<typeof globalThis.fetch>) =>
    customFetch ? customFetch(...args) : globalThis.fetch(...args);
}

export const bindFetch = wrapFetch;

export function createApiHttpError(
  status: number,
  rawBody: string,
  headers: Headers,
  fallbackMessage?: string,
): APIError {
  let parsed: unknown;
  try {
    parsed = rawBody ? JSON.parse(rawBody) : undefined;
  } catch {
    parsed = undefined;
  }

  let message = fallbackMessage || `HTTP ${status}`;
  let errorType: string | undefined;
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

    if (errObj && typeof errObj.type === 'string' && errObj.type) {
      errorType = errObj.type;
    } else if (typeof rec.type === 'string' && rec.type) {
      errorType = rec.type;
    }
  } else if (rawBody) {
    message = rawBody;
  }

  const requestID = headers.get('request-id') ?? headers.get('x-request-id') ?? null;
  const err = new APIError(message, status, headers);
  err.status = status;
  err.headers = headers;
  err.requestID = requestID;
  if (parsed !== undefined) {
    err.body = parsed;
    err.error = parsed;
  }
  if (errorType) {
    err.type = errorType;
  }
  return err;
}

export function wrapNetworkError(err: unknown): Error {
  if (err instanceof Error) {
    if (err.name === 'AbortError') return err;
    if ('status' in err && 'headers' in err) return err;
    const wrapped = err as Error & { status?: number; headers?: Headers };
    wrapped.status = undefined;
    wrapped.headers = undefined;
    return wrapped;
  }
  const wrapped = new Error(String(err)) as Error & { status?: number; headers?: Headers };
  wrapped.status = undefined;
  wrapped.headers = undefined;
  return wrapped;
}

export function composeAbortSignal(
  signal?: AbortSignal,
  timeoutMs?: number,
): { signal?: AbortSignal; clearHeaderTimeout: () => void; cleanup: () => void } {
  if (!timeoutMs || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return { signal, clearHeaderTimeout: () => {}, cleanup: () => {} };
  }
  const controller = new AbortController();
  const onParentAbort = () => controller.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) {
      controller.abort(signal.reason);
      return { signal: controller.signal, clearHeaderTimeout: () => {}, cleanup: () => {} };
    }
    signal.addEventListener('abort', onParentAbort, { once: true });
  }
  let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
    timer = null;
    controller.abort(new Error(`Request timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  const clearHeaderTimeout = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  return {
    signal: controller.signal,
    clearHeaderTimeout,
    cleanup: () => {
      clearHeaderTimeout();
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

  const onAbort = () => {
    void reader.cancel().catch(() => {});
  };
  if (signal) {
    if (signal.aborted) {
      void reader.cancel().catch(() => {});
      reader.releaseLock();
      const abortErr = new Error('Request was aborted');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    signal.addEventListener('abort', onAbort, { once: true });
  }

  let finished = false;
  try {
    let cursor = 0;
    while (true) {
      if (signal?.aborted) {
        const abortErr = new Error('Request was aborted');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      while (cursor < buffer.length) {
        const nlIdx = buffer.indexOf('\n', cursor);
        const crIdx = buffer.indexOf('\r', cursor);
        if (nlIdx === -1 && crIdx === -1) break;

        let lineEnd: number;
        let nextCursor: number;
        if (crIdx !== -1 && (nlIdx === -1 || crIdx < nlIdx)) {
          lineEnd = crIdx;
          if (crIdx + 1 === buffer.length) {
            // Wait for next chunk in case \r is split across \r\n boundary
            break;
          }
          nextCursor = buffer[crIdx + 1] === '\n' ? crIdx + 2 : crIdx + 1;
        } else {
          lineEnd = nlIdx;
          nextCursor = nlIdx + 1;
        }

        const line = buffer.slice(cursor, lineEnd);
        cursor = nextCursor;
        const ev = processLine(line);
        if (ev) yield ev;
      }

      if (cursor > 0) {
        if (cursor >= buffer.length) {
          buffer = '';
          cursor = 0;
        } else if (cursor > 4096) {
          buffer = buffer.slice(cursor);
          cursor = 0;
        }
      }
    }

    buffer += decoder.decode();
    if (cursor > 0) {
      buffer = buffer.slice(cursor);
    }
    if (buffer.length > 0) {
      for (const line of buffer.split(/\r\n|\r|\n/)) {
        const ev = processLine(line);
        if (ev) yield ev;
      }
    }
    const tail = flushEvent();
    if (tail) yield tail;
    finished = true;
  } finally {
    if (signal) {
      signal.removeEventListener('abort', onAbort);
    }
    if (!finished) {
      await reader.cancel().catch(() => {});
    }
    reader.releaseLock();
  }
}
